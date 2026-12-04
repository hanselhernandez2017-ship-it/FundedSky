#!/usr/bin/env node
// Keep 100% (add-on 'split100', server/keep100.js, rules.KEEP100): the trader keeps 100% of the profit on the first 3 paid
// payouts, then the plan's split. Instant only when it was added (Dec 2026); on every plan since the 2027 lineup
// (server/lineup2027.js, priced per plan; tests tools/qa/lineup2027.test.js), so the live-catalog checks here follow that.
//   - catalog: added once and only where missing (an edited add-on keeps its name, text and price; Essential and Prime never get it)
//   - pricing: 25% of the size price in whole dollars like every add-on ($87 / $125 / $167 / $207), with a bundle, a promo code and
//     at the 50% floor exactly as the other add-ons are treated; not offered on Essential or Prime (taken out of the cart)
//   - purchase: the account's rule snapshot gets splitFirst 100 / splitFirstCount 3; accounts sold before or without it never change
//   - payouts 1-4: 100, 100, 100, then 90; a denied payout does not count; the dashboard shows how many are left
//   - the Instant profit goal, caps, buffer and consistency are the same with and without it; card perks only ever raise the split
//   - a refund closes the account (the add-on goes with it); the receipt lists it
//
//   node --test tools/qa/keep100.test.js                                                           (pure tests only)
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/keep100.test.js     (also in process, lane database)
//   FS_E2E=http://127.0.0.1:<lane port> DATABASE_URL=... node --test tools/qa/keep100.test.js         (also over HTTP, lane running)
//
// The database must be local (localhost, named fs or fs_<lane>); never production or Railway. Payments use the local test card;
// nothing leaves the machine. Rows this makes are tagged K100-<run> (example.invalid addresses) and removed at the end, except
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
const { DEFAULT_CATALOG } = require('../../server/catalog');
const P26 = require('../../server/plans2026');
const K = require('../../server/keep100');

const SIZES = [25000, 50000, 100000, 150000];
const PRICE = { 25000: 349, 50000: 499, 100000: 669, 150000: 829 };
const ADDON = { 25000: 87, 50000: 125, 100000: 167, 150000: 207 };
const CAT = K.addTo(P26.buildCatalog(DEFAULT_CATALOG)).cat;
const inst = (cat, z, extra) => { const a = Object.assign({ id: 'FS-T', plan: 'instant', size: z || 50000, kind: 'funded', phase: 'active', addons: [], perks: {}, payout_count: 0, paid_total: 0, today_pnl: 0, cycle_best: 0, cycle_win_days: 0, cycle_scalp: 0 }, extra || {});
  if (!a.rs) a.rs = R.snapshot(cat, 'instant', a.size); return Object.assign(a, R.initialState(cat, a)); };
const keep = (cat, z, extra) => inst(cat, z, Object.assign({ addons: ['split100'], rs: R.keep100Snap(R.snapshot(cat, 'instant', z || 50000)) }, extra || {}));
const at = (a, n) => Object.assign({}, a, { payout_count: n });

