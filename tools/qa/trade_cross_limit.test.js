#!/usr/bin/env node
// SkyX: a limit that crosses the book (server/trade/engine.js header "Orders", limit). It is held to the market order's
// slippage bound (maxSlipPct from the mid) and its margin and position-cap checks use the price it really fills at, not the typed
// limit: a sell limit far below the market on a 10x prop account cannot open a position beyond the account's leverage.
// Normal crossing limits, resting limits and market orders behave as before. Harness as in trade_fills_realism.test.js.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/trade_cross_limit.test.js
//
// Local fs or fs_<lane> database only (it makes its own users and removes them, with everything they own, at the end).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const EventEmitter = require('events');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

const ENG = require('../../server/trade/engine');
const R = require('../../server/rules');
const near = (a, b, eps = 1e-6, m) => assert.ok(Math.abs(a - b) <= eps, `${m || ''} ${a} != ${b}`);

// ---------- virtual time and a feed whose books are stamped on it ----------
const T0 = Date.UTC(2026, 11, 22, 12, 0, 0);
const clock = { t: T0, now() { return this.t; }, async sleep(ms) { this.t += Math.max(0, ms); }, add(ms) { this.t += ms; } };
class ClockFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); this.live = true; }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace(/^XYZ-/, '').replace('-PERP', '-USD'), sym: id.replace(/^XYZ-/, '').split('-')[0], cat: 'crypto', dex: '', szDec: 3, hlMaxLev: 40, maxLev: 20 }, o)); }
  set(id, q) { this.Q.set(id, Object.assign({ id, funding: 0, halted: false, haltWhy: '', oi: 1e7 }, this.Q.get(id) || {}, q)); }
  // a book received at `at` (default now). live: the newest one is re-sent continuously (bookFor stamps it now), like a busy market
  setBook(id, bids, asks, at = clock.now()) { const L = (this.B.get(id) || []).filter((b) => b.t !== at); L.push({ bids, asks, t: at }); L.sort((x, y) => x.t - y.t); this.B.set(id, L); }
  cur(id) { let b = null; for (const x of this.B.get(id) || []) if (x.t <= clock.now()) b = x; return b; }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); if (!q) return null; const b = this.cur(id); const bid = b ? b.bids[0][0] : q.mid, ask = b ? b.asks[0][0] : q.mid; const mid = q.mid != null ? q.mid : (bid + ask) / 2; return Object.assign({ mark: mid, oracle: mid }, q, { mid, bid, ask }); }
  async bookFor(id, maxAge) { const b = this.cur(id); if (!b) return null; if (this.live) return Object.assign({}, b, { t: clock.now() }); return maxAge > 0 && clock.now() - b.t > maxAge ? null : b; }
  book(id) { return this.cur(id); } watch() { return true; } unwatch() {}
}
// a price: mark and mid; the book is set on its own
function mid(id, p, extra) { F.set(id, Object.assign({ mid: p, mark: p, oracle: p }, extra || {})); }

const CFG = { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 1, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e6, bookMaxAge: 1000, execDelayMs: 300, depthWindowMs: 3000,
  thinVolume: 10e6, thinMaxLev: 3, thinOiPct: 0.25, thinMarkets: ['SOL-PERP'], thinDexes: ['xyz'] };
