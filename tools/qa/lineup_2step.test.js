#!/usr/bin/env node
// Two-step plans in the catalog (server/catalog.js) and the one-time update that adds them (server/lineup2step.js), and the publish
// checks that keep them two-step (server/perpsw.js catalogErrors). docs/plans/two-step-plan.md sections 1 and 6 (lane twostep-catalog).
//   - Starter 2-Step (sprint2), Classic 2-Step (classic2), Pro 2-Step (wide2) are DRAFT: active false, draft true; not in /api/catalog,
//     refused by priceCart; grouped with the one-step plan by family + steps; prices about 10% below the one-step
//   - rule sets { version, mode, steps 2, eval (Phase 1: 8%), eval2 (Phase 2: 5%), funded (the family's one-step funded block) } with
//     the same static loss limits in both phases: Starter 3%/5%, Classic 4%/8%, Pro 5%/10%; leverage and OI as the family
//   - the one-step plans keep their ids, rules and prices; display names Starter / Classic / Pro (only over the old default names)
//   - a publish that strips steps / family / eval2, or breaks Phase 2 ranges, is refused; Draft plans are checked too
//   - the update: once (kv claim in the same transaction), Version History entry, audit row, rerun does nothing, fresh database skipped
//
//   node --test tools/qa/lineup_2step.test.js                                                                 (pure tests only)
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/lineup_2step.test.js
//                                                                 (also in process; stop the lane server first: the test swaps the catalog)
//   FS_E2E=http://127.0.0.1:<lane port> DATABASE_URL=... [FS_ADMIN_TOKEN=...] node --test tools/qa/lineup_2step.test.js  (over HTTP)
//
// The database must be local (localhost, named fs or fs_<lane>); never production or Railway. The database checks set the catalog and
// the update's kv record for a moment and put them back (and Version History) in the same test; audit rows they write stay.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const E2E = DB_OK && /^http:\/\/(127\.0\.0\.1|localhost):(80|81\d\d)$/.test(process.env.FS_E2E || '') ? process.env.FS_E2E : '';

const C = require('../../server/catalog');
const L2 = require('../../server/lineup2step');
const LP = require('../../server/lineupperps');
const PW = require('../../server/perpsw');
const core = require('../../server/core');
const P26 = require('../../server/plans2026');
const K = require('../../server/keep100');
const L27 = require('../../server/lineup2027');

const SIZES = [5000, 10000, 25000, 50000, 100000, 200000];
const clone = (x) => JSON.parse(JSON.stringify(x));
const pct = (size, p) => Math.round(size * p) / 100;
// the plan of record (docs/plans/perps-conversion.md, owner Dec 21 2026; docs/plans/catalog-proposal.html prices)
const WANT = {
  sprint2: { family: 'sprint', name: 'Starter', price: [22, 39, 99, 199, 379, 749], dll: 3, max: 5 },
  classic2: { family: 'classic', name: 'Classic', price: [44, 79, 199, 359, 689, 1349], dll: 4, max: 8 },
  wide2: { family: 'wide', name: 'Pro', price: [54, 99, 249, 479, 899, 1749], dll: 5, max: 10 }
};
const D = C.DEFAULT_CATALOG;
// A perps catalog from before this update: one-step plans with the old names and no family/steps, no two-step plans
function preTwoStep(base) {
  const c = clone(base || D); c.plans = c.plans.filter((p) => !C.TWO_STEP[p.id]);
  for (const p of c.plans) if (C.PERPS_IDS.includes(p.id)) { delete p.family; delete p.steps; Object.assign(p, C.OLD_NAMES[p.id]); }
  for (const id of C.TWO_STEP_IDS) delete c.planRules[id];
  return c;
}
// the database catalog after the perps update (futures plans retired after the perps ones), as live has it
const LIVE_LIKE = preTwoStep(LP.buildCatalog(L27.buildCatalog(K.addTo(P26.buildCatalog(C.FUTURES_CATALOG)).cat).cat).cat);

