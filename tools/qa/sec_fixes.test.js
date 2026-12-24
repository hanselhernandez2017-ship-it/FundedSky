#!/usr/bin/env node
// Security fixes from the money-path audit (lane sec-fixes, /tmp/team/audit/security.md):
//   H1  Rise: a send is claimed before money moves (one send for two clicks), any error after Rise prepared it is "unknown" (never
//       failed), and while a send is claimed or unknown nothing sends, fails, retries or denies it. Finance records Sent or Not Sent.
//   H2  Production refuses test keys (Stripe sk_test_/pk_test_, Rise stg, NMI demo key) unless ALLOW_TEST_PAYMENTS=1, and settle holds
//       a Stripe payment whose livemode is not true.
//   M3  Affiliate Pay All Due: identity verified, daily cap, second approval over payoutTwo, "commission sent" only at Mark Sent.
//   M4  The simulated feed runs in production only with SIM_FEED=on.
//   L1  One transaction hash per payout (unique index). L2 /api/admin only on admin.<base> in production. L3 no emails in Slack text.
//
//   node --test tools/qa/sec_fixes.test.js                                                      (pure tests only)
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/sec_fixes.test.js
//   FS_E2E=http://127.0.0.1:<lane port> DATABASE_URL=... node --test tools/qa/sec_fixes.test.js   (also over HTTP, lane running)
//
// Production mode is switched on for a moment inside single tests (NODE_ENV=production), then put back. Rise is a stand-in object
// here (integrations.rise is replaced): nothing reaches Rise, Stripe or Slack. The database must be local (fs or fs_<lane>).
// Everything made is tagged SFX-<run> (example.invalid) and removed at the end, except audit entries.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const E2E = DB_OK && /^http:\/\/(127\.0\.0\.1|localhost):(80|81\d\d)$/.test(process.env.FS_E2E || '') ? process.env.FS_E2E : '';

