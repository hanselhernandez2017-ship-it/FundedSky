#!/usr/bin/env node
// Whole-dollar prices (owner, Dec 4): every price a buyer sees or pays is a whole dollar amount, whatever discount applies.
//   - each discounted line is rounded DOWN (never more than the advertised % off); the floor (Catalog floor, the 50% total cap)
//     still holds, rounded UP when it has cents (core.wholeTake)
//   - every plan x size x discount: each bundle level, 30% / 15% / 7% codes, a sale, a scheduled price, staff and reward codes, a
//     saved card, a free-account code, add-ons with discounts, fixed and "up to $X" codes with cents, floor and cap cases
//   - the order, the stored amounts, the test-mode charge and the receipt all agree exactly; whole-dollar receipts show no ".00",
//     an old order with cents keeps its cents
//   - the live lineup (Sprint, Classic, Wide and their 2-Step routes on FundedSky Trade, Dec 22): prices are read from the catalog,
//     never typed in, so a price change does not stop these checks; its evaluations cannot be reset and have no activation fee
//
//   node --test tools/qa/whole_dollars.test.js                                                        (pure tests only)
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/whole_dollars.test.js (also in process, lane database)
//
// The database must be local (localhost, named fs_<lane>); never fs, production or Railway. Payments use the built-in test card;
// nothing leaves the machine. Rows this makes are tagged WD-<run> (example.invalid addresses) and removed at the end, except audit
// entries. Catalog changes made for a test are put back in the same test.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

const ROOT = path.join(__dirname, '..', '..');
const core = require('../../server/core');
const U = require('../../server/util');
const isInt = (v) => Number.isInteger(Math.round(Number(v) * 100) / 100);

