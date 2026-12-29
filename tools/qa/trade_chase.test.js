#!/usr/bin/env node
// SkyX (our engine): chase orders and a market order's own max slippage (engine.js header "chase" and "slip").
// A chase order is a limit that rests at the best bid (buy) / best ask (sell), never through the book (post-only), and is moved to the
// new best as the book runs away from it (at most once per chaseMinMs), never away from the market; it fills as a maker at its own price
// and ends (rest cancelled, bell, audit) past its max distance or its time limit. Local database only, with a fake feed and clock:
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/trade_chase.test.js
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

class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 20, maxLev: 20 }, o)); }
  set(id, q) { this.Q.set(id, Object.assign({ id, funding: 0, halted: false, haltWhy: '' }, this.Q.get(id) || {}, q)); }
  setBook(id, bids, asks) { this.B.set(id, { bids, asks, t: Date.now() }); this.set(id, { bid: bids[0][0], ask: asks[0][0] }); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
const ladder = (px, step, sz, n, dir) => Array.from({ length: n }, (_, i) => [+(px + dir * i * step).toFixed(6), sz]);
let db, E, F; const USERS = [];
// a clock the test moves (time limits, the minimum interval between moves)
let NOW = 1e12; const clock = { now: () => NOW, sleep: async (ms) => { NOW += ms; } };
const CFG = { startBalance: 10000, takerBps: 5, makerBps: 2, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e6, bookMaxAge: 3000, execDelayMs: 0, depthWindowMs: 0, chaseMinMs: 500 };
const MINE = async () => (await db.all('SELECT id FROM trade_accounts WHERE user_id = ANY($1::bigint[])', [USERS])).map((r) => r.id);
async function mkUser() { const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 8); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','Chase Test','trader') RETURNING id", ['T-CH' + tag, 'trade-chase-' + tag + '@example.test']); USERS.push(u.id); return u.id; }
const practice = async () => (await E.ensurePractice(await mkUser())).id;
const cid = () => 'c' + Math.random().toString(36).slice(2, 12) + 'x';
const chase = (o) => Object.assign({ cid: cid(), type: 'chase', market: 'BTC-PERP' }, o);
const market = (o) => Object.assign({ cid: cid(), type: 'market', market: 'BTC-PERP' }, o);
// a book around mid: bids from mid - half, asks from mid + half, 0.1 apart, 5 each
function prices(mid = 100, half = 0.1) { F.set('BTC-PERP', { mid, mark: mid, oracle: mid, oi: 1e7 }); F.setBook('BTC-PERP', ladder(+(mid - half).toFixed(6), 0.1, 5, 30, -1), ladder(+(mid + half).toFixed(6), 0.1, 5, 30, 1)); }
// a new book, then the price loop (time moves on by `ms`, past the minimum interval by default)
const tick = async (mid, ms = 600, half) => { NOW += ms; prices(mid, half); await E.processMarket('BTC-PERP'); };
const row = (id) => db.one('SELECT * FROM trade_orders WHERE id=$1', [id]);
const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });
const T2 = DB_OK ? test : test.skip;
test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC', szDec: 3 }); prices();
  E = ENG.create({ db, feed: F, cfg: CFG, scope: MINE, clock, audit: async () => {} });
});
test.after(async () => { if (DB_OK) { await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await db.end(); } });

T2('a chase buy rests at the best bid (never takes), follows the bid up, never crosses, and fills as a maker at its own price', async () => {
  prices(100); const A = await practice();
  const r = await E.placeOrder(A, chase({ side: 'buy', sz: 1 }));
  assert.equal(r.order.type, 'limit'); assert.equal(+r.order.px, 99.9, 'at the best bid'); assert.deepEqual(r.fills, [], 'post-only: nothing filled');
  assert.deepEqual({ ...r.order.chase, until: 0 }, { maxPct: 1, ttlSec: 300, from: 99.9, until: 0, moves: 0 }, 'defaults 1% / 5 min');
  assert.equal(r.order.chase.until, NOW + 300000);
  await tick(100.4); let o = await row(r.order.id); assert.equal(+o.px, 100.3, 'moved to the new best bid'); assert.ok(+o.px < 100.5, 'below the best ask'); assert.equal(o.chase.n, 1);
  await tick(100.6); o = await row(r.order.id); assert.equal(+o.px, 100.5);
  // the bid falls back: the order stays where it is (it never moves away from the market)
  await tick(100.55); o = await row(r.order.id); assert.equal(+o.px, 100.5); assert.equal(o.status, 'open');
  // the ask comes down to it: filled at its own price, as a maker
  await tick(100.35); o = await row(r.order.id); assert.equal(o.status, 'filled');
  const f = await db.one('SELECT * FROM trade_fills WHERE order_id=$1', [r.order.id]);
  assert.equal(f.liquidity, 'maker'); assert.equal(+f.px, 100.5); assert.equal(+f.fee, +(100.5 * 2 / 1e4).toFixed(6), 'maker fee (2 bps)');
  assert.equal(+(await E.state(A)).sum.positions[0].sz, 1);
});

