#!/usr/bin/env node
// Two-step evaluations in the rule engine (server/rules.js; docs/plans/two-step-plan.md sections 1 and 3, lane "twostep-rules"):
//   - isTwoStep / isTwoStepSet / stageOf; phase2Snap bakes Phase 2 into the account's own snapshot (eval = Phase 1 + eval2, eval1 kept)
//   - a Phase 2 account reads the Phase 2 target everywhere (rulesFor, perpsSet, snapshotForTrade, perpsLines, perpsCheck);
//     Phase 1 reads Phase 1; a stage-2 row whose snapshot was not baked still reads Phase 2
//   - the funded account from a two-step (from either snapshot) uses the set's funded block, Phase 1's loss limits as fallback
//   - cbFor finds a chargeback on the root order two levels up (funded -> Phase 2 -> Phase 1)
//   - one-step sets: none of the new keys appear; output equal to the rules before this change (tools/qa/fixtures not needed)
//
//   node --test tools/qa/twostep_rules.test.js          (pure: no database, no server, nothing leaves the machine)
// The two-step catalog here is a fixture with the catalog lane's contract shape (server/catalog.js is edited by lane twostep-catalog).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const R = require('../../server/rules');

const clone = (x) => JSON.parse(JSON.stringify(x));
const usd = (size, pct) => Math.round(size * pct) / 100;
const LEV = { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 };
// Same shape as catalog.perpsRules: both forms (dollars and percent) of every rule
const both = (size, dllPct, maxLossPct) => ({ mode: 'perps', dll: usd(size, dllPct), dllPct, maxLoss: usd(size, maxLossPct), maxLossPct, ddType: 'static', dllMode: 'breach',
  dllBase: 'dayStartEquity', day: 'UTC', lev: Object.assign({}, LEV), oiPct: 1, minDays: 0, consistency: null, scalp: null, news: null, inactivity: null, overnight: true, weekend: true });
const FUNDED = (size, dllPct, maxLossPct) => Object.assign(both(size, dllPct, maxLossPct), { split: 80, split90: 90, capFirst: 5, capLater: 8, capFirstN: 3, firstDays: 3, profDayPct: 0.5,
  bestDayPct: 0.4, newDay: true, payoutMin: 50, cap: { first: usd(size, 5), later: usd(size, 8), lifetime: 0 }, winDayMin: usd(size, 0.5), buffer: 0, daysBetween: 0, reviewAfter: 0 });
const oneStep = (size) => ({ version: 1, eval: Object.assign(both(size, 4, 8), { target: usd(size, 10), targetPct: 10 }), funded: FUNDED(size, 4, 8) });
// classic2: Phase 1 8%, Phase 2 5% (target only: the loss limits are Phase 1's), funded = the one-step's funded block
const twoStep = (size, e2) => ({ version: 1, mode: 'perps', steps: 2, eval: Object.assign(both(size, 4, 8), { target: usd(size, 8), targetPct: 8 }),
  eval2: e2 || { target: usd(size, 5), targetPct: 5 }, funded: FUNDED(size, 4, 8) });
const SIZES = [5000, 50000, 100000, 200000];
function cat() {
  const pr = { classic: {}, classic2: {} }; SIZES.forEach((s) => { pr.classic[s] = oneStep(s); pr.classic2[s] = twoStep(s); });
  return { planRules: pr, plans: [{ id: 'classic', family: 'classic', steps: 1, active: true }, { id: 'classic2', family: 'classic', steps: 2, active: false }] };
}
const acct = (o = {}) => Object.assign({ id: 'FS-100K-1', user_id: 7, plan: 'classic2', size: 100000, kind: 'evaluation', phase: 'active', stage: 1, start_bal: 100000, balance: 100000,
  peak_eod: 100000, floor: 92000, today_pnl: 0, days_traded: 0, best_day: 0, cycle_best: 0, cycle_win_days: 0, payout_count: 0, paid_total: 0, addons: [], perks: {}, steps: {}, rs: null, ovr: null }, o);
const noAt = (x) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'at' ? undefined : v)));

