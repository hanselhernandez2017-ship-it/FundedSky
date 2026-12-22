#!/usr/bin/env node
// FundedSky Trade: Hyperliquid HTTP 429 handling (server/trade/hl.js Backoff, server/trade/feed.js). A stub fetch answers 429 and
// then 200 from the fixtures; nothing here reaches Hyperliquid. No database needed.
//
//   node --test tools/qa/trade_feed429.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.HL_API_URL = 'http://127.0.0.1:9/info';
const HL = require('../../server/trade/hl');
const { Feed } = require('../../server/trade/feed');
const fx = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'hl', n), 'utf8'));

// a clock the test moves by hand, a stub fetch whose answers the test sets, and captured log lines
function rig(o = {}) {
  const clk = { t: 1_000_000 }; const now = () => clk.t; const logs = []; const calls = [];
  const plan = { status: 200, retryAfter: null };
  const fetch = async (u, opt) => { const b = JSON.parse(opt.body); calls.push(b); const st = plan.status;
    return { status: st, ok: st >= 200 && st < 300, headers: { get: (k) => (k.toLowerCase() === 'retry-after' ? plan.retryAfter : null) },
      json: async () => (b.type === 'metaAndAssetCtxs' ? fx(b.dex ? 'meta_xyz.json' : 'meta_main.json') : b.type === 'allMids' ? fx('all_mids.json') : b.type === 'l2Book' ? fx('l2book.json') : []) }; };
  const backoff = new HL.Backoff({ now, rand: o.rand || (() => 0.5), log: (m) => logs.push(m) });
  const T = HL.live({ fetch, backoff, budget: new HL.Budget({ perMin: 900, now }) });
  T.socket = () => ({ send() {}, close() {}, open: !!o.sockOpen });
  return { clk, logs, calls, plan, T, backoff };
}

test('backoff: 5 s doubling to 5 min (30 s for prices and books), jitter within half a step, Retry-After when longer', () => {
  let t = 0; const logs = []; const B = new HL.Backoff({ now: () => t, rand: () => 0, log: (m) => logs.push(m) });
  const waits = []; for (let i = 0; i < 9; i++) { const h = B.hit('metaAndAssetCtxs'); waits.push(h.until - t); t = h.until; }
  // rand 0: half of each step (2.5 s, 5 s, ... capped at half of 5 min)
  assert.deepEqual(waits, [2500, 5000, 10000, 20000, 40000, 80000, 150000, 150000, 150000]);
  let t2 = 0; const BF = new HL.Backoff({ now: () => t2, rand: () => 1, log: () => {} }); const w2 = []; for (let i = 0; i < 6; i++) { const h = BF.hit('allMids'); w2.push(h.until - t2); t2 = h.until; }
  assert.deepEqual(w2, [5000, 10000, 20000, 30000, 30000, 30000], 'prices and books: at most 30 s');
  const B1 = new HL.Backoff({ now: () => 0, rand: () => 1, log: () => {} }); assert.equal(B1.hit('x').until, 5000);
  const B2 = new HL.Backoff({ now: () => 0, rand: () => 0.5, log: () => {} }); assert.equal(B2.hit('x', 30000).until, 30000, 'Retry-After longer than the step wins');
  const B3 = new HL.Backoff({ now: () => 0, rand: () => 0.5, log: () => {} }); assert.equal(B3.hit('x', 3600e3).until, 600000, 'Retry-After capped at 10 min');
  assert.equal(logs.length, 1, 'one line per episode, not per 429');
  assert.equal(HL.retryAfterMs('7'), 7000); assert.equal(HL.retryAfterMs(new Date(60000).toUTCString(), 0), 60000); assert.equal(HL.retryAfterMs('soon'), null); assert.equal(HL.retryAfterMs(null), null);
});