// ---------- pure ----------
test('catalog: Keep 100% is added once, on Instant only, with the approved name, text and price', () => {
  const base = P26.buildCatalog(DEFAULT_CATALOG); const got = K.addTo(base);
  assert.deepEqual(got.did, ['addon', 'instant']); assert.equal(got.cat.version, base.version + 1);
  assert.deepEqual(got.cat.addons.split100, { name: 'Keep 100%', desc: 'Keep 100% of your profit on your first 3 payouts instead of 90%.', pct: 25 });
  const pl = (c, id) => c.plans.find((p) => p.id === id).addons;
  assert.deepEqual(pl(got.cat, 'instant'), ['split100']); assert.deepEqual(pl(got.cat, 'essential'), ['reset', 'daily']); assert.deepEqual(pl(got.cat, 'prime'), ['reset', 'daily']);
  assert.equal(K.addTo(got.cat), null, 'nothing missing: no change, no new version');
  assert.deepEqual(base.addons.split100, undefined, 'the catalog passed in is not changed');
});
test('catalog: a Back Office edit is never overwritten (name, text, price), only what is missing is added', () => {
  const c = JSON.parse(JSON.stringify(CAT)); c.addons.split100 = { name: 'Keep It All', desc: 'Edited in Catalog', pct: 30 }; c.plans.find((p) => p.id === 'instant').addons = [];
  const got = K.addTo(c); assert.deepEqual(got.did, ['instant']); assert.deepEqual(got.cat.addons.split100, { name: 'Keep It All', desc: 'Edited in Catalog', pct: 30 });
});
test('pricing math: 25% of each Instant price, rounded to whole dollars as every add-on is (core.priceCart)', () => {
  for (const z of SIZES) { const p = CAT.plans.find((x) => x.id === 'instant').sizes.find((s) => s.size === z).price; assert.equal(p, PRICE[z]); assert.equal(Math.round(p * CAT.addons.split100.pct / 100), ADDON[z], z); }
  // the same rounding the existing add-ons get (Daily Payouts 35% of a $149 Essential is $52, not $52.15)
  assert.equal(Math.round(149 * CAT.addons.daily.pct / 100), 52);
});
test('offered on every plan since the 2027 lineup: keep100Ok', () => {
  for (const p of CAT.plans) assert.equal(R.keep100Ok(p), true, p.id);
});
test('snapshot: splitFirst 100 / splitFirstCount 3 on the funded rules, on a copy (the catalog is untouched)', () => {
  const s0 = R.snapshot(CAT, 'instant', 50000); const s = R.keep100Snap(s0);
  assert.equal(s.o.funded.splitFirst, 100); assert.equal(s.o.funded.splitFirstCount, 3); assert.equal(s.o.funded.split, 90); assert.ok(s.keep100);
  assert.equal(s0.o.funded.splitFirst, undefined); assert.equal(CAT.planRules.instant[50000].funded.splitFirst, undefined);
});
test('splits on payouts 1-4: 100, 100, 100, then 90; without the add-on 90 on every payout', () => {
  for (const z of SIZES) {
    const a = keep(CAT, z); const b = inst(CAT, z);
    assert.deepEqual([0, 1, 2, 3, 4].map((n) => R.rulesFor(CAT, at(a, n)).split), [100, 100, 100, 90, 90], 'keep ' + z);
    assert.deepEqual([0, 1, 2, 3, 4].map((n) => R.rulesFor(CAT, at(b, n)).split), [90, 90, 90, 90, 90], 'plain ' + z);
    assert.equal(R.splitText(R.rulesFor(CAT, a)), '100% on your first 3 payouts, then 90%');
  }
});
test('the goal, caps, buffer, consistency and the rest are the same with and without it', () => {
  const keys = ['goal', 'maxLoss', 'dll', 'contracts', 'consistency', 'consOff', 'cap', 'capFirst', 'capLater', 'lifetime', 'buffer', 'payoutMin', 'winDays', 'winDayMin', 'reviewAfter', 'lockAt', 'scalp', 'news'];
  for (const z of SIZES) for (const n of [0, 1, 2, 3, 5]) { const x = R.rulesFor(CAT, at(keep(CAT, z), n)); const y = R.rulesFor(CAT, at(inst(CAT, z), n)); for (const k of keys) assert.deepEqual(x[k], y[k], `${z} payout ${n + 1} ${k}`); }
});
test('the Instant 6% goal before the first payout still applies; the quote pays 100% of the withdrawable', () => {
  const ready = (a, profit) => Object.assign({}, a, { balance: a.start_bal + profit, cycle_profit_start: a.start_bal, cycle_win_days: 6, cycle_best: profit * 0.1 });
  const k = keep(CAT, 25000);
  const q0 = R.payoutQuote(CAT, ready(k, 1400)); assert.equal(q0.ok, false); assert.ok(q0.reasons.includes('Profit goal of $1,500 before the first payout'), q0.reasons.join(' | '));
  const q1 = R.payoutQuote(CAT, ready(k, 1500)); assert.equal(q1.ok, true, q1.reasons.join(' | ')); assert.equal(q1.split, 100); assert.equal(q1.max, 1000, 'first-payout cap still applies');
  // payout 2, $600 profit above the start: $500 withdrawable above the $100 buffer, all of it at 100% (plain: $450 at 90%)
  const k2 = Object.assign(ready(at(k, 1), 600), { cycle_profit_start: k.start_bal }); const p2 = Object.assign(ready(at(inst(CAT, 25000), 1), 600), { cycle_profit_start: k.start_bal });
  assert.equal(R.payoutQuote(CAT, k2).max, 500); assert.equal(R.payoutQuote(CAT, p2).max, 450);
  assert.equal(R.payoutQuote(CAT, Object.assign({}, k2, { payout_count: 3 })).max, 450, 'payout 4 is back to 90%');
});
test('card perks only raise the split: +5% gives 100 then 95, Full Split stays 100, a one-payout boost never lowers it', () => {
  const k = keep(CAT, 50000);
  assert.deepEqual([0, 2, 3].map((n) => R.rulesFor(CAT, at(Object.assign({}, k, { perks: { splitAdd: 5 } }), n)).split), [100, 100, 95]);
  assert.deepEqual([0, 3, 9].map((n) => R.rulesFor(CAT, at(Object.assign({}, k, { perks: { splitTo: 100 } }), n)).split), [100, 100, 100]);
  assert.equal(R.rulesFor(CAT, at(Object.assign({}, k, { perks: { splitOnce: 95 } }), 1)).split, 100);
  assert.equal(R.keep100Of(Object.assign({}, k, { perks: { splitAdd: 5 } }), R.rulesFor(CAT, Object.assign({}, k, { perks: { splitAdd: 5 } }))).then, 95);
});
test('a plan split set in the Catalog is kept: a higher or longer first-payout split is never shortened, the later split is the plan\'s', () => {
  const c = JSON.parse(JSON.stringify(CAT)); Object.assign(c.planRules.instant[50000].funded, { split: 80, splitFirst: 95, splitFirstCount: 5 });
  const a = keep(c, 50000); assert.deepEqual([0, 2, 4, 5].map((n) => R.rulesFor(c, at(a, n)).split), [100, 100, 100, 80]);
  const c2 = JSON.parse(JSON.stringify(CAT)); c2.planRules.instant[50000].funded.split = 85;
  assert.deepEqual([0, 3].map((n) => R.rulesFor(c2, at(keep(c2, 50000), n)).split), [100, 85]);
});
test('dashboard line: "Keep 100%: X of 3 payouts left" from paid payouts', () => {
  const k = keep(CAT, 50000);
  assert.deepEqual([0, 1, 2, 3, 7].map((n) => R.keep100Text(R.keep100Of(at(k, n), R.rulesFor(CAT, at(k, n))))),
    ['Keep 100%: 3 of 3 payouts left', 'Keep 100%: 2 of 3 payouts left', 'Keep 100%: 1 of 3 payouts left', 'Keep 100%: all 3 used, 90% from now on', 'Keep 100%: all 3 used, 90% from now on']);
  assert.equal(R.keep100Of(inst(CAT, 50000), R.rulesFor(CAT, inst(CAT, 50000))), null, 'no add-on, no line');
});

