#!/usr/bin/env node
// Rewards store and pack rewards (readiness audit, owner Dec 22 2026; server/rewardprice.js): the split reward priced by the
// funded account's size, a dollar cap on every discount reward and free add-on card, the free evaluation reward at its real cost,
// the 5-account checkout step without Sniper or Mastermind and with a $500 minimum, and the one-time update (kv migr.rewardsfix.v1).
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/rewards_fix.test.js
//
// The pure part always runs. The database part needs a local database (localhost, named fs or fs_<lane>; never production or
// Railway) and skips without one. It puts back kv content.rewards, packs.config, migr.rewardsfix.v1 and settings.flags and removes
// what it made.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

const PK = require('../../server/packs');
const RP = require('../../server/rewardprice');
const CT = require('../../server/content');
const SEED = require('../../server/content-seed.json').rewards;
const clone = (x) => JSON.parse(JSON.stringify(x));
// the FundedSky Trade numbers: payouts up to 8% of the size, 80% split (a catalog stub with just what the pricing reads)
const CAT = { plans: [{ id: 'classic', active: true, kind: 'evaluation', sizes: [{ size: 25000, price: 219 }, { size: 50000, price: 399 }] }],
  planRules: { classic: Object.fromEntries(RP.SIZES.map((s) => [s, { funded: { split: 80, cap: { first: s * 0.05, later: s * 0.08 } } }])) } };
const PCFG = PK.normalize(null);
const seed = (id) => SEED.find((r) => r.id === id);

// ---------- pure ----------
test('credit rate: 100 per $1, +15% biggest bundle, +5% by crypto = 120.75', () => {
  assert.equal(RP.rateOf(PCFG), 120.75); assert.equal(RP.RATE_DEF, 120.75);
  assert.equal(RP.rateOf({ rules: { perDollar: 100, cryptoBonus: 0 }, bundles: [{ bonus: 10, on: true }, { bonus: 50, on: false }] }), 110);
});

test('split reward: priced by size at its most value (10% of the largest payout, best credit rate); the seed is that table', () => {
  const by = seed('r5').bySize;
  assert.deepEqual(by, { 5000: 5000, 10000: 10000, 25000: 24500, 50000: 48500, 100000: 97000, 200000: 193500 });
  assert.deepEqual(RP.splitTable(90, CAT, PCFG), by); assert.deepEqual(RP.splitTable(90), by, 'the no-catalog default is the same table');
  for (const s of RP.SIZES) { const fl = RP.splitFloor(CAT, PCFG, s, 90); assert.ok(by[s] >= fl, s); assert.equal(fl, Math.ceil(0.1 * 0.08 * s * 120.75)); }
  // value per size in cash: never sold below what it can pay out
  for (const s of RP.SIZES) assert.ok(by[s] / 120.75 >= 0.1 * 0.08 * s - 1e-9, `${s}: priced at or above its most value`);
  assert.equal(RP.splitFloor(CAT, PCFG, 50000, 85), Math.ceil(0.05 * 4000 * 120.75));
  assert.equal(RP.payCapOf({}, 30000), 2400, 'no catalog cap: 8% of the size');
});

test('discount rewards: every one has a dollar cap ($4 per percent by default) at most 4x the credits\' cash price', () => {
  assert.deepEqual(['r1', 'r2', 'r3'].map((id) => [seed(id).value, seed(id).maxOff]), [[10, 40], [15, 60], [25, 100]]);
  for (const id of ['r1', 'r2', 'r3']) { const r = seed(id); assert.ok(r.maxOff <= RP.offMax(r.pts, PCFG)); assert.match(r.d, new RegExp(`Up to \\$${r.maxOff} off`)); }
  const d = CT.rewardDef({ id: 'x', n: 'Staff 20%', pts: 2000, type: 'discount', value: 20 }); assert.equal(d.maxOff, 80);
  assert.equal(CT.rewardDef(seed('r3')).maxOff, 100);
  assert.equal(RP.offMax(4000, PCFG), 132);
});

