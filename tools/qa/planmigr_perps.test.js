#!/usr/bin/env node
// planmigr.syncPhases and the perps catalog: saving one plan must not change the other plans' rules, perps rule sets (mode 'perps')
// are never touched, and retired plans keep their rules. Futures plans still sync as before. Pure test, no database.
//   node --test tools/qa/planmigr_perps.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const { syncPhases } = require('../../server/planmigr');
const C = require('../../server/catalog');
const R = require('../../server/rules');
const clone = (o) => JSON.parse(JSON.stringify(o));

test('perps catalog: changing a shared block or one plan leaves every other plan and every perps set alone', () => {
  const prev = clone(C.DEFAULT_CATALOG); const next = clone(prev);
  // the shared futures blocks hold Classic's numbers at every size; edit them, and edit Classic's own flat field too
  next.evalRules[50000].target = 9999; next.evalRules[50000].maxLoss = 1234; next.fundedCaps[50000].first = 777; next.fundedCommon.split = 55; next.evalCommon.minDays = 4;
  next.planRules.classic[50000].target = 4242;
  const before = clone(next.planRules);
  syncPhases(next, prev);
  assert.deepEqual(next.planRules, before, 'no rule set changed');
  for (const id of ['sprint', 'classic', 'wide']) for (const z of Object.keys(prev.planRules[id])) assert.equal(next.planRules[id][z].eval.mode, 'perps');
  assert.deepEqual(next.planRules.sprint, prev.planRules.sprint); assert.deepEqual(next.planRules.wide, prev.planRules.wide);
  assert.deepEqual(next.planRules.classic[50000].eval, prev.planRules.classic[50000].eval);
});

test('perps catalog: an unedited save changes nothing, and the funded payout values stay as the plan set them', () => {
  const prev = clone(C.DEFAULT_CATALOG); const next = clone(prev);
  const snap = clone(next.planRules); syncPhases(next, prev); assert.deepEqual(next.planRules, snap);
  next.fundedCaps[100000].first = 1; next.fundedCaps[100000].later = 2; next.fundedCommon.payoutMin = 1;
  syncPhases(next, prev); assert.deepEqual(next.planRules, snap);
});

// a futures catalog with full rule sets on every plan and size, as the older updates left it
function futures() {
  const cat = clone(C.FUTURES_CATALOG); cat.planRules = cat.planRules || {};
  for (const p of cat.plans) for (const z of p.sizes) { (cat.planRules[p.id] = cat.planRules[p.id] || {})[z.size] = Object.assign({ version: 1 }, PM.phasesFor(cat, p, z.size)); }
  return cat;
}
const PM = require('../../server/planmigr');
const pick = (cat) => { const p = cat.plans.find((x) => x.kind !== 'funded' && x.id !== 'instant' && x.active !== false && x.forSale !== false); return { p, size: p.sizes[0].size }; };

test('futures plans still sync a changed shared value into their phase rules', () => {
  const prev = futures(); const next = clone(prev); const { p, size } = pick(next);
  const old = next.planRules[p.id][size].funded.split; const nv = old === 71 ? 72 : 71;
  next.fundedCommon = Object.assign({}, next.fundedCommon, { split: nv });
  syncPhases(next, prev);
  assert.equal(next.planRules[p.id][size].funded.split, nv);
});

test('retired plans (not active, or not for sale) keep their rules even when a shared value changes', () => {
  const prev = futures(); const { p, size } = pick(prev); const was = prev.planRules[p.id][size].funded.split;
  const edit = (mut) => { const next = clone(prev); next.fundedCommon = Object.assign({}, next.fundedCommon, { split: was === 61 ? 62 : 61 }); mut(next.plans.find((x) => x.id === p.id)); syncPhases(next, prev); return next.planRules[p.id][size].funded.split; };
  assert.notEqual(edit(() => {}), was, 'sanity: a live plan does sync');
  assert.equal(edit((x) => { x.active = false; }), was);
  assert.equal(edit((x) => { x.forSale = false; }), was);
});
