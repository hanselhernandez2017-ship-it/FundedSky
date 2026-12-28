#!/usr/bin/env node
// Tests for the Paper Trading Engine proxy (server/pte/tradeapi.js behind server/trade/api.js): a trade account with engine='pte'
// answers every Trade 2 route from the engine, with our gates first. Runs against a running local server (a lane) started with
// PTE_BASE pointing at the fake engine, and that lane's own database (the 'pte' integration saved with the fake's test key):
//
//   node tools/dev/pte-fake/server.js --port 8791 --delay 50 &
//   PTE_BASE=http://127.0.0.1:8791 QA_NO_LIMIT=1 bash tools/dev/lane.sh up pte-proxy
//   PTE_FAKE=http://127.0.0.1:8791 FS_PORT=8171 DATABASE_URL=postgres://postgres@localhost:5433/fs_pte_proxy node --test tools/qa/pte_proxy.test.js
//
// It makes its own users, sessions, accounts and engine account and removes our rows at the end (the fake keeps its memory).
// Skipped without a local database, the server or the fake. Nothing here reaches fundedsky.com or a real engine.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const FAKE = String(process.env.PTE_FAKE || '');
const DB_OK = URL_OK && /^http:\/\/127\.0\.0\.1:\d+$/.test(FAKE) && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
process.env.PTE_BASE = FAKE;
const db = require('../../server/db');
const client = require('../../server/pte/client');
const PORT = parseInt(process.env.FS_PORT || '8171', 10);
const HOST = `trade.fundedsky.localhost:${PORT}`;
const NF = 'That trading account was not found.';

