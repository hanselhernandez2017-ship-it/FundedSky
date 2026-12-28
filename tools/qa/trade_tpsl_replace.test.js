#!/usr/bin/env node
// FundedSky X (our engine): one take profit and one stop loss per position, the newest wins. When an entry order's own TP/SL
// become active (its first fill, part or whole) on a position that already has a whole-position TP and/or SL, the older one of the
// same kind is cancelled in the same transaction ('Replaced by the ... of a newer order'), audited and rung on the bell. A new SL
// alone keeps the old TP (and the other way round); a leg that has started to fill is left alone; a flip keeps its own rule.
// Local database only, with a fake feed (nothing reaches Hyperliquid):
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/trade_tpsl_replace.test.js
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
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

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
const CFG = { startBalance: 10000, takerBps: 5, makerBps: 2, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e6, bookMaxAge: 3000 };
const MINE = async () => (await db.all('SELECT id FROM trade_accounts WHERE user_id = ANY($1::bigint[])', [USERS])).map((r) => r.id);
async function user() { const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 8); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','Replace TPSL Test','trader') RETURNING id", ['T-RP' + tag, 'trade-replace-' + tag + '@example.test']); USERS.push(u.id); return (await E.ensurePractice(u.id)).id; }
const market = (o) => Object.assign({ cid: 'c' + Math.random().toString(36).slice(2, 12), type: 'market' }, o);
function prices(mid = 100, askSz = 5) { F.set('BTC-PERP', { mid, mark: mid, oracle: mid, halted: false, haltWhy: '', funding: 0 }); F.setBook('BTC-PERP', ladder(mid - 0.1, 0.1, 5, 30, -1), ladder(mid + 0.1, 0.1, askSz, 30, 1)); F.set('BTC-PERP', { mid, mark: mid, oracle: mid }); }
const T2 = DB_OK ? test : test.skip;
test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  F = new FakeFeed(); F.add('BTC-PERP', { szDec: 3, hlMaxLev: 20, maxLev: 20 }); prices();
  E = ENG.create({ db, feed: F, cfg: CFG, scope: MINE, audit: async () => {} });
});
test.after(async () => { if (DB_OK) { await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await db.end(); } });




const open = async (A) => (await db.all("SELECT id, type, trigger_px, parent_id FROM trade_orders WHERE acct_id=$1 AND type IN ('tp','sl') AND status='open' ORDER BY type DESC, id", [A])).map((x) => [x.type, +x.trigger_px]);
const kids = async (id) => (await db.all('SELECT type, status, reason FROM trade_orders WHERE parent_id=$1 ORDER BY type DESC', [id])).map((x) => [x.type, x.status, x.reason || '']);
const RTP = 'Replaced by the take profit of a newer order'; const RSL = 'Replaced by the stop loss of a newer order';
const bells = async (A) => db.all('SELECT n.title, n.body FROM notifications n JOIN trade_accounts a ON a.user_id=n.user_id WHERE a.id=$1 ORDER BY n.id', [A]);
const audits = async (A) => db.all("SELECT meta FROM audit WHERE target=$1 AND action='trade.order.tpsl_replaced' ORDER BY id", ['T' + A]);

