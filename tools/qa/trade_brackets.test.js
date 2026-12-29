#!/usr/bin/env node
// SkyX (our engine): take profit levels ("brackets"). An entry order may carry up to 3 sized take profit legs (shares of
// the entry, the last takes the rest) re-sized on each entry fill, never growing with adds and never closing more than is open; a later
// whole-position take profit replaces them (newest wins); TP1 may move the stop loss to break-even and / or make it a trailing stop.
// Local database only, with a fake feed (nothing reaches Hyperliquid):
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/trade_brackets.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const ENG = require('../../server/trade/engine');
const R = require('../../server/rules');

class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 20, maxLev: 20 }, o)); }
  set(id, q) { this.Q.set(id, Object.assign({ id, funding: 0, halted: false, haltWhy: '' }, this.Q.get(id) || {}, q)); }
  setBook(id, bids, asks) { this.B.set(id, { bids, asks, t: Date.now() }); const q = this.Q.get(id) || {}; this.set(id, { bid: bids[0][0], ask: asks[0][0], mid: q.mid || (bids[0][0] + asks[0][0]) / 2 }); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
const ladder = (px, step, sz, n, dir) => Array.from({ length: n }, (_, i) => [+(px + dir * i * step).toFixed(6), sz]);
let db, E, F; const USERS = [];
const CFG = { startBalance: 10000, takerBps: 5, makerBps: 2, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e6, bookMaxAge: 3000, execDelayMs: 0, depthWindowMs: 0 };
const MINE = async () => (await db.all('SELECT id FROM trade_accounts WHERE user_id = ANY($1::bigint[])', [USERS])).map((r) => r.id);
async function mkUser() { const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 8); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','Brackets Test','trader') RETURNING id", ['T-BR' + tag, 'trade-brk-' + tag + '@example.test']); USERS.push(u.id); return u.id; }
const practice = async () => (await E.ensurePractice(await mkUser())).id;
function rulesOf(o = {}) {
  const S = Object.assign({ v: 1, mode: 'perps', kind: 'eval', start: 10000, target: 1000, dll: 300, maxLoss: 400, ddType: 'static', dllMode: 'breach', dllBase: 'dayStartEquity', day: 'UTC', lev: { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 }, top10: R.PERPS_TOP10.slice(), oiPct: 1 }, o);
  S.lines = { max: S.maxLoss ? S.start - S.maxLoss : null, target: S.kind === 'eval' && S.target ? S.start + S.target : null };
  return S;
}
async function prop(rules) { const uid = await mkUser(); const fsId = 'QA-BR-' + Math.random().toString(36).slice(2, 10).toUpperCase(); return (await db.tx((t) => E.openProp(t, { fsAccount: fsId, userId: uid, kind: 'eval', start: 10000, rules: rulesOf(rules || {}) }))).id; }
const cid = () => 'c' + Math.random().toString(36).slice(2, 12) + 'x';
const market = (o) => Object.assign({ cid: cid(), type: 'market', market: 'BTC-PERP' }, o);
const limit = (o) => Object.assign({ cid: cid(), type: 'limit', market: 'BTC-PERP' }, o);
function prices(mid = 100) { F.set('BTC-PERP', { mid, mark: mid, oracle: mid, halted: false, haltWhy: '', funding: 0, oi: 1e7 }); F.setBook('BTC-PERP', ladder(+(mid - 0.1).toFixed(6), 0.1, 5, 30, -1), ladder(+(mid + 0.1).toFixed(6), 0.1, 5, 30, 1)); F.set('BTC-PERP', { mid }); }
const tick = async (mid, eng = E) => { prices(mid); await eng.processMarket('BTC-PERP'); };
const sls = (A) => db.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND type='sl' AND status='open' ORDER BY id", [A]);
const one = async (A) => { const L = await sls(A); assert.equal(L.length, 1, 'exactly one open stop loss'); return L[0]; };
const trig = async (A) => +(await one(A)).trigger_px;
const posSz = async (A) => { const p = (await E.state(A)).sum.positions[0]; return p ? +p.sz : 0; };
const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });
const PX = (value, activation) => (activation != null ? { by: 'px', value, activation } : { by: 'px', value });
const T2 = DB_OK ? test : test.skip;
test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC', szDec: 3, hlMaxLev: 20, maxLev: 20 }); prices();
  E = ENG.create({ db, feed: F, cfg: CFG, scope: MINE, audit: async () => {} });
});
test.after(async () => { if (DB_OK) { await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await db.end(); } });