test('free evaluation reward: 22,500 credits, at least 85% of list at the best rate (was 6,000)', () => {
  assert.equal(seed('r4').pts, 22500); const fl = RP.freeFloor(CAT, PCFG, 'classic', 25000);
  assert.equal(fl, Math.ceil(219 * 0.85 * 120.75)); assert.ok(seed('r4').pts >= fl);
});

test('a split reward saved without a table gets the built-in one when read', () => {
  const d = CT.rewardDef({ id: 'r5', n: 'Old', pts: 9000, type: 'split', value: 90 }); assert.deepEqual(d.bySize, seed('r5').bySize);
  const e = CT.rewardDef({ id: 'r9', n: 'Kept', pts: 9000, type: 'split', value: 90, bySize: { 5000: 6000, bad: 3, 10000: -1 } }); assert.deepEqual(e.bySize, { 5000: 6000 });
});

test('free add-on cards carry a dollar cap; one saved without a cap gets the built-in cap when read', () => {
  const cfg = PK.normalize(null);
  assert.deepEqual(cfg.cards.filter((c) => c.fx.t === 'freeAddon').map((c) => [c.id, c.fx.maxOff]), [['rfeeback', 75], ['efree90', 100], ['lpair', 175]]);
  cfg.cards.filter((c) => c.fx.t === 'freeAddon').forEach((c) => assert.match(c.desc, new RegExp(`up to \\$${c.fx.maxOff}\\.`)));
  const s = PK.normalize({ cards: [{ id: 'x1', r: 'Rare', name: 'Staff Pair', on: 'checkout', fx: { t: 'freeAddon', addon: 'both' } }] });
  assert.equal(s.cards.find((c) => c.id === 'x1').fx.maxOff, 175);
});

test('5-account step: no Sniper or Mastermind, $500 minimum; under it (or with no total) the 4-account step', () => {
  const cfg = PK.normalize(null); const top = cfg.ladder.tiers.find((t) => t.n === 5);
  assert.deepEqual(top, { n: 5, packs: ['jet', 'climb'], credits: 0, min: 500 });
  assert.ok(!cfg.ladder.tiers.some((t) => t.packs.includes('strato') || t.packs.includes('orbit')));
  const five = [{ plan: 'sprint', size: 5000, qty: 5 }];
  // launch minimums (owner, Dec 23 2026): $125 / $150 / $275 / $500 for 2 / 3 / 4 / 5 accounts
  assert.equal(PK.ladderFor(cfg, five, 300).n, 4); assert.equal(PK.ladderFor(cfg, five, 499.99).n, 4); assert.equal(PK.ladderFor(cfg, five, 200).n, 3); assert.equal(PK.ladderFor(cfg, five, 88), null);
  assert.equal(PK.ladderFor(cfg, five, 500).n, 5); assert.equal(PK.ladderFor(cfg, five), null, 'no total: never promise a step with a minimum');
  assert.equal(PK.ladderFor(cfg, [{ plan: 'classic', size: 5000, qty: 2 }], 60), null); assert.equal(PK.ladderFor(cfg, [{ plan: 'classic', size: 5000, qty: 2 }], 125).n, 2);
  assert.equal(PK.fullStack(cfg, top), false); assert.equal(PK.fullStack(cfg, { packs: cfg.packs.map((p) => p.id) }), true);
  // the step's listed value (pack config card costs and odds) is a small share of the smallest order
  const avg = (r) => { const L = cfg.cards.filter((c) => c.active && c.r === r); return L.reduce((a, c) => a + c.cost, 0) / L.length; };
  const ev = (id) => { const p = cfg.packs.find((x) => x.id === id); return 3 * PK.RN.reduce((a, r, i) => a + (p.odds[i] / 100) * (p.odds[i] ? avg(r) : 0), 0); };
  const v = top.packs.reduce((a, k) => a + ev(k), 0); assert.ok(v / top.min < 0.15, `listed EV ${v.toFixed(2)} is under 15% of $${top.min}`);
});

