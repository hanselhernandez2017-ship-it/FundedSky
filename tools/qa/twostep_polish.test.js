#!/usr/bin/env node
// 2-Step going Live, the parts outside checkout (lane twostep-polish):
//   - promo wording (web/runtime/plantext.js): family names when a promo covers both routes of a family ("Classic"), "Classic 2-Step"
//     only when a 2-Step plan is covered without its 1-Step plan; ids() lists the 2-Step plans a family promo covers (core.planCovers)
//     so pages that check ids().includes(plan) price the 2-Step plan as checkout does; Draft plans change nothing
//   - per-plan limits (payments.checkLimits, Catalog › Limits): a limit on classic counts classic2 too (max per trader, monthly cap,
//     blocked countries); a limit set on classic2 counts classic2 only
//
//   node --test tools/qa/twostep_polish.test.js                       (wording only)
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/twostep_polish.test.js
//
// Local lane database only (fs_<lane> on localhost); stop the lane server first. The catalog row is put back as it was and the users,
// accounts and orders the tests make are removed.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

const PT = require('../../web/runtime/plantext.js');
const C = require('../../server/catalog');
const TWO = ['sprint2', 'classic2', 'wide2'];
const draftPlans = () => C.perpsPlans().concat(C.twoStepPlans());
const livePlans = () => draftPlans().map((p) => (TWO.includes(p.id) ? Object.assign({}, p, { active: true, draft: undefined }) : p));

test('wording: 2-Step Draft reads as before', () => {
  const P = draftPlans();
  assert.equal(PT.where(P, []), 'Starter, Classic and Pro Evaluations');
  assert.equal(PT.where(P, ['classic']), 'Classic Evaluations');
  assert.deepEqual(PT.ids(P, []), ['sprint', 'classic', 'wide']);
  assert.deepEqual(PT.ids(P, ['classic']), ['classic']);
});
test('wording: 2-Step Live uses family names, never six names', () => {
  const P = livePlans();
  assert.equal(PT.where(P, []), 'Starter, Classic and Pro Evaluations');
  assert.equal(PT.text(P, ['sprint', 'classic', 'wide']), 'Starter, Classic and Pro');
  assert.equal(PT.where(P, ['classic']), 'Classic Evaluations');
  assert.equal(PT.text(P, ['classic', 'classic2']), 'Classic');
  assert.equal(PT.text(P, ['classic2']), 'Classic 2-Step');
  assert.equal(PT.text(P, ['sprint', 'wide2']), 'Starter and Pro 2-Step');
  assert.equal(PT.text(P, ['classic2', 'wide']), 'Classic 2-Step and Pro');
});
test('ids: a family promo covers its 2-Step plan on sale, a 2-Step promo never covers the 1-Step plan', () => {
  const P = livePlans();
  assert.deepEqual(PT.ids(P, ['classic']).sort(), ['classic', 'classic2']);
  assert.deepEqual(PT.ids(P, ['classic2']), ['classic2']);
  assert.equal(PT.ids(P, []).length, 6);
  // the same answer as the server's rule
  const cat = { plans: P };
  for (const L of [['classic'], ['classic2'], ['sprint', 'wide2']]) for (const p of P) assert.equal(PT.ids(P, L).includes(p.id), L.some((x) => require('../../server/core').planCovers(cat, x, p.id)), `${L} / ${p.id}`);
});
test('wording: Instant and older catalogs without families keep their names and noun', () => {
  const P = [{ id: 'essential', short: 'Essential', kind: 'evaluation', active: true }, { id: 'instant', short: 'Instant', kind: 'funded', active: true }];
  assert.equal(PT.where(P, []), 'Essential and Instant Accounts');
  assert.equal(PT.where(P, ['essential']), 'Essential Evaluations');
});

// ---- per-plan limits ----
let db, core, pay; let CAT0 = null; const USERS = [];
const tag = () => crypto.randomBytes(5).toString('hex');
async function mkUser(country) {
  const t = tag(); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified,country) VALUES($1,$2,'x','Limits','TwoStep','trader',true,$3) RETURNING id", ['T-LM' + t, 'limits2step-' + t + '@qa.fundedsky.test', country || 'US']);
  USERS.push(u.id); return { id: u.id, country: country || 'US' };
}
async function acct(uid, plan) { const id = ('FS-LM' + tag()).toUpperCase(); await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,platform) VALUES($1,$2,$3,5000,'evaluation','active',5000,5000,5000,4600,'FundedSky Trade')", [id, uid, plan]); return id; }
async function paid(uid, plan, qty) { const items = [{ plan, size: 5000, qty }]; await db.q("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,status,provider,paid_at) VALUES($1,$2,'evaluation','[]',$3,0,0,0,'paid','test',now())", ['FS-ORD-LM' + tag(), uid, JSON.stringify(items)]); }
async function setLimits(plans) { const d = JSON.parse(JSON.stringify(CAT0)); d.plans.forEach((p) => { if (TWO.includes(p.id)) { p.active = true; delete p.draft; } }); d.x = Object.assign({}, d.x || {}, { limits: { maxActive: 0, maxFunded: 0, maxFundedBalance: 0, blocked: '', plans } }); await db.q('UPDATE catalog SET data=$1 WHERE id=1', [d]); await core.catalog(true); }
const err = async (p) => { try { await p; } catch (e) { return e.message; } return null; };
const buy = (u, plan, qty = 1) => err(pay.checkLimits(u, [{ plan, size: 5000, qty }]));

