#!/usr/bin/env node
// SkyX: market orders and the book's depth, and dust positions (owner decisions, Dec 28 2026; server/trade/engine.js maxAtMarket,
// onStep, clearDust, dustSweep).
//   - a market order that opens or adds and is bigger than the book holds within 5% of the mid (after the depth this trader took
//     in the last few seconds) is refused before anything fills; exactly the most is allowed
//   - closes and reduce-only orders are never refused for depth: they fill what they can, the rest is cancelled
//   - a part fill that still happens (the book thinned during the execution delay) says so in the order's reason
//   - fill() keeps positions on the size step: floating point leftovers are flat, balances exact to the cent
//   - close on a dust position clears it (no fill, no balance change, audited); the one-time boot sweep is idempotent
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/trade_depth.test.js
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
const CFG = { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 1, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e6, bookMaxAge: 1000, execDelayMs: 300, depthWindowMs: 3000 };
let db, E, F; const USERS = []; const TIDS = []; const KEYS = [];
const cid = () => 'dp' + crypto.randomBytes(8).toString('hex');
const mkt = (o) => Object.assign({ cid: cid(), type: 'market' }, o);
async function mkUser() { const tag = crypto.randomBytes(5).toString('hex'); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','Depth Test','trader') RETURNING id", ['T-DP' + tag, 'depth-' + tag + '@example.test']); USERS.push(u.id); return u.id; }
async function practice(uid) { const a = await E.ensurePractice(uid || await mkUser()); TIDS.push(a.id); return a; }
const bal = async (id) => +(await db.one('SELECT balance FROM trade_accounts WHERE id=$1', [id])).balance;
const posOf = (id, m) => db.one('SELECT * FROM trade_positions WHERE acct_id=$1 AND market=$2', [id, m]);
const ordersOf = (id) => db.all('SELECT * FROM trade_orders WHERE acct_id=$1 ORDER BY id', [id]);
const fillsOf = (id) => db.all('SELECT * FROM trade_fills WHERE acct_id=$1 ORDER BY id', [id]);
const T2 = DB_OK ? test : test.skip;
const MSG = (n, sym) => `Max size at market right now is ${n} ${sym} (not enough liquidity within 5%). Lower the size or use a limit order.`;
const esc = (s) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
// BTC mid 100: asks within 5% (bound 105) hold 2; bids within 5% (bound 95) hold 1
function thin() { F.live = true; F.set('BTC-PERP', { mid: 100, mark: 100, oracle: 100 }); F.setBook('BTC-PERP', [[99.9, 1], [90, 50]], [[100.1, 1], [101, 1], [106, 50]]); }
function deep() { F.live = true; F.set('BTC-PERP', { mid: 100, mark: 100, oracle: 100 }); F.setBook('BTC-PERP', [[99.9, 50]], [[100.1, 50]]); }

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  F = new ClockFeed(); F.add('BTC-PERP', { sym: 'BTC' }); F.add('ETH-PERP', { sym: 'ETH', szDec: 2 }); F.add('WLD-PERP', { sym: 'WLD', szDec: 1 });
  F.set('ETH-PERP', { mid: 105, mark: 105, oracle: 105 }); F.setBook('ETH-PERP', [[104.9, 100]], [[105.1, 100]]);
  F.set('WLD-PERP', { mid: 2, mark: 2, oracle: 2 }); F.setBook('WLD-PERP', [[1.99, 1e5]], [[2.01, 1e5]]);
  thin();
  E = ENG.create({ db, feed: F, cfg: CFG, clock, scope: async () => TIDS, audit: async () => {} });
});
test.after(async () => {
  if (!DB_OK) return;
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [TIDS.map((i) => 'T' + i)]);
  await db.q('DELETE FROM kv WHERE k = ANY($1)', [KEYS]);
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await db.end();
});

