#!/usr/bin/env node
// SkyX: fills that cannot be beaten by mechanics (server/trade/engine.js header "Orders", "Thin", "Leverage").
//   - depth taken stays taken for a few seconds per trader (all of a user's accounts), so split orders walk the book
//   - market and crossing orders fill on the first book received execDelayMs after the order, not the one seen at submit
//   - waiting limits fill only the size shown at their price, best price then oldest first; TP/SL walk the book
//   - lowering leverage re-checks the margin of the market's waiting limits
//   - thin markets: lower leverage for everyone and a lower open-interest cap for prop accounts
// The clock and the books are injected (virtual time), so every price here is deterministic.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/trade_fills_realism.test.js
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
const cid = () => 'fr' + crypto.randomBytes(8).toString('hex');
const mkt = (o) => Object.assign({ cid: cid(), type: 'market' }, o);
const lim = (o) => Object.assign({ cid: cid(), type: 'limit' }, o);
async function mkUser() { const tag = crypto.randomBytes(5).toString('hex'); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','Fill Test','trader') RETURNING id", ['T-FR' + tag, 'fill-real-' + tag + '@example.test']); USERS.push(u.id); return u.id; }
async function practice(uid) { const a = await E.ensurePractice(uid || await mkUser()); TIDS.push(a.id); return a; }
// a prop (eval) trade account for a user (a new one, or uid's: a trader's second, linked account)
async function prop(uid, eng) {
  uid = uid || await mkUser(); const fsId = 'QA-FR-' + crypto.randomBytes(5).toString('hex').toUpperCase(); FSIDS.push(fsId);
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor) VALUES($1,$2,'classic',10000,'evaluation','active',10000,10000,10000,10000)", [fsId, uid]);
  const a = await db.tx((t) => (eng || E).openProp(t, { fsAccount: fsId, userId: uid, kind: 'eval', start: 10000, rules: rulesOf() })); TIDS.push(a.id); return a;
}
const order = (id) => db.one('SELECT * FROM trade_orders WHERE id=$1', [id]);
const fillsOf = (oid) => db.all('SELECT * FROM trade_fills WHERE order_id=$1 ORDER BY id', [oid]);
const T2 = DB_OK ? test : test.skip;

function btcBook() { F.live = true; mid('BTC-PERP', 99.95); F.setBook('BTC-PERP', [[99.9, 1], [99.8, 1], [99.7, 1], [99.6, 50]], [[100, 1], [101, 1], [102, 1], [103, 50]]); }

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  F = new ClockFeed();
  F.add('BTC-PERP', { sym: 'BTC' }); F.add('ETH-PERP', { sym: 'ETH', szDec: 2 }); F.add('SOL-PERP', { sym: 'SOL', szDec: 2 });
  F.add('XYZ-NVDA-PERP', { sym: 'NVDA', cat: 'stocks', dex: 'xyz', szDec: 3, hlMaxLev: 10, maxLev: 10 });
  btcBook(); mid('BTC-PERP', 99.95, { dayNtlVlm: 5e8 });
  E = ENG.create({ db, feed: F, cfg: CFG, markets: {}, clock, scope: async () => TIDS, audit: async () => {} });
});
test.after(async () => {
  if (!DB_OK) return;
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [TIDS.map((i) => 'T' + i)]);
  await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]); await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await db.end();
});