function req(method, path, { tok, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { Host: HOST, Accept: 'application/json' };
    if (tok) headers.Cookie = 'fs_sess=' + tok;
    if (method !== 'GET') { headers.Origin = 'http://' + HOST; headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data || ''); }
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path, headers }, (res) => {
      let s = ''; res.setEncoding('utf8'); res.on('data', (c) => { s += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json, headers: res.headers }); });
    });
    r.on('error', reject); r.setTimeout(20000, () => r.destroy(new Error('timeout'))); r.end(data || undefined);
  });
}
const get = (p, tok) => req('GET', p, { tok });
const post = (p, tok, body) => req('POST', p, { tok, body: body || {} });
const fake = (p, body) => fetch(FAKE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
function stream(path, tok, ms) {
  return new Promise((resolve, reject) => {
    const headers = { Host: HOST, Accept: 'text/event-stream' }; if (tok) headers.Cookie = 'fs_sess=' + tok;
    const r = http.request({ host: '127.0.0.1', port: PORT, method: 'GET', path, headers }, (res) => {
      let s = ''; res.setEncoding('utf8'); res.on('data', (c) => { s += c; });
      const done = () => { const events = []; for (const blk of s.split('\n\n')) { const ev = (/^event: (.+)$/m.exec(blk) || [])[1]; const d = (/^data: (.+)$/m.exec(blk) || [])[1]; if (ev) { let data = null; try { data = JSON.parse(d); } catch (e) { data = d; } events.push({ ev, data }); } } resolve({ status: res.statusCode, events, body: s }); };
      if (!/event-stream/.test(res.headers['content-type'] || '')) { res.on('end', done); return; }
      setTimeout(() => { r.destroy(); done(); }, ms);
    });
    r.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); }); r.end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cid = () => 'qa' + crypto.randomBytes(8).toString('hex');

let UP = false;
const U = {}; let T = null; let EXT = null; let FSID = null; let KV0 = null;
const skip = () => !DB_OK || !UP;
const acct = () => 'T' + T;
const st = async (tok) => (await get('/api/trade/account?acct=' + acct(), tok || U.a.tok)).json;
const setBoard = async (markets) => { await db.q("INSERT INTO kv(k,v) VALUES('trade.markets',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [markets]); await sleep(2300); };

test.before(async () => {
  if (!DB_OK) return;
  const okFake = await fetch(FAKE + '/health').then((r) => r.ok).catch(() => false);
  UP = okFake && await get('/api/trade/markets').then((r) => r.status === 200).catch(() => false);
  if (!UP) return;
  KV0 = await db.one("SELECT v FROM kv WHERE k='trade.markets'");
  await fake('/_fake/mark', { instrumentId: 'BTCUSDT-PERP', price: 65000 });
  await fake('/_fake/mark', { instrumentId: 'SOLUSDT-PERP', price: 150 });
  for (const n of ['a', 'b']) {
    const tag = crypto.randomBytes(5).toString('hex'); const tok = 'qa-pte-' + crypto.randomBytes(16).toString('hex');
    const u = await db.one("INSERT INTO users(tid,email,pass_hash,first) VALUES($1,$2,'x','QA') RETURNING id", ['QA-PTE-' + tag, `qa-pte-${tag}@example.test`]);
    await db.q("INSERT INTO sessions(token,user_id,expires_at,hashed) VALUES($1,$2,now()+interval '1 hour',false)", [tok, u.id]);
    U[n] = { id: u.id, tok };
  }
  FSID = 'QA-PTE-' + crypto.randomBytes(4).toString('hex').toUpperCase(); EXT = 'fs-' + FSID;
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,sim,engine) VALUES($1,$2,'classic',50000,'evaluation','active',50000,50000,50000,47000,'{}','pte')", [FSID, U.a.id]);
  const R = require('../../server/rules');
  const rules = { v: 1, mode: 'perps', kind: 'eval', start: 50000, target: 4000, dll: 1500, maxLoss: 3000, ddType: 'static', dllMode: 'breach', lev: Object.assign({}, R.PERPS_LEV), top10: R.PERPS_TOP10.slice(), oiPct: 1, lines: { max: 47000, target: 54000 } };
  T = (await db.one("INSERT INTO trade_accounts(user_id,kind,fs_account,status,start_balance,balance,rules,engine,ext_id) VALUES($1,'eval',$2,'active',50000,50000,$3,'pte',$4) RETURNING id", [U.a.id, FSID, rules, EXT])).id;
  client.setCredentials(async () => ({ gatewayUrl: '', apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  await client.call('POST', '/v1/accounts', { as: { role: 'platform', subject: 'fs-backend' }, read: false,
    body: { accountId: EXT, traderId: 'u' + U.a.id, initialBalance: '50000', config: { maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', phase: 'challenge-1', dailyLossRate: '0.03', maxDrawdownRate: '0.06', profitTargetRate: '0.08' } } });
});
test.after(async () => {
  if (DB_OK && UP) {
    if (KV0) await db.q("UPDATE kv SET v=$1 WHERE k='trade.markets'", [KV0.v]); else await db.q("DELETE FROM kv WHERE k='trade.markets'");
    if (T) { await db.q('DELETE FROM trade_days WHERE acct_id=$1', [T]).catch(() => {}); await db.q('DELETE FROM trade_accounts WHERE id=$1', [T]); }
    if (FSID) await db.q('DELETE FROM accounts WHERE id=$1', [FSID]);
    const ids = Object.values(U).map((u) => u.id);
    await db.q("DELETE FROM trade_accounts WHERE user_id = ANY($1::bigint[]) AND kind='practice'", [ids]).catch(() => {});
    await db.q('DELETE FROM audit_log WHERE actor_id = ANY($1::bigint[])', [ids]).catch(() => {});
    await db.q('DELETE FROM sessions WHERE user_id = ANY($1::bigint[])', [ids]);
    await db.q('DELETE FROM users WHERE id = ANY($1::bigint[])', [ids]);
  }
  await db.end().catch(() => {});
});

test('the account list and state come from the engine, with caps', async (t) => {
  if (skip()) return t.skip('no local server, database or fake engine');
  const L = await get('/api/trade/accounts', U.a.tok); assert.equal(L.status, 200);
  const row = L.json.accounts.find((x) => x.id === T); assert.ok(row, 'PTE account listed');
  assert.deepEqual(row.caps, { orderTypes: ['market', 'limit', 'stop-market'], tif: ['gtc', 'ioc', 'post-only'], marginModes: ['cross'], leverageChange: false });
  assert.equal(row.engine, 'pte'); assert.equal(row.balance, 50000); assert.equal(row.canTrade, true);
  const prac = L.json.accounts.find((x) => x.kind === 'practice'); assert.ok(prac && prac.caps === undefined, 'our-engine accounts send no caps');
  const s = await st(); assert.equal(s.acct.id, T); assert.equal(s.acct.engine, 'pte'); assert.deepEqual(s.acct.caps, row.caps);
  assert.equal(s.sum.balance, 50000); assert.equal(s.sum.equity, 50000); assert.deepEqual(s.orders, []); assert.equal(s.acct.canTrade, true);
  assert.ok(s.acct.rules && s.acct.rules.maxLoss.floor === 47000, 'rules view from the snapshot');
  const boot = await get('/api/trade/boot?acct=' + acct(), U.a.tok); assert.equal(boot.status, 200); assert.equal(boot.json.account.acct.engine, 'pte');
});

test("another trader's PTE account is the same 404 everywhere; market routes fall back", async (t) => {
  if (skip()) return t.skip('no local server, database or fake engine');
  for (const [m, p, b] of [['GET', '/api/trade/account?acct=' + acct()], ['GET', '/api/trade/history?kind=fills&acct=' + acct()], ['GET', '/api/trade/equity?acct=' + acct()],
    ['POST', '/api/trade/order', { acct: acct(), cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.01 }], ['POST', '/api/trade/cancel', { acct: acct(), id: 'x' + cid() }],
    ['POST', '/api/trade/cancel-all', { acct: acct() }], ['POST', '/api/trade/close', { acct: acct(), market: 'BTC-PERP', cid: cid() }], ['POST', '/api/trade/tpsl', { acct: acct(), market: 'BTC-PERP', tp: 70000 }],
    ['POST', '/api/trade/modify', { acct: acct(), orderId: '1', price: 1 }]]) {
    const r = await req(m, p, { tok: U.b.tok, body: b }); assert.equal(r.status, 404, p); assert.equal(r.json.error, NF, p); assert.equal(r.json.code, 'not_found');
  }
  const s = await stream('/api/trade/stream?acct=' + acct(), U.b.tok, 300); assert.equal(s.status, 404);
  const mk = await get('/api/trade/markets?acct=' + acct(), U.b.tok); assert.equal(mk.status, 200); assert.notEqual(mk.json.feed, 'pte');
  const signedOut = await post('/api/trade/order', null, { acct: acct(), cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.01 }); assert.equal(signedOut.status, 401);
});

test('market routes with acct serve the engine prices', async (t) => {
  if (skip()) return t.skip('no local server, database or fake engine');
  const mk = await get('/api/trade/markets?acct=' + acct(), U.a.tok); assert.equal(mk.status, 200); assert.equal(mk.json.feed, 'pte');
  assert.ok(mk.json.markets.some((x) => x.id === 'BTC-PERP')); assert.match(mk.headers['cache-control'], /private/);
  const tk = await get('/api/trade/ticker?m=BTC-PERP&acct=' + acct(), U.a.tok); assert.equal(tk.status, 200); assert.equal(tk.json.market.id, 'BTC-PERP');
  const bad = await get('/api/trade/ticker?m=NOPE-PERP&acct=' + acct(), U.a.tok); assert.equal(bad.status, 404);
  const cd = await get('/api/trade/candles?m=BTC-PERP&iv=1m&acct=' + acct(), U.a.tok); assert.equal(cd.status, 200); assert.ok(Array.isArray(cd.json.candles));
  const lim = await get('/api/trade/limits?m=BTC-PERP&acct=' + acct(), U.a.tok); assert.equal(lim.status, 200); assert.equal(lim.json.maxLev, 10); assert.equal(lim.json.oiPct, 1);
  const lev = await post('/api/trade/leverage', U.a.tok, { acct: acct(), market: 'BTC-PERP', lev: 3 }); assert.equal(lev.status, 200); assert.equal(lev.json.lev, 10); assert.equal(lev.json.fixed, true);
});

test('gates: $10 minimum, class cap, open-interest cap, market board', async (t) => {
  if (skip()) return t.skip('no local server, database or fake engine');
  await fake('/_fake/mark', { instrumentId: 'SOLUSDT-PERP', price: 50 });
  // the proxy reads a quote older than 2 s again before judging the price
  await sleep(2100);
  let r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: cid(), market: 'SOL-PERP', side: 'buy', type: 'market', sz: 0.1 });
  assert.equal(r.status, 400); assert.equal(r.json.code, 'min_notional'); assert.match(r.json.error, /^The smallest order is \$10/);
  await fake('/_fake/mark', { instrumentId: 'SOLUSDT-PERP', price: 150 });
  r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 8 });
  assert.equal(r.status, 400); assert.equal(r.json.code, 'position_limit'); assert.match(r.json.error, /10x its equity/);
  await setBoard({ 'BTC-PERP': { oiPct: 0.00001 } });
  r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.1 });
  assert.equal(r.json.code, 'position_limit'); assert.match(r.json.error, /open interest/);
  await setBoard({ 'BTC-PERP': { status: 'close_only' } });
  r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.01 });
  assert.equal(r.status, 409); assert.equal(r.json.code, 'close_only');
  await setBoard({ 'BTC-PERP': { status: 'halted' } });
  r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', px: 60000, sz: 0.01 });
  assert.equal(r.json.code, 'halted');
  await setBoard({});
  r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.01, tif: 'ioc' });
  assert.equal(r.status, 400); assert.match(r.json.error, /limit orders only/);
});