// ---------- with the database ----------
const dbt = (name, fn) => test(name, { skip: !DB_OK && 'needs a local DATABASE_URL' }, fn);
const e2e = (name, fn) => test(name, { skip: !E2E && 'needs FS_E2E (a running lane) and a local DATABASE_URL' }, fn);
const db = require('../../server/db');
const core = DB_OK ? require('../../server/core') : null;
const TAG = 'K100-' + Date.now().toString(36).toUpperCase();
const made = { users: [], accounts: [], orders: [] };
const STARTED = new Date();
const WALLET = '0x' + 'cd'.repeat(20); const TX = () => '0x' + crypto.randomBytes(32).toString('hex');
async function mkUser(n, o = {}) {
  const u = await db.one(`INSERT INTO users(tid,email,pass_hash,first,last,role,status,kyc_status,verified,mfa_on,country,points) VALUES($1,$2,'x','Keep',$3,$4,'active','verified',true,false,'United States',100000) RETURNING id`,
    [`${TAG}-${n}`, `${TAG.toLowerCase()}-${n}@example.invalid`, n, o.role || 'trader']);
  made.users.push(u.id);
  const m = await db.one("INSERT INTO payout_methods(user_id,rail,label,is_default,unlock_at) VALUES($1,'USDC',$2,true,now()-interval '3 days') RETURNING id", [u.id, WALLET]);
  return { id: u.id, method: m.id };
}
async function mkSession(uid, mfa) { const t = 'k1' + crypto.randomBytes(16).toString('hex'); await db.q("INSERT INTO sessions(token,hashed,user_id,ua,ip,expires_at,mfa) VALUES($1,true,$2,'keep100 test','127.0.0.1',now()+interval '1 hour',$3)", [crypto.createHash('sha256').update(t).digest('hex'), uid, !!mfa]); return t; }
// A paid order priced by core.priceCart and fulfilled by core.fulfilOrder, as the payment path does
async function buy(uid, items) {
  const pr = await core.priceCart(items); const code = await core.ordCode();
  const o = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,provider,pay_method,paid_at,meta) VALUES($1,$2,'instant',$3,$4,$5,$6,$7,'paid','test','Test Card',now(),'{}') RETURNING id, code", [code, uid, JSON.stringify(pr.lines), JSON.stringify(pr.items), pr.subtotal, pr.discount, pr.total]);
  made.orders.push(o.id); const f = await core.fulfilOrder(o.id); made.accounts.push(...f.accounts);
  // a near-zero sim.activity keeps the lane's simulated feed off these accounts
  await db.q("UPDATE accounts SET sim = COALESCE(sim,'{}'::jsonb) || '{\"activity\":1e-9}'::jsonb WHERE id = ANY($1)", [f.accounts]);
  return { code: o.code, id: o.id, accounts: f.accounts, priced: pr };
}
const row = (id) => db.one('SELECT * FROM accounts WHERE id=$1', [id]);
// a new cycle: $3,000 more profit, 10 winning days, best day $300 (well under the 20% rule)
const ready = (id) => db.q('UPDATE accounts SET cycle_profit_start=balance, balance=balance+3000, cycle_win_days=10, days_traded=days_traded+10, cycle_best=300, best_day=GREATEST(best_day,300), today_pnl=0 WHERE id=$1', [id]);
// Catalog changes for one test, put back after it (in process; the lane server reads the database again within 15 seconds)
async function withCatalog(change, fn) {
  const before = (await db.one('SELECT data FROM catalog WHERE id=1')).data; const c = JSON.parse(JSON.stringify(before)); change(c);
  await db.q('UPDATE catalog SET data=$1 WHERE id=1', [c]); await core.catalog(true);
  try { return await fn(); } finally { await db.q('UPDATE catalog SET data=$1 WHERE id=1', [before]); await core.catalog(true); }
}
const line = (pr, label) => pr.lines.find((l) => l.label === label);
const disc = (pr) => pr.lines.filter((l) => l.kind === 'discount').reduce((t, l) => t - l.amount, 0);
const item = (plan, size, addons, qty) => ({ plan, size, platform: 'Tradovate', addons, qty: qty || 1 });