const PC = require('../../server/prodcheck');
// Run fn with the environment changed, then put every key back exactly as it was
async function withEnv(vars, fn) {
  const old = {}; for (const k of Object.keys(vars)) { old[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return await fn(); } finally { for (const k of Object.keys(old)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
}
const PROD = { NODE_ENV: 'production', ALLOW_TEST_PAYMENTS: null };

// ---------- pure ----------
test('H2: test keys, Rise stg and the NMI demo key are refused in production, allowed with ALLOW_TEST_PAYMENTS=1 or locally', async () => {
  const st = { secretKey: 'sk_test_abc', publishableKey: 'pk_live_x' }; const live = { secretKey: 'sk_live_abc', publishableKey: 'pk_live_x' };
  await withEnv(PROD, () => {
    assert.match(PC.testModeWhy('stripe', st), /test keys/); assert.match(PC.testModeWhy('stripe', { secretKey: 'sk_live_a', publishableKey: 'pk_test_b' }), /test keys/);
    assert.match(PC.testModeWhy('stripe', { secretKey: 'rk_test_a' }), /test keys/);
    assert.equal(PC.testModeWhy('stripe', live), '');
    assert.match(PC.testModeWhy('rise', { environment: 'stg' }), /staging/); assert.equal(PC.testModeWhy('rise', { environment: 'prod' }), '');
    assert.match(PC.testModeWhy('tailoredpay', { securityKey: PC.NMI_DEMO_KEYS[0], gatewayUrl: 'https://secure.nmi.com' }), /sandbox or demo/);
    assert.equal(PC.testModeWhy('tailoredpay', { securityKey: 'real', gatewayUrl: 'https://secure.nmi.com' }), '');
    assert.equal(PC.testAllowed(), false);
  });
  await withEnv({ NODE_ENV: 'production', ALLOW_TEST_PAYMENTS: '1' }, () => { assert.equal(PC.testModeWhy('stripe', st), ''); assert.equal(PC.testModeWhy('rise', { environment: 'stg' }), ''); });
  await withEnv({ NODE_ENV: 'development', ALLOW_TEST_PAYMENTS: null, RAILWAY_ENVIRONMENT: null, RAILWAY_ENVIRONMENT_NAME: null, RAILWAY_PROJECT_ID: null }, () => assert.equal(PC.testModeWhy('stripe', st), ''));
  // Railway counts as production even without NODE_ENV
  await withEnv({ NODE_ENV: null, RAILWAY_ENVIRONMENT_NAME: 'production', ALLOW_TEST_PAYMENTS: null }, () => assert.match(PC.testModeWhy('stripe', st), /test keys/));
});

test('ops: production warnings for missing PUBLIC_URL, BASE_DOMAIN and left-on test switches; none locally', async () => {
  await withEnv({ NODE_ENV: 'production', PUBLIC_URL: null, BASE_DOMAIN: null, ALLOW_TEST_PAYMENTS: '1', QA_NO_LIMIT: '1', SEED_DEMO: '1', SIM_FEED: 'on' }, () => {
    const w = PC.envWarnings().join('\n');
    for (const re of [/PUBLIC_URL is not set/, /BASE_DOMAIN is not set/, /ALLOW_TEST_PAYMENTS is set/, /QA_NO_LIMIT is set/, /SEED_DEMO is set/, /SIM_FEED=on/]) assert.match(w, re);
  });
  await withEnv({ NODE_ENV: 'production', PUBLIC_URL: 'https://fundedsky.com', BASE_DOMAIN: 'fundedsky.com', ALLOW_TEST_PAYMENTS: null, QA_NO_LIMIT: null, SEED_DEMO: null, SIM_FEED: 'off' }, () => assert.deepEqual(PC.envWarnings(), []));
  await withEnv({ NODE_ENV: 'development', PUBLIC_URL: null, RAILWAY_ENVIRONMENT: null, RAILWAY_ENVIRONMENT_NAME: null, RAILWAY_PROJECT_ID: null }, () => assert.deepEqual(PC.envWarnings(), []));
});

test('M4: the simulated feed runs in production only with SIM_FEED=on; locally unless SIM_FEED=off', async () => {
  const sim = require('../../server/sim');
  await withEnv({ NODE_ENV: 'production', SIM_FEED: null }, () => assert.equal(sim.feedOn(), false));
  await withEnv({ NODE_ENV: 'production', SIM_FEED: 'off' }, () => assert.equal(sim.feedOn(), false));
  await withEnv({ NODE_ENV: 'production', SIM_FEED: 'on' }, () => assert.equal(sim.feedOn(), true));
  await withEnv({ NODE_ENV: 'development', SIM_FEED: null, RAILWAY_ENVIRONMENT: null, RAILWAY_ENVIRONMENT_NAME: null, RAILWAY_PROJECT_ID: null }, () => assert.equal(sim.feedOn(), true));
  await withEnv({ NODE_ENV: 'development', SIM_FEED: 'off', RAILWAY_ENVIRONMENT: null, RAILWAY_ENVIRONMENT_NAME: null, RAILWAY_PROJECT_ID: null }, () => assert.equal(sim.feedOn(), false));
});

test('L2: /api/admin answers only on admin.<base> in production; a foreign host (Railway address) is refused there', async () => {
  const H = require('../../server/hosts');
  const run = (host, extra) => { let nexted = false; let code = 0; const req = Object.assign({ headers: { host }, method: 'GET', path: '/boot' }, extra || {}); const res = { set() { return this; }, status(c) { code = c; return this; }, json() { return this; } }; H.adminApiOnly(req, res, () => { nexted = true; }); return nexted ? 'next' : code; };
  await withEnv({ BASE_DOMAIN: 'fundedsky.com', NODE_ENV: 'production' }, () => {
    assert.equal(run('admin.fundedsky.com'), 'next'); assert.equal(run('fundedsky-production.up.railway.app'), 403); assert.equal(run('app.fundedsky.com'), 403); assert.equal(run('fundedsky.com'), 403);
    // the read-only CSV export with an API key (no cookie) still works
    assert.equal(run('fundedsky-production.up.railway.app', { path: '/export/orders.csv', headers: { host: 'fundedsky-production.up.railway.app', authorization: 'Bearer fsk_abc123' } }), 'next');
  });
  await withEnv({ BASE_DOMAIN: 'fundedsky.com', NODE_ENV: 'development', RAILWAY_ENVIRONMENT: null, RAILWAY_ENVIRONMENT_NAME: null, RAILWAY_PROJECT_ID: null }, () => { assert.equal(run('something.up.railway.app'), 'next'); assert.equal(run('app.fundedsky.com'), 403); });
});

test('L3: Slack text never carries an email address', () => {
  const I = require('../../server/integrations');
  assert.equal(I.noEmails('Card declined on FS-1 (jane.doe+x@example.com): declined'), 'Card declined on FS-1 ([email hidden]): declined');
  assert.equal(I.noEmails('Payout PO-1 sent: $500'), 'Payout PO-1 sent: $500');
});

// ---------- database ----------
const dbt = (name, fn) => test(name, { skip: !DB_OK && 'needs a local DATABASE_URL' }, fn);
const e2e = (name, fn) => test(name, { skip: !E2E && 'needs FS_E2E (a running lane) and a local DATABASE_URL' }, fn);
const db = require('../../server/db');
const core = DB_OK ? require('../../server/core') : null;
const I = require('../../server/integrations');
const TAG = 'SFX-' + Date.now().toString(36).toUpperCase();
const made = { users: [], accounts: [], orders: [] };
const kvBack = {};
const TX = () => '0x' + crypto.randomBytes(32).toString('hex');
async function mkUser(n, o = {}) {
  const email = `${TAG.toLowerCase()}-${n}@example.invalid`;
  const u = await db.one(`INSERT INTO users(tid,email,pass_hash,first,last,role,status,kyc_status,verified,mfa_on,country) VALUES($1,$2,'x','Sec',$3,$4,'active',$5,true,$6,'United States') RETURNING id, tid`,
    [`${TAG}-${n}`, email, n, o.role || 'trader', o.kyc || 'verified', !!o.staff]);
  made.users.push(u.id);
  const rail = o.rail || 'Rise'; const label = rail === 'Rise' ? email : '0x' + 'ab'.repeat(20);
  const m = await db.one("INSERT INTO payout_methods(user_id,rail,label,is_default,unlock_at) VALUES($1,$2,$3,true,now()-interval '3 days') RETURNING id", [u.id, rail, label]);
  return { id: u.id, tid: u.tid, email, method: m.id };
}
async function mkSession(uid) { const t = 'sfx' + crypto.randomBytes(16).toString('hex'); await db.q("INSERT INTO sessions(token,hashed,user_id,ua,ip,expires_at,mfa) VALUES($1,true,$2,'sec_fixes test','127.0.0.1',now()+interval '1 hour',true)", [crypto.createHash('sha256').update(t).digest('hex'), uid]); return t; }
async function mkAcct(uid) {
  const id = await db.tx((c) => core.createAccount(c, { userId: uid, plan: 'essential', size: 50000, platform: 'Tradovate', addons: [], kind: 'funded' }));
  await db.q("UPDATE accounts SET sim = COALESCE(sim,'{}'::jsonb) || '{\"activity\":1e-9}'::jsonb, funded_at = now() - interval '30 days' WHERE id=$1", [id]); made.accounts.push(id);
  await db.q('UPDATE accounts SET balance=start_bal+3000, cycle_win_days=10, days_traded=10, cycle_best=300, best_day=300, cycle_profit_start=start_bal, today_pnl=0 WHERE id=$1', [id]);
  return id;
}
const prow = (code) => db.one('SELECT * FROM payouts WHERE code=$1', [code]);
// An approved payout of $400 for user u (a fresh account each time)
async function approved(u) { const a = await mkAcct(u.id); const { code } = await core.requestPayout(u.id, a, 400, u.method); await core.reviewPayout(O.id, code, 'approve', ''); return code; }
const kvGet = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v;
const kvSet = (k, v) => db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v)]);
async function backup(k) { if (!(k in kvBack)) kvBack[k] = await kvGet(k); }

