#!/usr/bin/env node
// FundedSky Trade (our engine): trailing stops. A trailing stop is the position's stop loss (type 'sl', whole position) whose trigger
// the price loop moves with each new best mark, by a price distance or a percent, never back; optional activation price (it waits at
// its starting level until then). It triggers on the mark and fills like a stop (book walk within maxSlipPct), follows the one
// stop loss per position rule, survives a restart and a day roll, and goes with a flip, a close or a breach.
// Local database only, with a fake feed (nothing reaches Hyperliquid):
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/trade_trailing.test.js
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
async function mkUser() { const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 8); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','Trailing Test','trader') RETURNING id", ['T-TR' + tag, 'trade-trail-' + tag + '@example.test']); USERS.push(u.id); return u.id; }
const practice = async () => (await E.ensurePractice(await mkUser())).id;
function rulesOf(o = {}) {
  const S = Object.assign({ v: 1, mode: 'perps', kind: 'eval', start: 10000, target: 1000, dll: 300, maxLoss: 400, ddType: 'static', dllMode: 'breach', dllBase: 'dayStartEquity', day: 'UTC', lev: { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 }, top10: R.PERPS_TOP10.slice(), oiPct: 1 }, o);
  S.lines = { max: S.maxLoss ? S.start - S.maxLoss : null, target: S.kind === 'eval' && S.target ? S.start + S.target : null };
  return S;
}
async function prop(rules) { const uid = await mkUser(); const fsId = 'QA-TR-' + Math.random().toString(36).slice(2, 10).toUpperCase(); return (await db.tx((t) => E.openProp(t, { fsAccount: fsId, userId: uid, kind: 'eval', start: 10000, rules: rulesOf(rules || {}) }))).id; }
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

T2('a long position trailing by price: follows new highs, never loosens, triggers on the mark and closes the whole position', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1 }));
  const r = await E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(2) });
  assert.deepEqual(r.sl.trail, { by: 'px', value: 2, activation: null, from: 100, best: 100, active: true });
  assert.equal(+r.sl.trig, 98);
  await tick(101); assert.equal(await trig(A), 99);
  await tick(100.5); assert.equal(await trig(A), 99, 'a lower mark never moves it back');
  await tick(99.2); assert.equal(await trig(A), 99);
  await tick(103); assert.equal(await trig(A), 101);
  assert.equal(await posSz(A), 1);
  await tick(100.9);
  assert.equal(await posSz(A), 0, 'triggered at mark 100.9 (stop 101): the whole position closed');
  const o = await db.one('SELECT * FROM trade_orders WHERE id=$1', [r.sl.id]);
  assert.equal(o.status, 'filled');
  assert.equal(o.reason, 'Trailing stop triggered at mark 100.9 (its stop was at 101, best mark 103)');
  const f = await db.one("SELECT * FROM trade_fills WHERE order_id=$1", [r.sl.id]); assert.equal(f.kind, 'sl'); assert.equal(+f.px, 100.8, 'filled like a stop: the bid side walked from the best bid');
  const au = await db.one("SELECT meta FROM audit WHERE target=$1 AND action='trade.order.trail_triggered'", ['T' + A]);
  assert.equal(au.meta.trigger, 101); assert.equal(au.meta.best, 103); assert.equal(au.meta.from, 100);
  const set = await db.one("SELECT meta FROM audit WHERE target=$1 AND action='trade.order.tpsl' ORDER BY id DESC LIMIT 1", ['T' + A]);
  assert.deepEqual(set.meta.trail, { by: 'px', value: 2, activation: null, from: 100 });
});

T2('a short position trailing by percent: follows new lows only', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'sell', sz: 1 }));
  await E.setPositionTpSl(A, 'BTC-PERP', { trail: { by: 'pct', value: 1 } });
  assert.equal(await trig(A), 101);
  await tick(95); assert.equal(await trig(A), 95.95);
  await tick(95.5); assert.equal(await trig(A), 95.95, 'a higher mark never moves a short\'s stop up');
  await tick(94); assert.equal(await trig(A), 94.94);
  await tick(95); assert.equal(await posSz(A), 0, 'mark 95 >= 94.94: closed');
});