T2('depth: split orders walk the book like one order; the depth stays taken for the window, across a trader\'s accounts, not for others', async () => {
  btcBook(); clock.add(10000);
  const A = await practice();
  const one = await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 3 })); near(one.fills[0].px, 101, 1e-9, 'one order of 3');
  clock.add(10000); const uB = await mkUser(); const B = await practice(uB);
  const px = []; for (let i = 0; i < 3; i++) px.push((await E.placeOrder(B.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }))).fills[0].px);
  assert.deepEqual(px, [100, 101, 102], 'three orders of 1 get the prices of one order of 3');
  // the same trader's other (prop) account: the depth is still taken
  const B2 = await prop(uB);
  near((await E.placeOrder(B2.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }))).fills[0].px, 103, 1e-9, 'linked account');
  // someone else is not affected; the other side of the book is not affected
  const C = await practice(); near((await E.placeOrder(C.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }))).fills[0].px, 100, 1e-9, 'another trader');
  near((await E.placeOrder(B.id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 1 }))).fills[0].px, 99.9, 1e-9, 'the bid side');
  // after the window the book is whole again for B
  clock.add(3000); near((await E.placeOrder(B.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }))).fills[0].px, 100, 1e-9, 'after the window');
  // everything within 5% already taken: refused, and nothing is reserved by the refused order
  btcBook(); F.setBook('BTC-PERP', [[99.9, 1]], [[100, 2], [106, 50]]); clock.add(5000);
  const D = await practice(); await E.placeOrder(D.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 2 }));
  await assert.rejects(E.placeOrder(D.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })), /already took the size near the price/);
  const k = [...E._taken.keys()].find((x) => x.startsWith(D.user_id + '|BTC-PERP|buy')); assert.equal(E._taken.get(k).reduce((s, x) => s + x.sz, 0), 2);
  // a refused order (margin) gives its depth back. 1000 BTC fits this book within 5%, not the margin of a $10,000 account
  // (a market order bigger than the book holds is refused before that: tools/qa/trade_depth.test.js)
  clock.add(5000); btcBook(); F.setBook('BTC-PERP', [[99.9, 1], [99.8, 1], [99.7, 1], [99.6, 50]], [[100, 1], [101, 1], [102, 1], [103, 5000]]); const G = await practice();
  await assert.rejects(E.placeOrder(G.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1000 })), /Not enough margin/);
  near((await E.placeOrder(G.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }))).fills[0].px, 100, 1e-9, 'nothing kept from the refused order');
});

T2('delay: a market order fills on the first book received 300 ms after it, not the one seen at submit; none within the max age: refused', async () => {
  clock.add(10000); F.live = false; const t0 = clock.now(); const A = await practice();
  F.B.delete('ETH-PERP'); F.set('ETH-PERP', { mid: undefined, mark: 100, oracle: 100, dayNtlVlm: 5e8 });
  F.setBook('ETH-PERP', [[99.9, 10]], [[100, 10]], t0 - 10);
  F.setBook('ETH-PERP', [[104.9, 10]], [[105, 10]], t0 + 100);
  F.setBook('ETH-PERP', [[109.9, 10]], [[110, 10]], t0 + 350);
  F.Q.get('ETH-PERP').mid = undefined;
  const r = await E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'buy', sz: 1 }));
  near(r.fills[0].px, 110, 1e-9, 'the first book at or after +300 ms'); assert.ok(clock.now() - t0 >= 350, 'waited for that book');
  // no new book comes: refused after bookMaxAge, no order made
  const t1 = clock.now();
  await assert.rejects(E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'sell', sz: 1 })), (e) => e.status === 409 && /no live order book/.test(e.message));
  assert.ok(clock.now() - t1 >= 1300 && clock.now() - t1 < 1500, 'waited delay + max age: ' + (clock.now() - t1));
  assert.equal((await db.all("SELECT 1 FROM trade_orders WHERE acct_id=$1 AND market='ETH-PERP'", [A.id])).length, 1);
  // a limit that crosses at submit is delayed too; when the book has moved away by then it just rests (no fill at the old price)
  const t2 = clock.now(); F.setBook('ETH-PERP', [[109.9, 10]], [[110, 10]], t2); F.setBook('ETH-PERP', [[111.9, 10]], [[112, 10]], t2 + 320);
  const l = await E.placeOrder(A.id, lim({ market: 'ETH-PERP', side: 'buy', sz: 1, px: 110.5 }));
  assert.equal(l.order.status, 'open'); assert.equal(l.fills.length, 0);
  // the defaults: 1 s book age and a 300 ms delay
  assert.equal(ENG.DEF.bookMaxAge, 1000); assert.equal(ENG.DEF.execDelayMs, 300); assert.equal(ENG.DEF.depthWindowMs, 3000);
  F.live = true;
});

