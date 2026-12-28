#!/usr/bin/env node
// Stocks, indices and commodities on the trading engine (owner, Dec 28 2026): the engine's AAPL-PERP (base AAPL) is our feed's
// XYZ-AAPL-PERP, so it shows under Stocks with the stock leverage class, and old rows and links under AAPL-PERP still resolve.
//
//   1. pure: server/pte/instruments.js mapping, canon / aliases, leverage class and cap, fee class (always runs)
//   2. server/pte/market.js against the fake engine started here (always runs)
//   3. an engine account's trade flow on a running lane started with PTE_BASE at the fake engine (skipped without one):
//        node tools/dev/pte-fake/server.js --port 8794 --delay 50 &
//        PTE_BASE=http://127.0.0.1:8794 QA_NO_LIMIT=1 bash tools/dev/lane.sh up pte-tradfi
//        PTE_FAKE=http://127.0.0.1:8794 FS_PORT=8144 DATABASE_URL=postgres://postgres@localhost:5433/fs_pte_tradfi node --test tools/qa/pte_tradfi.test.js
// Nothing here reaches fundedsky.com or a real engine.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const FAKE = String(process.env.PTE_FAKE || '');
const LIVE_OK = URL_OK && /^http:\/\/127\.0\.0\.1:\d+$/.test(FAKE) && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!LIVE_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const PI = require('../../server/pte/instruments');
const R = require('../../server/rules');
const ENG = require('../../server/trade/engine');

const AAPL = { instrumentId: 'AAPL-PERP', base: 'AAPL', quote: 'USD', kind: 'PERPETUAL_LINEAR', maxLeverage: 20 };
const SNAP = { mode: 'perps', lev: { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 } };

test('mapping: a stock, index or commodity in the engine\'s USD form is our XYZ-<SYM>-PERP; USDT / USDC and crypto unchanged; an override still wins', () => {
  assert.equal(PI.fromPte(AAPL), 'XYZ-AAPL-PERP');
  assert.equal(PI.fromPte('AAPL-PERP'), 'XYZ-AAPL-PERP', 'a bare engine id (webhook before the list loads) maps the same way');
  assert.equal(PI.fromPte({ instrumentId: 'GOLD-PERP', base: 'GOLD', quote: 'USD' }), 'XYZ-GOLD-PERP');
  assert.equal(PI.fromPte({ instrumentId: 'SPX-PERP', base: 'SPX', quote: 'USD' }), 'XYZ-SPX-PERP');
  assert.equal(PI.fromPte({ instrumentId: 'AAPLUSD-PERP', base: 'AAPL', quote: 'USD' }), 'XYZ-AAPL-PERP', 'quote USD');
  assert.equal(PI.fromPte({ instrumentId: 'AAPL-PERP', base: 'AAPL', quote: 'USDT' }), 'XYZ-AAPL-PERP', 'the bare <BASE>-PERP id is the stock form');
  assert.equal(PI.fromPte({ instrumentId: 'AAPLUSDT-PERP', base: 'AAPL', quote: 'USDT' }), 'AAPL-PERP', 'a USDT contract is crypto, whatever its base');
  assert.equal(PI.fromPte('AAPLUSDT-PERP'), 'AAPL-PERP'); assert.equal(PI.fromPte('GOLDUSDC-PERP'), 'GOLD-PERP');
  assert.equal(PI.fromPte('BTCUSDT-PERP'), 'BTC-PERP'); assert.equal(PI.fromPte('1000PEPEUSDT-PERP'), 'KPEPE-PERP');
  assert.equal(PI.fromPte({ instrumentId: 'BTC-PERP', base: 'BTC', quote: 'USD' }), 'BTC-PERP');
  assert.equal(PI.fromPte('ZZZQ-PERP'), null, 'an unknown bare symbol without a quote is still not guessed');
  assert.equal(PI.fromPte({ instrumentId: 'AAPL-FUT', base: 'AAPL', quote: 'USD', kind: 'FUTURE' }), null, 'futures never map');
  assert.equal(PI.fromPte(AAPL, { 'AAPL-PERP': 'XYZ-NVDA-PERP' }), 'XYZ-NVDA-PERP', 'explicit override first');
  const m = PI.map([AAPL, { instrumentId: 'BTCUSDT-PERP', base: 'BTC', quote: 'USDT' }, { instrumentId: 'XYZ100-PERP', base: 'XYZ100', quote: 'USD' }]);
  assert.deepEqual(m.fromPte, { 'AAPL-PERP': 'XYZ-AAPL-PERP', 'BTCUSDT-PERP': 'BTC-PERP', 'XYZ100-PERP': 'XYZ-XYZ100-PERP' });
  assert.equal(PI.toPte('XYZ-AAPL-PERP', [AAPL]), 'AAPL-PERP');
  assert.equal(PI.toPte('AAPL-PERP', [AAPL]), 'AAPL-PERP', 'the old id finds the same engine instrument');
  assert.equal(PI.toPte('XYZ-AAPL-PERP'), null, 'no list: no guess for a dex market');
});

