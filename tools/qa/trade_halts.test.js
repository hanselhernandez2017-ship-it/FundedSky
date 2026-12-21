#!/usr/bin/env node
// Tests for market halts and close-only mode on FundedSky Trade (server/trade/engine.js, policy.js; the control board's kv
// trade.markets / trade.halt written by server/trade/adminapi.js): close-only refuses new exposure but allows reduce, close, TP/SL
// and cancel; a halted market takes cancels only, fills and triggers nothing, and its accounts' rule checks and day roll wait until
// it reopens; Halt All covers every market and Practice; the engine's cached settings refresh on adminapi.events 'change'.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/trade_halts.test.js
//
// Runs on a local fs or fs_<lane> database with a fake price feed (nothing reaches Hyperliquid or any outside service). It makes its
// own users and accounts and removes them at the end; kv trade.markets and trade.halt are saved first and put back. Without a local
// database only the pure tests run.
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
const POL = require('../../server/trade/policy');
const ADM = require('../../server/trade/adminapi');
const R = require('../../server/rules');
const CLOSE_ONLY = /^This market is in close-only mode\./;
const HALTED = /^This market is halted\./;

// ---------- pure ----------
test('policy: grows and marketGate', () => {
  assert.equal(POL.grows(0, 1, 1), true, 'opening'); assert.equal(POL.grows(5, 1, 1), true, 'adding'); assert.equal(POL.grows(5, -1, 2), false, 'reducing');
  assert.equal(POL.grows(5, -1, 5), false, 'closing'); assert.equal(POL.grows(5, -1, 7), true, 'flipping'); assert.equal(POL.grows(-3, 1, 1), false);
  const err = (fn) => { try { fn(); return null; } catch (e) { return e; } };
  assert.equal(err(() => POL.marketGate('open', { posSz: 0, sz: 1, dirn: 1 })), null);
  const co = err(() => POL.marketGate('close_only', { posSz: 0, sz: 1, dirn: 1 })); assert.equal(co.status, 409); assert.match(co.message, CLOSE_ONLY);
  assert.equal(err(() => POL.marketGate('close_only', { posSz: 5, sz: 5, dirn: -1 })), null);
  assert.equal(err(() => POL.marketGate('close_only', { posSz: 5, sz: 6, dirn: -1 })).status, 409, 'a flip adds exposure');
  const h = err(() => POL.marketGate('halted', { posSz: 5, sz: 1, dirn: -1 })); assert.equal(h.status, 409); assert.match(h.message, HALTED);
});

