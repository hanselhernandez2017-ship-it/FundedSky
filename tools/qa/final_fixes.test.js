#!/usr/bin/env node
// Final audit fixes (Dec 22 2026), on a local database:
//   - refund preview: money already paid out on any account of the order (Phase 1, Phase 2, funded) is warned about and listed,
//     and GET /orders/:code/accounts lists every account of the order (core.accountsForOrder)
//   - a repeated Sumsub GREEN that matches another sign-up while the check already waits for staff: no second kyc.duplicate
//   - a Rise send claimed more than 10 minutes ago: Finance is alerted once per claim, nothing on the payout changes
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/final_fixes.test.js
//
// The database must be local (localhost, fs or fs_<lane>). Nothing reaches Sumsub, Rise or fundedsky.com: SUMSUB_BASE points at a
// closed local port and the alert function is replaced. Everything made here is removed at the end.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
process.env.SUMSUB_BASE = 'http://127.0.0.1:9';
const T2 = DB_OK ? test : test.skip;

let db, core, pay, flows, I; const USERS = []; const ACCTS = []; const ORDERS = []; const CODES = []; const ALERTS = []; let alert0;
const tag = () => crypto.randomBytes(4).toString('hex').toUpperCase();
async function mkUser(kyc) {
  const t = tag();
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified,kyc_status,kyc) VALUES($1,$2,'x','Final','Fix','trader',true,$3,$4) RETURNING id, tid", ['T-FF' + t, 'final-' + t.toLowerCase() + '@qa.fundedsky.test', kyc ? kyc.status : 'none', JSON.stringify(kyc ? kyc.data : {})]);
  USERS.push(u.id); return u;
}
test.before(async () => {
  if (!DB_OK) return;
  db = require('../../server/db'); core = require('../../server/core'); pay = require('../../server/payments'); flows = require('../../server/flows'); I = require('../../server/integrations');
  alert0 = I.alert; I.alert = (kind, text) => { ALERTS.push([kind, text]); return Promise.resolve(); };
});
test.after(async () => {
  if (!DB_OK) return;
  I.alert = alert0;
  await db.q('DELETE FROM audit WHERE target = ANY($1) OR target = ANY($2)', [CODES.concat(ACCTS), USERS.map(String).concat((await db.all('SELECT tid FROM users WHERE id = ANY($1)', [USERS])).map((x) => x.tid))]);
  await db.q("DELETE FROM auto_sent WHERE key LIKE 'risestale:PO-FF%'");
  await db.q('DELETE FROM payouts WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM accounts WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM orders WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]);
  await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
  await db.end();
});

T2('refund preview: payouts already sent on the order\'s accounts (closed ones too) are warned about with amounts and codes', async () => {
  const u = await mkUser(); const code = 'FS-ORD-FF' + tag();
  const o = await db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,total,status,paid_at) VALUES($1,$2,'evaluation',$3,359,359,'paid',now()) RETURNING id", [code, u.id, JSON.stringify([{ plan: 'classic2', size: 50000, qty: 1, unit: 359, addons: [] }])]); ORDERS.push(o.id);
  const p1 = 'FS-50K-FF' + tag(); const p2 = p1 + 'B'; const fd = p1 + 'F'; ACCTS.push(p1, p2, fd);
  const ins = (id, kind, phase, stage, parent, orderId) => db.q("INSERT INTO accounts(id,user_id,order_id,parent_id,plan,size,kind,phase,stage,start_bal,balance,peak_eod,floor) VALUES($1,$2,$3,$4,'classic2',50000,$5,$6,$7,50000,50000,50000,48000)", [id, u.id, orderId, parent, kind, phase, stage]);
  await ins(p1, 'evaluation', 'closed', 1, null, o.id); await ins(p2, 'evaluation', 'closed', 2, p1, o.id); await ins(fd, 'funded', 'active', 1, p2, null);
  await db.q("UPDATE orders SET meta = jsonb_build_object('accounts', jsonb_build_array($2::text)) WHERE id=$1", [o.id, p1]);
  const po = 'PO-FF' + tag(); CODES.push(po);
  await db.q("INSERT INTO payouts(code,user_id,account_id,number,gross,split,amount,fee_refund,method,status,requested_at,paid_at) VALUES($1,$2,$3,1,1200,80,960,0,'Rise','paid',now()-interval '2 days',now()-interval '1 day')", [po, u.id, fd]);
  const pv = await pay.refundPreview(code);
  assert.deepEqual(pv.paidOut, [{ code: po, account: fd, amount: 960 }]);
  assert.ok(pv.needConfirm); assert.ok(pv.warn.some((w) => w === `$960.00 was already paid out on this order's accounts (${po} $960.00 on ${fd}). The refund does not get that money back.`), JSON.stringify(pv.warn));
  // the funded account still closes; the closed Phase 1 and Phase 2 are not listed as closing
  assert.deepEqual(pv.accounts.map((a) => a.id), [fd]);
  // every account of the order, for the order drawer
  const fam = await core.accountsForOrder(await db.one('SELECT * FROM orders WHERE id=$1', [o.id]));
  assert.deepEqual(fam.map((a) => a.id).sort(), [p1, p2, fd].sort());
  // a refund without the confirmation is refused with the warning, nothing changes
  await assert.rejects(pay.refund(null, code, 'QA'), /already paid out/);
  assert.equal((await db.one('SELECT status FROM orders WHERE id=$1', [o.id])).status, 'paid');
});