test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db'); core = require('../../server/core'); pay = require('../../server/payments');
  CAT0 = (await db.one('SELECT data FROM catalog WHERE id=1')).data;
});
test.after(async () => {
  if (!DB_OK) return;
  if (CAT0) await db.q('UPDATE catalog SET data=$1 WHERE id=1', [CAT0]);
  await db.q('DELETE FROM accounts WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM orders WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await core.catalog(true); await db.end();
});

T2('max per trader on classic counts classic and classic2 accounts together', async () => {
  await setLimits({ classic: { perTrader: 2, cap: 0, countries: '' } });
  const u = await mkUser(); await acct(u.id, 'classic');
  assert.equal(await buy(u, 'classic2'), null);
  await acct(u.id, 'classic2');
  assert.match(await buy(u, 'classic2'), /up to 2 active Classic accounts \(1-Step and 2-Step together\)/);
  assert.match(await buy(u, 'classic'), /up to 2 active Classic accounts/);
  // other families are not counted
  assert.equal(await buy(u, 'wide2'), null); assert.equal(await buy(u, 'sprint'), null);
  // two in one cart count too
  const v = await mkUser(); assert.match(await err(pay.checkLimits(v, [{ plan: 'classic', size: 5000, qty: 1 }, { plan: 'classic2', size: 5000, qty: 2 }])), /up to 2 active Classic/);
});
T2('a limit set on classic2 counts classic2 only', async () => {
  await setLimits({ classic2: { perTrader: 1, cap: 0, countries: '' } });
  const u = await mkUser(); await acct(u.id, 'classic'); await acct(u.id, 'classic');
  assert.equal(await buy(u, 'classic2'), null, 'Classic 1-Step accounts do not count toward a Classic 2-Step limit');
  assert.equal(await buy(u, 'classic'), null, 'the 2-Step limit does not stop Classic 1-Step');
  await acct(u.id, 'classic2');
  assert.match(await buy(u, 'classic2'), /up to 1 active Classic 2-Step account\./);
});
T2('monthly cap on classic counts classic2 sales; a classic2 cap counts classic2 sales only', async () => {
  const seller = await mkUser(); await paid(seller.id, 'classic2', 2); await paid(seller.id, 'classic', 1);
  const base = (await db.one("SELECT COALESCE(sum((it->>'qty')::int),0)::int n FROM orders o, jsonb_array_elements(o.items) it WHERE o.status='paid' AND o.kind IN ('evaluation','instant','mixed') AND it->>'plan' = ANY($1::text[]) AND o.paid_at >= date_trunc('month', now())", [['classic', 'classic2']])).n;
  const b2 = (await db.one("SELECT COALESCE(sum((it->>'qty')::int),0)::int n FROM orders o, jsonb_array_elements(o.items) it WHERE o.status='paid' AND o.kind IN ('evaluation','instant','mixed') AND it->>'plan' = 'classic2' AND o.paid_at >= date_trunc('month', now())")).n;
  const u = await mkUser();
  await setLimits({ classic: { perTrader: 0, cap: base, countries: '' } });
  assert.match(await buy(u, 'classic'), /Classic plan is sold out for this month/);
  assert.match(await buy(u, 'classic2'), /Classic plan is sold out for this month/);
  await setLimits({ classic: { perTrader: 0, cap: base + 1, countries: '' } });
  assert.equal(await buy(u, 'classic2'), null);
  await setLimits({ classic2: { perTrader: 0, cap: b2 + 1, countries: '' } });
  assert.equal(await buy(u, 'classic'), null);
  assert.equal(await buy(u, 'classic2'), null);
  assert.match(await buy(u, 'classic2', 2), /Classic 2-Step plan is sold out/);
});
T2('blocked countries on classic block classic2 too; on classic2 only classic2', async () => {
  const u = await mkUser('DE');
  await setLimits({ classic: { perTrader: 0, cap: 0, countries: 'de' } });
  assert.match(await buy(u, 'classic2'), /Classic plan is not available in DE/);
  assert.equal(await buy(u, 'wide2'), null);
  await setLimits({ classic2: { perTrader: 0, cap: 0, countries: 'de' } });
  assert.equal(await buy(u, 'classic'), null);
  assert.match(await buy(u, 'classic2'), /Classic 2-Step plan is not available in DE/);
});