T2('activation price: waits at its starting level until the mark reaches it, then trails; before that it still protects', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1 }));
  const r = await E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(2, 105) });
  assert.equal(+r.sl.trig, 98); assert.equal(r.sl.trail.active, false); assert.equal(r.sl.trail.best, null);
  await tick(104.9); assert.equal(await trig(A), 98, 'not active yet: it does not move');
  await tick(105); const o = await one(A); assert.equal(+o.trigger_px, 103); assert.equal(+o.trail_ext, 105);
  await tick(106); assert.equal(await trig(A), 104);
  await tick(104); assert.equal(await posSz(A), 0);
  // a second position: the price falls before the activation price is reached: the starting stop closes it
  prices(); const B = await practice();
  await E.placeOrder(B, market({ side: 'buy', sz: 1 }));
  await E.setPositionTpSl(B, 'BTC-PERP', { trail: PX(2, 105) });
  await tick(97.9); assert.equal(await posSz(B), 0, 'never a moment without a stop: the starting level closed it');
});

T2('refusals: distance limits, activation side, a price and a trail together, moving it by hand, no position, engine shape', async () => {
  prices(); const A = await practice();
  await rejects(E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(2) }), /no open position/);
  await E.placeOrder(A, market({ side: 'buy', sz: 1 }));
  await rejects(E.setPositionTpSl(A, 'BTC-PERP', { trail: { by: 'pct', value: 0.05 } }), /^The trailing distance must be between 0.1% and 50%\.$/);
  await rejects(E.setPositionTpSl(A, 'BTC-PERP', { trail: { by: 'pct', value: 60 } }), /between 0.1% and 50%/);
  await rejects(E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(0.05) }), /^The trailing distance must be between 0.1% and 50% of the price \(\$0.1 to \$50 for BTC-USD right now\)\.$/);
  await rejects(E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(2, 99) }), /^The activation price must be above the mark price for a long\.$/);
  await rejects(E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(2), sl: 95 }), /^Choose a stop loss price or a trailing stop, not both\.$/);
  await rejects(E.setPositionTpSl(A, 'BTC-PERP', { trail: { by: 'ticks', value: 2 } }), /price or in percent/);
  await rejects(E.setPositionTpSl(A, 'BTC-PERP', { trail: { by: 'px', value: -1 } }), /above zero/);
  await rejects(E.placeOrder(A, market({ side: 'buy', sz: 1, sl: 95, trail: PX(2) })), /not both/);
  await rejects(E.placeOrder(A, market({ side: 'buy', sz: 1, trail: PX(2, 99) })), /^The activation price must be above the entry price for a long\.$/);
  const r = await E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(2) });
  await rejects(E.modifyOrder(A, r.sl.id, { trigger: 97 }), /^A trailing stop moves by itself and cannot be dragged or edited\. Set a new stop loss or trailing stop instead\.$/);
  assert.equal(await trig(A), 98, 'unchanged');
});

T2('one stop loss per position: a trailing stop replaces a fixed one and the other way round; an entry\'s own stop replaces a trailing one', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1, sl: 95 }));
  await E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(2) });
  let o = await one(A); assert.equal(o.trail_by, 'px'); assert.equal(+o.trigger_px, 98);
  assert.equal((await db.one("SELECT reason FROM trade_orders WHERE acct_id=$1 AND type='sl' AND trigger_px=95", [A])).reason, 'Replaced by a new stop loss');
  // the same price as the trailing stop's trigger still makes it a fixed stop
  await E.setPositionTpSl(A, 'BTC-PERP', { sl: 98 });
  o = await one(A); assert.equal(o.trail_by, null); assert.equal(+o.trigger_px, 98);
  await E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(3) });
  // an entry order with its own fixed stop: the trailing stop is replaced (bell names it)
  const m = await E.placeOrder(A, market({ side: 'buy', sz: 1, sl: 96 }));
  assert.deepEqual(m.replaced.map((x) => [x.type, x.trig]), [['sl', 97]]);
  o = await one(A); assert.equal(o.trail_by, null); assert.equal(+o.trigger_px, 96);
  const b = await db.one('SELECT n.body FROM notifications n JOIN trade_accounts a ON a.user_id=n.user_id WHERE a.id=$1 ORDER BY n.id DESC LIMIT 1', [A]);
  assert.match(b.body, /the position's previous trailing stop at \$97 was cancelled/);
  // an entry with its own trailing stop replaces the fixed one
  const m2 = await E.placeOrder(A, market({ side: 'buy', sz: 1, trail: PX(2) }));
  assert.deepEqual(m2.replaced.map((x) => [x.type, x.trig]), [['sl', 96]]);
  o = await one(A); assert.equal(o.trail_by, 'px'); assert.equal(+o.trail_base, 100.1, 'it starts from the fill price'); assert.equal(+o.trigger_px, 98.1);
  assert.equal(await posSz(A), 3);
  await tick(98); assert.equal(await posSz(A), 0, 'the trailing stop covers the whole position');
});

