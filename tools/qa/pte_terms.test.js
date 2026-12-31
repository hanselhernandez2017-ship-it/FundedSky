'use strict';
// Engine market data for an engine account against the fake engine: open interest (openInterestUsd / openInterestStatus) and the
// per-market trading terms (leverage, fees). No database, no server, no network: node --test tools/qa/pte_terms.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const client = require('../../server/pte/client');
const ids = require('../../server/pte/ids');
const market = require('../../server/pte/market');
const tradeapi = require('../../server/pte/tradeapi');
const fake = require('../dev/pte-fake/server');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RULES = { mode: 'perps', start: 100000, oiPct: 1, maxLoss: 6000, dll: 3000, target: 8000 };
const CFG = { minNotional: 10, takerBps: 4.5, makerBps: 1.5, maxOpenOrders: 50, thinVolume: 10e6, thinMaxLev: 3, thinOiPct: 0.25 };

let F = null; let M = null;
const post = (p, body) => fetch(F.url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
// a new engine account and a proxy with its own terms cache; our feed prices nothing, so every figure is the engine's
let n = 0;
async function setup(extra, feed) {
  const uid = 7000 + (++n); const ext = 'qa-terms-' + n;
  await client.call('POST', '/v1/accounts', { as: { role: 'platform', subject: ids.PLATFORM }, read: false,
    body: { accountId: ext, traderId: ids.trader(uid), initialBalance: '100000', config: { maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', phase: 'PHASE_1' } } });
  const T = tradeapi.create(Object.assign({
    market: () => M, feed: () => ({ instrument: () => feed || null, quote: () => (feed ? { oi: feed.oi, mark: feed.mark } : null) }),
    eng: () => ({ controls: async () => ({ markets: {} }), config: async () => CFG, statusNow: () => 'open', marketStatus: () => ({}), thinOf: () => null, marketMaxLev: (i) => i.maxLev }),
    log: () => {}
  }, extra));
  const a = { id: n, user_id: uid, ext_id: ext, engine: 'pte', kind: 'eval', status: 'active', rules: RULES };
  return { a, T };
}
const row = (L, id) => L.markets.find((r) => r.id === id);

test.before(async () => {
  F = await fake.start({ port: 0, delayMs: 0, bases: ['BTC', 'ETH', 'SOL'] });
  delete process.env.PTE_BASE;
  client.setCredentials(async () => ({ gatewayUrl: F.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  M = market.create({ offered: null, controls: async () => {}, statusOf: () => 'open', marketStatus: () => ({ all: false }), config: async () => CFG, ours: null, tickerMs: 100, staleMs: 4000, checkMs: 50, log: () => {} });
  await M.ready();
});
test.after(async () => { M.stop(); await F.stop(); });

const read = async (id) => { await sleep(120); await M.ticker(id, 'account'); return M.quote(id); };
// the ticker is re-read only when older than 2 s; a stream frame or refill brings the new figure
const until = async (fn, what) => { for (let i = 0; i < 300; i++) { if (await fn()) return; await sleep(20); } throw new Error('timed out: ' + what); };

test('open interest: a LIVE reading is dollars (zero included); STALE and MISSING give none', async () => {
  let q = await read('BTC-PERP'); assert.equal(q.oi, null); assert.equal(q.oiUsd, null); assert.equal(q.oiLive, false);
  await post('/_fake/oi', { instrumentId: 'BTCUSDT-PERP', usd: '8000000' });
  await until(async () => (await read('BTC-PERP')).oiLive, 'live');
  q = M.quote('BTC-PERP'); assert.equal(q.oiUsd, 8000000); assert.ok(Math.abs(q.oi * q.mark - 8000000) < 1e-6);
  assert.equal(row(await M.markets(), 'BTC-PERP').openInterest, 8000000, 'not multiplied by the mark again');
  await post('/_fake/oi', { instrumentId: 'BTCUSDT-PERP', usd: '0' });
  await until(async () => (await read('BTC-PERP')).oiUsd === 0, 'zero'); assert.equal(M.quote('BTC-PERP').oiLive, true);
  await post('/_fake/oi', { instrumentId: 'BTCUSDT-PERP', status: 'STALE' });
  await until(async () => !(await read('BTC-PERP')).oiLive, 'stale');
  assert.equal(M.quote('BTC-PERP').oi, null); assert.equal(row(await M.markets(), 'BTC-PERP').openInterest, null);
});

test('position cap: the share of LIVE open interest; the fixed $10,000 only when it is not LIVE; zero allows nothing', async () => {
  const { a, T } = await setup();
  await post('/_fake/oi', { instrumentId: 'ETHUSDT-PERP', status: 'STALE' });
  await until(async () => !(await read('ETH-PERP')).oiLive, 'stale');
  let L = await T.limits(a, 'ETH-PERP'); assert.equal(L.oiSource, 'fixed'); assert.equal(L.oiCapUsd, 10000);
  await post('/_fake/oi', { instrumentId: 'ETHUSDT-PERP', usd: '8000000' });
  await until(async () => (await read('ETH-PERP')).oiLive, 'live');
  L = await T.limits(a, 'ETH-PERP'); assert.equal(L.oiSource, 'engine'); assert.equal(L.oiPct, 1); assert.ok(Math.abs(L.oiCapUsd - 80000) <= 1, 'cap ' + L.oiCapUsd);
  await post('/_fake/oi', { instrumentId: 'ETHUSDT-PERP', usd: '0' });
  await until(async () => (await read('ETH-PERP')).oiUsd === 0, 'zero');
  L = await T.limits(a, 'ETH-PERP'); assert.equal(L.oiSource, 'engine'); assert.equal(L.oiCapUsd, 0);
});

test('a market we do not price with under $10M 24h volume on the engine: 3x and 0.25% of open interest', async () => {
  const { a, T } = await setup();
  await post('/_fake/oi', { instrumentId: 'SOLUSDT-PERP', usd: '8000000' });
  await until(async () => (await read('SOL-PERP')).oiLive, 'live');
  const q = M.quote('SOL-PERP');
  const L = await T.limits(a, 'SOL-PERP'); const r = row(await T.markets(a), 'SOL-PERP');
  if (q.dayUsd < 10e6) { assert.equal(L.maxLev, 3); assert.equal(L.thin, 'volume'); assert.equal(L.oiPct, 0.25); assert.equal(r.maxLev, 3); assert.equal(r.thin, true); } else assert.fail('the fake SOL volume is no longer under $10M: ' + q.dayUsd);
  // the engine's own thin flag does the same on a busy market
  await post('/_fake/terms', { instrumentId: 'BTCUSDT-PERP', thinMarket: true });
  await post('/_fake/oi', { instrumentId: 'BTCUSDT-PERP', usd: '8000000' });
  const b = await setup(); await until(async () => (await read('BTC-PERP')).oiLive, 'live');
  const LB = await b.T.limits(b.a, 'BTC-PERP'); assert.equal(LB.oiPct, 0.25); assert.equal(LB.maxLev, 3);
  await post('/_fake/terms', { instrumentId: 'BTCUSDT-PERP' });
});

test('market rows carry the account\'s trading terms: leverage (never above the class cap) and fees', async () => {
  await post('/_fake/terms', { instrumentId: 'BTCUSDT-PERP', maxLeverage: 4, takerFeeRate: '0.0002', makerFeeRate: '0.00005' });
  await post('/_fake/terms', { instrumentId: 'ETHUSDT-PERP', maxLeverage: 50 });
  const { a, T } = await setup(); const reads = F.state.termReads;
  const L = await T.markets(a); const btc = row(L, 'BTC-PERP');
  assert.equal(btc.maxLev, 4); assert.equal(btc.takerFee, 0.0002); assert.equal(btc.makerFee, 0.00005);
  assert.equal(row(L, 'ETH-PERP').maxLev, 10, 'the class cap still holds');
  assert.equal((await T.ticker('BTC-PERP', a)).market.maxLev, 4);
  assert.equal((await T.setLeverage(a, { market: 'BTC-PERP' })).lev, 4);
  assert.equal((await T.limits(a, 'BTC-PERP')).maxLev, 4);
  assert.equal(F.state.termReads, reads + 1, 'one read, then cached');
  // the shared rows are untouched
  assert.equal(row(await T.markets(null), 'BTC-PERP').maxLev, 20);
});

test('terms that cannot be read: rows keep the class cap and the one fee pair; a market the terms omit does too', async () => {
  await post('/_fake/terms', { off: true });
  const off = await setup(); let r = row(await off.T.markets(off.a), 'BTC-PERP');
  assert.equal(r.maxLev, 10); assert.equal(r.takerFee, 0.00045); assert.equal(r.makerFee, 0.00015);
  assert.equal((await off.T.limits(off.a, 'BTC-PERP')).maxLev, 10);
  await post('/_fake/terms', { off: false });
  await post('/_fake/terms', { instrumentId: 'BTCUSDT-PERP', omit: true });
  const om = await setup(); r = row(await om.T.markets(om.a), 'BTC-PERP'); assert.equal(r.maxLev, 10); assert.equal(r.takerFee, 0.00045);
  await post('/_fake/terms', { instrumentId: 'BTCUSDT-PERP', maxLeverage: 4 });
  // a later failed refresh keeps the terms already read
  const k = await setup({ termsTtlMs: 30 }); assert.equal(row(await k.T.markets(k.a), 'BTC-PERP').maxLev, 4);
  await post('/_fake/terms', { off: true }); await sleep(60);
  await k.T.markets(k.a); await sleep(60);
  assert.equal(row(await k.T.markets(k.a), 'BTC-PERP').maxLev, 4);
  await post('/_fake/terms', { off: false }); await post('/_fake/terms', { instrumentId: 'BTCUSDT-PERP' }); await post('/_fake/terms', { instrumentId: 'ETHUSDT-PERP' });
});

test('slow terms do not hold the market list back', async () => {
  const slow = { HttpError: client.HttpError, wsUrl: client.wsUrl, call: (m, p, o) => (p.endsWith('/trading-terms') ? new Promise(() => {}) : client.call(m, p, o)) };
  const { a, T } = await setup({ client: () => slow, termsWaitMs: 50 });
  const t0 = Date.now(); assert.equal(row(await T.markets(a), 'BTC-PERP').maxLev, 10); assert.ok(Date.now() - t0 < 2000);
});