// ---- the Rise stand-in: mode decides what each step does; calls counts what reached it ----
const RS = { mode: 'ok', calls: { prepare: 0, execute: 0 }, delay: 0, users: [] };
function fakeRise() {
  const payments = {
    async getPaymentTypedData() { RS.calls.prepare++; if (RS.mode === 'prepareErr') throw new Error('prepare timeout');
      return { data: { to_sign: {}, payment_data: {}, failed_payments: RS.mode === 'failed' ? [{ to: 'us_1', reason: 'not allowed' }] : [], duplicates: RS.mode === 'dup' ? [{ to: 'us_1' }] : [] } }; },
    async executePaymentWithSignedData() { RS.calls.execute++; if (RS.delay) await new Promise((r) => setTimeout(r, RS.delay)); if (RS.mode === 'execErr') throw new Error('execute timeout'); return { data: { transaction: 'tx_' + RS.calls.execute } }; },
    // the SDK's own sendPayment shape: prepare, then execute, through `this` (riseSend passes its own view)
    async sendPayment(d) { const c = await this.getPaymentTypedData(d, d.idempotencyKey); const e = await this.executePaymentWithSignedData({}); return Object.assign({}, e, { failed_payments: c.data.failed_payments, duplicates: c.data.duplicates }); },
  };
  return { payments, teams: { async getUsers() { return { data: { users: RS.users, pagination: null } }; } }, invites: { async send() { return {}; } } };
}
let T, O, F2, AFFU, BUY, restore = [];
test.before(async () => {
  if (!DB_OK) return;
  T = await mkUser('trader'); O = await mkUser('staff', { role: 'admin', staff: true }); F2 = await mkUser('finance2', { role: 'finance', staff: true });
  RS.users = [{ email: T.email, nanoid: 'us_1' }];
  const cfg0 = I.cfg; const rise0 = I.rise; const alert0 = I.alert; const alerts = (RS.alerts = []);
  I.cfg = async (id) => (id === 'rise' ? { privateKey: 'stand-in', teamNanoid: 'te_test', riseId: 'stand-in', environment: 'prod' } : cfg0(id));
  I.rise = async () => fakeRise(); I.alert = (kind, text) => { alerts.push({ kind, text }); };
  restore.push(() => { I.cfg = cfg0; I.rise = rise0; I.alert = alert0; });
});
test.after(async () => {
  restore.forEach((f) => f());
  if (DB_OK) {
    try {
      for (const [k, v] of Object.entries(kvBack)) { if (v === undefined) await db.q('DELETE FROM kv WHERE k=$1', [k]); else await kvSet(k, v); }
      const codes = (await db.all('SELECT code FROM payouts WHERE user_id = ANY($1)', [made.users])).map((x) => x.code);
      if (codes.length) { await db.q("UPDATE kv SET v = v - $1::text[] WHERE k IN ('payout.firstok','store.risk.payhold')", [codes]); const keys = codes.map((c) => 'riseresolve:' + c); await db.q("UPDATE kv SET v = v - $1::text[] WHERE k='approvals.pending'", [keys]); }
      for (const t of ['payouts', 'trades', 'days']) await db.q(`DELETE FROM ${t} WHERE account_id = ANY($1)`, [made.accounts]).catch((e) => console.error('cleanup', t, e.message));
      await db.q('DELETE FROM accounts WHERE id = ANY($1)', [made.accounts]).catch((e) => console.error('cleanup accounts', e.message));
      await db.q('DELETE FROM orders WHERE user_id = ANY($1)', [made.users]).catch((e) => console.error('cleanup orders', e.message));
      for (const t of ['sessions', 'notifications', 'points_log', 'payout_methods']) await db.q(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [made.users]).catch((e) => console.error('cleanup', t, e.message));
      await db.q('DELETE FROM users WHERE id = ANY($1)', [made.users]).catch((e) => console.error('cleanup users (left in place)', e.message));
      await db.q("DELETE FROM integrations WHERE id='stripe' AND updated_by IS NULL AND config->>'descriptor' = $1", [TAG]).catch(() => {});
    } catch (e) { console.error('cleanup', e.message); }
  }
  try { await db.pool.end(); } catch (e) { /* no database */ }
});
const flows = () => require('../../server/flows');
const HELD = /may already be with Rise|being sent through Rise|result is unknown|Check it in Rise/;

