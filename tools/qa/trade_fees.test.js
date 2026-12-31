#!/usr/bin/env node
// Tests for the trading fee setting (Back Office › Trading Platforms › Trading Fees; server/trade/adminapi.js GET/POST /fees) and how
// the engine (server/trade/engine.js feesFor, config()) applies it: who may read and change it, validation, the audit row (old -> new,
// who, reason), the crypto and the stocks, indices and commodities pairs, a change reaching the very next fill without a restart (the
// 30-second trade.cfg cache is dropped on the 'cfg' event), and fills already made keeping the fee they paid.
// Routes run in this process on a small express app; kv, audit, users and trade tables are the local database's. kv trade.cfg is
// saved first and put back at the end; the users (and everything they own) and audit rows the test makes are removed.
// Nothing here reaches Hyperliquid, the external engine, fundedsky.com or any other outside service.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/trade_fees.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const EventEmitter = require('events');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

const express = require('express');
const db = require('../../server/db');
const { HttpError } = require('../../server/util');
const A = require('../../server/trade/adminapi');
const ENG = require('../../server/trade/engine');
const PC = require('../../server/pte/config');
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

// ---------- pure ----------
test('defaults: 4.5 / 1.5 bps for crypto, 2 / 0.5 for stocks, indices and commodities (owner, 28 Dec)', () => {
  assert.equal(ENG.DEF.takerBps, 4.5); assert.equal(ENG.DEF.makerBps, 1.5); assert.equal(ENG.DEF.tradfiTakerBps, 2); assert.equal(ENG.DEF.tradfiMakerBps, 0.5);
  assert.deepEqual(A.feesOf(null), { takerBps: 4.5, makerBps: 1.5, tradfiTakerBps: 2, tradfiMakerBps: 0.5 });
  assert.deepEqual(A.feesOf({ takerBps: 4, makerBps: 'x', tradfiTakerBps: -1 }), { takerBps: 4, makerBps: 1.5, tradfiTakerBps: 2, tradfiMakerBps: 0.5 }, 'an unsaved stocks pair shows its default');
});
test('feeBps: 0 to 10 bps with at most 2 decimals; anything else refused', () => {
  assert.equal(A.feeBps(0, 'x'), 0); assert.equal(A.feeBps(10, 'x'), 10); assert.equal(A.feeBps('4.5', 'x'), 4.5); assert.equal(A.feeBps(1.25, 'x'), 1.25);
  for (const v of [-0.5, 10.01, 11, '1e1', 'abc', '', null, undefined, {}, [], NaN, Infinity, 4.125, '4,5']) assert.throws(() => A.feeBps(v, 'x'), HttpError, String(v));
});
test('feesFor: crypto markets pay the crypto pair; stocks, indices and commodities the other; unknown markets the crypto pair', () => {
  const c = { takerBps: 4, makerBps: 1, tradfiTakerBps: 2, tradfiMakerBps: 0.5 };
  assert.deepEqual(ENG.feesFor(c, { cat: 'crypto' }), { taker: 4, maker: 1, cls: 'crypto' });
  for (const cat of ['stocks', 'indices', 'commodities']) assert.deepEqual(ENG.feesFor(c, { cat }), { taker: 2, maker: 0.5, cls: 'tradfi' }, cat);
  assert.equal(ENG.feesFor(c, null).taker, 4); assert.equal(ENG.feesFor(c, {}).taker, 4);
  assert.deepEqual(ENG.feesFor({ takerBps: 4, makerBps: 1 }, { cat: 'stocks' }), { taker: 2, maker: 0.5, cls: 'tradfi' }, 'no stocks pair saved: its default');
  assert.equal(ENG.feesFor(c, { id: 'XYZ-NVDA-PERP' }).taker, 2, 'an unknown dex id goes by its three-part form'); assert.equal(ENG.feesFor(c, { id: 'BTC-PERP' }).taker, 4);
});