T2('an entry order\'s trailing stop waits for the entry, starts from its first fill, is not measured again on later fills, and covers adds', async () => {
  prices(); const A = await practice();
  const lim = await E.placeOrder(A, limit({ side: 'buy', sz: 2, px: 99, trail: PX(3) }));
  let leg = await db.one('SELECT * FROM trade_orders WHERE parent_id=$1', [lim.order.id]);
  assert.equal(leg.status, 'waiting'); assert.equal(leg.trail_base, null); assert.equal(+leg.trigger_px, 96);
  const st0 = await E.state(A); const wo = st0.orders.find((x) => String(x.id) === String(leg.id)); assert.equal(wo.trail.from, null); assert.equal(wo.trail.active, false);
  // one of two fills at 99
  F.set('BTC-PERP', { mid: 99.05, mark: 99.05 }); F.setBook('BTC-PERP', ladder(98.9, 0.1, 5, 30, -1), [[99, 1], [99.5, 50]]); F.set('BTC-PERP', { mid: 99.05, mark: 99.05 });
  await E.processMarket('BTC-PERP');
  leg = await db.one('SELECT * FROM trade_orders WHERE id=$1', [leg.id]);
  assert.equal(leg.status, 'open'); assert.equal(+leg.trail_base, 99); assert.equal(+leg.trigger_px, 96); assert.equal(+leg.trail_ext, 99);
  await tick(101); assert.equal(await trig(A), 98);
  // the rest fills at 99 later (the mark has not reached the stop): the stop is not measured again from that fill
  F.set('BTC-PERP', { mid: 99.05, mark: 99.05 }); F.setBook('BTC-PERP', ladder(98.9, 0.1, 5, 30, -1), [[99, 5], [99.5, 50]]); F.set('BTC-PERP', { mid: 99.05, mark: 99.05 });
  await E.processMarket('BTC-PERP');
  assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [lim.order.id])).status, 'filled');
  assert.equal(await posSz(A), 2); assert.equal(await trig(A), 98); assert.equal(+(await one(A)).trail_base, 99);
  // an add without a stop of its own: the trailing stop covers it
  await tick(100); await E.placeOrder(A, market({ side: 'buy', sz: 1 })); assert.equal(await posSz(A), 3);
  await tick(97.9); assert.equal(await posSz(A), 0, 'all 3 closed by the one trailing stop');
});

T2('gaps: a mark far through the stop fills on the book within the slippage bound; an empty book waits and fills on the next prices', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1 }));
  await E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(2) });
  await tick(103); assert.equal(await trig(A), 101);
  // gap to 90, nothing bid within 5% of the mid: the stop waits (no fill, nothing loosened)
  F.set('BTC-PERP', { mid: 90, mark: 90 }); F.setBook('BTC-PERP', [[80, 5]], [[90.1, 5]]); F.set('BTC-PERP', { mid: 90, mark: 90 });
  await E.processMarket('BTC-PERP');
  assert.equal(await posSz(A), 1); const o = await one(A); assert.equal(+o.filled_sz, 0); assert.equal(+o.trigger_px, 101);
  // the book comes back: it closes at the book, not at its trigger
  await tick(90);
  assert.equal(await posSz(A), 0);
  const f = await db.one('SELECT px FROM trade_fills WHERE order_id=$1', [o.id]); assert.equal(+f.px, 89.9);
});

T2('a trailing stop that has started to fill keeps closing and no longer moves, even if the mark makes a new high', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1 }));
  await E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(2) });
  // only 0.4 bid within the bound
  F.set('BTC-PERP', { mid: 97.9, mark: 97.9 }); F.setBook('BTC-PERP', [[97.8, 0.4], [80, 50]], [[98, 5]]); F.set('BTC-PERP', { mid: 97.9, mark: 97.9 });
  await E.processMarket('BTC-PERP');
  let o = await one(A); assert.equal(+o.filled_sz, 0.4); assert.equal(await posSz(A), 0.6);
  assert.match(o.reason, /^Trailing stop triggered at mark 97.9 \(its stop was at 98, best mark 100\); 0.4 closed so far/);
  F.set('BTC-PERP', { mid: 110, mark: 110 }); F.setBook('BTC-PERP', [[80, 50]], [[110.1, 5]]); F.set('BTC-PERP', { mid: 110, mark: 110 });
  await E.processMarket('BTC-PERP');
  o = await one(A); assert.equal(+o.trigger_px, 98, 'a stop that is closing does not trail'); assert.equal(+o.trail_ext, 100);
  await tick(110); assert.equal(await posSz(A), 0, 'the rest closed on the next prices');
  assert.equal((await db.all("SELECT 1 FROM audit WHERE target=$1 AND action='trade.order.trail_triggered'", ['T' + A])).length, 1, 'audited once, at its first fill');
});

