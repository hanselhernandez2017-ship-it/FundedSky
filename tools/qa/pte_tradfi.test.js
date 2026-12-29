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

// the live engine's form (Dec 28 2026): every instrument, stocks too, is <BASE>USDT-PERP quoted in USDT
const AAPL = { instrumentId: 'AAPLUSDT-PERP', base: 'AAPL', quote: 'USDT', kind: 'PERPETUAL_LINEAR', maxLeverage: 20 };
const SNAP = { mode: 'perps', lev: { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 } };
const UI = (base) => ({ instrumentId: base + 'USDT-PERP', base, quote: 'USDT', kind: 'PERPETUAL_LINEAR' });

test('mapping: the market table classes each engine base, whatever the quote; an unknown base is crypto; an override still wins', () => {
  assert.equal(PI.fromPte(AAPL), 'XYZ-AAPL-PERP', 'a USDT-quoted stock is our stock');
  assert.equal(PI.fromPte('AAPLUSDT-PERP'), 'XYZ-AAPL-PERP', 'a bare engine id (a webhook before the list loads) maps the same way');
  assert.equal(PI.fromPte(UI('GOLD')), 'XYZ-GOLD-PERP'); assert.equal(PI.fromPte('GOLDUSDT-PERP'), 'XYZ-GOLD-PERP');
  assert.equal(PI.fromPte(UI('SP500')), 'XYZ-SP500-PERP', 'the S&P 500 is an index'); assert.equal(PI.fromPte(UI('XYZ100')), 'XYZ-XYZ100-PERP'); assert.equal(PI.fromPte(UI('KR200')), 'XYZ-KR200-PERP');
  assert.equal(PI.fromPte(UI('SPX')), 'SPX-PERP', 'SPX is the SPX6900 coin');
  assert.equal(PI.fromPte(UI('WTIOIL')), 'XYZ-CL-PERP', 'WTI crude is our XYZ-CL'); assert.equal(PI.fromPte(UI('SKHY')), 'XYZ-SKHX-PERP', 'SK Hynix is our XYZ-SKHX');
  assert.equal(PI.fromPte(UI('CRWD')), 'XYZ-CRWD-PERP'); assert.equal(PI.fromPte(UI('EWY')), 'XYZ-EWY-PERP', 'an ETF is on Stocks');
  assert.equal(PI.fromPte(UI('ZZZQ')), 'ZZZQ-PERP', 'a base the table does not know is crypto (the safe default)');
  assert.equal(PI.explain(UI('ZZZQ')).unclassed, true); assert.ok(!PI.explain(UI('BTC')).unclassed);
  assert.equal(PI.fromPte({ instrumentId: 'AAPL-PERP', base: 'AAPL', quote: 'USD' }), 'XYZ-AAPL-PERP', 'quote USD maps alike');
  assert.equal(PI.fromPte({ instrumentId: 'SPX-PERP', base: 'SPX', quote: 'USD' }), 'SPX-PERP', 'SPX in any form is the coin');
  assert.equal(PI.fromPte('BTCUSDT-PERP'), 'BTC-PERP'); assert.equal(PI.fromPte('1000PEPEUSDT-PERP'), 'KPEPE-PERP');
  assert.equal(PI.fromPte('ZZZQ-PERP'), null, 'an unknown bare symbol without a quote is still not guessed');
  assert.equal(PI.fromPte({ instrumentId: 'AAPL-FUT', base: 'AAPL', quote: 'USDT', kind: 'FUTURE' }), null, 'futures never map');
  assert.equal(PI.fromPte(AAPL, { 'AAPLUSDT-PERP': 'XYZ-NVDA-PERP' }), 'XYZ-NVDA-PERP', 'explicit override first');
  const m = PI.map([AAPL, UI('BTC'), UI('XYZ100'), UI('SPX'), UI('SP500')]);
  assert.deepEqual(m.fromPte, { 'AAPLUSDT-PERP': 'XYZ-AAPL-PERP', 'BTCUSDT-PERP': 'BTC-PERP', 'XYZ100USDT-PERP': 'XYZ-XYZ100-PERP', 'SPXUSDT-PERP': 'SPX-PERP', 'SP500USDT-PERP': 'XYZ-SP500-PERP' });
  assert.deepEqual(m.unmapped, []);
  assert.equal(PI.toPte('XYZ-AAPL-PERP', [AAPL]), 'AAPLUSDT-PERP');
  assert.equal(PI.toPte('AAPL-PERP', [AAPL]), 'AAPLUSDT-PERP', 'the old id finds the same engine instrument');
  assert.equal(PI.toPte('XYZ-CL-PERP', [UI('WTIOIL')]), 'WTIOILUSDT-PERP'); assert.equal(PI.toPte('SPX-PERP', [UI('SPX'), UI('SP500')]), 'SPXUSDT-PERP');
  assert.equal(PI.toPte('XYZ-SP500-PERP', [UI('SPX'), UI('SP500')]), 'SP500USDT-PERP');
  assert.equal(PI.toPte('XYZ-AAPL-PERP'), null, 'no list: no guess for a dex market');
});

