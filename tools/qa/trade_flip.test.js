#!/usr/bin/env node
// SkyX: a fill that flips a position (one order larger than it, as Trade 2's Reverse sends) cancels the old side's
// TP/SL and reduce-only orders, keeps the new order's own TP/SL, and every fill records the position before it (pos_before,
// entry_before) and the leverage; history() sends direction / entryPrice / closedSize / leverage and pages with limit, before, after.
// Local database only, with a fake feed (nothing reaches Hyperliquid):
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/trade_flip.test.js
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
async function user() { const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 8); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','Flip Test','trader') RETURNING id", ['T-FL' + tag, 'trade-flip-' + tag + '@example.test']); USERS.push(u.id); return (await E.ensurePractice(u.id)).id; }
const market = (o) => Object.assign({ cid: 'c' + Math.random().toString(36).slice(2, 12), type: 'market' }, o);
function prices() { F.set('BTC-PERP', { mid: 100, mark: 100, oracle: 100, halted: false, haltWhy: '', funding: 0 }); F.setBook('BTC-PERP', ladder(99.9, 0.1, 5, 30, -1), ladder(100.1, 0.1, 5, 30, 1)); }
const T2 = DB_OK ? test : test.skip;
test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  F = new FakeFeed(); F.add('BTC-PERP', { szDec: 3, hlMaxLev: 20, maxLev: 20 }); prices();
  E = ENG.create({ db, feed: F, cfg: CFG, scope: MINE, audit: async () => {} });
});
test.after(async () => { if (DB_OK) { await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await db.end(); } });

T2('flip: long 1 with TP and SL, sell 2 at market -> short 1, the old TP/SL are cancelled, the fill records the position before', async () => {
  prices(); const A = await user(); await E.setLeverage(A, 'BTC-PERP', 5);
  const r1 = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1, tp: 110, sl: 90 }));
  const rl = await E.placeOrder(A, { cid: 'ro-limit-01', market: 'BTC-PERP', side: 'sell', type: 'limit', sz: 1, px: 120, reduceOnly: true });
  assert.equal((await db.all("SELECT id FROM trade_orders WHERE acct_id=$1 AND reduce_only AND status='open'", [A])).length, 3);
  const open1 = await db.one('SELECT * FROM trade_fills WHERE acct_id=$1 ORDER BY id LIMIT 1', [A]);
  assert.equal(+open1.pos_before, 0); assert.equal(open1.entry_before, null); assert.equal(open1.lev, 5);
  await E.setLeverage(A, 'BTC-PERP', 3);
  const r2 = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'sell', sz: 2, tp: 85, sl: 105 }));
  const st = await E.state(A); assert.equal(st.sum.positions.length, 1); assert.equal(st.sum.positions[0].sz, -1, 'short 1');
  const old = await db.all('SELECT id, type, status, reason FROM trade_orders WHERE parent_id=$1 OR id=$2 ORDER BY id', [r1.order.id, rl.order.id]);
  assert.deepEqual(old.map((o) => [o.status, o.reason]), [['cancelled', 'Position flipped'], ['cancelled', 'Position flipped'], ['cancelled', 'Position flipped']]);
  const mine = await db.all('SELECT type, status, side FROM trade_orders WHERE parent_id=$1 ORDER BY type', [r2.order.id]);
  assert.deepEqual(mine.map((o) => [o.type, o.status, o.side]), [['sl', 'open', 'buy'], ['tp', 'open', 'buy']], 'the flipping order keeps its own TP/SL');
  const fl = await db.one('SELECT * FROM trade_fills WHERE order_id=$1', [r2.order.id]);
  assert.equal(+fl.pos_before, 1); near(+fl.entry_before, +open1.px); assert.equal(fl.lev, 3, 'closing part: the closed position\'s leverage (a change applies to the open position)');
  const h = await E.history(A, 'fills');
  assert.equal(h[0].direction, 'Close Long'); assert.equal(h[0].flipped, true); assert.equal(h[0].closedSize, 1); near(h[0].entryPrice, +open1.px); assert.equal(h[0].leverage, 3);
  assert.equal(h[1].direction, 'Open Long'); assert.equal(h[1].closedSize, null); assert.equal(h[1].entryPrice, null);
});

