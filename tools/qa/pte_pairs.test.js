#!/usr/bin/env node
// SkyX offers exactly the trading engine's pairs (owner, Dec 28 2026). On our own engine (accounts still on it):
//   1. pure: server/trade/offered.js (engine list, saved list, the market table; old ids) and the engine's refusal sentence
//   2. a running lane (skipped without one): the public market list holds only offered markets we price, a removed market refuses
//      new exposure with the plain sentence (code close_only) and still closes, reduces and cancels; its ticker still answers.
//        PTE_BASE=http://127.0.0.1:8794 QA_NO_LIMIT=1 bash tools/dev/lane.sh up pte-tradfi
//        FS_PORT=8144 DATABASE_URL=postgres://postgres@localhost:5433/fs_pte_tradfi node --test tools/qa/pte_pairs.test.js
// Nothing here reaches fundedsky.com or a real engine.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const LIVE_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!LIVE_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const OFF = require('../../server/trade/offered');
const CLS = require('../../server/pte/classes');
const POL = require('../../server/trade/policy');

test('offered: the market table until an engine list arrives; old ids resolve; an empty engine list is ignored', () => {
  OFF._reset(null);
  assert.equal(OFF.status().source, 'table'); assert.equal(OFF.ids().size, 131);
  assert.ok(OFF.has('XYZ-AAPL-PERP') && OFF.has('SPX-PERP') && OFF.has('XYZ-CL-PERP') && OFF.has('XYZ-SP500-PERP'));
  assert.ok(!OFF.has('KPEPE-PERP') && !OFF.has('XYZ-NFLX-PERP') && !OFF.has('XYZ-SPX-PERP') && !OFF.has('DYDX-PERP'));
  assert.ok(OFF.has('AAPL-PERP'), 'an old engine id is the same market'); assert.ok(OFF.has('WTIOIL-PERP'));
  assert.equal(OFF.has(''), false); assert.equal(OFF.has(null), false);
  // our engine checks the id itself: main-dex coins named like engine stock bases are not offered there
  assert.ok(OFF.exact('XYZ-NET-PERP') && OFF.exact('SPX-PERP')); assert.ok(!OFF.exact('NET-PERP') && !OFF.exact('GOLD-PERP') && !OFF.exact('AAPL-PERP') && !OFF.exact(null));
  assert.ok(OFF.has('NET-PERP'), 'has() still reads an old engine id');
  OFF._reset(['BTC-PERP', 'ETH-PERP']); assert.equal(OFF.status().source, 'engine'); assert.ok(!OFF.has('SOL-PERP'));
  assert.equal(OFF.fromEngine([]), false, 'an empty list is ignored'); assert.ok(OFF.has('BTC-PERP'));
  // a list under half the size waits SHRINK_MS of the same answer; a normal change is taken at once
  const all = CLS.ids(); OFF._reset(all); const real = Date.now; let t = real();
  try {
    Date.now = () => t;
    assert.equal(OFF.fromEngine(['BTC-PERP', 'ETH-PERP', 'SOL-PERP']), false, 'a 3-market answer does not replace 131'); assert.ok(OFF.has('XYZ-AAPL-PERP'));
    t += OFF.SHRINK_MS - 1000; assert.equal(OFF.fromEngine(['BTC-PERP', 'ETH-PERP', 'SOL-PERP']), false); assert.equal(OFF.ids().size, 131);
    t += 2000; assert.equal(OFF.fromEngine(['BTC-PERP', 'ETH-PERP', 'SOL-PERP']), true, 'the same small list for 10 minutes is taken'); assert.equal(OFF.ids().size, 3);
    OFF._reset(all); assert.equal(OFF.fromEngine(all.filter((x) => x !== 'XYZ-CRWD-PERP')), true, 'one market removed: at once'); assert.ok(!OFF.has('XYZ-CRWD-PERP'));
  } finally { Date.now = real; }
  OFF._reset(null);
});