test('isTwoStep: by plan id, account, set and snapshot; one-step is not', () => {
  const C = cat();
  assert.equal(R.isTwoStep(C, 'classic2'), true);
  assert.equal(R.isTwoStep(C, 'classic'), false);
  assert.equal(R.isTwoStep(C, 'nope'), false);
  // plan without a steps field: read from its rule sets
  const C2 = clone(C); delete C2.plans; assert.equal(R.isTwoStep(C2, 'classic2'), true); assert.equal(R.isTwoStep(C2, 'classic'), false);
  assert.equal(R.isTwoStep(C, acct()), true);
  assert.equal(R.isTwoStep(C, acct({ plan: 'classic' })), false);
  assert.equal(R.isTwoStep(null, twoStep(50000)), true);
  assert.equal(R.isTwoStep(null, { o: twoStep(50000) }), true);
  assert.equal(R.isTwoStep(null, oneStep(50000)), false);
  assert.equal(R.isTwoStep(null, null), false);
  // the account's snapshot wins over the catalog (sold as two-step stays two-step)
  const rs = R.snapshot(C, 'classic2', 100000); const Cnow = clone(C); Cnow.planRules.classic2[100000] = oneStep(100000);
  assert.equal(R.isTwoStep(Cnow, acct({ rs })), true);
  // an eval2 block without steps is still two-step (it can never fund after Phase 1)
  const s = twoStep(5000); delete s.steps; assert.equal(R.isTwoStepSet(s), true);
});

test('stageOf: column, baked snapshot; funded is 1', () => {
  const C = cat(); const rs = R.snapshot(C, 'classic2', 100000);
  assert.equal(R.stageOf(acct({ rs })), 1);
  assert.equal(R.stageOf(acct({ stage: 2, rs })), 2);
  assert.equal(R.stageOf(acct({ stage: undefined, rs: R.phase2Snap(rs) })), 2);
  assert.equal(R.stageOf(acct({ kind: 'funded', stage: 1, rs: R.phase2Snap(rs) })), 1);
  assert.equal(R.stageOf(null), 1);
  assert.equal(R.stageOf(acct({ plan: 'classic', stage: undefined })), 1);
});

test('phase2Snap: bakes Phase 2, keeps Phase 1 and everything else, idempotent, refuses one-step', () => {
  const C = cat(); const rs0 = R.keep100Snap(R.snapshot(C, 'classic2', 100000)); const before = clone(rs0);
  const s = R.phase2Snap(rs0);
  assert.deepEqual(rs0, before, 'the Phase 1 snapshot is not changed');
  assert.equal(s.o.stage, 2); assert.equal(s.o.steps, 2);
  assert.deepEqual(s.o.eval1, before.o.eval);
  assert.equal(s.o.eval.targetPct, 5); assert.equal(s.o.eval.target, 5000);
  assert.equal(s.o.eval.dllPct, 4); assert.equal(s.o.eval.maxLossPct, 8);
  assert.deepEqual(s.o.funded, before.o.funded); assert.deepEqual(s.keep100, before.keep100); assert.equal(s.at, before.at);
  assert.deepEqual(R.phase2Snap(s), s, 'baking twice changes nothing');
  assert.throws(() => R.phase2Snap(R.snapshot(C, 'classic', 100000)), /not a two-step/);
  assert.throws(() => R.phase2Snap(null), /not a two-step/);
  // Phase 2 given in one form replaces both forms of Phase 1's rule (percent is read before dollars)
  const C3 = cat(); C3.planRules.classic2[100000] = twoStep(100000, { target: 6000, dllPct: 3 });
  const s3 = R.phase2Snap(R.snapshot(C3, 'classic2', 100000));
  assert.equal(s3.o.eval.targetPct, undefined); assert.equal(s3.o.eval.target, 6000);
  assert.equal(s3.o.eval.dll, undefined); assert.equal(s3.o.eval.dllPct, 3); assert.equal(s3.o.eval.maxLossPct, 8);
  const r3 = R.rulesFor(C3, acct({ stage: 2, rs: s3 }));
  assert.equal(r3.target, 6000); assert.equal(r3.dll, 3000); assert.equal(r3.maxLoss, 8000);
  // missing eval2 keys inherit Phase 1
  const C4 = cat(); C4.planRules.classic2[100000] = twoStep(100000, {});
  assert.equal(R.rulesFor(C4, acct({ stage: 2, rs: R.phase2Snap(R.snapshot(C4, 'classic2', 100000)) })).target, 8000);
});