test('no duplicates: one market per engine instrument, and never a crypto twin of a stock', () => {
  const CLS = require('../../server/pte/classes'); const INS = require('../../server/trade/instruments');
  const bases = require('../dev/pte-fake/state').ENGINE_BASES;
  assert.equal(bases.length, 131); assert.equal(CLS.ROWS.length, 131);
  assert.deepEqual(bases.filter((b) => !CLS.ofBase(b)), [], 'every engine base is in the table');
  const m = PI.map(bases.map(UI)); const ours = Object.values(m.fromPte);
  assert.equal(ours.length, 131); assert.equal(new Set(ours).size, 131, 'no two engine instruments on one id of ours');
  for (const id of ours) { const o = PI.parseOurs(id); if (o.dex) assert.ok(!ours.includes(o.sym + '-PERP'), 'crypto twin of ' + id); }
  // each stock, index and commodity is on our category list under the table's category (tab, leverage and fee class follow)
  for (const r of CLS.ROWS) if (r.cat !== 'crypto') assert.equal(INS.catOf('xyz', r.sym), r.cat, r.base);
  for (const r of CLS.ROWS) assert.equal(R.levClass(r.id, SNAP) === 'equity' || R.levClass(r.id, SNAP) === 'metals_energy', r.cat !== 'crypto', r.base);
});

test('riskscan: only engine accounts\' fills under an old id are read as the current id', () => {
  const RS = require('../../server/riskscan');
  const rows = RS.canonFills([{ market: 'AAPL-PERP', engine: 'pte' }, { market: 'AAPL-PERP', engine: 'fs' }, { market: 'BTC-PERP', engine: 'pte' }, { market: 'XYZ-AAPL-PERP', engine: 'pte' }, { market: 'AAPL-PERP' }]);
  assert.deepEqual(rows.map((r) => r.market), ['XYZ-AAPL-PERP', 'AAPL-PERP', 'BTC-PERP', 'XYZ-AAPL-PERP', 'AAPL-PERP']);
});

test('old ids: canon and aliases', () => {
  assert.equal(PI.canon('AAPL-PERP'), 'XYZ-AAPL-PERP'); assert.equal(PI.canon('aapl-perp'), 'XYZ-AAPL-PERP'); assert.equal(PI.canon('WTIOIL-PERP'), 'XYZ-CL-PERP'); assert.equal(PI.canon('SKHY-PERP'), 'XYZ-SKHX-PERP');
  assert.equal(PI.canon('SPX-PERP'), 'SPX-PERP', 'the coin never becomes an index');
  assert.equal(PI.canon('XYZ-AAPL-PERP'), 'XYZ-AAPL-PERP'); assert.equal(PI.canon('BTC-PERP'), 'BTC-PERP'); assert.equal(PI.canon('UNKNOWN'), 'UNKNOWN');
  assert.deepEqual(PI.aliases('XYZ-AAPL-PERP'), ['XYZ-AAPL-PERP', 'AAPL-PERP']); assert.deepEqual(PI.aliases('XYZ-GOLD-PERP'), ['XYZ-GOLD-PERP', 'GOLD-PERP']);
  assert.deepEqual(PI.aliases('XYZ-CL-PERP'), ['XYZ-CL-PERP', 'WTIOIL-PERP'], 'the engine base is the old id');
  assert.deepEqual(PI.aliases('SPX-PERP'), ['SPX-PERP'], 'a one-part id is never widened (it can be a crypto market of its own)');
  assert.deepEqual(PI.aliases('XYZ-SPX-PERP'), ['XYZ-SPX-PERP'], 'SPX-PERP is the coin, never an old id of an index');
  assert.deepEqual(PI.aliases('BTC-PERP'), ['BTC-PERP']); assert.deepEqual(PI.aliases('XYZ-OLDCO-PERP'), ['XYZ-OLDCO-PERP'], 'not on a list: no old id');
});