T2('a market entry with TP/SL, then a limit entry with its own TP/SL fills: only the newer pair stays, the older is cancelled', async () => {
  prices(); const A = await user();
  const m1 = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1, tp: 110, sl: 90 }));
  assert.equal(m1.replaced, undefined, 'nothing to replace on a fresh position: the answer is as before');
  const lim = await E.placeOrder(A, { cid: 'rp-lim-01', market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 99, tp: 112, sl: 88 });
  assert.deepEqual(await open(A), [['tp', 110], ['sl', 90]], 'the limit has not filled: its TP/SL wait, the old pair protects');
  prices(98.8); await E.processMarket('BTC-PERP');
  assert.deepEqual(await open(A), [['tp', 112], ['sl', 88]]);
  assert.deepEqual(await kids(m1.order.id), [['tp', 'cancelled', RTP], ['sl', 'cancelled', RSL]]);
  assert.deepEqual(await kids(lim.order.id), [['tp', 'open', ''], ['sl', 'open', '']]);
  const b = await bells(A); assert.equal(b.length, 1);
  assert.equal(b[0].title, 'Take profit and stop loss replaced on BTC-USD');
  assert.equal(b[0].body, 'Your BTC-USD limit order filled with its own take profit and stop loss, so the position\'s previous take profit at $110 and stop loss at $90 were cancelled. A position keeps one stop loss and one take profit (one price, or take profit levels): the newest to become active replaces the older one.');
  const au = await audits(A); assert.equal(au.length, 1); assert.deepEqual(au[0].meta.replaced.map((x) => [x.type, x.trig]), [['tp', 110], ['sl', 90]]);
  // the price falls to the older stop: nothing happens; at the newer stop the whole position closes
  prices(89.5); await E.processMarket('BTC-PERP');
  assert.equal(+(await E.state(A)).sum.positions[0].sz, 2, 'the replaced stop at 90 no longer closes anything');
  prices(87.5); await E.processMarket('BTC-PERP');
  assert.equal((await E.state(A)).sum.positions.length, 0, 'the stop at 88 closed the whole position');
});

T2('a market entry filling at once answers `replaced`; a position TP/SL set in the dialog is replaced the same way', async () => {
  prices(); const A = await user();
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  await E.setPositionTpSl(A, 'BTC-PERP', { tp: 120, sl: 85 });
  const r = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1, tp: 115, sl: 91 }));
  assert.deepEqual(r.replaced.map((x) => [x.type, x.trig, x.market]), [['tp', 120, 'BTC-PERP'], ['sl', 85, 'BTC-PERP']]);
  assert.deepEqual(await open(A), [['tp', 115], ['sl', 91]]);
});

T2('a new SL alone keeps the old TP; a new TP alone keeps the old SL', async () => {
  prices(); const A = await user();
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1, tp: 110, sl: 90 }));
  const s = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1, sl: 93 }));
  assert.deepEqual(s.replaced.map((x) => x.type), ['sl']);
  assert.deepEqual(await open(A), [['tp', 110], ['sl', 93]]);
  const b = await bells(A); assert.equal(b[0].title, 'Stop loss replaced on BTC-USD');
  assert.match(b[0].body, /^Your BTC-USD market order filled with its own stop loss, so the position's previous stop loss at \$90 was cancelled\./);
  const tp = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1, tp: 108 }));
  assert.deepEqual(tp.replaced.map((x) => x.type), ['tp']);
  assert.deepEqual(await open(A), [['tp', 108], ['sl', 93]]);
});

T2('a partial fill of the newer entry already replaces the older pair; later fills of it replace nothing more', async () => {
  prices(); const A = await user();
  const m1 = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1, tp: 110, sl: 90 }));
  // the depth the market buy took stays taken for depthWindowMs (3 s): wait it out so the limit sees the whole book
  await new Promise((r) => setTimeout(r, 3100));
  const lim = await E.placeOrder(A, { cid: 'rp-lim-04', market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 2, px: 95, tp: 105, sl: 89 });
  prices(94.8, 1); F.setBook('BTC-PERP', ladder(94.7, 0.1, 5, 30, -1), [[94.9, 1], [96, 50]]); await E.processMarket('BTC-PERP');
  assert.equal(+(await db.one('SELECT filled_sz FROM trade_orders WHERE id=$1', [lim.order.id])).filled_sz, 1, 'half filled');
  assert.deepEqual(await open(A), [['tp', 105], ['sl', 89]]);
  assert.deepEqual(await kids(m1.order.id), [['tp', 'cancelled', RTP], ['sl', 'cancelled', RSL]]);
  prices(94.5); await E.processMarket('BTC-PERP');
  assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [lim.order.id])).status, 'filled');
  assert.deepEqual(await open(A), [['tp', 105], ['sl', 89]]);
  assert.equal((await bells(A)).length, 1, 'one bell for the one replacement');
  assert.equal(+(await E.state(A)).sum.positions[0].sz, 3);
});