test('policy: a fixed USD cap when there is no open interest; never no cap', () => {
  assert.equal(POL.fixedOiUsd('XYZ-CRWD-PERP', {}), 10000); assert.equal(POL.fixedOiUsd('XYZ-CRWD-PERP', { 'XYZ-CRWD-PERP': { oiUsd: 25000 } }), 25000);
  assert.equal(POL.fixedOiUsd('XYZ-CRWD-PERP', { 'XYZ-CRWD-PERP': { oiUsd: 0 } }), 10000); assert.equal(POL.fixedOiUsd('XYZ-CRWD-PERP', { 'XYZ-CRWD-PERP': { oiUsd: 'x' } }), 10000);
  const acct = { kind: 'eval', rules: { mode: 'perps', lev: { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 }, oiPct: 1 } };
  const ins = { id: 'XYZ-CRWD-PERP', sym: 'CRWD', dex: 'xyz', cat: 'stocks', label: 'CRWD-USD', maxLev: 20 };
  const P = POL.forAccount(acct); const run = (sz, extra) => () => P.preOrder(acct, { market: ins.id, ins }, Object.assign({ ins, quote: { mark: 480 }, posSz: 0, sz, dirn: 1, markets: {} }, extra));
  assert.throws(run(25, { capUsd: 10000 }), /at most \$10,000 of value/); assert.doesNotThrow(run(15, { capUsd: 10000 }));
  assert.throws(run(15), /Open interest for CRWD-USD is not available/, 'without a cap passed, missing open interest still refuses');
  assert.doesNotThrow(() => P.preOrder(acct, { market: ins.id, ins }, { ins, quote: { mark: 480 }, posSz: 30, sz: 30, dirn: -1, capUsd: 10000 }), 'closing is never refused');
});

test('open-interest cap source: our feed first, then the engine\'s own figure, then the fixed USD cap', () => {
  const fq = { oi: 1000, mark: 480 }; const eq = { oi: 50, mark: 481, mid: 481 };
  assert.equal(POL.oiSource('XYZ-AAPL-PERP', fq, eq, {}).src, 'feed'); assert.equal(POL.oiSource('XYZ-AAPL-PERP', fq, eq, {}).quote, fq);
  assert.equal(POL.oiSource('XYZ-CRWD-PERP', null, eq, {}).src, 'engine'); assert.equal(POL.oiSource('XYZ-CRWD-PERP', { oi: 0 }, eq, {}).src, 'engine');
  const f = POL.oiSource('XYZ-CRWD-PERP', null, { oi: null, mark: 481 }, {}); assert.equal(f.src, 'fixed'); assert.equal(f.capUsd, 10000); assert.equal(f.quote.oi, null); assert.equal(f.quote.mark, 481);
  assert.equal(POL.oiSource('XYZ-CRWD-PERP', null, null, { 'XYZ-CRWD-PERP': { oiUsd: 2500 } }).capUsd, 2500, 'the per-market setting');
  assert.ok(POL.oiSource('X-PERP', null, null, null).capUsd > 0, 'never no cap');
});

test('the table: names for the equivalents and the coin, review notes for the tickers we could not confirm', () => {
  assert.equal(CLS.ofBase('SPX').name, 'SPX6900'); assert.equal(CLS.ofBase('SP500').name, 'S&P 500'); assert.equal(CLS.ofBase('WTIOIL').id, 'XYZ-CL-PERP'); assert.equal(CLS.ofBase('SKHY').id, 'XYZ-SKHX-PERP');
  for (const b of Object.keys(CLS.REVIEW)) assert.ok(CLS.ofBase(b), b);
});

