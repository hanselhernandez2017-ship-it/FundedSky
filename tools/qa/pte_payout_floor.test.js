#!/usr/bin/env node
// Payout debits on engine (PTE) accounts and the max loss line (owner Dec 29 2026: a payout never moves the line down; Dec 31: payouts
// are a v1 balance adjustment, reversed once if denied or cancelled). Against the fake engine's model of the Platform API v1 guide
// ("Balance adjustments", "Closed balance drawdown": tools/dev/pte-fake/state.js) and our mirror of the engine's line
// (server/pte/ingest.js trackLine), which payquote reads. No database, no network.
//
//   node --test tools/qa/pte_payout_floor.test.js
//
// What it shows:
//   - the guide's worked examples (CLOSED_BALANCE_TRAILING 100,000 / 4,000; KEEP_LIMITS vs SCALE_LIMITS at 4%) hold in the fake
//   - KEEP_LIMITS (the mode first planned) moves a locked funded floor DOWN by the payout: it breaks the owner's rule
//   - COUNT_AS_PROFIT (server/pte/payouts.js PAYOUT_MODE) keeps initialBalance, peak and floor; its reversal restores everything
//   - neither the debit nor its reversal is a daily gain or loss; a halt refuses the debit, never the reversal
//   - our mirrored line equals the engine's after every step
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { State } = require('../dev/pte-fake/state');
const ING = require('../../server/pte/ingest');
const PP = require('../../server/pte/payouts');

const BTC = 'BTCUSDT-PERP';
const tick = () => new Promise((r) => setImmediate(r));
let n = 0;
function mk(S, cfg, initial = 100000) {
  const id = 'qa-floor-' + (++n);
  S.createAccount({ accountId: id, traderId: 'qa-trader', initialBalance: String(initial), config: Object.assign({ phase: 'funded', maxLeverage: 5, makerFeeRate: '0', takerFeeRate: '0' }, cfg) });
  return S.account(id);
}
// open 1 BTC and close it for exactly `profit` (entry at the ask, exit at the bid: one tick each side of the mark)
async function closeFor(S, a, profit) {
  const i = S.instrument(BTC); const t = Number(i.tickSize); const P = i.price;
  S.placeOrder(a, { clientOrderId: 'o' + (++n), instrumentId: BTC, side: 'BUY', type: 'MARKET', qty: '1' }); await tick();
  S.setMark(BTC, P + 2 * t + profit);
  S.placeOrder(a, { clientOrderId: 'o' + (++n), instrumentId: BTC, side: 'SELL', type: 'MARKET', qty: '1', reduceOnly: true }); await tick();
  S.setMark(BTC, P);
  assert.equal(a.positions.size, 0);
}
const adj = (S, a, id, amount, mode) => S.adjust(a, { adjustmentId: id, amount: String(amount), mode, reason: 'QA' });
const rev = (S, a, id, of) => S.adjust(a, { adjustmentId: id, reverses: of, reason: 'QA' });
const risk = (S, a) => S.risk(a);
const floorOf = (S, a) => Number(risk(S, a).maxLossLevel);
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

// Our mirror: the engine journal through ingest's trackLine, as the ingester applies it (state only, no database). Two copies: one
// with the engine's v1 risk snapshot on each event (it decides the line), one with the snapshot removed (our own fallback line, as for
// an engine that sends none). sync() checks they agree and returns the line.
function mirror(a, cfg) {
  const mk1 = () => ({ set: {}, ta: { rules: { mode: 'perps', lines: {} }, ext_cfg: cfg, start_balance: a.journal[0].data.initialBalance, high_water: null } });
  const st = mk1(); const fb = mk1(); let seen = 0;
  st.sync = () => {
    for (const ev of a.journal.slice(seen)) { ING._line.trackLine(st, ev, new Date()); const bare = Object.assign({}, ev); delete bare.risk; ING._line.trackLine(fb, bare, new Date()); }
    seen = a.journal.length;
    assert.equal(fb.ta.rules.lines.max, st.ta.rules.lines.max, 'our fallback line = the engine snapshot line');
    return st.ta.rules.lines.max;
  };
  st.fb = fb;
  return st;
}