test('leverage class and cap follow the stock class; fee class is tradfi on our engine', () => {
  assert.equal(PI.levClass(AAPL, SNAP), 'equity'); assert.equal(PI.levClass(UI('GOLD'), SNAP), 'metals_energy'); assert.equal(PI.levClass(UI('SP500'), SNAP), 'equity');
  assert.equal(PI.levClass(UI('SPX'), SNAP), 'crypto'); assert.equal(PI.levClass(UI('WTIOIL'), SNAP), 'metals_energy'); assert.equal(PI.levClass(UI('ZZZQ'), SNAP), 'crypto');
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

test('market.js on the fake engine: the 131 USDT instruments, stocks under Stocks with our ids, the old id still opens them', async () => {
  const client = require('../../server/pte/client');
  const market = require('../../server/pte/market');
  const fakeSrv = require('../dev/pte-fake/server');
  const F = await fakeSrv.start({ port: 0, delayMs: 0 });
  const saved = process.env.PTE_BASE; delete process.env.PTE_BASE;
  client.reset();
  client.setCredentials(async () => ({ gatewayUrl: F.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  const seen = []; const offered = { fromEngine: (L) => seen.push(L) };
  const M = market.create({ controls: async () => {}, statusOf: () => 'open', marketStatus: () => ({ all: false, status: {} }), config: async () => ({ minNotional: 10, takerBps: 4.5, makerBps: 1.5 }), ours: null, offered, log: () => {}, fillWaitMs: 50 });
  try {
    const L = await M.markets();
    assert.equal(L.markets.length, 131, 'one row per engine instrument');
    const by = Object.fromEntries(L.markets.map((r) => [r.id, r]));
    assert.ok(!by['AAPL-PERP'], 'never a crypto AAPL-PERP row');
    const a = by['XYZ-AAPL-PERP']; assert.ok(a, 'listed under our id');
    assert.equal(a.cat, 'stocks'); assert.equal(a.label, 'AAPL-USD'); assert.equal(a.name, 'Apple'); assert.deepEqual(a.aka, ['AAPL-PERP']);
    assert.equal(a.takerFee, 0.00045, 'an engine account pays its one account rate (crypto pair) on stocks too');
    assert.ok(!('aka' in by['BTC-PERP']));
    const cats = {}; for (const r of L.markets) cats[r.cat] = (cats[r.cat] || 0) + 1;
    assert.deepEqual(cats, { crypto: 73, stocks: 48, indices: 3, commodities: 7 }, JSON.stringify(cats));
    assert.equal(by['XYZ-SP500-PERP'].cat, 'indices'); assert.equal(by['XYZ-SP500-PERP'].name, 'S&P 500');
    assert.equal(by['XYZ-CL-PERP'].name, 'WTI Crude Oil'); assert.deepEqual(by['XYZ-CL-PERP'].aka, ['WTIOIL-PERP']);
    assert.equal(by['XYZ-SKHX-PERP'].name, 'SK Hynix');
    // the SPX6900 coin: crypto under its own id, never the S&P 500
    const spx = by['SPX-PERP']; assert.ok(spx && spx.cat === 'crypto' && spx.name === 'SPX6900', JSON.stringify(spx && { cat: spx.cat, name: spx.name }));
    assert.ok(!by['XYZ-SPX-PERP']); assert.ok(!('aka' in spx));
    assert.equal(M.has('AAPL-PERP'), true); assert.equal(M.instrument('AAPL-PERP').id, 'XYZ-AAPL-PERP'); assert.equal(M.instrument('AAPL-PERP').pteId, 'AAPLUSDT-PERP');
    assert.equal(M.ourId('AAPLUSDT-PERP'), 'XYZ-AAPL-PERP'); assert.equal(M.ourId('BTCUSDT-PERP'), 'BTC-PERP'); assert.equal(M.ourId('WTIOILUSDT-PERP'), 'XYZ-CL-PERP');
    const T = await M.ticker('AAPL-PERP'); assert.equal(T.market.id, 'XYZ-AAPL-PERP'); assert.ok(T.q.mid > 0);
    assert.equal(M.quote('AAPL-PERP').id, 'XYZ-AAPL-PERP'); assert.equal(M.quote('AAPL-PERP').oi, null, 'the engine ticker has no open interest');
    assert.equal((await M.book('AAPL-PERP')).market, 'XYZ-AAPL-PERP');
    assert.equal((await M.candles('AAPL-PERP', '1h', 5)).market, 'XYZ-AAPL-PERP');
    // the list read is handed to the offered-markets store
    assert.ok(seen.length >= 1); assert.equal(seen[seen.length - 1].length, 131); assert.ok(seen[seen.length - 1].includes('XYZ-SP500-PERP'));
    // a new base nobody classed yet shows as crypto and is listed for review
    await fetch(F.url + '/_fake/instrument', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ instrumentId: 'NEWCOUSDT-PERP', base: 'NEWCO', quote: 'USDT', price: 5 }) });
    const inv = await M.inventory(); assert.ok(inv.unclassed.includes('NEWCOUSDT-PERP'), JSON.stringify(inv.unclassed));
    assert.equal(M.instrument('NEWCO-PERP').cat, 'crypto');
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
  // the engine lists Apple as AAPLUSDT-PERP (base AAPL, quote USDT, as live); the lane reads the engine's list at most once a minute
  await fake('/_fake/mark', { instrumentId: 'AAPLUSDT-PERP', price: 270 });
  await fake('/_fake/mark', { instrumentId: 'CRWDUSDT-PERP', price: 480 });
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

test('engine account: the list is the engine\'s 131; an engine pair we do not price trades under a fixed USD cap (no open interest anywhere)', async (t) => {
  if (skip()) return t.skip('no local lane, database or fake engine');
  const A = 'T' + T;
  const L = await get('/api/trade/markets?acct=' + A, U.tok); assert.equal(L.status, 200);
  const ids = L.json.markets.map((x) => x.id);
  assert.ok(ids.length >= 131, 'the engine list: ' + ids.length); assert.equal(new Set(ids).size, ids.length, 'no duplicates');
  for (const id of ['XYZ-CRWD-PERP', 'XYZ-SP500-PERP', 'XYZ-CL-PERP', 'SPX-PERP']) assert.ok(ids.includes(id), id);
  for (const id of ['KPEPE-PERP', 'XYZ-NFLX-PERP', 'AAPL-PERP', 'XYZ-SPX-PERP']) assert.ok(!ids.includes(id), id);
  // sources: AAPL has our feed's open interest (replay prices xyz:AAPL); CRWD has none anywhere -> the fixed cap
  const la = await get('/api/trade/limits?m=XYZ-AAPL-PERP&acct=' + A, U.tok); assert.equal(la.json.oiSource, 'feed');
  const lc = await get('/api/trade/limits?m=XYZ-CRWD-PERP&acct=' + A, U.tok); assert.equal(lc.status, 200, JSON.stringify(lc.json));
  assert.equal(lc.json.oiSource, 'fixed'); assert.equal(lc.json.oiCapUsd, 10000); assert.equal(lc.json.maxLev, Math.min(R.PERPS_LEV.equity, 3), 'the stock class cap, never above the instrument\'s 3x');
  // $5,000 x 3 = $15,000 by leverage; the fixed cap ($10,000) is lower: 25 CRWD (~$12,000) refused, 15 (~$7,200) fills
  const big = await post('/api/trade/order?acct=' + A, U.tok, { cid: cid(), market: 'XYZ-CRWD-PERP', side: 'buy', type: 'market', sz: 25 });
  assert.equal(big.status, 400, JSON.stringify(big.json)); assert.match(big.json.error, /at most \$10,000 of value on this account \(the limit for this market\)/);
  const ok = await post('/api/trade/order?acct=' + A, U.tok, { cid: cid(), market: 'XYZ-CRWD-PERP', side: 'buy', type: 'market', sz: 15 });
  assert.equal(ok.status, 200, JSON.stringify(ok.json)); assert.equal(ok.json.order.market, 'XYZ-CRWD-PERP');
  // resting buys count toward the cap (the engine fills them without asking us): 15 held + 5 resting = ~$9,600 fits; another 5
  // (each alone would fit) makes ~$12,000 and is refused. Reduce-only orders are never refused by the cap.
  const lim = (b) => post('/api/trade/order?acct=' + A, U.tok, Object.assign({ cid: cid(), market: 'XYZ-CRWD-PERP', type: 'limit' }, b));
  const r1 = await lim({ side: 'buy', px: 400, sz: 5 }); assert.equal(r1.status, 200, JSON.stringify(r1.json));
  const r2 = await lim({ side: 'buy', px: 400, sz: 5 }); assert.equal(r2.status, 400, JSON.stringify(r2.json)); assert.match(r2.json.error, /at most \$10,000 of value on this account \(the limit for this market\)/);
  const ro = await lim({ side: 'sell', px: 600, sz: 10, reduceOnly: true }); assert.equal(ro.status, 200, 'a resting reduce-only order: ' + JSON.stringify(ro.json));
  const rm = await post('/api/trade/order?acct=' + A, U.tok, { cid: cid(), market: 'XYZ-CRWD-PERP', side: 'sell', type: 'market', sz: 5, reduceOnly: true }); assert.equal(rm.status, 200, 'a reduce-only market order: ' + JSON.stringify(rm.json));
  assert.equal((await post('/api/trade/cancel-all?acct=' + A, U.tok, {})).status, 200);
  const close = await post('/api/trade/close?acct=' + A, U.tok, { market: 'XYZ-CRWD-PERP', cid: cid() });
  assert.equal(close.status, 200, JSON.stringify(close.json));
});

test('engine account: leverage shown per market is this account\'s (class cap), not the market\'s maximum', async (t) => {
  if (skip()) return t.skip('no local lane, database or fake engine');
  const A = 'T' + T;
  const L = await get('/api/trade/markets?acct=' + A, U.tok); assert.equal(L.status, 200);
  const by = Object.fromEntries(L.json.markets.map((x) => [x.id, x]));
  assert.equal(by['XYZ-AAPL-PERP'].maxLev, R.PERPS_LEV.equity, 'stocks: the stock class cap (4x), not the instrument\'s 20x');
  assert.equal(by['BTC-PERP'].maxLev, R.PERPS_LEV.btc_eth, 'BTC: the account\'s 10x, not "Up To 20x"');
  assert.equal(by['XYZ-CRWD-PERP'].maxLev, 3, 'never above the instrument\'s own 3x');
  const tk = await get('/api/trade/ticker?m=XYZ-AAPL-PERP&acct=' + A, U.tok); assert.equal(tk.status, 200); assert.equal(tk.json.market.maxLev, R.PERPS_LEV.equity, 'the header reads the same');
  const pub = await get('/api/trade/markets'); assert.equal(pub.status, 200, 'the public list is unchanged');
});

test('engine account: opposite limits stacked against a position count as filled (worst case); reduce-only always passes; modify and a close are checked too', async (t) => {
  if (skip()) return t.skip('no local lane, database or fake engine');
  const A = 'T' + T; const MK = 'XYZ-CRWD-PERP';
  await fake('/_fake/mark', { instrumentId: 'CRWDUSDT-PERP', price: 480 });
  const ord = (b) => post('/api/trade/order?acct=' + A, U.tok, Object.assign({ cid: cid(), market: MK }, b));
  const openOf = async () => ((await get('/api/trade/account?acct=' + A, U.tok)).json.orders || []).filter((x) => x.market === MK && x.status === 'open');
  const posOf = async () => { const s = (await get('/api/trade/account?acct=' + A, U.tok)).json; const p = s.sum.positions.find((x) => x.market === MK); return p ? p.sz : 0; };
  try {
    // long 20 (~$9,600; the fixed $10,000 cap for this pair, under 3x the $5,000 equity)
    const buy = await ord({ side: 'buy', type: 'market', sz: 20 }); assert.equal(buy.status, 200, JSON.stringify(buy.json));
    // QA Dec 28: sell limits that each are no bigger than the position used to skip every size gate. Now each is judged as if the
    // waiting sells filled first: 20 (back to flat) and 15 (short 15, ~$7,200) fit; 10 more (short 25, ~$12,000) does not
    const s1 = await ord({ side: 'sell', type: 'limit', px: 500, sz: 20 }); assert.equal(s1.status, 200, JSON.stringify(s1.json));
    const s2 = await ord({ side: 'sell', type: 'limit', px: 500, sz: 15 }); assert.equal(s2.status, 200, JSON.stringify(s2.json));
    const s3 = await ord({ side: 'sell', type: 'limit', px: 500, sz: 10 }); assert.equal(s3.status, 400, JSON.stringify(s3.json));
    assert.equal(s3.json.code, 'position_limit');
    assert.match(s3.json.error, /at most \$10,000 of value on this account \(the limit for this market\)\. Your waiting sell orders in CRWD-USD count as filled: cancel some of them, or send this order as Reduce Only\./);
    // a stop on the same side counts the same way
    const st3 = await ord({ side: 'sell', type: 'stop-market', trigger: 400, sz: 10 }); assert.equal(st3.status, 400, JSON.stringify(st3.json));
    // reduce-only is never refused by the caps, resting or at market
    const ro = await ord({ side: 'sell', type: 'limit', px: 600, sz: 20, reduceOnly: true }); assert.equal(ro.status, 200, JSON.stringify(ro.json));
    const rm = await ord({ side: 'sell', type: 'market', sz: 5, reduceOnly: true }); assert.equal(rm.status, 200, JSON.stringify(rm.json));
    for (let i = 0; i < 20 && (await posOf()) !== 15; i++) await sleep(100);
    assert.equal(await posOf(), 15);
    // modify: the 15 to 25 (with the other 20: short 30, $15,000 at its price, past 3x and $10,000) is refused; to 10 (short 15) fits
    const id2 = s2.json.order.id;
    // a modify that lowers neither what is left to fill nor its value skips the size and cap gates: the 15 to 14 at the same 500 passes
    // with no cap check. Moved to 900 (worth more: worst case short 19, $17,100 at 900, past 3x the equity) it gets the full checks and
    // is refused, so a smaller sell limit moved up cannot fill past a cap
    const m0 = await post('/api/trade/modify?acct=' + A, U.tok, { orderId: id2, size: 14 }); assert.equal(m0.status, 200, JSON.stringify(m0.json));
    assert.equal(m0.json.order.px, 500); assert.equal(m0.json.order.sz, 14);
    const m0b = await post('/api/trade/modify?acct=' + A, U.tok, { orderId: id2, size: 14, price: 900 }); assert.equal(m0b.status, 400, JSON.stringify(m0b.json)); assert.equal(m0b.json.code, 'position_limit');
    const m1 = await post('/api/trade/modify?acct=' + A, U.tok, { orderId: id2, size: 25 }); assert.equal(m1.status, 400, JSON.stringify(m1.json)); assert.equal(m1.json.code, 'position_limit');
    const m2 = await post('/api/trade/modify?acct=' + A, U.tok, { orderId: id2, size: 10 }); assert.equal(m2.status, 200, JSON.stringify(m2.json));
    // a close takes the position to flat: the sells left (20 + 10: short 30 if both fill) no longer fit, so the newest is cancelled
    const cl = await post('/api/trade/close?acct=' + A, U.tok, { market: MK, cid: cid() }); assert.equal(cl.status, 200, JSON.stringify(cl.json));
    let left = [];
    for (let i = 0; i < 40; i++) { left = (await openOf()).filter((x) => x.side === 'sell' && !x.reduceOnly); if (left.length === 1) break; await sleep(100); }
    assert.deepEqual(left.map((x) => [x.id, x.sz]), [[s1.json.order.id, 20]], 'the oldest (20) stays, the newest (10) is cancelled');
    const au = await db.one("SELECT meta FROM audit WHERE target=$1 AND action='trade.pte.trim' ORDER BY id DESC LIMIT 1", ['T' + T]);
    assert.ok(au && au.meta.cancelled.length === 1 && au.meta.cancelled[0].id === id2, JSON.stringify(au));
    // the price passes the sells: short 20 at most, never the 30 the stack could have made
    await fake('/_fake/mark', { instrumentId: 'CRWDUSDT-PERP', price: 501 });
    let p = 0; for (let i = 0; i < 30; i++) { p = await posOf(); if (p) break; await sleep(100); }
    assert.equal(p, -20);
  } finally {
    await post('/api/trade/cancel-all?acct=' + A, U.tok, {});
    await post('/api/trade/close?acct=' + A, U.tok, { market: MK, cid: cid() });
    await fake('/_fake/mark', { instrumentId: 'CRWDUSDT-PERP', price: 480 });
  }
});
