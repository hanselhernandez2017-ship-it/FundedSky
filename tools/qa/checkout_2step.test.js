#!/usr/bin/env node
// 2-Step evaluations at checkout (lane checkout-2step):
//   - Draft 2-Step plans are never sold: priceCart refuses them (and publicCatalog lists active plans only)
//   - set Live the way the Catalog page publishes (active true, draft removed), they are priced from the catalog: base line
//     "$50K Classic 2-Step · Evaluation", 90% Split and Fee Back
//   - codes and cards naming a family's plan (classic) apply to its 2-Step plan too; a code or card for another family does not;
//     a code naming classic2 alone does not apply to Classic 1-Step (owner, Dec 21 2026)
//   - the bundle ladder counts a family's 1-Step and 2-Step accounts together; another family's account starts its own ladder
//   - an affiliate's code discounts a 2-Step cart and earns commission on the paid order
//   - free-evaluation codes for Classic stay Classic 1-Step; competitions never use a 2-Step plan
//   - the free-pack switch of a family covers its 2-Step plan
//   - fulfilment: a paid classic2 order opens a stage 1 (Phase 1) evaluation with the two-step snapshot (eval2) on FundedSky Trade,
//     and its ready email names "Classic 2-Step"
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/checkout_2step.test.js
//
// Local lane database only (fs_<lane> on localhost); stop the lane server first. The catalog row and list.affiliates are put back
// as they were at the end, and everything the tests make (users, orders, accounts, coupons) is removed. Mail is recorded, not sent.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const EventEmitter = require('events');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 40, maxLev: 20 }, o)); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
const CFG0 = { startBalance: 10000, takerBps: 0, makerBps: 0, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e7, bookMaxAge: 3000 };
const TWO = ['sprint2', 'classic2', 'wide2'];
let db, core, B, M, PW, R; let CAT0 = null; let AFF0 = null; let mailT = null; const USERS = []; const SENT = [];
const tag = () => crypto.randomBytes(5).toString('hex');
async function mkUser() {
  const t = tag(); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified) VALUES($1,$2,'x','Checkout','TwoStep','trader',true) RETURNING id", ['T-C2' + t, 'checkout2step-' + t + '@qa.fundedsky.test']);
  USERS.push(u.id); return u.id;
}
// The catalog row changed in place (the server's 15s cache is refreshed); f gets a copy of the stored data
async function editCat(f) { const d = JSON.parse(JSON.stringify((await db.one('SELECT data FROM catalog WHERE id=1')).data)); f(d); await db.q('UPDATE catalog SET data=$1 WHERE id=1', [d]); return core.catalog(true); }
// Live as the Catalog page publishes it (web/admin/pages/catalog.js planExtras + toCat0): active true, no draft key
const goLive = (d) => { d.plans.forEach((p) => { if (TWO.includes(p.id)) { p.active = true; delete p.draft; } }); };
const card = async (uid, kind, meta, pct) => { const code = 'CARD-QA' + tag().toUpperCase(); await db.q("INSERT INTO coupons(code,user_id,pct,label,kind,source,expires_at,meta) VALUES($1,$2,$3,$4,$5,'card', now() + interval '30 days',$6)", [code, uid, pct || 0, 'Card: QA ' + kind, kind, JSON.stringify(meta)]); return code; };
const line = (pr, re) => pr.lines.find((l) => re.test(l.label));
const err = async (p) => { try { await p; } catch (e) { return e.message; } return null; };

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  core = require('../../server/core'); B = require('../../server/trade/bridge'); M = require('../../server/mail'); PW = require('../../server/perpsw'); R = require('../../server/rules');
  mailT = M.t; M.t = (key, uid, vars) => { SENT.push({ key, uid, vars }); };
  const ENG = require('../../server/trade/engine'); const F = new FakeFeed(); F.add('BTC-PERP', { sym: 'BTC' });
  const E = ENG.create({ db, feed: F, cfg: CFG0, markets: {}, audit: async () => {} }); B.use(E); PW.setEngine(E);
  CAT0 = (await db.one('SELECT data FROM catalog WHERE id=1')).data; AFF0 = ((await db.one("SELECT v FROM kv WHERE k='list.affiliates'")) || {}).v || null;
});
test.after(async () => {
  if (!DB_OK) return;
  M.t = mailT; await B.drain().catch(() => {});
  if (CAT0) await db.q('UPDATE catalog SET data=$1 WHERE id=1', [CAT0]);
  await db.q("INSERT INTO kv(k,v) VALUES('list.affiliates',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify(AFF0 || [])]);
  const ids = (await db.all('SELECT id FROM accounts WHERE user_id = ANY($1)', [USERS])).map((x) => x.id);
  const ocodes = (await db.all('SELECT code FROM orders WHERE user_id = ANY($1)', [USERS])).map((x) => x.code);
  const tids = (await db.all('SELECT id FROM trade_accounts WHERE user_id = ANY($1)', [USERS])).map((x) => 'T' + x.id);
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [ids.concat(ocodes, tids)]);
  await db.q('DELETE FROM trade_accounts WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM accounts WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM coupons WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM user_packs WHERE user_id = ANY($1)', [USERS]).catch(() => {});
  await db.q('DELETE FROM orders WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await core.catalog(true); await db.end();
});

T2('Draft 2-Step plans are not sold; publicCatalog lists active plans only', async () => {
  const cat = await editCat((d) => { d.plans.forEach((p) => { if (TWO.includes(p.id)) { p.active = false; p.draft = true; } }); });
  assert.ok(R.isTwoStep(cat, 'classic2'), 'the lane catalog has the 2-Step plans');
  for (const plan of TWO) assert.equal(await err(core.priceCart([{ plan, size: 50000, qty: 1 }])), 'Unknown plan', plan);
  // the gate is the plan's active flag alone: /api/catalog (index.js publicCatalog) and priceCart read only that
  const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'index.js'), 'utf8');
  assert.match(SRC, /const pubPlans = c\.plans\.filter\(\(p\) => p\.active\)/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'core.js'), 'utf8'), /const p = planDef\(cat, it\.plan\); if \(!p \|\| !p\.active\) bad\('Unknown plan'\);/);
});

