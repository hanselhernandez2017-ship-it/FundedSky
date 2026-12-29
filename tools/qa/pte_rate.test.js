#!/usr/bin/env node
// Engine request rate and the market list's sparklines:
//  - server/pte/client.js token bucket: rate cap, priority order (trading > accounts > market data > background), shedding,
//    pause on an engine 429, and that call() goes through it;
//  - server/trade/sparks.js: one cache for many markets, concurrency cap, pending answers, failure backoff;
//  - the /api/trade limiter buckets on a running lane or local server (TRADE_BASE, skipped when none answers): sparklines have
//    their own bucket, so 60 refused sparkline asks never cost the chart's candles, and refused requests do not extend the window.
//
//   node --test tools/qa/pte_rate.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const C = require('../../server/pte/client');
const S = require('../../server/trade/sparks');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('bucket: never more than rate + burst (a fifth of the rate) in any second', async () => {
  const b = C.createBucket(10);
  const t0 = Date.now(); const at = [];
  await Promise.all(Array.from({ length: 25 }, () => b.take(1).then(() => at.push(Date.now() - t0))));
  at.sort((x, y) => x - y);
  // 2 at once (the burst: a fifth of the rate), then one every 100 ms: 25 take about 2.3 s
  assert.ok(at[24] >= 2100 && at[24] < 3200, 'last at ' + at[24]);
  // no one-second window holds more than rate + burst
  for (let i = 0; i + 12 < at.length; i++) assert.ok(at[i + 12] - at[i] >= 1000, 'more than 12 in a second around ' + i);
  const s = b.stats(); assert.equal(s.sent60, 25); assert.equal(s.byPrio60[1], 25);
});

test('bucket: trading goes first, then accounts, market data, background (oldest first within one)', async () => {
  const b = C.createBucket(5);
  // use up the burst so the rest queue
  await b.take(0);
  const order = [];
  const ps = [];
  for (let i = 0; i < 3; i++) ps.push(b.take(3).then(() => order.push('bulk' + i)));
  for (let i = 0; i < 2; i++) ps.push(b.take(2).then(() => order.push('mkt' + i)));
  ps.push(b.take(1).then(() => order.push('acct')));
  ps.push(b.take(0).then(() => order.push('trade')));
  await Promise.all(ps);
  assert.deepEqual(order, ['trade', 'acct', 'mkt0', 'mkt1', 'bulk0', 'bulk1', 'bulk2']);
});

test('bucket: background calls that wait too long are dropped locally with RATE_LIMITED; a full queue refuses at once', async () => {
  const b = C.createBucket(1);
  await b.take(0);
  // background waits at most 4 s; with 1 a second only ~4 of 8 get through
  const res = await Promise.all(Array.from({ length: 8 }, () => b.take(3).then(() => 'ok', (e) => e.code)));
  assert.ok(res.includes('RATE_LIMITED'), res.join(','));
  assert.ok(res.filter((x) => x === 'ok').length >= 3, res.join(','));
  assert.ok(b.stats().shed60 >= 3);
  const big = C.createBucket(1); await big.take(0);
  const many = Array.from({ length: 151 }, () => big.take(3).catch((e) => e.code));
  assert.equal(await many[150], 'RATE_LIMITED');
});

test('bucket: an engine 429 holds every call for its Retry-After', async () => {
  const b = C.createBucket(50);
  b.limited(800);
  const t0 = Date.now(); await b.take(0);
  assert.ok(Date.now() - t0 >= 700, 'went after ' + (Date.now() - t0));
  assert.equal(b.stats().engine429_60, 1);
});