// ---------- the engine on the database ----------
const LEV = { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 };
function rulesOf(o = {}) {
  const S = Object.assign({ v: 1, mode: 'perps', kind: 'eval', start: 10000, target: 1000, dll: 300, maxLoss: 400, ddType: 'static', dllMode: 'breach', dllBase: 'dayStartEquity', day: 'UTC', lev: Object.assign({}, LEV), top10: R.PERPS_TOP10.slice(), oiPct: 1 }, o);
  S.lines = { max: S.maxLoss ? S.start - S.maxLoss : null, target: S.kind === 'eval' && S.target ? S.start + S.target : null };
  return S;
}
class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 40, maxLev: 20 }, o)); }
  set(id, q) { this.Q.set(id, Object.assign({ id, funding: 0, halted: false, haltWhy: '' }, this.Q.get(id) || {}, q)); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
let db, F, E; const CT = { markets: {}, halt: {} }; const USERS = []; const FSIDS = []; const TIDS = [];
const CFG0 = { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e6, bookMaxAge: 3000 };
function px(m, p, extra) { F.set(m, Object.assign({ mid: p, mark: p, oracle: p, bid: p, ask: p, halted: false, haltWhy: '', oi: 1e7 }, extra || {})); F.B.set(m, { bids: [[p, 1e7]], asks: [[p, 1e7]], t: Date.now() }); }
function prices() { px('BTC-PERP', 100); px('ETH-PERP', 50); px('SOL-PERP', 20); }
function reopen() { CT.markets = {}; CT.halt = {}; }
const cid = () => 'th' + crypto.randomBytes(8).toString('hex');
const mkt = (o) => Object.assign({ cid: cid(), type: 'market' }, o);
const fail = (p) => p.then(() => null, (e) => e);
async function mkUser() { const tag = crypto.randomBytes(5).toString('hex'); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','Halt Test','trader') RETURNING id", ['T-TH' + tag, 'trade-halts-' + tag + '@example.test']); USERS.push(u.id); return u.id; }
async function prop(o = {}) {
  const uid = await mkUser(); const fsId = 'QA-TH-' + crypto.randomBytes(5).toString('hex').toUpperCase(); FSIDS.push(fsId);
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor) VALUES($1,$2,'classic',10000,'evaluation','active',10000,10000,10000,10000)", [fsId, uid]);
  const a = await db.tx((t) => E.openProp(t, { fsAccount: fsId, userId: uid, kind: 'eval', start: 10000, rules: rulesOf(o.rules || {}) }));
  TIDS.push(a.id); return a.id;
}
async function practice() { const a = await E.ensurePractice(await mkUser()); TIDS.push(a.id); return a.id; }
const acct = (id) => db.one('SELECT * FROM trade_accounts WHERE id=$1', [id]);
const order = (id) => db.one('SELECT * FROM trade_orders WHERE id=$1', [id]);
const posOf = async (id, m) => { const p = await db.one('SELECT sz FROM trade_positions WHERE acct_id=$1 AND market=$2', [id, m]); return p ? +p.sz : 0; };
const T2 = DB_OK ? test : test.skip;
let KV0 = null;

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  KV0 = await db.all("SELECT k, v FROM kv WHERE k IN ('trade.markets','trade.halt')");
  F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC' }); F.add('ETH-PERP', { sym: 'ETH', szDec: 2, hlMaxLev: 25 }); F.add('SOL-PERP', { sym: 'SOL', szDec: 2, hlMaxLev: 20 });
  prices();
  E = ENG.create({ db, feed: F, cfg: CFG0, controls: () => CT, audit: async () => {} });
});
test.after(async () => {
  if (!DB_OK) return;
  await db.q("DELETE FROM kv WHERE k IN ('trade.markets','trade.halt')"); for (const r of KV0) await db.q('INSERT INTO kv(k,v) VALUES($1,$2)', [r.k, JSON.stringify(r.v)]);
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [TIDS.map((i) => 'T' + i)]);
  await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]); await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await db.end();
});

T2('close-only: new exposure refused (409) on prop and Practice; reduce, close, TP/SL and cancel work; a resting order that adds is cancelled', async () => {
  prices(); reopen();
  for (const id of [await prop(), await practice()]) {
    await E.placeOrder(id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10, sl: 90 }));
    const lim = await E.placeOrder(id, { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 95 });
    const keep = await E.placeOrder(id, { cid: cid(), market: 'ETH-PERP', side: 'buy', type: 'limit', sz: 1, px: 40 });
    CT.markets['BTC-PERP'] = { status: 'close_only' };
    for (const o of [mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }), mkt({ market: 'BTC-PERP', side: 'sell', sz: 11 }), { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 99 }]) {
      const e = await fail(E.placeOrder(id, o)); assert.equal(e && e.status, 409, JSON.stringify(o)); assert.match(e.message, CLOSE_ONLY);
    }
    assert.equal((await E.placeOrder(id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 2, reduceOnly: true }))).order.status, 'filled', 'reduce-only');
    assert.equal((await E.placeOrder(id, mkt({ market: 'BTC-PERP', side: 'sell', sz: 1 }))).order.status, 'filled', 'a plain order that only reduces');
    assert.equal(await posOf(id, 'BTC-PERP'), 7);
    // another market is not affected
    assert.equal((await E.placeOrder(id, mkt({ market: 'SOL-PERP', side: 'buy', sz: 1 }))).order.status, 'filled');
    // the resting buy that would add is cancelled when the price reaches it; the stop loss still triggers and closes
    px('BTC-PERP', 89); await E.processMarket('BTC-PERP');
    const l = await order(lim.order.id); assert.equal(l.status, 'cancelled'); assert.match(l.reason, /close-only/);
    assert.equal(await posOf(id, 'BTC-PERP'), 0, 'stop loss closed the position in a close-only market');
    assert.ok(await db.one("SELECT 1 FROM trade_fills WHERE acct_id=$1 AND kind='sl'", [id]));
    assert.equal((await E.cancel(id, keep.order.id)).order.status, 'cancelled', 'cancel works');
    // flat again: re-opening is refused, closePosition of the other market works
    assert.match((await fail(E.placeOrder(id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })))).message, CLOSE_ONLY);
    CT.markets['SOL-PERP'] = { status: 'close_only' }; assert.equal((await E.closePosition(id, 'SOL-PERP', cid())).order.status, 'filled');
    reopen(); prices();
  }
});