T2('config: kv trade.cfg bookMaxAge still overrides the 1 s default; lists are read as lists', async () => {
  const old = await db.one("SELECT v FROM kv WHERE k='trade.cfg'");
  try {
    await db.q("INSERT INTO kv(k,v) VALUES('trade.cfg',$1) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v", [JSON.stringify({ bookMaxAge: 2500, thinMarkets: ['DOGE-PERP'], thinMaxLev: 'x' })]);
    const E2 = ENG.create({ db, feed: F, markets: {}, clock, scope: async () => TIDS, audit: async () => {} }); const c = await E2.config();
    assert.equal(c.bookMaxAge, 2500); assert.equal(c.execDelayMs, 300); assert.deepEqual(c.thinMarkets, ['DOGE-PERP']); assert.equal(c.thinMaxLev, 3, 'a bad value keeps the default'); E2.stop();
  } finally {
    if (old) await db.q("UPDATE kv SET v=$1 WHERE k='trade.cfg'", [JSON.stringify(old.v)]); else await db.q("DELETE FROM kv WHERE k='trade.cfg'");
  }
});

T2('resting limits: fill only the size shown at their price, the rest later; best price then oldest first', async () => {
  clock.add(10000); btcBook(); const A = await practice();
  const r = await E.placeOrder(A.id, lim({ market: 'BTC-PERP', side: 'buy', sz: 5, px: 99 })); assert.equal(r.order.status, 'open');
  mid('BTC-PERP', 98.95); F.setBook('BTC-PERP', [[98.8, 10]], [[98.9, 2], [99, 1], [99.1, 10]]);
  await E.processMarket('BTC-PERP'); let o = await order(r.order.id); near(+o.filled_sz, 3, 1e-9, 'the size at or through 99'); assert.equal(o.status, 'open');
  await E.processMarket('BTC-PERP'); near(+(await order(r.order.id)).filled_sz, 3, 1e-9, 'the same touch does not fill again');
  clock.add(3000); await E.processMarket('BTC-PERP'); o = await order(r.order.id); near(+o.filled_sz, 5); assert.equal(o.status, 'filled');
  const f = await fillsOf(o.id); assert.deepEqual(f.map((x) => [+x.sz, +x.px, x.liquidity]), [[3, 99, 'maker'], [2, 99, 'maker']]);
  // priority: 99.5 (older), 99.5 (newer), then 99, with one unit shown per touch
  clock.add(10000); btcBook(); const B = await practice();
  const o1 = (await E.placeOrder(B.id, lim({ market: 'BTC-PERP', side: 'buy', sz: 1, px: 99 }))).order.id;
  const o2 = (await E.placeOrder(B.id, lim({ market: 'BTC-PERP', side: 'buy', sz: 1, px: 99.5 }))).order.id;
  const o3 = (await E.placeOrder(B.id, lim({ market: 'BTC-PERP', side: 'buy', sz: 1, px: 99.5 }))).order.id;
  mid('BTC-PERP', 98.95); F.setBook('BTC-PERP', [[98.9, 10]], [[99, 1], [100, 50]]);
  const seq = [];
  for (let i = 0; i < 3; i++) { await E.processMarket('BTC-PERP'); for (const id of [o1, o2, o3]) if ((await order(id)).status === 'filled' && !seq.includes(id)) seq.push(id); clock.add(3000); }
  assert.deepEqual(seq, [o2, o3, o1]);
});

