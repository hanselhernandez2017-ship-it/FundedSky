#!/usr/bin/env node
// Reviewer notes (lane review-notes, Dec 22 2026), on a local database:
//   - refund: a part refund with nothing left (the processor already sent it all back) stops with "Nothing left to refund" before
//     any processor call; a refund made at the processor (external) is still recorded
//   - public pages: one real-user filter (util.realUserSql) leaves out .test, example.com and .example addresses and mock or demo
//     users, and the home page and competition leaderboards both use it
//   - free orders with payments off (no processor, no test card): a $0 order (a free-evaluation code) is finished without any
//     processor; a paid order is still refused when it is paid
//   - with FS_PORT (a lane server, 8101-8199): the ledger shows a refund with no refundAmount as the total less what the processor
//     already sent back; a store write with a bad body is a 400 before payouts.perps or risk.alerts read it
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/review_notes.test.js
//   FS_PORT=8101 DATABASE_URL=... node --test --test-concurrency=1 tools/qa/review_notes.test.js   (adds the HTTP checks)
//
// The database must be local (localhost, fs or fs_<lane>). Nothing reaches Stripe, TailoredPay or fundedsky.com: no processor is
// connected, test payments are switched off for this process, and every row made here is removed at the end.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
// payments off in this process: no processor and no built-in test card (what production has before a processor is connected)
process.env.ALLOW_TEST_PAYMENTS = '0';
const T2 = DB_OK ? test : test.skip;
const ROOT = path.join(__dirname, '..', '..');

let db, pay, core, U; const USERS = []; const CODES = [];
const tag = () => crypto.randomBytes(4).toString('hex').toUpperCase();
async function mkUser(email, settings) {
  const t = tag();
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified,settings) VALUES($1,$2,'x','Review','Notes','trader',true,$3) RETURNING id, tid, email, first, last", ['T-RN' + t, (email || 'review-notes-{t}@qa.fundedsky.test').replace('{t}', t.toLowerCase()), JSON.stringify(settings || {})]);
  USERS.push(u.id); return u;
}
async function mkOrder(uid, o) {
  const code = 'FS-ORD-RN' + tag(); CODES.push(code);
  await db.q("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,total,status,provider,provider_ref,paid_at,refunded_at,meta) VALUES($1,$2,'evaluation','[]','[]',$3,$3,$4,$5,$6,now(),$7,$8)",
    [code, uid, o.total, o.status || 'paid', o.provider || 'stripe', o.ref === undefined ? 'pi_rn_' + tag() : o.ref, o.refundedAt || null, JSON.stringify(o.meta || {})]);
  return code;
}
const orderRow = (code) => db.one('SELECT status, meta, refunded_at FROM orders WHERE code=$1', [code]);

