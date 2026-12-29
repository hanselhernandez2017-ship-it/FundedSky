#!/usr/bin/env node
// Trade 2's live figures between server states (web/trade2/src/engine/live/marks.js remark) against the server's own functions:
// our engine's summary() (server/trade/engine.js) and rules.perpsCheck() (server/rules.js), and the engine (PTE) accounts' remark()
// (server/pte/tradeapi.js). Longs, shorts, both at once (cross margin), resting limit orders (reserved margin), fees already taken
// from the balance, a stock market, rule figures and Risk Settings. No server or database:
//
//   node --test tools/qa/trade_live_marks.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { summary } = require('../../server/trade/engine');
const R = require('../../server/rules');

const load = () => import(pathToFileURL(path.join(__dirname, '../../web/trade2/src/engine/live/marks.js')).href);
const r2 = (x) => Math.round(x * 100) / 100;
// float sums in a different order: equal to a millionth of a dollar (every figure on screen has at most 2 decimals; prices 6)
const near = (a, b, what) => { if (a == null || b == null) return assert.equal(a, b, what); assert.ok(Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)), `${what}: ${a} vs ${b}`); };

const INS = { 'BTC-PERP': { id: 'BTC-PERP', cat: 'crypto', hlMaxLev: 40 }, 'ETH-PERP': { id: 'ETH-PERP', cat: 'crypto', hlMaxLev: 25 }, 'SOL-PERP': { id: 'SOL-PERP', cat: 'crypto', hlMaxLev: 3 }, 'XYZ-AAPL-PERP': { id: 'XYZ-AAPL-PERP', cat: 'stocks', hlMaxLev: 10 } };
const inst = (id) => INS[id];
const quotes = (m) => (id) => (m[id] != null ? { mark: m[id], mid: m[id] } : null);
const SNAP = { mode: 'perps', kind: 'eval', start: 10000, dll: 300, maxLoss: 500, target: 800, ddType: 'static', lines: { max: 9500, target: 10800 } };

// the account state as server/trade/engine.js state() builds it for a prop account (sum, acct.rules via rulesView, lines, left, personal)
function serverState(acct, P, O, marks, dse, personal) {
  const s = summary(acct, P, O, quotes(marks), inst);
  const k = R.perpsCheck(SNAP, { equity: s.equity, dayStartEquity: dse, open: P.length > 0, status: 'active' });
  const used = (lim, left) => (lim != null && left != null ? r2(Math.max(0, lim - left)) : null);
  const rules = { start: 10000, ddType: 'static',
    dailyLoss: { limit: 300, floor: k.lines.daily, left: k.left.daily, used: used(300, k.left.daily), base: dse, resetsAt: 1, action: 'breach' },
    maxLoss: { limit: 500, floor: k.lines.max, left: k.left.max, used: used(500, k.left.max), type: 'static', high: null, locked: null },
    profitTarget: { target: 800, line: k.lines.target, left: k.left.target, progress: r2(Math.max(0, Math.min(800, 800 - k.left.target))) } };
  // personal.js viewOf: today = equity - base, lossLeft = limit + today, profitLeft = lock - today
  const today = r2(s.equity - personal.base);
  const pv = Object.assign({ available: true }, personal, { today, lossLeft: personal.lossLimit != null ? r2(personal.lossLimit + today) : null, profitLeft: personal.profitLock != null ? r2(personal.profitLock - today) : null });
  return { acct: { id: 1, kind: 'eval', status: 'active', dayStartEquity: dse, lines: k.lines, left: k.left, rules, personal: pv }, sum: s, orders: [] };
}
function sameState(got, want) {
  for (const k of ['balance', 'upnl', 'equity', 'used', 'reserved', 'maint', 'free', 'notional', 'lev', 'health']) near(got.sum[k], want.sum[k], 'sum.' + k);
  assert.equal(got.sum.positions.length, want.sum.positions.length);
  got.sum.positions.forEach((p, i) => { const w = want.sum.positions[i]; assert.equal(p.market, w.market); for (const k of ['sz', 'entry', 'mark', 'lev', 'upnl', 'margin', 'notional', 'roe', 'maint', 'liqPx']) near(p[k], w[k], p.market + '.' + k); });
  for (const r of ['dailyLoss', 'maxLoss']) for (const k of ['floor', 'left', 'used']) assert.equal(got.acct.rules[r][k], want.acct.rules[r][k], r + '.' + k);
  for (const k of ['line', 'left', 'progress']) assert.equal(got.acct.rules.profitTarget[k], want.acct.rules.profitTarget[k], 'profitTarget.' + k);
  assert.deepEqual(got.acct.left, want.acct.left);
  for (const k of ['today', 'lossLeft', 'profitLeft']) assert.equal(got.acct.personal[k], want.acct.personal[k], 'personal.' + k);
}