T2('stops: TP/SL walk the book within the slippage bound; the rest keeps closing on the next prices, not at the last level', async () => {
  clock.add(10000); F.live = true; mid('BTC-PERP', 100); F.setBook('BTC-PERP', [[99.9, 100]], [[100, 100]]); const A = await practice();
  const e = await E.placeOrder(A.id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 5, sl: 95 })); near(e.fills[0].px, 100);
  const sl = await db.one("SELECT * FROM trade_orders WHERE parent_id=$1 AND type='sl'", [e.order.id]); assert.equal(sl.status, 'open');
  // the drop: 2 + 2 shown within 5% of 94, the rest far below
  mid('BTC-PERP', 94); F.setBook('BTC-PERP', [[93.9, 2], [93.5, 2], [80, 100]], [[94.1, 100]]);
  await E.processMarket('BTC-PERP');
  let o = await order(sl.id); near(+o.filled_sz, 4); assert.equal(o.status, 'open'); assert.match(o.reason, /closes as the book allows/);
  near(+(await fillsOf(sl.id))[0].px, (93.9 * 2 + 93.5 * 2) / 4, 1e-9, 'walked'); assert.ok(!(await fillsOf(sl.id)).some((f) => +f.px === 80), 'never at the far level');
  near(+(await db.one('SELECT sz FROM trade_positions WHERE acct_id=$1', [A.id])).sz, 1);
  // the mark recovers above the trigger: the started stop still closes the rest
  clock.add(3000); mid('BTC-PERP', 96); F.setBook('BTC-PERP', [[95.9, 10]], [[96.1, 10]]); await E.processMarket('BTC-PERP');
  o = await order(sl.id); assert.equal(o.status, 'filled'); near(+(await fillsOf(sl.id))[1].px, 95.9);
  assert.equal(await db.one('SELECT 1 FROM trade_positions WHERE acct_id=$1', [A.id]), null);
});

T2('leverage: lowering it with limits waiting re-checks their margin (refused, nothing changed); a change that fits moves the orders too', async () => {
  clock.add(10000); F.live = true; mid('BTC-PERP', 100); F.setBook('BTC-PERP', [[99.9, 1000]], [[100, 1000]]); const A = await practice();
  const big = await E.placeOrder(A.id, lim({ market: 'BTC-PERP', side: 'buy', sz: 900, px: 99 }));
  let st = await E.state(A.id); near(st.sum.reserved, 900 * 99 / 10);
  await assert.rejects(E.setLeverage(A.id, 'BTC-PERP', 5), /Not enough margin to lower leverage to 5×: your open orders in BTC-USD need \$8,910\.00 more.*Cancel some of those orders/);
  assert.equal((await order(big.order.id)).lev, 10); assert.equal((await E.state(A.id)).acct.lev['BTC-PERP'], undefined, 'nothing changed');
  await E.setLeverage(A.id, 'BTC-PERP', 20); assert.equal((await order(big.order.id)).lev, 20); near((await E.state(A.id)).sum.reserved, 900 * 99 / 20);
  await E.cancel(A.id, big.order.id);
  const small = await E.placeOrder(A.id, lim({ market: 'BTC-PERP', side: 'buy', sz: 50, px: 99 }));
  await E.setLeverage(A.id, 'BTC-PERP', 2); assert.equal((await order(small.order.id)).lev, 2); st = await E.state(A.id); near(st.sum.reserved, 50 * 99 / 2);
  mid('BTC-PERP', 98.95); F.setBook('BTC-PERP', [[98.8, 1000]], [[98.9, 1000]]); await E.processMarket('BTC-PERP');
  st = await E.state(A.id); assert.equal(st.sum.positions[0].lev, 2); near(st.sum.used, 50 * 98.95 / 2); assert.ok(st.sum.free >= 0);
});