const legs = (A) => db.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND leg_pct IS NOT NULL ORDER BY id", [A]);
const legView = async (A) => (await legs(A)).map((x) => [x.leg_no, x.status, +x.sz, +x.filled_sz]);
const L2 = [{ px: 105, pct: 50 }, { px: 110, pct: 50 }];
const bell = async (A) => db.one('SELECT n.title, n.body FROM notifications n JOIN trade_accounts a ON a.user_id=n.user_id WHERE a.id=$1 ORDER BY n.id DESC LIMIT 1', [A]);
const fillsSum = async (A, side) => +(await db.one('SELECT COALESCE(sum(sz),0) AS s FROM trade_fills WHERE acct_id=$1 AND side=$2', [A, side])).s;

T2('two levels and a stop: TP1 closes half, TP2 the rest, then the stop goes with the position', async () => {
  prices(); const A = await practice();
  const r = await E.placeOrder(A, market({ side: 'buy', sz: 1, tps: L2, sl: 95 }));
  assert.deepEqual(await legView(A), [[1, 'open', 0.5, 0], [2, 'open', 0.5, 0]]);
  const st = await E.state(A); const o = st.orders.find((x) => x.type === 'tp' && x.leg && x.leg.no === 1); assert.deepEqual(o.leg, { no: 1, pct: 50 }); assert.equal(o.then, null);
  await tick(105); assert.equal(await posSz(A), 0.5);
  const l1 = (await legs(A))[0]; assert.equal(l1.status, 'filled'); assert.equal(l1.reason, 'Take profit 1 triggered at mark 105');
  assert.equal(await trig(A), 95, 'the stop still covers the rest');
  await tick(110); assert.equal(await posSz(A), 0);
  assert.equal((await db.one("SELECT status, reason FROM trade_orders WHERE parent_id=$1 AND type='sl'", [r.order.id])).reason, 'Position closed');
});

T2('refusals: shares, count, sides, order, both kinds, options without levels, a level too small', async () => {
  prices(); const A = await practice();
  await rejects(E.placeOrder(A, market({ side: 'buy', sz: 1, tps: [{ px: 105, pct: 50 }, { px: 110, pct: 40 }] })), /^The take profit levels must add up to 100% of the order\.$/);
  await rejects(E.placeOrder(A, market({ side: 'buy', sz: 1, tps: [{ px: 101, pct: 25 }, { px: 102, pct: 25 }, { px: 103, pct: 25 }, { px: 104, pct: 25 }] })), /^You can set at most 3 take profit levels\.$/);
  await rejects(E.placeOrder(A, market({ side: 'buy', sz: 1, tps: [{ px: 99, pct: 50 }, { px: 110, pct: 50 }] })), /^Take profit 1 must be above the entry price for a long\.$/);
  await rejects(E.placeOrder(A, market({ side: 'buy', sz: 1, tps: [{ px: 110, pct: 50 }, { px: 105, pct: 50 }] })), /^Take profit levels must go from the nearest to the farthest \(TP1 nearest\)\.$/);
  await rejects(E.placeOrder(A, market({ side: 'buy', sz: 1, tps: L2, tp: 108 })), /^Choose one take profit price or take profit levels, not both\.$/);
  await rejects(E.placeOrder(A, market({ side: 'buy', sz: 1, beAfterTp1: true })), /^Break-even and trailing after TP1 need take profit levels\.$/);
  await rejects(E.placeOrder(A, market({ side: 'buy', sz: 0.1, tps: [{ px: 105, pct: 0.5 }, { px: 110, pct: 99.5 }] })), /^Take profit 1 is too small: 0.5% of 0.1 BTC is below the smallest size \(0.001\)\.$/);
  await rejects(E.placeOrder(A, market({ side: 'buy', sz: 1, tps: [{ px: 105 }, { px: 110, pct: 100 }] })), /^Enter a size above 0% for each take profit level\.$/);
  await rejects(E.placeOrder(A, market({ side: 'buy', sz: 1, tps: L2, trailAfterTp1: { by: 'pct', value: 70 } })), /between 0.1% and 50%/);
  assert.equal(await posSz(A), 0, 'nothing was placed');
});