test('market order fills; position TP/SL as one OCO; close', async (t) => {
  if (skip()) return t.skip('no local server, database or fake engine');
  const c1 = cid();
  let r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: c1, market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.05 });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.order.id, c1); assert.equal(r.json.order.status, 'filled'); assert.equal(r.json.fills.length, 1);
  const again = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: c1, market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.05 });
  assert.equal(again.status, 200); assert.equal(again.json.dup, true, 'a repeated cid returns the order, never a second one');
  let s = await st(); assert.equal(s.sum.positions.length, 1); assert.equal(s.sum.positions[0].market, 'BTC-PERP'); assert.equal(s.sum.positions[0].sz, 0.05); assert.equal(s.sum.positions[0].lev, 10);
  r = await post('/api/trade/tpsl', U.a.tok, { acct: acct(), market: 'BTC-PERP', tp: 70000, sl: 60000 }); assert.equal(r.status, 200, JSON.stringify(r.json));
  await sleep(150); s = await st();
  const legs = s.orders.filter((o) => o.type === 'tp' || o.type === 'sl'); assert.equal(legs.length, 2); assert.ok(legs.every((o) => o.sz === null && o.cid.startsWith('fspos-')), 'whole-position legs');
  const tpId = legs.find((o) => o.type === 'tp').id;
  r = await post('/api/trade/tpsl', U.a.tok, { acct: acct(), market: 'BTC-PERP', tp: 71000 }); assert.equal(r.status, 200);
  s = await st(); const tp2 = s.orders.find((o) => o.type === 'tp'); assert.equal(tp2.id, tpId, 'price moved in place'); assert.equal(tp2.trig, 71000);
  r = await post('/api/trade/tpsl', U.a.tok, { acct: acct(), market: 'BTC-PERP', sl: 70500 }); assert.equal(r.status, 400, 'a stop above the price of a long is refused');
  r = await post('/api/trade/tpsl', U.a.tok, { acct: acct(), market: 'BTC-PERP', sl: null }); assert.equal(r.status, 200);
  await sleep(150); s = await st(); assert.deepEqual(s.orders.filter((o) => o.type === 'tp' || o.type === 'sl').map((o) => o.type), ['tp']);
  // pay lock: new exposure refused, closing allowed
  await db.q("UPDATE trade_accounts SET pay_lock='PO-QA1' WHERE id=$1", [T]);
  r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.01 });
  assert.equal(r.status, 409); assert.equal(r.json.code, 'pay_lock');
  s = await st(); assert.equal(s.acct.canTrade, false); assert.equal(s.acct.payLock, 'PO-QA1');
  r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: cid(), market: 'BTC-PERP', side: 'sell', type: 'market', sz: 0.01, reduceOnly: true });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  // risk pause (our row)
  await db.q("UPDATE trade_accounts SET pay_lock=NULL, status='paused', closed_reason='risk review' WHERE id=$1", [T]);
  r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.01 });
  assert.equal(r.json.code, 'account_paused');
  await db.q("UPDATE trade_accounts SET status='active', closed_reason=NULL WHERE id=$1", [T]);
  r = await post('/api/trade/close', U.a.tok, { acct: acct(), market: 'BTC-PERP', cid: cid() }); assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.order.status, 'filled');
  await sleep(150); s = await st(); assert.equal(s.sum.positions.length, 0); assert.equal(s.orders.length, 0, 'the TP left with the position');
  const f = await get('/api/trade/history?kind=fills&acct=' + acct(), U.a.tok); assert.equal(f.status, 200); assert.ok(f.json.rows.length >= 3);
  assert.ok(f.json.rows.some((x) => x.kind === 'close' && /Close Long/.test(x.direction)));
  const after = await get('/api/trade/history?kind=fills&limit=1&after=' + f.json.rows[f.json.rows.length - 1].id + '&acct=' + acct(), U.a.tok); assert.equal(after.json.rows.length, 1);
  const eq = await get('/api/trade/equity?acct=' + acct(), U.a.tok); assert.equal(eq.status, 200); assert.ok(eq.json.points.length >= 3); assert.equal(eq.json.points[0].length, 3);
});