dbt('H1: a Rise send pays once and is recorded; a second send of the same payout is refused before Rise', async () => {
  RS.mode = 'ok'; RS.calls = { prepare: 0, execute: 0 };
  const code = await approved(T);
  const r = await flows().riseSend(F2.id, code); assert.equal(r.ok, true);
  const p = await prow(code); assert.equal(p.status, 'paid'); assert.equal(p.provider_ref, 'tx_1'); assert.equal(p.send_state, null);
  await assert.rejects(flows().riseSend(F2.id, code), HELD); assert.equal(RS.calls.execute, 1);
});

dbt('H1: two sends at the same moment (two clicks, or a batch and a single Send) move money once', async () => {
  RS.mode = 'ok'; RS.calls = { prepare: 0, execute: 0 }; RS.delay = 150;
  const code = await approved(T);
  const out = await Promise.allSettled([flows().riseSend(F2.id, code), flows().riseSend(O.id, code)]); RS.delay = 0;
  assert.equal(out.filter((x) => x.status === 'fulfilled').length, 1, JSON.stringify(out.map((x) => x.reason && x.reason.message)));
  assert.match(out.find((x) => x.status === 'rejected').reason.message, /already being sent|being sent through Rise|no longer approved/);
  assert.equal(RS.calls.execute, 1); assert.equal((await prow(code)).status, 'paid');
});

