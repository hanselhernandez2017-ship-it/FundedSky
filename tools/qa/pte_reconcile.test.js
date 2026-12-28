#!/usr/bin/env node
// Tests for server/pte/reconcile.js (plan lane 18): nightly report, ingest lag alert, stuck payouts / provisioning, the 5-minute tick.
// Against the fake engine (tools/dev/pte-fake, in-process on a free port) and the lane database; accounts are mirrored by the real
// ingester (catchUp) so "no differences" is checked on a real mirror before each difference is made by hand.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/pte_reconcile.test.js
//
// The database must be local. Everything made here is removed at the end. Nothing reaches a real engine.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) { test('pte reconcile (needs a local lane database)', { skip: 'set DATABASE_URL to a local fs_<lane> database' }, () => {}); return; }
delete process.env.PTE_BASE;

const ROOT = path.join(__dirname, '..', '..');
const db = require(path.join(ROOT, 'server', 'db'));
const client = require(path.join(ROOT, 'server', 'pte', 'client'));
const I = require(path.join(ROOT, 'server', 'pte', 'ingest'));
const RC = require(path.join(ROOT, 'server', 'pte', 'reconcile'));
const bridge = require(path.join(ROOT, 'server', 'trade', 'bridge'));
const FAKE = require(path.join(ROOT, 'tools', 'dev', 'pte-fake', 'server'));

const TAG = 'PTERC' + process.pid.toString(36).toUpperCase();
let fake; let uid; let sample; const made = []; const alerts = []; const payIds = []; let cidN = 0;
const CFG = { phase: 'funded', maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', payoutsEnabled: true, profitShareRate: '1', schedule: { timezone: 'UTC', dayStartMinute: 0 } };
const until = async (fn, ms = 4000, what = 'condition') => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await new Promise((r) => setTimeout(r, 25)); } };

async function makeAccount(n, o = {}) {
  const fsId = TAG + '-' + n; const ext = 'fs-' + fsId;
  await db.q(`INSERT INTO accounts SELECT (jsonb_populate_record(NULL::accounts, to_jsonb(a) || jsonb_build_object('id', $1::text, 'user_id', $2::int, 'phase', 'active', 'parent_id', NULL, 'order_id', NULL,
    'balance', 25000, 'size', 25000, 'stage', 1, 'breached_at', NULL, 'passed_at', NULL, 'closed_at', NULL, 'breach_reason', NULL, 'comp', NULL, 'steps', '{}'::jsonb, 'days_traded', 0))).* FROM accounts a WHERE a.id=$3`, [fsId, uid, sample.fs]);
  const ta = await db.one(`INSERT INTO trade_accounts(user_id, kind, fs_account, status, start_balance, balance, rules, engine, ext_id, ext_seq)
    VALUES($1,'eval',$2,'provisioning',25000,25000,$3,'pte',$4,0) RETURNING *`, [uid, fsId, JSON.stringify(sample.rules), ext]);
  made.push({ fsId, taId: ta.id, ext });
  if (!o.noEngine) fake.state.createAccount({ accountId: ext, traderId: 'u' + uid, initialBalance: '25000', config: CFG });
  return { fsId, ext, taId: ta.id };
}
const acct = (ext) => fake.state.account(ext);
const order = (a, side, qty) => fake.state.placeOrder(acct(a.ext), { clientOrderId: 'rccid' + process.pid + 'x' + (++cidN), instrumentId: 'BTCUSDT-PERP', side, type: 'MARKET', qty: String(qty) });
const mirror = async (a) => { await I.catchUp(a.ext); return db.one('SELECT * FROM trade_accounts WHERE id=$1', [a.taId]); };
const whats = (rep) => rep.diffs.map((d) => (d.ext ? d.ext + ' ' : '') + d.what);