T2('a flip or a close takes the trailing stop with it', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1 }));
  const r = await E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(2) });
  await E.placeOrder(A, market({ side: 'sell', sz: 2 }));
  assert.equal(await posSz(A), -1);
  const o = await db.one('SELECT status, reason FROM trade_orders WHERE id=$1', [r.sl.id]); assert.deepEqual([o.status, o.reason], ['cancelled', 'Position flipped']);
  assert.equal((await sls(A)).length, 0);
  const r2 = await E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(2) }); assert.equal(+r2.sl.trig, 102);
  await E.closePosition(A, 'BTC-PERP', cid());
  assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [r2.sl.id])).status, 'cancelled');
});

T2('halted or stale market: it neither moves nor triggers; it carries on when prices are live again', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1 }));
  await E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(2) });
  F.set('BTC-PERP', { mid: 120, mark: 120, halted: true, haltWhy: 'stale' }); await E.processMarket('BTC-PERP');
  assert.equal(await trig(A), 98);
  F.set('BTC-PERP', { mid: 90, mark: 90, halted: true }); await E.processMarket('BTC-PERP');
  assert.equal(await posSz(A), 1);
  await tick(101); assert.equal(await trig(A), 99);
});

T2('restart: a new engine reads the stored trigger and best mark; an engine with an older copy in memory never loosens it', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1 }));
  const r = await E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(2) });
  await tick(102); assert.equal(await trig(A), 100);
  const E2 = ENG.create({ db, feed: F, cfg: CFG, scope: MINE, audit: async () => {} });
  try {
    await E2.refresh(A);
    await tick(101, E2); assert.equal(await trig(A), 100, 'the stored best mark (102) is kept after the restart');
    await tick(105, E2); assert.equal(await trig(A), 103);
    // E still remembers best 102 / stop 100: a mark of 104 looks like a new high to it, but the database says 105
    await tick(104, E); const o = await one(A); assert.equal(+o.trigger_px, 103); assert.equal(+o.trail_ext, 105);
    const mem = E._index.get('BTC-PERP').orders.get(o.id); assert.equal(+mem.trigger_px, 103, 'the UPDATE matched nothing, so E read the row again');
    const st = await E2.state(A); const so = st.orders.find((x) => String(x.id) === String(r.sl.id));
    assert.deepEqual(so.trail, { by: 'px', value: 2, activation: null, from: 100, best: 105, active: true }); assert.equal(+so.trig, 103);
  } finally { E2.stop(); }
});

T2('prop account: survives the UTC day roll; a breach cancels it with everything else', async () => {
  prices(); const A = await prop();
  await E.placeOrder(A, market({ side: 'buy', sz: 10 }));
  await E.setPositionTpSl(A, 'BTC-PERP', { trail: { by: 'pct', value: 40 } });
  await tick(101); const t1 = await trig(A); assert.equal(t1, 60.6);
  const r = await E.rollDue(new Date(Date.now() + 86400e3), { ids: [A] }); assert.equal(r.rolled, 1);
  assert.equal(await trig(A), 60.6, 'unchanged by the day roll');
  await tick(102); assert.equal(await trig(A), 61.2, 'still trails after the roll');
  // 10 BTC from 100.1 to 71: a loss over the 300 daily limit -> breach; the trailing stop goes with the other orders
  await tick(71); await E.enforce(A);
  const a = await db.one('SELECT status FROM trade_accounts WHERE id=$1', [A]); assert.equal(a.status, 'breached');
  const o = await db.one("SELECT status, reason FROM trade_orders WHERE acct_id=$1 AND type='sl' ORDER BY id DESC LIMIT 1", [A]);
  assert.deepEqual([o.status, o.reason], ['cancelled', 'A rule was broken']);
});

T2('never loosens: 300 random marks, long and short; the stop is always the best mark so far minus (plus) the distance', async () => {
  for (const side of ['buy', 'sell']) {
    prices(); const A = await practice(); const long = side === 'buy';
    await E.placeOrder(A, market({ side, sz: 1 }));
    await E.setPositionTpSl(A, 'BTC-PERP', { trail: { by: 'pct', value: 30 } });
    let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    let best = 100; let last = await trig(A); let mid = 100;
    for (let i = 0; i < 300; i++) {
      mid = Math.max(80, Math.min(125, +(mid + (rnd() - 0.5) * 4).toFixed(1)));
      await tick(mid); best = long ? Math.max(best, mid) : Math.min(best, mid);
      const now = await trig(A);
      assert.ok(long ? now >= last : now <= last, `step ${i}: ${last} -> ${now} loosened`);
      const want = +(long ? best * 0.7 : best * 1.3).toFixed(3);
      assert.ok(Math.abs(now - want) < 0.0015, `step ${i}: stop ${now}, expected ${want} from best ${best}`);
      last = now;
    }
  }
});