test('saveConfig input: a free add-on card needs its cap; a step minimum is whole dollars', () => {
  const before = PK.normalize(null);
  assert.throws(() => PK.checkInput({ cards: [{ id: 'xq', r: 'Rare', name: 'Pair', on: 'checkout', fx: { t: 'freeAddon', addon: 'both' } }] }, before), /most it can take off/);
  assert.throws(() => PK.checkInput({ ladder: { tiers: [{ n: 5, packs: ['jet'], min: 'lots' }] } }, before), /smallest order/);
  PK.checkInput({ ladder: { tiers: [{ n: 5, packs: ['jet'], min: 500 }] } }, before);
});

// ---------- database ----------
let db, core; const USERS = []; let kvBack = []; const KEYS = ['content.rewards', 'packs.config', RP.KEY, 'settings.flags'];
if (DB_OK) {
  test.before(async () => {
    db = require('../../server/db'); core = require('../../server/core');
    kvBack = await db.all('SELECT k, v FROM kv WHERE k = ANY($1)', [KEYS]);
    await db.q("INSERT INTO kv(k,v) VALUES('settings.flags', '{\"packs\": true}') ON CONFLICT (k) DO UPDATE SET v = kv.v || '{\"packs\": true}'");
  });
  test.after(async () => {
    await db.q("DELETE FROM audit WHERE action='rewards.fix' AND created_at > now() - interval '1 hour'");
    await db.q('DELETE FROM user_packs WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM coupons WHERE user_id = ANY($1)', [USERS]);
    await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]);
    await db.q('DELETE FROM orders WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
    await db.q('DELETE FROM kv WHERE k = ANY($1)', [KEYS]);
    for (const r of kvBack) await db.q('INSERT INTO kv(k,v) VALUES($1,$2)', [r.k, JSON.stringify(r.v)]);
    CT.reset(); await db.end();
  });
}
async function mkUser() {
  const tag = crypto.randomBytes(5).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified,status) VALUES($1,$2,'x','Rwfix','Test','trader',true,'active') RETURNING *", ['T-RF' + tag, 'rwfix-' + tag + '@qa.fundedsky.test']);
  USERS.push(u.id); return u;
}
const putKv = (k, v) => db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v)]);

T2('the store sells at the floors: a low saved price is raised, a cap above 4x is lowered, the split "from" price is its cheapest size', async () => {
  await putKv('content.rewards', [Object.assign(clone(seed('r1')), { maxOff: 500 }), Object.assign(clone(seed('r4')), { pts: 6000 }), Object.assign(clone(seed('r5')), { pts: 9000, bySize: { 5000: 100, 50000: 60000 } }), clone(seed('r6'))]);
  CT.reset(); const L = await CT.rewards(); const by = (id) => L.find((r) => r.id === id); const cat = await core.catalog();
  assert.equal(by('r1').maxOff, RP.offMax(1500, await PK.config()));
  assert.equal(by('r4').pts, RP.freeFloor(cat, await PK.config(), 'classic', 25000));
  assert.deepEqual(by('r5').bySize, { 5000: RP.splitFloor(cat, await PK.config(), 5000, 90), 50000: 60000 }); assert.equal(by('r5').pts, by('r5').bySize[5000]);
  assert.equal(by('r6').pts, 12000);
});

T2('Back Office save refuses a reward below its floors, with the numbers; the seed saves as it is', async () => {
  const at = (r) => CT.set('rewards', [r]);
  await assert.rejects(at(Object.assign(clone(seed('r1')), { maxOff: undefined })), /most it takes off/);
  await assert.rejects(at(Object.assign(clone(seed('r3')), { maxOff: 200 })), /at most \$132/);
  await assert.rejects(at(Object.assign(clone(seed('r4')), { pts: 6000 })), /at least 22,478 credits/);
  await assert.rejects(at(Object.assign(clone(seed('r5')), { bySize: { 200000: 9000 } })), /\$200K account it must cost at least 193,200 credits.*\$16,000/);
  await assert.rejects(at(Object.assign(clone(seed('r5')), { bySize: undefined })), /credits for each funded account size/);
  await CT.set('rewards', clone(SEED)); CT.reset();
  assert.deepEqual((await db.one("SELECT v FROM kv WHERE k='content.rewards'")).v.map((r) => [r.id, r.maxOff || null]), [['r1', 40], ['r2', 60], ['r3', 100], ['r4', null], ['r5', null], ['r6', null]]);
});

