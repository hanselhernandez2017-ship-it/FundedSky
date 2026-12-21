#!/usr/bin/env node
// The 2027 lineup (server/lineup2027.js, owner approved Dec 2026), for NEW purchases only:
//   - prices, resets, floors and activation fees per plan and size, Starter first; bundles (Instant out), promo codes and the floor
//   - Starter's activation fee: charged only after a pass (agreement first), and the funded account opens only once it is paid
//   - each payout takes at most 50% of the account's profit (funded.profitPct, rules.payoutQuote)
//   - tiered caps (Prime 1-3 then 4+, Starter's own), on every size
//   - Keep 100% on every plan at its own percent, carried evaluation -> reset -> funded account
//   - Free Reset and Daily Payouts retired: not for sale (checkout, resets), definitions kept; accounts that have them keep them
//   - accounts sold before the update: the same rules, payout quotes and fees as under the catalog before it
//   - the migration: once, never over a later edit, one winner with two servers starting together, a Versions entry to roll back to
// Since the perps conversion (server/lineupperps.js, tools/qa/lineup_perps.test.js) the 2027 lineup is retired: the pure checks run
// on the futures catalog (catalog.FUTURES_CATALOG); the database and HTTP checks skip on a database whose catalog sells perps.
//
//   node --test tools/qa/lineup2027.test.js                                                             (pure tests only)
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/lineup2027.test.js     (also in process, lane database)
//   FS_E2E=http://127.0.0.1:<lane port> DATABASE_URL=... node --test tools/qa/lineup2027.test.js         (also over HTTP, lane running)
//
// The database must be local (localhost, named fs or fs_<lane>); never production or Railway. Payments use the local test card;
// nothing leaves the machine. Rows this makes are tagged L27-<run> (example.invalid addresses) and removed at the end, except
// audit entries. Catalog changes made for a test are put back in the same test.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const E2E = DB_OK && /^http:\/\/(127\.0\.0\.1|localhost):(80|81\d\d)$/.test(process.env.FS_E2E || '') ? process.env.FS_E2E : '';

const R = require('../../server/rules');
// the futures catalog (the default before the perps conversion): the starting point these one-time updates were built on
const { FUTURES_CATALOG: DEFAULT_CATALOG } = require('../../server/catalog');
const P26 = require('../../server/plans2026');
const K = require('../../server/keep100');
const L27 = require('../../server/lineup2027');

const SIZES = [25000, 50000, 100000, 150000];
// the approved table (owner + research report), per plan: 25K / 50K / 100K / 150K
const WANT = {
  starter: { price: [49, 79, 129, 179], reset: [35, 55, 90, 125], act: [129, 149, 199, 249], floor: [25, 40, 65, 90], first: [500, 1000, 1500, 2000], later: [750, 1500, 2000, 2500], life: [3750, 7500, 10000, 12500], keep: 20 },
  essential: { price: [99, 159, 239, 329], reset: [69, 111, 169, 229], act: [0, 0, 0, 0], floor: [50, 80, 120, 165], first: [750, 1250, 2000, 2500], later: [1000, 2000, 2500, 3000], life: [5000, 10000, 12500, 15000], keep: 20 },
  prime: { price: [149, 229, 339, 449], reset: [105, 160, 239, 315], act: [0, 0, 0, 0], floor: [75, 115, 170, 225], first: [1000, 1750, 2500, 3000], later: [1500, 2500, 3000, 3500], life: [7500, 12500, 15000, 17500], keep: 15 },
  instant: { price: [349, 499, 669, 829], reset: [null, null, null, null], act: [0, 0, 0, 0], floor: [175, 250, 335, 415], first: [750, 1500, 2000, 2500], later: [1000, 2000, 2500, 3000], life: [5000, 10000, 12500, 15000], keep: 25 }
};
const KEEP_AMT = (pl, i) => Math.round(WANT[pl].price[i] * WANT[pl].keep / 100);
// the catalog before the update (launch plans + Keep 100% on Instant), and after it
const OLD = K.addTo(P26.buildCatalog(DEFAULT_CATALOG)).cat;
const BUILT = L27.buildCatalog(OLD); const NEW = BUILT.cat;
const fundedAcct = (cat, plan, size, extra) => { const a = Object.assign({ id: 'FS-T', plan, size, kind: 'funded', phase: 'active', addons: [], perks: {}, payout_count: 0, paid_total: 0, today_pnl: 0, cycle_best: 0, cycle_win_days: 10, cycle_scalp: 0 }, extra || {});
  if (!a.rs) a.rs = R.snapshot(cat, plan, size); return Object.assign(a, R.initialState(cat, a)); };
const withProfit = (a, profit, best) => Object.assign({}, a, { balance: a.start_bal + profit, cycle_profit_start: a.start_bal, cycle_best: best != null ? best : profit * 0.15 });
const at = (a, n) => Object.assign({}, a, { payout_count: n });

