#!/usr/bin/env node
// SkyX: the REST depth read under a fast book (server/trade/feed.js depthFor / readDepth, hl.js info timeout option). Engine walks
// (market and crossing fills, execResting, liquidate) that need more than a fast top's 5 levels read REST depth first. Production
// (Dec 29 2026) sends 20-level frames only every 15-30 s, so these reads are common on large orders; a slow Hyperliquid must not
// stack waits in one processMarket pass. Pinned here with a stub fetch behind the real hl.live() transport:
//   - hl.info's per-call timeout (timeoutMs) is honoured even by a fetch that ignores the abort signal, and by a slow body; 8 s otherwise
//   - a depth read waits at most bookDepthTimeoutMs, then the walk gets the book it had
//   - after a timeout or failure the market is not read again for bookDepthCoolMs (skips counted); a budget / 429 refusal sets none
//   - callers asking at the same time share one read
//   - the minute line and bookStats() show reads, timeouts and cooldown skips
// Nothing reaches Hyperliquid. No database.
//
//   node --test --test-concurrency=1 tools/qa/trade_book_depth.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.HL_API_URL = 'http://127.0.0.1:9/info';
delete process.env.TRADE_BOOK_DEPTH_TIMEOUT_MS; delete process.env.TRADE_BOOK_DEPTH_COOL_MS;
const HL = require('../../server/trade/hl');
const { Feed } = require('../../server/trade/feed');
const fx = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'hl', n), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const levels = (mid, n) => { const b = [], a = []; for (let i = 0; i < n; i++) { b.push({ px: String(mid - 0.5 - i), sz: '1', n: 1 }); a.push({ px: String(mid + 0.5 + i), sz: '1', n: 1 }); } return [b, a]; };
const frame = (mid, time, n, fast) => ({ channel: 'l2Book', data: Object.assign({ coin: 'BTC', time, levels: levels(mid, n) }, fast ? { fast: true } : {}) });

// a stub fetch: market list and mids answer at once; l2Book follows plan.mode
//   ok        answers after plan.ms (default 0)
//   hang      never answers and ignores the abort signal
//   abort     never answers; rejects with AbortError when the signal aborts (like Node's fetch)
//   slowbody  headers at once, the body never arrives
//   429 / 500 that HTTP status
function stub() {
  const plan = { mode: 'ok', ms: 0 }; const calls = []; const signals = [];
  const res = (status, body, hang) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: () => (hang ? new Promise(() => {}) : Promise.resolve(body)) });
  const fetch = async (u, opt) => {
    const b = JSON.parse(opt.body); if (b.type !== 'l2Book') return res(200, b.type === 'metaAndAssetCtxs' ? fx(b.dex ? 'meta_xyz.json' : 'meta_main.json') : fx('all_mids.json'));
    calls.push(b); signals.push(opt.signal);
    if (plan.mode === 'hang') return new Promise(() => {});
    if (plan.mode === 'abort') return new Promise((r, j) => opt.signal.addEventListener('abort', () => { const e = new Error('This operation was aborted'); e.name = 'AbortError'; j(e); }));
    if (plan.mode === 'slowbody') return res(200, null, true);
    if (plan.mode === '429' || plan.mode === '500') return res(+plan.mode, null);
    if (plan.ms) await sleep(plan.ms);
    return res(200, { coin: b.coin, time: plan.time || 1050, levels: levels(92461.5, 20) });
  };
  return { plan, calls, signals, fetch };
}
function transport(o = {}) {
  const S = stub(); const lines = [];
  const L = HL.live({ fetch: S.fetch, log: (m) => lines.push(m), backoff: new HL.Backoff({ log: (m) => lines.push(m) }), budget: o.budget });
  const T = { name: 'hl-stub', info: L.info, limits: L.limits, socket: (h) => { const s = { h, open: true, send() {}, close() {} }; T.s = s; setTimeout(() => h.onOpen(), 1); return s; } };
  return { S, L, T, lines };
}
// a feed holding a fast BTC book whose 20-level depth is older than bookDeepStaleMs (so a big walk reads depth)
async function feed(o = {}) {
  const X = transport(o); const lines = [];
  const F = new Feed(Object.assign({ transport: X.T, log: (m) => lines.push(m), bookDeepStaleMs: 40, bookDepthTimeoutMs: 150, bookDepthCoolMs: 400 }, o.feed));
  await F.loadMarkets(); F.started = true; F.connect(); await sleep(5); F.watch('BTC-PERP', 'book');
  const push = (m) => X.T.s.h.onMessage(JSON.stringify(m));
  push(frame(92460.5, 1000, 20, false)); await sleep(60); push(frame(92461.5, 1100, 5, true));
  const errs = []; F.warn = (k, m) => errs.push(m);
  return Object.assign(X, { F, lines, push, errs, stop: () => F.stop() });
}
const big = (F) => F.depthFor('BTC-PERP', F.book('BTC-PERP'), 'buy', 10, null);