T2('priceCart: a reward code with its cap takes at most the cap; a free add-on card code is capped too', async () => {
  const u = await mkUser(); const mk = async (kind, pct, meta, source) => { const c = 'FS-QRF-' + crypto.randomBytes(4).toString('hex').toUpperCase(); await db.q("INSERT INTO coupons(code,user_id,pct,label,kind,source,meta) VALUES($1,$2,$3,$4,$5,$6,$7)", [c, u.id, pct, 'Reward: test', kind, source, JSON.stringify(meta)]); return c; };
  const cat = await core.catalog(); const pro = cat.plans.find((p) => p.id === 'wide' && p.active !== false); if (!pro) return; const big = Math.max(...pro.sizes.map((z) => Number(z.size)));
  const p1 = await core.priceCart([{ plan: 'wide', size: big, qty: 1 }], { userId: u.id, coupon: await mk('discount', 25, { reward: 'r3', maxOff: 100 }, 'reward') });
  const ln = p1.lines.find((l) => l.kind === 'coupon'); assert.equal(ln.amount, -100); assert.equal(ln.note, 'Up to $100 off');
  const p2 = await core.priceCart([{ plan: 'wide', size: big, qty: 1, addons: ['split90', 'feeBack'] }], { userId: u.id, coupon: await mk('free_addon', 0, { card: 'lpair', addon: 'both', maxOff: 175 }, 'card') });
  assert.equal(p2.lines.find((l) => l.kind === 'coupon').amount, -175);
});

T2('grantForOrder: a 5-account order under $500 gets the 4-account step, $500 or more gets Swing + Day Trader', async () => {
  const u = await mkUser(); const cfg = await PK.config(true); const five = [{ plan: 'sprint', size: 5000, qty: 5 }];
  const mkO = async (total) => db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,total,status) VALUES($1,$2,'evaluation',$3,$4,$4,'paid') RETURNING *", ['FS-ORD-QRF' + crypto.randomBytes(3).toString('hex'), u.id, JSON.stringify(five), total]);
  const t5 = cfg.ladder.tiers.find((t) => t.n === 5); assert.ok(t5 && t5.min === 500, 'the lane config has the new 5-account step');
  const g1 = await db.tx((c) => mkO(300).then((o) => PK.grantForOrder(c, o))); assert.equal(g1.label, 'Day Trader Pack + Scalper Pack');
  assert.equal(await db.tx((c) => mkO(88).then((o) => PK.grantForOrder(c, o))), null, 'under every launch minimum: no packs');
  const g2 = await db.tx((c) => mkO(500).then((o) => PK.grantForOrder(c, o))); assert.equal(g2.label, 'Swing Pack + Day Trader Pack');
  assert.equal((await PK.ladderLine(five, 300)).label, 'Day Trader Pack + Scalper Pack'); assert.equal((await PK.ladderLine(five, 640)).label, 'Swing Pack + Day Trader Pack');
});