T2('kyc: a second GREEN that matches another sign-up while the check already waits for staff adds no second kyc.duplicate or alert', async () => {
  const kyc = { name: 'Final Fix Same', dob: '1990-02-03', country: 'Spain' };
  await mkUser({ status: 'verified', data: kyc }); const u = await mkUser({ status: 'none', data: kyc });
  const ev = (ms) => ({ type: 'applicantReviewed', externalUserId: 'fs-' + u.id, applicantId: 'qa' + tag(), reviewResult: { reviewAnswer: 'GREEN' }, createdAtMs: new Date(ms).toISOString() });
  const n0 = ALERTS.length;
  const r1 = await flows.sumsubHandle(ev(Date.now() - 2000), {}); const r2 = await flows.sumsubHandle(ev(Date.now() - 1000), {});
  assert.equal((await db.one('SELECT kyc_status FROM users WHERE id=$1', [u.id])).kyc_status, 'submitted', JSON.stringify([r1, r2]));
  const rows = await db.all("SELECT 1 FROM audit WHERE action='kyc.duplicate' AND target=$1", [u.tid]);
  assert.equal(rows.length, 1, 'one kyc.duplicate audit entry');
  assert.equal(ALERTS.slice(n0).filter(([k, t]) => k === 'kyc' && /matches another sign-up/.test(t)).length, 1, 'one alert');
});

T2('rise: a send claimed more than 10 minutes ago alerts Finance once per claim and changes nothing', async () => {
  const u = await mkUser(); const id = 'FS-25K-FF' + tag(); ACCTS.push(id);
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor) VALUES($1,$2,'classic',25000,'funded','active',25000,25000,25000,24000)", [id, u.id]);
  const old = 'PO-FF' + tag(); const fresh = 'PO-FF' + tag(); CODES.push(old, fresh);
  for (const [c, mins] of [[old, 25], [fresh, 2]]) await db.q("INSERT INTO payouts(code,user_id,account_id,number,gross,split,amount,method,rail,status,requested_at,approved_at,send_state,send_at) VALUES($1,$2,$3,1,500,80,400,'Rise','Rise','approved',now()-interval '1 day',now()-interval '1 hour','sending',now()-make_interval(mins => $4))", [c, u.id, id, mins]);
  const n0 = ALERTS.length;
  const a = await flows.riseStale(); assert.ok(a.includes(old)); assert.ok(!a.includes(fresh));
  assert.equal(ALERTS.slice(n0).filter(([k, t]) => k === 'finance' && t.includes(old) && /never finished/.test(t)).length, 1);
  const b = await flows.riseStale(); assert.ok(!b.includes(old), 'once per claim');
  const p = await db.one('SELECT status, send_state FROM payouts WHERE code=$1', [old]); assert.deepEqual([p.status, p.send_state], ['approved', 'sending'], 'nothing changes');
  assert.equal((await db.all("SELECT 1 FROM audit WHERE action='payout.rise.stale' AND target=$1", [old])).length, 1);
});