test('guide example: CLOSED_BALANCE_TRAILING 100,000 / 4,000 trails on closes and locks at the starting balance; open gains do not move it', async () => {
  const S = new State({ delayMs: 0 }); const cfg = { drawdownType: 'CLOSED_BALANCE_TRAILING', maxDrawdownAmount: '4000' }; const a = mk(S, cfg); const M = mirror(a, cfg);
  assert.equal(floorOf(S, a), 96000); assert.equal(M.sync(), 96000);
  // an open gain is not a closed balance
  const i = S.instrument(BTC); S.placeOrder(a, { clientOrderId: 'o' + (++n), instrumentId: BTC, side: 'BUY', type: 'MARKET', qty: '1' }); await tick();
  S.setMark(BTC, i.price + 5000); assert.equal(floorOf(S, a), 96000);
  S.placeOrder(a, { clientOrderId: 'o' + (++n), instrumentId: BTC, side: 'SELL', type: 'MARKET', qty: '1', reduceOnly: true }); await tick(); S.setMark(BTC, i.price - 5000 + 0);
  // that close realized about +5,000: the floor follows the closed balance
  assert.equal(floorOf(S, a), Math.min(100000, a.balance - 4000)); assert.equal(M.sync(), floorOf(S, a));
  const S2 = new State({ delayMs: 0 }); const b = mk(S2, cfg); const M2 = mirror(b, cfg);
  await closeFor(S2, b, 3000); assert.equal(b.balance, 103000); assert.equal(floorOf(S2, b), 99000); assert.equal(M2.sync(), 99000);
  await closeFor(S2, b, 1000); assert.equal(floorOf(S2, b), 100000); assert.equal(risk(S2, b).trailingLocked, true); assert.equal(M2.sync(), 100000);
  await closeFor(S2, b, 2000); assert.equal(floorOf(S2, b), 100000, 'locked at the starting balance'); assert.equal(M2.sync(), 100000);
  assert.equal(M2.ta.rules.trail.lock, 100000); assert.ok(M2.ta.rules.trail.locked);
});

test('guide example: a 10,000 capital debit at 4% (SCALE_LIMITS 86,400 then 96,400 reversed; KEEP_LIMITS 86,000 then 96,000)', () => {
  const S = new State({ delayMs: 0 }); const cfg = { drawdownType: 'CLOSED_BALANCE_TRAILING', maxDrawdownRate: '0.04' };
  const s = mk(S, cfg); const Ms = mirror(s, cfg);
  adj(S, s, 'd1', -10000, 'SCALE_LIMITS'); assert.equal(floorOf(S, s), 86400); assert.equal(Ms.sync(), 86400);
  rev(S, s, 'd1:back', 'd1'); assert.equal(floorOf(S, s), 96400); assert.equal(s.initialBalance, 100000); assert.equal(Ms.sync(), 96400);
  const k = mk(S, cfg); const Mk = mirror(k, cfg);
  adj(S, k, 'd1', -10000, 'KEEP_LIMITS'); assert.equal(floorOf(S, k), 86000); assert.equal(k.initialBalance, 90000); assert.equal(Mk.sync(), 86000);
  rev(S, k, 'd1:back', 'd1'); assert.equal(floorOf(S, k), 96000); assert.equal(Mk.sync(), 96000);
});

test('KEEP_LIMITS breaks the rule: on a funded floor locked at 100,000 a 2,000 payout debit takes the line to 98,000', async () => {
  const S = new State({ delayMs: 0 }); const cfg = { drawdownType: 'CLOSED_BALANCE_TRAILING', maxDrawdownAmount: '4000' }; const a = mk(S, cfg); const M = mirror(a, cfg);
  await closeFor(S, a, 4500); assert.equal(floorOf(S, a), 100000);
  adj(S, a, 'fs-pay-1', -2000, 'KEEP_LIMITS');
  assert.equal(floorOf(S, a), 98000, 'the line moved down with the starting balance'); assert.equal(a.initialBalance, 98000); assert.equal(M.sync(), 98000);
  // and the profit base does not drop: balance - initialBalance is still the whole 4,500
  assert.equal(a.balance - a.initialBalance, 4500);
});