T2('moving a resting entry\'s price moves its waiting trailing stop\'s starting level (it is measured from the fill anyway)', async () => {
  prices(); const A = await practice();
  const lim = await E.placeOrder(A, limit({ side: 'buy', sz: 1, px: 99, trail: PX(3) }));
  assert.equal(+(await db.one('SELECT trigger_px FROM trade_orders WHERE parent_id=$1', [lim.order.id])).trigger_px, 96);
  await E.modifyOrder(A, lim.order.id, { px: 90 });
  const leg = await db.one('SELECT * FROM trade_orders WHERE parent_id=$1', [lim.order.id]);
  assert.equal(+leg.trigger_px, 87); assert.equal(leg.status, 'waiting'); assert.equal(leg.trail_base, null);
  // a fixed stop at 96 would have refused this move (stop above the entry); the trailing one is re-measured
  await E.modifyOrder(A, lim.order.id, { px: 95 });
  assert.equal(+(await db.one('SELECT trigger_px FROM trade_orders WHERE id=$1', [leg.id])).trigger_px, 92);
});

T2('a position that goes flat while its entry still rests: the trailing leg starts again from the next fill, not at the old trigger', async () => {
  prices(); const A = await practice();
  const lim = await E.placeOrder(A, limit({ side: 'buy', sz: 2, px: 99, trail: PX(3) }));
  F.set('BTC-PERP', { mid: 99.05, mark: 99.05 }); F.setBook('BTC-PERP', ladder(98.9, 0.1, 5, 30, -1), [[99, 1], [99.5, 50]]); F.set('BTC-PERP', { mid: 99.05, mark: 99.05 });
  await E.processMarket('BTC-PERP');
  await tick(110); assert.equal(await trig(A), 107);
  await E.closePosition(A, 'BTC-PERP', cid());
  let leg = await db.one('SELECT * FROM trade_orders WHERE parent_id=$1', [lim.order.id]);
  assert.deepEqual([leg.status, leg.trail_base, leg.trail_ext], ['waiting', null, null]);
  // the rest fills at 99: the leg starts at 96 from that fill, and the new position is not stopped out
  F.set('BTC-PERP', { mid: 99.05, mark: 99.05 }); F.setBook('BTC-PERP', ladder(98.9, 0.1, 5, 30, -1), [[99, 5], [99.5, 50]]); F.set('BTC-PERP', { mid: 99.05, mark: 99.05 });
  await E.processMarket('BTC-PERP'); await E.processMarket('BTC-PERP');
  leg = await db.one('SELECT * FROM trade_orders WHERE id=$1', [leg.id]);
  assert.deepEqual([leg.status, +leg.trigger_px, +leg.trail_base, +leg.trail_ext], ['open', 96.05, 99, 99.05], 'started from the 99 fill, then followed the mark 99.05');
  assert.equal(await posSz(A), 1, 'the new position is still open');
});

T2('a refresh that read the row before a trailing move never puts the looser trigger back in memory', async () => {
  prices(); const A = await practice();
  await E.placeOrder(A, market({ side: 'buy', sz: 1 }));
  await E.setPositionTpSl(A, 'BTC-PERP', { trail: PX(2) });
  let hold = null;
  const proxy = Object.create(db); proxy.all = (sql, p) => (hold && /status='open' ORDER BY created_at/.test(sql) && p && +p[0] === +A ? Promise.resolve(hold) : db.all(sql, p));
  const E3 = ENG.create({ db: proxy, feed: F, cfg: CFG, scope: MINE, audit: async () => {} });
  try {
    await E3.refresh(A);
    hold = await db.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND status='open' ORDER BY created_at, id", [A]);
    await tick(103, E3); assert.equal(await trig(A), 101);
    await E3.refresh(A); hold = null;
    const mem = [...E3._index.get('BTC-PERP').orders.values()].find((x) => x.acct_id === A || +x.acct_id === +A);
    assert.equal(+mem.trigger_px, 101, 'memory keeps the tighter trigger');
    await tick(100.9, E3); assert.equal(await posSz(A), 0, 'it triggered on time');
  } finally { E3.stop(); }
});