test('SPX (S&P 500 on our list) and SPXUSDT-PERP (the SPX6900 coin) never collide', () => {
  const IDX = { instrumentId: 'SPX-PERP', base: 'SPX', quote: 'USD' }; const COIN = { instrumentId: 'SPXUSDT-PERP', base: 'SPX', quote: 'USDT' };
  for (const L of [[IDX, COIN], [COIN, IDX]]) {
    const m = PI.map(L);
    assert.deepEqual(m.fromPte, { 'SPX-PERP': 'XYZ-SPX-PERP', 'SPXUSDT-PERP': 'SPX-PERP' }); assert.deepEqual(m.unmapped, []);
    assert.equal(PI.toPte('XYZ-SPX-PERP', L), 'SPX-PERP', 'an S&P order goes to the index');
    assert.equal(PI.toPte('SPX-PERP', L), 'SPXUSDT-PERP', 'the coin\'s id goes to the coin');
  }
  assert.deepEqual(PI.map([COIN]).fromPte, { 'SPXUSDT-PERP': 'SPX-PERP' }, 'only the coin listed: crypto SPX-PERP');
  assert.equal(PI.toPte('XYZ-SPX-PERP', [COIN]), null, 'no index listed: an S&P order has nowhere to go');
  assert.equal(PI.levClass(COIN, SNAP), 'crypto'); assert.equal(PI.levClass(IDX, SNAP), 'equity');
  // webhooks (bare ids, no list) follow the same rule
  assert.equal(PI.fromPte('SPXUSDT-PERP'), 'SPX-PERP'); assert.equal(PI.fromPte('SPX-PERP'), 'XYZ-SPX-PERP');
});

test('riskscan: only engine accounts\' fills under an old id are read as the current id', () => {
  const RS = require('../../server/riskscan');
  const rows = RS.canonFills([{ market: 'AAPL-PERP', engine: 'pte' }, { market: 'AAPL-PERP', engine: 'fs' }, { market: 'BTC-PERP', engine: 'pte' }, { market: 'XYZ-AAPL-PERP', engine: 'pte' }, { market: 'AAPL-PERP' }]);
  assert.deepEqual(rows.map((r) => r.market), ['XYZ-AAPL-PERP', 'AAPL-PERP', 'BTC-PERP', 'XYZ-AAPL-PERP', 'AAPL-PERP']);
});

test('old ids: canon and aliases', () => {
  assert.equal(PI.canon('AAPL-PERP'), 'XYZ-AAPL-PERP'); assert.equal(PI.canon('aapl-perp'), 'XYZ-AAPL-PERP');
  assert.equal(PI.canon('XYZ-AAPL-PERP'), 'XYZ-AAPL-PERP'); assert.equal(PI.canon('BTC-PERP'), 'BTC-PERP'); assert.equal(PI.canon('UNKNOWN'), 'UNKNOWN');
  assert.deepEqual(PI.aliases('XYZ-AAPL-PERP'), ['XYZ-AAPL-PERP', 'AAPL-PERP']); assert.deepEqual(PI.aliases('XYZ-GOLD-PERP'), ['XYZ-GOLD-PERP', 'GOLD-PERP']);
  assert.deepEqual(PI.aliases('SPX-PERP'), ['SPX-PERP'], 'a one-part id is never widened (it can be a crypto market of its own)');
  assert.deepEqual(PI.aliases('BTC-PERP'), ['BTC-PERP']); assert.deepEqual(PI.aliases('XYZ-OLDCO-PERP'), ['XYZ-OLDCO-PERP'], 'not on a list: no old id');
});