const LEV = { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 };
function rulesOf(o = {}) {
  const S = Object.assign({ v: 1, mode: 'perps', kind: 'eval', start: 10000, target: 5000, dll: 3000, maxLoss: 4000, ddType: 'static', dllMode: 'breach', dllBase: 'dayStartEquity', day: 'UTC', lev: Object.assign({}, LEV), top10: R.PERPS_TOP10.slice(), oiPct: 1 }, o);
  S.lines = { max: S.start - S.maxLoss, target: S.start + S.target }; return S;
}
let db, E, F; const USERS = []; const FSIDS = []; const TIDS = [];
const cid = () => 'xl' + crypto.randomBytes(8).toString('hex');
const mkt = (o) => Object.assign({ cid: cid(), type: 'market' }, o);
const lim = (o) => Object.assign({ cid: cid(), type: 'limit' }, o);
async function mkUser() { const tag = crypto.randomBytes(5).toString('hex'); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','Cross Test','trader') RETURNING id", ['T-XL' + tag, 'cross-limit-' + tag + '@example.test']); USERS.push(u.id); return u.id; }
async function practice(uid) { const a = await E.ensurePractice(uid || await mkUser()); TIDS.push(a.id); return a; }
// a prop (eval) trade account for a user (a new one, or uid's: a trader's second, linked account)
async function prop(uid, eng) {
  uid = uid || await mkUser(); const fsId = 'QA-XL-' + crypto.randomBytes(5).toString('hex').toUpperCase(); FSIDS.push(fsId);
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor) VALUES($1,$2,'classic',10000,'evaluation','active',10000,10000,10000,10000)", [fsId, uid]);
  const a = await db.tx((t) => (eng || E).openProp(t, { fsAccount: fsId, userId: uid, kind: 'eval', start: 10000, rules: rulesOf() })); TIDS.push(a.id); return a;
}
const order = (id) => db.one('SELECT * FROM trade_orders WHERE id=$1', [id]);
const fillsOf = (oid) => db.all('SELECT * FROM trade_fills WHERE order_id=$1 ORDER BY id', [oid]);
const T2 = DB_OK ? test : test.skip;


// mid 99.95; bids and asks all within 5% of it unless a test sets its own book
function book(bids, asks) { F.live = true; mid('BTC-PERP', 99.95, { dayNtlVlm: 5e8 }); F.setBook('BTC-PERP', bids || [[99.9, 1], [99.8, 1], [99.7, 1], [99.6, 50]], asks || [[100, 1], [101, 1], [102, 1], [103, 50]]); }
const LO = 99.95 * 0.95, HI = 99.95 * 1.05;

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  F = new ClockFeed(); F.add('BTC-PERP', { sym: 'BTC' }); book();
  E = ENG.create({ db, feed: F, cfg: CFG, markets: {}, clock, scope: async () => TIDS, audit: async () => {} });
});
test.after(async () => {
  if (!DB_OK) return;
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [TIDS.map((i) => 'T' + i)]);
  await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]); await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await db.end();
});
const posOf = (id) => db.one("SELECT * FROM trade_positions WHERE acct_id=$1 AND market='BTC-PERP'", [id]);

T2('the bug: a deep sell limit on a 10x prop account ($10k, about $100k of size) for $200k near the market is refused for margin', async () => {
  // 2000 BTC of bids within 5%: before the fix the margin check ran at $1 (needs $200) and it filled about $199k near 99.6
  clock.add(10000); book([[99.9, 10], [99.8, 10], [99.6, 5000]]); const A = await prop();
  await assert.rejects(E.placeOrder(A.id, lim({ market: 'BTC-PERP', side: 'sell', sz: 2000, px: 1 })), /Not enough margin/);
  assert.equal(await posOf(A.id), null, 'no position'); assert.equal((await db.all('SELECT 1 FROM trade_orders WHERE acct_id=$1', [A.id])).length, 0, 'no order');
  // the same size as a market order is refused the same way (unchanged)
  clock.add(5000); await assert.rejects(E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 2000 })), /Not enough margin/);
  // within the account's leverage it fills near the market, at the walk's prices
  clock.add(5000); const r = await E.placeOrder(A.id, lim({ market: 'BTC-PERP', side: 'sell', sz: 50, px: 1 }));
  near(r.fills[0].sz, 50, 1e-9); near(r.fills[0].px, (10 * 99.9 + 10 * 99.8 + 30 * 99.6) / 50, 1e-9, 'walk average'); assert.equal(r.order.status, 'filled');
});