test('prioOf: writes are trading, /v1/instruments market data, other reads accounts, o.prio wins', () => {
  assert.equal(C.prioOf('POST', '/v1/accounts/x/orders', {}), 0);
  assert.equal(C.prioOf('DELETE', '/v1/accounts/x/orders/1', {}), 0);
  assert.equal(C.prioOf('GET', '/v1/accounts/x', {}), 1);
  assert.equal(C.prioOf('GET', '/v1/instruments/BTCUSDT-PERP/ticker', {}), 2);
  assert.equal(C.prioOf('GET', '/v1/instruments/BTCUSDT-PERP/candles', { prio: 'bulk' }), 3);
});

test('client.call goes through one bucket per role and subject (the gateway limits each on its own)', async () => {
  const ids = require('../../server/pte/ids');
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(req.url === '/v1/auth/tokens' ? JSON.stringify({ token: 't' + Math.random(), expiresAtMs: Date.now() + 900000 }) : '{"ok":true}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const prev = process.env.PTE_BASE; process.env.PTE_BASE = 'http://127.0.0.1:' + srv.address().port;
  C.setCredentials(async () => ({ apiKey: 'k', apiSecret: 's' }));
  C.reset(); C.setRate(20);
  try {
    const A = { role: 'trader', subject: ids.trader(1) }; const B = { role: 'trader', subject: ids.trader(2) }; const PL = { role: 'platform', subject: ids.PLATFORM };
    await Promise.all([A, B, PL].map((as) => C.token(as)));
    // 40 reads by one subject at 20 a second (burst 4): about 1.8 s
    let t0 = Date.now();
    await Promise.all(Array.from({ length: 40 }, () => C.call('GET', '/v1/instruments', { as: PL })));
    const one = Date.now() - t0;
    assert.ok(one >= 1600, 'one subject took ' + one);
    assert.equal(C.rateStats().sent60, 40);
    // 30 each by two traders at once: they do not wait for each other (about 1.3 s, not 2.8 s)
    await sleep(1100);
    t0 = Date.now();
    await Promise.all([A, B].flatMap((as) => Array.from({ length: 30 }, () => C.call('GET', '/v1/accounts/fs-x', { as }))));
    const two = Date.now() - t0;
    assert.ok(two >= 1100 && two < 2200, 'two subjects took ' + two);
    const st = C.rateStats(); assert.equal(st.traders.buckets, 2); assert.equal(st.traders.sent60, 60);
  } finally { srv.close(); if (prev === undefined) delete process.env.PTE_BASE; else process.env.PTE_BASE = prev; C.reset(); }
});

test('sparks: many markets in one ask, cached, at most `concurrency` reads at once, pending after waitMs', async () => {
  let running = 0; let peak = 0; let reads = 0;
  const read = async (id) => { reads++; running++; peak = Math.max(peak, running); await sleep(id === 'SLOW-PERP' ? 400 : 20); running--; return Array.from({ length: 30 }, (_, i) => ({ o: 100 + i, c: 101 + i })); };
  const sp = S.create({ concurrency: 3, waitMs: 200 });
  const ids = Array.from({ length: 12 }, (_, i) => 'M' + i + '-PERP').concat('SLOW-PERP');
  const r = await sp.get('fs', ids, read);
  assert.ok(peak <= 3, 'peak ' + peak);
  assert.equal(Object.keys(r.sparks).length, 12);
  assert.equal(r.sparks['M0-PERP'].length, 25);
  assert.deepEqual(r.pending, ['SLOW-PERP']);
  await sleep(450);
  const r2 = await sp.get('fs', ids, read);
  assert.equal(Object.keys(r2.sparks).length, 13);
  assert.equal(reads, 13, 'cached: no second read');
});

test('sparks: a failed market is not read again until its backoff ends', async () => {
  let reads = 0; let t = 1000;
  const sp = S.create({ failMs: 30000, waitMs: 100, now: () => t });
  const read = async () => { reads++; throw new Error('engine down'); };
  const r = await sp.get('pte', ['BAD-PERP'], read);
  assert.deepEqual(r.failed, ['BAD-PERP']);
  await sp.get('pte', ['BAD-PERP'], read); t += 20000; await sp.get('pte', ['BAD-PERP'], read);
  assert.equal(reads, 1);
  t += 15000; await sp.get('pte', ['BAD-PERP'], read); assert.equal(reads, 2);
  // second failure: 60 s
  t += 40000; await sp.get('pte', ['BAD-PERP'], read); assert.equal(reads, 2);
  t += 25000; await sp.get('pte', ['BAD-PERP'], read); assert.equal(reads, 3);
});

// ---------- the limiter on a running server (lane or local); skipped when nothing answers ----------
const BASE = process.env.TRADE_BASE || '';
function hit(path) {
  return new Promise((resolve) => {
    const u = new URL(BASE + path);
    const req = http.request({ host: '127.0.0.1', port: u.port || 80, path: u.pathname + u.search, headers: { host: u.host, 'x-forwarded-for': '10.9.' + (process.pid % 250) + '.7' } }, (res) => { res.resume(); res.on('end', () => resolve({ s: res.statusCode, ra: res.headers['retry-after'] })); });
    req.on('error', () => resolve({ s: 0 })); req.setTimeout(10000, () => req.destroy()); req.end();
  });
}
test('limiter: sparklines have their own bucket, and a refusal says when to come back (Retry-After)', { skip: !BASE && 'set TRADE_BASE=http://trade.fundedsky.localhost:<port>' }, async () => {
  const first = await hit('/api/trade/sparks?m=BTC-PERP');
  if (first.s === 0 || first.s === 503) return;
  let refused = 0; let last;
  for (let i = 0; i < 80; i++) { last = await hit('/api/trade/sparks?m=BTC-PERP'); if (last.s === 429) refused++; }
  assert.ok(refused >= 15, 'sparks refused ' + refused);
  assert.ok(Number(last.ra) >= 1, 'Retry-After ' + last.ra);
  const c = await hit('/api/trade/candles?m=BTC-PERP&iv=1h&n=100');
  assert.equal(c.s, 200, 'the chart still gets candles while sparklines are refused');
});

test('market list with no ticker stream: REST refills go at background priority and the list does not wait for all of them', async () => {
  const EventEmitter = require('events');
  const PM = require('../../server/pte/market');
  const rows = Array.from({ length: 40 }, (_, i) => ({ instrumentId: (i ? 'C' + i : 'BTC') + 'USDT-PERP', base: i ? 'C' + i : 'BTC', quote: 'USDT', kind: 'PERP', status: 'TRADING', tickSize: '0.1', stepSize: '0.001', minQty: '0.001', maxLeverage: '20' }));
  const seen = [];
  const client = { HttpError: C.HttpError, wsUrl: async () => 'ws://x', call: async (m, path, o) => {
    seen.push({ path, prio: o.prio });
    if (path === '/v1/instruments') return { data: rows };
    await sleep(150);
    return { data: { bid: '1', ask: '1.1', last: '1.05', mark: '1.05', volume24h: '10' } };
  } };
  // a stream that never sends a ticker frame
  const stream = Object.assign(new EventEmitter(), { market: () => () => {}, start() {}, stop() {} });
  const M = PM.create({ client, stream, offered: null, controls: async () => {}, statusOf: () => 'open', marketStatus: () => ({ all: false }), config: async () => ({}), ours: null, log: () => {}, fillWaitMs: 300, checkMs: 60000 });
  const t0 = Date.now(); const out = await M.markets(); const ms = Date.now() - t0;
  assert.ok(out.markets.length >= 1, 'markets ' + out.markets.length);
  assert.ok(ms < 1500, 'list waited ' + ms + ' ms');
  const tk = seen.filter((x) => /\/ticker$/.test(x.path));
  assert.ok(tk.length >= 1 && tk.every((x) => x.prio === 'bulk'), JSON.stringify(tk.slice(0, 3)));
  assert.equal(M.streamStats().live, false);
  M.stop();
});