test('leverage class and cap follow the stock class; fee class is tradfi on our engine', () => {
  assert.equal(PI.levClass(AAPL, SNAP), 'equity'); assert.equal(PI.levClass({ instrumentId: 'GOLD-PERP', base: 'GOLD', quote: 'USD' }, SNAP), 'metals_energy');
  assert.equal(PI.levClass({ instrumentId: 'BTCUSDT-PERP', base: 'BTC', quote: 'USDT' }, SNAP), 'btc_eth');
  assert.equal(PI.levCap(SNAP, AAPL), 4, 'stock cap, not the crypto 3x nor the instrument 20x');
  assert.equal(PI.levCap(SNAP, Object.assign({}, AAPL, { maxLeverage: 2 })), 2, 'never above the instrument maximum');
  assert.equal(R.levClass(PI.canon('AAPL-PERP'), SNAP), 'equity', 'an old row resolves to the stock class');
  // the engine market row's instrument (server/pte/market.js toIns shape)
  const ins = { id: 'XYZ-AAPL-PERP', sym: 'AAPL', dex: 'xyz', cat: 'stocks', maxLev: 20 };
  assert.equal(R.levCap(SNAP, ins), 4);
  const f = ENG.feesFor(ENG.DEF, ins); assert.equal(f.cls, 'tradfi'); assert.equal(f.taker, 2); assert.equal(f.maker, 0.5);
  assert.equal(ENG.feesFor(ENG.DEF, { id: 'BTC-PERP', cat: 'crypto' }).cls, 'crypto');
});