dbt('H1: an error after Rise prepared the send leaves it unknown: no resend, fail, retry, deny, Mark Sent or batch until Finance checks', async () => {
  RS.mode = 'execErr'; RS.calls = { prepare: 0, execute: 0 }; RS.alerts.length = 0;
  const code = await approved(T);
  await assert.rejects(flows().riseSend(F2.id, code), (e) => e.unknown === true && /Check it in Rise/.test(e.message));
  let p = await prow(code); assert.equal(p.status, 'approved', 'never failed'); assert.equal(p.send_state, 'unknown'); assert.match(p.send_note, /execute timeout/);
  assert.ok(RS.alerts.some((a) => a.kind === 'finance' && a.text.includes(code) && !a.text.includes('@')), 'Finance alerted, no email in the text');
  RS.mode = 'ok';
  await assert.rejects(flows().riseSend(F2.id, code), HELD);
  await assert.rejects(core.reviewPayout(F2.id, code, 'fail', 'x'), HELD);
  await assert.rejects(core.reviewPayout(F2.id, code, 'deny', 'x'), HELD);
  await assert.rejects(core.reviewPayout(F2.id, code, 'pay', '', null, { tx: 'manual-ref', closedOk: true }), HELD);
  await assert.rejects(core.canSend(code, F2.id), HELD);
  assert.equal(RS.calls.execute, 1, 'nothing reached Rise again');
  p = await prow(code); assert.equal(p.status, 'approved');
  // the trader's own staff role cannot resolve it; Finance records Not Sent, then it can be sent again
  await assert.rejects(core.riseResolve(T.id, code, 'not_sent', '', 'x'), /your own payout/);
  const res = await core.riseResolve(F2.id, code, 'not_sent', '', 'Rise shows no payment for this payout'); assert.equal(res.was.sendState, 'unknown');
  p = await prow(code); assert.equal(p.send_state, null); assert.equal(p.provider_ref, null); assert.equal(p.status, 'approved');
  const au = await db.one("SELECT meta FROM audit WHERE action='payout.rise.resolve' AND target=$1 ORDER BY id DESC LIMIT 1", [code]); assert.equal(au.meta.outcome, 'not_sent');
  await flows().riseSend(F2.id, code); assert.equal((await prow(code)).status, 'paid'); assert.equal(RS.calls.execute, 2);
});

dbt('H1: Finance records Sent after checking Rise: paid once, with the Rise reference, the trader told', async () => {
  RS.mode = 'execErr'; RS.calls = { prepare: 0, execute: 0 };
  const code = await approved(T);
  await assert.rejects(flows().riseSend(F2.id, code), (e) => e.unknown === true);
  await assert.rejects(core.riseResolve(F2.id, code, 'sent', '', 'seen in Rise'), /payment reference/);
  await core.riseResolve(F2.id, code, 'sent', 'pay_ABC123', 'Rise shows it paid at 10:02');
  const p = await prow(code); assert.equal(p.status, 'paid'); assert.equal(p.provider_ref, 'pay_ABC123'); assert.equal(p.send_state, null);
  assert.ok(await db.one("SELECT 1 FROM notifications WHERE user_id=$1 AND title=$2", [T.id, `Payout ${code} sent`]));
  await assert.rejects(core.riseResolve(F2.id, code, 'sent', 'pay_ABC123', 'again'), /no Rise send waiting/);
});

dbt('H1: Rise reporting a duplicate stops before signing (unknown); a prepare error or failed_payments releases the claim', async () => {
  RS.mode = 'dup'; RS.calls = { prepare: 0, execute: 0 };
  let code = await approved(T);
  await assert.rejects(flows().riseSend(F2.id, code), (e) => e.unknown === true && /duplicate/.test(e.message));
  assert.equal(RS.calls.execute, 0); assert.equal((await prow(code)).send_state, 'unknown');
  await core.riseResolve(F2.id, code, 'not_sent', '', 'checked in Rise: nothing paid'); await core.reviewPayout(O.id, code, 'deny', 'test clean-up');
  RS.mode = 'prepareErr'; code = await approved(T);
  await assert.rejects(flows().riseSend(F2.id, code), /Rise did not take the payment/);
  let p = await prow(code); assert.equal(p.send_state, null); assert.equal(p.status, 'approved'); assert.equal(RS.calls.execute, 0);
  RS.mode = 'failed';
  await assert.rejects(flows().riseSend(F2.id, code), /Rise did not send it/);
  p = await prow(code); assert.equal(p.send_state, null); assert.equal(RS.calls.execute, 0);
  // nothing moved, so the usual paths stay open: mark failed, retry, deny
  await core.reviewPayout(F2.id, code, 'fail', 'Rise refused'); await core.reviewPayout(F2.id, code, 'retry', ''); await core.reviewPayout(O.id, code, 'deny', 'test clean-up');
  assert.equal((await prow(code)).status, 'denied');
});