// ---------- the default (fresh database) catalog ----------
test('default catalog: three Draft two-step plans after the three one-step plans, grouped by family and steps', () => {
  assert.deepEqual(D.plans.map((p) => [p.id, p.family, p.steps, p.active]), [['sprint', 'sprint', 1, true], ['classic', 'classic', 1, true], ['wide', 'wide', 1, true],
    ['sprint2', 'sprint', 2, false], ['classic2', 'classic', 2, false], ['wide2', 'wide', 2, false]]);
  for (const [id, w] of Object.entries(WANT)) { const p = D.plans.find((x) => x.id === id);
    assert.equal(p.draft, true); assert.equal(C.isDraft(D, p), true); assert.equal(p.kind, 'evaluation'); assert.equal(p.resets, false);
    assert.equal(p.short, w.name + ' 2-Step'); assert.equal(p.name, w.name + ' 2-Step Plan'); assert.deepEqual(p.platforms, ['FundedSky Trade']); assert.deepEqual(p.addons, ['split90', 'feeBack']);
    assert.deepEqual(p.sizes, SIZES.map((size, i) => ({ size, price: w.price[i], activation: 0, floor: Math.round(w.price[i] / 2) })));
    // about 10% below the one-step at every size
    const one = D.plans.find((x) => x.id === w.family); p.sizes.forEach((z, i) => { const r = z.price / one.sizes[i].price; assert.ok(r > 0.85 && r < 0.95, `${id} ${z.size}: ${r}`); }); }
  // one-step: display names only; ids, prices and rules unchanged (lineup_perps checks prices and rules)
  assert.deepEqual(D.plans.slice(0, 3).map((p) => [p.name, p.short, p.badge]), [['Starter Plan', 'Starter', ''], ['Classic Plan', 'Classic', 'Recommended'], ['Pro Plan', 'Pro', '']]);
  for (const id of C.PERPS_IDS) assert.equal(C.isDraft(D, D.plans.find((p) => p.id === id)), false);
});
test('default catalog: two-step rule sets: Phase 1 8%, Phase 2 5%, the same loss limits in both, funded = the one-step funded block', () => {
  for (const [id, w] of Object.entries(WANT)) for (const size of SIZES) { const rs = D.planRules[id][size]; const one = D.planRules[w.family][size];
    assert.deepEqual(Object.keys(rs).sort(), ['eval', 'eval2', 'funded', 'mode', 'steps', 'version']); assert.equal(rs.version, 1); assert.equal(rs.steps, 2); assert.equal(rs.mode, 'perps');
    const E = rs.eval; assert.equal(E.mode, 'perps'); assert.equal(E.targetPct, 8); assert.equal(E.target, pct(size, 8));
    assert.deepEqual([E.dllPct, E.dll, E.maxLossPct, E.maxLoss], [w.dll, pct(size, w.dll), w.max, pct(size, w.max)]);
    assert.deepEqual(rs.eval2, { target: pct(size, 5), targetPct: 5, dll: pct(size, w.dll), dllPct: w.dll, maxLoss: pct(size, w.max), maxLossPct: w.max });
    // everything but target and loss limits is the family's own evaluation (static drawdown, UTC day, leverage, OI, no conduct rules)
    const strip = (o) => { const { target, targetPct, dll, dllPct, maxLoss, maxLossPct, ...rest } = o; return rest; };
    assert.deepEqual(strip(E), strip(one.eval)); assert.equal(E.ddType, 'static'); assert.notEqual(E.lev, one.eval.lev, 'own object');
    assert.deepEqual(rs.funded, one.funded, 'funded uses the one-step limits'); assert.notEqual(rs.funded, one.funded, 'own object'); }
  assert.notEqual(D.planRules.classic2[5000].eval.lev, D.planRules.classic2[5000].funded.lev);
});
test('helpers: familyOf, stepsOf, variantOf, displayName (with and without a catalog)', () => {
  for (const [id, f, s] of [['sprint', 'sprint', 1], ['classic2', 'classic', 2], ['wide2', 'wide', 2], ['essential', 'essential', 1]]) { assert.equal(C.familyOf(id), f, id); assert.equal(C.stepsOf(id), s, id); assert.equal(C.familyOf(id, D), f); assert.equal(C.stepsOf(id, D), s); }
  assert.equal(C.variantOf('classic', 2), 'classic2'); assert.equal(C.variantOf('classic', 1), 'classic'); assert.equal(C.variantOf('wide', 2, D), 'wide2'); assert.equal(C.variantOf('essential', 2), null);
  assert.deepEqual(['sprint', 'classic', 'wide', 'sprint2', 'classic2', 'wide2'].map((id) => C.displayName(id)), ['Starter', 'Classic', 'Pro', 'Starter 2-Step', 'Classic 2-Step', 'Pro 2-Step']);
  assert.deepEqual(['sprint', 'wide2'].map((id) => C.displayName(id, { route: true })), ['Starter 1-Step', 'Pro 2-Step']);
  // a stored catalog: the family's own (staff) name wins
  const c = clone(D); c.plans.find((p) => p.id === 'wide').short = 'Pro Max'; assert.equal(C.displayName('wide2', { cat: c }), 'Pro Max 2-Step'); assert.equal(C.displayName('wide', { cat: c, route: true }), 'Pro Max 1-Step');
  // a stored plan with no family or steps reads as its own one-step family, except the known two-step ids
  const o = clone(D.plans[1]); delete o.family; delete o.steps; assert.equal(C.familyOf('classic', { plans: [o] }), 'classic'); assert.equal(C.stepsOf('classic', { plans: [o] }), 1);
});