test('limit with bracket, modify, waiting legs, stop-market, cancel, 50 open orders', async (t) => {
  if (skip()) return t.skip('no local server, database or fake engine');
  const c1 = cid();
  let r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: c1, market: 'BTC-PERP', side: 'buy', type: 'limit', px: 60000, sz: 0.01, tp: 66000, sl: 59000 });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.order.status, 'open'); assert.equal(r.json.order.tif, 'gtc');
  let s = await st(); const kids = s.orders.filter((o) => o.parent === c1); assert.deepEqual(kids.map((k) => k.type).sort(), ['sl', 'tp']); assert.ok(kids.every((k) => k.status === 'waiting'));
  r = await post('/api/trade/cancel', U.a.tok, { acct: acct(), id: c1 + ':tp' }); assert.equal(r.status, 409, 'a waiting leg lives on its entry');
  r = await post('/api/trade/modify', U.a.tok, { acct: acct(), orderId: c1, price: 61000 }); assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.order.px, 61000);
  r = await post('/api/trade/modify', U.a.tok, { acct: acct(), orderId: c1, size: 20 }); assert.equal(r.json.code, 'position_limit', 'a bigger order passes the same gates');
  const c2 = cid();
  r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: c2, market: 'BTC-PERP', side: 'buy', type: 'stop-market', trigger: 70000, sz: 0.01 });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.order.type, 'stop-market'); assert.equal(r.json.order.trig, 70000);
  const c3 = cid();
  r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: c3, market: 'BTC-PERP', side: 'buy', type: 'limit', px: 50000, sz: 0.01, tif: 'post-only' });
  assert.equal(r.status, 200); assert.equal(r.json.order.tif, 'post-only');
  r = await post('/api/trade/cancel', U.a.tok, { acct: acct(), id: c1 }); assert.equal(r.status, 200); assert.equal(r.json.order.status, 'cancelled');
  r = await post('/api/trade/cancel', U.a.tok, { acct: acct(), id: 'nope' + cid() }); assert.equal(r.status, 404);
  await sleep(150);
  for (let i = s.orders.length; i < 60; i++) {
    r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', px: 40000, sz: 0.001 });
    if (r.status !== 200) break;
  }
  assert.equal(r.status, 400); assert.equal(r.json.code, 'too_many_orders'); assert.match(r.json.error, /at most 50 open orders/);
  r = await post('/api/trade/cancel-all', U.a.tok, { acct: acct() }); assert.equal(r.status, 200); assert.equal(r.json.cancelled, 50);
  await sleep(200); s = await st(); assert.equal(s.orders.length, 0);
  const h = await get('/api/trade/history?kind=orders&limit=5&acct=' + acct(), U.a.tok); assert.equal(h.json.rows.length, 5);
  const h2 = await get('/api/trade/history?kind=orders&limit=5&before=' + h.json.rows[4].id + '&acct=' + acct(), U.a.tok); assert.equal(h2.json.rows.length, 5); assert.notEqual(h2.json.rows[0].id, h.json.rows[0].id);
});