T2('a chase sell rests at the best ask and follows it down; a chase with TP / SL takes them on its fill', async () => {
  prices(100); const A = await practice();
  const r = await E.placeOrder(A, chase({ side: 'sell', sz: 1, tp: 95, sl: 104 }));
  assert.equal(+r.order.px, 100.1);
  await tick(99.7); let o = await row(r.order.id); assert.equal(+o.px, 99.8);
  await tick(99.9); o = await row(r.order.id); assert.equal(+o.px, 99.8, 'the ask rising does not move a sell up');
  await tick(100.0); o = await row(r.order.id); assert.equal(o.status, 'filled', 'the bid reached 99.9 >= 99.8');
  const legs = await db.all("SELECT type, status FROM trade_orders WHERE parent_id=$1 ORDER BY type", [r.order.id]);
  assert.deepEqual(legs.map((x) => [x.type, x.status]), [['sl', 'open'], ['tp', 'open']]);
});

T2('at most one move per chaseMinMs (500 ms) per order', async () => {
  prices(100); const A = await practice();
  const r = await E.placeOrder(A, chase({ side: 'buy', sz: 1 }));
  await tick(100.2, 600); assert.equal(+(await row(r.order.id)).px, 100.1);
  await tick(100.4, 100); assert.equal(+(await row(r.order.id)).px, 100.1, '100 ms later: not yet');
  await tick(100.4, 450); assert.equal(+(await row(r.order.id)).px, 100.3, '550 ms after the last move');
  await E.cancel(A, r.order.id);
});

T2('never through the other side: a quote that disagrees with the book (ask at or below the best bid) holds the order where it is', async () => {
  prices(100); const A = await practice();
  const r = await E.placeOrder(A, chase({ side: 'buy', sz: 1 }));
  NOW += 600; prices(100.4); F.set('BTC-PERP', { ask: 100.3 }); await E.processMarket('BTC-PERP');
  let o = await row(r.order.id); assert.equal(+o.px, 99.9, 'no move to 100.3: it would sit at the quote ask'); assert.equal(o.status, 'open');
  NOW += 600; prices(100.4); await E.processMarket('BTC-PERP'); o = await row(r.order.id); assert.equal(+o.px, 100.3, 'quote and book agree again: it moves');
  await E.cancel(A, r.order.id);
});

T2('past its max distance the chase ends: the rest is cancelled, with a bell and an audit row', async () => {
  prices(100); const A = await practice();
  const r = await E.placeOrder(A, chase({ side: 'buy', sz: 2, chase: { maxPct: 0.5, ttlSec: 600 } }));
  assert.equal(r.order.chase.maxPct, 0.5); assert.equal(r.order.chase.ttlSec, 600);
  await tick(100.3); assert.equal(+(await row(r.order.id)).px, 100.2, 'inside 0.5% of 99.9 (bound 100.3995)');
  await tick(100.6);
  const o = await row(r.order.id); assert.equal(o.status, 'cancelled'); assert.equal(+o.px, 100.2, 'never moved past the bound');
  assert.match(o.reason, /^Chase ended: the price moved more than 0\.5% from where it started \(99\.9\)\.$/);
  const au = await db.one("SELECT meta FROM audit WHERE action='trade.order.chase_end' AND target=$1 ORDER BY id DESC LIMIT 1", ['T' + A]);
  assert.equal(au.meta.why, 'distance'); assert.equal(au.meta.best, 100.5); assert.equal(au.meta.moves, 1); assert.equal(au.meta.rest, 2);
  const uid = (await db.one('SELECT user_id FROM trade_accounts WHERE id=$1', [A])).user_id;
  const n = await db.one("SELECT * FROM notifications WHERE user_id=$1 ORDER BY id DESC LIMIT 1", [uid]);
  assert.match(n.title, /Chase Order Ended on BTC-USD/); assert.match(n.body, /Nothing filled; the order was cancelled\./);
});