const CASES = [
  { name: 'long', P: [{ market: 'BTC-PERP', sz: 0.05, entry_px: 92506, lev: 10 }], m0: { 'BTC-PERP': 92500 }, m1: { 'BTC-PERP': 92311.5 } },
  { name: 'short', P: [{ market: 'ETH-PERP', sz: -1.3, entry_px: 3127.1, lev: 5 }], m0: { 'ETH-PERP': 3127 }, m1: { 'ETH-PERP': 3141.37 } },
  { name: 'long and short together, cross margin, a resting limit and a stock', P: [{ market: 'BTC-PERP', sz: 0.02, entry_px: 90000, lev: 20 }, { market: 'SOL-PERP', sz: -40, entry_px: 190.25, lev: 3 }, { market: 'XYZ-AAPL-PERP', sz: 3, entry_px: 251.4, lev: 2 }],
    O: [{ type: 'limit', status: 'open', reduce_only: false, sz: '0.01', filled_sz: '0', px: '88000', lev: 20 }], m0: { 'BTC-PERP': 90100, 'SOL-PERP': 190.1, 'XYZ-AAPL-PERP': 251.9 }, m1: { 'BTC-PERP': 88850, 'SOL-PERP': 193.733, 'XYZ-AAPL-PERP': 249.05 } },
  { name: 'fees and a loss near the daily line', bal: 9884.316421, P: [{ market: 'BTC-PERP', sz: 0.3, entry_px: 92000, lev: 40 }], m0: { 'BTC-PERP': 91900 }, m1: { 'BTC-PERP': 91390.25 } },
  { name: 'only one of two markets moves', P: [{ market: 'BTC-PERP', sz: 0.01, entry_px: 90000, lev: 10 }, { market: 'ETH-PERP', sz: -2, entry_px: 3000, lev: 10 }], m0: { 'BTC-PERP': 90010, 'ETH-PERP': 2990 }, m1: { 'ETH-PERP': 3004.5 } }
];

for (const c of CASES) {
  test('our engine: ' + c.name, async () => {
    const { remark } = await load();
    const acct = { balance: c.bal || 9993.125256 }; const O = c.O || []; const dse = 9996.61; const personal = { base: 9996.61, lossLimit: 150, profitLock: 400 };
    const st0 = serverState(acct, c.P, O, c.m0, dse, personal);
    const m1 = Object.assign({}, c.m0, c.m1);
    const want = serverState(acct, c.P, O, m1, dse, personal);
    sameState(remark(st0, c.m1), want);
  });
}

test('nothing moved, a market not held, a bad mark: the same state back', async () => {
  const { remark } = await load();
  const st0 = serverState({ balance: 10000 }, CASES[0].P, [], CASES[0].m0, 10000, { base: 10000 });
  assert.equal(remark(st0, { 'BTC-PERP': 92500 }), st0);
  assert.equal(remark(st0, { 'ETH-PERP': 3000 }), st0);
  assert.equal(remark(st0, { 'BTC-PERP': 0 }), st0);
  assert.equal(remark(st0, { 'BTC-PERP': 'x' }), st0);
  const flat = Object.assign({}, st0, { sum: Object.assign({}, st0.sum, { positions: [] }) });
  assert.equal(remark(flat, { 'BTC-PERP': 1 }), flat);
});

test('a Practice account (no rules) moves its figures and leaves rules null', async () => {
  const { remark } = await load();
  const P = CASES[1].P; const s0 = summary({ balance: 50000 }, P, [], quotes(CASES[1].m0), inst);
  const st0 = { acct: { id: 2, kind: 'practice', rules: null, dayStartEquity: 50000, personal: { available: true, base: 50000, today: 0, lossLimit: null, profitLock: null } }, sum: s0, orders: [] };
  const got = remark(st0, CASES[1].m1); const want = summary({ balance: 50000 }, P, [], quotes(CASES[1].m1), inst);
  near(got.sum.equity, want.equity, 'equity'); near(got.sum.free, want.free, 'free'); near(got.sum.positions[0].liqPx, want.positions[0].liqPx, 'liq');
  assert.equal(got.acct.rules, null); assert.equal(got.acct.personal.today, r2(want.equity - 50000)); assert.equal(got.acct.personal.lossLeft, null);
});