test('COUNT_AS_PROFIT keeps the line: initialBalance, peak and floor stay; profit drops by the gross; the reversal restores everything', async () => {
  const S = new State({ delayMs: 0 }); const cfg = { drawdownType: 'CLOSED_BALANCE_TRAILING', maxDrawdownAmount: '4000', dailyLossRate: '0.03' }; const a = mk(S, cfg); const M = mirror(a, cfg);
  await closeFor(S, a, 4500); assert.equal(floorOf(S, a), 100000); assert.equal(M.sync(), 100000);
  const before = { bal: a.balance, initial: a.initialBalance, base: a.limitBase, floor: floorOf(S, a), peak: risk(S, a).peakClosedBalance, daily: Number(risk(S, a).dailyLossLevel), mirror: M.sync() };
  const ev = adj(S, a, 'fs-pay-1', -2000, PP.PAYOUT_MODE).body.event;
  assert.equal(PP.PAYOUT_MODE, 'COUNT_AS_PROFIT');
  assert.deepEqual([ev.data.initialBalanceAfter, ev.data.limitBaseAfter, ev.data.balanceAfter], ['100000', '100000', String(before.bal - 2000)]);
  assert.equal(floorOf(S, a), 100000, 'the line did not move'); assert.equal(a.initialBalance, 100000); assert.equal(risk(S, a).peakClosedBalance, before.peak);
  assert.equal(a.balance - a.initialBalance, 2500, 'the next payout can only take the profit that is left');
  assert.equal(M.sync(), 100000, 'our mirrored line agrees');
  assert.equal(Number(risk(S, a).dailyLossLevel), before.daily - 2000, 'the day\'s base moves with it: not a daily loss');
  // the next payout cannot reach the line: equity must stay strictly above it (payquote keeps $1)
  assert.equal(code(() => adj(S, a, 'fs-pay-2', -2500, PP.PAYOUT_MODE)), 'INVALID_ADJUSTMENT');
  assert.equal(code(() => adj(S, a, 'fs-pay-3', -2499, PP.PAYOUT_MODE)), null);
  rev(S, a, 'fs-pay-3:back', 'fs-pay-3');
  // a refused id was not used: it can be sent again (fake; question for the engine team)
  assert.equal(code(() => adj(S, a, 'fs-pay-2', -1, PP.PAYOUT_MODE)), null); rev(S, a, 'fs-pay-2:back', 'fs-pay-2');
  // denied: reversed once; balance, initial, limit base, floor, peak, daily line and mirror are as before
  rev(S, a, 'fs-pay-1:back', 'fs-pay-1');
  assert.deepEqual({ bal: a.balance, initial: a.initialBalance, base: a.limitBase, floor: floorOf(S, a), peak: risk(S, a).peakClosedBalance, daily: Number(risk(S, a).dailyLossLevel), mirror: M.sync() }, before);
  assert.equal(code(() => rev(S, a, 'fs-pay-1:back2', 'fs-pay-1')), 'INVALID_ADJUSTMENT', 'reversed once only');
  assert.equal(code(() => rev(S, a, 'fs-pay-1:back', 'fs-pay-1')), 'DUPLICATE_ADJUSTMENT_ID');
  assert.equal(a.status, 'ACTIVE'); assert.ok(!a.journal.some((e) => e.type === 'RULE_BREACHED'));
});

test('trailing not yet locked: a payout keeps the line where it is; the line only ever goes up afterwards', async () => {
  const S = new State({ delayMs: 0 }); const cfg = { drawdownType: 'CLOSED_BALANCE_TRAILING', maxDrawdownAmount: '6000' }; const a = mk(S, cfg); const M = mirror(a, cfg);
  const seen = [];
  const look = () => { const f = floorOf(S, a); assert.equal(M.sync(), f, 'mirror = engine'); if (seen.length) assert.ok(f >= seen[seen.length - 1], `the line went down: ${seen.join(' -> ')} -> ${f}`); seen.push(f); return f; };
  look();
  await closeFor(S, a, 3000); assert.equal(look(), 97000);
  adj(S, a, 'fs-pay-1', -2000, PP.PAYOUT_MODE); assert.equal(look(), 97000);
  await closeFor(S, a, 1000); assert.equal(look(), 97000, '102,000 is below the 103,000 peak');
  await closeFor(S, a, 2000); assert.equal(look(), 98000, 'a new high at 104,000 moves it up');
  adj(S, a, 'fs-pay-2', -1500, PP.PAYOUT_MODE); rev(S, a, 'fs-pay-2:back', 'fs-pay-2'); assert.equal(look(), 98000);
  await closeFor(S, a, -3000); assert.equal(look(), 98000, 'a loss never lowers it');
});