test.before(async () => {
  if (!DB_OK) return;
  db = require('../../server/db'); pay = require('../../server/payments'); core = require('../../server/core'); U = require('../../server/util');
  await pay.refreshMode();
});
test.after(async () => {
  if (!DB_OK) return;
  await db.q('DELETE FROM audit WHERE target = ANY($1)', [CODES]);
  await db.q('DELETE FROM coupons WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM accounts WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM orders WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]).catch(() => {});
  await db.q('DELETE FROM points WHERE user_id = ANY($1)', [USERS]).catch(() => {});
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
  await db.end();
});

T2('refund: nothing left after the processor refunded it all stops before the processor (Stripe and TailoredPay)', async () => {
  const u = await mkUser();
  for (const provider of ['stripe', 'tailoredpay']) {
    const code = await mkOrder(u.id, { total: 159, provider, meta: { processorRefunded: { amount: 159, at: new Date().toISOString() } } });
    const pv = await pay.refundPreview(code); assert.equal(pv.refundable, 0);
    // not "Stripe/TailoredPay is not connected": the refund never got as far as the processor
    await assert.rejects(pay.refund(null, code, 'qa', { confirm: true }), (e) => e.message === 'Nothing left to refund' && e.status === 400, provider);
    const r = await orderRow(code); assert.equal(r.status, 'paid', 'the order is not claimed'); assert.equal(r.meta.refunding, undefined);
    assert.equal((await db.one("SELECT count(*)::int n FROM audit WHERE target=$1 AND action='order.refund_failed'", [code])).n, 0, 'no failed refund logged');
  }
});
T2('refund: a part left still goes to the processor; a refund made at the processor (external) is recorded with nothing left', async () => {
  const u = await mkUser();
  const part = await mkOrder(u.id, { total: 159, meta: { processorRefunded: { amount: 100, at: new Date().toISOString() } } });
  await assert.rejects(pay.refund(null, part, 'qa', { confirm: true }), /Stripe is not connected/, 'the $59 left reaches the Stripe step');
  const ext = await mkOrder(u.id, { total: 159, meta: { processorRefunded: { amount: 159, at: new Date().toISOString() } } });
  await pay.refund(null, ext, 'Refunded at the payment processor', { external: true });
  assert.equal((await orderRow(ext)).status, 'refunded');
});

T2('realUserSql: .test, example.com and .example addresses and mock or demo users are not real', async () => {
  const real = await mkUser('review-notes-{t}@fundedsky-qa.dev'); const flagged = await mkUser('review-notes-{t}@fundedsky-qa.dev', { demo: true });
  const mockF = await mkUser('review-notes-{t}@fundedsky-qa.dev', { mock: true });
  const others = [await mkUser('x-{t}@mock.fundedsky.test'), await mkUser('x-{t}@demo.fundedsky.test'), await mkUser('x-{t}@qa.example.test'), await mkUser('x-{t}@example.com'), await mkUser('x-{t}@shop.example')];
  const ids = [real, flagged, mockF, ...others].map((x) => x.id);
  const got = (await db.all(`SELECT u.id FROM users u WHERE u.id = ANY($1) AND ${U.realUserSql('u')}`, [ids])).map((x) => x.id);
  assert.deepEqual(got, [real.id]);
  // the home page totals, its certificates and the competition leaderboards all use it (no separate @mock-only filter left)
  const land = fs.readFileSync(path.join(ROOT, 'server', 'landing.js'), 'utf8'); const comps = fs.readFileSync(path.join(ROOT, 'server', 'comps.js'), 'utf8');
  assert.ok(!/mock\.fundedsky\.test'/.test(land) && !/mock\.fundedsky\.test'/.test(comps), 'no @mock-only filter');
  assert.match(land, /const real = require\('\.\/util'\)\.realUserSql;/); assert.match(land, /WHERE NOT \$\{require\('\.\/util'\)\.realUserSql\('u'\)\}/); assert.match(comps, /NOT \$\{require\('\.\/util'\)\.realUserSql\('u'\)\}/);
});

T2('payments off: a $0 order (free-evaluation code) is finished with no processor; a paid order is refused at payment', async () => {
  assert.equal(pay.mode(), 'off', 'this process has no processor and no test card');
  const cat = await core.catalog(); const p = cat.plans.find((x) => x.active && x.kind !== 'instant' && (x.sizes || []).some((z) => Number(z.size) === 25000)); assert.ok(p, 'a plan on sale at 25K');
  const u = await mkUser(); const fe = 'FREE-RN' + tag();
  await db.q("INSERT INTO coupons(code,user_id,pct,label,kind,source,meta,size,expires_at) VALUES($1,$2,0,'Reward: Free $25K Evaluation','free_eval','reward',$3,25000, now() + interval '30 days')", [fe, u.id, JSON.stringify({ size: 25000, plan: p.id })]);
  const free = await pay.createOrder(u, { items: [{ plan: p.id, size: 25000, qty: 1, addons: [] }], promo: fe });
  CODES.push(free.code); assert.equal(free.paid, true, JSON.stringify(free)); assert.equal(free.total, 0);
  const fr = await db.one('SELECT status, provider, total FROM orders WHERE code=$1', [free.code]); assert.deepEqual([fr.status, fr.provider, Number(fr.total)], ['paid', 'none', 0]);
  assert.equal((await db.one('SELECT used FROM coupons WHERE code=$1', [fe])).used, true, 'the code is used once');
  // the same cart without the code costs money: the order is made, and paying it is refused (nothing is fulfilled)
  const paid = await pay.createOrder(u, { items: [{ plan: p.id, size: 25000, qty: 1, addons: [] }] }); CODES.push(paid.code);
  assert.ok(paid.total > 0); assert.equal(paid.paid, undefined);
  await assert.rejects(pay.payOrder(u, paid.code, { method: 'card', card: '4242424242424242', exp: '12 / 30', cvc: '123' }), (e) => e.status === 503 && /not available/.test(e.message));
  assert.equal((await db.one('SELECT status FROM orders WHERE code=$1', [paid.code])).status, 'pending');
  // a used code cannot make a second free order
  await assert.rejects(pay.createOrder(u, { items: [{ plan: p.id, size: 25000, qty: 1, addons: [] }], promo: fe }));
});

// ---------- against a running lane server ----------
const PORT = +(process.env.FS_PORT || 0); const LIVE = DB_OK && PORT >= 8101 && PORT <= 8199;
const call = (host, method, p, body, tok) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: Object.assign({ Host: `${host}:${PORT}`, Origin: `http://${host}:${PORT}` }, tok ? { Cookie: 'fs_sess=' + tok } : {}, data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) }, (res) => {
    let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { j = null; } resolve({ status: res.statusCode, json: j, body: b }); });
  }); r.on('error', reject); if (data) r.write(data); r.end(); });