T2('time limit: the chase ends after ttl seconds (also while its market is halted); a partial fill keeps what filled', async () => {
  prices(100); const A = await practice();
  const r = await E.placeOrder(A, chase({ side: 'buy', sz: 8, chase: { ttlSec: 60 } }));
  // the ask comes down to 99.9 with 5 there: 5 of 8 fill (only the size shown at its price)
  NOW += 600; F.set('BTC-PERP', { mid: 99.85 }); F.setBook('BTC-PERP', ladder(99.8, 0.1, 5, 30, -1), ladder(99.9, 0.1, 5, 30, 1)); await E.processMarket('BTC-PERP');
  let o = await row(r.order.id); assert.equal(+o.filled_sz, 5); assert.equal(o.status, 'open');
  F.set('BTC-PERP', { halted: true, haltWhy: 'test' }); NOW += 60000; await E.processMarket('BTC-PERP');
  o = await row(r.order.id); assert.equal(o.status, 'cancelled'); assert.match(o.reason, /^Chase ended: it reached its 1 minute time limit\. 5 of 8 filled; the rest was cancelled\.$/);
  F.set('BTC-PERP', { halted: false, haltWhy: '' });
  assert.equal(+(await E.state(A)).sum.positions[0].sz, 5);
});

T2('cancel works; a chase cannot be moved by hand; limits are validated; margin is checked at the furthest chase price', async () => {
  prices(100); const A = await practice();
  const r = await E.placeOrder(A, chase({ side: 'buy', sz: 1 }));
  await rejects(E.modifyOrder(A, r.order.id, { px: 99 }), /A chase order moves its own price/);
  await E.cancel(A, r.order.id); assert.equal((await row(r.order.id)).status, 'cancelled');
  await rejects(E.placeOrder(A, chase({ side: 'buy', sz: 1, chase: { maxPct: 20 } })), /between 0\.1% and 10%/);
  await rejects(E.placeOrder(A, chase({ side: 'buy', sz: 1, chase: { ttlSec: 5 } })), /whole number of seconds from 10 to 3600/);
  await rejects(E.placeOrder(A, chase({ side: 'buy', sz: 1, chase: [1] })), /Chase settings are not valid/);
  // $10,000 at 10x: 990 at 99.9 needs about $9,940 (fits), at 99.9 + 1% about $10,040 (does not)
  await rejects(E.placeOrder(A, chase({ side: 'buy', sz: 990 })), /Not enough margin/);
  const ok = await E.placeOrder(A, chase({ side: 'buy', sz: 980 })); assert.equal(ok.order.status, 'open');
  await E.cancel(A, ok.order.id);
  // a sell chase only moves down: checked at its first price
  const s = await E.placeOrder(A, chase({ side: 'sell', sz: 990 })); assert.equal(s.order.status, 'open'); await E.cancel(A, s.order.id);
});

T2('a restart keeps chasing (the order and its limits are in the row)', async () => {
  prices(100); const A = await practice();
  const r = await E.placeOrder(A, chase({ side: 'buy', sz: 1 }));
  const E2 = ENG.create({ db, feed: F, cfg: CFG, scope: MINE, clock, audit: async () => {} }); await E2.start();
  try { NOW += 600; prices(100.4); await E2.processMarket('BTC-PERP'); assert.equal(+(await row(r.order.id)).px, 100.3); } finally { E2.stop(); }
  await E.cancel(A, r.order.id);
});

T2('max slippage: a market order walks no further than its own bound; never wider than the engine bound; validated', async () => {
  prices(100); const A = await practice();
  // asks 100.1, 100.2, ... 5 each; mid 100. 0.15% -> 100.15: only the first level
  await rejects(E.placeOrder(A, market({ side: 'buy', sz: 8, slip: 0.15 })), /Max size at market right now is 5 BTC \(not enough liquidity within 0\.15%\)/);
  const r = await E.placeOrder(A, market({ side: 'buy', sz: 4, slip: '0.15' })); assert.equal(r.order.status, 'filled'); assert.equal(r.fills[0].px, 100.1);
  // without slip: the engine's 5% bound (8 fills over two levels)
  const r2 = await E.placeOrder(A, market({ side: 'buy', sz: 8 })); assert.equal(+r2.order.filled, 8);
  // a reduce-only close with a tight bound: what is inside fills, the rest is cancelled with the bound in the reason
  const c = await E.placeOrder(A, market({ side: 'sell', sz: 12, reduceOnly: true, slip: 0.15 }));
  assert.equal(+c.order.filled, 5); assert.equal(c.order.status, 'cancelled'); assert.match(c.order.reason, /not enough liquidity within 0\.15%/);
  // 9% asks for more than the engine allows: held to 5%
  await rejects(E.placeOrder(A, market({ side: 'buy', sz: 1e6, slip: 9 })), /within 5%/);
  await rejects(E.placeOrder(A, market({ side: 'buy', sz: 1, slip: 0.05 })), /between 0\.1% and 10%/);
  await rejects(E.placeOrder(A, market({ side: 'buy', sz: 1, slip: 11 })), /between 0\.1% and 10%/);
});
