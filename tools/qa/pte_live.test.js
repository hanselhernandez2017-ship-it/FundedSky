#!/usr/bin/env node
// Live equity of engine (PTE) accounts on the trader dashboard, Sky and the Back Office account view (server/pte/live.js):
//   - unit: parse() reads the engine's equity (else balance + unrealized), counts open positions, refuses a shape it cannot trust;
//     read() caches a good answer and a failure for ttlMs, shares one call between callers, gives up after waitMs (null), reads only
//     accounts that can hold positions; view() never gives room from the balance when the engine could not be read (unknown)
//   - against the local fake engine (tools/dev/pte-fake): an evaluation moved to the engine with an open BTC position at a loss.
//     trader.boot (dashboard), the Back Office view (trader.acctView + perpsw.engineView) and /api/trade's own numbers agree:
//     equity, Daily Loss Left and Max Loss Room come from the engine, not the closed balance. With the engine down they are
//     unknown (left null, "not live"), never the balance's larger room.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/pte_live.test.js
//
// Local lane database only (fs_<lane> on localhost). Everything made here is removed at the end.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

const LIVE = require('../../server/pte/live');
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- unit ----------
test('parse: engine equity first, else balance + unrealized; open positions counted; untrusted shapes refused', () => {
  assert.deepEqual(LIVE.parse({ balance: '25000', equity: '24685.5', unrealizedPnl: '-314.5', positions: [{ qty: '0.05' }, { qty: '0' }] }, 1), { equity: 24685.5, balance: 25000, upnl: -314.5, positions: 1, at: 1, status: null, reason: '', mode: { operator: null, platform: null }, sod: null, floor: null, daily: null, risk: null });
  // v1: the lines and the day base are nested under risk (maxLossLevel, not maxDrawdownLevel); top-level copies are never read
  const RISK = { startOfDayBalance: '25000', startOfDayEquity: '25100.5', dailyLossBase: '25100.5', dailyLossLevel: '24350.5', maxLossLevel: '23000', peakEquity: '25210', peakClosedBalance: '25000', targetAmount: '2000', targetProgress: '0', trailingLocked: null, tradingDays: 2, tradingState: 'OPEN', reasons: [], resumeAtUs: null, asOfUs: 1767225600000000, sequence: 41, trackingSinceUs: 1767000000000000, tradingDay: 20261231, historyComplete: true, rulesVersion: 1, startOfDayQuality: 'OBSERVED', targetBlockers: ['PROFIT_TARGET'] };
  const full = LIVE.parse({ balance: '25000', equity: '25000', positions: [], status: 'FAILED', statusReason: 'MAX_DRAWDOWN', tradingMode: { operator: 'OPEN', platform: 'HALT' }, risk: RISK }, 1);
  assert.deepEqual([full.status, full.reason, full.mode, full.sod, full.floor, full.daily], ['FAILED', 'MAX_DRAWDOWN', { operator: 'OPEN', platform: 'HALT' }, 25100.5, 23000, 24350.5], 'the engine status, mode, day base and lines from risk');
  assert.deepEqual([full.risk.seq, full.risk.peakEq, full.risk.peakClosed, full.risk.tradingDays, full.risk.state, full.risk.historyComplete, full.risk.trackingSinceUs, full.risk.quality], [41, 25210, 25000, 2, 'OPEN', true, 1767000000000000, 'OBSERVED']);
  const old = LIVE.parse({ balance: '25000', equity: '25000', positions: [], startOfDayEquity: '25100.5', maxDrawdownLevel: '23000', risk: null }, 1);
  assert.deepEqual([old.sod, old.floor, old.daily, old.risk], [null, null, null, null], 'risk null (an older account before activation): nothing from the engine, our mirror is used');
  // the day base: dailyLossBase (moves with a payout) first, else the higher of the two opening values; a disabled line is null
  const nb = LIVE.parse({ balance: '25000', positions: [], risk: Object.assign({}, RISK, { dailyLossBase: undefined, dailyLossLevel: null, maxLossLevel: null }) }, 1);
  assert.deepEqual([nb.sod, nb.daily, nb.floor], [25100.5, null, null]);
  assert.equal(LIVE.parse({ balance: '25000', unrealizedPnl: '-300', positions: [{ qty: '1' }] }, 1).equity, 24700);
  assert.equal(LIVE.parse({ balance: '25000', positions: [{ qty: '1', unrealizedPnl: '-120' }, { qty: '-2', unrealizedPnl: '20' }] }, 1).equity, 24900);
  assert.equal(LIVE.parse({ balance: '25000', positions: [{ qty: '1' }] }, 1), null, 'an open position without its P&L is not guessed');
  assert.equal(LIVE.parse({ balance: '25000' }, 1), null, 'no positions list');
  assert.equal(LIVE.parse({ equity: '1', positions: [] }, 1), null, 'no balance');
  assert.equal(LIVE.parse(null, 1), null);
});