// ---------- pure ----------
test('catalog: prices, resets, floors and activation fees for every plan and size; Starter first; version + 1', () => {
  assert.deepEqual(NEW.plans.map((p) => p.id), ['starter', 'essential', 'prime', 'instant']);
  assert.equal(NEW.version, OLD.version + 1);
  for (const [pl, w] of Object.entries(WANT)) { const p = NEW.plans.find((x) => x.id === pl);
    assert.deepEqual(p.sizes.map((z) => z.size), SIZES, pl);
    assert.deepEqual(p.sizes.map((z) => z.price), w.price, pl + ' price'); assert.deepEqual(p.sizes.map((z) => z.reset == null ? null : z.reset), w.reset, pl + ' reset');
    assert.deepEqual(p.sizes.map((z) => z.activation), w.act, pl + ' activation'); assert.deepEqual(p.sizes.map((z) => z.floor), w.floor, pl + ' floor (half the price)'); }
  const st = NEW.plans[0]; assert.equal(st.kind, 'evaluation'); assert.equal(st.short, 'Starter'); assert.deepEqual(st.platforms, NEW.plans[1].platforms);
  assert.equal(OLD.plans.some((p) => p.id === 'starter'), false, 'the catalog passed in is not changed');
});
test('catalog: Starter evaluation and funded rules are Essential\'s at each size, except the payout caps', () => {
  for (const z of SIZES) { const s = NEW.planRules.starter[z], e = NEW.planRules.essential[z];
    assert.deepEqual(s.eval, e.eval, 'eval ' + z);
    const { cap: c1, ...sf } = s.funded; const { cap: c2, ...ef } = e.funded; assert.deepEqual(sf, ef, 'funded ' + z); assert.notDeepEqual(c1, c2); }
});
test('catalog: caps and the live-review total per plan and size; 50% of profit on every funded rule set', () => {
  for (const [pl, w] of Object.entries(WANT)) SIZES.forEach((z, i) => { const f = NEW.planRules[pl][z].funded;
    assert.deepEqual(f.cap, { first: w.first[i], later: w.later[i], lifetime: w.life[i] }, `${pl} ${z}`); assert.equal(f.profitPct, 50, `${pl} ${z}`); });
  // nothing else in the funded rules moved on the existing plans (split, buffer, consistency, contracts...)
  for (const pl of ['essential', 'prime', 'instant']) for (const z of SIZES) { const { cap: a1, profitPct, ...n } = NEW.planRules[pl][z].funded; const { cap: a2, ...o } = OLD.planRules[pl][z].funded; assert.deepEqual(n, o, `${pl} ${z}`); assert.deepEqual(NEW.planRules[pl][z].eval, OLD.planRules[pl][z].eval, `${pl} ${z} eval`); }
});
test('catalog: add-ons: Keep 100% on every plan at 20/20/15/25%; Free Reset and Daily Payouts retired (kept, not for sale)', () => {
  const k = NEW.addons.split100; assert.deepEqual(k.pctBy, { starter: 20, essential: 20, prime: 15, instant: 25 }); assert.equal(k.forSale, undefined);
  for (const p of NEW.plans) assert.deepEqual(p.addons, ['split100'], p.id);
  for (const id of ['reset', 'daily']) { assert.equal(NEW.addons[id].forSale, false, id); assert.equal(NEW.addons[id].name, OLD.addons[id].name); assert.equal(NEW.addons[id].pct, OLD.addons[id].pct); }
});
test('catalog: Instant leaves the bundle; Starter, Essential and Prime stay in it', () => {
  for (const p of NEW.plans) assert.equal(!!(p.bundleOff && p.bundleOff.tier), p.id === 'instant', p.id);
});
test('payouts: up to 50% of the account\'s profit per request (gross, before the split), then the cap and the buffer', () => {
  // $3,000 profit on a 100K Essential funded account: 50% is $1,500 leaving the account = $1,350 at 90% (the cap, $2,000, is higher)
  const e = withProfit(fundedAcct(NEW, 'essential', 100000), 3000); const q = R.payoutQuote(NEW, e);
  assert.equal(q.ok, true, q.reasons.join(' | ')); assert.equal(q.max, 1350); assert.equal(q.profitPct, 50); assert.equal(q.profitMax, 1350); assert.equal(q.limitBy, 'profit');
  // the same account bought before the update: no such limit, $2,900 above the buffer x 90% = $2,610, then the old $2,000 cap
  const o = withProfit(fundedAcct(OLD, 'essential', 100000), 3000); const qo = R.payoutQuote(NEW, o); assert.equal(qo.max, 2000); assert.equal(qo.profitPct, null); assert.equal(qo.limitBy, null);
  // the cap still wins when it is lower: 50K Starter, $3,000 profit -> 50% = $1,350 net, first-3 cap $1,000
  const s = R.payoutQuote(NEW, withProfit(fundedAcct(NEW, 'starter', 50000), 3000)); assert.equal(s.max, 1000); assert.equal(s.limitBy, null);
  // the buffer still wins when it is tighter: $180 profit -> $80 above the $100 buffer (x 90% = $72) vs 50% = $90 x 90% = $81
  assert.equal(R.payoutQuote(NEW, withProfit(fundedAcct(NEW, 'essential', 50000), 180)).max, 72);
  // Instant: the 6% goal ($3,000 at 50K) and 50% of it = $1,500 gross = $1,350 net; the first-3 cap ($1,500) does not bind
  const i = R.payoutQuote(NEW, withProfit(fundedAcct(NEW, 'instant', 50000), 3000, 300)); assert.equal(i.ok, true, i.reasons.join(' | ')); assert.equal(i.max, 1350);
  // Prime's first payout at 100%: 50% of $3,000 = $1,500, all of it to the trader (cap $1,750)
  assert.equal(R.payoutQuote(NEW, withProfit(fundedAcct(NEW, 'prime', 50000), 3000)).max, 1500);
  // the profit is the whole account's (balance over the start), not the cycle's: $6,000 total, $1,000 this cycle
  const c = Object.assign(withProfit(fundedAcct(NEW, 'essential', 150000), 6000), { cycle_profit_start: 150000 + 5000, payout_count: 3, cycle_best: 100 });
  assert.equal(R.payoutQuote(NEW, c).profitMax, 2700); assert.equal(R.payoutQuote(NEW, c).max, 2700, '50% of $6,000 = $3,000 x 90%; cap after 3 is $3,000');
});
test('payouts: Prime\'s caps are tiered: payouts 1-3, then 4 onward, every size (and Starter\'s, Essential\'s, Instant\'s)', () => {
  for (const pl of Object.keys(WANT)) SIZES.forEach((z, i) => { const a = fundedAcct(NEW, pl, z);
    assert.deepEqual([0, 1, 2, 3, 4, 9].map((n) => R.rulesFor(NEW, at(a, n)).cap), [1, 1, 1, 2, 2, 2].map((k) => (k === 1 ? WANT[pl].first[i] : WANT[pl].later[i])), `${pl} ${z}`);
    assert.equal(R.rulesFor(NEW, a).lifetime, WANT[pl].life[i]); });
  // an older Prime account keeps its flat caps
  assert.deepEqual([0, 3].map((n) => R.rulesFor(NEW, at(fundedAcct(OLD, 'prime', 50000), n)).cap), [2500, 2500]);
});
test('Keep 100% on every plan: evaluation snapshot -> funded rules 100, 100, 100, then the plan\'s split; Prime extends its 100% first payout to 3', () => {
  for (const pl of ['starter', 'essential', 'prime']) for (const z of SIZES) {
    const ev = { id: 'FS-E', plan: pl, size: z, kind: 'evaluation', addons: ['split100'], rs: R.keep100Snap(R.snapshot(NEW, pl, z)) };
    const fr = R.fundedOf(NEW, ev); assert.equal(fr.splitFirst, 100); assert.equal(fr.splitFirstCount, 3);
    // the funded account opens with the evaluation's snapshot (core.activateFunded passes rs) and the carried add-on
    const f = fundedAcct(NEW, pl, z, { addons: R.carriedAddons(ev.addons), rs: ev.rs });
    assert.deepEqual([0, 1, 2, 3, 5].map((n) => R.rulesFor(NEW, at(f, n)).split), [100, 100, 100, 90, 90], `${pl} ${z}`);
    assert.equal(R.keep100Text(R.keep100Of(f, R.rulesFor(NEW, f))), 'Keep 100%: 3 of 3 payouts left');
    // without it: Prime keeps its own 100% first payout, the others 90%
    const plain = fundedAcct(NEW, pl, z); assert.deepEqual([0, 1, 3].map((n) => R.rulesFor(NEW, at(plain, n)).split), pl === 'prime' ? [100, 90, 90] : [90, 90, 90]);
  }
  // the evaluation's own rules are untouched by it
  const e0 = { plan: 'starter', size: 50000, kind: 'evaluation', rs: R.snapshot(NEW, 'starter', 50000) }; const e1 = Object.assign({}, e0, { rs: R.keep100Snap(e0.rs) });
  assert.deepEqual(R.rulesFor(NEW, e1), R.rulesFor(NEW, e0));
  // carried add-ons: everything but Free Reset (a reset counter on the evaluation only)
  assert.deepEqual(R.carriedAddons(['reset', 'daily', 'split100']), ['daily', 'split100']);
});
test('Funded Trader Agreement terms with Keep 100% match the payout engine (Starter and Essential): 5 winning days, consistency on', () => {
  const F = require('../../server/fills');
  for (const pl of ['starter', 'essential']) for (const z of SIZES) {
    const ev = { id: 'FS-E', plan: pl, size: z, kind: 'evaluation', addons: ['split100'], rs: R.keep100Snap(R.snapshot(NEW, pl, z)) };
    const fr = R.fundedOf(NEW, ev); assert.equal(fr.daily, false, 'Keep 100% is not Daily Payouts');
    const f = fundedAcct(NEW, pl, z, { addons: R.carriedAddons(ev.addons), rs: ev.rs, cycle_win_days: 1 });
    const q = R.payoutQuote(NEW, withProfit(f, 3000)); const win = q.checks.find((c) => c.k === 'win');
    const v = F.agreementVars(NEW, ev);
    assert.equal(v.payout_rule, `${win.need} winning days of $${fr.winDayMin}+ for each payout`, `${pl} ${z}`); assert.equal(win.need, 5);
    assert.ok(q.checks.some((c) => c.k === 'cons'), 'the consistency rule applies'); assert.equal(fr.consistency, 40);
    assert.equal(v.split, '100% on your first 3 payouts, then 90%'); assert.equal(v.split, R.splitText(R.rulesFor(NEW, f)));
  }
  // an older evaluation with Daily Payouts still quotes 1 winning day, as its funded account pays
  const d = { plan: 'essential', size: 50000, kind: 'evaluation', addons: ['daily'], rs: R.snapshot(OLD, 'essential', 50000) };
  assert.equal(R.fundedOf(NEW, d).daily, true); assert.match(F.agreementVars(NEW, d).payout_rule, /^1 winning day of/);
});
test('migration notes: owner prices, scheduled prices, compare-at prices and descriptions it overwrites or drops are recorded', () => {
  const c = JSON.parse(JSON.stringify(OLD)); const now = new Date('2026-12-10T12:00:00Z');
  const e50 = c.plans.find((p) => p.id === 'essential').sizes.find((z) => z.size === 50000); e50.price = 139; e50.sched = { price: 169, at: '2027-01-05T05:00:00Z' }; e50.compare = 150;
  const p25 = c.plans.find((p) => p.id === 'prime').sizes.find((z) => z.size === 25000); p25.sched = { price: 129, at: '2026-12-01T05:00:00Z' };
  const p50 = c.plans.find((p) => p.id === 'prime').sizes.find((z) => z.size === 50000); p50.sched = { price: 100, at: '2027-02-01T05:00:00Z' };
  c.addons.split100.desc = 'Owner wording';
  const got = L27.buildCatalog(c, now); const n = got.notes; const has = (what, pl, z) => n.some((x) => x.what === what && (!pl || (x.plan === pl && x.size === z)));
  assert.ok(has('price overwritten', 'essential', 50000)); assert.ok(has('scheduled price kept', 'essential', 50000));
  assert.deepEqual(got.cat.plans.find((p) => p.id === 'essential').sizes.find((z) => z.size === 50000).sched, { price: 169, at: '2027-01-05T05:00:00Z' }, 'a future schedule at or above the new floor stays');
  assert.ok(has('scheduled price already in force replaced', 'prime', 25000)); assert.equal(got.cat.plans.find((p) => p.id === 'prime').sizes.find((z) => z.size === 25000).sched, undefined);
  assert.ok(has('scheduled price dropped (below the new floor)', 'prime', 50000));
  assert.ok(has('compare-at price dropped (not above the new price)', 'essential', 50000));
  assert.equal(got.cat.addons.split100.desc, 'Owner wording'); assert.ok(has('Keep 100% description kept (owner text)'));
  assert.ok(has('Essential description replaced'));
  assert.deepEqual(BUILT.notes.filter((x) => x.what !== 'Essential description replaced'), [], 'from the launch catalog itself nothing else is overwritten');
});
test('migration: a catalog that already has Starter and per-plan Keep 100% prices is left alone', () => {
  assert.equal(L27.buildCatalog(NEW), null);
  const half = JSON.parse(JSON.stringify(NEW)); delete half.addons.split100.pctBy; assert.ok(L27.buildCatalog(half), 'Starter alone is not enough');
});
test('agreement email terms: caps with numbers, most per payout, and the activation fee, from the account\'s own rules', () => {
  const F = require('../../server/fills');
  const st = F.agreementVars(NEW, { id: 'X', plan: 'starter', size: 50000, kind: 'evaluation', addons: [], rs: R.snapshot(NEW, 'starter', 50000), fees: { price: 79, activation: 149, reset: 55 } });
  assert.equal(st.caps, '$1,000 on payouts 1 to 3, then $1,500'); assert.equal(st.per_payout, '50% of your profit'); assert.equal(st.fee_due, '$149, paid once after you sign');
  const pr = F.agreementVars(NEW, { id: 'X', plan: 'prime', size: 100000, kind: 'evaluation', addons: [], rs: R.snapshot(NEW, 'prime', 100000), fees: { price: 339, activation: 0, reset: 239 } });
  assert.equal(pr.caps, '$2,500 on payouts 1 to 3, then $3,000'); assert.equal(pr.fee_due, '');
  const old = F.agreementVars(NEW, { id: 'X', plan: 'prime', size: 50000, kind: 'evaluation', addons: [], rs: R.snapshot(OLD, 'prime', 50000), fees: { price: 219, activation: 0, reset: 155 } });
  assert.equal(old.caps, '$2,500'); assert.equal(old.per_payout, '', 'an older account has no 50% rule, so the agreement does not mention one');
});
test('activation notes: only for evaluation orders with a fee, said the same way everywhere', () => {
  const core0 = require('../../server/core');
  assert.deepEqual(core0.actNotes(NEW, [{ plan: 'starter', size: 50000, activation: 149 }], 'evaluation'), [{ fee: '+$149', amount: 149, txt: 'activation fee when you pass (not charged today)' }]);
  assert.deepEqual(core0.actNotes(NEW, [{ plan: 'essential', size: 50000, activation: 0 }], 'evaluation'), []);
  assert.deepEqual(core0.actNotes(NEW, [{ plan: 'starter', size: 50000, activation: 149 }], 'activation'), []);
  assert.equal(core0.actNotes(NEW, [{ plan: 'starter', size: 25000, activation: 129 }, { plan: 'prime', size: 50000, activation: 0 }], 'evaluation')[0].txt, 'activation fee on Starter $25K when you pass (not charged today)');
});
test('a second add-on can be switched on in the Catalog with no code change: a rule effect (consistency +N) goes into the snapshot once', () => {
  const def = { name: 'Relief', pct: 25, fx: { consistencyAdd: 10 } }; const s0 = R.snapshot(NEW, 'essential', 50000); const s = R.addonFxSnap(s0, 'relief', def);
  assert.equal(s.o.eval.consistency, 60); assert.equal(s.o.funded.consistency, 50); assert.equal(s0.o.eval.consistency, 50, 'a copy'); assert.ok(s.fx.relief);
  const p = R.addonFxSnap(R.snapshot(NEW, 'prime', 50000), 'relief', def); assert.equal(p.o.eval.consistency, 50); assert.equal(p.o.funded.consistency, null, 'no rule stays no rule');
  assert.equal(R.fxOf({ fx: { consistencyAdd: 80 } }), null, 'out of range'); assert.equal(R.fxOf({ fx: { somethingElse: 1 } }), null, 'unknown keys are ignored');
  assert.equal(R.addonFxSnap(s0, 'x', { name: 'No Effect' }), s0, 'no effect: the same snapshot');
});
test('accounts sold before: the same rules and payout quotes under the new catalog as under the old one', () => {
  for (const pl of ['essential', 'prime', 'instant']) for (const z of SIZES) for (const addons of [[], pl === 'instant' ? ['split100'] : ['daily']]) {
    let a = fundedAcct(OLD, pl, z, { addons }); if (addons.includes('split100')) a.rs = R.keep100Snap(a.rs);
    for (const n of [0, 2, 3, 6]) { const x = withProfit(at(a, n), 2500); assert.deepEqual(R.rulesFor(NEW, x), R.rulesFor(OLD, x), `${pl} ${z} ${addons} ${n}`); assert.deepEqual(R.payoutQuote(NEW, x), R.payoutQuote(OLD, x)); }
    if (pl !== 'instant') { const e = { plan: pl, size: z, kind: 'evaluation', payout_count: 0, rs: R.snapshot(OLD, pl, z), addons }; assert.deepEqual(R.rulesFor(NEW, e), R.rulesFor(OLD, e)); assert.deepEqual(R.fundedOf(NEW, e), R.fundedOf(OLD, e)); }
  }
});