// ---------- routes and engine on the database ----------
const h = (fn) => async (req, res) => { try { const out = await fn(req, res); if (!res.headersSent) res.json(out || { ok: true }); } catch (e) { res.status(e instanceof HttpError ? e.status : 500).json({ error: e.message }); } };
let server; let PORT; const U = {}; let SAVED; let E; const USERS = [];
const gate = (req, res, next) => { const u = U[req.headers['x-qa-user']]; if (!u) return res.status(401).json({ error: 'Please log in.' }); req.user = u; next(); };
function call(method, path, who, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body); const headers = { 'Content-Type': 'application/json' }; if (who) headers['X-QA-User'] = who;
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: '/api/admin/trade' + path, headers }, (res) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => { let json = null; try { json = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json }); }); });
    r.on('error', reject); r.end(data || undefined);
  });
}
const cfgNow = async () => ((await db.one("SELECT v FROM kv WHERE k='trade.cfg'")) || {}).v || null;
const body = (o) => Object.assign({ takerBps: 4.5, makerBps: 1.5, tradfiTakerBps: 2, tradfiMakerBps: 0.5, reason: 'qa fee test', confirm: true }, o);

class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 20, maxLev: 20 }, o)); }
  set(id, q) { this.Q.set(id, Object.assign({ id, funding: 0, halted: false, haltWhy: '' }, this.Q.get(id) || {}, q)); }
  setBook(id, bids, asks) { this.B.set(id, { bids, asks, t: Date.now() }); const q = this.Q.get(id) || {}; this.set(id, { bid: bids[0][0], ask: asks[0][0], mid: q.mid || (bids[0][0] + asks[0][0]) / 2 }); }
  instrument(id) { return this.I.get(id) || null; }
  list() { return [...this.I.values()]; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
const ladder = (px, step, sz, n, dir) => Array.from({ length: n }, (_, i) => [+(px + dir * i * step).toFixed(6), sz]);
const FEED = new FakeFeed();
function prices() {
  FEED.set('BTC-PERP', { mid: 100, mark: 100, oracle: 100 }); FEED.setBook('BTC-PERP', ladder(99.9, 0.1, 50, 30, -1), ladder(100.1, 0.1, 50, 30, 1));
  FEED.set('XYZ-NVDA-PERP', { mid: 200, mark: 200, oracle: 200 }); FEED.setBook('XYZ-NVDA-PERP', ladder(199.8, 0.2, 50, 30, -1), ladder(200.2, 0.2, 50, 30, 1));
}
const mkt = (o) => Object.assign({ cid: 'f' + crypto.randomBytes(6).toString('hex'), type: 'market' }, o);

test.before(async () => {
  if (!DB_OK) return;
  SAVED = await cfgNow(); await db.q("DELETE FROM kv WHERE k='trade.cfg'");
  for (const role of ['admin', 'risk', 'finance', 'support', 'trader']) {
    const tag = crypto.randomBytes(5).toString('hex');
    U[role] = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role) VALUES($1,$2,'x','QA',$3,$4) RETURNING id, role, first, last", ['QA-TFEE-' + tag, `qa-tfee-${tag}@example.test`, role, role]);
    USERS.push(U[role].id);
  }
  const app = express(); app.use(express.json());
  A.mount(app, { h, gate, db, feed: () => null, engine: () => null });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); PORT = server.address().port;
  FEED.add('BTC-PERP', { cat: 'crypto' }); FEED.add('XYZ-NVDA-PERP', { cat: 'stocks', dex: 'xyz', szDec: 2, hlMaxLev: 10, maxLev: 10 }); prices();
  // no o.cfg: this engine reads kv trade.cfg like the app's, with its 30-second cache
  E = ENG.create({ db, feed: FEED, controls: { markets: {}, halt: {} }, scope: async () => (await db.all('SELECT id FROM trade_accounts WHERE user_id = ANY($1::bigint[])', [USERS])).map((r) => r.id) });
});
test.after(async () => {
  if (server) server.close(); if (E) E.stop();
  if (DB_OK) {
    await db.q('DELETE FROM audit WHERE actor_id = ANY($1::int[])', [USERS]); await db.q('DELETE FROM users WHERE id = ANY($1::int[])', [USERS]);
    await db.q("DELETE FROM kv WHERE k='trade.cfg'"); if (SAVED) await db.q("INSERT INTO kv(k,v) VALUES('trade.cfg',$1)", [JSON.stringify(SAVED)]);
  }
  await db.end().catch(() => {});
});
const skip = () => !DB_OK;