const LT = LIVE ? test : test.skip;
// session tokens from FS_<ROLE>_TOKEN or tools/dev/test-sessions.local.md (tools/qa/fixtures/sessions.js)
const { tok } = require('./fixtures/sessions');
const ADM = 'admin.fundedsky.localhost';
LT('ledger: a refunded order with no refundAmount shows the total less what the processor already sent back (finance session)', async () => {
  const u = await mkUser(); const at = new Date(Date.now() - 3600e3).toISOString();
  const code = await mkOrder(u.id, { total: 200, status: 'refunded', refundedAt: new Date().toISOString(), meta: { processorRefunded: { amount: 50, at } } });
  const old = await mkOrder(u.id, { total: 80, status: 'refunded', refundedAt: new Date().toISOString() });
  const rows = async (c) => ((await call(ADM, 'GET', '/api/admin/ledger/page?type=Refund&q=' + encodeURIComponent(c), undefined, tok('finance'))).json || {}).rows || [];
  const r1 = await rows(code); const amt = (rs, ref) => (rs.find((x) => x.ref === ref) || {}).amt;
  assert.equal(amt(r1, code), -150, JSON.stringify(r1)); assert.equal(amt(r1, code + ' · At Processor'), -50, 'the processor part is its own line');
  assert.equal(amt(await rows(old), old), -80, 'no processor refund: the whole total');
  assert.equal((await call(ADM, 'GET', '/api/admin/ledger/page', undefined, tok('trader'))).status, 403, 'a trader is refused');
});
LT('store writes: a bad body is 400 before payouts.perps or risk.alerts read it (admin session)', async () => {
  for (const k of ['payouts.perps', 'risk.alerts', 'qa.reviewnotes'])
    for (const b of ['{}', '[1]', '{"value":null}']) { const r = await call(ADM, 'PUT', '/api/admin/store/' + k, b, tok('admin')); assert.equal(r.status, 400, k + ' ' + b + ' ' + r.body); assert.match(r.body, /Send the setting as/); }
  assert.equal((await call(ADM, 'PUT', '/api/admin/store/risk.alerts', '{}', tok('trader'))).status, 403, 'a trader is refused first');
});