// ---------- publish checks (server/perpsw.js catalogErrors, called by PUT /api/admin/catalog) ----------
test('publish check: the default catalog passes, with and without the live catalog to compare', () => {
  assert.deepEqual(PW.catalogErrors(clone(D)), []); assert.deepEqual(PW.catalogErrors(clone(D), clone(D)), []);
});
test('publish check: refused when a two-step plan loses eval2, steps or family (an older Catalog page), or is removed', () => {
  const noE2 = clone(D); delete noE2.planRules.classic2[50000].eval2;
  assert.ok(PW.catalogErrors(noE2).some((m) => /^Classic 2-Step \$50K: .*Phase 2/.test(m)), 'eval2 missing');
  const noSteps = clone(D); delete noSteps.planRules.wide2[5000].steps; assert.ok(PW.catalogErrors(noSteps).some((m) => /^Pro 2-Step \$5K: /.test(m)));
  // what the old page's publish builds: plans from a fixed key list, rule sets as { version, eval, funded }
  const old = clone(D); for (const p of old.plans) { delete p.family; delete p.steps; delete p.draft; } for (const r of Object.values(old.planRules)) for (const o of Object.values(r)) { delete o.eval2; delete o.steps; delete o.mode; }
  const e = PW.catalogErrors(old); assert.ok(e.some((m) => /Starter 2-Step: a two-step plan must keep its step type/.test(m))); assert.ok(e.some((m) => /Classic 2-Step: a two-step plan must keep its plan family/.test(m)));
  assert.ok(e.some((m) => /Pro 2-Step \$200K: the two-step rule set must keep its Phase 2 rules/.test(m)));
  assert.ok(!e.some((m) => /^(Starter|Classic|Pro) [$:]/.test(m)), 'one-step plans without family/steps are fine (missing = own family, one step): ' + e.join(' | '));
  const fam = clone(D); fam.plans.find((p) => p.id === 'classic2').family = 'wide'; assert.ok(PW.catalogErrors(fam).some((m) => /plan family must stay Classic/.test(m)));
  const gone = clone(D); gone.plans = gone.plans.filter((p) => p.id !== 'wide2'); assert.ok(PW.catalogErrors(gone, clone(D)).some((m) => /Pro 2-Step: a two-step plan can't be removed/.test(m)));
  // a staff-made two-step plan (not a known id) is protected by comparing with the live catalog
  const mk = (c) => { c.plans.push(Object.assign(clone(c.plans.find((p) => p.id === 'classic2')), { id: 'classicx', short: 'Classic X' })); c.planRules.classicx = clone(c.planRules.classic2); return c; };
  const live = mk(clone(D)); assert.deepEqual(PW.catalogErrors(live), []);
  const stripped = mk(clone(D)); const sp = stripped.plans.find((p) => p.id === 'classicx'); delete sp.steps; delete sp.family; for (const o of Object.values(stripped.planRules.classicx)) { delete o.eval2; delete o.steps; }
  assert.deepEqual(PW.catalogErrors(stripped), [], 'with nothing marking it two-step any more, only the live catalog can tell');
  const e2 = PW.catalogErrors(stripped, live); assert.ok(e2.some((m) => /Classic X: a two-step plan must keep its step type/.test(m))); assert.ok(e2.some((m) => /Classic X: its plan family can't change/.test(m))); assert.ok(e2.some((m) => /Classic X \$50K: the two-step rule set must keep its Phase 2 rules/.test(m)));
  // a one-step plan can't take Phase 2 rules
  const one = clone(D); one.planRules.sprint[5000].eval2 = { targetPct: 5, target: 250 }; assert.ok(PW.catalogErrors(one).some((m) => /Starter: a one-step plan can't have Phase 2 rules/.test(m)));
});
test('publish check: Phase 2 ranges on Draft plans (target above 0, daily loss not above max, dollars match); retired plans not range-checked', () => {
  const c = clone(D); const s = c.planRules.wide2[5000].eval2; s.targetPct = 0; s.target = 0;
  const t = c.planRules.sprint2[10000].eval2; t.dllPct = 7; t.dll = 700; c.planRules.classic2[25000].eval2.target = 1;
  const e = PW.catalogErrors(c);
  assert.ok(e.includes('Pro 2-Step $5K: Phase 2 profit target must be above 0% and at most 100%'), e.join(' | '));
  assert.ok(e.includes("Starter 2-Step $10K: Phase 2 daily loss can't be above the max loss"), e.join(' | '));
  assert.ok(e.includes("Classic 2-Step $25K: Phase 2 profit target in dollars doesn't match 5% of the size"), e.join(' | '));
  const miss = clone(D); delete miss.planRules.classic2[5000].eval2.targetPct; assert.ok(PW.catalogErrors(miss).includes('Classic 2-Step $5K: Phase 2 profit target is missing'));
  const p1 = clone(D); p1.planRules.classic2[5000].eval.dllPct = 9; p1.planRules.classic2[5000].eval.dll = 450; assert.ok(PW.catalogErrors(p1).some((m) => /^Classic 2-Step \$5K: Phase 1 daily loss can't be above the max loss/.test(m)));
  // retired (not Draft): ranges are not checked (read only), the two-step structure still is
  const r = clone(D); const rp = r.plans.find((p) => p.id === 'wide2'); delete rp.draft; r.planRules.wide2[5000].eval2.targetPct = 0;
  assert.deepEqual(PW.catalogErrors(r), []);
  // Draft also through the Catalog page's own status (x.plans[id].status)
  const x = clone(r); x.x = { plans: { wide2: { status: 'draft' } } }; assert.ok(PW.catalogErrors(x).some((m) => /^Pro 2-Step \$5K: Phase 2 profit target/.test(m)));
});

// ---------- the update (pure) ----------
test('update: adds the Draft plans after the one-step perps plans, renames the old default names, family + steps; version + 1', () => {
  const b = L2.buildCatalog(LIVE_LIKE); assert.ok(b);
  assert.deepEqual(b.cat.plans.map((p) => p.id), ['sprint', 'classic', 'wide', 'sprint2', 'classic2', 'wide2', 'starter', 'essential', 'prime', 'instant']);
  assert.deepEqual(b.added, ['sprint2', 'classic2', 'wide2']); assert.equal(b.cat.version, LIVE_LIKE.version + 1); assert.deepEqual(b.notes, []);
  for (const id of C.TWO_STEP_IDS) { assert.deepEqual(b.cat.plans.find((p) => p.id === id), D.plans.find((p) => p.id === id)); assert.deepEqual(b.cat.planRules[id], D.planRules[id]); }
  for (const id of C.PERPS_IDS) { const n = b.cat.plans.find((p) => p.id === id); const o = LIVE_LIKE.plans.find((p) => p.id === id);
    assert.deepEqual(n, D.plans.find((p) => p.id === id), id); const { name, short, family, steps, ...rest } = n; const { name: n0, short: s0, ...rest0 } = o; assert.deepEqual(rest, rest0, id + ': nothing else changed');
    assert.deepEqual(b.cat.planRules[id], LIVE_LIKE.planRules[id], id + ' rule sets untouched'); }
  for (const k of ['addons', 'promos', 'bundles', 'traderCaps', 'evalRules', 'fundedCaps', 'evalCommon', 'fundedCommon', 'bundleLadder', 'maxDiscountPct']) assert.deepEqual(b.cat[k], LIVE_LIKE[k], k);
  assert.ok(!LIVE_LIKE.plans.some((p) => C.TWO_STEP[p.id]), 'the catalog passed in is not changed');
  assert.deepEqual(PW.catalogErrors(b.cat, LIVE_LIKE), []);
  // a second run on the result: nothing to do
  assert.equal(L2.buildCatalog(b.cat), null);
});
test('update: names changed by staff are kept (noted); a plan already under a two-step id is kept; the page copy (x) gets Draft rows', () => {
  const c = clone(LIVE_LIKE); c.plans.find((p) => p.id === 'wide').short = 'Wide Open'; c.x = { plans: { sprint: { sort: 1, status: 'live' }, classic: { sort: 2 }, wide: { sort: 3 } }, fees: {} };
  c.plans.splice(3, 0, { id: 'classic2', name: 'Staff Plan', short: 'Staff', kind: 'evaluation', sizes: [{ size: 5000, price: 10 }], active: false }); c.planRules.classic2 = { 5000: { version: 3 } };
  const b = L2.buildCatalog(c);
  assert.deepEqual(b.added, ['sprint2', 'wide2']); assert.equal(b.cat.plans.find((p) => p.id === 'classic2').short, 'Staff'); assert.deepEqual(b.cat.planRules.classic2, { 5000: { version: 3 } });
  assert.equal(b.cat.plans.find((p) => p.id === 'wide').short, 'Wide Open'); assert.equal(b.cat.plans.find((p) => p.id === 'wide').name, 'Wide Plan', 'both names stay when one was changed');
  assert.equal(b.cat.plans.find((p) => p.id === 'sprint').short, 'Starter');
  assert.deepEqual(b.notes.map((n) => [n.what, n.plan]), [['name kept (changed by staff)', 'wide'], ['plan kept (already there)', 'classic2']]);
  assert.deepEqual([b.cat.x.plans.sprint2.status, b.cat.x.plans.sprint2.sort, b.cat.x.plans.wide2.sort, b.cat.x.plans.classic2], ['draft', 4, 5, undefined]);
  assert.deepEqual(Object.keys(b.cat.x.fees), ['sprint2', 'wide2']);
});
test('update: nothing to do on the default catalog, a futures catalog, or no catalog', () => {
  assert.equal(L2.buildCatalog(clone(D)), null); assert.equal(L2.buildCatalog(C.FUTURES_CATALOG), null); assert.equal(L2.buildCatalog(null), null);
});

// ---------- with the database ----------
const dbt = (name, fn) => test(name, { skip: !DB_OK && 'needs a local DATABASE_URL' }, fn);
const e2e = (name, fn) => test(name, { skip: !E2E && 'needs FS_E2E (a running lane) and a local DATABASE_URL' }, fn);
const db = require('../../server/db');
test.after(async () => { try { await db.pool.end(); } catch (e) { /* no database */ } });
const kvGet = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v;
const kvPut = (k, v) => (v === undefined ? db.q('DELETE FROM kv WHERE k=$1', [k]) : db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v)]));
// Runs fn with the catalog set to cat and the update's record removed; the catalog, the record and Version History are put back after
async function asBefore(cat, fn) {
  const live = (await db.one('SELECT data FROM catalog WHERE id=1')).data; const key = await kvGet(L2.KEY); const vers = await kvGet('store.catalog.versions');
  await db.q('UPDATE catalog SET data=$1 WHERE id=1', [cat]); await kvPut(L2.KEY, undefined); await core.catalog(true);
  try { return await fn(); } finally {
    await db.q('UPDATE catalog SET data=$1 WHERE id=1', [live]); await kvPut(L2.KEY, key); await kvPut('store.catalog.versions', vers); await core.catalog(true);
  }
}

dbt('this database: three Draft two-step plans after the update (or a fresh database), catalog checks pass, a rerun does nothing', async () => {
  const cat = await core.catalog(true); const k = await kvGet(L2.KEY); assert.ok(k && k.version != null, 'the update left its record');
  for (const id of C.TWO_STEP_IDS) { const p = cat.plans.find((x) => x.id === id); assert.ok(p, id); assert.equal(p.active, false); assert.equal(C.isDraft(cat, p), true); assert.equal(p.steps, 2); assert.equal(cat.planRules[id][50000].steps, 2); }
  assert.deepEqual(cat.plans.filter((p) => p.active).map((p) => p.id), ['sprint', 'classic', 'wide']);
  assert.deepEqual(PW.catalogErrors(cat, cat), []);
  assert.equal(await L2.run(), null); assert.equal((await core.catalog(true)).version, cat.version);
});
dbt('migrated database: the update applies once in one transaction, with a Version History entry and an audit row; rerun is a no-op', async () => {
  const before = Object.assign(clone(LIVE_LIKE), { version: 701 });
  await asBefore(before, async () => {
    const t0 = new Date();
    // two servers starting together: one applies it
    const [a, b] = await Promise.all([L2.run(), L2.run()]); const r = a || b; assert.ok(r && !(a && b), 'exactly one run applied it');
    assert.equal(r.from, 701); assert.equal(r.version, 702); assert.deepEqual(r.added, ['sprint2', 'classic2', 'wide2']);
    const cat = await core.catalog(true); assert.equal(cat.version, 702);
    assert.deepEqual(cat.plans.map((p) => p.id).slice(0, 6), ['sprint', 'classic', 'wide', 'sprint2', 'classic2', 'wide2']);
    assert.deepEqual(cat.plans.slice(0, 3).map((p) => p.short), ['Starter', 'Classic', 'Pro']); assert.deepEqual(cat.planRules.classic2, D.planRules.classic2);
    assert.deepEqual(PW.catalogErrors(cat, before), []);
    const k = await kvGet(L2.KEY); assert.equal(k.version, 702); assert.ok(!k.started);
    const vers = await kvGet('store.catalog.versions'); assert.ok(vers.some((x) => Number(x.v) === 701 && x.cat && !x.cat.plans.some((p) => p.id === 'classic2')), 'the catalog from before, to roll back to');
    const v = vers.find((x) => Number(x.v) === 702); assert.ok(v && /Two-step plans added as Draft, not sold: Starter 2-Step, Classic 2-Step, Pro 2-Step; plan names Starter, Classic and Pro/.test(v.text), v && v.text);
    assert.ok(await db.one("SELECT 1 FROM audit WHERE action='catalog.lineup2step' AND (meta->>'version')::int=702 AND created_at >= $1", [t0]), 'audit row');
    // rerun: nothing, catalog unchanged
    assert.equal(await L2.run(), null); assert.equal((await core.catalog(true)).version, 702);
    // in-process checkout: the Draft plans are not sold; the one-step plans are
    await assert.rejects(core.priceCart([{ plan: 'classic2', size: 50000, qty: 1, addons: [] }], {}), /Unknown plan/);
    await assert.rejects(core.priceCart([{ plan: 'classic', size: 50000, qty: 1, addons: [] }, { plan: 'wide2', size: 5000, qty: 1, addons: [] }], {}), /Unknown plan/);
    const ok = await core.priceCart([{ plan: 'classic', size: 50000, qty: 1, addons: ['split90', 'feeBack'] }], {}); assert.equal(ok.total, 399 + 80 + 60);
  });
});
dbt('fresh database (the default catalog): the update records a skip and saves nothing; a catalog not on perps yet is left unclaimed', async () => {
  await asBefore(Object.assign(clone(D), { version: 1 }), async () => {
    const r = await L2.run(); assert.ok(r && /already has the two-step plans/.test(r.skipped), JSON.stringify(r)); assert.equal((await core.catalog(true)).version, 1);
    assert.equal(await L2.run(), null);
  });
  await asBefore(clone(C.FUTURES_CATALOG), async () => { assert.equal(await L2.run(), null); assert.equal(await kvGet(L2.KEY), undefined, 'not claimed: runs after the perps update'); });
});

function api(host, method, path, body, tok) {
  const u = new URL(E2E); const H = { Host: `${host ? host + '.' : ''}fundedsky.localhost:${u.port}`, 'User-Agent': 'lineup-2step-test', Origin: `http://${host ? host + '.' : ''}fundedsky.localhost:${u.port}` };
  if (tok) H.Cookie = 'fs_sess=' + tok;
  const data = body ? JSON.stringify(body) : null; if (data) { H['Content-Type'] = 'application/json'; H['Content-Length'] = Buffer.byteLength(data); }
  return new Promise((ok, no) => { const r = http.request({ host: u.hostname, port: u.port, path, method, headers: H }, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch (e) { j = null; } ok({ status: res.statusCode, json: j, text: t }); }); }); r.on('error', no); if (data) r.write(data); r.end(); });
}
e2e('over HTTP: /api/catalog shows only the one-step plans; a guest cart with classic2 is refused', async () => {
  const pub = await api('checkout', 'GET', '/api/catalog'); assert.equal(pub.status, 200);
  assert.deepEqual(pub.json.plans.map((p) => p.id), ['sprint', 'classic', 'wide']); assert.deepEqual(Object.keys(pub.json.rules), ['sprint', 'classic', 'wide']);
  const bad = await api('checkout', 'POST', '/api/cart/price', { items: [{ plan: 'classic2', size: 50000, qty: 1, addons: [] }] }); assert.equal(bad.status, 400, bad.text); assert.match(bad.json.error, /Unknown plan/);
  const ok = await api('checkout', 'POST', '/api/cart/price', { items: [{ plan: 'sprint', size: 5000, qty: 1, addons: [] }] }); assert.equal(ok.status, 200, ok.text); assert.equal(ok.json.total, 25);
});
e2e('over HTTP: a Back Office publish that strips Phase 2 is refused (needs FS_ADMIN_TOKEN)', async (t) => {
  const tok = process.env.FS_ADMIN_TOKEN; if (!tok) return t.skip('needs FS_ADMIN_TOKEN');
  const cur = await core.catalog(true); const c = clone(cur); c.version = (cur.version || 1) + 1; delete c.planRules.classic2[50000].eval2;
  const r = await api('admin', 'PUT', '/api/admin/catalog', c, tok); assert.equal(r.status, 400, r.text); assert.match(r.json.error, /Classic 2-Step \$50K: .*Phase 2/);
  assert.equal((await core.catalog(true)).version, cur.version, 'nothing saved');
});