T2('partial entry fills re-size the levels from what filled; the last takes the rest', async () => {
  prices(); const A = await practice();
  const lim = await E.placeOrder(A, limit({ side: 'buy', sz: 2, px: 99, tps: [{ px: 105, pct: 30 }, { px: 110, pct: 30 }, { px: 115, pct: 40 }] }));
  assert.deepEqual(await legView(A), [[1, 'waiting', 0.6, 0], [2, 'waiting', 0.6, 0], [3, 'waiting', 0.8, 0]]);
  F.set('BTC-PERP', { mid: 99.05, mark: 99.05 }); F.setBook('BTC-PERP', ladder(98.9, 0.1, 5, 30, -1), [[99, 1.001], [99.5, 50]]); F.set('BTC-PERP', { mid: 99.05, mark: 99.05 });
  await E.processMarket('BTC-PERP');
  assert.deepEqual(await legView(A), [[1, 'open', 0.3, 0], [2, 'open', 0.3, 0], [3, 'open', 0.401, 0]], '1.001 filled: 0.3 / 0.3 / the rest');
  F.setBook('BTC-PERP', ladder(98.9, 0.1, 5, 30, -1), [[99, 5], [99.5, 50]]); F.set('BTC-PERP', { mid: 99.05, mark: 99.05 });
  await E.processMarket('BTC-PERP');
  assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [lim.order.id])).status, 'filled');
  assert.deepEqual(await legView(A), [[1, 'open', 0.6, 0], [2, 'open', 0.6, 0], [3, 'open', 0.8, 0]]);
});

T2('adds do not grow the levels; the rest of the position stays open with its stop', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1, tps: L2, sl: 95 }));
  await E.placeOrder(A, market({ side: 'buy', sz: 1 }));
  assert.equal(await posSz(A), 2); assert.deepEqual(await legView(A), [[1, 'open', 0.5, 0], [2, 'open', 0.5, 0]]);
  await tick(110); assert.equal(await posSz(A), 1, 'both levels closed their 1; the add stays');
  assert.equal(await trig(A), 95);
});

T2('never over-close: after a manual partial close the levels close only what is left', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1, tps: L2 }));
  await E.placeOrder(A, market({ side: 'sell', sz: 0.8, reduceOnly: true }));
  assert.equal(await posSz(A), 0.2);
  await tick(110);
  assert.equal(await posSz(A), 0); assert.equal(await fillsSum(A, 'sell'), 1, 'sold exactly what was bought');
  assert.deepEqual((await legs(A)).map((x) => [x.status, +x.filled_sz]), [['filled', 0.2], ['cancelled', 0]], 'TP1 closed the 0.2 left; TP2 went with the flat position');
  assert.equal((await legs(A)).filter((x) => x.status === 'open').length, 0, 'no level left open on a flat position');
});

T2('a flip sizes the new side\'s levels from the part that opened it', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1 }));
  await E.placeOrder(A, market({ side: 'sell', sz: 3, tps: [{ px: 95, pct: 50 }, { px: 90, pct: 50 }] }));
  assert.equal(await posSz(A), -2);
  assert.deepEqual(await legView(A), [[1, 'open', 1, 0], [2, 'open', 1, 0]]);
});