// ---------- with the database ----------
// Once the catalog sells the perps plans (server/lineupperps.js), the 2027 lineup is retired (its plans are no longer for sale):
// the database and HTTP checks below only run on a database that still has the 2027 lineup live. The pure checks above always run.
let PERPS_LIVE = null;
const perpsLive = async () => { if (PERPS_LIVE == null) { const c = await require('../../server/db').one('SELECT data FROM catalog WHERE id=1'); PERPS_LIVE = require('../../server/catalog').isPerpsCatalog(c && c.data); } return PERPS_LIVE; };
const RETIRED = 'the catalog sells the perps plans (lineupperps): the 2027 lineup is retired';
const dbt = (name, fn) => test(name, { skip: !DB_OK && 'needs a local DATABASE_URL' }, async (t) => { if (await perpsLive()) return t.skip(RETIRED); return fn(t); });
const e2e = (name, fn) => test(name, { skip: !E2E && 'needs FS_E2E (a running lane) and a local DATABASE_URL' }, async (t) => { if (await perpsLive()) return t.skip(RETIRED); return fn(t); });
const db = require('../../server/db');
const core = DB_OK ? require('../../server/core') : null;
const PAY = DB_OK ? require('../../server/payments') : null;
const TAG = 'L27-' + Date.now().toString(36).toUpperCase();
const made = { users: [], accounts: [], orders: [] };
const WALLET = '0x' + 'ab'.repeat(20);
async function mkUser(n, o = {}) {
  const u = await db.one(`INSERT INTO users(tid,email,pass_hash,first,last,role,status,kyc_status,verified,mfa_on,country,points) VALUES($1,$2,'x','Lineup',$3,$4,'active','verified',true,false,'United States',100000) RETURNING id`,
    [`${TAG}-${n}`, `${TAG.toLowerCase()}-${n}@example.invalid`, n, o.role || 'trader']);
  made.users.push(u.id);
  const m = await db.one("INSERT INTO payout_methods(user_id,rail,label,is_default,unlock_at) VALUES($1,'USDC',$2,true,now()-interval '3 days') RETURNING id", [u.id, WALLET]);
  return { id: u.id, method: m.id, tid: `${TAG}-${n}`, email: `${TAG.toLowerCase()}-${n}@example.invalid`, first: 'Lineup' };
}
async function mkSession(uid, mfa) { const t = 'l7' + crypto.randomBytes(16).toString('hex'); await db.q("INSERT INTO sessions(token,hashed,user_id,ua,ip,expires_at,mfa) VALUES($1,true,$2,'lineup2027 test','127.0.0.1',now()+interval '1 hour',$3)", [crypto.createHash('sha256').update(t).digest('hex'), uid, !!mfa]); return t; }
const quiet = (ids) => db.q("UPDATE accounts SET sim = COALESCE(sim,'{}'::jsonb) || '{\"activity\":1e-9}'::jsonb WHERE id = ANY($1)", [ids]);
// A paid order priced by core.priceCart and fulfilled by core.fulfilOrder, as the payment path does
async function buy(uid, items, kind) {
  const pr = await core.priceCart(items); const code = await core.ordCode();
  const o = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,provider,pay_method,paid_at,meta) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'paid','test','Test Card',now(),'{}') RETURNING id, code", [code, uid, kind || 'evaluation', JSON.stringify(pr.lines), JSON.stringify(pr.items), pr.subtotal, pr.discount, pr.total]);
  made.orders.push(o.id); const f = await core.fulfilOrder(o.id); made.accounts.push(...f.accounts); await quiet(f.accounts);
  return { code: o.code, id: o.id, accounts: f.accounts, priced: pr };
}
const row = (id) => db.one('SELECT * FROM accounts WHERE id=$1', [id]);
const pass = (id) => db.q("UPDATE accounts SET phase='passed', passed_at=now(), balance=start_bal+3200, days_traded=5, steps=jsonb_build_object('passed', now()::text) WHERE id=$1", [id]);
async function withCatalog(change, fn) {
  const before = (await db.one('SELECT data FROM catalog WHERE id=1')).data; const c = JSON.parse(JSON.stringify(before)); change(c);
  await db.q('UPDATE catalog SET data=$1 WHERE id=1', [c]); await core.catalog(true);
  try { return await fn(); } finally { await db.q('UPDATE catalog SET data=$1 WHERE id=1', [before]); await core.catalog(true); }
}
const item = (plan, size, addons, qty) => ({ plan, size, platform: 'Tradovate', addons: addons || [], qty: qty || 1 });
const line = (pr, label) => pr.lines.find((l) => l.label === label);
const disc = (pr) => Math.round(pr.lines.filter((l) => l.kind === 'discount').reduce((t, l) => t - l.amount, 0) * 100) / 100;