// ---------- pure ----------
test('wholeTake: the line rounds down to whole dollars, never under its floor rounded up', () => {
  const { wholeTake: W } = core;
  assert.equal(W(157, 157 * 0.3, 0), 48, '$157 at 30% off is $109.90: the buyer pays $109');
  assert.equal(W(100, 100 * 0.07, 0), 7, 'float noise (7.000000000000001) does not cost or give a dollar');
  assert.equal(W(110, 110 * 0.3, 0), 33, '$77 exactly stays $77');
  assert.equal(W(49, 49 * 0.8, 24.5), 24, 'under the floor: the floor rounded up ($25)');
  assert.equal(W(49, 49 * 0.8, 25), 24);
  assert.equal(W(20, 30, 25), 0, 'a line already under its floor gets nothing more off');
  assert.equal(W(99, 0, 0), 0); assert.equal(W(0, 10, 0), 0); assert.equal(W(99, 120, 0), 99, 'never below zero');
  for (let p = 1; p <= 100; p++) for (const price of [49, 79, 99, 129, 149, 157, 159, 179, 229, 239, 329, 339, 349, 449, 499, 669, 829]) {
    const t = W(price, price * p / 100, 0); assert.ok(Number.isInteger(t), `${price} ${p}%`); assert.ok(t >= price * p / 100 - 1e-9, 'never less off than advertised'); assert.ok(t < price * p / 100 + 1, 'less than a dollar more');
  }
});
test('usd / usdFor: whole dollars without ".00", cents only where the amount has them', () => {
  assert.equal(U.usd(110), '$110'); assert.equal(U.usd(110.05), '$110.05'); assert.equal(U.usd(1240), '$1,240'); assert.equal(U.usd(109.999999), '$110');
  assert.equal(U.usdFor([110, -12, 98])(110), '$110'); assert.equal(U.usdFor([110.05, 98])(98), '$98.00', 'a document with cents keeps them on every line');
});
test('static: every discount in priceCart and priceReset goes through wholeTake; displays use the whole-dollar formatter', () => {
  const C = fs.readFileSync(path.join(ROOT, 'server', 'core.js'), 'utf8'); const P = fs.readFileSync(path.join(ROOT, 'server', 'payments.js'), 'utf8');
  const pc = C.slice(C.indexOf('async function priceCart('), C.indexOf('const ordCode ='));
  assert.equal((pc.match(/wholeTake\(/g) || []).length >= 6, true, 'promo, ladder, old bundle, % code, free account, saved card');
  assert.doesNotMatch(pc, /\* Number\(c\.pct\) \/ 100\); discount/, 'no raw % reward amount');
  assert.match(pc, /const capMax = \(\) => wDown\(.* \* CAP \/ 100\)/, 'the total cap rounds the discount down (the price up), one basis for the bundle and cards');
  const pr = P.slice(P.indexOf('async function priceReset('), P.indexOf('async function quoteReset('));
  assert.equal((pr.match(/core\.wholeTake\(/g) || []).length, 2);
  assert.doesNotMatch(P, /total: money2\(o\.total\)/, 'the receipt email total'); assert.match(P, /const m\$ = usdFor\(/);
  const A = fs.readFileSync(path.join(ROOT, 'server', 'automations.js'), 'utf8'); assert.match(A, /core\.priceCart\(items, \{ promo, coupon: code, userId: o\.user_id \}\)/, 'the checkout reminder email quotes the real price');
  const H = fs.readFileSync(path.join(ROOT, 'web', 'landing2', 'HeroT.dc.html'), 'utf8'); assert.match(H, /const offP = \(p, v\) => \(p\.promo \? Math\.floor\(v \* \(100 - PR\.pct\) \/ 100 \+ 1e-6\) : v\);/);
  for (const f of ['tr_pages2.js', 'tr_pages5.js']) { const s = fs.readFileSync(path.join(ROOT, 'web', 'src', f), 'utf8'); assert.doesNotMatch(s, /Math\.round\((pr|z\[1\]) \* off\)/, f); }
});

// ---------- in process, lane database ----------
const dbt = (name, fn) => (DB_OK ? test(name, { timeout: 300000 }, fn) : test(name + ' (skipped: set DATABASE_URL to a local fs_<lane> database)', { skip: true }, () => {}));
const db = require('../../server/db');
const PAY = DB_OK ? require('../../server/payments') : null;
const TAG = 'WD-' + Date.now().toString(36).toUpperCase();
const made = { users: [], accounts: [], orders: [] };
let n = 0;
async function mkUser(o = {}) {
  n += 1; const u = await db.one(`INSERT INTO users(tid,email,pass_hash,first,last,role,status,kyc_status,verified,mfa_on,country,points) VALUES($1,$2,'x','Whole',$3,$4,'active','verified',true,false,'United States',0) RETURNING *`,
    [`${TAG}-${n}`, `${TAG.toLowerCase()}-${n}@example.invalid`, 'T' + n, o.role || 'trader']);
  made.users.push(u.id); return u;
}
async function mkCoupon(uid, o) {
  const code = `${TAG}-C${++n}`;
  await db.q("INSERT INTO coupons(code,user_id,pct,label,kind,source,size,meta,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8, now() + interval '30 days')", [code, uid, o.pct || 0, o.label || 'Test ' + code, o.kind || 'discount', o.source || 'reward', o.size || null, JSON.stringify(o.meta || {})]);
  return code;
}
async function withCatalog(change, fn) {
  const before = (await db.one('SELECT data FROM catalog WHERE id=1')).data; const c = JSON.parse(JSON.stringify(before)); change(c);
  await db.q('UPDATE catalog SET data=$1 WHERE id=1', [c]); await core.catalog(true);
  try { return await fn(c); } finally { await db.q('UPDATE catalog SET data=$1 WHERE id=1', [before]); await core.catalog(true); }
}
const item = (plan, size, addons, qty) => ({ plan, size, addons: addons || [], qty: qty || 1 });
// every line, the subtotal, the discount and the total are whole dollars, and they add up
function whole(pr, what) {
  for (const l of pr.lines) assert.ok(isInt(l.amount), `${what}: line "${l.label}" is ${l.amount}`);
  for (const k of ['subtotal', 'discount', 'total']) assert.ok(isInt(pr[k]), `${what}: ${k} is ${pr[k]}`);
  const sum = Math.round(pr.lines.reduce((t, l) => t + Number(l.amount), 0) * 100) / 100;
  assert.equal(sum, pr.total, `${what}: the lines add up to the total`); assert.equal(Math.round((pr.subtotal - pr.discount) * 100) / 100, pr.total, `${what}: subtotal - discount`);
  assert.ok(pr.total >= 0, what);
}
// the price a promo of p% leaves on one line, rounded down, never under the floor (rounded up)
const promoRef = (price, p, floor) => Math.max(Math.ceil(floor - 1e-6), Math.floor(price * (100 - p) / 100 + 1e-6));
// the same ladder as the catalog default (1st full, 2nd 10%, 3rd 15%, 4th 20%, 5th free) on one line of n accounts, then the 50% cap
const LAD = [0, 10, 15, 20, 100];
function ladderRef(unit, nAcc, floor, after) {
  const per = after == null ? unit : after; let take = 0; let free = 0; for (let i = 0; i < nAcc; i++) { take += per * LAD[i % 5] / 100; if (LAD[i % 5] >= 100) free += 1; }
  const rem = per * nAcc; const fl = floor * nAcc - free * floor; let line = Math.max(Math.min(rem, Math.ceil(fl - 1e-6)), Math.floor(rem - take + 1e-6));
  if (nAcc < 2) line = rem;
  return Math.max(line, Math.ceil(unit * nAcc * 50 / 100 - 1e-6));
}
const sizeOf = (cat, plan, size) => cat.plans.find((p) => p.id === plan).sizes.find((z) => z.size === size);
// the list price of a plan and size in the live catalog
const LP = (cat, plan, size) => core.priceOf(sizeOf(cat, plan, size));

let T;
test.before(async () => { if (!DB_OK) return; T = await mkUser(); });
test.after(async () => {
  if (DB_OK) {
    const uids = made.users; const ids = (await db.all('SELECT id FROM accounts WHERE user_id = ANY($1)', [uids]).catch(() => [])).map((x) => x.id);
    try {
      for (const t of ['payouts', 'trades', 'days', 'trades_reset', 'days_reset']) await db.q(`DELETE FROM ${t} WHERE account_id = ANY($1)`, [ids]).catch(() => {});
      await db.q('DELETE FROM accounts WHERE parent_id = ANY($1)', [ids]).catch(() => {});
      await db.q('DELETE FROM accounts WHERE id = ANY($1)', [ids]).catch((e) => console.error('cleanup accounts', e.message));
      for (const t of ['user_packs', 'orders', 'sessions', 'notifications', 'points_log', 'payout_methods', 'coupons', 'mail_outbox', 'outbox']) await db.q(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [uids]).catch(() => {});
      await db.q('DELETE FROM users WHERE id = ANY($1)', [uids]).catch((e) => console.error('cleanup users (left in place)', e.message));
    } catch (e) { console.error('cleanup', e.message); }
  }
  try { await db.pool.end(); } catch (e) { /* no database */ }
});

// the test codes: a 30%, a 15% and an odd 7% code; 7% on add-ons too; fixed and "up to" codes with cents; a sale (automatic 15%)
const CODES = (c) => { c.promos = (c.promos || []).filter((p) => !String(p.code).startsWith(TAG)).concat([
  { code: TAG + '30', name: 'Test 30', pct: 30, active: true, plans: [] }, { code: TAG + '15', name: 'Test 15', pct: 15, active: true, plans: [] },
  { code: TAG + '7', name: 'Test 7', pct: 7, active: true, plans: [] }, { code: TAG + '7A', name: 'Test 7 Add-Ons', pct: 7, active: true, plans: [], lines: { base: true, addon: true } },
  { code: TAG + 'FX', name: 'Test Fixed', vtype: 'fixed', value: 10.55, active: true, plans: [] }, { code: TAG + 'MX', name: 'Test Up To', pct: 30, maxOff: 20.5, active: true, plans: [] }]); };

dbt('every plan x size: no discount, each bundle level, 30% / 15% / 7% codes, a code on add-ons: whole dollars, rounded down', async () => {
  await withCatalog(CODES, async (cat) => {
    const maxP = Number(cat.maxPromoPct || 30); let cases = 0;
    for (const p of cat.plans.filter((x) => x.active)) for (const z of p.sizes) {
      const unit = core.priceOf(z); const floor = Number(z.floor || 0); const what = `${p.id} ${z.size}`; const inLadder = !(p.bundleOff && p.bundleOff.tier);
      const one = await core.priceCart([item(p.id, z.size)], { userId: T.id }); whole(one, what); assert.equal(one.total, unit, what);
      // each bundle level: 2, 3, 4, 5 (the 5th free) and 6 accounts on one line (the line is rounded, not each account)
      for (const q of [2, 3, 4, 5]) { const b = await core.priceCart([item(p.id, z.size, [], q)], { userId: T.id }); whole(b, `${what} x${q}`); assert.equal(b.total, inLadder ? ladderRef(unit, q, floor) : unit * q, `${what} x${q}`); cases++; }
      // two lines of the same plan (one account each): the ladder on separate lines
      const two = await core.priceCart([item(p.id, z.size), item(p.id, z.size)], { userId: T.id }); whole(two, `${what} 2 lines`); assert.equal(two.total, inLadder ? unit + Math.floor(unit * 0.9 + 1e-6) : unit * 2, `${what} 2 lines`);
      for (const pct of [30, 15, 7]) {
        const c = await core.priceCart([item(p.id, z.size)], { promo: TAG + pct, userId: T.id }); whole(c, `${what} ${pct}%`);
        assert.equal(c.total, promoRef(unit, Math.min(pct, maxP), floor), `${what} ${pct}%: rounded down`);
        // with a bundle: the code first, then the ladder, all of it whole
        const cb = await core.priceCart([item(p.id, z.size, [], 3)], { promo: TAG + pct, userId: T.id }); whole(cb, `${what} x3 ${pct}%`);
        if (inLadder) { const after = promoRef(unit * 3, Math.min(pct, maxP), floor * 3); assert.equal(cb.total, ladderRef(unit, 3, floor, after / 3), `${what} x3 ${pct}%`); }
        cases += 2;
      }
      // add-ons (90% split, fee back) at their plan's percent: alone, in a bundle, with a code that covers add-ons
      for (const aid of (p.addons || []).filter((x) => cat.addons[x])) {
        const ad = core.addonAmt(cat.addons[aid], p.id, unit); assert.ok(Number.isInteger(ad), `${what} ${aid} ${ad}`);
        const a1 = await core.priceCart([item(p.id, z.size, [aid])], { promo: TAG + '7A', userId: T.id }); whole(a1, `${what} ${aid} 7%`);
        assert.equal(a1.total, promoRef(unit, 7, floor) + Math.floor(ad * 0.93 + 1e-6), `${what} ${aid} 7%: each line rounded down`);
        const a3 = await core.priceCart([item(p.id, z.size, [aid], 3)], { promo: TAG + '15', userId: T.id }); whole(a3, `${what} ${aid} x3 15%`);
        cases += 2;
      }
      // fixed $10.55 off and "30% off, up to $20.50": the line rounds down, the "up to" still holds
      const fx = await core.priceCart([item(p.id, z.size)], { promo: TAG + 'FX', userId: T.id }); whole(fx, `${what} fixed`); assert.equal(fx.total, Math.max(Math.ceil(floor), Math.floor(unit - 10.55)), `${what} fixed`);
      const mx = await core.priceCart([item(p.id, z.size)], { promo: TAG + 'MX', userId: T.id }); whole(mx, `${what} up to`); assert.ok(mx.discount <= 20.5, `${what} up to: ${mx.discount}`); assert.equal(mx.total, unit - Math.min(Math.ceil(unit * 0.3 - 1e-6), 20), `${what} up to`);
      cases += 2;
    }
    assert.ok(cases >= 100, String(cases));
  });
});

dbt('floor and cap: a code past the floor stops at the floor rounded up; bundles and codes together stop at 50% (price rounded up)', async () => {
  await withCatalog((c) => { CODES(c); c.maxPromoPct = 100; c.promos.push({ code: TAG + '80', name: 'Test 80', pct: 80, active: true, plans: [] }); sizeOf(c, 'classic', 5000).floor = 24.5; }, async (cat) => {
    const f = await core.priceCart([item('classic', 5000)], { promo: TAG + '80', userId: T.id }); whole(f, 'floor'); assert.equal(f.total, 25, 'the $24.50 floor, rounded up');
    for (const p of cat.plans.filter((x) => x.active)) for (const z of p.sizes) {
      const r = await core.priceCart([item(p.id, z.size)], { promo: TAG + '80', userId: T.id }); whole(r, `${p.id} ${z.size} 80%`); assert.equal(r.total, Math.ceil(Number(z.floor) - 1e-6), `${p.id} ${z.size}: the floor`);
    }
    // 5 accounts with 30% off and the ladder: never more than 50% of the list price off (the price rounded up)
    for (const [pl, sz] of [['classic', 5000], ['classic', 50000], ['sprint', 25000], ['wide', 200000]]) {
      const b = await core.priceCart([item(pl, sz, [], 5)], { promo: TAG + '30', userId: T.id }); whole(b, `cap ${pl} ${sz}`); assert.ok(b.total >= Math.ceil(5 * LP(cat, pl, sz) / 2 - 1e-6), `${pl} ${sz}: ${b.total}`);
    }
    const mixed = await core.priceCart([item('classic', 5000, [], 2), item('classic', 10000, [], 3), item('classic', 200000)], { promo: TAG + '15', userId: T.id }); whole(mixed, 'mixed sizes');
  });
});

dbt('a sale and a scheduled price: whole dollars, and a code on top rounds again', async () => {
  await withCatalog((c) => { CODES(c); c.autos = [{ name: 'Test Sale', pct: 15, active: true, plans: [] }]; sizeOf(c, 'classic', 25000).sched = { price: 301, at: '2020-01-01T00:00:00Z' }; }, async (cat) => {
    const sp = LP(cat, 'sprint', 50000);
    const s = await core.priceCart([item('sprint', 50000)], { userId: T.id }); whole(s, 'sale'); assert.equal(s.total, Math.floor(sp * 0.85 + 1e-6), 'the sale price rounded down');
    const s7 = await core.priceCart([item('sprint', 50000)], { promo: TAG + '7', userId: T.id }); whole(s7, 'sale + 7%'); assert.equal(s7.total, Math.floor(s.total * 0.93 + 1e-6), 'the code on the sale price, rounded again');
    const sc = await core.priceCart([item('classic', 25000)], { promo: TAG + '7', userId: T.id }); whole(sc, 'scheduled'); assert.equal(sc.subtotal, 301); assert.equal(sc.total, Math.floor(Math.floor(301 * 0.85) * 0.93));
    const sb = await core.priceCart([item('classic', 25000, [], 4), item('wide', 100000, ['split90'], 1)], { promo: TAG + '15', userId: T.id }); whole(sb, 'sale + bundle + code');
  });
});

dbt('staff, reward and card codes, a free account, a referral: whole dollars', async () => {
  await withCatalog(CODES, async (cat) => {
    const U2 = await mkUser();
    const staff20 = await mkCoupon(U2.id, { pct: 20, source: 'staff', label: 'Issued by staff' }); const staff100 = await mkCoupon(U2.id, { pct: 100, source: 'staff', label: 'Issued by staff' });
    const rew13 = await mkCoupon(U2.id, { pct: 13, source: 'reward', label: 'Reward: 13% Off' }); const free50 = await mkCoupon(U2.id, { kind: 'free_eval', size: 50000, label: 'Reward: Free $50K Evaluation' });
    const carts = [[item('classic', 50000)], [item('wide', 100000, ['split90'])], [item('sprint', 50000, [], 3)], [item('sprint', 25000), item('classic', 25000)], [item('wide', 200000, ['feeBack']), item('sprint', 5000)]];
    for (const [i, cart] of carts.entries()) {
      for (const code of [staff20, staff100, rew13]) { let r; try { r = await core.priceCart(cart, { coupon: code, userId: U2.id }); } catch (e) { assert.match(e.message, /evaluation/i); continue; } whole(r, `cart ${i} ${code}`); }
      for (const code of [staff20, rew13]) { let r; try { r = await core.priceCart(cart, { promo: TAG + '7', coupon: code, userId: U2.id }); } catch (e) { continue; } whole(r, `cart ${i} 7% + ${code}`); }
    }
    const c50 = LP(cat, 'classic', 50000), w50 = LP(cat, 'wide', 50000);
    const s = await core.priceCart([item('classic', 50000)], { coupon: staff20, userId: U2.id }); assert.equal(s.total, Math.floor(c50 * 0.8 + 1e-6), 'staff 20% rounded down');
    const r13 = await core.priceCart([item('wide', 50000)], { coupon: rew13, userId: U2.id }); assert.equal(r13.total, Math.floor(w50 * 0.87 + 1e-6), 'reward 13% rounded down');
    const z = await core.priceCart([item('wide', 50000)], { coupon: staff100, userId: U2.id }); assert.equal(z.total, 0);
    // a free $50K account on a line of 3 (the line's share is not a whole number): the rest rounds down
    const fe = await core.priceCart([item('sprint', 50000, [], 3)], { coupon: free50, userId: U2.id }); whole(fe, 'free account on a line of 3');
    const fe2 = await core.priceCart([item('classic', 50000)], { coupon: free50, userId: U2.id }); assert.equal(fe2.total, 0);
    // a saved 7% card comes off by itself
    const U3 = await mkUser(); await mkCoupon(U3.id, { pct: 7, source: 'card', label: 'Card: 7% Off' });
    if (await require('../../server/packs').enabled()) { const cc = await core.priceCart([item('sprint', 25000), item('classic', 100000)], { userId: U3.id }); whole(cc, 'saved card'); assert.ok(cc.autoCard); assert.ok(cc.total >= Math.floor((LP(cat, 'sprint', 25000) + LP(cat, 'classic', 100000)) * 0.93 + 1e-6), 'never more than 7% off'); }
    // a friend referral (10% by default) on a first order
    const U4 = await mkUser(); await db.q('UPDATE users SET referred_by=$2 WHERE id=$1', [U4.id, T.id]).catch(() => {});
    const rf = await core.priceCart([item('wide', 50000, [], 2)], { userId: U4.id }); whole(rf, 'referral');
  });
});

// a paid order made by core.priceCart, as checkout makes it
async function buy(uid, items) {
  const pr = await core.priceCart(items); const code = await core.ordCode();
  const o = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,provider,pay_method,paid_at,meta) VALUES($1,$2,'evaluation',$3,$4,$5,$6,$7,'paid','test','Test Card',now(),'{}') RETURNING id, code", [code, uid, JSON.stringify(pr.lines), JSON.stringify(pr.items), pr.subtotal, pr.discount, pr.total]);
  made.orders.push(o.id); const f = await core.fulfilOrder(o.id); return f.accounts;
}
const CARD = { card: '4242424242424242', exp: '12/' + String(new Date().getFullYear() + 2).slice(2), cvc: '123' };
// pay an order with the test card: the amount "charged" is checked against the stored total by settle (a mismatch is held for review)
async function payAndCheck(user, code, want, what) {
  const r = await PAY.payOrder(user, code, CARD); assert.ok(r.paid, `${what}: ${JSON.stringify(r)}`);
  const o = await db.one('SELECT * FROM orders WHERE code=$1', [code]); made.orders.push(o.id);
  assert.equal(o.status, 'paid', what); assert.ok(!(o.meta || {}).payReview, `${what}: the charge matched the total`);
  assert.equal(Number(o.total), want, `${what}: stored total`); assert.ok(isInt(o.total) && isInt(o.subtotal) && isInt(o.discount), what);
  for (const l of o.lines) assert.ok(isInt(l.amount), `${what}: stored line ${l.label} ${l.amount}`);
  assert.equal(Math.round(o.lines.reduce((t, l) => t + Number(l.amount), 0) * 100) / 100, Number(o.total), `${what}: stored lines add up`);
  // the receipt: the same whole numbers, no ".00"
  const html = PAY.receiptHtml({ o, u: user, co: { brand: 'FundedSky', support: 'support@example.invalid' } });
  assert.match(html, new RegExp(`<h1>\\$${Number(o.total).toLocaleString('en-US')}</h1>`), `${what}: receipt total`); assert.doesNotMatch(html, /\$[\d,]+\.\d\d/, `${what}: no cents on the receipt`);
  return o;
}

dbt('checkout to charge: a bundle with an odd 7% code, a staff code, a reward code: quote = order = charge = receipt', async () => {
  await withCatalog(CODES, async (cat) => {
    const B = await mkUser(); const cart = [item('classic', 50000, ['split90'], 3), item('sprint', 25000)];
    const q = await core.priceCart(cart, { promo: TAG + '7', userId: B.id }); whole(q, 'quote');
    const o = await PAY.createOrder(B, { items: cart, promo: TAG + '7', total: q.total }); assert.equal(o.total, q.total);
    await payAndCheck(B, o.code, q.total, 'bundle + 7%');
    // the page showed an old total with cents: nothing is charged, the new whole total is asked for
    const w50 = LP(cat, 'wide', 50000); const shown = Math.round(w50 * 93) / 100; const now = Math.floor(w50 * 0.93 + 1e-6); assert.notEqual(shown, now, 'the 7% price has cents');
    const B2 = await mkUser(); await assert.rejects(PAY.createOrder(B2, { items: [item('wide', 50000)], promo: TAG + '7', total: shown }), (e) => e.status === 409 && e.message.includes(`Your order is now $${now}, not the $${shown.toFixed(2)} shown`));
    const S = await mkUser(); const sc = await mkCoupon(S.id, { pct: 20, source: 'staff', label: 'Issued by staff' }); const qs = await core.priceCart([item('wide', 100000)], { coupon: sc, userId: S.id });
    const os = await PAY.createOrder(S, { items: [item('wide', 100000)], coupon: sc, total: qs.total }); await payAndCheck(S, os.code, Math.floor(LP(cat, 'wide', 100000) * 0.8 + 1e-6), 'staff 20%');
    const Rw = await mkUser(); const rc = await mkCoupon(Rw.id, { pct: 13, source: 'reward', label: 'Reward: 13% Off' });
    const or = await PAY.createOrder(Rw, { items: [item('sprint', 100000, [], 2)], promo: rc }); const st = await payAndCheck(Rw, or.code, Number((await db.one('SELECT total FROM orders WHERE code=$1', [or.code])).total), 'reward 13%');
    assert.ok(isInt(st.total));
  });
});

dbt('the live lineup: evaluations cannot be reset and carry no activation fee', async () => {
  const cat = await core.catalog(true);
  for (const p of cat.plans.filter((x) => x.active)) for (const z of p.sizes) assert.ok(!(Number(core.feesNow(cat, p.id, z.size).activation) > 0), `${p.id} ${z.size}: no activation fee`);
  const R = await mkUser(); const [acc] = await buy(R.id, [item('classic', 50000)]);
  await assert.rejects(PAY.createResetOrder(R, { account: acc }), /cannot be reset/);
  assert.equal((await db.one("SELECT count(*)::int n FROM orders WHERE user_id=$1 AND kind='reset'", [R.id])).n, 0);
});

dbt('old orders are untouched: a paid order with cents keeps them on its receipt; commission reads the stored total', async () => {
  const old = await db.one("SELECT * FROM orders WHERE status IN ('paid','refunded') AND total % 1 <> 0 ORDER BY id LIMIT 1");
  if (!old) return; const u = await db.one('SELECT * FROM users WHERE id=$1', [old.user_id]);
  const html = PAY.receiptHtml({ o: old, u, co: { brand: 'FundedSky', support: 'support@example.invalid' } });
  assert.match(html, new RegExp(`\\$${Number(old.total).toLocaleString('en-US', { minimumFractionDigits: 2 }).replace('.', '\\.')}`), 'cents shown as stored');
  const A = fs.readFileSync(path.join(ROOT, 'server', 'affiliates.js'), 'utf8'); assert.match(A, /r2\(Number\(o\.total\) \* t\.rate \/ 100\)/, 'commission from the stored total');
});