test('Phase 1 reads Phase 1, Phase 2 reads Phase 2 everywhere', () => {
  const C = cat();
  for (const size of SIZES) {
    const rs = R.snapshot(C, 'classic2', size);
    const p1 = acct({ id: 'P1', size, start_bal: size, balance: size, rs });
    const p2 = acct({ id: 'P2', size, start_bal: size, balance: size, stage: 2, parent_id: 'P1', rs: R.phase2Snap(rs), steps: { root: 'P1' } });
    const t1 = usd(size, 8), t2 = usd(size, 5);
    // rulesFor
    const r1 = R.rulesFor(C, p1), r2 = R.rulesFor(C, p2);
    assert.equal(r1.target, t1); assert.equal(r2.target, t2);
    assert.equal(r1.stage, 1); assert.equal(r2.stage, 2); assert.equal(r1.steps, 2);
    assert.deepEqual(r1.targets, [t1, t2]); assert.deepEqual(r2.targets, [t1, t2]);
    assert.equal(r2.maxLoss, usd(size, 8)); assert.equal(r2.dll, usd(size, 4));
    // perpsSet / evalChecks
    assert.equal(R.perpsSet(C, p2).eval.targetPct, 5);
    assert.equal(R.evalChecks(C, p2).target.need, t2);
    // snapshotForTrade, perpsLines, perpsCheck
    const S1 = R.snapshotForTrade(C, p1), S2 = R.snapshotForTrade(C, p2);
    assert.equal(S1.target, t1); assert.equal(S2.target, t2);
    assert.equal(S1.stage, 1); assert.equal(S2.stage, 2); assert.equal(S2.steps, 2); assert.equal(S2.kind, 'eval');
    assert.equal(S2.lines.target, size + t2); assert.equal(R.perpsLines(S2, size).target, size + t2);
    assert.equal(R.perpsCheck(S2, { equity: size + t2, dayStartEquity: size }).pass, true);
    assert.equal(R.perpsCheck(S1, { equity: size + t2, dayStartEquity: size }).pass, false);
    assert.equal(R.perpsCheck(S1, { equity: size + t1, dayStartEquity: size }).pass, true);
  }
});

test('a stage-2 row whose snapshot was not baked still reads Phase 2 (snapshot, or catalog when there is none)', () => {
  const C = cat(); const rs = R.snapshot(C, 'classic2', 100000);
  assert.equal(R.rulesFor(C, acct({ stage: 2, rs })).target, 5000);
  assert.equal(R.rulesFor(C, acct({ stage: 2, rs: null })).target, 5000);
  assert.equal(R.snapshotForTrade(C, acct({ stage: 2, rs })).target, 5000);
  assert.equal(R.isTwoStep(C, acct({ stage: 2, rs })), true);
  // the caller's account is not changed
  const a = acct({ stage: 2, rs }); const b = JSON.stringify(a); R.rulesFor(C, a); R.snapshotForTrade(C, a); assert.equal(JSON.stringify(a), b); assert.equal(a.rs, rs);
});