let T, STAFF;
test.before(async () => { if (!DB_OK || await perpsLive()) return; T = await mkUser('trader'); STAFF = await mkUser('staff', { role: 'admin' }); });
test.after(async () => {
  if (DB_OK) {
    const kids = (await db.all('SELECT id FROM accounts WHERE parent_id = ANY($1)', [made.accounts]).catch(() => [])).map((x) => x.id); const ids = made.accounts.concat(kids); const uids = made.users;
    try {
      for (const t of ['payouts', 'trades', 'days', 'trades_reset', 'days_reset']) await db.q(`DELETE FROM ${t} WHERE account_id = ANY($1)`, [ids]).catch((e) => console.error('cleanup', t, e.message));
      await db.q('DELETE FROM accounts WHERE parent_id = ANY($1)', [ids]).catch((e) => console.error('cleanup funded', e.message));
      await db.q('DELETE FROM accounts WHERE id = ANY($1)', [ids]).catch((e) => console.error('cleanup accounts', e.message));
      for (const t of ['user_packs', 'orders', 'sessions', 'notifications', 'points_log', 'payout_methods', 'coupons']) await db.q(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [uids]).catch((e) => console.error('cleanup', t, e.message));
      await db.q('DELETE FROM users WHERE id = ANY($1)', [uids]).catch((e) => console.error('cleanup users (left in place)', e.message));
    } catch (e) { console.error('cleanup', e.message); }
  }
  try { await db.pool.end(); } catch (e) { /* no database */ }
});

