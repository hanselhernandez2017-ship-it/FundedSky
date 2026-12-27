#!/usr/bin/env node
// FundedSky Trade: a fill that flips a position (one order larger than it, as Trade 2's Reverse sends) cancels the old side's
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