dbt('L1: one transaction hash marks one payout (unique index)', async () => {
  const U = await mkUser('usdc', { rail: 'USDC' });
  assert.ok(await db.one("SELECT 1 FROM pg_indexes WHERE indexname='payouts_tx_hash_one'"), 'index built');
  const a = await approved(U); const b = await approved(U); const tx = TX();
  await core.reviewPayout(F2.id, a, 'pay', '', null, { tx, closedOk: true });
  await assert.rejects(core.reviewPayout(F2.id, b, 'pay', '', null, { tx: tx.toUpperCase().replace('0X', '0x'), closedOk: true }), (e) => e.code === '23505');
  assert.equal((await prow(b)).status, 'approved');
  await core.reviewPayout(F2.id, b, 'pay', '', null, { tx: TX(), closedOk: true }); assert.equal((await prow(b)).status, 'paid');
});

dbt('H2: in production a saved Stripe test key is treated as off and refused on save; settle holds a test-mode payment', async () => {
  const pay = require('../../server/payments');
  await db.q("INSERT INTO integrations(id,config,enabled) VALUES('stripe',$1,true) ON CONFLICT (id) DO NOTHING", [{ secretKey: I.enc('sk_test_' + 'x'.repeat(24)), publishableKey: 'pk_test_' + 'y'.repeat(24), descriptor: TAG }]);
  const mine = await db.one("SELECT 1 FROM integrations WHERE id='stripe' AND config->>'descriptor'=$1", [TAG]);
  // a Stripe row saved before in this database is left alone (this part then does not run)
  if (mine) {
    I.bust();
    assert.ok(await I.cfg('stripe'), 'locally a test key works');
    await withEnv(PROD, async () => {
      I.bust(); assert.equal(await I.cfg('stripe'), null, 'ignored in production');
      const card = (await I.list()).find((x) => x.id === 'stripe'); assert.match(card.note, /Treated as off: Stripe test keys/);
      await assert.rejects(I.save('stripe', { config: { secretKey: 'sk_test_' + 'z'.repeat(24) } }, null), /test keys/);
      const tp = (await I.list()).find((x) => x.id === 'tailoredpay'); assert.match(tp.note, /Not recommended until the gateway sync/);
      // off: saving with it switched off is allowed (to fix it later)
      await I.save('stripe', { config: {}, enabled: false }, null);
      await pay.refreshMode(); assert.equal(pay.enabled(), false);
    });
    await db.q("DELETE FROM integrations WHERE id='stripe' AND config->>'descriptor'=$1", [TAG]); I.bust(); await pay.refreshMode();
  }
  // settle: a Stripe payment without livemode true is held for review in production, never fulfilled, and cannot be approved
  const B = await mkUser('buyer');
  const o = await db.one("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,promo,meta,status) VALUES($1,$2,'plan','[]','[]',99,0,99,'','{}','pending') RETURNING *", [TAG + '-O1', B.id]);
  await withEnv(PROD, async () => {
    const r = await pay.markPaid(o, 'stripe', 'pi_test_' + TAG, 'Card', null, { amount: 9900, currency: 'usd', livemode: false });
    assert.equal(r, 'review');
    const o2 = await db.one('SELECT status, meta FROM orders WHERE id=$1', [o.id]); assert.equal(o2.status, 'pending'); assert.match(o2.meta.payReview.why, /test mode/);
    await assert.rejects(pay.markPaid(Object.assign({}, o, o2), 'stripe', 'pi_test_' + TAG, 'Card', null, { amount: 9900, currency: 'usd', livemode: false }, O.id), /test-mode payment/);
  });
});