T2('flip: a plain close still cancels the other side as before; an add records pos_before and keeps TP/SL', async () => {
  prices(); const A = await user();
  const r1 = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'sell', sz: 1, tp: 90, sl: 110 }));
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'sell', sz: 0.5 }));
  assert.equal((await db.all("SELECT 1 FROM trade_orders WHERE parent_id=$1 AND status='open'", [r1.order.id])).length, 2, 'adding keeps TP/SL');
  const add = (await E.history(A, 'fills'))[0]; assert.equal(add.direction, 'Open Short'); assert.equal(add.posBefore, -1);
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 0.5 }));
  const part = (await E.history(A, 'fills'))[0]; assert.equal(part.direction, 'Close Short'); assert.equal(part.flipped, false); assert.equal(part.closedSize, 0.5);
  assert.equal((await db.all("SELECT 1 FROM trade_orders WHERE parent_id=$1 AND status='open'", [r1.order.id])).length, 2, 'a partial close keeps TP/SL');
  await E.closePosition(A, 'BTC-PERP', 'close-flip-01');
  const k = await db.all('SELECT status, reason FROM trade_orders WHERE parent_id=$1', [r1.order.id]); assert.deepEqual(k.map((x) => x.reason), ['Position closed', 'Position closed']);
});

T2('flip: a resting entry\'s waiting TP/SL are kept when another order flips the position', async () => {
  prices(); const A = await user();
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  const pend = await E.placeOrder(A, { cid: 'pend-entry-01', market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 95, tp: 105, sl: 90 });
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'sell', sz: 2 }));
  const k = await db.all('SELECT status FROM trade_orders WHERE parent_id=$1', [pend.order.id]); assert.deepEqual(k.map((x) => x.status), ['waiting', 'waiting']);
});

T2('history: limit, before and after page fills (newest first); old rows without pos_before fall back on realized', async () => {
  prices(); const A = await user();
  for (let i = 0; i < 5; i++) await E.placeOrder(A, market({ market: 'BTC-PERP', side: i % 2 ? 'sell' : 'buy', sz: 0.2 }));
  const all = await E.history(A, 'fills'); assert.equal(all.length, 5); assert.ok(all[0].id > all[4].id);
  const p1 = await E.history(A, 'fills', { limit: 2 }); assert.deepEqual(p1.map((f) => f.id), all.slice(0, 2).map((f) => f.id));
  const p2 = await E.history(A, 'fills', { limit: 2, before: p1[1].id }); assert.deepEqual(p2.map((f) => f.id), all.slice(2, 4).map((f) => f.id));
  const nw = await E.history(A, 'fills', { after: all[3].id, limit: 2 }); assert.deepEqual(nw.map((f) => f.id), all.slice(1, 3).map((f) => f.id), 'after: the next newer rows (oldest of them first taken, listed newest first), so no gap');
  assert.equal((await E.history(A, 'fills', { limit: 9999 })).length, 5); assert.equal((await E.history(A, 'fills', { before: 'x; DROP' })).length, 5, 'a bad cursor is ignored');
  const oh = await E.history(A, 'orders'); const o2 = await E.history(A, 'orders', { limit: 2, before: oh[1].id }); assert.deepEqual(o2.map((o) => o.id), oh.slice(2, 4).map((o) => o.id));
  const a = await db.one('SELECT epoch FROM trade_accounts WHERE id=$1', [A]);
  await db.q("INSERT INTO trade_fills(acct_id,epoch,market,side,px,sz,kind,realized) VALUES($1,$2,'BTC-PERP','sell',100,1,'close',3),($1,$2,'BTC-PERP','buy',100,1,'trade',0)", [A, a.epoch]);
  const legacy = await E.history(A, 'fills', { limit: 2 });
  assert.deepEqual(legacy.map((f) => [f.direction, f.posBefore, f.entryPrice, f.closedSize, f.leverage]), [['Open Long', null, null, null, null], ['Close Long', null, null, null, null]]);
});

// ---------- margin of an order that flips (night2 QA: Reverse was refused once a position used more than about half the equity) ----------
// A deep book so a whole-account Reverse fits within maxSlipPct; leverage 1 so the position's margin is most of the equity.
function deep(mid) { F.set('BTC-PERP', { mid, mark: mid, oracle: mid, halted: false, haltWhy: '', funding: 0 }); F.setBook('BTC-PERP', ladder(+(mid - 0.1).toFixed(6), 0.1, 50, 30, -1), ladder(+(mid + 0.1).toFixed(6), 0.1, 50, 30, 1)); }
const fee = (f) => +f.fee;

test('closeFrees: the closed part\'s margin plus the gap between the fill price and the mark (long and short)', () => {
  const L = { sz: 60, mark: 98, margin: 5880 }; const S = { sz: -60, mark: 102, margin: 6120 };
  near(ENG.closeFrees(L, 60, 96.75), 5880 + 60 * (96.75 - 98)); near(ENG.closeFrees(S, 60, 103.25), 6120 - 60 * (103.25 - 102));
  near(ENG.closeFrees(L, 30, 98), 2940, 1e-9); near(ENG.closeFrees(L, 90, 98), 5880, 1e-9);
  assert.equal(ENG.closeFrees(null, 1, 100), 0); assert.equal(ENG.closeFrees(L, 0, 100), 0); assert.equal(ENG.closeFrees(L, 1, 0), 0);
});