T2('an opening market order bigger than the book holds within 5% is refused before anything fills', async () => {
  thin(); clock.add(10000); const A = await practice();
  await assert.rejects(E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 2.001 })), (e) => { assert.equal(e.message, MSG(2, 'BTC')); assert.equal(e.status || e.code || 409, 409); return true; });
  await assert.rejects(E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 1.5 })), esc(MSG(1, 'BTC')));
  assert.equal((await ordersOf(A.id)).length, 0, 'no order row'); assert.equal((await fillsOf(A.id)).length, 0, 'no fill');
  assert.equal(await posOf(A.id, 'BTC-PERP'), null); assert.equal(await bal(A.id), 10000, 'balance untouched');
  // nothing of the refused order stays taken: the most still fills in full at the book's prices
  const r = await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 2 }));
  assert.equal(r.order.status, 'filled'); assert.equal(r.order.filled, 2); assert.equal(+(await posOf(A.id, 'BTC-PERP')).sz, 2);
});
T2('exactly the most is allowed; the depth a trader just took lowers the most for a few seconds', async () => {
  thin(); clock.add(10000); const A = await practice();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  await assert.rejects(E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 2 })), esc(MSG(1, 'BTC')));
  const r = await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })); assert.equal(r.order.status, 'filled');
  // all taken: nothing left within 5%
  await assert.rejects(E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })), /Not enough liquidity for BTC-USD within 5%/);
  clock.add(5000); thin();
  assert.equal((await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 2 }))).order.status, 'filled', 'the window passed');
  // limit orders are unchanged: a big one rests
  const L = await E.placeOrder(A.id, { cid: cid(), type: 'limit', market: 'BTC-PERP', side: 'buy', sz: 30, px: 95 }); assert.equal(L.order.status, 'open');
});
T2('closes and reduce-only orders are never refused for depth: they fill what they can', async () => {
  deep(); clock.add(10000); const A = await practice();
  await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 5 })); clock.add(10000); thin();
  const b0 = await bal(A.id);
  const r = await E.closePosition(A.id, 'BTC-PERP', cid());
  assert.equal(r.order.status, 'cancelled'); assert.equal(r.order.filled, 1); assert.match(r.order.reason, /^Filled 1 of 5; the rest was cancelled \(not enough liquidity within 5%\)\.$/);
  assert.equal(+(await posOf(A.id, 'BTC-PERP')).sz, 4);
  near(await bal(A.id), b0 + 1 * (99.9 - 100.1), 1e-9, 'realized on what filled, no fee');
  clock.add(10000); thin();
  const ro = await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 4, reduceOnly: true })); assert.equal(ro.order.filled, 1);
  // a flip is opening exposure: bigger than the book, refused
  clock.add(10000); thin();
  await assert.rejects(E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 6 })), esc(MSG(1, 'BTC')));
  assert.equal(+(await posOf(A.id, 'BTC-PERP')).sz, 3);
});
T2('a part fill that still happens (the book thinned during the delay) is one cancelled order with the 5% reason', async () => {
  deep(); clock.add(10000); const A = await practice();
  F.setBook('BTC-PERP', [[99.9, 50]], [[100.1, 0.5], [107, 50]], clock.now() + 100);
  const r = await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 3 }));
  assert.equal(r.order.status, 'cancelled'); assert.equal(r.order.filled, 0.5); assert.match(r.order.reason, /the rest was cancelled \(not enough liquidity within 5%\)/);
  assert.equal(+(await posOf(A.id, 'BTC-PERP')).sz, 0.5);
});
T2('fill() keeps positions on the size step: floating point leftovers are flat and balances are exact', async () => {
  clock.add(10000); const A = await practice();
  F.set('ETH-PERP', { mid: 105, mark: 105, oracle: 105 }); F.setBook('ETH-PERP', [[110, 100]], [[100, 100]]);
  for (const sz of [0.1, 0.2]) await E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'buy', sz }));
  assert.equal(+(await posOf(A.id, 'ETH-PERP')).sz, 0.3, 'on the step, not 0.30000000000000004');
  clock.add(10000);
  await E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'sell', sz: 0.3 }));
  assert.equal(await posOf(A.id, 'ETH-PERP'), null, 'flat: the row is gone');
  assert.equal(await bal(A.id), 10003, '0.3 x $10, to the cent');
  F.setBook('ETH-PERP', [[104.9, 100]], [[105.1, 100]]);
});
T2('close on a dust position clears it: no fill, no balance change, audited', async () => {
  clock.add(10000); const A = await practice();
  await db.q("INSERT INTO trade_positions(acct_id,market,sz,entry_px,lev) VALUES($1,'WLD-PERP',-1e-10,2.1,5)", [A.id]); await E.refresh(A.id);
  const b0 = await bal(A.id);
  const r = await E.closePosition(A.id, 'WLD-PERP', cid());
  assert.equal(r.order, null); assert.deepEqual(r.fills, []); assert.deepEqual(r.cleared, { market: 'WLD-PERP', sz: -1e-10 });
  assert.equal(await posOf(A.id, 'WLD-PERP'), null); assert.equal(await bal(A.id), b0); assert.equal((await fillsOf(A.id)).length, 0);
  const au = await db.all("SELECT * FROM audit WHERE target=$1 AND action='trade.position.dust_cleared'", ['T' + A.id]);
  assert.equal(au.length, 1); assert.equal(au[0].meta.by, 'close'); assert.equal(au[0].meta.market, 'WLD-PERP');
  await assert.rejects(E.closePosition(A.id, 'WLD-PERP', cid()), /There is no open position/, 'a second close: nothing there');
  assert.equal((await E.state(A.id)).sum.positions.length, 0);
});
T2('the boot sweep clears dust once, in one transaction, and is idempotent', async () => {
  clock.add(10000); const A = await practice(); const B = await practice();
  await db.q("INSERT INTO trade_positions(acct_id,market,sz,entry_px,lev) VALUES($1,'WLD-PERP',-1e-10,2.1,5),($1,'ETH-PERP',0.004,100,5),($2,'BTC-PERP',2e-12,100,5),($2,'ETH-PERP',0.5,100,5)", [A.id, B.id]);
  const ro = await db.one("INSERT INTO trade_orders(acct_id,cid,market,side,type,sz,trigger_px,reduce_only,status,lev) VALUES($1,$2,'WLD-PERP','buy','sl',NULL,3,true,'open',5) RETURNING id", [A.id, cid()]);
  const b0 = [await bal(A.id), await bal(B.id)];
  // a test engine with no claim key of its own never sweeps (so it never claims the app's key)
  assert.equal(await E.dustSweep(), null);
  const key = 'test.tradedust.' + crypto.randomBytes(4).toString('hex'); KEYS.push(key);
  const E2 = ENG.create({ db, feed: F, cfg: CFG, clock, scope: async () => TIDS, dustKey: key, audit: async () => {} });
  assert.equal(await E2.dustSweep(), 3, 'WLD -1e-10, ETH 0.004 (under half of 0.01), BTC 2e-12');
  assert.deepEqual((await db.all('SELECT acct_id, market, sz FROM trade_positions WHERE acct_id = ANY($1) ORDER BY acct_id', [[A.id, B.id]])).map((r) => [+r.acct_id, r.market, +r.sz]), [[+B.id, 'ETH-PERP', 0.5]]);
  assert.deepEqual([await bal(A.id), await bal(B.id)], b0, 'balances exact');
  const kv = await db.one('SELECT v FROM kv WHERE k=$1', [key]); assert.equal(kv.v.state, 'done'); assert.equal(kv.v.cleared, 3);
  assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [ro.id])).status, 'cancelled', 'its reduce-only order goes');
  const au = await db.all("SELECT meta FROM audit WHERE target = ANY($1) AND action='trade.position.dust_cleared'", [[A.id, B.id].map((i) => 'T' + i)]);
  assert.equal(au.length, 3); assert.ok(au.every((x) => x.meta.by === 'boot'));
  // run again (or a second server): the claim is there, nothing happens
  await db.q("INSERT INTO trade_positions(acct_id,market,sz,entry_px,lev) VALUES($1,'WLD-PERP',-1e-10,2.1,5)", [A.id]);
  assert.equal(await E2.dustSweep(), null); assert.ok(await posOf(A.id, 'WLD-PERP'), 'the claim holds: a second run changes nothing');
  await db.q("DELETE FROM trade_positions WHERE acct_id=$1 AND market='WLD-PERP'", [A.id]);
});