test('hl.info: a per-call timeout is honoured (fetch ignoring the signal, honouring it, a slow body); no 429 hold; 8 s otherwise', async () => {
  const { S, L } = transport();
  assert.equal(HL.INFO_TIMEOUT_MS, 8000);
  for (const mode of ['hang', 'abort', 'slowbody']) {
    S.plan.mode = mode; const t0 = Date.now();
    await assert.rejects(L.info({ type: 'l2Book', coin: 'BTC' }, undefined, { timeoutMs: 150 }), (e) => e.code === 'HL_TIMEOUT' && e.timeoutMs === 150 && /no answer within 150 ms/.test(e.message));
    const took = Date.now() - t0; assert.ok(took >= 140 && took < 600, `${mode}: ${took} ms`);
    assert.equal(S.signals[S.signals.length - 1].aborted, true, mode + ': the request is aborted');
  }
  assert.equal(L.limits().length, 0, 'a timeout is not a rate limit');
  // the floor is 100 ms
  S.plan.mode = 'hang'; let t0 = Date.now(); await assert.rejects(L.info({ type: 'l2Book', coin: 'BTC' }, undefined, { timeoutMs: 5 }), (e) => e.code === 'HL_TIMEOUT' && e.timeoutMs === 100); assert.ok(Date.now() - t0 >= 90);
  // without the option (or above 8 s): the 8 s timeout, so a 400 ms answer is fine
  S.plan.mode = 'ok'; S.plan.ms = 400;
  t0 = Date.now(); assert.equal((await L.info({ type: 'l2Book', coin: 'BTC' })).coin, 'BTC'); assert.ok(Date.now() - t0 >= 390);
  await assert.rejects(L.info({ type: 'l2Book', coin: 'BTC' }, undefined, { timeoutMs: 99999 }).then(() => { throw new Error('answered'); }), /answered/);
  // a fast answer within the timeout
  S.plan.ms = 20; assert.equal((await L.info({ type: 'l2Book', coin: 'BTC' }, undefined, { timeoutMs: 150 })).coin, 'BTC');
});