test('read: cached for ttlMs, failures too; one call shared; waitMs gives up with null; only accounts that can hold positions', async () => {
  const o = LIVE._opts; const keep = Object.assign({}, o); let calls = 0; let mode = 'ok'; let now = 1000;
  o.now = () => now; o.ttlMs = 5000; o.waitMs = 50;
  o.call = async (m, p) => {
    calls++; assert.equal(m, 'GET'); assert.equal(p, '/v1/accounts/fs-FS-25K-1');
    if (mode === 'down') { const e = new Error('down'); e.code = 'NETWORK'; throw e; }
    if (mode === 'slow') await tick(200);
    return { data: { balance: '25000', equity: '24685', positions: [{ qty: '0.05', unrealizedPnl: '-315' }] } };
  };
  const ta = { id: 901, engine: 'pte', status: 'active', ext_id: 'fs-FS-25K-1', balance: '25000' };
  try {
    LIVE.reset();
    const [a, b] = await Promise.all([LIVE.read(ta), LIVE.read(ta)]); assert.equal(calls, 1, 'one call for two callers'); assert.equal(a.equity, 24685); assert.equal(b.positions, 1);
    await LIVE.read(ta); assert.equal(calls, 1, 'cached');
    now += 5001; mode = 'down'; assert.equal(await LIVE.read(ta), null); assert.equal(calls, 2);
    assert.equal(await LIVE.read(ta), null); assert.equal(calls, 2, 'a failure is remembered for ttlMs');
    now += 5001; mode = 'slow'; const t0 = Date.now(); assert.equal(await LIVE.read(ta), null, 'gave up after waitMs'); assert.ok(Date.now() - t0 < 180);
    await tick(250); assert.equal((await LIVE.read(ta)).equity, 24685, 'the slow answer filled the cache');
    for (const st of ['passed', 'breached', 'closed', 'provisioning']) assert.equal(await LIVE.read(Object.assign({}, ta, { status: st })), null, st);
    assert.equal(await LIVE.read(Object.assign({}, ta, { engine: 'fs' })), null);
    assert.equal(await LIVE.read(Object.assign({}, ta, { id: 902, ext_id: '../x' })), null, 'a bad engine id is never sent');
    const m = await LIVE.many([ta, Object.assign({}, ta, { id: 903, status: 'breached' })]); assert.deepEqual(Object.keys(m), ['901']);
    // view: the dashboard's numbers
    assert.deepEqual(LIVE.view(ta, m), { eq: 24685, live: true, open: true, unknown: false });
    assert.deepEqual(LIVE.view(ta, {}), { eq: 25000, live: false, open: false, unknown: true }, 'not read -> unknown, never live room');
    assert.deepEqual(LIVE.view(ta, undefined), { eq: 25000, live: false, open: false, unknown: true }, 'a caller that did not read -> unknown');
    assert.equal(LIVE.view(Object.assign({}, ta, { status: 'passed' }), {}), null, 'a passed account uses its closed balance');
  } finally { Object.assign(o, keep); LIVE.reset(); }
});

// the stream-fed cache, remarking, batching, the sweep and our own budget (gap report row I); a stand-in engine, no network
function engineStub(accts) {
  const calls = [];
  const view = (a) => Object.assign({ balance: '25000', equity: '25000', positions: [], status: 'ACTIVE', tradingMode: { operator: 'OPEN', platform: 'OPEN' }, lastSequence: 10 }, a);
  const call = async (m, p, o) => {
    calls.push([p, o && o.query ? Object.assign({}, o.query) : null, o && o.prio]);
    if (p === '/v1/accounts') {
      const q = o.query || {}; let L = Object.values(accts).filter((a) => (!q.traderId || a.traderId === q.traderId) && (!q.status || (a.status || 'ACTIVE') === q.status)).sort((x, y) => (x.accountId < y.accountId ? -1 : 1));
      if (q.after) L = L.filter((a) => a.accountId > q.after);
      return { data: L.slice(0, q.limit || 100).map(view) };
    }
    const id = decodeURIComponent(p.split('/').pop()); return { data: view(accts[id]) };
  };
  return { calls, call };
}
const TA = (n, uid, x) => Object.assign({ id: 1000 + n, user_id: uid, engine: 'pte', status: 'active', ext_id: 'fs-S-' + n, balance: '25000' }, x);
function withOpts(o2, fn) { const o = LIVE._opts; const keep = Object.assign({}, o); Object.assign(o, { ttlMs: 5000, maxAgeMs: 60000, openMaxAgeMs: 30000, rps: 5, burst: 5, slotWaitMs: 2500, sweepMin: 8, sweepEveryMs: 5000, pageLimit: 500 }, o2); LIVE.reset(); return Promise.resolve().then(fn).finally(() => { Object.assign(o, keep); LIVE.reset(); }); }

test('stream-fed cache: a flat account stays read while its subscription holds and nothing newer came; then one read again', async () => {
  let now = 1000; const live = { 'fs-S-1': 'c1:1' };
  const E = engineStub({ 'fs-S-1': { accountId: 'fs-S-1', traderId: 'u7', lastSequence: 10 } });
  await withOpts({ now: () => now, call: E.call, streamLive: (x) => live[x] || null, waitMs: 500, batchMs: 1 }, async () => {
    const ta = TA(1, 7);
    assert.equal((await LIVE.read(ta)).equity, 25000); assert.equal(E.calls.length, 1);
    now += 50000; assert.equal((await LIVE.read(ta)).equity, 25000); assert.equal(E.calls.length, 1, '50 s later: the stream says nothing changed');
    LIVE.onStream({ accountId: 'fs-S-1', sequence: 10, type: 'FILLED' }); await LIVE.read(ta); assert.equal(E.calls.length, 1, 'an event we already had');
    LIVE.onStream({ accountId: 'fs-S-1', sequence: 11, type: 'FILLED' }); await LIVE.read(ta); assert.equal(E.calls.length, 2, 'a newer event: read again');
    now += 1000; await LIVE.read(ta); assert.equal(E.calls.length, 2, 'that read is within ttl');
    now += 10000; await LIVE.read(ta); assert.equal(E.calls.length, 3, 'its lastSequence (10) is behind the stream (11): ttl only');
    const st = LIVE.stats(); assert.deepEqual([st.stream, st.single], [2, 3], 'two reads from the stream-fed cache, three engine reads');
    live['fs-S-1'] = 'c1:1'; E.calls.length = 0;
    LIVE.reset(); await LIVE.read(ta); now += 10000;
    live['fs-S-1'] = 'c4:2'; await LIVE.read(ta); assert.equal(E.calls.length, 2, 'a new connection: events may have been missed');
    now += 10000; LIVE.onStream({ accountId: '', sequence: 0, type: 'TRADING_MODE_SET' }); await LIVE.read(ta); assert.equal(E.calls.length, 3, 'a general trading control');
    now += 10000; live['fs-S-1'] = null; await LIVE.read(ta); assert.equal(E.calls.length, 4, 'not on the stream: ttl');
    now += 61000; live['fs-S-1'] = 'c4:2'; await LIVE.read(ta); now += 1; E.calls.length = 0; now += 60001; await LIVE.read(ta); assert.equal(E.calls.length, 1, 'never older than maxAgeMs');
  });
});