T2('an older stop that has started to fill is closing the position now: it is not replaced', async () => {
  prices(); const A = await user();
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1, tp: 110, sl: 90 }));
  const old = await db.one("SELECT id FROM trade_orders WHERE acct_id=$1 AND type='sl' AND status='open'", [A]);
  await db.q('UPDATE trade_orders SET filled_sz=0.5 WHERE id=$1', [old.id]);
  const r = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1, tp: 111, sl: 92 }));
  assert.deepEqual(r.replaced.map((x) => x.type), ['tp']);
  assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [old.id])).status, 'open');
});

T2('a reducing entry with its own (short-side) TP/SL does not touch the long position\'s pair; a flip keeps its own as before', async () => {
  prices(); const A = await user();
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 2, tp: 110, sl: 90 }));
  const red = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'sell', sz: 1, tp: 90, sl: 110 }));
  assert.equal(red.replaced, undefined);
  assert.deepEqual((await open(A)).filter((x) => x[0] === 'tp').map((x) => x[1]).sort((x, y) => x - y), [90, 110], 'the long keeps its TP');
  const flip = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'sell', sz: 3, tp: 92, sl: 108 }));
  assert.equal(flip.replaced, undefined, 'a flip cancels the old side as before (Position flipped)');
  assert.deepEqual(await kids(flip.order.id), [['tp', 'open', ''], ['sl', 'open', '']]);
  assert.deepEqual(await open(A), [['tp', 92], ['sl', 108]]);
});

T2('a short: the newer pair (buy side) replaces the older one', async () => {
  prices(); const A = await user();
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'sell', sz: 1, tp: 90, sl: 110 }));
  const r = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'sell', sz: 1, tp: 91, sl: 108 }));
  assert.deepEqual(r.replaced.map((x) => [x.type, x.trig]), [['tp', 90], ['sl', 110]]);
  assert.deepEqual(await open(A), [['tp', 91], ['sl', 108]]);
});

T2('an older entry still resting (partly filled): its active SL is parked back to waiting, not cancelled, so the rest of it fills with its stop', async () => {
  prices(); const A = await user();
  const lim = await E.placeOrder(A, { cid: 'rp-lim-08', market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 2, px: 95, tp: 105, sl: 89 });
  prices(94.8, 1); F.setBook('BTC-PERP', ladder(94.7, 0.1, 5, 30, -1), [[94.9, 1], [96, 50]]); await E.processMarket('BTC-PERP');
  assert.deepEqual(await kids(lim.order.id), [['tp', 'open', ''], ['sl', 'open', '']], 'half filled: its TP/SL are active');
  // a newer market buy with only a stop: the resting order's SL goes back to waiting on it (no bell, not in `replaced`), its TP stays
  prices(95);
  const mk = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 0.5, sl: 93 }));
  assert.equal(mk.replaced, undefined, 'nothing was cancelled');
  assert.deepEqual(await kids(lim.order.id), [['tp', 'open', ''], ['sl', 'waiting', '']]);
  assert.deepEqual(await open(A), [['tp', 105], ['sl', 93]]);
  assert.equal((await bells(A)).length, 0);
  const au = await audits(A); assert.equal(au.length, 1); assert.deepEqual(au[0].meta.parked.map((x) => [x.type, x.trig, String(x.entry)]), [['sl', 89, String(lim.order.id)]]);
  // flat, then the rest of the resting order fills: a long with its own TP 105 and SL 89 (never without a stop)
  await E.closePosition(A, 'BTC-PERP', 'rp-close-08');
  assert.deepEqual(await kids(lim.order.id), [['tp', 'waiting', ''], ['sl', 'waiting', '']]);
  await new Promise((r) => setTimeout(r, 3100));
  prices(94.5); await E.processMarket('BTC-PERP');
  assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [lim.order.id])).status, 'filled');
  assert.equal(+(await E.state(A)).sum.positions[0].sz, 1);
  assert.deepEqual(await open(A), [['tp', 105], ['sl', 89]]);
});