T2('flip margin: long 60 at 1x losing money (margin > half the equity), Reverse (sell 120) -> short 60; the old check refused it', async () => {
  deep(100); const A = await user(); await E.setLeverage(A, 'BTC-PERP', 1);
  const r1 = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 60 }));
  deep(98);
  const s0 = (await E.state(A)).sum; const p0 = s0.positions[0];
  assert.ok(p0.margin > s0.equity / 2, 'the position uses more than half the equity'); assert.ok(p0.upnl < 0, 'and is losing');
  // what the old check compared: the opening part's margin + the fee on 120 against free alone
  const avg = ENG.walk(F.book('BTC-PERP').bids, 120, 'sell').avg; const oldNeed = 60 * avg / 1 + 120 * avg * 5 / 1e4;
  assert.ok(s0.free < oldNeed, `old rule: ${s0.free} < ${oldNeed} (refused)`);
  const r2 = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'sell', sz: 120 }));
  const f2 = await db.one('SELECT * FROM trade_fills WHERE order_id=$1', [r2.order.id]); near(+f2.px, avg, 1e-6);
  const s1 = (await E.state(A)).sum; assert.equal(s1.positions.length, 1); assert.equal(s1.positions[0].sz, -60, 'short 60');
  const f1 = await db.one('SELECT * FROM trade_fills WHERE order_id=$1', [r1.order.id]);
  near(s1.balance, 10000 - fee(f1) - fee(f2) + 60 * (+f2.px - +f1.px), 1e-4); near(+f2.realized, 60 * (+f2.px - +f1.px), 1e-6);
  assert.ok(s1.free >= 0, `free after the flip ${s1.free}`);
});

T2('flip margin: short 60 at 1x losing money, Reverse (buy 120) -> long 60', async () => {
  deep(100); const A = await user(); await E.setLeverage(A, 'BTC-PERP', 1);
  const r1 = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'sell', sz: 60 }));
  deep(102);
  const s0 = (await E.state(A)).sum; assert.ok(s0.positions[0].margin > s0.equity / 2); assert.ok(s0.positions[0].upnl < 0);
  const avg = ENG.walk(F.book('BTC-PERP').asks, 120, 'buy').avg; assert.ok(s0.free < 60 * avg + 120 * avg * 5 / 1e4, 'the old rule refused it');
  const r2 = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 120 }));
  const s1 = (await E.state(A)).sum; assert.equal(s1.positions[0].sz, 60, 'long 60');
  const f1 = await db.one('SELECT * FROM trade_fills WHERE order_id=$1', [r1.order.id]); const f2 = await db.one('SELECT * FROM trade_fills WHERE order_id=$1', [r2.order.id]);
  near(s1.balance, 10000 - fee(f1) - fee(f2) - 60 * (+f2.px - +f1.px), 1e-4); assert.ok(s1.free >= 0);
});

T2('flip margin: a flip whose opening part is more than free + what the close frees is still refused, with the numbers grouped', async () => {
  deep(100); const A = await user(); await E.setLeverage(A, 'BTC-PERP', 1);
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 60 })); deep(98);
  // sell 170: closes 60, opens 110 (~$10,7xx at 1x) against about $9,7xx (free + the 60's margin, less the fill below the mark)
  await assert.rejects(E.placeOrder(A, market({ market: 'BTC-PERP', side: 'sell', sz: 170 })), (e) => /^Not enough margin\. This order needs \$10,\d{3}\.\d{2}: closing your BTC position frees \$5,\d{3}\.\d{2} and you have \$\d,\d{3}\.\d{2} available\.$/.test(e.message) || assert.fail(e.message));
  assert.equal((await E.state(A)).sum.positions[0].sz, 60, 'nothing filled');
});

T2('flip margin: a resting limit that would flip frees nothing until it fills, so it is checked against free alone (as before)', async () => {
  deep(100); const A = await user(); await E.setLeverage(A, 'BTC-PERP', 1);
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 60 })); deep(98);
  await assert.rejects(E.placeOrder(A, { cid: 'flip-rest-01', market: 'BTC-PERP', side: 'sell', type: 'limit', sz: 120, px: 110 }), (e) => /^Not enough margin\. This order needs \$6,\d{3}\.\d{2} and you have \$\d,\d{3}\.\d{2} available\.$/.test(e.message) || assert.fail(e.message));
});