test('daily loss: a payout bigger than the daily limit is neither a daily loss nor, reversed, a daily gain', async () => {
  const S = new State({ delayMs: 0 }); const cfg = { drawdownType: 'CLOSED_BALANCE_TRAILING', maxDrawdownAmount: '4000', dailyLossRate: '0.03' }; const a = mk(S, cfg);
  await closeFor(S, a, 9000); S.rollDay(a);
  const room = () => S.equity(a) - Number(risk(S, a).dailyLossLevel);
  const r0 = room(); assert.equal(r0, 3000);
  // a 5% payout on a 3% daily limit
  adj(S, a, 'fs-pay-1', -5000, PP.PAYOUT_MODE); S.checkRules(a);
  assert.equal(a.status, 'ACTIVE'); assert.equal(room(), r0, 'today\'s room is unchanged');
  rev(S, a, 'fs-pay-1:back', 'fs-pay-1'); assert.equal(room(), r0);
  // the day's totals report it as a balance movement, not as P&L
  S.rollDay(a); const d = a.journal.filter((e) => e.type === 'DAY_ROLLED').pop().data.previousDay;
  assert.deepEqual([d.netPnlWithFunding, d.balanceAdjustments, d.balanceChange], ['0', '0', '0']);
  assert.ok(!a.journal.some((e) => e.type === 'RULE_BREACHED' || e.type === 'TRADING_PAUSED'));
});

test('order of steps: a halt refuses the debit (so we debit before pausing), a close-only pause does not block the reversal, a halt neither', () => {
  const S = new State({ delayMs: 0 }); const cfg = { drawdownType: 'CLOSED_BALANCE_TRAILING', maxDrawdownAmount: '4000' }; const a = mk(S, cfg);
  adj(S, a, 'seed', 1000, PP.PAYOUT_MODE);
  S.setControl({ mode: 'HALT', reason: 'QA' }, 'OPERATOR');
  assert.equal(code(() => adj(S, a, 'fs-pay-1', -500, PP.PAYOUT_MODE)), 'TRADING_HALTED');
  S.setControl({ mode: 'OPEN', reason: 'QA' }, 'OPERATOR');
  adj(S, a, 'fs-pay-1', -500, PP.PAYOUT_MODE);
  S.setTrading(a, { mode: 'CLOSE_ONLY', reason: 'Payout PO-1: trading paused until it is paid, denied or cancelled' });
  S.setControl({ mode: 'HALT', reason: 'QA' }, 'OPERATOR');
  assert.equal(code(() => rev(S, a, 'fs-pay-1:back', 'fs-pay-1')), null, 'a credit is never refused by a halt or a pause');
  assert.equal(a.balance, 101000);
});

test('evaluations: no payout ever reaches one (hold refuses it); a staff or card KEEP_LIMITS credit moves the target base and the static line together', async () => {
  const ta = { engine: 'pte', ext_id: 'fs-FS-QA-1', status: 'active', kind: 'eval', balance: 50000 };
  await assert.rejects(PP.hold(null, ta, { id: 1, code: 'PO-QA', gross: 100 }), /only available on funded accounts/);
  const S = new State({ delayMs: 0 }); const a = mk(S, { phase: 'challenge', drawdownType: 'STATIC', maxDrawdownRate: '0.06', profitTargetRate: '0.1' }, 50000);
  adj(S, a, 'fs-card-1', 500, 'KEEP_LIMITS');
  assert.deepEqual([a.initialBalance, floorOf(S, a), a.balance - a.baseline], [50500, 47500, 0], 'not progress, and not extra room');
  adj(S, a, 'fs-adj-2', 500, 'COUNT_AS_PROFIT');
  assert.deepEqual([a.initialBalance, floorOf(S, a), a.balance - a.baseline], [50500, 47500, 500], 'COUNT_AS_PROFIT would count toward the target: never used for payouts');
});