dbt('migration: applied once with a Versions entry for before and after; a second run changes nothing', async () => {
  const k = await db.one('SELECT v FROM kv WHERE k=$1', [L27.KEY]); assert.ok(k && k.v.version, 'ran on this database'); const cat = await core.catalog(true);
  assert.ok(cat.version >= k.v.version); assert.deepEqual(cat.plans.map((p) => p.id).slice(0, 4), ['starter', 'essential', 'prime', 'instant']);
  const vers = (await db.one("SELECT v FROM kv WHERE k='store.catalog.versions'")).v; const before = vers.find((x) => Number(x.v) === Number(k.v.from)); const after = vers.find((x) => Number(x.v) === Number(k.v.version));
  assert.ok(before && before.cat && !before.cat.plans.some((p) => p.id === 'starter'), 'the catalog from before is there to roll back to'); assert.ok(after && /2027 lineup/.test(after.text));
  assert.equal(await L27.run(), false); assert.equal((await core.catalog(true)).version, cat.version);
});
dbt('migration: two servers starting together apply it once; never re-applied over a later edit (or a roll back)', async () => {
  const key = await db.one('SELECT v FROM kv WHERE k=$1', [L27.KEY]); const vk = await db.one("SELECT v FROM kv WHERE k='store.catalog.versions'"); const vers0 = vk ? vk.v : [];
  const old = vers0.find((x) => Number(x.v) === Number(key.v.from)).cat;
  // the catalog rolled back to before the update (as Catalog > Versions would), with an owner edit on top
  await withCatalog((c) => { Object.keys(c).forEach((x) => delete c[x]); Object.assign(c, JSON.parse(JSON.stringify(old)), { version: 900 }); c.plans.find((p) => p.id === 'essential').desc = 'Owner edit'; }, async () => {
    try {
      assert.equal(await L27.run(), false, 'already ran: the roll back and the edit stay'); assert.equal((await core.catalog(true)).version, 900);
      // a database from before the update: two servers start at once, exactly one applies it
      await db.q('DELETE FROM kv WHERE k=$1', [L27.KEY]);
      const got = await Promise.all([L27.run(), L27.run()]); assert.deepEqual(got.filter(Boolean).length, 1, JSON.stringify(got));
      const c = await core.catalog(true); assert.equal(c.version, 901); assert.equal(c.plans[0].id, 'starter'); assert.equal(c.plans.filter((p) => p.id === 'starter').length, 1);
      assert.equal(c.plans.find((p) => p.id === 'essential').desc, 'Owner edit', 'an edited description that does not claim "lowest price" is kept');
      assert.equal(await L27.run(), false);
    } finally {
      await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [L27.KEY, JSON.stringify(key.v)]);
      await db.q("INSERT INTO kv(k,v) VALUES('store.catalog.versions',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify(vers0)]);
    }
  });
});
dbt('prices: every plan and size, alone and with Keep 100% at its plan\'s percent (core.priceCart)', async () => {
  for (const [pl, w] of Object.entries(WANT)) for (let i = 0; i < 4; i++) {
    const pr = await core.priceCart([item(pl, SIZES[i])]); assert.equal(pr.total, w.price[i], `${pl} ${SIZES[i]}`); assert.equal(pr.items[0].activation, w.act[i]); assert.equal(pr.items[0].reset, w.reset[i] == null ? Math.round(w.price[i] * 0.7) : w.reset[i]);
    const k = await core.priceCart([item(pl, SIZES[i], ['split100'])]); assert.equal(line(k, 'Keep 100%').amount, KEEP_AMT(pl, i), `${pl} ${SIZES[i]} keep`); assert.equal(k.total, w.price[i] + KEEP_AMT(pl, i));
  }
});
dbt('bundles: Starter, Essential and Prime in the ladder (each plan on its own); Instant out', async () => {
  const s2 = await core.priceCart([item('starter', 50000, [], 2)]); assert.equal(disc(s2), 8); assert.equal(s2.total, 150); // $7.90 off, the line rounded down to whole dollars (owner, Dec 4)
  const e3 = await core.priceCart([item('essential', 50000, [], 3)]); assert.equal(disc(e3), 40); assert.equal(e3.total, 437); // $15.90 + $23.85 off, the line ($437.25) rounded down
  const i2 = await core.priceCart([item('instant', 50000, [], 2)]); assert.equal(disc(i2), 0); assert.equal(i2.total, 998);
  const mix = await core.priceCart([item('starter', 50000), item('essential', 50000)]); assert.equal(disc(mix), 0, 'each plan counts on its own');
});
dbt('promo codes: capped at 30%, never below the floor (half the price); the activation fee is never in the order', async () => {
  await withCatalog((c) => { c.promos = (c.promos || []).concat([{ code: TAG + 'P', name: 'Lineup Test', pct: 50, active: true, plans: [] }, { code: TAG + 'F', name: 'Lineup Fixed', vtype: 'fixed', value: 60, active: true, plans: [] }, { code: TAG + 'S', name: 'Lineup Starter', pct: 20, active: true, plans: ['starter'] }]); }, async () => {
    const p = await core.priceCart([item('starter', 50000)], { promo: TAG + 'P' }); assert.equal(disc(p), 24, '30% cap, not 50%'); assert.equal(p.total, 55, '$55.30 rounded down');
    const f = await core.priceCart([item('starter', 50000)], { promo: TAG + 'F' }); assert.equal(f.total, 40, '$60 off stops at the $40 floor');
    const f25 = await core.priceCart([item('starter', 25000)], { promo: TAG + 'F' }); assert.equal(f25.total, 25);
    const e = await core.priceCart([item('essential', 50000)], { promo: TAG + 'F' }); assert.equal(e.total, 99);
    const s = await core.priceCart([item('starter', 100000)], { promo: TAG + 'S' }); assert.equal(s.total, 103, '$103.20 rounded down');
    await assert.rejects(core.priceCart([item('prime', 50000)], { promo: TAG + 'S' }), /does not apply/);
    // with a bundle: the code first, then the ladder, everything together at most 50% of list
    const b = await core.priceCart([item('starter', 25000, [], 5)], { promo: TAG + 'P' }); assert.ok(disc(b) <= Math.floor(5 * 49 / 2), String(disc(b))); assert.ok(Number.isInteger(b.total), String(b.total));
    for (const x of [p, f, s, b]) assert.equal(x.lines.some((l) => /activation/i.test(l.label)), false);
  });
});
dbt('retired add-ons: not for sale at checkout or on a reset; the definitions stay', async () => {
  const cat = await core.catalog(true); assert.equal(cat.addons.reset.forSale, false); assert.equal(cat.addons.daily.forSale, false);
  for (const pl of ['starter', 'essential', 'prime']) { const pr = await core.priceCart([item(pl, 50000, ['reset', 'daily'])]); assert.deepEqual(pr.items[0].addons, []); assert.equal(pr.lines.some((l) => l.kind === 'addon'), false); assert.equal(pr.notes.length, 2, pl); }
  // even listed on a plan by hand, a retired add-on is not sold
  await withCatalog((c) => { c.plans.find((p) => p.id === 'essential').addons.push('daily'); }, async () => { const pr = await core.priceCart([item('essential', 50000, ['daily'])]); assert.deepEqual(pr.items[0].addons, []); });
  const b = await buy(T.id, [item('essential', 25000)]); const q = await PAY.quoteReset({ id: T.id }, { account: b.accounts[0], addons: ['reset', 'daily'] });
  assert.deepEqual(q.addons, []); assert.equal(q.total, 69, 'the reset alone, at the Essential 25K reset price');
});
dbt('old accounts keep their retired add-ons: Daily Payouts pays after 1 winning day, a Free Reset still covers the reset', async () => {
  const cat = await core.catalog(true);
  const d = await db.tx((c) => core.createAccount(c, { userId: T.id, plan: 'essential', size: 50000, platform: 'Tradovate', addons: ['daily'], kind: 'funded', rs: R.snapshot(OLD, 'essential', 50000), fees: { price: 149, activation: 0, reset: 105 } })); made.accounts.push(d); await quiet([d]);
  await db.q('UPDATE accounts SET balance=start_bal+800, cycle_profit_start=start_bal, cycle_win_days=1, cycle_best=800, today_pnl=0 WHERE id=$1', [d]);
  const q = R.payoutQuote(cat, await row(d)); assert.equal(q.ok, true, q.reasons.join(' | ')); assert.equal(q.checks.find((c) => c.k === 'win').need, 1); assert.equal(q.profitPct, null, 'no 50% rule on it'); assert.equal(q.max, 630);
  const ev = await db.tx((c) => core.createAccount(c, { userId: T.id, plan: 'essential', size: 50000, platform: 'Tradovate', addons: ['reset'], rs: R.snapshot(OLD, 'essential', 50000), fees: { price: 149, activation: 0, reset: 105 } })); made.accounts.push(ev); await quiet([ev]);
  assert.equal((await row(ev)).free_resets, 1);
  await db.q("UPDATE accounts SET phase='breached', breached_at=now() WHERE id=$1", [ev]);
  const r = await PAY.quoteReset({ id: T.id }, { account: ev }); assert.equal(r.total, 0); assert.ok(r.lines.some((l) => l.label === 'Free Reset (your add-on)'));
  assert.equal(r.lines[0].amount, 105, 'the reset price it was sold with, not today\'s $111');
});
dbt('Starter: the activation fee is charged only after a pass, after the agreement; the funded account opens only once it is paid', async () => {
  const b = await buy(T.id, [item('starter', 50000)]); const id = b.accounts[0]; let a = await row(id);
  assert.deepEqual(a.fees, { price: 79, activation: 149, reset: 55 }); assert.equal(a.kind, 'evaluation');
  const U = { id: T.id, email: T.email, first: T.first, tid: T.tid };
  await assert.rejects(PAY.createActivationOrder(U, { account: id }), /not waiting for activation/, 'not before passing');
  await pass(id);
  await assert.rejects(PAY.createActivationOrder(U, { account: id }), /Sign the funded agreement first/);
  const sg = await core.signAgreement(T.id, id); assert.deepEqual(sg, { activation: 149 }); assert.equal(await db.one('SELECT 1 FROM accounts WHERE parent_id=$1', [id]), null, 'signing alone opens nothing');
  const st = await db.tx((c) => core.fundState(c, Object.assign({}, a, { phase: 'passed', steps: { agreement: 'x' } }))); assert.deepEqual(st.need, ['fee']);
  const o = await PAY.createActivationOrder(U, { account: id }); assert.equal(o.total, 149);
  const again = await PAY.createActivationOrder(U, { account: id }); assert.equal(again.code, o.code, 'the same unpaid order is reused');
  const ord = await db.one('SELECT * FROM orders WHERE code=$1', [o.code]); made.orders.push(ord.id); assert.equal(ord.kind, 'activation'); assert.equal(ord.status, 'pending'); assert.equal(ord.lines[0].label, '$50K Starter · Activation Fee');
  assert.equal(await db.one('SELECT 1 FROM accounts WHERE parent_id=$1', [id]), null, 'unpaid: no funded account');
  // a fulfil call on the unpaid order does nothing
  const f0 = await core.fulfilOrder(ord.id); assert.equal(f0.already, true); assert.equal(await db.one('SELECT 1 FROM accounts WHERE parent_id=$1', [id]), null);
  await db.q("UPDATE orders SET status='paid', paid_at=now(), provider='test' WHERE id=$1", [ord.id]); const f = await core.fulfilOrder(ord.id);
  const kid = await db.one('SELECT * FROM accounts WHERE parent_id=$1', [id]); assert.ok(kid, 'paid: funded account opened'); assert.deepEqual(f.accounts, [kid.id]); made.accounts.push(kid.id); await quiet([kid.id]);
  assert.equal(kid.kind, 'funded'); assert.equal(kid.plan, 'starter'); assert.deepEqual(kid.rs, (await row(id)).rs); assert.ok(kid.steps.activation);
  a = await row(id); assert.equal(a.phase, 'closed');
  const fr = R.rulesFor(await core.catalog(true), kid); assert.equal(fr.capFirst, 1000); assert.equal(fr.capLater, 1500); assert.equal(fr.profitPct, 50); assert.equal(fr.split, 90);
  // the audit log has the signature with the fee due
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='account.agreement' AND target=$1 AND (meta->>'fee')::int=149", [id]));
  // a plan with no fee: signing opens the funded account at once, and there is no activation order to make
  const e = await buy(T.id, [item('essential', 25000)]); await pass(e.accounts[0]);
  await assert.rejects(db.tx(async () => PAY.createActivationOrder(U, { account: e.accounts[0] })), /Sign the funded agreement first|no activation fee/);
  const se = await core.signAgreement(T.id, e.accounts[0]); assert.ok(se.funded); made.accounts.push(se.funded);
});
dbt('Keep 100% on an evaluation: bought with it, kept through a reset, carried to the funded account (100% x3 then 90%)', async () => {
  const b = await buy(T.id, [item('starter', 25000, ['split100'])]); const id = b.accounts[0]; let a = await row(id);
  assert.deepEqual(a.addons, ['split100']); assert.ok(a.rs.keep100); assert.equal(a.rs.o.funded.splitFirstCount, 3); assert.equal(b.priced.total, 49 + 10);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='account.keep100' AND target=$1", [id]));
  await db.q("UPDATE accounts SET phase='breached', breached_at=now() WHERE id=$1", [id]);
  await db.tx((c) => core.resetAccount(c, id, T.id, 35, [])); a = await row(id); assert.equal(a.phase, 'active'); assert.deepEqual(a.addons, ['split100']); assert.ok(a.rs.keep100, 'the reset keeps the snapshot');
  await pass(id); await core.signAgreement(T.id, id);
  const o = await PAY.createActivationOrder({ id: T.id, email: T.email, first: T.first }, { account: id }); assert.equal(o.total, 129);
  const ord = await db.one('SELECT id FROM orders WHERE code=$1', [o.code]); made.orders.push(ord.id); await db.q("UPDATE orders SET status='paid', paid_at=now(), provider='test' WHERE id=$1", [ord.id]); await core.fulfilOrder(ord.id);
  const kid = await db.one('SELECT * FROM accounts WHERE parent_id=$1', [id]); made.accounts.push(kid.id); await quiet([kid.id]);
  assert.deepEqual(kid.addons, ['split100']); const cat = await core.catalog(true);
  assert.deepEqual([0, 1, 2, 3].map((n) => R.rulesFor(cat, Object.assign({}, kid, { payout_count: n })).split), [100, 100, 100, 90]);
  assert.equal(await db.one("SELECT 1 FROM audit WHERE action='account.keep100' AND target=$1", [kid.id]), null, 'logged once, at purchase');
  // a Prime evaluation with it: 100% on the first 3 (Prime alone: the first only)
  const p = await buy(T.id, [item('prime', 50000, ['split100'])]); assert.equal(p.priced.total, 229 + 34); const pr = await row(p.accounts[0]);
  const f = R.fundedOf(cat, pr); assert.equal(f.splitFirst, 100); assert.equal(f.splitFirstCount, 3);
});
dbt('activation orders: one per account even with calls at once; refused while a payment is held; a stray second payment is held for Finance', async () => {
  const U = { id: T.id, email: T.email, first: T.first, tid: T.tid };
  const b = await buy(T.id, [item('starter', 25000)]); const id = b.accounts[0]; await pass(id); await core.signAgreement(T.id, id);
  const r = await Promise.all([1, 2, 3, 4].map(() => PAY.createActivationOrder(U, { account: id })));
  assert.equal(new Set(r.map((x) => x.code)).size, 1, 'the same order for every call');
  const all = await db.all("SELECT * FROM orders WHERE kind='activation' AND meta->>'account'=$1", [id]); all.forEach((o) => made.orders.push(o.id)); assert.equal(all.filter((o) => o.status === 'pending').length, 1);
  // a payment held for review on it: no new payable order
  await db.q("UPDATE orders SET meta = meta || '{\"payReview\":{\"why\":\"test\"}}'::jsonb WHERE code=$1", [r[0].code]);
  await assert.rejects(PAY.createActivationOrder(U, { account: id }), /already arrived/);
  await db.q("UPDATE orders SET meta = meta - 'payReview' WHERE code=$1", [r[0].code]);
  // a second pending order from before the lock (made by hand): the first is paid and opens the funded account; the second payment is held
  const o2 = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,meta) VALUES($1,$2,'activation',$3,'[]',129,0,129,$4) RETURNING *", [await core.ordCode(), T.id, JSON.stringify([{ label: 'dup', amount: 129, kind: 'plan' }]), JSON.stringify({ account: id })]); made.orders.push(o2.id);
  const o1 = await db.one('SELECT * FROM orders WHERE code=$1', [r[0].code]);
  const charged = { amount: 12900, currency: 'usd' };
  assert.notEqual(await PAY.markPaid(o1, 'test', 'ref1-' + TAG, 'Test Card', null, charged), 'review');
  const kid = await db.one('SELECT id FROM accounts WHERE parent_id=$1', [id]); assert.ok(kid); made.accounts.push(kid.id); await quiet([kid.id]);
  assert.equal(await PAY.markPaid(o2, 'test', 'ref2-' + TAG, 'Test Card', null, charged), 'review');
  const h = await db.one('SELECT status, meta FROM orders WHERE id=$1', [o2.id]); assert.equal(h.status, 'pending'); assert.match(h.meta.payReview.why, /no longer waiting for its activation fee .*already paid.*Refund this payment/);
  assert.equal((await db.all('SELECT id FROM accounts WHERE parent_id=$1', [id])).length, 1, 'still one funded account');
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='order.payreview' AND target=$1", [o2.code]));
});
dbt('migration: a claim left by a server that stopped part way is retried after 10 minutes, by one server; a fresh one is not', async () => {
  const key = await db.one('SELECT v FROM kv WHERE k=$1', [L27.KEY]); const vk = await db.one("SELECT v FROM kv WHERE k='store.catalog.versions'"); const vers0 = vk ? vk.v : [];
  const old = vers0.find((x) => Number(x.v) === Number(key.v.from)).cat;
  await withCatalog((c) => { Object.keys(c).forEach((x) => delete c[x]); Object.assign(c, JSON.parse(JSON.stringify(old)), { version: 950 }); }, async () => {
    try {
      await db.q('UPDATE kv SET v=$2 WHERE k=$1', [L27.KEY, JSON.stringify({ at: new Date(Date.now() - 60000).toISOString(), started: true })]);
      assert.equal(await L27.run(), false, 'a fresh claim is left alone'); assert.equal((await core.catalog(true)).version, 950);
      await db.q('UPDATE kv SET v=$2 WHERE k=$1', [L27.KEY, JSON.stringify({ at: new Date(Date.now() - L27.STALE_MS - 60000).toISOString(), started: true })]);
      const got = await Promise.all([L27.run(), L27.run()]); assert.equal(got.filter(Boolean).length, 1);
      const k2 = (await db.one('SELECT v FROM kv WHERE k=$1', [L27.KEY])).v; assert.equal(k2.version, 951); assert.ok(k2.notes, 'notes recorded'); assert.equal((await core.catalog(true)).plans[0].id, 'starter');
    } finally {
      await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [L27.KEY, JSON.stringify(key.v)]);
      await db.q("INSERT INTO kv(k,v) VALUES('store.catalog.versions',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify(vers0)]);
    }
  });
});
dbt('fees backfill: from the order line, or the evaluation for a funded account; otherwise skipped and listed', async () => {
  const b = await buy(T.id, [item('essential', 50000)]); const id = b.accounts[0]; await pass(id); const s = await core.signAgreement(T.id, id); made.accounts.push(s.funded);
  const loose = await db.tx((c) => core.createAccount(c, { userId: T.id, plan: 'prime', size: 25000, platform: 'Tradovate', addons: [] })); made.accounts.push(loose); await quiet([s.funded, loose]);
  await db.q('UPDATE accounts SET fees=NULL WHERE id = ANY($1)', [[id, s.funded, loose]]);
  const f = await L27.backfillFees(); const by = Object.fromEntries(f.filled.map((x) => [x.id, x.from]));
  assert.equal(by[id], 'order line'); assert.deepEqual((await row(id)).fees, { price: 159, activation: 0, reset: 111 });
  assert.ok(f.skipped.includes(s.funded) || by[s.funded] === 'evaluation ' + id, 'the funded account: from its evaluation once that has fees');
  assert.ok(f.skipped.includes(loose), 'no order, no evaluation: skipped, not guessed'); assert.equal((await row(loose)).fees, null);
  const again = await L27.backfillFees(); if (by[s.funded] == null) assert.ok(again.filled.some((x) => x.id === s.funded));
  assert.deepEqual((await row(s.funded)).fees, { price: 159, activation: 0, reset: 111 });
  const k = (await db.one('SELECT v FROM kv WHERE k=$1', [L27.FEES_KEY])).v; assert.ok(k.skipped.includes(loose));
  await db.q('UPDATE accounts SET fees=$2 WHERE id=$1', [loose, JSON.stringify({ price: 149, activation: 0, reset: 105 })]);
});
const outbox = (uid, tpl) => db.all('SELECT id, subject, body FROM outbox WHERE user_id=$1 AND template=$2 ORDER BY id', [uid, tpl]);
const bells = (uid, re) => db.all('SELECT title, body FROM notifications WHERE user_id=$1 ORDER BY id', [uid]).then((r) => r.filter((x) => re.test(x.title)));
const settle = () => new Promise((r) => setTimeout(r, 400));
dbt('reminders for a passed account: agreement at 1 and 3 days, activation fee at 1, 3 and 7 days, each once, stopping after payment', async () => {
  const AU = require('../../server/automations'); const U2 = await mkUser('remind'); const cat = await core.catalog(true);
  const b = await buy(U2.id, [item('starter', 50000)]); const id = b.accounts[0]; await pass(id);
  const at = (days) => new Date(Date.now() - days * 864e5 - 60000).toISOString();
  const R1 = async () => AU.passedReminders(await row(id), cat);
  assert.equal(await R1(), '', 'not yet a day');
  await db.q('UPDATE accounts SET passed_at=$2 WHERE id=$1', [id, at(1)]); assert.equal(await R1(), 'agreeremind'); assert.equal(await R1(), '', 'once');
  await db.q('UPDATE accounts SET passed_at=$2 WHERE id=$1', [id, at(3)]); assert.equal(await R1(), 'agreeremind'); assert.equal(await R1(), '');
  await db.q('UPDATE accounts SET passed_at=$2 WHERE id=$1', [id, at(9)]); assert.equal(await R1(), '', 'no third agreement reminder');
  await settle(); const ag = await outbox(U2.id, 'agreeremind'); assert.equal(ag.length, 2); assert.match(ag[0].subject, /waiting for your signature/); assert.match(ag[0].body, /\$149 activation fee/);
  assert.equal((await bells(U2.id, /^Sign your funded agreement/)).length, 2);
  // signing: the Activation Fee Due email and the bell
  await core.signAgreement(U2.id, id); await settle();
  assert.equal((await outbox(U2.id, 'actfee')).length, 1); assert.match((await outbox(U2.id, 'actfee'))[0].subject, /^Last step: pay the \$149 activation fee$/);
  assert.equal((await bells(U2.id, /^Pay the activation fee/)).length, 1);
  const sign = async (days) => { const a = await row(id); await db.q('UPDATE accounts SET steps=$2 WHERE id=$1', [id, Object.assign({}, a.steps, { agreement: at(days) })]); };
  assert.equal(await R1(), '', 'just signed');
  await sign(1); assert.equal(await R1(), 'actremind'); assert.equal(await R1(), '');
  await sign(3); assert.equal(await R1(), 'actremind'); assert.equal(await R1(), '');
  // a payment held for review: no more reminders while it is checked
  const o = await PAY.createActivationOrder({ id: U2.id, email: U2.email, first: 'Lineup' }, { account: id }); const ord = await db.one('SELECT * FROM orders WHERE code=$1', [o.code]); made.orders.push(ord.id);
  await db.q("UPDATE orders SET meta = meta || '{\"payReview\":{\"why\":\"test\"}}'::jsonb WHERE id=$1", [ord.id]); await sign(7); assert.equal(await R1(), '', 'held payment: no reminder');
  await db.q("UPDATE orders SET meta = meta - 'payReview' WHERE id=$1", [ord.id]); assert.equal(await R1(), 'actremind', 'the 7-day one'); assert.equal(await R1(), '');
  await settle(); const ar = await outbox(U2.id, 'actremind'); assert.equal(ar.length, 3); assert.match(ar[0].subject, /^Reminder: your funded account is waiting \(\$149 activation fee\)$/);
  assert.equal((await bells(U2.id, /^Pay the activation fee/)).length, 4, 'the sign bell and 3 reminders');
  // paid: the account closes and nothing more is sent
  await PAY.markPaid(await db.one('SELECT * FROM orders WHERE id=$1', [ord.id]), 'test', 'rem-' + TAG, 'Test Card', null, { amount: 14900, currency: 'usd' });
  const kid = await db.one('SELECT id FROM accounts WHERE parent_id=$1', [id]); made.accounts.push(kid.id); await quiet([kid.id]);
  await sign(30); assert.equal(await R1(), ''); assert.equal((await row(id)).phase, 'closed');
  // the trader's Progress Emails switch off: the bell still comes, the email does not
  const U3 = await mkUser('remind2'); await db.q(`UPDATE users SET settings = COALESCE(settings,'{}'::jsonb) || '{"nEmail":false}'::jsonb WHERE id=$1`, [U3.id]);
  const b3 = await buy(U3.id, [item('starter', 25000)]); await pass(b3.accounts[0]); await db.q('UPDATE accounts SET passed_at=$2 WHERE id=$1', [b3.accounts[0], at(1)]);
  assert.equal(await AU.passedReminders(await row(b3.accounts[0]), cat), 'agreeremind'); await settle();
  assert.equal((await outbox(U3.id, 'agreeremind')).length, 0); assert.equal((await bells(U3.id, /^Sign your funded agreement/)).length, 1);
  // a plan with no fee: signing opens the funded account, so there is never a fee reminder
  const e = await buy(U2.id, [item('essential', 25000)]); await pass(e.accounts[0]); await db.q('UPDATE accounts SET passed_at=$2 WHERE id=$1', [e.accounts[0], at(1)]);
  assert.equal(await AU.passedReminders(await row(e.accounts[0]), cat), 'agreeremind'); await settle(); assert.doesNotMatch((await outbox(U2.id, 'agreeremind')).slice(-1)[0].body, /activation fee/);
});
dbt('refund email says what closed; receipt, Billing and the order page carry the activation note', async () => {
  const U4 = await mkUser('refund'); const b = await buy(U4.id, [item('starter', 50000)]); const id = b.accounts[0];
  const html = PAY.receiptHtml({ o: await db.one('SELECT * FROM orders WHERE id=$1', [b.id]), u: await db.one('SELECT * FROM users WHERE id=$1', [U4.id]), co: await require('../../server/mail').company(), staff: false });
  assert.match(html, /<p class="act"><b>\+\$149<\/b><span>activation fee when you pass \(not charged today\)<\/span><\/p>/); assert.match(html, /@<wbr>example\.invalid/);
  const go = await PAY.getOrder({ id: U4.id, email: U4.email }, b.code); assert.deepEqual(go.act.map((x) => x.fee), ['+$149']);
  const tr = await require('../../server/trader').boot({ id: U4.id, email: U4.email, first: 'Lineup', role: 'trader' }, null, '').catch(() => null);
  if (tr) assert.deepEqual(tr.ORDERS.find((x) => x.id === b.code).act, [{ fee: '+$149', txt: 'activation fee when you pass (not charged today)' }]);
  await pass(id); await core.signAgreement(U4.id, id);
  const o = await PAY.createActivationOrder({ id: U4.id, email: U4.email, first: 'Lineup' }, { account: id }); const ord = await db.one('SELECT * FROM orders WHERE code=$1', [o.code]); made.orders.push(ord.id);
  await PAY.markPaid(ord, 'test', 'rf-' + TAG, 'Test Card', null, { amount: 14900, currency: 'usd' }); const kid = await db.one('SELECT id FROM accounts WHERE parent_id=$1', [id]); made.accounts.push(kid.id);
  await PAY.refund(STAFF.id, o.code, 'lineup test', { confirm: true }); await settle();
  const rf = (await outbox(U4.id, 'refund')).slice(-1)[0]; assert.ok(rf, 'refund email'); assert.match(rf.body, new RegExp(`The funded account on this order \\(${kid.id}\\) is closed\\.`)); assert.doesNotMatch(rf.body, /evaluation account/);
  // the evaluation's own order, refunded after it already became a funded account: its evaluation was closed by the pass, so nothing closes now
  const r2 = await PAY.refund(STAFF.id, b.code, 'lineup test', { confirm: true }).catch((e) => e); await settle();
  if (!(r2 instanceof Error)) { const rf2 = (await outbox(U4.id, 'refund')).slice(-1)[0]; assert.notEqual(rf2.id, rf.id); assert.doesNotMatch(rf2.body, /account on this order|accounts on this order/); }
});
dbt('the 50%-of-profit limit at request time (core.requestPayout): more is refused, the limit is accepted', async () => {
  const b = await buy(T.id, [item('essential', 100000)], 'evaluation'); await pass(b.accounts[0]); const s = await core.signAgreement(T.id, b.accounts[0]); const id = s.funded; made.accounts.push(id); await quiet([id]);
  await db.q('UPDATE accounts SET balance=start_bal+3000, cycle_profit_start=start_bal, cycle_win_days=6, cycle_best=300, today_pnl=0 WHERE id=$1', [id]);
  await assert.rejects(core.requestPayout(T.id, id, 1400, T.method), /The most you can request right now is \$1,350/);
  const r = await core.requestPayout(T.id, id, 1350, T.method); const p = await db.one('SELECT * FROM payouts WHERE code=$1', [r.code]);
  assert.equal(Number(p.amount), 1350); assert.equal(Number(p.gross), 1500); assert.equal(Number((await row(id)).balance), 101500, 'half the profit stays in the account');
  await core.reviewPayout(STAFF.id, r.code, 'deny', 'test');
});
// sold before: the account's rule snapshot was taken before the update (created_at can be set by hand in test data)
dbt('accounts sold before the update: the same rules, payout quotes and fees under today\'s catalog as under the one before it', async () => {
  const key = await db.one('SELECT v FROM kv WHERE k=$1', [L27.KEY]); const UPD = new Date(key.v.at); const vers = (await db.one("SELECT v FROM kv WHERE k='store.catalog.versions'")).v; const old = vers.find((x) => Number(x.v) === Number(key.v.from)).cat; const cat = await core.catalog(true);
  const list = await db.all("SELECT * FROM accounts WHERE (rs->>'at')::timestamptz < $1 AND comp IS NULL AND plan IN ('essential','prime','instant') ORDER BY random() LIMIT 600", [UPD]); assert.ok(list.length > 50, 'enough older accounts to compare');
  let daily = 0;
  for (const a of list) {
    assert.deepEqual(R.rulesFor(cat, a), R.rulesFor(old, a), a.id);
    if (a.kind === 'funded') assert.deepEqual(R.payoutQuote(cat, a), R.payoutQuote(old, a), a.id);
    if (a.kind === 'evaluation') assert.deepEqual(R.fundedOf(cat, a), R.fundedOf(old, a), a.id);
    if (a.fees) assert.deepEqual(core.feesOf(cat, a), core.feesOf(old, a), a.id);
    if ((a.addons || []).includes('daily')) daily++;
  }
  assert.equal((await db.one("SELECT count(*)::int n FROM accounts WHERE (rs->>'at')::timestamptz < $1 AND rs->'o'->'funded' ? 'profitPct'", [UPD])).n, 0, 'no older snapshot has the 50% rule');
  assert.equal((await db.one("SELECT count(*)::int n FROM accounts WHERE (rs->>'at')::timestamptz < $1 AND plan='starter'", [UPD])).n, 0);
  // and every account bought since has it (new purchases only, never the other way round)
  assert.equal((await db.one("SELECT count(*)::int n FROM accounts WHERE (rs->>'at')::timestamptz > $1 AND comp IS NULL AND rs->'o' ? 'funded' AND NOT (rs->'o'->'funded' ? 'profitPct') AND parent_id IS NULL AND user_id <> ALL($2)", [new Date(UPD.getTime() + 5000), made.users])).n, 0, 'every new purchase has it (this run\'s hand-made old-style accounts left out)');
  void daily;
});