T2('halted: cancels only; nothing fills or triggers; no breach and no day roll while halted; checks run after resume', async () => {
  prices(); reopen();
  const A = await prop(); const B = await prop(); const P = await practice();
  // A: a long with TP/SL and a resting limit; B: a long that will be under its max loss line during the halt
  await E.placeOrder(A, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1, tp: 105, sl: 95 }));
  const lim = await E.placeOrder(A, { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 90 });
  await E.placeOrder(B, mkt({ market: 'BTC-PERP', side: 'buy', sz: 100 }));
  await E.placeOrder(P, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }));
  const yesterday = R.utcMidnight(new Date(), -1); await db.q('UPDATE trade_accounts SET day_start_at=$2 WHERE id=$1', [B, yesterday]);
  CT.markets['BTC-PERP'] = { status: 'halted' };
  for (const id of [A, P]) {
    for (const o of [mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }), mkt({ market: 'BTC-PERP', side: 'sell', sz: 1, reduceOnly: true })]) { const e = await fail(E.placeOrder(id, o)); assert.equal(e && e.status, 409); assert.match(e.message, HALTED); }
    const c = await fail(E.closePosition(id, 'BTC-PERP', cid())); assert.equal(c.status, 409); assert.match(c.message, HALTED);
    assert.match((await fail(E.setLeverage(id, 'BTC-PERP', 2))).message, HALTED);
  }
  // prices run through the limit, the take profit and (for B) the max loss line: nothing happens
  px('BTC-PERP', 85); await E.processMarket('BTC-PERP'); px('BTC-PERP', 110); await E.processMarket('BTC-PERP'); px('BTC-PERP', 90); await E.processMarket('BTC-PERP');
  assert.equal((await order(lim.order.id)).status, 'open', 'resting limit did not fill');
  assert.equal((await db.all("SELECT 1 FROM trade_orders WHERE acct_id=$1 AND type IN ('tp','sl') AND status='open'", [A])).length, 2, 'TP/SL did not trigger');
  assert.equal(await posOf(A, 'BTC-PERP'), 1);
  const r = await E.enforce(B); assert.equal(r.stale, true); assert.equal((await acct(B)).status, 'active', 'no breach while halted');
  assert.equal(new Date((await acct(B)).day_start_at).getTime(), yesterday.getTime(), 'day roll waits');
  assert.equal(await E.checkLiq(P), false);
  const st = await E.state(B); assert.equal(st.acct.checksWait, true); assert.equal(st.acct.haltedMarket, 'BTC-PERP'); assert.equal(st.sum.positions[0].status, 'halted'); assert.equal(st.markets.status['BTC-PERP'], 'halted');
  // a prop account whose checks wait cannot add exposure elsewhere (it could trade past its lines unseen); Practice can
  const w = await fail(E.placeOrder(B, mkt({ market: 'ETH-PERP', side: 'buy', sz: 1 }))); assert.equal(w.status, 409); assert.match(w.message, /Rule checks on this account are waiting while BTC-USD is halted/);
  assert.equal((await E.placeOrder(P, mkt({ market: 'ETH-PERP', side: 'buy', sz: 1 }))).order.status, 'filled');
  // staff close waits too (nothing is closed at a halted price); cancels work
  assert.match((await fail(E.close(B, { reason: 'x' }))).message, /BTC-USD is halted/);
  assert.equal((await E.cancel(A, lim.order.id)).order.status, 'cancelled');
  // resume at 90: the first price-loop pass rolls B's day and breaches it at the live price, and A's stop loss (95) triggers
  delete CT.markets['BTC-PERP']; await E.processMarket('BTC-PERP');
  const b = await acct(B); assert.equal(b.status, 'breached'); assert.equal(new Date(b.day_start_at).getTime(), R.utcMidnight().getTime(), 'rolled on resume');
  assert.ok(await db.one("SELECT 1 FROM trade_events WHERE acct_id=$1 AND kind='day_closed'", [B]));
  assert.ok(await db.one("SELECT 1 FROM trade_fills WHERE acct_id=$1 AND kind='breach' AND px=90", [B]), 'closed at the live price after resume');
  assert.equal(await posOf(A, 'BTC-PERP'), 0, 'stop loss triggers after resume'); assert.ok(await db.one("SELECT 1 FROM trade_fills WHERE acct_id=$1 AND kind='sl'", [A]));
  reopen(); prices();
});