T2('Live 2-Step: priced from the catalog, with add-ons', async () => {
  const cat = await editCat(goLive);
  const p2 = core.planDef(cat, 'classic2'); const unit = core.priceOf(core.sizeDef(cat, 'classic2', 50000));
  const pr = await core.priceCart([{ plan: 'classic2', size: 50000, addons: ['split90', 'feeBack'], qty: 1 }]);
  assert.equal(pr.items[0].plan, 'classic2'); assert.equal(pr.items[0].unit, unit); assert.equal(pr.items[0].platform, 'FundedSky Trade');
  assert.equal(pr.lines[0].label, `$50K ${p2.short} · Evaluation`); assert.match(pr.lines[0].label, /Classic 2-Step/);
  const sp = core.addonAmt(cat.addons.split90, 'classic2', unit); const fb = core.addonAmt(cat.addons.feeBack, 'classic2', unit);
  assert.equal(line(pr, /^90% Split/).amount, sp); assert.equal(line(pr, /^Fee Back/).amount, fb);
  assert.equal(pr.total, unit + sp + fb); assert.ok(Number.isInteger(pr.total));
  // the 1-Step plan of the same family is unchanged
  const one = await core.priceCart([{ plan: 'classic', size: 50000, qty: 1 }]);
  assert.equal(one.lines[0].label, '$50K Classic · Evaluation'); assert.equal(one.total, core.priceOf(core.sizeDef(cat, 'classic', 50000)));
});

T2('Promo codes: a code naming a family covers its 2-Step plan; another family\'s code does not; a 2-Step-only code skips 1-Step', async () => {
  const P = (code, plans) => ({ code, name: code, pct: 10, vtype: 'percent', value: 10, plans, active: true });
  const cat = await editCat((d) => { goLive(d); d.promos = (d.promos || []).concat([P('QA2FAM', ['classic']), P('QA2OTHER', ['sprint']), P('QA2ONLY', ['classic2'])]); });
  const unit = core.priceOf(core.sizeDef(cat, 'classic2', 50000));
  const a = await core.priceCart([{ plan: 'classic2', size: 50000, qty: 1 }], { promo: 'QA2FAM' });
  assert.equal(a.promo, 'QA2FAM'); assert.equal(a.total, core.wDown(unit * 0.9));
  assert.match(await err(core.priceCart([{ plan: 'classic2', size: 50000, qty: 1 }], { promo: 'QA2OTHER' })), /does not apply/);
  const b = await core.priceCart([{ plan: 'classic2', size: 50000, qty: 1 }], { promo: 'QA2ONLY' }); assert.equal(b.promo, 'QA2ONLY');
  assert.match(await err(core.priceCart([{ plan: 'classic', size: 50000, qty: 1 }], { promo: 'QA2ONLY' })), /does not apply/);
  assert.equal(core.promoFor(cat, 'QA2FAM', 'classic2').applies, true); assert.equal(core.promoFor(cat, 'QA2OTHER', 'classic2').applies, false);
});