test.before(async () => {
  fake = await FAKE.start({ port: 0, delayMs: 0, walkMs: 0 });
  client.setCredentials(async () => ({ gatewayUrl: fake.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  client.configure({ log: () => {} });
  uid = (await db.one("SELECT id FROM users WHERE email='qa-trader1@example.test'")).id;
  sample = await db.one("SELECT a.id AS fs, t.rules FROM accounts a JOIN trade_accounts t ON t.fs_account=a.id WHERE a.kind='evaluation' AND t.kind='eval' ORDER BY a.created_at DESC LIMIT 1");
  assert.ok(sample, 'a perps evaluation to copy');
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_accounts WHERE engine='pte'")).n, 0, 'the lane database has no other PTE accounts');
  I.configure({ alert: async () => {}, bridge: () => ({ mirror: bridge.mirror, kick: () => {} }), log: () => {}, warn: () => {}, gapWaitMs: 50 });
  I._lead(true);
  RC.configure({ alert: async (t) => { alerts.push(t); }, lagGraceMs: 150 });
});

test.after(async () => {
  await RC.stop(); I._reset();
  await db.q('DELETE FROM pte_payouts WHERE payout_id = ANY($1)', [payIds]);
  await db.q('DELETE FROM payouts WHERE id = ANY($1)', [payIds]);
  for (const m of made) {
    await db.q('DELETE FROM pte_provision WHERE acct_id=$1', [m.taId]);
    await db.q('DELETE FROM trade_accounts WHERE id=$1', [m.taId]);
    await db.q('DELETE FROM audit WHERE target=$1 OR target=$2', ['T' + m.taId, m.fsId]);
    await db.q('DELETE FROM notifications WHERE user_id=$1 AND (title LIKE $2 OR body LIKE $2)', [uid, '%' + m.fsId + '%']);
    await db.q('DELETE FROM days WHERE account_id=$1', [m.fsId]);
    await db.q('DELETE FROM accounts WHERE id=$1', [m.fsId]);
  }
  await db.q("DELETE FROM auto_sent WHERE key LIKE 'pte.stuck.%' OR key LIKE 'pte.lag.%' OR key LIKE 'pte.reconcile.%'");
  await db.q("DELETE FROM kv WHERE k = ANY($1)", [[RC.REPORT_KEY, RC.LEASE_KEY]]);
  await db.q("DELETE FROM audit WHERE action='pte.reconcile'");
  fake.stop();
  await db.end();
});

let A; let B;
test('without PTE accounts the tick does nothing (no lease, no engine call)', async () => {
  const r = await RC.tick();
  assert.deepEqual(r, { skipped: 'no engine accounts' });
  assert.equal(await db.one('SELECT 1 FROM kv WHERE k=$1', [RC.LEASE_KEY]), null);
});

test('a clean mirror: nightly report has no differences, is stored in kv and audited, and raises no alert', async () => {
  A = await makeAccount(1); B = await makeAccount(2);
  order(A, 'BUY', 0.1); await until(() => acct(A.ext).positions.size === 1, 2000, 'position');
  order(A, 'SELL', 0.1); await until(() => acct(A.ext).positions.size === 0, 2000, 'flat');
  const ta = await mirror(A); await mirror(B);
  assert.equal(Number(ta.ext_seq), acct(A.ext).journal.length);
  alerts.length = 0;
  const rep = await RC.nightly();
  assert.deepEqual(whats(rep), []); assert.deepEqual(rep.errors, []);
  assert.equal(rep.ok, true); assert.equal(rep.compared, 2); assert.equal(rep.engineAccounts, 2); assert.equal(rep.deadDeliveries, 0);
  assert.equal(alerts.length, 0);
  assert.equal((await RC.report()).at, rep.at);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='pte.reconcile' AND meta->>'diffs'='0'"));
});

test('differences: balance, fills count, status, phase, unknown engine account; engine ahead is "behind", not a difference', async () => {
  await db.q('UPDATE trade_accounts SET balance=balance+1 WHERE id=$1', [A.taId]);
  await db.q('DELETE FROM trade_fills WHERE id=(SELECT max(id) FROM trade_fills WHERE acct_id=$1)', [A.taId]);
  await db.q("UPDATE trade_accounts SET status='breached' WHERE id=$1", [B.taId]);
  await db.q("UPDATE accounts SET phase='passed' WHERE id=$1", [B.fsId]);
  fake.state.createAccount({ accountId: TAG + '-stray', traderId: 'u1', initialBalance: '1000', config: CFG });
  alerts.length = 0;
  let rep = await RC.nightly();
  const w = whats(rep);
  for (const x of [A.ext + ' balance', A.ext + ' fills count', B.ext + ' status', B.ext + ' account phase', TAG + '-stray on the engine but not at FundedSky']) assert.ok(w.includes(x), 'has ' + x + ' in ' + JSON.stringify(w));
  assert.equal(rep.ok, false); assert.equal(alerts.length, 1);
  assert.match(alerts[0], /Trading Engine nightly check: 5 differences/); assert.match(alerts[0], /Nothing was changed automatically/);
  assert.doesNotMatch(alerts[0], /@/);
  // put ours back, then let the engine move on: A is behind (not compared), no difference for it
  await mirror(A);
  await db.q("UPDATE trade_accounts SET balance=$2 WHERE id=$1", [A.taId, acct(A.ext).balance]);
  await db.q("UPDATE trade_accounts SET status='active' WHERE id=$1", [B.taId]);
  await db.q("UPDATE accounts SET phase='active' WHERE id=$1", [B.fsId]);
  fake.state.accounts.delete(TAG + '-stray');
  rep = await RC.nightly();
  assert.ok(whats(rep).includes(A.ext + ' fills count'), 'the deleted fill row stays missing: the cursor is already past it');
  await db.q("DELETE FROM trade_fills WHERE acct_id=$1", [A.taId]);
  await db.q("UPDATE trade_accounts SET ext_seq=0 WHERE id=$1", [A.taId]);
  await mirror(A);
  rep = await RC.nightly();
  assert.deepEqual(whats(rep), []);
  order(A, 'BUY', 0.01);
  rep = await RC.nightly();
  assert.deepEqual(whats(rep), []);
  assert.equal(rep.behind.length, 1); assert.equal(rep.behind[0].ext, A.ext); assert.equal(rep.compared, 1);
});

test('a passed evaluation that moved on (it has a child account) matches engine PASSED; without a child it is a difference', async () => {
  const eb = acct(B.ext); const was = eb.status; const kid = TAG + '-2K';
  eb.status = 'PASSED';
  await db.q("UPDATE trade_accounts SET status='passed', ext_status='PASSED' WHERE id=$1", [B.taId]);
  await db.q("UPDATE accounts SET phase='closed' WHERE id=$1", [B.fsId]);
  try {
    let w = whats(await RC.nightly());
    assert.ok(w.includes(B.ext + ' account phase'), 'closed without a next account is still reported: ' + JSON.stringify(w));
    await db.q(`INSERT INTO accounts SELECT (jsonb_populate_record(NULL::accounts, to_jsonb(a) || jsonb_build_object('id', $1::text, 'parent_id', $2::text, 'kind', 'funded', 'phase', 'active', 'order_id', NULL))).* FROM accounts a WHERE a.id=$2`, [kid, B.fsId]);
    const rep = await RC.nightly(); w = whats(rep);
    assert.ok(!w.some((x) => x.startsWith(B.ext + ' ')), 'no difference for the passed account that moved on: ' + JSON.stringify(w));
    await db.q("UPDATE trade_accounts SET status='closed' WHERE id=$1", [B.taId]);
    w = whats(await RC.nightly());
    assert.ok(!w.some((x) => x.startsWith(B.ext + ' ')), 'our trade account closed after the move is a match too: ' + JSON.stringify(w));
  } finally {
    await db.q('DELETE FROM accounts WHERE id=$1', [kid]);
    eb.status = was;
    await db.q("UPDATE trade_accounts SET status='active', ext_status=$2 WHERE id=$1", [B.taId, was]);
    await db.q("UPDATE accounts SET phase='active' WHERE id=$1", [B.fsId]);
  }
});

test('lag: behind for longer than the grace -> one alert per account and cursor, with the ingester state; caught up -> nothing', async () => {
  alerts.length = 0;
  let r = await RC.lagCheck();
  assert.equal(r.lagging, 1); assert.equal(r.accounts[0].ext, A.ext);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], new RegExp('behind on 1 account: ' + A.ext));
  assert.match(alerts[0], /No instance holds the ingester lease/);
  assert.equal(r.healed, 1); assert.match(alerts[0], /now up to date/);
  assert.equal(Number((await db.one('SELECT ext_seq FROM trade_accounts WHERE id=$1', [A.taId])).ext_seq), r.accounts[0].engine);
  r = await RC.lagCheck();
  assert.equal(r.behind, 0); assert.equal(alerts.length, 1);
  // caught up during the grace: no alert
  order(A, 'SELL', 0.01);
  const p = RC.lagCheck();
  await new Promise((res) => setTimeout(res, 30)); await mirror(A);
  r = await p;
  assert.equal(r.behind, 1); assert.equal(r.lagging, 0); assert.equal(alerts.length, 1);
});

test('lag on a quiet account: caught up from the journal; left alone while another instance holds the ingester lease or within the retry gap', async () => {
  const cursor = async () => Number((await db.one('SELECT ext_seq FROM trade_accounts WHERE id=$1', [A.taId])).ext_seq);
  const L = require(path.join(ROOT, 'server', 'lease'));
  alerts.length = 0; I._lead(false); RC.configure({ repairEveryMs: 0 });
  try {
    order(A, 'SELL', 0.01);
    const held = await L.acquire(I.LEASE_KEY, { staleSec: 60 });
    const before = await cursor();
    let r = await RC.lagCheck();
    assert.equal(r.lagging, 1); assert.equal(r.healed, 0); assert.equal(await cursor(), before);
    assert.match(alerts[0], /out of date until it catches up/);
    await held.release();
    RC.configure({ repairEveryMs: 3600000 });
    r = await RC.lagCheck();
    assert.equal(r.healed, 0, 'tried a moment ago'); assert.equal(await cursor(), before);
    RC.configure({ repairEveryMs: 0 });
    r = await RC.lagCheck();
    assert.equal(r.healed, 1); assert.equal(await cursor(), r.accounts[0].engine); assert.equal(alerts.length, 1);
    assert.equal(await db.one('SELECT 1 FROM kv WHERE k=$1', [I.LEASE_KEY]), null, 'the lease is given back');
    assert.ok(Math.abs(Number((await db.one('SELECT balance FROM accounts WHERE id=$1', [A.fsId])).balance) - Number(acct(A.ext).balance)) < 0.01);
  } finally { I._lead(true); RC.configure({ repairEveryMs: 4 * 60 * 1000 }); }
});

test('not configured: lag check skips the engine; nightly reports the engine could not be read', async () => {
  client.setCredentials(async () => null);
  try {
    assert.equal((await RC.lagCheck()).skipped, 'not configured');
    alerts.length = 0;
    const rep = await RC.nightly();
    assert.equal(rep.engineAccounts, null); assert.match(rep.errors[0], /not configured/);
    assert.equal(alerts.length, 1);
  } finally { client.setCredentials(async () => ({ gatewayUrl: fake.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' })); }
});

async function payout(a, status, o = {}) {
  const n = (await db.one('SELECT COALESCE(max(number),0)+1 AS n FROM payouts WHERE account_id=$1', [a.fsId])).n;
  const p = await db.one(`INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,status,approved_at) VALUES($1,$2,$3,$4,$5,80,$6,$7,$8) RETURNING id`,
    [TAG + '-P' + (payIds.length + 1), a.fsId, uid, n, o.amount || 100, (o.amount || 100) * 0.8, o.pstatus || 'requested', o.approvedAt || null]);
  payIds.push(p.id);
  const ext = 'fs-pay-' + p.id;
  await db.q(`INSERT INTO pte_payouts(payout_id,ext_payout_id,acct_id,ext_acct,amount,body,status,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,now() - make_interval(mins => $8),now() - make_interval(mins => $8))`,
    [p.id, ext, a.taId, a.ext, o.amount || 100, JSON.stringify({ payoutId: ext, amount: String(o.amount || 100) }), status, o.ageMin || 0]);
  return { id: p.id, ext };
}

test('stuck: old sending payout, decided-but-still-in-review payout, late provisioning row -> one alert each, once', async () => {
  const s1 = await payout(B, 'sending', { ageMin: 20 });
  await payout(B, 'sending', { ageMin: 1 });
  await payout(B, 'review', { ageMin: 30, pstatus: 'approved', approvedAt: new Date(Date.now() - 20 * 60000) });
  await payout(B, 'review', { ageMin: 30, pstatus: 'approved', approvedAt: new Date() });
  await payout(B, 'review', { ageMin: 30, pstatus: 'requested' });
  const C = await makeAccount(3, { noEngine: true });
  await db.q("INSERT INTO pte_provision(acct_id,ext_id,body,status,tries,created_at) VALUES($1,$2,'{}','queued',4,now() - interval '11 minutes')", [C.taId, C.ext]);
  alerts.length = 0;
  let r = await RC.stuck();
  assert.deepEqual(r, { payouts: 2, provisioning: 1, alerted: 3 });
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /3 items stuck/); assert.match(alerts[0], new RegExp(s1.ext + ' on ' + B.ext)); assert.match(alerts[0], /has not reached the trading engine/);
  assert.match(alerts[0], /was approved here but the trading engine still has it in review/); assert.match(alerts[0], new RegExp(C.ext + '.*not created on the engine after 4 tries'));
  r = await RC.stuck();
  assert.equal(r.alerted, 0); assert.equal(alerts.length, 1);
  // nightly: late provisioning listed, payouts compared by id (none of these reached the fake engine)
  const rep = await RC.nightly();
  const w = whats(rep);
  assert.ok(w.includes(C.ext + ' provisioning late'), JSON.stringify(w));
  assert.ok(w.some((x) => /payout .* status/.test(x)), 'review rows missing on the engine');
  assert.ok(w.includes('payouts in engine review'));
  assert.ok(!w.includes(C.ext + ' missing on the engine'), 'a provisioning account is not "missing"');
});

test('payouts match the engine by id once real: REQUESTED <-> review, APPROVED <-> approved with amount; engine-only payout reported', async () => {
  await db.q('DELETE FROM pte_payouts WHERE payout_id = ANY($1)', [payIds]);
  await db.q("DELETE FROM pte_provision"); await db.q("UPDATE trade_accounts SET status='closed', closed_at=now() WHERE ext_id=$1", [TAG + '-3']);
  await db.q('DELETE FROM trade_accounts WHERE ext_id=$1', ['fs-' + TAG + '-3']);
  fake.state.adjust(acct(B.ext), { adjustmentId: 'rc-seed', amount: '1000', mode: 'COUNT_AS_PROFIT', reason: 'test' });
  const p1 = await payout(B, 'approved', { ageMin: 30, amount: 100, pstatus: 'approved' });
  fake.state.requestPayout(acct(B.ext), { payoutId: p1.ext, amount: '100' });
  fake.state.reviewPayout(acct(B.ext), p1.ext, { approve: true, reason: 'ok' }, 'staff:1');
  const p2 = await payout(B, 'review', { ageMin: 30, amount: 50, pstatus: 'requested' });
  fake.state.requestPayout(acct(B.ext), { payoutId: p2.ext, amount: '50' });
  await mirror(B);
  let rep = await RC.nightly();
  assert.deepEqual(whats(rep).filter((x) => /payout/.test(x)), [], JSON.stringify(rep.diffs));
  assert.deepEqual(rep.payouts.ours, { review: 1, approved: 1, approvedAmount: 100, approvedUnpaid: 1 });
  assert.equal(rep.payouts.engine.approved, 1); assert.equal(rep.payouts.enginePending, 1);
  // engine approved an amount different from ours
  await db.q('UPDATE pte_payouts SET amount=90 WHERE ext_payout_id=$1', [p1.ext]);
  rep = await RC.nightly();
  const w = whats(rep);
  assert.ok(w.some((x) => /payout .*-P\d+ amount/.test(x)), JSON.stringify(w));
  assert.ok(w.includes('approved payouts (all time, count and amount)'));
  // a payout on the engine FundedSky never asked for
  await db.q('DELETE FROM pte_payouts WHERE ext_payout_id=$1', [p2.ext]);
  rep = await RC.nightly();
  assert.ok(whats(rep).some((x) => x.includes(`payout ${p2.ext} on the engine but not at FundedSky`)));
  assert.ok(whats(rep).some((x) => x.includes(`pending payout ${p2.ext} not requested by FundedSky`)));
});

test('tick: one runner (lease kept for its interval), nightly claimed once per UTC day after the hour', async () => {
  RC.configure({ nightlyHourUtc: 0 });
  await db.q("DELETE FROM auto_sent WHERE key LIKE 'pte.reconcile.%'"); await db.q('DELETE FROM kv WHERE k=$1', [RC.LEASE_KEY]);
  const r = await RC.tick();
  assert.ok(r.stuck && r.lag && r.nightly, JSON.stringify(Object.keys(r)));
  assert.deepEqual(await RC.tick(), { skipped: 'running elsewhere' }, 'lease kept until its interval ends');
  await db.q('DELETE FROM kv WHERE k=$1', [RC.LEASE_KEY]);
  const r2 = await RC.tick();
  assert.equal(r2.nightly, undefined, 'nightly once per day');
});

test('after start() the second run comes one interval after the first, and the lease lets it through', async () => {
  const keep = { firstMs: RC.opts.firstMs, everyMs: RC.opts.everyMs, leaseStaleSec: RC.opts.leaseStaleSec };
  await RC.stop(); RC._reset();
  await db.q('DELETE FROM kv WHERE k=$1', [RC.LEASE_KEY]);
  // same shape as live (first run well before one interval, lease a little shorter than the interval)
  RC.configure({ firstMs: 400, everyMs: 2000, leaseStaleSec: 1.86 });
  try {
    RC.start();
    const taken = new Set(); const end = Date.now() + 3200;
    while (Date.now() < end) {
      const r = await db.one('SELECT v FROM kv WHERE k=$1', [RC.LEASE_KEY]); if (r) taken.add(r.v.at);
      await new Promise((x) => setTimeout(x, 40));
    }
    assert.ok(taken.size >= 2, 'two runs took the lease: ' + taken.size);
  } finally { await RC.stop(); RC._reset(); RC.configure(keep); }
});