dbt('M3: Pay All Due needs a verified identity, keeps the daily cap, waits for a second person over payoutTwo, and says sent only at Mark Sent', async () => {
  const A = require('../../server/affiliates');
  for (const k of ['list.affiliates', 'store.affiliate.payments', 'store.risk.settings', 'store.affiliates.settings']) await backup(k);
  AFFU = await mkUser('aff', { kyc: 'none', rail: 'USDC' }); BUY = await mkUser('buy');
  const order = async (n, amt) => db.q("INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,promo,meta,status,paid_at) VALUES($1,$2,'plan','[]','[]',$3,0,$3,'',$4,'paid',now()-interval '40 days')", [`${TAG}-A${n}`, BUY.id, amt * 10, JSON.stringify({ comm: { aff: AFFU.id, amt } })]);
  await order(1, 600);
  // only this test's affiliate is in the list while it runs (the run must not touch anyone else in the database)
  await kvSet('list.affiliates', [{ user: AFFU.id, code: TAG.replace(/-/g, ''), status: 'active', tier: 'Bronze', since: new Date().toISOString() }]);
  await kvSet('store.affiliate.payments', []); await kvSet('store.affiliates.settings', Object.assign({}, (kvBack['store.affiliates.settings'] || {}), { minPayout: 100, hold30: true }));
  await kvSet('store.risk.settings', Object.assign({}, kvBack['store.risk.settings'] || {}, { payoutTwo: 5000, dailyCap: 50000 }));
  const me = { id: O.id, first: 'Sec', last: 'Staff' }; const me2 = { id: F2.id, first: 'Sec', last: 'Finance' };
  let r = await A.payAll(me, core, true); assert.equal(r.paid.length, 0); assert.equal(r.skipped[0].why, 'Identity not verified');
  await db.q("UPDATE users SET kyc_status='verified' WHERE id=$1", [AFFU.id]);
  // the daily cap counts trader payouts approved today plus commission approved today
  await kvSet('store.risk.settings', Object.assign({}, kvBack['store.risk.settings'] || {}, { payoutTwo: 5000, dailyCap: 1 }));
  r = await A.payAll(me, core, true); assert.equal(r.paid.length, 0); assert.match(r.skipped[0].why, /payout cap/);
  await kvSet('store.risk.settings', Object.assign({}, kvBack['store.risk.settings'] || {}, { payoutTwo: 5000, dailyCap: 0 }));
  r = await A.payAll(me, core, false); assert.equal(r.paid.length, 1); assert.equal(r.paid[0].status, 'approved'); assert.equal(r.paid[0].amount, 600);
  const id1 = r.paid[0].id;
  assert.ok(await db.one('SELECT 1 FROM notifications WHERE user_id=$1 AND title=$2', [AFFU.id, '$600.00 commission approved']), 'told approved');
  assert.equal(await db.one('SELECT 1 FROM notifications WHERE user_id=$1 AND title LIKE $2', [AFFU.id, '%commission sent']), null, 'not told sent yet');
  r = await A.payAll(me, core, true); assert.equal(r.paid.length, 0, 'never approved twice');
  // over payoutTwo: waits for a different person
  await order(2, 6000);
  r = await A.payAll(me, core, false); assert.equal(r.paid.length, 1); assert.equal(r.paid[0].status, 'waiting'); const id2 = r.paid[0].id;
  await assert.rejects(A.paySent(me2, id2, TX(), core), /second approval first/);
  await assert.rejects(A.payApprove(me, id2, core), /different person/);
  await assert.rejects(A.payApprove({ id: AFFU.id }, id2, core), /your own payout/);
  await A.payApprove(me2, id2, core);
  // Mark Sent: never one's own, a reference needed, one hash per payout
  await assert.rejects(A.paySent({ id: AFFU.id }, id1, TX(), core), /your own payout/);
  await assert.rejects(A.paySent(me2, id1, '', core), /transaction hash or payment reference/);
  const tx = TX(); await A.paySent(me2, id1, tx, core);
  await assert.rejects(A.paySent(me2, id2, tx, core), /already recorded/);
  assert.ok(await db.one('SELECT 1 FROM notifications WHERE user_id=$1 AND title=$2', [AFFU.id, '$600.00 commission sent']), 'told sent at Mark Sent');
  const pays = await kvGet('store.affiliate.payments'); assert.equal(pays.find((p) => p.id === id1).status, 'sent'); assert.equal(pays.find((p) => p.id === id2).status, 'approved');
  // a cancelled one counts as owed again
  await A.payCancel(me2, id2, 'Wrong wallet, will pay next run', core);
  r = await A.payAll(me, core, true); assert.equal(r.paid.length, 1); assert.equal(r.paid[0].amount, 6000);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='affiliate.payout.sent' AND target=$1", [id1]));
});