test('reads: admin, risk and finance see the fees (only admin may write); support and traders are refused', { skip: skip() }, async () => {
  for (const w of ['admin', 'risk', 'finance']) { const r = await call('GET', '/fees', w); assert.equal(r.status, 200, w); assert.equal(r.json.takerBps, 4.5); assert.equal(r.json.tradfiMakerBps, 0.5); assert.equal(r.json.can.write, w === 'admin', w); assert.equal(r.json.engine.next.takerFeeRate, '0.00045'); }
  for (const w of ['support', 'trader']) { const r = await call('GET', '/fees', w); assert.equal(r.status, 403, w); }
});
test('changes: support, risk, finance and traders are refused and nothing is saved', { skip: skip() }, async () => {
  for (const w of ['support', 'risk', 'finance', 'trader']) { const r = await call('POST', '/fees', w, body({ takerBps: 3 })); assert.equal(r.status, 403, w); assert.match(r.json.error, /Only admins/); }
  assert.equal(await cfgNow(), null); assert.equal((await db.all("SELECT 1 FROM audit WHERE action='trade.fees' AND actor_id = ANY($1::int[])", [USERS])).length, 0);
});
test('validation: range, decimals, maker above taker, missing values, reason and confirm', { skip: skip() }, async () => {
  const bad = [[{ takerBps: 10.5 }, /from 0 to 10/], [{ makerBps: -1 }, /from 0 to 10/], [{ tradfiTakerBps: 'abc' }, /stocks, indices and commodities taker/], [{ takerBps: 4.125 }, /2 decimals/],
    [{ makerBps: 5 }, /crypto maker fee cannot be higher/], [{ tradfiTakerBps: 1, tradfiMakerBps: 1.5 }, /stocks, indices and commodities maker fee cannot be higher/], [{ tradfiMakerBps: undefined }, /stocks, indices and commodities maker/],
    [{ reason: 'x' }, /reason/], [{ confirm: false }, /Confirm/]];
  for (const [o, re] of bad) { const r = await call('POST', '/fees', 'admin', body(o)); assert.equal(r.status, 400, JSON.stringify(o)); assert.match(r.json.error, re, JSON.stringify(o)); }
  assert.equal(await cfgNow(), null, 'nothing saved');
  const same = await call('POST', '/fees', 'admin', body({})); assert.equal(same.status, 200); assert.equal(same.json.changed, false, 'the defaults again change nothing');
  assert.equal((await db.all("SELECT 1 FROM audit WHERE action='trade.fees' AND actor_id = ANY($1::int[])", [USERS])).length, 0);
});