test('engine close-only and a breach show on the state; the stream carries the PTE account', async (t) => {
  if (skip()) return t.skip('no local server, database or fake engine');
  const sv = await stream('/api/trade/stream?m=BTC-PERP&acct=' + acct(), U.a.tok, 1500); assert.equal(sv.status, 200);
  const hello = sv.events.find((e) => e.ev === 'hello'); assert.equal(hello.data.feed, 'pte');
  const a = sv.events.find((e) => e.ev === 'acct'); assert.ok(a && a.data.acct.engine === 'pte' && a.data.acct.caps);
  assert.ok(sv.events.some((e) => e.ev === 'mids'));
  await client.call('PUT', '/v1/accounts/' + EXT + '/trading', { as: { role: 'platform', subject: 'fs-backend' }, body: { mode: 'CLOSE_ONLY', reason: 'qa' }, read: false });
  let s = await st(); assert.equal(s.acct.status, 'paused'); assert.equal(s.acct.canTrade, false);
  let r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.01 }); assert.equal(r.json.code, 'account_paused');
  await client.call('PUT', '/v1/accounts/' + EXT + '/trading', { as: { role: 'platform', subject: 'fs-backend' }, body: { mode: 'OPEN', reason: 'qa' }, read: false });
  // the server's ingester (started at boot) mirrors CLOSE_ONLY as our row 'paused' and OPEN back to 'active' a moment later; our
  // own 'paused' wins in the gates until then, so wait for the mirror before ordering
  for (let i = 0; i < 30 && (await st()).acct.status !== 'active'; i++) await sleep(100);
  r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 1 }); assert.equal(r.status, 200, JSON.stringify(r.json));
  await fake('/_fake/mark', { instrumentId: 'BTCUSDT-PERP', price: 61000 });
  s = await st(); assert.equal(s.acct.status, 'breached'); assert.equal(s.acct.canTrade, false); assert.match(s.acct.reason, /broke a rule/);
  r = await post('/api/trade/order', U.a.tok, { acct: acct(), cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.01 }); assert.equal(r.json.code, 'account_locked');
  await fake('/_fake/mark', { instrumentId: 'BTCUSDT-PERP', price: 65000 });
});
