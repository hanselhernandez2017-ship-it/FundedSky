#!/usr/bin/env node
// FundedSky Trade: the chart's candle read keeps working after a market list's sparkline burst (server/trade/hl.js Budget prio,
// server/trade/feed.js candles prio), and an engine account's chart read never answers "Trading on this account is not available"
// (server/pte/tradeapi.js candles). Production bug: switching markets on a phone (the market list loads one candleSnapshot per row)
// used the whole Hyperliquid candle budget, so the chart of the market just picked got 503 "Market data is busy" at once.
// Stub fetch and stand-ins only; nothing reaches Hyperliquid or the engine. No database needed.
//
//   node --test tools/qa/trade_chart_prio.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.HL_API_URL = 'http://127.0.0.1:9/info';
const HL = require('../../server/trade/hl');
const { Feed } = require('../../server/trade/feed');
const fx = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'hl', n), 'utf8'));

function rig() {
  const clk = { t: 1_000_000 }; const now = () => clk.t; const logs = []; const calls = [];
  const bar = (t) => ({ t, T: t + 3599999, s: 'X', i: '1h', o: '1', c: '1.1', h: '1.2', l: '0.9', v: '5', n: 3 });
  const fetch = async (u, opt) => { const b = JSON.parse(opt.body); calls.push(b);
    return { status: 200, ok: true, headers: { get: () => null },
      json: async () => (b.type === 'metaAndAssetCtxs' ? fx(b.dex ? 'meta_xyz.json' : 'meta_main.json') : b.type === 'allMids' ? fx('all_mids.json') : b.type === 'candleSnapshot' ? [bar(3600e3), bar(7200e3)] : []) }; };
  const budget = new HL.Budget({ perMin: 900, now });
  const T = HL.live({ fetch, budget, backoff: new HL.Backoff({ now, log: () => {} }), log: (m) => logs.push(m) });
  T.socket = () => ({ send() {}, close() {}, open: false });
  return { clk, logs, calls, budget, T };
}

test('budget: bulk candle reads stop at 40% of the minute, the chart may still use up to 80%', () => {
  let t = 0; const B = new HL.Budget({ perMin: 900, now: () => t });
  const snap = { type: 'candleSnapshot', req: { coin: 'BTC', interval: '1h', startTime: 0, endTime: 500 * 3600e3 } };
  assert.equal(HL.weightOf(snap), 29);
  let n = 0; while (B.take(snap, 'bulk')) n++;
  assert.equal(n, 12, '12 bulk reads of 29 fit under 360');
  assert.ok(B.take(snap), 'no prio: the ordinary low tier (50%) as before'); B.log.pop();
  let c = 0; while (B.take(snap, 'chart')) c++;
  assert.equal(c, 12, 'the chart still gets 12 reads (348 -> 696 of 720)');
  assert.equal(B.take(snap, 'bulk'), false);
  assert.ok(B.take({ type: 'allMids' }), 'prices keep their room above the chart');
  t += 60000; assert.ok(B.take(snap, 'bulk'), 'room again a minute later');
});

test('feed: after a sparkline burst fills the budget, the chart of a market just picked still loads; one log line', async () => {
  const R = rig(); const F = new Feed({ transport: R.T }); const keep = console.error; console.error = () => {};
  try {
    await F.loadMarkets(); R.calls.length = 0;
    const ids = F.list().map((i) => i.id).filter((id) => id !== 'ETH-PERP' && id !== 'SOL-PERP'); assert.ok(ids.length >= 3, 'fixture has markets');
    // the market list's sparklines (api.js /api/trade/sparks: F.candles(id, '1h', 25, 'bulk')) and other bulk reads: 30 in all
    const reads = []; for (const iv of ['1h', '4h', '1d', '1m', '5m', '15m']) for (const id of ids) if (reads.length < 30) reads.push([id, iv]);
    assert.equal(reads.length, 30);
    const res = await Promise.allSettled(reads.map(([id, iv]) => F.candles(id, iv, 25, 'bulk')));
    const refused = res.filter((r) => r.status === 'rejected');
    assert.ok(refused.length > 0 && refused.every((r) => r.reason.status === 503), 'the burst runs into the budget');
    // the chart route (api.js /api/trade/candles: F.candles(id, iv, n, 'chart'))
    const bars = await F.candles('ETH-PERP', '15m', 500, 'chart');
    assert.ok(Array.isArray(bars) && bars.length === 2, 'chart candles load');
    // more background reads are still refused (the burst cannot grow into the chart's room)
    await assert.rejects(F.candles('SOL-PERP', '5m', 25, 'bulk'), (e) => e.status === 503 && /busy/.test(e.message));
    // and with the ordinary low tier (50%) full too, which is what the chart read used to get, the chart still loads
    for (const iv of ['1m', '5m', '1h', '4h']) await F.candles('SOL-PERP', iv, 500).catch(() => null);
    await assert.rejects(F.candles('SOL-PERP', '1d', 500), (e) => e.status === 503, 'the low tier is full');
    assert.equal((await F.candles('SOL-PERP', '15m', 500, 'chart')).length, 2, 'the chart still loads');
    assert.equal(R.logs.filter((l) => /weight budget full/.test(l)).length, 1, 'one line a minute while refusing');
    assert.match(R.logs[0], /candleSnapshot \(bulk\) refused, \d+\/900 used/);
  } finally { console.error = keep; }
});

test('feed: the 24 h high / low read is bulk, so it cannot take the chart room', async () => {
  const R = rig(); const F = new Feed({ transport: R.T }); const keep = console.error; console.error = () => {};
  try {
    await F.loadMarkets(); R.calls.length = 0; F.watched = () => true;
    const seen = []; const info = R.T.info; R.T.info = (b, prio) => { seen.push([b.type, prio]); return info(b, prio); };
    await F.stats24('BTC-PERP');
    assert.deepEqual(seen, [['candleSnapshot', 'bulk']]);
  } finally { console.error = keep; }
});

test('engine account: a chart read during an engine outage is 502 candles_unavailable (not "Trading on this account..."), logged with the engine code and path', async () => {
  const C = require('../../server/pte/client'); const T = require('../../server/pte/tradeapi');
  const logs = [];
  const down = new C.HttpError({ code: 'TIMEOUT', method: 'GET', path: '/v1/instruments' });
  const api = T.create({ client: () => C, log: (m) => logs.push(m),
    market: () => ({ ready: async () => { throw down; }, has: () => false, instrument: () => null }) });
  await assert.rejects(api.candles('BTC-PERP', '15m', 500), (e) => e.status === 502 && e.apiCode === 'candles_unavailable' && !/Trading on this account/.test(e.message));
  await assert.rejects(api.candles('ETH-PERP', '15m', 500), (e) => e.status === 502);
  assert.equal(logs.length, 1, 'one line a minute per kind');
  assert.match(logs[0], /\[pte\] engine unavailable \(chart\): TIMEOUT on GET \/v1\/instruments/);
  // other routes still answer DOWN (503) and now say why in the log
  await assert.rejects(api.ticker('BTC-PERP'), (e) => e.status === 503 && /Trading on this account/.test(e.message));
  assert.equal(logs.length, 2); assert.match(logs[1], /\[pte\] engine unavailable: TIMEOUT on GET \/v1\/instruments/);
  // a market that is not ours is still the plain 404
  const ok = T.create({ client: () => C, log: () => {}, market: () => ({ ready: async () => {}, has: () => false, instrument: () => null }) });
  await assert.rejects(ok.candles('NOPE-PERP', '15m', 500), (e) => e.status === 404);
});