// ---------- the ticket's mirror (web/trade2/src/ticket/math.js) and the Reverse button (tables/quick.js), pure, no server ----------
const { pathToFileURL } = require('url');
const load = (f) => import(pathToFileURL(path.join(__dirname, '../../web/trade2/src', f)).href);
const POS = { market: 'BTC-PERP', side: 'long', size: 60, entryPrice: 100.65, markPrice: 98, leverage: 1, margin: 5880, unrealizedPnl: -159, maintenanceMargin: 147 };

test('ticket maxOpen: a market flip counts what the close frees; a waiting limit does not (as the engine)', async () => {
  const M = await load('ticket/math.js');
  const base = { available: 3990, lev: 1, ref: 98, fee: 0.0005, pos: POS, side: 'sell', step: 0.001 };
  const frees = M.flipFrees(POS, 'sell', 98); near(frees, 5880, 1e-9); assert.equal(M.flipFrees(POS, 'buy', 98), 0, 'same side: nothing');
  near(M.flipFrees({ ...POS, side: 'short', markPrice: 102, margin: 6120 }, 'buy', 103), 6120 - 60, 1e-9);
  const lim = M.maxOpen(base); const mkt = M.maxOpen({ ...base, frees });
  // limit: 60 to close + (3990 - 60*98*fee) / (98 * (1 + fee)); market: + 5880 more room
  near(lim, Math.floor((60 + (3990 - 2.94) / (98 * 1.0005)) * 1000) / 1000, 1e-9); near(mkt, Math.floor((60 + (3990 + 5880 - 2.94) / (98 * 1.0005)) * 1000) / 1000, 1e-9);
  assert.ok(mkt >= 120, 'Reverse (120) fits at market'); assert.ok(lim < 120);
  assert.equal(M.maxOpen({ ...base, available: -50 }), 60, 'nothing available: closing is still allowed');
  assert.equal(M.affordable({ ...base, qty: 120, frees }), true); assert.equal(M.affordable({ ...base, qty: 120 }), false); assert.equal(M.affordable({ ...base, qty: 40 }), true, 'a close needs no margin');
});

test('ticket estLiq: no liquidation price for an order the margin cannot carry (500 BTC on $20K)', async () => {
  const M = await load('ticket/math.js');
  const market = { sizeStep: 0.001, tick: 1, maintenanceRate: 0.0125 };
  const account = { equity: 50000, available: 20000, maintenanceMargin: 0 };
  assert.equal(M.estLiq({ market, account, pos: null, side: 'buy', qty: 500, fill: 92584, lev: 10, mode: 'cross', feeRate: 0.00045 }), null);
  const ok = M.estLiq({ market, account, pos: null, side: 'buy', qty: 1, fill: 92584, lev: 10, mode: 'cross', feeRate: 0.00045 });
  assert.ok(ok > 0 && ok < 92584, `a long's liquidation is below the price: ${ok}`);
});

test('Partly Filled text: a limit whose rest still waits says so; a cancelled rest says why', async () => {
  const F2 = await load('core/format.js'); const m = { base: 'BTC', sizeDecimals: 5, priceDecimals: 0, sizeStep: 0.00001, tick: 1 };
  const t1 = F2.partlyText({ side: 'buy', filled: 4.16908, size: 6.431, avgFillPrice: 92584, price: 92590, status: 'partially-filled' }, m);
  assert.match(t1, /^Bought 4\.16908 of 6\.43100 BTC at 92,584\. The rest is still working as a limit order at 92,590\.$/);
  const t2 = F2.partlyText({ side: 'sell', filled: 1, size: 3, status: 'cancelled', reason: 'Filled 1 of 3; the rest was cancelled (not enough liquidity within 5%).' }, m);
  assert.match(t2, /^Sold 1\.00000 of 3\.00000 BTC\. The rest was not filled \(not enough liquidity within 5%\)\.$/);
});

test('Reverse button: allowed when the close frees enough, refused with a reason when it does not', async () => {
  const Q = await load('tables/quick.js');
  const mk = { id: 'BTC-PERP', base: 'BTC', sizeStep: 0.001, sizeDecimals: 3, priceDecimals: 1, tick: 0.1, minNotional: 10, takerFee: 0.0005 };
  const ctx = { market: () => mk };
  const env = (available) => ({ account: { status: 'active', canOpen: true, canClose: true, available }, status: () => ({ status: 'open' }), conn: { state: 'live' } });
  assert.equal(Q.reasons(ctx, env(3990), POS).reverse, '', 'the old rule would have refused: 3990 < 5880');
  assert.match(Q.reasons(ctx, env(3), POS).reverse, /^Not enough margin to reverse: the new position needs about \$5,885\.88 with fees, and closing this one leaves \$5,883\.00 available\.$/);
  assert.equal(Q.reasons(ctx, env(null), POS).reverse, '', 'not known yet: the server judges');
});