T2('Halt All: every market refuses orders (prop and Practice), per-market settings apply again after Resume', async () => {
  prices(); reopen(); const A = await prop(); const P = await practice();
  await E.placeOrder(A, mkt({ market: 'SOL-PERP', side: 'buy', sz: 1 }));
  CT.markets['ETH-PERP'] = { status: 'close_only' }; CT.halt = { all: true };
  for (const id of [A, P]) for (const m of ['BTC-PERP', 'ETH-PERP', 'SOL-PERP']) { const e = await fail(E.placeOrder(id, mkt({ market: m, side: 'buy', sz: 1 }))); assert.equal(e && e.status, 409, m); assert.match(e.message, HALTED, m); }
  assert.equal((await E.enforce(A)).stale, true); assert.equal(E.statusNow('XYZ-NVDA-PERP'), 'halted'); assert.equal(E.marketStatus().all, true);
  CT.halt = { all: false };
  assert.equal((await E.placeOrder(A, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 }))).order.status, 'filled');
  assert.match((await fail(E.placeOrder(A, mkt({ market: 'ETH-PERP', side: 'buy', sz: 1 })))).message, CLOSE_ONLY, 'close-only again after Resume');
  reopen();
});

T2('settings cache: read from kv, refreshed at once on adminapi.events change (not only on the timer); controls event emitted', async () => {
  prices(); reopen();
  await db.q("DELETE FROM kv WHERE k IN ('trade.markets','trade.halt')");
  const E3 = ENG.create({ db, feed: F, cfg: CFG0, ctrlMs: 600000, audit: async () => {} });
  try {
    const seen = []; E3.on('controls', (c) => seen.push(c));
    const id = await practice();
    assert.equal((await E3.placeOrder(id, mkt({ market: 'SOL-PERP', side: 'buy', sz: 1 }))).order.status, 'filled');
    await db.q("INSERT INTO kv(k,v) VALUES('trade.markets',$1)", [JSON.stringify({ 'SOL-PERP': { status: 'halted', reason: 'qa', by: 1, at: new Date().toISOString() } })]);
    assert.equal(E3.statusNow('SOL-PERP'), 'open', 'cached (the 10-minute timer has not run)');
    ADM.events.emit('change', await ADM.readControls(db));
    assert.equal(E3.statusNow('SOL-PERP'), 'halted'); assert.equal(seen.length, 1);
    const e = await fail(E3.placeOrder(id, mkt({ market: 'SOL-PERP', side: 'buy', sz: 1 }))); assert.equal(e && e.status, 409); assert.match(e.message, HALTED);
    // Halt All from kv, announced without a payload: the next read goes to the database
    await db.q("INSERT INTO kv(k,v) VALUES('trade.halt',$1)", [JSON.stringify({ all: true, reason: 'qa' })]); await db.q("DELETE FROM kv WHERE k='trade.markets'");
    ADM.events.emit('change');
    assert.match((await fail(E3.placeOrder(id, mkt({ market: 'BTC-PERP', side: 'buy', sz: 1 })))).message, HALTED);
    await db.q("DELETE FROM kv WHERE k='trade.halt'"); ADM.events.emit('change', await ADM.readControls(db));
    assert.equal(E3.statusNow('SOL-PERP'), 'open'); assert.equal((await E3.placeOrder(id, mkt({ market: 'SOL-PERP', side: 'sell', sz: 1 }))).order.status, 'filled');
    assert.ok(seen.length >= 3);
  } finally { E3.stop(); }
  assert.equal(ADM.events.listeners('change').length, 0, 'stop() removes the listener');
});