T2('a parked SL comes back when its resting order fills more while the position is open, and then replaces the newer stop', async () => {
  prices(); const A = await user();
  const lim = await E.placeOrder(A, { cid: 'rp-lim-09', market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 2, px: 95, tp: 105, sl: 89 });
  prices(94.8, 1); F.setBook('BTC-PERP', ladder(94.7, 0.1, 5, 30, -1), [[94.9, 1], [96, 50]]); await E.processMarket('BTC-PERP');
  prices(95);
  const mk = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 0.5, sl: 93 }));
  assert.deepEqual(await kids(lim.order.id), [['tp', 'open', ''], ['sl', 'waiting', '']]);
  await new Promise((r) => setTimeout(r, 3100));
  prices(94.5); await E.processMarket('BTC-PERP');
  assert.equal(+(await E.state(A)).sum.positions[0].sz, 2.5);
  assert.deepEqual(await kids(lim.order.id), [['tp', 'open', ''], ['sl', 'open', '']]);
  assert.deepEqual(await kids(mk.order.id), [['sl', 'cancelled', RSL]]);
  assert.deepEqual(await open(A), [['tp', 105], ['sl', 89]]);
  // the leg that came back belongs to the EARLIER order: the bell does not call it newer
  const b = await bells(A); assert.equal(b.length, 1); assert.equal(b[0].title, 'Stop loss replaced on BTC-USD');
  assert.equal(b[0].body, 'Your BTC-USD limit order filled with its own stop loss, so the position\'s previous stop loss at $93 was cancelled. A position keeps one stop loss and one take profit (one price, or take profit levels): the newest to become active replaces the older one.');
});

// setPositionTpSl on a position that holds the active legs of an entry still resting (partly filled): those legs are parked back to
// waiting on their entry, not cancelled, so if the position goes flat the rest of the entry still fills with its stop
const allLegs = async (A) => (await db.all("SELECT type, status, sz, parent_id FROM trade_orders WHERE acct_id=$1 AND type IN ('tp','sl') AND status IN ('open','waiting') ORDER BY id", [A]));
const halfFill = async (cid) => {
  prices(); const A = await user();
  const lim = await E.placeOrder(A, { cid, market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 2, px: 95, tp: 105, sl: 89 });
  prices(94.8, 1); F.setBook('BTC-PERP', ladder(94.7, 0.1, 5, 30, -1), [[94.9, 1], [96, 50]]); await E.processMarket('BTC-PERP');
  assert.equal(+(await db.one('SELECT filled_sz FROM trade_orders WHERE id=$1', [lim.order.id])).filled_sz, 1, 'half filled');
  assert.deepEqual(await kids(lim.order.id), [['tp', 'open', ''], ['sl', 'open', '']]);
  prices(95); return { A, lim };
};