let T, STAFF;
test.before(async () => { if (!DB_OK) return; T = await mkUser('trader'); STAFF = await mkUser('staff', { role: 'admin' }); });
test.after(async () => {
  if (DB_OK) {
    const ids = made.accounts; const uids = made.users;
    try {
      for (const t of ['payouts', 'trades', 'days']) await db.q(`DELETE FROM ${t} WHERE account_id = ANY($1)`, [ids]).catch((e) => console.error('cleanup', t, e.message));
      await db.q('DELETE FROM accounts WHERE id = ANY($1)', [ids]).catch((e) => console.error('cleanup accounts', e.message));
      for (const t of ['user_packs', 'orders', 'sessions', 'notifications', 'points_log', 'payout_methods']) await db.q(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [uids]).catch((e) => console.error('cleanup', t, e.message));
      await db.q('DELETE FROM users WHERE id = ANY($1)', [uids]).catch((e) => console.error('cleanup users (left in place)', e.message));
    } catch (e) { console.error('cleanup', e.message); }
  }
  try { await db.pool.end(); } catch (e) { /* no database */ }
});

dbt('migration: the live catalog has it (on every plan since the 2027 lineup), and a second run changes nothing', async () => {
  const cat = await core.catalog(true);
  assert.equal(cat.addons.split100.name, 'Keep 100%'); assert.equal(cat.addons.split100.pct, 25);
  for (const p of cat.plans) assert.equal((p.addons || []).includes('split100'), true, p.id);
  const v = cat.version; assert.equal(await K.run(), false); assert.equal((await core.catalog(true)).version, v);
});
dbt('migration: never brought back after the Catalog takes it off Instant, and never overwrites an edit', async () => {
  const key = await db.one('SELECT v FROM kv WHERE k=$1', [K.KEY]);
  await withCatalog((c) => { c.plans.find((p) => p.id === 'instant').addons = []; c.addons.split100.name = 'Edited Name'; }, async () => {
    assert.equal(await K.run(), false, 'already ran');
    let c = await core.catalog(true); assert.deepEqual(c.plans.find((p) => p.id === 'instant').addons, []); assert.equal(c.addons.split100.name, 'Edited Name');
    // even with the run marker gone (a database copied from before it), an edited add-on keeps its name, text and price
    await db.q('DELETE FROM kv WHERE k=$1', [K.KEY]);
    try { const v0 = c.version; const ran = await K.run(); c = await core.catalog(true);
      assert.equal(ran, true); assert.equal(c.addons.split100.name, 'Edited Name'); assert.deepEqual(c.plans.find((p) => p.id === 'instant').addons, ['split100']); assert.equal(c.version, v0 + 1);
      const vers = (await db.one("SELECT v FROM kv WHERE k='store.catalog.versions'")).v; assert.equal(vers[0].v, v0 + 1); assert.equal(vers[0].text, 'Keep 100% add-on for the Instant plan');
      // the catalog goes back below (withCatalog), so its Versions entry goes too (jsonb "- 0" drops the first element)
      await db.q("UPDATE kv SET v = v - 0 WHERE k='store.catalog.versions'");
    } finally { await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [K.KEY, JSON.stringify(key ? key.v : {})]); }
  });
});
dbt('pricing: all 4 sizes, server re-pricing (core.priceCart)', async () => {
  for (const z of SIZES) {
    const pr = await core.priceCart([item('instant', z, ['split100'])]);
    assert.equal(line(pr, 'Keep 100%').amount, ADDON[z], z); assert.equal(line(pr, 'Keep 100%').kind, 'addon'); assert.equal(pr.total, PRICE[z] + ADDON[z], z); assert.deepEqual(pr.items[0].addons, ['split100']);
    const two = await core.priceCart([item('instant', z, ['split100'], 2)]); assert.equal(line(two, 'Keep 100% × 2').amount, 2 * ADDON[z]);
  }
});
dbt('on Essential and Prime since the 2027 lineup (20% and 15%); a plan the Catalog does not list it on takes it out with a note', async () => {
  for (const [pl, amt] of [['essential', 32], ['prime', 34]]) {
    const pr = await core.priceCart([item(pl, 50000, ['split100'])]);
    assert.equal(line(pr, 'Keep 100%').amount, amt, pl); assert.deepEqual(pr.items[0].addons, ['split100']); assert.deepEqual(pr.notes, []);
  }
  await withCatalog((c) => { const pp = c.plans.find((p) => p.id === 'prime'); pp.addons = pp.addons.filter((x) => x !== 'split100'); }, async () => {
    const pr = await core.priceCart([item('prime', 50000, ['split100'])]); assert.deepEqual(pr.items[0].addons, []); assert.deepEqual(pr.notes, ['Keep 100% is not offered on the Prime Plan, so it was taken out of your cart.']);
  });
});
dbt('bundle, promo code and the 50% floor: Keep 100% is treated exactly like Daily Payouts', async () => {
  await withCatalog((c) => {
    const ip = c.plans.find((p) => p.id === 'instant'); ip.bundleOff = {}; ip.addons = ['split100', 'daily']; c.bundleMode = 'ladder'; c.bundleLadder = [0, 10, 15, 20, 100]; c.maxDiscountPct = 50;
    // Daily Payouts is retired since the 2027 lineup: put back on sale here only, to compare the two add-ons
    c.addons.daily = Object.assign({}, c.addons.daily, { pct: 25, forSale: true });
    c.promos = (c.promos || []).concat([{ code: TAG + 'P', name: 'Keep Test', pct: 30, active: true, plans: [] }, { code: TAG + 'A', name: 'Keep Test Add-Ons', pct: 30, active: true, plans: [], lines: { base: true, addon: true } }, { code: TAG + 'F', name: 'Keep Test Fixed', vtype: 'fixed', value: 400, active: true, plans: [], lines: { base: true, addon: true } }]);
  }, async () => {
    const both = async (addon, opt, qty) => core.priceCart([item('instant', 50000, [addon], qty)], opt);
    for (const [opt, qty, want] of [
      // bundle of 2: the 2nd account 10% off its base price ($49.90, the line rounded down to whole dollars: $50); the add-on is not bundled
      [{}, 2, { addon: 250, off: 50, total: 998 + 250 - 50 }],
      // 30% code: base price only, add-ons at full price (the default for codes)
      // ($149.70 off, the line rounded down: $150)
      [{ promo: TAG + 'P' }, 1, { addon: 125, off: 150, total: 499 + 125 - 150 }],
      // a code that also covers add-ons: 30% off the add-on as well
      // ($37.50 off the add-on, its line rounded down: $38)
      [{ promo: TAG + 'A' }, 1, { addon: 125, off: 150 + 38, total: 499 + 125 - 150 - 38 }],
      // $400 off: the base stops at its $250 floor, the rest comes off the add-on (an add-on has no floor), as for Daily Payouts
      [{ promo: TAG + 'F' }, 1, { addon: 125, off: 249 + 125, total: 250 }]]) {
      const k = await both('split100', opt, qty); const d = await both('daily', opt, qty);
      assert.equal(line(k, qty > 1 ? 'Keep 100% × 2' : 'Keep 100%').amount, want.addon); assert.equal(Math.round(disc(k) * 100) / 100, Math.round(want.off * 100) / 100, JSON.stringify(opt));
      assert.equal(k.total, Math.round(want.total * 100) / 100, JSON.stringify(opt)); assert.equal(k.total, d.total, 'same as Daily Payouts ' + JSON.stringify(opt)); assert.equal(disc(k), disc(d));
    }
    // 5 accounts with a 30% code: everything together stops at 50% of the accounts' list price; the add-ons are paid in full
    const k5 = await both('split100', { promo: TAG + 'P' }, 5); const list = 5 * 499;
    assert.equal(line(k5, 'Keep 100% × 5').amount, 625); assert.ok(disc(k5) <= list / 2 + 0.001, String(disc(k5))); assert.equal(disc(k5), Math.floor(list / 2));
    // 50% of $2,495 is $1,247.50: the price stays whole, at the floor rounded up ($1,248)
    assert.equal(k5.total, Math.ceil(list / 2) + 625); assert.equal(k5.total, (await both('daily', { promo: TAG + 'P' }, 5)).total);
  });
});
dbt('purchase: the snapshot gets splitFirst 100 / 3; without the add-on it does not; the audit log has it', async () => {
  const b = await buy(T.id, [item('instant', 50000, ['split100'])]); const a = await row(b.accounts[0]);
  assert.deepEqual(a.addons, ['split100']); assert.equal(a.rs.o.funded.splitFirst, 100); assert.equal(a.rs.o.funded.splitFirstCount, 3); assert.ok(a.rs.keep100);
  const au = await db.one("SELECT meta FROM audit WHERE action='account.keep100' AND target=$1", [a.id]); assert.equal(au.meta.splitFirst, 100); assert.equal(au.meta.splitFirstCount, 3); assert.equal(au.meta.then, 90);
  const p = await buy(T.id, [item('instant', 50000, [])]); const pa = await row(p.accounts[0]);
  assert.deepEqual(pa.addons, []); assert.equal(pa.rs.o.funded.splitFirst, undefined); assert.equal(pa.rs.keep100, undefined);
  assert.equal(await db.one("SELECT 1 FROM audit WHERE action='account.keep100' AND target=$1", [pa.id]), null);
  // an evaluation gets it too since the 2027 lineup: in its snapshot's funded rules, for the funded account it opens
  const ev = await db.tx((c) => core.createAccount(c, { userId: T.id, plan: 'prime', size: 50000, platform: 'Tradovate', addons: ['split100'] })); made.accounts.push(ev);
  const er = await row(ev); assert.deepEqual(er.addons, ['split100']); assert.ok(er.rs.keep100); assert.equal(er.rs.o.funded.splitFirstCount, 3);
});
dbt('payouts 1-4 at 100, 100, 100, 90; a denied payout does not count; the dashboard counts down', async () => {
  const b = await buy(T.id, [item('instant', 50000, ['split100'])]); const id = b.accounts[0]; const cat = await core.catalog(true);
  const view = async () => { const a = await row(id); return require('../../server/trader').acctView(cat, a, { pays: await db.all('SELECT * FROM payouts WHERE account_id=$1', [id]), ordById: {}, cbOrders: [], accts: [a], compsAll: [], today: require('../../server/util').tradeDate(), dd: [], trs: [] }); };
  assert.equal((await view()).keep.txt, 'Keep 100%: 3 of 3 payouts left'); assert.equal((await view()).split, 100);
  // the 6% goal ($3,000 on 50K) still gates the first payout
  await db.q('UPDATE accounts SET balance=start_bal+2900, cycle_profit_start=start_bal, cycle_win_days=10, cycle_best=300, today_pnl=0 WHERE id=$1', [id]);
  await assert.rejects(core.requestPayout(T.id, id, 1000, T.method), /Profit goal of \$3,000 before the first payout/);
  await db.q('UPDATE accounts SET balance=start_bal WHERE id=$1', [id]);
  const pay = async (n, wantSplit, deny) => {
    await ready(id); const r = await core.requestPayout(T.id, id, 1000, T.method);
    const p = await db.one('SELECT * FROM payouts WHERE code=$1', [r.code]); assert.equal(p.split, wantSplit, 'payout ' + n); assert.equal(p.number, n);
    assert.equal(Number(p.gross), Math.round(1000 / (wantSplit / 100) * 100) / 100); assert.equal(Number(p.amount), 1000);
    if (deny) { await core.reviewPayout(STAFF.id, r.code, 'deny', 'test deny'); return; }
    await core.reviewPayout(STAFF.id, r.code, 'approve', ''); await core.reviewPayout(STAFF.id, r.code, 'pay', '', null, { tx: TX(), closedOk: true });
    assert.equal((await db.one('SELECT status FROM payouts WHERE code=$1', [r.code])).status, 'paid');
  };
  await pay(1, 100); assert.equal((await view()).keep.txt, 'Keep 100%: 2 of 3 payouts left');
  await pay(2, 100); assert.equal((await view()).keep.txt, 'Keep 100%: 1 of 3 payouts left');
  await pay(3, 100, true); assert.equal((await row(id)).payout_count, 2, 'denied: not counted'); assert.equal((await view()).keep.left, 1);
  // a failed send does not count either until it is sent
  { await ready(id); const r = await core.requestPayout(T.id, id, 1000, T.method); await core.reviewPayout(STAFF.id, r.code, 'approve', ''); await core.reviewPayout(STAFF.id, r.code, 'fail', 'Wallet bounced');
    assert.equal((await row(id)).payout_count, 2); assert.equal((await view()).keep.left, 1); await core.reviewPayout(STAFF.id, r.code, 'deny', 'test'); }
  await pay(3, 100); assert.equal((await view()).keep.txt, 'Keep 100%: all 3 used, 90% from now on'); assert.equal((await view()).split, 90);
  await pay(4, 90); assert.equal((await row(id)).payout_count, 4);
  // the account's History has every payout's split as it was requested
  assert.deepEqual((await db.all("SELECT meta->>'split' s FROM audit WHERE action='payout.request' AND meta->>'account'=$1 ORDER BY id", [id])).map((x) => Number(x.s)), [100, 100, 100, 100, 100, 90], '1, 2, 3 denied, 3 failed then denied, 3, 4');
});
dbt('old accounts are unaffected: none sold before this run has the add-on in its snapshot, and their splits did not move', async () => {
  const n = (await db.one("SELECT count(*)::int n FROM accounts WHERE rs ? 'keep100' AND NOT (COALESCE(addons, '[]'::jsonb) ? 'split100') AND created_at < $1", [STARTED])).n; assert.equal(n, 0);
  const cat = await core.catalog(true); const noKeep = JSON.parse(JSON.stringify(cat)); delete noKeep.addons.split100; noKeep.plans.forEach((p) => { p.addons = (p.addons || []).filter((x) => x !== 'split100'); });
  for (const a of await db.all("SELECT * FROM accounts WHERE kind='funded' AND created_at < $1 ORDER BY created_at DESC LIMIT 200", [STARTED])) assert.equal(R.rulesFor(cat, a).split, R.rulesFor(noKeep, a).split, a.id);
});
dbt('refund: the account closes with the add-on, and the receipt lists Keep 100%', async () => {
  const b = await buy(T.id, [item('instant', 25000, ['split100'])]);
  const html = require('../../server/payments').receiptHtml({ o: await db.one('SELECT * FROM orders WHERE id=$1', [b.id]), u: await db.one('SELECT * FROM users WHERE id=$1', [T.id]), co: await require('../../server/mail').company(), staff: false });
  assert.match(html, /Keep 100%/); assert.match(html, /\$87/);
  await require('../../server/payments').refund(STAFF.id, b.code, 'keep100 test', { confirm: true });
  const a = await row(b.accounts[0]); assert.equal(a.phase, 'closed'); assert.equal(a.breach_reason, 'Order refunded');
  assert.equal((await db.one('SELECT status FROM orders WHERE id=$1', [b.id])).status, 'refunded');
});