test('open positions: moved to the current engine mark between reads; no fresh mark -> ttl; openMaxAgeMs', async () => {
  let now = 1000; let mark = 60000;
  const E = engineStub({ 'fs-S-2': { accountId: 'fs-S-2', traderId: 'u8', balance: '25000', equity: '24900', unrealizedPnl: '-100', positions: [{ instrumentId: 'BTCUSDT-PERP', qty: '0.1', entryPrice: '61000', markPrice: '60000', unrealizedPnl: '-100' }] } });
  await withOpts({ now: () => now, call: E.call, streamLive: () => 'c1:1', markOf: (pid) => (pid === 'BTCUSDT-PERP' ? mark : null), waitMs: 500, batchMs: 1 }, async () => {
    const ta = TA(2, 8);
    assert.equal((await LIVE.read(ta)).equity, 24900);
    now += 10000; mark = 60500; let v = await LIVE.read(ta); assert.equal(E.calls.length, 1); assert.equal(v.equity, 24950); assert.equal(v.upnl, -50); assert.equal(v.balance, 25000);
    mark = null; now += 1000; v = await LIVE.read(ta); assert.equal(E.calls.length, 2, 'no fresh mark: never guessed, read again');
    mark = 60000; now += 31000; await LIVE.read(ta); assert.equal(E.calls.length, 3, 'past openMaxAgeMs');
  });
});

test('batched: two accounts of one trader in one list read; one account alone by id; an account the list missed read on its own', async () => {
  const E = engineStub({ 'fs-S-3': { accountId: 'fs-S-3', traderId: 'u9' }, 'fs-S-4': { accountId: 'fs-S-4', traderId: 'u9', equity: '24000' }, 'fs-S-5': { accountId: 'fs-S-5', traderId: 'u10' } });
  await withOpts({ call: E.call, streamLive: () => null, waitMs: 500, batchMs: 5 }, async () => {
    const m = await LIVE.many([TA(3, 9), TA(4, 9), TA(5, 10), TA(6, 9, { ext_id: 'fs-S-6' })]);
    assert.equal(m[1004].equity, 24000); assert.equal(m[1005].equity, 25000);
    const paths = E.calls.map((c) => c[0] + (c[1] && c[1].traderId ? '?traderId=' + c[1].traderId : ''));
    assert.deepEqual(paths.sort(), ['/v1/accounts/fs-S-5', '/v1/accounts/fs-S-6', '/v1/accounts?traderId=u9'].sort(), 'fs-S-6 is not in u9 list: read by id');
    assert.ok(E.calls.every((c) => c[2] === 'market'), 'a viewer read: market priority, after trading and account work');
  });
});

test('sweep: many traders waiting at once -> every ACTIVE and PAYOUT_REVIEW account in pages; at most once per sweepEveryMs', async () => {
  const A = {}; const tas = [];
  for (let i = 0; i < 30; i++) { A['fs-W-' + String(i).padStart(2, '0')] = { accountId: 'fs-W-' + String(i).padStart(2, '0'), traderId: 'u' + (100 + i), status: i === 29 ? 'PAYOUT_REVIEW' : 'ACTIVE' }; tas.push(TA(100 + i, 100 + i, { ext_id: 'fs-W-' + String(i).padStart(2, '0') })); }
  const E = engineStub(A);
  await withOpts({ call: E.call, streamLive: () => null, waitMs: 1000, batchMs: 5, pageLimit: 10, sweepMin: 8, ttlMs: 0 }, async () => {
    const m = await LIVE.many(tas);
    assert.equal(Object.values(m).filter((v) => v && v.equity === 25000).length, 30);
    assert.deepEqual(E.calls.map((c) => c[1] && c[1].status), ['ACTIVE', 'ACTIVE', 'ACTIVE', 'PAYOUT_REVIEW'], '29 active in pages of 10, then the one under review');
    assert.equal(LIVE.stats().sweeps, 1);
    E.calls.length = 0; await LIVE.many(tas);
    assert.equal(LIVE.stats().sweeps, 1, 'not again within sweepEveryMs'); assert.ok(E.calls.length <= 30 && E.calls.every((c) => !c[1] || !c[1].status));
  });
});