test('engine (PTE) account: the same figures as server/pte/tradeapi.js remark()', async () => {
  const { remark } = await load();
  let marks = {};
  const T = require('../../server/pte/tradeapi').create({ market: () => ({ quote: (id) => (marks[id] != null ? { mark: marks[id] } : null) }) });
  // the engine's own state: equity differs from balance + P&L (its funding and fees), positions carry the engine's mmr
  const pos = [{ market: 'BTC-PERP', sz: 0.04, entry: 91000, mark: 91200, lev: 10, upnl: 8, margin: 364.8, notional: 3648, mmr: 0.0125, maint: 45.6, roe: 0.02193, realized: 0, funding: -1.2 },
    { market: 'ETH-PERP', sz: -1.5, entry: 3100, mark: 3090, lev: 5, upnl: 15, margin: 927, notional: 4635, mmr: 0.02, maint: 92.7, roe: 0.016181, realized: 0, funding: 0.4 }];
  const s0 = { balance: 9990, upnl: 23, equity: 10011.8, reserved: 120, used: 1291.8, maint: 138.3, free: 8600, notional: 8283, lev: 0.83, health: 0.98, positions: pos };
  const row = { id: 9, engine: 'pte', rules: SNAP, day_start_equity: 10020 };
  const k0 = R.perpsCheck(SNAP, { equity: s0.equity, dayStartEquity: 10020, open: true, status: 'active' });
  // the target of an engine account is on the closed balance (tradeapi.js rulesOut basis 'closed'): its left and progress do not move
  // with the marks; only equityLeft (what is left at today's prices) does
  const tLeft = r2(k0.lines.target - s0.balance); const L0 = Object.assign({}, k0.left, { target: tLeft });
  const st0 = { acct: { id: 9, engine: 'pte', lines: k0.lines, left: L0, rules: { dailyLoss: { limit: 300, floor: k0.lines.daily, left: k0.left.daily }, maxLoss: { limit: 500, floor: k0.lines.max, left: k0.left.max }, profitTarget: { target: 800, line: k0.lines.target, left: tLeft, progress: Math.max(0, r2(800 - tLeft)), basis: 'closed', equityLeft: r2(k0.lines.target - s0.equity) } } }, sum: s0, orders: [] };
  for (const m1 of [{ 'BTC-PERP': 90655.5 }, { 'ETH-PERP': 3188.25 }, { 'BTC-PERP': 93001, 'ETH-PERP': 3001.75 }]) {
    marks = Object.assign({ 'BTC-PERP': 91200, 'ETH-PERP': 3090 }, m1);
    const want = T.remark(row, st0); const got = remark(st0, m1);
    for (const k of ['upnl', 'equity', 'used', 'reserved', 'maint', 'free', 'notional', 'lev', 'health']) near(got.sum[k], want.sum[k], 'sum.' + k);
    got.sum.positions.forEach((p, i) => { for (const k of ['mark', 'upnl', 'margin', 'notional', 'roe', 'maint', 'liqPx']) near(p[k], want.sum.positions[i][k], p.market + '.' + k); });
    assert.deepEqual(got.acct.left, want.acct.left);
    for (const r of ['dailyLoss', 'maxLoss']) for (const k of ['floor', 'left', 'used']) assert.equal(got.acct.rules[r][k], want.acct.rules[r][k], r + '.' + k);
    for (const k of ['line', 'left', 'progress', 'basis', 'equityLeft']) assert.equal(got.acct.rules.profitTarget[k], want.acct.rules.profitTarget[k], 'profitTarget.' + k);
    assert.equal(got.acct.rules.profitTarget.left, tLeft, 'closed balance basis: left does not move with the price');
    assert.equal(got.acct.rules.profitTarget.equityLeft, r2(Math.max(0, k0.lines.target - got.sum.equity)), 'equityLeft follows the price');
  }
});