test('depthFor: waits at most the depth timeout, then walks the book held; the market cools down; reads again after it', async () => {
  const X = await feed(); const { F, S } = X;
  try {
    S.plan.mode = 'hang'; const held = F.book('BTC-PERP'); let t0 = Date.now();
    const b = await big(F); const took = Date.now() - t0;
    assert.equal(b, held, 'the book it had'); assert.ok(took >= 140 && took < 500, `took ${took} ms`); assert.equal(S.calls.length, 1);
    assert.equal(F.stats.depthReads, 1); assert.equal(F.stats.depthTimeouts, 1); assert.match(X.errs.join('\n'), /BTC-PERP: no answer within 150 ms; fills use the book held, and that market's depth is not read again for 0 s/);
    // cooldown: every walk takes the book held at once, no network call
    t0 = Date.now(); for (let i = 0; i < 3; i++) assert.equal(await big(F), F.book('BTC-PERP'));
    assert.ok(Date.now() - t0 < 50); assert.equal(S.calls.length, 1); assert.equal(F.bk.get('BTC-PERP').dx.cooled, 3); assert.equal(F.stats.depthCooled, 3);
    // the line shows it
    F.bookRateFrom = Date.now() - 10000; const line = F.bookReport();
    assert.match(line, /BTC-PERP [^|]*; depth reads 1 \(0 ok, 1 timed out\), 3 skipped in cooldown \(cooling 0\.\d s more\)/);
    assert.match(line, /\| all markets: depth reads 1 \(0 ok, 1 timed out\), 3 skipped in cooldown \(timeout 150 ms, cooldown 0 s\)/);
    // after the cooldown, REST answering again: one read, its levels go under the fast top, the cooldown is cleared
    await sleep(420); X.push(frame(92461.5, 1200, 5, true)); S.plan.mode = 'ok'; S.plan.ms = 0;
    const b2 = await big(F); assert.equal(S.calls.length, 2); assert.equal(b2.asks.length, 20); assert.equal(b2.asks[0][0], 92462, 'fast top kept');
    assert.equal(F.bk.get('BTC-PERP').depthCoolUntil, 0);
    const st = F.bookStats(); assert.equal(st.depthTimeoutMs, 150); assert.equal(st.depthCoolMs, 400);
    assert.deepEqual(Object.assign({}, st.now[0].depthRest, { maxMs: 0 }), { reads: 1, ok: 1, timeouts: 0, fails: 0, busy: 0, cooled: 0, shared: 0, maxMs: 0 });
    assert.equal(st.notes.depth.ok, 1);
  } finally { X.stop(); }
});

test('depthFor: one processMarket-style pass of many walks in a slow market waits one timeout, not one per walk', async () => {
  const X = await feed(); const { F, S } = X;
  try {
    S.plan.mode = 'abort'; const t0 = Date.now();
    for (let i = 0; i < 8; i++) assert.ok(await big(F));
    const took = Date.now() - t0; assert.ok(took < 450, `8 walks took ${took} ms (one timeout is 150)`); assert.equal(S.calls.length, 1);
    assert.equal(F.bk.get('BTC-PERP').dx.timeouts, 1); assert.equal(F.bk.get('BTC-PERP').dx.cooled, 7);
  } finally { X.stop(); }
});

test('depthFor: callers asking at the same time share one read and each gets the deeper book', async () => {
  const X = await feed(); const { F, S } = X;
  try {
    S.plan.mode = 'ok'; S.plan.ms = 80;
    const R = await Promise.all(Array.from({ length: 5 }, () => big(F)));
    assert.equal(S.calls.length, 1, 'one REST read'); for (const b of R) { assert.equal(b.asks.length, 20); assert.equal(b, R[0]); }
    assert.equal(F.bk.get('BTC-PERP').dx.shared, 4); assert.equal(F.depthIn.size, 0, 'nothing left in flight');
    F.bookRateFrom = Date.now() - 10000; assert.match(F.bookReport(), /depth reads 1 \(1 ok, slowest 0\.\d s\), 4 shared a read/);
    // a shared read that times out: every caller gets its own book back, at once after the one timeout
    await sleep(60); X.push(frame(92461.5, 1300, 5, true)); S.plan.mode = 'hang'; const held = F.book('BTC-PERP'); const t0 = Date.now();
    const R2 = await Promise.all(Array.from({ length: 4 }, () => big(F)));
    assert.ok(Date.now() - t0 < 450); assert.equal(S.calls.length, 2); for (const b of R2) assert.equal(b, held);
  } finally { X.stop(); }
});

test('depthFor: a budget refusal or a 429 hold fails at once and sets no cooldown; another failure (HTTP 500) does', async () => {
  const X = await feed(); const { F, S } = X;
  try {
    S.plan.mode = '429'; assert.ok(await big(F)); assert.equal(F.bk.get('BTC-PERP').depthCoolUntil, 0);
    const t0 = Date.now(); assert.ok(await big(F)); assert.ok(Date.now() - t0 < 50, 'held: no wait'); assert.equal(S.calls.length, 1, 'the 429 hold makes no call');
    assert.equal(F.bk.get('BTC-PERP').dx.busy, 2); assert.equal(F.bk.get('BTC-PERP').dx.cooled, 0);
    X.L.backoff.H.clear(); S.plan.mode = '500'; assert.ok(await big(F)); assert.ok(F.bk.get('BTC-PERP').depthCoolUntil > Date.now());
    assert.equal(F.bk.get('BTC-PERP').dx.fails, 1); assert.ok(await big(F)); assert.equal(S.calls.length, 2); assert.equal(F.bk.get('BTC-PERP').dx.cooled, 1);
    assert.match(X.errs.join('\n'), /order book depth over REST for BTC-PERP: Hyperliquid info l2Book: HTTP 500/);
  } finally { X.stop(); }
});

test('settings: TRADE_BOOK_DEPTH_TIMEOUT_MS and TRADE_BOOK_DEPTH_COOL_MS; defaults 1.2 s and 10 s', () => {
  const T = { name: 'x', info: async () => [], socket: () => ({}) };
  let F = new Feed({ transport: T }); assert.equal(F.bookDepthTimeoutMs, 1200); assert.equal(F.bookDepthCoolMs, 10000);
  process.env.TRADE_BOOK_DEPTH_TIMEOUT_MS = '900'; process.env.TRADE_BOOK_DEPTH_COOL_MS = '5000';
  try { F = new Feed({ transport: T }); assert.equal(F.bookDepthTimeoutMs, 900); assert.equal(F.bookDepthCoolMs, 5000); }
  finally { delete process.env.TRADE_BOOK_DEPTH_TIMEOUT_MS; delete process.env.TRADE_BOOK_DEPTH_COOL_MS; }
});