test('our budget: reads past rps wait their turn; one that waits over slotWaitMs answers null and is not remembered as a failure', async () => {
  const A = {}; for (let i = 0; i < 6; i++) A['fs-B-' + i] = { accountId: 'fs-B-' + i, traderId: 'u' + (200 + i) };
  const E = engineStub(A);
  await withOpts({ call: E.call, streamLive: () => null, waitMs: 2000, batchMs: 1, rps: 5, burst: 2, slotWaitMs: 300, sweepMin: 100, ttlMs: 0 }, async () => {
    const t0 = Date.now(); const m = await LIVE.many(Object.keys(A).map((x, i) => TA(200 + i, 200 + i, { ext_id: x })));
    const got = Object.values(m).filter(Boolean).length;
    assert.equal(got, 3, 'burst 2, then one more within 300 ms at 5 a second'); assert.equal(E.calls.length, 3); assert.equal(LIVE.stats().shed, 3);
    assert.ok(Date.now() - t0 < 1500);
    assert.equal(LIVE._cache.size, 3, 'the shed reads left nothing behind');
  });
});

test('effective: the engine wins while our copy is active, as SkyX (tradeapi.effective); ours wins otherwise', () => {
  const ta = { engine: 'pte', status: 'active', closed_reason: null, pay_lock: null };
  const v = (status, reason, mode) => ({ equity: 1, status, reason: reason || '', mode: mode || { operator: 'OPEN', platform: 'OPEN' } });
  const E = (t, r) => { const x = LIVE.effective(t, r); return [x.status, x.closed_reason, x.halt, x.engine]; };
  assert.deepEqual(E(ta, v('ACTIVE')), ['active', null, false, false]);
  assert.deepEqual(E(ta, v('FAILED', 'DAILY_LOSS')), ['breached', 'Daily loss limit', false, true]);
  assert.deepEqual(E(ta, v('FAILED', 'MAX_DRAWDOWN')), ['breached', 'Max loss', false, true]);
  assert.deepEqual(E(ta, v('FAILED', 'SOMETHING')), ['breached', 'a trading rule', false, true]);
  assert.deepEqual(E(ta, v('PASSED')), ['passed', null, false, true]);
  assert.deepEqual(E(ta, v('CLOSED', 'staff')), ['closed', null, false, true]);
  assert.deepEqual(E(ta, v('PAYOUT_REVIEW')), ['paused', 'a payout is being reviewed', false, true]);
  assert.deepEqual(E(Object.assign({}, ta, { pay_lock: 'PO-1' }), v('PAYOUT_REVIEW')), ['active', null, false, false], 'our payout lock keeps its own message');
  assert.deepEqual(E(ta, v('ACTIVE', '', { operator: 'HALT', platform: 'OPEN' })), ['paused', 'trading is halted', true, true]);
  assert.deepEqual(E(ta, v('ACTIVE', '', { operator: 'OPEN', platform: 'CLOSE_ONLY' })), ['paused', 'close-only mode', false, true]);
  assert.deepEqual(E(Object.assign({}, ta, { pay_lock: 'PO-1' }), v('ACTIVE', '', { operator: 'OPEN', platform: 'CLOSE_ONLY' })), ['active', null, false, false]);
  assert.deepEqual(E(Object.assign({}, ta, { pay_lock: 'PO-1' }), v('ACTIVE', '', { operator: 'HALT', platform: 'CLOSE_ONLY' })), ['paused', 'trading is halted', true, true], 'only a halt is stronger than a payout lock');
  assert.deepEqual(E(Object.assign({}, ta, { status: 'paused', closed_reason: 'Paused by FundedSky' }), v('FAILED')), ['paused', 'Paused by FundedSky', false, false], 'ours wins when it is not active');
  assert.deepEqual(E(Object.assign({}, ta, { status: 'paused' }), v('ACTIVE', '', { operator: 'HALT', platform: 'OPEN' })), ['paused', null, true, false]);
  assert.deepEqual(E(ta, null), ['active', null, false, false], 'not read: ours stands');
  assert.deepEqual(E(ta, { opening: 'setup' }), ['active', null, false, false], 'an opening marker is not an engine read');
  assert.deepEqual(E(Object.assign({}, ta, { engine: 'fs' }), v('FAILED')), ['active', null, false, false], 'our engine: never');
});

test('openingOf: queued or pending -> opening; refused, stuck past ALERT_AT tries or no request -> setup', async () => {
  const o = LIVE._opts; const keep = Object.assign({}, o); let q = null;
  o.db = () => ({ all: async (sql, args) => { q = args[0]; return [{ acct_id: '1', status: 'queued', tries: 0 }, { acct_id: '2', status: 'pending', tries: 3 }, { acct_id: '3', status: 'failed', tries: 1 }, { acct_id: '4', status: 'queued', tries: 10 }]; } });
  o.alertAt = () => 10;
  try {
    const T = (id, x) => Object.assign({ id, engine: 'pte', status: 'provisioning' }, x);
    const r = await LIVE.openingOf([T(1), T(2), T(3), T(4), T(5), T(6, { status: 'active' }), T(7, { engine: 'fs' })]);
    assert.deepEqual(q, [1, 2, 3, 4, 5], 'only engine accounts being opened are looked up');
    assert.deepEqual(r, { 1: { opening: 'opening' }, 2: { opening: 'opening' }, 3: { opening: 'setup' }, 4: { opening: 'setup' }, 5: { opening: 'setup' } });
    q = null; assert.deepEqual(await LIVE.openingOf([T(6, { status: 'active' })]), {}); assert.equal(q, null, 'no query when nothing is being opened');
  } finally { Object.assign(o, keep); }
});