test('transport: 429 holds that request type (no network, no weight), other types still go, 200 ends it with one line', async () => {
  const { clk, logs, calls, plan, T } = rig();
  plan.status = 429;
  await assert.rejects(T.info({ type: 'metaAndAssetCtxs' }), (e) => e.code === 'HL_429' && e.quiet === true && e.status === 503);
  assert.equal(calls.length, 1); assert.equal(logs.length, 1); assert.match(logs[0], /metaAndAssetCtxs: HTTP 429/);
  // held for 3.75 s (rand 0.5 of a 5 s step): calls fail at once without reaching Hyperliquid or spending weight
  const used = T.budget.used();
  for (let i = 0; i < 5; i++) await assert.rejects(T.info({ type: 'metaAndAssetCtxs', dex: 'xyz' }), (e) => e.code === 'HL_429');
  assert.equal(calls.length, 1); assert.equal(T.budget.used(), used);
  assert.deepEqual(T.limits().map((x) => [x.type, x.until - clk.t, x.refused, x.skipped]), [['metaAndAssetCtxs', 3750, 1, 5]]);
  // another type is not held by it
  plan.status = 200; assert.ok(await T.info({ type: 'allMids' })); assert.equal(calls.length, 2);
  // after the hold: still 429 -> a longer hold (7.5 s), still no new log line
  plan.status = 429; clk.t += 3750; await assert.rejects(T.info({ type: 'metaAndAssetCtxs' }));
  assert.equal(T.limits()[0].until - clk.t, 7500); assert.equal(logs.length, 1);
  // Retry-After from Hyperliquid, longer than our step, is respected
  clk.t += 7500; plan.retryAfter = '40'; await assert.rejects(T.info({ type: 'metaAndAssetCtxs' })); assert.equal(T.limits()[0].until - clk.t, 40000); plan.retryAfter = null;
  // recovery: the first 200 after the hold clears it and logs once
  clk.t += 40000; plan.status = 200; const j = await T.info({ type: 'metaAndAssetCtxs' }); assert.ok(Array.isArray(j));
  assert.equal(T.limits().length, 0); assert.equal(logs.length, 2); assert.match(logs[1], /metaAndAssetCtxs: answering again after 51 s of rate limiting \(3 refused, 5 skipped/);
  // other HTTP errors are not treated as rate limits
  plan.status = 500; await assert.rejects(T.info({ type: 'metaAndAssetCtxs' }), /HTTP 500/); assert.equal(T.limits().length, 0);
});

test('transport: 429s from requests already in flight do not lengthen the hold', () => {
  let t = 0; const B = new HL.Backoff({ now: () => t, rand: () => 0.5, log: () => {} });
  B.hit('l2Book'); B.hit('l2Book'); B.hit('l2Book'); const h = B.list()[0]; assert.equal(h.n, 1); assert.equal(h.until, 3750); assert.equal(h.refused, 3);
});

test('feed: market data kept through a 429 episode, one log line each way, 60 s poll while the socket is live, 15 s while not', async () => {
  const { clk, logs, calls, plan, T } = rig();
  const F = new Feed({ transport: T }); const errs = []; const keep = console.error; console.error = (m) => errs.push(String(m));
  try {
    await F.loadMarkets(); const n0 = F.list().length; assert.ok(n0 > 0); const btc = F.quote('BTC-PERP'); assert.ok(btc.oracle > 0 && Number.isFinite(btc.funding));
    const at0 = F.marketsAt; calls.length = 0;
    // 429: the load fails quietly, everything from the last good load stays
    plan.status = 429; await assert.rejects(F.loadMarkets(), (e) => e.quiet);
    assert.equal(F.list().length, n0); assert.equal(F.quote('BTC-PERP').oracle, btc.oracle); assert.equal(F.quote('BTC-PERP').funding, btc.funding); assert.equal(F.marketsAt, at0);
    assert.equal(calls.length, 1, 'the xyz dex is not asked once the main dex was refused');
    // the start() timer's catcher stays silent for quiet errors (the transport logged once already)
    for (let i = 0; i < 10; i++) await F.loadMarkets().catch((e) => (e.quiet ? null : F.warn('feed:x', e.message)));
    assert.equal(calls.length, 1, 'held: no more requests'); assert.equal(errs.length, 0); assert.equal(logs.length, 1);
    // recovery
    clk.t += 10_000; plan.status = 200; await F.loadMarkets(); assert.equal(calls.length, 3); assert.equal(logs.length, 2); assert.ok(F.marketsAt > at0);
    // poll interval: socket down (or no list yet) -> 15 s; live socket -> 60 s
    const t0 = Date.now(); F.marketsTry = t0;
    assert.equal(F.marketsDue(t0 + 14_000), true, '15 s while the socket is down');
    F.sock = { open: true, close() {} }; F.lastMsg = t0 + 14_000; assert.equal(F.marketsDue(t0 + 14_000), false); F.lastMsg = t0 + 59_500; assert.equal(F.marketsDue(t0 + 59_500), true, '60 s while live');
    F.lastMsg = t0; assert.equal(F.marketsDue(t0 + 20_000), true, 'a silent socket counts as down');
    F.marketsBusy = true; assert.equal(F.marketsDue(t0 + 120_000), false, 'never two loads at once'); F.marketsBusy = false;
  } finally { console.error = keep; F.stop(); }
});

test('feed: REST price fallback stops for every dex on a 429 hold and does not multiply calls', async () => {
  const { clk, logs, calls, plan, T } = rig();
  const F = new Feed({ transport: T }); await F.loadMarkets(); calls.length = 0; const errs = []; const keep = console.error; console.error = (m) => errs.push(String(m));
  try {
    await F.restMids(); assert.deepEqual(calls.map((b) => b.type + (b.dex || '')), ['allMids', 'allMidsxyz'], 'one call per dex');
    plan.status = 429; calls.length = 0; await F.restMids(); assert.equal(calls.length, 1, 'the second dex is not asked after a 429');
    for (let i = 0; i < 20; i++) await F.restMids(); assert.equal(calls.length, 1, 'held: no requests'); assert.equal(errs.length, 0); assert.equal(logs.length, 1);
    clk.t += 4000; plan.status = 200; await F.restMids(); assert.equal(calls.length, 3); assert.equal(logs.length, 2);
    // a book refused by the hold is not logged per call either
    plan.status = 429; await F.bookFor('BTC-PERP', 0); await F.bookFor('BTC-PERP', 0); assert.equal(errs.length, 0);
  } finally { console.error = keep; }
});

test('feed: market data older than 5 minutes raises one risk alert per episode, and one when fresh again', async () => {
  const { clk, plan, T } = rig({ sockOpen: true }); const alerts = [];
  const F = new Feed({ transport: T, alert: async (k, t) => alerts.push([k, t]) }); const keepE = console.error, keepL = console.log; console.error = () => {}; console.log = () => {};
  try {
    const t0 = Date.now(); F.startedAt = t0; await F.loadMarkets(); F.marketsAt = t0; F.sock = { open: true, close() {} }; F.lastMsg = t0 + 6 * 60e3;
    F.checkCtx(t0 + 4 * 60e3); assert.equal(alerts.length, 0);
    plan.status = 429; await F.loadMarkets().catch(() => {});
    F.checkCtx(t0 + 6 * 60e3); F.checkCtx(t0 + 7 * 60e3); F.checkCtx(t0 + 8 * 60e3);
    await new Promise((r) => setImmediate(r));
    assert.equal(alerts.length, 1); assert.equal(alerts[0][0], 'risk'); assert.match(alerts[0][1], /6 minutes old/); assert.match(alerts[0][1], /rate-limiting/); assert.match(alerts[0][1], /Prices and fills are not affected/);
    clk.t += 400_000; plan.status = 200; await F.loadMarkets(); F.checkCtx(F.marketsAt + 1000); F.checkCtx(F.marketsAt + 2000);
    await new Promise((r) => setImmediate(r));
    assert.equal(alerts.length, 2); assert.match(alerts[1][1], /fresh again/);
    // never loaded since start-up
    const G = new Feed({ transport: T, alert: async (k, t) => alerts.push([k, t]) }); G.startedAt = t0; G.checkCtx(t0 + 6 * 60e3); await new Promise((r) => setImmediate(r));
    assert.equal(alerts.length, 3); assert.match(alerts[2][1], /missing since start-up/);
  } finally { console.error = keepE; console.log = keepL; }
});