T2('Pack cards: a Classic card applies to Classic 2-Step; a Starter card does not; a free add-on card works on 2-Step', async () => {
  await editCat(goLive); const uid = await mkUser();
  const cl = await card(uid, 'discount', { card: 'qa', plan: 'classic', maxOff: 1000 }, 10);
  const pr = await core.priceCart([{ plan: 'classic2', size: 50000, qty: 1 }], { userId: uid, coupon: cl });
  assert.equal(pr.coupon, cl); assert.ok(line(pr, /^Card: QA/).amount < 0);
  const st = await card(uid, 'discount', { card: 'qa', plan: 'sprint', maxOff: 1000 }, 10);
  assert.match(await err(core.priceCart([{ plan: 'classic2', size: 50000, qty: 1 }], { userId: uid, coupon: st })), /This card is for Starter evaluations/);
  const fa = await card(uid, 'free_addon', { card: 'qa', plan: 'classic', addon: 'split90' });
  const p3 = await core.priceCart([{ plan: 'classic2', size: 50000, addons: ['split90'], qty: 1 }], { userId: uid, coupon: fa });
  assert.equal(-line(p3, /^Card: QA free_addon/).amount, line(p3, /^90% Split/).amount);
  // the card picked automatically at the cart sees the 2-Step line too
  const auto = await core.priceCart([{ plan: 'classic2', size: 50000, qty: 1 }], { userId: uid });
  if (await require('../../server/packs').enabled()) assert.ok(auto.autoCard && [cl].includes(auto.coupon), 'the Classic card is applied on its own');
});

T2('Bundle ladder: Classic 1-Step and 2-Step count together; another family starts its own', async () => {
  const cat = await editCat(goLive);
  const c1 = core.priceOf(core.sizeDef(cat, 'classic', 50000)); const c2 = core.priceOf(core.sizeDef(cat, 'classic2', 50000));
  const pr = await core.priceCart([{ plan: 'classic', size: 50000, qty: 1 }, { plan: 'classic2', size: 50000, qty: 1 }]);
  const bun = line(pr, /^Bundle/); assert.ok(bun, 'a bundle line'); assert.match(bun.label, /2 Accounts/);
  // the 2nd account (the cheaper one, the 2-Step) gets the ladder's 2nd step, rounded to whole dollars
  const step2 = (cat.bundleLadder || [0, 10])[1]; assert.equal(-bun.amount, c2 - core.wDown(c2 - c2 * step2 / 100)); assert.equal(pr.total, c1 + c2 + bun.amount);
  const other = await core.priceCart([{ plan: 'sprint', size: 50000, qty: 1 }, { plan: 'classic2', size: 50000, qty: 1 }]);
  assert.equal(line(other, /^Bundle/), undefined, 'Starter and Classic 2-Step are different families');
  const two = await core.priceCart([{ plan: 'classic2', size: 50000, qty: 2 }]); assert.ok(line(two, /^Bundle/));
});

T2('Free-evaluation codes for Classic stay Classic 1-Step; competitions never use a 2-Step plan', async () => {
  const cat = await editCat(goLive); const uid = await mkUser(); const code = 'FREE-QA' + tag().toUpperCase();
  await db.q("INSERT INTO coupons(code,user_id,pct,label,kind,source,meta,size) VALUES($1,$2,0,'Reward: Free $25K Classic Evaluation','free_eval','reward',$3,25000)", [code, uid, JSON.stringify({ size: 25000, plan: 'classic' })]);
  assert.match(await err(core.priceCart([{ plan: 'classic2', size: 25000, qty: 1 }], { userId: uid, coupon: code })), /Free \$25K Classic Evaluation/);
  const ok = await core.priceCart([{ plan: 'classic', size: 25000, qty: 1 }], { userId: uid, coupon: code }); assert.equal(ok.total, 0);
  const C = require('../../server/comps');
  assert.throws(() => C.planFor(cat, 50000, 'classic2'), /not on sale on FundedSky Trade/);
  assert.equal(C.planFor(cat, 50000, 'classic').plan, 'classic');
});

T2('Free packs: the family switch covers its 2-Step plan', async () => {
  const P = require('../../server/packs');
  const cfg = (plans) => ({ ladder: { on: true, plans, tiers: [{ n: 2, packs: ['x'], credits: 0 }] } });
  const items = [{ plan: 'classic2', qty: 1 }, { plan: 'classic', qty: 1 }];
  assert.ok(P.ladderFor(cfg({ sprint: true, classic: true, wide: true }), items));
  assert.equal(P.ladderFor(cfg({ classic: false }), items), null, 'Classic off: neither Classic account counts');
  assert.ok(P.ladderFor(cfg({ classic: false, classic2: true }), items.concat([{ plan: 'classic2', qty: 1 }])), 'a 2-Step plan\'s own switch wins');
});