T2('migrate: built-in rewards, cards and the 5-account step take the new version; staff edits kept and listed; runs once', async () => {
  await db.q('DELETE FROM kv WHERE k=$1', [RP.KEY]);
  const oldRw = [clone(RP.PRE_RW.r1[0]), Object.assign(clone(RP.PRE_RW.r3[0]), { pts: 3500 }), clone(RP.PRE_RW.r4[2]), clone(RP.PRE_RW.r5[0]), clone(seed('r6')), { id: 'rx', n: 'Staff 30%', d: '', pts: 5000, type: 'discount', value: 30 }];
  await putKv('content.rewards', oldRw);
  const cfg = clone(await PK.config(true)); const raw = { packs: cfg.packs, bundles: cfg.bundles, rules: cfg.rules, cards: cfg.cards.map((c) => (RP.PRE_CARDS[c.id] ? Object.assign(clone(RP.PRE_CARDS[c.id]), { active: true }) : c)), ladder: Object.assign({}, cfg.ladder, { tiers: cfg.ladder.tiers.filter((t) => t.n !== 5).concat([{ n: 5, packs: ['takeoff', 'climb', 'jet', 'strato', 'orbit'], credits: 0, full: true }]) }) };
  raw.cards.find((c) => c.id === 'efree90').name = 'Staff Free Split'; delete raw.cards.find((c) => c.id === 'efree90').fx.maxOff;
  await putKv('packs.config', raw);
  const r = await RP.migrate();
  assert.equal(r.result, 'partial');
  assert.deepEqual(r.rewards.replaced.sort(), ['r1', 'r4', 'r5']); assert.deepEqual(r.rewards.kept.map((k) => [k.id, k.why]), [['r3', 'edited by staff'], ['rx', 'added by staff']]);
  assert.deepEqual(r.cards.replaced.sort(), ['lpair', 'rfeeback']); assert.deepEqual(r.cards.kept, [{ id: 'efree90', name: 'Staff Free Split', why: 'edited by staff', capped: 100 }]);
  assert.deepEqual(r.ladder.changed, { from: ['takeoff', 'climb', 'jet', 'strato', 'orbit'], to: ['jet', 'climb'], min: 500 });
  const rw = (await db.one("SELECT v FROM kv WHERE k='content.rewards'")).v; assert.deepEqual(rw.find((x) => x.id === 'r1'), seed('r1')); assert.equal(rw.find((x) => x.id === 'r3').pts, 3500); assert.deepEqual(rw.find((x) => x.id === 'r5'), seed('r5'));
  const pc = (await db.one("SELECT v FROM kv WHERE k='packs.config'")).v; assert.deepEqual(pc.ladder.tiers.find((t) => t.n === 5), { n: 5, packs: ['jet', 'climb'], credits: 0, min: 500 });
  assert.equal(pc.cards.find((c) => c.id === 'lpair').fx.maxOff, 175); assert.equal(pc.cards.find((c) => c.id === 'efree90').name, 'Staff Free Split');
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='rewards.fix' AND meta->>'migration'=$1", [RP.KEY]));
  assert.equal((await db.one('SELECT v FROM kv WHERE k=$1', [RP.KEY])).v.state, 'done');
  // a second start does nothing; the kept staff reward is still sold capped ($4 per percent: 30% -> $120, under 4x its credits' cash price)
  assert.equal(await RP.migrate(), null); CT.reset();
  assert.equal((await CT.rewards()).find((x) => x.id === 'rx').maxOff, Math.min(120, RP.offMax(5000, await PK.config(true))));
});

T2('migrate: the launch-plans step (Swing + Day Trader, no minimum) gets the minimum; no saved rewards is fine; two starts at once change it once', async () => {
  await db.q('DELETE FROM kv WHERE k = ANY($1)', [[RP.KEY, 'content.rewards']]);
  const cfg = clone(await PK.config(true)); cfg.ladder.tiers = cfg.ladder.tiers.filter((t) => t.n !== 5).concat([{ n: 5, packs: ['jet', 'climb'], credits: 0, full: false }]); await putKv('packs.config', cfg);
  const [a, b] = await Promise.all([RP.migrate(), RP.migrate()]); const done = [a, b].filter(Boolean); assert.equal(done.length, 1);
  assert.equal(done[0].rewards.saved, false); assert.deepEqual(done[0].ladder.changed, { from: ['jet', 'climb'], to: ['jet', 'climb'], min: 500 });
  assert.equal((await db.one("SELECT count(*)::int n FROM audit WHERE action='rewards.fix' AND created_at > now() - interval '1 minute' AND meta->'ladder'->'changed'->>'min' = '500' AND meta->'rewards'->>'saved' = 'false'")).n, 1);
});