test('market.js on the fake engine: AAPL-PERP listed as XYZ-AAPL-PERP under Stocks; the old id still opens it', async () => {
  const client = require('../../server/pte/client');
  const market = require('../../server/pte/market');
  const fakeSrv = require('../dev/pte-fake/server');
  const F = await fakeSrv.start({ port: 0, delayMs: 0 });
  const saved = process.env.PTE_BASE; delete process.env.PTE_BASE;
  client.reset();
  client.setCredentials(async () => ({ gatewayUrl: F.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  const M = market.create({ controls: async () => {}, statusOf: () => 'open', marketStatus: () => ({ all: false, status: {} }), config: async () => ({ minNotional: 10, takerBps: 4.5, makerBps: 1.5 }), ours: null, log: () => {} });
  try {
    const add = (b) => fetch(F.url + '/_fake/instrument', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    await add({ instrumentId: 'AAPL-PERP', base: 'AAPL', quote: 'USD', price: 270, maxLeverage: 20 });
    await add({ instrumentId: 'SPXUSDT-PERP', base: 'SPX', quote: 'USDT', price: 0.9, maxLeverage: 20 });
    const L = await M.markets();
    const by = Object.fromEntries(L.markets.map((r) => [r.id, r]));
    assert.ok(!by['AAPL-PERP'], 'never a crypto AAPL-PERP row');
    const a = by['XYZ-AAPL-PERP']; assert.ok(a, 'listed under our id');
    assert.equal(a.cat, 'stocks'); assert.equal(a.label, 'AAPL-USD'); assert.equal(a.name, 'Apple'); assert.deepEqual(a.aka, ['AAPL-PERP']);
    assert.equal(a.takerFee, 0.00045, 'an engine account pays its one account rate (crypto pair) on stocks too');
    assert.ok(!('aka' in by['BTC-PERP']));
    // the SPX6900 coin: crypto under its own id and symbol, never the S&P 500 (no index listed here)
    const spx = by['SPX-PERP']; assert.ok(spx && spx.cat === 'crypto' && spx.name === 'SPX', JSON.stringify(spx && { cat: spx.cat, name: spx.name }));
    assert.ok(!by['XYZ-SPX-PERP']); assert.ok(!('aka' in spx));
    assert.equal(M.has('AAPL-PERP'), true); assert.equal(M.instrument('AAPL-PERP').id, 'XYZ-AAPL-PERP'); assert.equal(M.instrument('AAPL-PERP').pteId, 'AAPL-PERP');
    assert.equal(M.ourId('AAPL-PERP'), 'XYZ-AAPL-PERP'); assert.equal(M.ourId('BTCUSDT-PERP'), 'BTC-PERP');
    const T = await M.ticker('AAPL-PERP'); assert.equal(T.market.id, 'XYZ-AAPL-PERP'); assert.ok(T.q.mid > 0);
    assert.equal(M.quote('AAPL-PERP').id, 'XYZ-AAPL-PERP');
    assert.equal((await M.book('AAPL-PERP')).market, 'XYZ-AAPL-PERP');
    assert.equal((await M.candles('AAPL-PERP', '1h', 5)).market, 'XYZ-AAPL-PERP');
  } finally { M.stop(); F.stop(); if (saved != null) process.env.PTE_BASE = saved; }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// 3. engine account on a running lane
const PORT = parseInt(process.env.FS_PORT || '8144', 10);
const HOST = `trade.fundedsky.localhost:${PORT}`;
function req(method, path, { tok, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { Host: HOST, Accept: 'application/json' };
    if (tok) headers.Cookie = 'fs_sess=' + tok;
    if (method !== 'GET') { headers.Origin = 'http://' + HOST; headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data || ''); }
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path, headers }, (res) => {
      let s = ''; res.setEncoding('utf8'); res.on('data', (c) => { s += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json }); });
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
      const done = () => { const events = []; for (const blk of s.split('\n\n')) { const ev = (/^event: (.+)$/m.exec(blk) || [])[1]; const d = (/^data: (.+)$/m.exec(blk) || [])[1]; if (ev) { let data = null; try { data = JSON.parse(d); } catch (e) { data = d; } events.push({ ev, data }); } } resolve({ status: res.statusCode, events }); };
      if (!/event-stream/.test(res.headers['content-type'] || '')) { res.on('end', done); return; }
      setTimeout(() => { r.destroy(); done(); }, ms);
    });
    r.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); }); r.end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cid = () => 'qa' + crypto.randomBytes(8).toString('hex');