// ---------- over HTTP (lane running) ----------
function api(host, method, path, tok, body) {
  const u = new URL(E2E); const H = { Host: `${host}.fundedsky.localhost:${u.port}`, 'User-Agent': 'keep100-test' };
  if (!/^(GET|HEAD)$/.test(method)) H.Origin = `http://${H.Host}`;
  const data = body !== undefined ? Buffer.from(JSON.stringify(body)) : null; if (data) { H['Content-Type'] = 'application/json'; H['Content-Length'] = data.length; }
  if (tok) H.Cookie = 'fs_sess=' + tok;
  return new Promise((resolve, reject) => { const rq = http.request({ host: u.hostname, port: u.port, method, path, headers: H }, (res) => { let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { j = null; } resolve({ status: res.statusCode, json: j, text: s }); }); });
    rq.on('error', reject); if (data) rq.write(data); rq.end(); });
}
e2e('guest checkout price, logged-in order and pay, dashboard shows Keep 100%', async () => {
  const g = await api('checkout', 'POST', '/api/cart/price', null, { items: [item('instant', 100000, ['split100'])] });
  assert.equal(g.status, 200); assert.equal(g.json.total, 669 + 167);
  const pub = await api('checkout', 'GET', '/api/catalog'); assert.equal(pub.status, 200); assert.deepEqual(pub.json.plans.find((p) => p.id === 'instant').addons, ['split100']); assert.equal(pub.json.addons.split100.name, 'Keep 100%');
  const tok = await mkSession(T.id);
  const o = await api('app', 'POST', '/api/orders', tok, { items: [item('instant', 50000, ['split100'])] }); assert.equal(o.status, 200, o.text); assert.equal(o.json.total, 624);
  const p = await api('checkout', 'POST', `/api/orders/${o.json.code}/pay`, tok, { card: '4242424242424242', exp: '12/30', cvc: '123' }); assert.equal(p.status, 200, p.text);
  const ord = await db.one('SELECT * FROM orders WHERE code=$1', [o.json.code]); made.orders.push(ord.id); const acct = ((ord.meta || {}).accounts || [])[0]; assert.ok(acct, 'account made'); made.accounts.push(acct);
  await db.q("UPDATE accounts SET sim = COALESCE(sim,'{}'::jsonb) || '{\"activity\":1e-9}'::jsonb WHERE id=$1", [acct]);
  assert.ok(ord.lines.some((l) => l.label === 'Keep 100%' && Number(l.amount) === 125), 'order history line');
  const bt = await api('app', 'GET', '/api/trader/boot', tok); assert.equal(bt.status, 200);
  const x = bt.json.ACC.find((y) => y.id === acct); assert.equal(x.keep.txt, 'Keep 100%: 3 of 3 payouts left'); assert.equal(x.split, 100); assert.deepEqual(x.addons, ['split100']);
  assert.equal(bt.json.ADDONS.split100[0], 'Keep 100%');
  const oh = bt.json.ORDERS.find((y) => y.id === o.json.code); assert.ok(oh.lines.some(([l, amt]) => l === 'Keep 100%' && amt === 125), 'Billing order lines');
});
e2e('Back Office Catalog: Keep 100% on an evaluation plan publishes (2027 lineup), a retired add-on on a plan is refused', async () => {
  // a finished back-office sign-in: two-step login on, and this session passed it
  await db.q('UPDATE users SET mfa_on=true WHERE id=$1', [STAFF.id]);
  const tok = await mkSession(STAFF.id, true); const cat = await core.catalog(true); const c = JSON.parse(JSON.stringify(cat)); c.version = (cat.version || 1) + 1; c.plans.find((p) => p.id === 'essential').addons.push('daily');
  const r = await api('admin', 'PUT', '/api/admin/catalog', tok, c);
  assert.equal(r.status, 400, r.text); assert.match(r.json.error, /A retired add-on can't be offered\. Take it off Essential/);
  assert.equal((await core.catalog(true)).version, cat.version, 'not published');
  assert.ok(cat.plans.filter((p) => p.kind === 'evaluation').every((p) => p.addons.includes('split100')), 'on every evaluation plan in the live catalog');
});