T2('newest wins: a whole-position take profit (dialog or an entry\'s own) replaces the levels; levels replace an older whole one', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1, tps: L2 }));
  await E.setPositionTpSl(A, 'BTC-PERP', { tp: 108 });
  assert.deepEqual((await legs(A)).map((x) => [x.status, x.reason]), [['cancelled', 'Replaced by a new take profit'], ['cancelled', 'Replaced by a new take profit']]);
  // levels on a new entry replace the whole-position take profit
  const m = await E.placeOrder(A, market({ side: 'buy', sz: 1, tps: [{ px: 104, pct: 50 }, { px: 112, pct: 50 }] }));
  assert.deepEqual(m.replaced.map((x) => [x.type, x.trig]), [['tp', 108]]);
  // an entry with its own whole-position take profit replaces those levels; the bell names them
  const m2 = await E.placeOrder(A, market({ side: 'buy', sz: 1, tp: 107 }));
  assert.deepEqual(m2.replaced.map((x) => [x.type, x.trig]), [['tp', 104], ['tp', 112]]);
  assert.match((await bell(A)).body, /the position's previous take profit 1 at \$104 and take profit 2 at \$112 were cancelled/);
  assert.deepEqual((await db.all("SELECT trigger_px, sz FROM trade_orders WHERE acct_id=$1 AND type='tp' AND status='open'", [A])).map((x) => [+x.trigger_px, x.sz]), [[107, null]]);
  // a partly filled entry: the dialog's take profit replaces its levels, and its later fills bring none back
  const B = await practice();
  const lim = await E.placeOrder(B, limit({ side: 'buy', sz: 2, px: 99, tps: L2 }));
  F.set('BTC-PERP', { mid: 99.05, mark: 99.05 }); F.setBook('BTC-PERP', ladder(98.9, 0.1, 5, 30, -1), [[99, 1], [99.5, 50]]); F.set('BTC-PERP', { mid: 99.05, mark: 99.05 });
  await E.processMarket('BTC-PERP');
  await E.setPositionTpSl(B, 'BTC-PERP', { tp: 108 });
  F.setBook('BTC-PERP', ladder(98.9, 0.1, 5, 30, -1), [[99, 5], [99.5, 50]]); F.set('BTC-PERP', { mid: 99.05, mark: 99.05 });
  await E.processMarket('BTC-PERP');
  assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [lim.order.id])).status, 'filled');
  assert.equal((await legs(B)).filter((x) => x.status === 'open' || x.status === 'waiting').length, 0);
  await tick(108); assert.equal(await posSz(B), 0, 'the whole-position take profit closed all 2');
});

T2('break-even after TP1: the stop moves to the entry price in the same transaction; it is kept when already tighter', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1, tps: L2, sl: 95, beAfterTp1: true }));
  const l1 = (await legs(A))[0]; assert.deepEqual(l1.on_fill, { be: true });
  await tick(105);
  const s = await one(A); assert.equal(+s.trigger_px, 100.1); assert.equal(s.trail_by, null); assert.equal(s.reason, 'Set by take profit 1 (break-even)');
  assert.equal((await db.one("SELECT reason FROM trade_orders WHERE acct_id=$1 AND type='sl' AND trigger_px=95", [A])).reason, 'Moved to break-even after take profit 1');
  const b = await bell(A); assert.equal(b.title, 'Stop loss moved on BTC-USD'); assert.equal(b.body, 'Take profit 1 on BTC-USD filled, so your stop loss moved to break-even at $100.1.');
  const au = await db.one("SELECT meta FROM audit WHERE target=$1 AND action='trade.order.after_tp1'", ['T' + A]); assert.equal(au.meta.done, 'break_even'); assert.equal(au.meta.level, 100.1);
  await tick(100); assert.equal(await posSz(A), 0, 'the rest closed at break-even');
  // a trailing stop already above the entry: kept
  prices(); const B = await practice();
  await E.placeOrder(B, market({ side: 'buy', sz: 1, tps: L2, trail: { by: 'px', value: 2 }, beAfterTp1: true }));
  await tick(104.9); assert.equal(await trig(B), 102.9);
  await tick(105); const sb = await one(B); assert.equal(sb.trail_by, 'px'); assert.equal(+sb.trigger_px, 103);
  assert.equal((await db.one("SELECT meta FROM audit WHERE target=$1 AND action='trade.order.after_tp1'", ['T' + B])).meta.done, 'kept');
});