// trader.perpsLive on a snapshot (no database): the figures the cards, the account page and /api/trader/live show
test('perpsLive: opening has no room; a stale day start hides the daily figures; the engine day start and line win when sent', () => {
  const TR = require('../../server/trader'); const R0 = require('../../server/rules');
  const S = { v: 1, mode: 'perps', kind: 'eval', start: 25000, target: 2000, dll: 1000, maxLoss: 2000, ddType: 'static', lines: { max: 23000, target: 27000 } };
  const today = R0.utcMidnight(new Date()); const yday = R0.utcMidnight(new Date(), -1);
  const base = { id: 77, engine: 'pte', status: 'active', ext_id: 'fs-X', balance: '25000', rules: S, day_start_equity: '25000', day_start_at: today.toISOString() };
  const read = (x) => ({ 77: Object.assign({ equity: 24800, balance: 25000, upnl: -200, positions: 1, at: 1, status: 'ACTIVE', reason: '', mode: { operator: 'OPEN', platform: 'OPEN' }, sod: null, floor: null }, x) });
  // live and fresh
  let v = TR.perpsLive(null, {}, base, [], read());
  assert.equal(v.state, null); assert.equal(v.dayStale, false); assert.equal(v.floorSrc, 'calculated'); assert.equal(v.eff.status, 'active');
  assert.deepEqual(v.ck.left, { daily: 800, max: 1800, target: 2200 }); assert.equal(v.used, 200);
  // the engine's own day start and max loss line, once it sends them
  v = TR.perpsLive(null, {}, Object.assign({}, base, { day_start_at: yday.toISOString() }), [], read({ sod: 25300, floor: 23100 }));
  assert.equal(v.dayStale, false, 'the engine day start is never stale'); assert.equal(v.dse, 25300); assert.equal(v.ck.left.daily, 24800 - 24300);
  assert.equal(v.floorSrc, 'engine'); assert.equal(v.ck.lines.max, 23100); assert.equal(v.ck.left.max, 1700);
  // v1: the engine's daily line wins over base - dll (here they differ by $50 on purpose); the stored snapshot is never changed
  v = TR.perpsLive(null, {}, base, [], read({ sod: 25300, floor: 23100, daily: 24350 }));
  assert.equal(v.ck.lines.daily, 24350); assert.equal(v.ck.left.daily, 450); assert.equal(base.rules.lines.daily, undefined, 'not written into the snapshot');
  // a plan without a daily limit never shows one, even if the engine sends a line
  v = TR.perpsLive(null, {}, Object.assign({}, base, { rules: Object.assign({}, S, { dll: 0 }) }), [], read({ sod: 25300, floor: 23100, daily: 24350 })); assert.equal(v.ck.lines.daily, null);
  // no read, but ingest kept the engine's line from the journal (rules.risk): engine; a line of ours that differs: calculated
  v = TR.perpsLive(null, {}, Object.assign({}, base, { rules: Object.assign({}, S, { lines: { max: 23050, target: 27000 }, risk: { seq: 9, max: 23050 } }) }), [], read());
  assert.equal(v.floorSrc, 'engine'); assert.equal(v.ck.lines.max, 23050);
  v = TR.perpsLive(null, {}, Object.assign({}, base, { rules: Object.assign({}, S, { risk: { seq: 9, max: null } }) }), [], read()); assert.equal(v.floorSrc, 'calculated');
  // yesterday's base, no engine day start: Updating
  for (const at of [yday.toISOString(), null, new Date(today.getTime() - 1).toISOString()]) {
    v = TR.perpsLive(null, {}, Object.assign({}, base, { day_start_at: at }), [], read());
    assert.equal(v.dayStale, true, 'stale: ' + at); assert.equal(v.ck.left.daily, null); assert.equal(v.used, 0); assert.equal(v.ck.left.max, 1800, 'max loss room still shown');
  }
  // a passed or breached account is not judged for today's loss
  v = TR.perpsLive(null, {}, Object.assign({}, base, { status: 'passed', day_start_at: yday.toISOString() }), [], {}); assert.equal(v.dayStale, false);
  // our engine never: fs accounts keep their own day
  v = TR.perpsLive(null, {}, Object.assign({}, base, { engine: 'fs', day_start_at: yday.toISOString() }), [], undefined); assert.equal(v.dayStale, false); assert.equal(v.floorSrc, null);
  // the engine says FAILED before the journal brought it: shown as breached
  v = TR.perpsLive(null, {}, base, [], read({ status: 'FAILED', reason: 'MAX_DRAWDOWN' })); assert.equal(v.eff.status, 'breached'); assert.equal(v.eff.closed_reason, 'Max loss');
  // being opened: no room, no target progress, nothing used
  for (const st of ['opening', 'setup']) {
    v = TR.perpsLive(null, {}, Object.assign({}, base, { status: 'provisioning', day_start_at: null }), [], { 77: { opening: st } });
    assert.equal(v.state, st); assert.deepEqual(v.ck.left, { daily: null, max: null, target: null }); assert.equal(v.used, 0); assert.equal(v.dayStale, false); assert.equal(v.tight, false);
  }
  v = TR.perpsLive(null, {}, Object.assign({}, base, { status: 'provisioning' }), [], undefined); assert.equal(v.state, 'opening', 'a caller that did not look: opening');
});