T2('the rest of a deep crossing limit waits at the slippage bound, not at the typed price, and is checked (and reserves) there', async () => {
  // only 1 BTC within 5%; before the fix the walk went on to 50 and a big rest waited at $1, reserving almost nothing
  clock.add(10000); book([[99.9, 1], [50, 1000]]); const A = await prop();
  await assert.rejects(E.placeOrder(A.id, lim({ market: 'BTC-PERP', side: 'sell', sz: 1200, px: 1 })), /Not enough margin/);
  clock.add(5000); const r = await E.placeOrder(A.id, lim({ market: 'BTC-PERP', side: 'sell', sz: 5, px: 1 }));
  assert.equal(r.fills.length, 1); near(r.fills[0].px, 99.9, 1e-9, 'only the level within 5%'); near(r.fills[0].sz, 1, 1e-9);
  assert.equal(r.order.status, 'open'); const o = await order(r.order.id);
  assert.ok(+o.px >= LO - 0.01 && +o.px < 99.9, 'waits at the bound: ' + o.px); assert.ok(!(await fillsOf(o.id)).some((f) => +f.px < LO - 0.01), 'nothing filled past the bound');
  const s = ENG.summary(await db.one('SELECT * FROM trade_accounts WHERE id=$1', [A.id]), await db.all('SELECT * FROM trade_positions WHERE acct_id=$1', [A.id]), await db.all('SELECT * FROM trade_orders WHERE acct_id=$1', [A.id]), (m) => F.quote(m), (m) => F.instrument(m)); assert.ok(s.reserved >= 4 * (LO - 0.01) / 10 - 1e-6, 'the rest reserves at the bound: ' + s.reserved);
  await E.cancel(A.id, o.id);
  // a deep buy is held the same way: nothing filled above the bound
  clock.add(5000); book(null, [[100, 1], [120, 10]]); const B = await prop();
  const b = await E.placeOrder(B.id, lim({ market: 'BTC-PERP', side: 'buy', sz: 3, px: 1000 }));
  near(b.fills[0].px, 100, 1e-9); near(b.fills[0].sz, 1, 1e-9); const ob = await order(b.order.id); assert.ok(+ob.px <= HI + 0.01 && +ob.px > 100, 'buy waits at the bound: ' + ob.px);
});

T2('unchanged: a crossing limit within the slippage bound fills as before, a resting limit rests at its price', async () => {
  clock.add(10000); book(); const A = await prop();
  const b = await E.placeOrder(A.id, lim({ market: 'BTC-PERP', side: 'buy', sz: 2, px: 101.5 }));
  assert.equal(b.order.status, 'filled'); near(+b.order.px, 101.5, 1e-9, 'its own price'); near(b.fills[0].sz, 2, 1e-9); near(b.fills[0].px, 100.5, 1e-9, 'walk 100 then 101');
  clock.add(5000); const s = await E.placeOrder(A.id, lim({ market: 'BTC-PERP', side: 'sell', sz: 5, px: 99.75 }));
  near(s.fills[0].sz, 2, 1e-9); near(s.fills[0].px, 99.85, 1e-9, '99.9 then 99.8'); assert.equal(s.order.status, 'open'); near(+(await order(s.order.id)).px, 99.75, 1e-9, 'rest at its own price');
  clock.add(5000); const C = await prop(); const r = await E.placeOrder(C.id, lim({ market: 'BTC-PERP', side: 'sell', sz: 1, px: 105 }));
  assert.equal(r.fills.length, 0); assert.equal(r.order.status, 'open'); near(+(await order(r.order.id)).px, 105, 1e-9);
  // a market order larger than the depth within the bound is refused before anything fills (Max size at market)
  clock.add(5000); book(null, [[100, 1], [120, 10]]); const D = await practice();
  const m = await E.placeOrder(D.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 3 })).catch((e) => e); assert.equal(m.status, 400); assert.match(m.message, /Max size at market right now is 1 BTC/);
});