T2('repro: a partly filled entry, the trader saves a new position SL, the position closes flat, the rest of the entry fills: it has a stop', async () => {
  const { A, lim } = await halfFill('rp-lim-10');
  const r = await E.setPositionTpSl(A, 'BTC-PERP', { sl: 92 });
  assert.equal(+r.sl.trig, 92); assert.equal(r.sl.parent, null);
  assert.equal(r.cancelled, 0, 'the entry\'s SL was parked, not cancelled');
  assert.deepEqual(await kids(lim.order.id), [['tp', 'open', ''], ['sl', 'waiting', '']], 'the entry\'s SL waits on it again; its TP is untouched');
  assert.deepEqual(await open(A), [['tp', 105], ['sl', 92]], 'exactly one whole-position leg of each kind: the saved SL and the TP');
  const au = await db.one("SELECT meta FROM audit WHERE target=$1 AND action='trade.order.tpsl' ORDER BY id DESC LIMIT 1", ['T' + A]);
  assert.deepEqual(au.meta.parked.map((x) => [x.type, x.trig, String(x.entry)]), [['sl', 89, String(lim.order.id)]]);
  assert.equal((await bells(A)).length, 0);
  // flat: the entry's legs all wait on it
  await E.closePosition(A, 'BTC-PERP', 'rp-close-10');
  assert.equal((await E.state(A)).sum.positions.length, 0);
  assert.deepEqual(await kids(lim.order.id), [['tp', 'waiting', ''], ['sl', 'waiting', '']]);
  assert.deepEqual(await open(A), []);
  // the rest of the entry fills: a long of 1 with its own TP 105 and SL 89
  await new Promise((res) => setTimeout(res, 3100));
  prices(94.5); await E.processMarket('BTC-PERP');
  assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [lim.order.id])).status, 'filled');
  assert.equal(+(await E.state(A)).sum.positions[0].sz, 1);
  assert.deepEqual(await open(A), [['tp', 105], ['sl', 89]], 'never without a stop');
  // and the stop works
  prices(88.5); await E.processMarket('BTC-PERP');
  assert.equal((await E.state(A)).sum.positions.length, 0, 'the entry\'s stop at 89 closed it');
});

T2('saving both TP and SL parks both entry legs; removing the position SL parks the entry\'s SL too (it returns with its entry)', async () => {
  const { A, lim } = await halfFill('rp-lim-11');
  await E.setPositionTpSl(A, 'BTC-PERP', { tp: 108, sl: 91 });
  assert.deepEqual(await kids(lim.order.id), [['tp', 'waiting', ''], ['sl', 'waiting', '']]);
  assert.deepEqual(await open(A), [['tp', 108], ['sl', 91]]);
  const legs = await allLegs(A); assert.equal(legs.filter((x) => x.status === 'open').length, 2);
  // moving the saved SL replaces the saved one (it has no entry): cancelled as before
  const r2 = await E.setPositionTpSl(A, 'BTC-PERP', { sl: 90 });
  assert.equal(r2.cancelled, 1); assert.deepEqual(await open(A), [['tp', 108], ['sl', 90]]);
  // a fresh half fill where the position's SL is the entry's own: removing it parks it
  const { A: B, lim: l2 } = await halfFill('rp-lim-12');
  const r3 = await E.setPositionTpSl(B, 'BTC-PERP', { sl: null });
  assert.equal(r3.sl, null); assert.equal(r3.cancelled, 0);
  assert.deepEqual(await kids(l2.order.id), [['tp', 'open', ''], ['sl', 'waiting', '']]);
  // the rest of the entry fills while the position is open: its SL comes back (nothing to replace: no bell)
  await new Promise((res) => setTimeout(res, 3100));
  prices(94.5); await E.processMarket('BTC-PERP');
  assert.deepEqual(await open(B), [['tp', 105], ['sl', 89]]);
  assert.equal((await bells(B)).length, 0);
});

T2('saved position SL, then the partly filled entry fills more while the position is open: its parked SL replaces the saved one, the bell says so accurately', async () => {
  const { A, lim } = await halfFill('rp-lim-13');
  await E.setPositionTpSl(A, 'BTC-PERP', { sl: 92 });
  await new Promise((res) => setTimeout(res, 3100));
  prices(94.5); await E.processMarket('BTC-PERP');
  assert.equal(+(await E.state(A)).sum.positions[0].sz, 2);
  assert.deepEqual(await open(A), [['tp', 105], ['sl', 89]], 'one of each kind');
  assert.deepEqual(await kids(lim.order.id), [['tp', 'open', ''], ['sl', 'open', '']]);
  const b = await bells(A); assert.equal(b.length, 1);
  assert.equal(b[0].body, 'Your BTC-USD limit order filled with its own stop loss, so the position\'s previous stop loss at $92 was cancelled. A position keeps one stop loss and one take profit (one price, or take profit levels): the newest to become active replaces the older one.');
});