// ---------------------------------------------------------------------------------------------------------------------------------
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
const cid = () => 'qa' + crypto.randomBytes(8).toString('hex');
let db = null; let UP = false; let U = null; let P = null;
test.before(async () => {
  if (!LIVE_OK) return;
  UP = await req('GET', '/api/trade/markets').then((r) => r.status === 200).catch(() => false);
  if (!UP) return;
  db = require('../../server/db');
  const tag = crypto.randomBytes(5).toString('hex'); const tok = 'qa-pairs-' + crypto.randomBytes(16).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first) VALUES($1,$2,'x','QA') RETURNING id", ['QA-PAIRS-' + tag, `qa-pairs-${tag}@example.test`]);
  await db.q("INSERT INTO sessions(token,user_id,expires_at,hashed) VALUES($1,$2,now()+interval '1 hour',false)", [tok, u.id]);
  U = { id: u.id, tok };
  const b = await req('GET', '/api/trade/account', { tok }); P = b.json.acct.id;
});
test.after(async () => {
  if (db && U) {
    await db.q('DELETE FROM trade_fills WHERE acct_id IN (SELECT id FROM trade_accounts WHERE user_id=$1)', [U.id]).catch(() => {});
    await db.q('DELETE FROM trade_accounts WHERE user_id=$1', [U.id]).catch(() => {}); await db.q('DELETE FROM sessions WHERE user_id=$1', [U.id]); await db.q('DELETE FROM users WHERE id=$1', [U.id]).catch(() => {});
  }
  if (db) await db.end().catch(() => {});
});

test('our feed\'s list: only offered markets, no duplicates; a removed market answers its ticker', async (t) => {
  if (!LIVE_OK || !UP) return t.skip('no local lane');
  const L = await req('GET', '/api/trade/markets'); assert.equal(L.status, 200);
  const ids = L.json.markets.map((x) => x.id); assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.ok(OFF.has(id) || CLS.ofId(id), 'offered: ' + id);
  for (const id of ['KPEPE-PERP', 'TON-PERP', 'ETC-PERP', 'XYZ-NFLX-PERP', 'XYZ-JP225-PERP']) assert.ok(!ids.includes(id), id);
  assert.ok(L.json.trending.every((id) => ids.includes(id)), 'trending only from the list');
  const tk = await req('GET', '/api/trade/ticker?m=TON-PERP'); assert.equal(tk.status, 200, 'still priced for anyone holding it');
  assert.equal(tk.json.market.status, 'close_only', 'shown close only on both pages'); assert.equal(tk.json.q.status, 'close_only');
  assert.equal((await req('GET', '/api/trade/ticker?m=BTC-PERP')).json.market.status, 'open');
});

test('a removed market: new exposure refused with the plain sentence; reduce, close and cancel work', async (t) => {
  if (!LIVE_OK || !UP) return t.skip('no local lane');
  await db.q("INSERT INTO trade_positions(acct_id,market,sz,entry_px,lev) VALUES($1,'TON-PERP',100,1.6,3)", [P]);
  const o = (b) => req('POST', '/api/trade/order', { tok: U.tok, body: Object.assign({ cid: cid(), market: 'TON-PERP', type: 'market' }, b) });
  for (const b of [{ side: 'buy', sz: 10 }, { side: 'sell', sz: 150 }, { side: 'buy', type: 'limit', px: 1, sz: 10 }]) {
    const r = await o(b); assert.equal(r.status, 409, JSON.stringify(r.json)); assert.equal(r.json.error, 'This market is no longer offered. You can still close your position.'); assert.equal(r.json.code, 'close_only');
  }
  const red = await o({ side: 'sell', sz: 10, reduceOnly: true }); assert.equal(red.status, 200, JSON.stringify(red.json));
  const lim = await o({ side: 'sell', type: 'limit', px: 5, sz: 10 }); assert.equal(lim.status, 200, 'a resting sell that only reduces: ' + JSON.stringify(lim.json));
  assert.equal((await req('POST', '/api/trade/cancel', { tok: U.tok, body: { id: lim.json.order.id } })).status, 200);
  const cl = await req('POST', '/api/trade/close', { tok: U.tok, body: { market: 'TON-PERP', cid: cid() } }); assert.equal(cl.status, 200, JSON.stringify(cl.json));
  const s = await req('GET', '/api/trade/account', { tok: U.tok }); assert.ok(!s.json.sum.positions.some((p) => p.market === 'TON-PERP'));
});