// ---------- against the fake engine ----------
let db, core, R, B, trader, PV, C, PW, FAKE; const USERS = []; const FSIDS = []; const ORDERS = [];
const PLAT = { role: 'platform', subject: 'fs-backend' };
test.before(async () => {
  if (!DB_OK) return;
  db = require('../../server/db'); core = require('../../server/core'); R = require('../../server/rules'); B = require('../../server/trade/bridge');
  trader = require('../../server/trader'); PV = require('../../server/pte/provision'); C = require('../../server/pte/client'); PW = require('../../server/perpsw');
  FAKE = await require(path.join(__dirname, '..', 'dev', 'pte-fake', 'server')).start({ port: 0, delayMs: 0, walk: 0 });
  process.env.PTE_BASE = String(FAKE.url).replace(/\/+$/, '');
  // the fake's documented test pair (tools/dev/pte-fake/README.md); never a real credential
  C.setCredentials(async () => ({ apiKey: 'pte_test_key', apiSecret: 'pte_test_secret', gatewayUrl: '' }));
  C.configure({ log: () => {}, retryBaseMs: 1, timeoutMs: 1500, attempts: 1 });
  LIVE._opts.waitMs = 2000; LIVE._opts.ttlMs = 0; LIVE.reset();
});
test.after(async () => {
  if (!DB_OK) return;
  await B.drain().catch(() => {});
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE fs_account = ANY($1)', [FSIDS])).map((x) => x.id);
  for (const t of ['trade_fills', 'trade_days', 'trade_events', 'trade_positions', 'trade_orders']) await db.q(`DELETE FROM ${t} WHERE acct_id = ANY($1::bigint[])`, [tids]).catch(() => {});
  await db.q('DELETE FROM trade_accounts WHERE id = ANY($1::bigint[])', [tids]).catch(() => {});
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [FSIDS]).catch(() => {});
  await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]).catch(() => {});
  await db.q('DELETE FROM orders WHERE id = ANY($1)', [ORDERS]).catch(() => {});
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]).catch(() => {});
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]).catch(() => {});
  await FAKE.stop(); await db.pool.end().catch(() => {});
});

T2('an engine evaluation with an open position at a loss: dashboard, Back Office and the engine agree; engine down -> not live', async () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role,verified,status) VALUES($1,$2,'x','PTE Live','trader',true,'active') RETURNING *", ['T-PL' + tag, 'ptelive-' + tag + '@qa.fundedsky.test']); USERS.push(u.id);
  const od = await db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,total,status,paid_at) VALUES($1,$2,'evaluation',$3,219,219,'paid',now()) RETURNING id", ['FS-ORD-PL' + tag.toUpperCase(), u.id, JSON.stringify([{ plan: 'classic', size: 25000, qty: 1, unit: 219, addons: [] }])]); ORDERS.push(od.id);
  const id = await db.tx((c) => core.createAccount(c, { userId: u.id, plan: 'classic', size: 25000, orderId: od.id, platform: 'FundedSky Trade', addons: [] })); FSIDS.push(id);
  const a = await db.one('SELECT * FROM accounts WHERE id=$1', [id]); let ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]);
  assert.equal(R.isPerps(await core.catalog(), a), true);
  // moved to the fake engine as provisioning would open it
  // the worker runs the thin-market screen before its first POST (provision.js sendOne); so does a test that posts the body itself
  const rq = await PV.requestFor(db, a, ta.rules); rq.body = (await PV.resolveBody(rq.body)).body; await C.call('POST', '/v1/accounts', { as: PLAT, body: rq.body, read: false });
  await db.q("UPDATE trade_accounts SET engine='pte', ext_id=$2, status='active' WHERE id=$1", [ta.id, rq.body.accountId]); await db.q("UPDATE accounts SET engine='pte' WHERE id=$1", [id]);
  ta = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [ta.id]);
  const ext = rq.body.accountId;
  await C.call('POST', `/v1/accounts/${ext}/orders`, { as: PLAT, body: { clientOrderId: 'qalive' + tag, instrumentId: 'BTCUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.05' }, read: false });
  const px = Number((await C.call('GET', `/v1/accounts/${ext}`, { as: PLAT })).data.positions[0].entryPrice || 0) || null;
  await fetch(FAKE.url + '/_fake/mark', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ instrumentId: 'BTCUSDT-PERP', price: (px || 65000) - 6000 }) });
  const eng = (await C.call('GET', `/v1/accounts/${ext}`, { as: PLAT })).data; const eEq = Number(eng.equity); const bal = Number(eng.balance);
  assert.ok(bal - eEq > 250, `the engine shows an open loss (${bal} -> ${eEq})`);
  assert.equal((await db.one('SELECT count(*)::int n FROM trade_positions WHERE acct_id=$1', [ta.id])).n, 0, 'no trade_positions rows for an engine account');
  const S = ta.rules; const dse = Number(ta.day_start_equity); const ml = Number(S.maxLoss); const dll = Number(S.dll);
  const r2 = (x) => Math.round(x * 100) / 100;

  // trader dashboard (trader.boot)
  const boot = await trader.boot(u, null, 'app.fundedsky.localhost');
  const x = boot.ACC.concat(boot.HIST || []).find((y) => y.id === id); assert.ok(x && x.perps, 'perps view');
  assert.equal(x.perps.eq, r2(eEq)); assert.equal(x.perps.live, true); assert.equal(x.perps.unknown, false);
  assert.equal(x.perps.left.max, r2(eEq - (Number(S.start) - ml)), 'Max Loss Room from the engine equity');
  assert.equal(x.perps.left.daily, r2(eEq - (dse - dll)), 'Daily Loss Left from the engine equity');
  assert.ok(x.perps.left.max < r2(bal - (Number(S.start) - ml)), 'less room than the closed balance would show');
  assert.equal(x.dllUsed, r2(dse - eEq));

  // Back Office: the same view and the engine card
  const ev = await PW.engineView(id); assert.equal(r2(ev.equity), r2(eEq)); assert.equal(ev.positions, 1); assert.equal(ev.stale, false);
  const plive = await LIVE.many([ta]);
  const bo = trader.acctView(await core.catalog(), a, { tas: { [id]: ta }, tpos: {}, plive, pays: [], ordById: {}, cbOrders: [], accts: [a], compsAll: [], today: '', dd: [], trs: [] });
  assert.deepEqual(bo.perps.left, x.perps.left); assert.equal(bo.perps.eq, x.perps.eq);
  // a caller that did not read the engine gets unknown, not the balance's room
  const nr = trader.acctView(await core.catalog(), a, { tas: { [id]: ta }, tpos: {}, pays: [], ordById: {}, cbOrders: [], accts: [a], compsAll: [], today: '', dd: [], trs: [] });
  assert.equal(nr.perps.unknown, true); assert.equal(nr.perps.left.max, null); assert.equal(nr.perps.left.daily, null);

  // engine down: not live, no room shown (never the balance's), Back Office equity unknown
  await FAKE.stop(); LIVE.reset();
  try {
    const b2 = await trader.boot(u, null, 'app.fundedsky.localhost'); const y = b2.ACC.find((z) => z.id === id);
    assert.equal(y.perps.unknown, true); assert.equal(y.perps.live, false); assert.equal(y.perps.left.max, null); assert.equal(y.perps.left.daily, null);
    const e2 = await PW.engineView(id); assert.equal(e2.equity, null); assert.equal(e2.stale, true); assert.equal(e2.positions, null);
  } finally { FAKE = await require(path.join(__dirname, '..', 'dev', 'pte-fake', 'server')).start({ port: 0, delayMs: 0, walk: 0 }); }
});