let db = null; let UP = false; let U = null; let T = null; let EXT = null; let FSID = null;
const skip = () => !LIVE_OK || !UP;
test.before(async () => {
  if (!LIVE_OK) return;
  db = require('../../server/db');
  const okFake = await fetch(FAKE + '/health').then((r) => r.ok).catch(() => false);
  UP = okFake && await get('/api/trade/markets').then((r) => r.status === 200).catch(() => false);
  if (!UP) return;
  const client = require('../../server/pte/client');
  process.env.PTE_BASE = FAKE;
  client.setCredentials(async () => ({ gatewayUrl: '', apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  const tag = crypto.randomBytes(5).toString('hex'); const tok = 'qa-ptetf-' + crypto.randomBytes(16).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first) VALUES($1,$2,'x','QA') RETURNING id", ['QA-PTETF-' + tag, `qa-ptetf-${tag}@example.test`]);
  await db.q("INSERT INTO sessions(token,user_id,expires_at,hashed) VALUES($1,$2,now()+interval '1 hour',false)", [tok, u.id]);
  U = { id: u.id, tok };
  FSID = 'QA-PTETF-' + crypto.randomBytes(4).toString('hex').toUpperCase(); EXT = 'fs-' + FSID;
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,sim,engine) VALUES($1,$2,'classic',5000,'evaluation','active',5000,5000,5000,4700,'{}','pte')", [FSID, U.id]);
  const rules = { v: 1, mode: 'perps', kind: 'eval', start: 5000, target: 400, dll: 150, maxLoss: 300, ddType: 'static', dllMode: 'breach', lev: Object.assign({}, R.PERPS_LEV), top10: R.PERPS_TOP10.slice(), oiPct: 1, lines: { max: 4700, target: 5400 } };
  T = (await db.one("INSERT INTO trade_accounts(user_id,kind,fs_account,status,start_balance,balance,rules,engine,ext_id) VALUES($1,'eval',$2,'active',5000,5000,$3,'pte',$4) RETURNING id", [U.id, FSID, rules, EXT])).id;
  await client.call('POST', '/v1/accounts', { as: { role: 'platform', subject: 'fs-backend' }, read: false,
    body: { accountId: EXT, traderId: 'u' + U.id, initialBalance: '5000', config: { maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', phase: 'challenge-1', dailyLossRate: '0.03', maxDrawdownRate: '0.06', profitTargetRate: '0.08' } } });
  // the engine lists Apple as AAPL-PERP (base AAPL); the lane reads the engine's list at most once a minute
  const have = await client.call('GET', '/v1/instruments', { as: { role: 'platform', subject: 'fs-backend' } }).then((r) => r.data).catch(() => []);
  if (!(have || []).some((x) => x.instrumentId === 'AAPL-PERP')) await fake('/_fake/instrument', { instrumentId: 'AAPL-PERP', base: 'AAPL', quote: 'USD', price: 270, maxLeverage: 20, tickSize: '0.01', stepSize: '0.01', minQty: '0.01' });
  await fake('/_fake/mark', { instrumentId: 'AAPL-PERP', price: 270 });
  for (let i = 0; i < 80; i++) {
    const m = await get('/api/trade/markets?acct=T' + T, U.tok);
    if (m.json && (m.json.markets || []).some((x) => x.id === 'XYZ-AAPL-PERP')) break;
    await sleep(1000);
  }
});
test.after(async () => {
  if (LIVE_OK && UP) {
    if (T) { await db.q('DELETE FROM trade_fills WHERE acct_id=$1', [T]).catch(() => {}); await db.q('DELETE FROM trade_days WHERE acct_id=$1', [T]).catch(() => {}); await db.q("DELETE FROM audit WHERE target=$1", ['T' + T]).catch(() => {}); await db.q('DELETE FROM trade_accounts WHERE id=$1', [T]); }
    if (FSID) await db.q('DELETE FROM accounts WHERE id=$1', [FSID]);
    if (U) { await db.q("DELETE FROM trade_accounts WHERE user_id=$1 AND kind='practice'", [U.id]).catch(() => {}); await db.q('DELETE FROM sessions WHERE user_id=$1', [U.id]); await db.q('DELETE FROM users WHERE id=$1', [U.id]); }
  }
  if (db) await db.end().catch(() => {});
});

test('engine account: Apple under Stocks, stock leverage, fills and positions under XYZ-AAPL-PERP, the old id still resolves', async (t) => {
  if (skip()) return t.skip('no local lane, database or fake engine');
  const A = 'T' + T;
  const L = await get('/api/trade/markets?acct=' + A, U.tok); assert.equal(L.status, 200);
  const row = L.json.markets.find((x) => x.id === 'XYZ-AAPL-PERP'); assert.ok(row, 'Apple listed under our id');
  assert.equal(row.cat, 'stocks'); assert.deepEqual(row.aka, ['AAPL-PERP']); assert.ok(!L.json.markets.some((x) => x.id === 'AAPL-PERP'));
  // the ticket's leverage: the stock class for this account (rules lev.equity), for the new and the old id
  const eq = R.PERPS_LEV.equity;
  const lim = await get('/api/trade/limits?m=XYZ-AAPL-PERP&acct=' + A, U.tok); assert.equal(lim.status, 200, JSON.stringify(lim.json));
  assert.equal(lim.json.maxLev, eq); assert.equal(lim.json.market, 'XYZ-AAPL-PERP');
  const old = await get('/api/trade/limits?m=AAPL-PERP&acct=' + A, U.tok); assert.equal(old.status, 200); assert.equal(old.json.maxLev, eq); assert.equal(old.json.market, 'XYZ-AAPL-PERP');
  const btc = await get('/api/trade/limits?m=BTC-PERP&acct=' + A, U.tok); assert.equal(btc.json.maxLev, R.PERPS_LEV.btc_eth, 'crypto unchanged');
  // over the stock cap ($5,000 equity x 4 = $20,000; the crypto 3x would be $15,000, the instrument's 20x $100,000): refused before
  // the engine sees it (a $5,000 account keeps these sizes under the open-interest cap of the replay feed, about 110 AAPL)
  const big = await post('/api/trade/order?acct=' + A, U.tok, { cid: cid(), market: 'XYZ-AAPL-PERP', side: 'buy', type: 'market', sz: 80 });
  assert.equal(big.status, 400, JSON.stringify(big.json)); assert.match(big.json.error, /at most \$20,000 of value on this account \(4x its equity\)/);
  // two waiting buys that each fit but together pass the cap: the second is refused
  const l1 = await post('/api/trade/order?acct=' + A, U.tok, { cid: cid(), market: 'XYZ-AAPL-PERP', side: 'buy', type: 'limit', px: 250, sz: 50 });
  assert.equal(l1.status, 200, JSON.stringify(l1.json));
  const l2 = await post('/api/trade/order?acct=' + A, U.tok, { cid: cid(), market: 'XYZ-AAPL-PERP', side: 'buy', type: 'limit', px: 250, sz: 40 });
  assert.equal(l2.status, 400, JSON.stringify(l2.json)); assert.match(l2.json.error, /at most \$20,000/);
  const l3 = await post('/api/trade/order?acct=' + A, U.tok, { cid: cid(), market: 'XYZ-AAPL-PERP', side: 'buy', type: 'limit', px: 250, sz: 20 });
  assert.equal(l3.status, 200, 'one that fits with the first is accepted: ' + JSON.stringify(l3.json));
  assert.equal((await post('/api/trade/cancel-all?acct=' + A, U.tok, { market: 'XYZ-AAPL-PERP' })).status, 200);
  // within the cap, through the old id: fills and the position come back under our id
  const ok = await post('/api/trade/order?acct=' + A, U.tok, { cid: cid(), market: 'AAPL-PERP', side: 'buy', type: 'market', sz: 20 });
  assert.equal(ok.status, 200, JSON.stringify(ok.json)); assert.equal(ok.json.order.market, 'XYZ-AAPL-PERP'); assert.ok(ok.json.order.filled > 0);
  let s = null;
  for (let i = 0; i < 20; i++) { s = (await get('/api/trade/account?acct=' + A, U.tok)).json; if (s && s.sum.positions.length) break; await sleep(250); }
  const p = s.sum.positions.find((x) => x.market === 'XYZ-AAPL-PERP'); assert.ok(p, 'position under XYZ-AAPL-PERP');
  assert.equal(p.lev, eq); assert.equal(s.acct.lev['XYZ-AAPL-PERP'], eq);
  assert.equal(s.fees.taker, 4.5, 'the engine account\'s own fee rule (one rate per account)');
  const h = await get('/api/trade/history?acct=' + A, U.tok);
  if (h.status === 200 && Array.isArray(h.json.fills)) assert.ok(h.json.fills.every((f) => f.market === 'XYZ-AAPL-PERP'), 'history fills under our id');
  // a stream opened on the old id is the same market under its current id
  const sv = await stream('/api/trade/stream?m=AAPL-PERP&acct=' + A, U.tok, 1500); assert.equal(sv.status, 200);
  const hello = sv.events.find((e) => e.ev === 'hello'); assert.ok(hello && hello.data.market === 'XYZ-AAPL-PERP', JSON.stringify(hello));
  assert.ok(!hello.data.unavailable);
  // closing through the old id closes the same position
  const close = await post('/api/trade/close?acct=' + A, U.tok, { market: 'AAPL-PERP', cid: cid() });
  assert.equal(close.status, 200, JSON.stringify(close.json)); assert.equal(close.json.order.market, 'XYZ-AAPL-PERP');
});