T2('trailing after TP1: the stop becomes a trailing stop from the mark, never looser than before; with break-even it never goes below the entry', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1, tps: L2, sl: 95, trailAfterTp1: { by: 'pct', value: 1 } }));
  await tick(105);
  let s = await one(A); assert.equal(s.trail_by, 'pct'); assert.equal(+s.trigger_px, 103.95); assert.equal(+s.trail_ext, 105);
  assert.equal((await bell(A)).body, 'Take profit 1 on BTC-USD filled, so your stop loss is now a trailing stop at $103.95, trailing the mark price by 1%.');
  await tick(107); assert.equal(await trig(A), 105.93);
  await tick(105.9); assert.equal(await posSz(A), 0);
  // both: a wide trail starts at break-even, not below it
  prices(); const B = await practice();
  await E.placeOrder(B, market({ side: 'buy', sz: 1, tps: L2, sl: 95, beAfterTp1: true, trailAfterTp1: { by: 'pct', value: 10 } }));
  await tick(105); s = await one(B); assert.equal(+s.trigger_px, 100.1); assert.equal(s.trail_by, 'pct');
  assert.match((await bell(B)).body, /trailing the mark price by 10% and never below break-even\.$/);
  assert.equal((await sls(B)).length, 1, 'never two stops, never none');
});

T2('restart: the levels and TP1\'s options are read from the database by a new engine', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1, tps: L2, sl: 95, beAfterTp1: true }));
  const E2 = ENG.create({ db, feed: F, cfg: CFG, scope: MINE, audit: async () => {} });
  try { await E2.refresh(A); await tick(105, E2); assert.equal(await posSz(A), 0.5); assert.equal(await trig(A), 100.1); } finally { E2.stop(); }
});

T2('prop account: a breach cancels the levels with everything else', async () => {
  prices(); const A = await prop();
  await E.placeOrder(A, market({ side: 'buy', sz: 10, tps: L2 }));
  await tick(65); await E.enforce(A);
  assert.equal((await db.one('SELECT status FROM trade_accounts WHERE id=$1', [A])).status, 'breached');
  assert.deepEqual((await legs(A)).map((x) => x.status), ['cancelled', 'cancelled']);
});

T2('TP1 fills between two entry fills: the last level still takes the whole rest, and TP1 is not reopened', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, limit({ side: 'buy', sz: 2, px: 99, tps: L2 }));
  F.set('BTC-PERP', { mid: 99.05, mark: 99.05 }); F.setBook('BTC-PERP', ladder(98.9, 0.1, 5, 30, -1), [[99, 1], [99.5, 50]]); F.set('BTC-PERP', { mid: 99.05, mark: 99.05 });
  await E.processMarket('BTC-PERP');
  assert.deepEqual(await legView(A), [[1, 'open', 0.5, 0], [2, 'open', 0.5, 0]]);
  await tick(105); assert.equal(await posSz(A), 0.5);
  assert.deepEqual(await legView(A), [[1, 'filled', 0.5, 0.5], [2, 'open', 0.5, 0]]);
  F.set('BTC-PERP', { mid: 99.05, mark: 99.05 }); F.setBook('BTC-PERP', ladder(98.9, 0.1, 5, 30, -1), [[99, 5], [99.5, 50]]); F.set('BTC-PERP', { mid: 99.05, mark: 99.05 });
  await E.processMarket('BTC-PERP');
  assert.equal(await posSz(A), 1.5);
  assert.deepEqual(await legView(A), [[1, 'filled', 0.5, 0.5], [2, 'open', 1.5, 0]], 'TP2 covers the 1.5 left');
  await tick(110); assert.equal(await posSz(A), 0);
});