test('a change is saved, audited (old -> new, who, reason), reaches the next fill at once, and earlier fills keep their fee', { skip: skip() }, async () => {
  await db.q("INSERT INTO kv(k,v) VALUES('trade.cfg','{\"startBalance\":50000}') ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v");
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','Fee Test','trader') RETURNING id", ['T-TFEE' + crypto.randomBytes(4).toString('hex'), `qa-tfee-t-${crypto.randomBytes(4).toString('hex')}@example.test`]); USERS.push(u.id);
  const acct = (await E.ensurePractice(u.id)).id;
  // 1. defaults: 4.5 bps crypto, 2 bps stocks. Warms the engine's 30-second cache.
  prices(); const f1 = (await E.placeOrder(acct, mkt({ market: 'BTC-PERP', side: 'buy', sz: 10 }))).fills[0];
  near(+f1.fee, +f1.sz * +f1.px * 4.5 / 1e4);
  prices(); const s1 = (await E.placeOrder(acct, mkt({ market: 'XYZ-NVDA-PERP', side: 'buy', sz: 5 }))).fills[0];
  near(+s1.fee, +s1.sz * +s1.px * 2 / 1e4);
  const before = await db.all('SELECT id, market, fee FROM trade_fills WHERE acct_id=$1 ORDER BY id', [acct]); assert.equal(before.length, 2);
  near(+before[0].fee, +f1.fee); near(+before[1].fee, +s1.fee);
  // 2. the admin lowers both pairs (stocks more than crypto)
  const r = await call('POST', '/fees', 'admin', body({ takerBps: 4, makerBps: 1, tradfiTakerBps: 2, tradfiMakerBps: 0.5, reason: 'match the market' }));
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.changed, true); assert.equal(r.json.takerBps, 4); assert.equal(r.json.tradfiTakerBps, 2);
  const v = await cfgNow(); assert.equal(v.startBalance, 50000, 'the rest of trade.cfg is kept'); assert.deepEqual([v.takerBps, v.makerBps, v.tradfiTakerBps, v.tradfiMakerBps], [4, 1, 2, 0.5]);
  const au = await db.all("SELECT actor_id, target, meta FROM audit WHERE action='trade.fees' AND actor_id=$1", [U.admin.id]);
  assert.equal(au.length, 1); assert.equal(au[0].target, 'trade.cfg'); assert.equal(au[0].meta.reason, 'match the market');
  assert.deepEqual(au[0].meta.from, { takerBps: 4.5, makerBps: 1.5, tradfiTakerBps: 2, tradfiMakerBps: 0.5 }); assert.deepEqual(au[0].meta.to, { takerBps: 4, makerBps: 1, tradfiTakerBps: 2, tradfiMakerBps: 0.5 });
  const g = await call('GET', '/fees', 'risk'); assert.equal(g.json.history[0].reason, 'match the market'); assert.equal(g.json.history[0].byId, U.admin.id);
  assert.equal(g.json.engine.next.takerFeeRate, '0.0004', 'new external-engine accounts would get the crypto pair');
  assert.deepEqual([g.json.engine.next.tradfiTakerFeeRate, g.json.engine.next.tradfiMakerFeeRate], [PC.fromBps(g.json.tradfiTakerBps), PC.fromBps(g.json.tradfiMakerBps)], 'and the other pair');
  // 3. the very next fills (well inside the 30-second cache) pay the new rates, by class
  prices(); const f2 = (await E.placeOrder(acct, mkt({ market: 'BTC-PERP', side: 'sell', sz: 10 }))).fills[0];
  near(+f2.fee, +f2.sz * +f2.px * 4 / 1e4);
  prices(); const s2 = (await E.placeOrder(acct, mkt({ market: 'XYZ-NVDA-PERP', side: 'sell', sz: 5 }))).fills[0];
  near(+s2.fee, +s2.sz * +s2.px * 2 / 1e4);
  // 4. the earlier fills are untouched
  const after = await db.all('SELECT id, market, fee FROM trade_fills WHERE acct_id=$1 ORDER BY id', [acct]); assert.equal(after.length, 4);
  assert.deepEqual(after.slice(0, 2), before, 'the earlier fill rows are exactly as they were');
  near(+after[2].fee, +f2.fee); near(+after[3].fee, +s2.fee);
  // 5. the account's state reports both pairs for the old trade page
  const st = await E.state(acct); assert.deepEqual([st.fees.taker, st.fees.maker, st.fees.tradfi.taker, st.fees.tradfi.maker], [4, 1, 2, 0.5]);
});