// ---------- over HTTP (lane running) ----------
function api(host, method, path, tok, body) {
  const u = new URL(E2E); const H = { Host: `${host ? host + '.' : ''}fundedsky.localhost:${u.port}`, 'User-Agent': 'lineup2027-test' };
  if (!/^(GET|HEAD)$/.test(method)) H.Origin = `http://${H.Host}`;
  const data = body !== undefined ? Buffer.from(JSON.stringify(body)) : null; if (data) { H['Content-Type'] = 'application/json'; H['Content-Length'] = data.length; }
  if (tok) H.Cookie = 'fs_sess=' + tok;
  return new Promise((resolve, reject) => { const rq = http.request({ host: u.hostname, port: u.port, method, path, headers: H }, (res) => { let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { j = null; } resolve({ status: res.statusCode, json: j, text: s }); }); });
    rq.on('error', reject); if (data) rq.write(data); rq.end(); });
}
e2e('public catalog and guest cart: Starter first with its activation fees, per-plan Keep 100%, no retired add-ons, the 50% rule', async () => {
  const pub = await api('checkout', 'GET', '/api/catalog'); assert.equal(pub.status, 200);
  assert.deepEqual(pub.json.plans.map((p) => p.id), ['starter', 'essential', 'prime', 'instant']);
  assert.deepEqual(pub.json.plans[0].sizes.map((z) => z.activation), WANT.starter.act);
  assert.deepEqual(pub.json.plans.map((p) => p.addonPct.split100), [20, 20, 15, 25]); assert.ok(pub.json.plans.every((p) => !p.addons.includes('reset') && !p.addons.includes('daily')));
  assert.equal(pub.json.plans.find((p) => p.id === 'instant').bundle, false);
  assert.equal(pub.json.rules.prime[50000].funded.profitPct, 50); assert.equal(pub.json.rules.prime[50000].funded.capFirst, 1750); assert.equal(pub.json.rules.prime[50000].funded.capLater, 2500);
  const g = await api('checkout', 'POST', '/api/cart/price', null, { items: [item('starter', 50000, ['split100'])] }); assert.equal(g.status, 200, g.text); assert.equal(g.json.total, 79 + 16);
  const rules = await api('', 'GET', '/rules'); assert.equal(rules.status, 200); assert.match(rules.text, /Activation Fee/); assert.match(rules.text, /\$149 when you pass/); assert.match(rules.text, /Most per Payout/); assert.match(rules.text, /50% of your profit/);
});
e2e('Starter over HTTP: buy, pass, sign, Pay Activation with the test card, funded account in the dashboard', async () => {
  const tok = await mkSession(T.id);
  const o = await api('app', 'POST', '/api/orders', tok, { items: [item('starter', 100000, [])] }); assert.equal(o.status, 200, o.text); assert.equal(o.json.total, 129);
  const p = await api('checkout', 'POST', `/api/orders/${o.json.code}/pay`, tok, { card: '4242424242424242', exp: '12/30', cvc: '123' }); assert.equal(p.status, 200, p.text);
  const ord = await db.one('SELECT * FROM orders WHERE code=$1', [o.json.code]); made.orders.push(ord.id); const id = ord.meta.accounts[0]; made.accounts.push(id); await quiet([id]);
  let bt = await api('app', 'GET', '/api/trader/boot', tok); let x = bt.json.ACC.find((y) => y.id === id); assert.equal(x.activation, 199); assert.equal(x.fCaps.first, 1500); assert.equal(x.fCaps.profitPct, 50);
  assert.ok(bt.json.ADDONS.reset[3] === false && bt.json.ADDONS.daily[3] === false, 'retired add-ons flagged for the reset page');
  const early = await api('app', 'POST', '/api/orders/activation', tok, { account: id }); assert.equal(early.status, 400); assert.match(early.json.error, /not waiting for activation/);
  await pass(id);
  const sg = await api('app', 'POST', `/api/accounts/${id}/agreement`, tok, {}); assert.equal(sg.status, 200, sg.text); assert.match(sg.json.checkout, /^\/checkout\/payment\?order=FS-ORD-/);
  bt = await api('app', 'GET', '/api/trader/boot', tok); x = bt.json.ACC.find((y) => y.id === id); assert.ok(x.steps.some((s) => s[0] === 'Agreement Signed')); assert.equal(x.phase, 'passed');
  const ao = await api('app', 'POST', '/api/orders/activation', tok, { account: id }); assert.equal(ao.status, 200, ao.text); assert.equal(ao.json.total, 199);
  const ac = await db.one('SELECT id FROM orders WHERE code=$1', [ao.json.code]); made.orders.push(ac.id);
  const pp = await api('checkout', 'POST', `/api/orders/${ao.json.code}/pay`, tok, { card: '4242424242424242', exp: '12/30', cvc: '123' }); assert.equal(pp.status, 200, pp.text);
  const kid = await db.one('SELECT * FROM accounts WHERE parent_id=$1', [id]); assert.ok(kid); made.accounts.push(kid.id); await quiet([kid.id]);
  bt = await api('app', 'GET', '/api/trader/boot', tok); const f = bt.json.ACC.find((y) => y.id === kid.id); assert.equal(f.kind, 'funded'); assert.equal(f.profitPct, 50); assert.equal(f.capFirst, 1500); assert.equal(f.capLater, 2000);
});
e2e('Back Office Catalog: a retired add-on cannot go on a plan; an add-on left out of a publish is kept as retired', async () => {
  await db.q('UPDATE users SET mfa_on=true WHERE id=$1', [STAFF.id]); const tok = await mkSession(STAFF.id, true);
  const cat = await core.catalog(true); const c = JSON.parse(JSON.stringify(cat)); c.version = (cat.version || 1) + 1; c.plans.find((p) => p.id === 'starter').addons.push('reset');
  const r = await api('admin', 'PUT', '/api/admin/catalog', tok, c); assert.equal(r.status, 400, r.text); assert.match(r.json.error, /retired add-on can't be offered\. Take it off Starter/);
  const before = (await db.one('SELECT data FROM catalog WHERE id=1')).data;
  try {
    const c2 = JSON.parse(JSON.stringify(cat)); c2.version = (cat.version || 1) + 1; delete c2.addons.daily;
    const r2 = await api('admin', 'PUT', '/api/admin/catalog', tok, c2); assert.equal(r2.status, 200, r2.text);
    const now = await core.catalog(true); assert.equal(now.addons.daily.forSale, false); assert.equal(now.addons.daily.name, 'Daily Payouts');
    assert.ok(await db.one("SELECT 1 FROM audit WHERE action='catalog.update' AND meta->'addonsKeptRetired' ? 'daily' AND created_at > now() - interval '1 minute'"));
  } finally { await db.q('UPDATE catalog SET data=$1 WHERE id=1', [before]); await core.catalog(true); }
});