T2('a market entry that fills only in part: a level left with nothing to close is cancelled, not left waiting', async () => {
  prices(); const A = await practice();
  F.setBook('BTC-PERP', ladder(99.9, 0.1, 5, 30, -1), [[100.1, 0.101], [200, 50]]); F.set('BTC-PERP', { mid: 100, mark: 100 });
  // a bigger order than the book holds is refused up front (trade_depth.test.js), so the part fill comes from depth that left
  // between the order's arrival (a deep book: it passes the size check) and its fill on the book received after the delay
  const F2 = Object.create(F); let n = 0;
  F2.bookFor = async (id) => { const b = await F.bookFor(id); return n++ === 0 ? Object.assign({}, b, { asks: [[100.1, 5]] }) : b; };
  const E2 = ENG.create({ db, feed: F2, cfg: Object.assign({}, CFG, { execDelayMs: 1 }), scope: MINE, audit: async () => {} });
  const r = await E2.placeOrder(A, market({ side: 'buy', sz: 1, tps: [{ px: 105, pct: 0.5 }, { px: 110, pct: 99.5 }] }));
  assert.equal(r.order.status, 'cancelled'); assert.equal(await posSz(A), 0.101);
  const v = (await legs(A)).map((x) => [x.leg_no, x.status, +x.sz, x.reason]);
  assert.deepEqual(v, [[1, 'cancelled', 0, 'Cancelled: its share of what filled was below the smallest order size'], [2, 'open', 0.101, '']]);
});

T2('moving a level keeps TP1 nearest; a stop that has started to fill is left alone by TP1 (audited)', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1, tps: [{ px: 105, pct: 30 }, { px: 110, pct: 30 }, { px: 115, pct: 40 }] }));
  const L = await legs(A);
  await rejects(E.modifyOrder(A, L[0].id, { trigger: 111 }), /^Take profit levels must go from the nearest to the farthest \(TP1 nearest\)\.$/);
  await rejects(E.modifyOrder(A, L[2].id, { trigger: 109 }), /TP1 nearest/);
  await E.modifyOrder(A, L[1].id, { trigger: 112 }); assert.equal(+(await legs(A))[1].trigger_px, 112);
  // TP1 with break-even, while the stop is part way through closing
  prices(); const B = await practice();
  await E.placeOrder(B, market({ side: 'buy', sz: 1, tps: L2, sl: 99, beAfterTp1: true }));
  await db.q("UPDATE trade_orders SET filled_sz=0.1 WHERE acct_id=$1 AND type='sl' AND status='open'", [B]);
  await tick(105);
  const au = await db.one("SELECT meta FROM audit WHERE target=$1 AND action='trade.order.after_tp1'", ['T' + B]);
  assert.equal(au.meta.done, 'skipped'); assert.equal(au.meta.why, 'the stop loss has started to fill');
});

T2('a whole-position take profit replaces the rest of a level that has started to fill (newest wins)', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1, tps: L2 }));
  // TP1 triggers on a thin book: 0.2 of its 0.5 closes
  F.set('BTC-PERP', { mid: 105, mark: 105 }); F.setBook('BTC-PERP', [[104.9, 0.2], [80, 50]], [[105.1, 5]]); F.set('BTC-PERP', { mid: 105, mark: 105 });
  await E.processMarket('BTC-PERP');
  assert.deepEqual(await legView(A), [[1, 'open', 0.5, 0.2], [2, 'open', 0.5, 0]]);
  prices(104); await E.setPositionTpSl(A, 'BTC-PERP', { tp: 108 });
  assert.deepEqual((await legs(A)).map((x) => [x.status, +x.filled_sz]), [['cancelled', 0.2], ['cancelled', 0]]);
  await tick(108); assert.equal(await posSz(A), 0, 'the new take profit closed the 0.8 left');
});