T2('thin markets: lower leverage for everyone and a 0.25% open-interest cap for prop accounts; limits() tells the ticket', async () => {
  clock.add(10000); F.live = true;
  mid('ETH-PERP', 50, { dayNtlVlm: 2e6, oi: 10000 }); F.setBook('ETH-PERP', [[49.95, 1000]], [[50, 1000]]);
  mid('SOL-PERP', 20, { dayNtlVlm: 5e8, oi: 1e6 }); F.setBook('SOL-PERP', [[19.99, 1000]], [[20, 1000]]);
  mid('XYZ-NVDA-PERP', 180, { dayNtlVlm: 5e8, oi: 1e6 }); F.setBook('XYZ-NVDA-PERP', [[179.9, 1000]], [[180, 1000]]);
  mid('BTC-PERP', 100, { dayNtlVlm: 5e8, oi: 10000 }); F.setBook('BTC-PERP', [[99.9, 1000]], [[100, 1000]]);
  assert.equal(E.thinOf(F.instrument('ETH-PERP')), 'volume'); assert.equal(E.thinOf(F.instrument('SOL-PERP')), 'list'); assert.equal(E.thinOf(F.instrument('XYZ-NVDA-PERP')), 'dex'); assert.equal(E.thinOf(F.instrument('BTC-PERP')), null);
  // no volume known yet (cold start): not judged on volume
  const vol = F.Q.get('ETH-PERP').dayNtlVlm; F.Q.get('ETH-PERP').dayNtlVlm = undefined; assert.equal(E.thinOf(F.instrument('ETH-PERP')), null); F.Q.get('ETH-PERP').dayNtlVlm = vol;
  const P = await practice();
  await assert.rejects(E.setLeverage(P.id, 'ETH-PERP', 5), /1× to 3× \(a thin market\)/); await E.setLeverage(P.id, 'ETH-PERP', 3);
  assert.equal(E.marketMaxLev(F.instrument('ETH-PERP')), 3); assert.equal(E.marketMaxLev(F.instrument('BTC-PERP')), 20);
  let L = await E.limits(P.id, 'ETH-PERP'); assert.deepEqual([L.maxLev, L.thin, L.thinMaxLev, L.oiCap], [3, 'volume', 3, null]);
  L = await E.limits(null, 'BTC-PERP'); assert.deepEqual([L.maxLev, L.thin, L.oiCap, L.execDelayMs], [20, null, null, 300]);
  await assert.rejects(E.limits(null, 'NOPE-PERP'), /not available/);
  // prop: BTC/ETH class 10x is cut to 3x; the 1% OI cap is cut to 0.25% (10,000 OI -> 25)
  const A = await prop();
  L = await E.limits(A.id, 'ETH-PERP'); assert.deepEqual([L.maxLev, L.oiPct, L.oiCap, L.oiCapUsd, L.thinOiPct], [3, 0.25, 25, 1250, 0.25]);
  L = await E.limits(A.id, 'BTC-PERP'); assert.deepEqual([L.maxLev, L.oiPct, L.oiCap, L.thin], [10, 1, 100, null]);
  await assert.rejects(E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'buy', sz: 26 })), /at most 25 .*0\.25% of its open interest/);
  await E.placeOrder(A.id, mkt({ market: 'ETH-PERP', side: 'buy', sz: 25 }));
  // resting limits are checked again at the fill against the thin cap
  const A2 = await prop();
  const x = await E.placeOrder(A2.id, lim({ market: 'ETH-PERP', side: 'buy', sz: 20, px: 49 })); const y = await E.placeOrder(A2.id, lim({ market: 'ETH-PERP', side: 'buy', sz: 20, px: 49 }));
  mid('ETH-PERP', 48.95, { dayNtlVlm: 2e6, oi: 10000 }); F.setBook('ETH-PERP', [[48.8, 1000]], [[48.9, 1000]]); await E.processMarket('ETH-PERP');
  const sx = await order(x.order.id), sy = await order(y.order.id); assert.equal(sx.status, 'filled'); assert.equal(sy.status, 'cancelled'); assert.match(sy.reason, /at most 25/);
  // a per-market setting on the control board (kv trade.markets) wins over the thin cap
  const EM = ENG.create({ db, feed: F, cfg: CFG, markets: { 'ETH-PERP': { oiPct: 0.005 } }, clock, scope: async () => TIDS, audit: async () => {} });
  L = await EM.limits(A.id, 'ETH-PERP'); assert.deepEqual([L.oiPct, L.oiCap], [0.5, 50]); EM.stop();
  // the per-class 0 (forex) stays 0 on a thin market
  F.add('XYZ-EUR-PERP', { sym: 'EUR', cat: 'fx', dex: 'xyz', szDec: 1, hlMaxLev: 20, maxLev: 20 }); mid('XYZ-EUR-PERP', 1.1, { dayNtlVlm: 5e8 });
  assert.equal((await E.limits(A.id, 'XYZ-EUR-PERP')).maxLev, 0);
});