T2('Affiliate code on a 2-Step cart: discount at checkout, commission on the paid order', async () => {
  await editCat(goLive); const aff = await mkUser(); const buyer = await mkUser(); const acode = 'QA2AFF' + tag().toUpperCase();
  await db.q("INSERT INTO kv(k,v) VALUES('list.affiliates',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify((AFF0 || []).concat([{ user: aff, code: acode, status: 'active', tier: 'Bronze' }]))]);
  const pr = await core.priceCart([{ plan: 'classic2', size: 25000, qty: 1 }], { promo: acode, userId: buyer, noCard: true });
  assert.equal(pr.affiliate, aff); assert.ok(pr.discount > 0);
  const o = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,promo,status,provider,paid_at,meta) VALUES($1,$2,'evaluation',$3,$4,$5,$6,$7,$8,'paid','test',now(),$9) RETURNING id",
    ['FS-ORD-QA' + tag(), buyer, JSON.stringify(pr.lines), JSON.stringify(pr.items), pr.subtotal, pr.discount, pr.total, pr.promo, JSON.stringify({ affiliate: aff })]);
  await core.fulfilOrder(o.id);
  const m = (await db.one('SELECT meta FROM orders WHERE id=$1', [o.id])).meta;
  assert.equal(m.comm.aff, aff); assert.ok(m.comm.amt > 0); assert.equal(m.comm.amt, Math.round(pr.total * m.comm.rate) / 100);
});

T2('Fulfilment: a paid classic2 order opens a Phase 1 (stage 1) evaluation with the two-step snapshot on FundedSky Trade', async () => {
  const cat = await editCat(goLive); const uid = await mkUser();
  const pr = await core.priceCart([{ plan: 'classic2', size: 50000, addons: ['feeBack'], qty: 1 }], { userId: uid, noCard: true });
  const o = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,provider,paid_at) VALUES($1,$2,'evaluation',$3,$4,$5,$6,$7,'paid','test',now()) RETURNING id, code",
    ['FS-ORD-QA' + tag(), uid, JSON.stringify(pr.lines), JSON.stringify(pr.items), pr.subtotal, pr.discount, pr.total]);
  const f = await core.fulfilOrder(o.id); assert.equal(f.accounts.length, 1);
  const a = await db.one('SELECT * FROM accounts WHERE id=$1', [f.accounts[0]]);
  assert.equal(a.plan, 'classic2'); assert.equal(a.kind, 'evaluation'); assert.equal(a.stage, 1); assert.equal(a.phase, 'active'); assert.equal(a.platform, 'FundedSky Trade');
  assert.equal(a.rs.o.steps, 2); assert.ok(a.rs.o.eval2 && a.rs.o.eval2.target > 0, 'the snapshot carries Phase 2 (eval2)');
  assert.deepEqual(a.rs.o.eval2, cat.planRules.classic2[50000].eval2); assert.deepEqual(a.addons, ['feeBack']); assert.equal(Number(a.fees.price), pr.items[0].unit);
  assert.equal(core.isPhase1(cat, a), true);
  const ta = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [a.id]); assert.ok(ta, 'the trade account opened'); assert.equal(ta.rules.target, 4000, 'Phase 1: 8% of 50K');
  const r = R.rulesFor(cat, a); assert.equal(r.steps, 2); assert.equal(r.stage, 1); assert.deepEqual(r.targets, [4000, 2500]);
  const mail = SENT.find((x) => x.key === 'ready' && x.uid === uid); assert.ok(mail, 'the ready email');
  assert.equal(mail.vars.acct_kind, 'Classic 2-Step evaluation'); assert.equal(mail.vars.plan, 'Classic 2-Step'); assert.match(mail.vars.rules_line, /Phase 2 account opens on its own/);
  const ord = await db.one('SELECT lines FROM orders WHERE id=$1', [o.id]); assert.equal(ord.lines[0].label, '$50K Classic 2-Step · Evaluation');
  // a 1-Step order's ready email is unchanged
  const u2 = await mkUser(); const p1 = await core.priceCart([{ plan: 'classic', size: 25000, qty: 1 }], { userId: u2, noCard: true });
  const o1 = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,provider,paid_at) VALUES($1,$2,'evaluation',$3,$4,$5,$6,$7,'paid','test',now()) RETURNING id", ['FS-ORD-QA' + tag(), u2, JSON.stringify(p1.lines), JSON.stringify(p1.items), p1.subtotal, p1.discount, p1.total]);
  await core.fulfilOrder(o1.id); const m1 = SENT.find((x) => x.key === 'ready' && x.uid === u2);
  assert.equal(m1.vars.acct_kind, 'evaluation'); assert.equal(m1.vars.plan, 'Classic Plan'); assert.match(m1.vars.rules_line, /stay the same until you pass/);
});
