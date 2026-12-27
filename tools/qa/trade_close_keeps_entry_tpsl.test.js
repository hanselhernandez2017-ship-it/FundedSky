#!/usr/bin/env node
// FundedSky Trade: when a position goes flat (a 100% close, Close All, a TP/SL that flattens it) the TP/SL of a different entry
// order still resting in the same market are kept: 'waiting' ones stay waiting, ones a partial fill made active go back to
// waiting, and they become active when that entry fills. The closed position's own TP/SL and reduce-only orders are cancelled,
// and the waiting TP/SL of a reduce-only order cancelled that way go with it (no orphans).
// Local database only, with a fake feed (nothing reaches Hyperliquid):
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/trade_close_keeps_entry_tpsl.test.js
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
async function user() { const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 8); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','Close Keep Test','trader') RETURNING id", ['T-CK' + tag, 'trade-closekeep-' + tag + '@example.test']); USERS.push(u.id); return (await E.ensurePractice(u.id)).id; }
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


const kids = async (id) => (await db.all('SELECT type, status, reason FROM trade_orders WHERE parent_id=$1 ORDER BY type', [id])).map((x) => [x.type, x.status, x.reason || '']);
const statusOf = async (id) => (await db.one('SELECT status FROM trade_orders WHERE id=$1', [id])).status;

T2('close 100%: a resting entry keeps its waiting TP/SL, the closed long loses its own; the entry fills later and its TP/SL become active', async () => {
  prices(); const A = await user();
  const pend = await E.placeOrder(A, { cid: 'ck-entry-01', market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 95, tp: 105, sl: 90 });
  const long = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1, tp: 110, sl: 92 }));
  assert.deepEqual(await kids(long.order.id), [['sl', 'open', ''], ['tp', 'open', '']]);
  await E.closePosition(A, 'BTC-PERP', 'ck-close-01');
  assert.deepEqual(await kids(long.order.id), [['sl', 'cancelled', 'Position closed'], ['tp', 'cancelled', 'Position closed']]);
  assert.equal(await statusOf(pend.order.id), 'open', 'the entry still rests');
  assert.deepEqual(await kids(pend.order.id), [['sl', 'waiting', ''], ['tp', 'waiting', '']], 'its TP/SL stay waiting');
  // the price falls through the entry: it fills, and its TP/SL protect the new long
  prices(94.5); await E.processMarket('BTC-PERP');
  assert.equal(await statusOf(pend.order.id), 'filled');
  assert.deepEqual(await kids(pend.order.id), [['sl', 'open', ''], ['tp', 'open', '']]);
  const st = await E.state(A); assert.equal(st.sum.positions.length, 1); assert.equal(+st.sum.positions[0].sz, 1);
});

T2('a TP that flattens the position: the resting entry keeps its waiting TP/SL', async () => {
  prices(); const A = await user();
  const long = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1, tp: 103, sl: 92 }));
  const pend = await E.placeOrder(A, { cid: 'ck-entry-02', market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 95, tp: 105, sl: 90 });
  prices(103.5); await E.processMarket('BTC-PERP');
  assert.equal((await E.state(A)).sum.positions.length, 0, 'the TP closed the long');
  assert.deepEqual((await kids(long.order.id)).map((x) => x.slice(0, 2)), [['sl', 'cancelled'], ['tp', 'filled']]);
  assert.deepEqual(await kids(pend.order.id), [['sl', 'waiting', ''], ['tp', 'waiting', '']]);
});

T2('a partly filled entry: closing its position puts its TP/SL back to waiting; the rest fills and they are active again', async () => {
  prices(); const A = await user();
  const pend = await E.placeOrder(A, { cid: 'ck-entry-03', market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 2, px: 95, tp: 105, sl: 90 });
  // only 1 offered at or under 95: the entry fills 1 of 2 and keeps resting
  prices(94.8, 1); F.setBook('BTC-PERP', ladder(94.7, 0.1, 5, 30, -1), [[94.9, 1], [96, 50]]); await E.processMarket('BTC-PERP');
  assert.equal(+(await db.one('SELECT filled_sz FROM trade_orders WHERE id=$1', [pend.order.id])).filled_sz, 1);
  assert.equal(await statusOf(pend.order.id), 'open');
  assert.deepEqual(await kids(pend.order.id), [['sl', 'open', ''], ['tp', 'open', '']]);
  prices(); await E.closePosition(A, 'BTC-PERP', 'ck-close-03');
  assert.equal((await E.state(A)).sum.positions.length, 0);
  assert.deepEqual(await kids(pend.order.id), [['sl', 'waiting', ''], ['tp', 'waiting', '']], 'back to waiting while flat');
  prices(94.5); await E.processMarket('BTC-PERP');
  assert.equal(await statusOf(pend.order.id), 'filled');
  assert.deepEqual(await kids(pend.order.id), [['sl', 'open', ''], ['tp', 'open', '']]);
});

T2('a resting reduce-only order with TP/SL is cancelled on the close, and its waiting TP/SL go with it', async () => {
  prices(); const A = await user();
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  const ro = await E.placeOrder(A, { cid: 'ck-ro-04', market: 'BTC-PERP', side: 'sell', type: 'limit', sz: 1, px: 120, reduceOnly: true, tp: 80, sl: 125 });
  const pend = await E.placeOrder(A, { cid: 'ck-entry-04', market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 95, tp: 105, sl: 90 });
  await E.closePosition(A, 'BTC-PERP', 'ck-close-04');
  assert.equal(await statusOf(ro.order.id), 'cancelled');
  assert.deepEqual((await kids(ro.order.id)).map((x) => x[1]), ['cancelled', 'cancelled'], 'no orphan waiting rows');
  assert.deepEqual(await kids(pend.order.id), [['sl', 'waiting', ''], ['tp', 'waiting', '']]);
});