// ---------- over HTTP (lane running) ----------
function api(host, method, path, tok, body) {
  const u = new URL(E2E); const H = { Host: `${host}.fundedsky.localhost:${u.port}`, 'User-Agent': 'sec-fixes-test' };
  if (!/^(GET|HEAD)$/.test(method)) H.Origin = `http://${H.Host}`;
  const data = body !== undefined ? Buffer.from(JSON.stringify(body)) : null; if (data) { H['Content-Type'] = 'application/json'; H['Content-Length'] = data.length; }
  if (tok) H.Cookie = 'fs_sess=' + tok;
  return new Promise((resolve, reject) => { const rq = http.request({ host: u.hostname, port: u.port, method, path, headers: H }, (res) => { let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) { j = null; } resolve({ status: res.statusCode, json: j, text: s }); }); });
    rq.on('error', reject); if (data) rq.write(data); rq.end(); });
}
e2e('HTTP: Mark Sent refuses a hash used on another payout; Rise resolve is Finance only and needs a second person over payoutTwo', async () => {
  const U = await mkUser('usdc2', { rail: 'USDC' }); const fT = await mkSession(F2.id); const oT = await mkSession(O.id); const tT = await mkSession(T.id);
  const a = await approved(U); const b = await approved(U); const tx = TX();
  let r = await api('admin', 'POST', `/api/admin/payouts/${a}/pay`, fT, { tx }); assert.equal(r.status, 200, r.text);
  r = await api('admin', 'POST', `/api/admin/payouts/${b}/pay`, fT, { tx }); assert.equal(r.status, 409); assert.match(r.json.error, /already recorded on payout/);
  r = await api('admin', 'POST', `/api/admin/payouts/${b}/pay`, fT, { tx: '0x1234' }); assert.equal(r.status, 400);
  // an unknown Rise send, made by hand in the database (the lane has no Rise): over payoutTwo, two people in Finance
  await backup('store.risk.settings'); await kvSet('store.risk.settings', Object.assign({}, kvBack['store.risk.settings'] || {}, { payoutTwo: 100 }));
  const c = await approved(T); await db.q("UPDATE payouts SET send_state='unknown', send_note='execute timeout' WHERE code=$1", [c]);
  r = await api('admin', 'POST', `/api/admin/payouts/${c}/deny`, fT, { note: 'x' }); assert.equal(r.status, 409); assert.match(r.json.error, /may already be with Rise/);
  r = await api('admin', 'POST', `/api/admin/payouts/${c}/rise-resolve`, tT, { outcome: 'not_sent', note: 'x' }); assert.equal(r.status, 403);
  r = await api('admin', 'POST', `/api/admin/payouts/${c}/rise-resolve`, fT, { outcome: 'sent', ref: 'pay_HTTP1', note: 'Rise shows it paid' }); assert.equal(r.status, 200, r.text); assert.equal(r.json.second, true);
  assert.equal((await prow(c)).status, 'approved');
  // the same person asking again is refused as a conflict (admin.js secondPerson, Dec 22): it keeps waiting, the payout does not move
  r = await api('admin', 'POST', `/api/admin/payouts/${c}/rise-resolve`, fT, { outcome: 'sent', ref: 'pay_HTTP1', note: 'again' }); assert.equal(r.status, 409); assert.match(r.json.error, /You already asked for this .*another person/);
  assert.equal((await prow(c)).status, 'approved');
  r = await api('admin', 'POST', `/api/admin/payouts/${c}/rise-resolve`, oT, { outcome: 'not_sent', note: 'I disagree' }); assert.equal(r.status, 400); assert.match(r.json.error, /recorded Sent/);
  r = await api('admin', 'POST', `/api/admin/payouts/${c}/rise-resolve`, oT, { outcome: 'sent', ref: 'pay_HTTP1', note: 'Confirmed in Rise' }); assert.equal(r.status, 200, r.text);
  const p = await prow(c); assert.equal(p.status, 'paid'); assert.equal(p.provider_ref, 'pay_HTTP1');
  const au = await db.one("SELECT meta FROM audit WHERE action='payout.rise.resolve' AND target=$1 ORDER BY id DESC LIMIT 1", [c]); assert.equal(au.meta.second.id, F2.id);
  // the trade health endpoint answers for an outside monitor
  const u = new URL(E2E); const hr = await new Promise((resolve) => http.get({ host: u.hostname, port: u.port, path: '/api/health/trade', headers: { Host: 'fundedsky.localhost:' + u.port } }, (res) => { let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(s) })); }));
  assert.ok([200, 503].includes(hr.status)); assert.equal(typeof hr.json.on, 'boolean');
});