test('funded from a two-step uses the funded block, from either snapshot', () => {
  const C = cat(); const rs = R.keep100Snap(R.snapshot(C, 'classic2', 100000)); const rs2 = R.phase2Snap(rs);
  const one = R.rulesFor(C, acct({ plan: 'classic', kind: 'funded', rs: R.keep100Snap(R.snapshot(C, 'classic', 100000)), addons: ['split100'] }));
  const fromP2 = R.rulesFor(C, acct({ id: 'F1', kind: 'funded', parent_id: 'P2', rs: rs2, addons: ['split100', 'feeBack'], steps: { root: 'P1' } }));
  const fromP1 = R.rulesFor(C, acct({ id: 'F1', kind: 'funded', rs, addons: ['split100', 'feeBack'] }));
  const fo = R.fundedOf(C, acct({ stage: 2, rs: rs2, addons: ['split100', 'feeBack'] }));
  for (const r of [fromP2, fromP1, fo]) {
    assert.equal(r.kind, 'funded'); assert.equal(r.target, null); assert.equal(r.steps, 2); assert.equal(r.stage, undefined); assert.equal(r.targets, undefined);
    assert.equal(r.maxLoss, 8000); assert.equal(r.dll, 4000); assert.equal(r.split, one.split); assert.equal(r.capFirst, one.capFirst);
    assert.equal(r.bestDayPct, 40); assert.equal(r.feeBack, true);
  }
  // funded rules are the same whether opened from Phase 1's or Phase 2's snapshot
  assert.deepEqual(noAt(fromP2), noAt(fromP1));
  // a funded block with no loss limits falls back to Phase 1's, never to Phase 2's
  const C2 = cat(); const set = twoStep(100000, { target: 5000, dllPct: 2, maxLossPct: 5 }); for (const k of ['dll', 'dllPct', 'maxLoss', 'maxLossPct']) delete set.funded[k];
  C2.planRules.classic2[100000] = set; const b = R.phase2Snap(R.snapshot(C2, 'classic2', 100000));
  const rf = R.rulesFor(C2, acct({ kind: 'funded', rs: b })); assert.equal(rf.maxLoss, 8000); assert.equal(rf.dll, 4000);
  assert.equal(R.rulesFor(C2, acct({ stage: 2, rs: b })).maxLoss, 5000);
  const S = R.snapshotForTrade(C, acct({ kind: 'funded', rs: rs2 }));
  assert.equal(S.kind, 'funded'); assert.equal(S.target, null); assert.equal(S.steps, 2); assert.equal(S.stage, null); assert.equal(S.lines.target, null);
});

test('cbFor: a chargeback on the root order reaches the funded account two levels down', () => {
  const ord = (meta, id = 11) => ({ id, user_id: 7, meta });
  const p1 = acct({ id: 'P1', order_id: 11 });
  const p2 = acct({ id: 'P2', order_id: 11, parent_id: 'P1', stage: 2, steps: { root: 'P1' } });
  const fd = acct({ id: 'F1', order_id: null, parent_id: 'P2', kind: 'funded', steps: { root: 'P1', funded: '2026-12-21' } });
  for (const cb of ['open', 'lost']) {
    const os = [ord({ chargeback: cb, accounts: ['P1'] })];
    assert.equal(R.cbFor(p1, os), cb); assert.equal(R.cbFor(p2, os), cb); assert.equal(R.cbFor(fd, os), cb);
    assert.ok(R.payoutStop(fd, R.cbFor(fd, os)));
    // older orders keep the single account id
    assert.equal(R.cbFor(fd, [ord({ chargeback: cb, account: 'P1' })]), cb);
  }
  // without the root, the funded account would not see it (the gap this closes)
  assert.equal(R.cbFor(Object.assign({}, fd, { steps: {} }), [ord({ chargeback: 'open', accounts: ['P1'] })]), '');
  // another order's chargeback does not
  assert.equal(R.cbFor(fd, [ord({ chargeback: 'open', accounts: ['P9'] }, 12)]), '');
  assert.equal(R.cbFor(acct({ id: 'X', steps: null }), [ord({ chargeback: 'open', accounts: ['P1'] })]), '');
});

test('one-step: no two-step keys, same output as before', () => {
  const C = cat(); const rs = R.snapshot(C, 'classic', 100000);
  const ev = acct({ plan: 'classic', rs }); const fd = acct({ plan: 'classic', kind: 'funded', rs, parent_id: 'E1' });
  for (const a of [ev, fd, acct({ plan: 'classic', rs: null })]) {
    const r = R.rulesFor(C, a); const S = R.snapshotForTrade(C, a);
    for (const k of ['steps', 'stage', 'targets']) { assert.equal(k in r, false, k + ' in rulesFor'); assert.equal(k in S, false, k + ' in snapshotForTrade'); }
    assert.equal(R.isTwoStep(C, a), false); assert.equal(R.stageOf(a), 1);
  }
  assert.equal(R.rulesFor(C, ev).target, 10000);
  // a stage column of 1 or none reads the same
  assert.deepEqual(noAt(R.snapshotForTrade(C, Object.assign({}, ev, { stage: undefined }))), noAt(R.snapshotForTrade(C, ev)));
  // even a stage of 2 on a one-step account changes nothing (no eval2 to bake)
  assert.deepEqual(noAt(R.rulesFor(C, Object.assign({}, ev, { stage: 2 }))), noAt(R.rulesFor(C, ev)));
  assert.equal(R.phase2Snap.length, 1);
});