// Engine accounts on the dashboard, every state, through trader.boot (cards and account page), trader.live (the 2 s refresh) and the
// Back Office view (trader.acctView): Opening, Setup Problem, a stale day start, the engine's status winning, the snapshot's target.
T2('engine account states: Opening, Setup Problem, daily Updating, engine status wins, target from the snapshot', async () => {
  process.env.PTE_BASE = String(FAKE.url).replace(/\/+$/, ''); LIVE.reset(); // the test before restarts the fake on a new port
  const tag = crypto.randomBytes(4).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role,verified,status) VALUES($1,$2,'x','PTE States','trader',true,'active') RETURNING *", ['T-PS' + tag, 'ptestates-' + tag + '@qa.fundedsky.test']); USERS.push(u.id);
  const od = await db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,total,status,paid_at) VALUES($1,$2,'evaluation',$3,219,219,'paid',now()) RETURNING id", ['FS-ORD-PS' + tag.toUpperCase(), u.id, JSON.stringify([{ plan: 'classic', size: 25000, qty: 1, unit: 219, addons: [] }])]); ORDERS.push(od.id);
  const id = await db.tx((c) => core.createAccount(c, { userId: u.id, plan: 'classic', size: 25000, orderId: od.id, platform: 'FundedSky Trade', addons: [] })); FSIDS.push(id);
  const a = await db.one('SELECT * FROM accounts WHERE id=$1', [id]); let ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]);
  const rq = await PV.requestFor(db, a, ta.rules); rq.body = (await PV.resolveBody(rq.body)).body; const ext = rq.body.accountId;
  // the snapshot's target differs from the catalog's on purpose: the dashboard must follow the snapshot
  const S = Object.assign({}, ta.rules, { lines: Object.assign({}, ta.rules.lines, { target: Number(ta.rules.start) + 1234 }) });
  await db.q("UPDATE trade_accounts SET engine='pte', ext_id=$2, status='provisioning', rules=$3, day_start_at=NULL WHERE id=$1", [ta.id, ext, JSON.stringify(S)]); await db.q("UPDATE accounts SET engine='pte' WHERE id=$1", [id]);
  await db.q("INSERT INTO pte_provision(acct_id,ext_id,body,status,tries) VALUES($1,$2,$3,'queued',0)", [ta.id, ext, JSON.stringify(rq.body)]);
  const cat = await core.catalog();
  const card = async () => (await trader.boot(u, null, 'app.fundedsky.localhost')).ACC.find((y) => y.id === id);
  const liveOf = async () => (await trader.live(u)).accounts.find((y) => y.id === id);
  const bo = async () => { const t = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [ta.id]); const a2 = await db.one('SELECT * FROM accounts WHERE id=$1', [id]); return trader.acctView(cat, a2, { tas: { [id]: t }, tpos: {}, plive: await LIVE.many([t]), pays: [], ordById: {}, cbOrders: [], accts: [a2], compsAll: [], today: '', dd: [], trs: [] }); };

  // 1. Opening: no room, no progress, no SkyX link with an account in it
  let x = await card();
  assert.equal(x.status, 'Opening'); assert.equal(x.st, 'sk'); assert.equal(x.perps.state, 'opening'); assert.equal(x.perps.tstatus, 'provisioning'); assert.equal(x.perps.tname, 'Opening');
  assert.deepEqual(x.perps.left, { daily: null, max: null, target: null }); assert.equal(x.dllUsed, 0); assert.ok(!/\?acct=/.test(x.perps.url), 'no Open In SkyX link');
  assert.match(x.perps.reason, /being opened/);
  let lv = await liveOf(); assert.equal(lv.tstatus, 'provisioning'); assert.equal(lv.state, 'opening'); assert.deepEqual(lv.left, x.perps.left);
  assert.equal((await bo()).perps.state, 'opening', 'Back Office sees the same state');
  // 2. Setup Problem: refused, or stuck past ALERT_AT tries
  await db.q("UPDATE pte_provision SET status='failed', last_error='422 test' WHERE acct_id=$1", [ta.id]);
  x = await card(); assert.equal(x.status, 'Setup Problem'); assert.equal(x.st, 'no'); assert.equal(x.perps.state, 'setup'); assert.deepEqual(x.perps.left, { daily: null, max: null, target: null });
  assert.match(x.perps.reason, /Our team has been alerted/);
  await db.q("UPDATE pte_provision SET status='pending', tries=$2 WHERE acct_id=$1", [ta.id, PV.ALERT_AT]);
  x = await card(); assert.equal(x.perps.state, 'setup', 'stuck past the staff alert'); lv = await liveOf(); assert.equal(lv.state, 'setup');

  // 3. Opened on the engine, as provisioning does (activate: day start today). First as an older engine account whose risk is still
  //    null (our mirror: day start from ingest, our line from its config), then the v1 snapshot (step 6)
  await fetch(FAKE.url + '/_fake/risk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'null' }) });
  await C.call('POST', '/v1/accounts', { as: PLAT, body: rq.body, read: false });
  await PV.activate(ext, { via: 'create' });
  ta = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [ta.id]); assert.equal(ta.status, 'active');
  x = await card();
  assert.equal(x.perps.state, null); assert.equal(x.perps.tstatus, 'active'); assert.equal(x.perps.dayStale, false); assert.equal(x.perps.floorSrc, 'calculated');
  assert.notEqual(x.perps.left.daily, null); assert.notEqual(x.perps.left.max, null); assert.match(x.perps.url, /\?acct=T/);
  // the profit target from the snapshot, not the catalog; progress on the closed balance
  assert.equal(x.target, Number(S.start) + 1234); assert.equal(x.goal, 1234); assert.equal(x.perps.targetBasis, 'closed'); assert.equal(x.checks.target.need, 1234);
  assert.notEqual(R.rulesFor(cat, a).target, 1234, 'the catalog says something else');
  const b1 = await bo(); assert.equal(b1.target, x.target); assert.equal(b1.perps.floorSrc, 'calculated');

  // 4. No day roll for today yet: the daily figures are Updating, max loss room stays
  await db.q("UPDATE trade_accounts SET day_start_at=$2 WHERE id=$1", [ta.id, R.utcMidnight(new Date(), -1)]);
  x = await card(); assert.equal(x.perps.dayStale, true); assert.equal(x.perps.left.daily, null); assert.equal(x.dllUsed, 0); assert.notEqual(x.perps.left.max, null);
  lv = await liveOf(); assert.equal(lv.dayStale, true); assert.equal(lv.left.daily, null); assert.equal(lv.dllUsed, 0);
  assert.equal((await bo()).perps.dayStale, true);
  await db.q("UPDATE trade_accounts SET day_start_at=$2 WHERE id=$1", [ta.id, R.utcMidnight(new Date())]);
  x = await card(); assert.equal(x.perps.dayStale, false); assert.notEqual(x.perps.left.daily, null);

  // 6. v1 snapshot on the read: the engine's line and day base win; yesterday's mirrored day start no longer hides Daily Loss Left
  await fetch(FAKE.url + '/_fake/risk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'v1' }) }); LIVE.reset();
  await db.q("UPDATE trade_accounts SET day_start_at=$2, day_start_equity=1 WHERE id=$1", [ta.id, R.utcMidnight(new Date(), -1)]);
  const er = (await C.call('GET', `/v1/accounts/${ext}`, { as: PLAT })).data.risk; assert.ok(er && er.maxLossLevel, 'the fake sends risk');
  x = await card(); assert.equal(x.perps.floorSrc, 'engine'); assert.equal(x.perps.dayStale, false); assert.equal(x.perps.dayStart, Number(er.dailyLossBase), 'not our stale 1');
  assert.equal(x.perps.lines.max, Number(er.maxLossLevel)); assert.equal(x.perps.lines.daily, Number(er.dailyLossLevel));
  lv = await liveOf(); assert.equal(lv.dayStale, false); assert.deepEqual(lv.left, x.perps.left, 'the 2 s refresh agrees');
  const b6 = await bo(); assert.equal(b6.perps.floorSrc, 'engine'); assert.deepEqual(b6.perps.left, x.perps.left);
  const e6 = await PW.engineView(id); assert.equal(e6.floorSrc, 'engine'); assert.equal(e6.dayStartSrc, 'engine'); assert.equal(e6.lines.max, Number(er.maxLossLevel)); assert.equal(e6.lines.daily, Number(er.dailyLossLevel));
  assert.equal(e6.engineRisk.live, true); assert.equal(e6.engineRisk.state, 'OPEN'); assert.equal(e6.engineRisk.historyComplete, true);

  // 5. The engine closes it before our copy hears: the engine's status wins on the card, the refresh and Back Office
  await C.call('POST', `/v1/accounts/${ext}/close`, { as: PLAT, body: { reason: 'qa close' }, read: false });
  assert.equal((await db.one('SELECT status FROM trade_accounts WHERE id=$1', [ta.id])).status, 'active', 'our copy has not heard yet');
  x = await card(); assert.equal(x.perps.tstatus, 'closed'); assert.equal(x.perps.tname, 'Closed'); assert.equal(x.status, 'Closed'); assert.ok(!/\?acct=/.test(x.perps.url));
  lv = await liveOf(); assert.equal(lv.tstatus, 'closed', 'the refresh agrees, so the page does not reload in a loop');
  assert.equal((await bo()).perps.tstatus, 'closed');
});
