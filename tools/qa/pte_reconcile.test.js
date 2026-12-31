#!/usr/bin/env node
// Tests for server/pte/reconcile.js (plan lane 18; engine parity lane B): nightly report and Run Check Now (config, bases and lines, day
// start, stats, dashboard copy, severity and alerts, run lease, request pace), ingest lag alert, stuck payouts / provisioning, the tick.
// The fake engine has no /stats: the client is wrapped here so GET /v1/accounts/{id}/stats is worked out from the fake's own fills and
// journal (fills, fees, funding, gross profit/loss, trading days); every other call goes to the fake over HTTP.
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
let fake; let uid; let sample; let rules25; const made = []; const alerts = []; const payIds = []; let cidN = 0;
const CFG = { phase: 'funded', maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', payoutsEnabled: true, profitShareRate: '1', schedule: { timezone: 'UTC', dayStartMinute: 0 } };
// an evaluation as configFor sends it (rule rates, documented defaults spelled out)
const EVAL_CFG = { phase: 'challenge', maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', schedule: { timezone: 'UTC', dayStartMinute: 0, weekdaysOnly: false }, payoutsEnabled: false,
  dailyLossRate: '0.04', dailyLossAction: 'FAIL_ACCOUNT', maxDrawdownRate: '0.1', drawdownType: 'STATIC', profitTargetRate: '0.08', maxPositionNotional: '5000000', maxDepthShare: '1' };
// the client as reconcile sees it: /stats from the fake's state (statsPatch overrides fields; onStats runs first), the rest over HTTP
const calls = []; const statsPatch = new Map(); let onStats = null;
const r8 = (v) => String(Math.round(Number(v) * 1e8) / 1e8);
function fakeStats(a) {
  const real = a.fills.map((f) => Number(f.realizedPnl) || 0);
  return { fills: a.fills.length, closedTrades: real.filter((x) => x).length, winningTrades: real.filter((x) => x > 0).length, losingTrades: real.filter((x) => x < 0).length, winRate: null,
    grossProfit: r8(real.filter((x) => x > 0).reduce((s, x) => s + x, 0)), grossLoss: r8(-real.filter((x) => x < 0).reduce((s, x) => s + x, 0)), profitFactor: null,
    fees: r8(a.fills.reduce((s, f) => s + Number(f.fee), 0)), funding: r8(a.journal.filter((e) => e.type === 'FUNDING_APPLIED').reduce((s, e) => s + Number(e.data.amount), 0)),
    volume: r8(a.fills.reduce((s, f) => s + Number(f.qty) * Number(f.avgPrice), 0)), tradingDays: a.days.size, bestDay: null, worstDay: null, maxDrawdown: null };
}
const wrapped = Object.assign(Object.create(client), {
  call: async (m, p, o) => {
    calls.push({ m, p: String(p).split('?')[0], prio: o && o.prio, t: Date.now() });
    const ms = /^\/v1\/accounts\/([^/?]+)\/stats$/.exec(p);
    if (m === 'GET' && ms) {
      const a = fake.state.account(decodeURIComponent(ms[1]));
      if (!a) throw Object.assign(new Error('no such account'), { status: 404, code: 'NOT_FOUND' });
      if (onStats) await onStats(a);
      return { status: 200, data: Object.assign(fakeStats(a), statsPatch.get(a.accountId) || {}) };
    }
    return client.call(m, p, o);
  }
});
const until = async (fn, ms = 4000, what = 'condition') => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await new Promise((r) => setTimeout(r, 25)); } };

async function makeAccount(n, o = {}) {
  const fsId = TAG + '-' + n; const ext = 'fs-' + fsId;
  const cfg = o.cfg || CFG;
  await db.q(`INSERT INTO accounts SELECT (jsonb_populate_record(NULL::accounts, to_jsonb(a) || jsonb_build_object('id', $1::text, 'user_id', $2::int, 'phase', 'active', 'parent_id', NULL, 'order_id', NULL,
    'balance', 25000, 'size', 25000, 'stage', 1, 'breached_at', NULL, 'passed_at', NULL, 'closed_at', NULL, 'breach_reason', NULL, 'comp', NULL, 'steps', '{}'::jsonb, 'days_traded', 0, 'floor', 22500))).* FROM accounts a WHERE a.id=$3`, [fsId, uid, sample.fs]);
  const ta = await db.one(`INSERT INTO trade_accounts(user_id, kind, fs_account, status, start_balance, balance, rules, engine, ext_id, ext_seq, ext_cfg)
    VALUES($1,'eval',$2,'provisioning',25000,25000,$3,'pte',$4,0,$5) RETURNING *`, [uid, fsId, JSON.stringify(rules25), ext, JSON.stringify(cfg)]);
  made.push({ fsId, taId: ta.id, ext });
  if (!o.noEngine) fake.state.createAccount({ accountId: ext, traderId: 'u' + uid, initialBalance: '25000', config: JSON.parse(JSON.stringify(cfg)) });
  return { fsId, ext, taId: ta.id };
}
const acct = (ext) => fake.state.account(ext);
const order = (a, side, qty) => fake.state.placeOrder(acct(a.ext), { clientOrderId: 'rccid' + process.pid + 'x' + (++cidN), instrumentId: 'BTCUSDT-PERP', side, type: 'MARKET', qty: String(qty) });
const mirror = async (a) => { await I.catchUp(a.ext); return db.one('SELECT * FROM trade_accounts WHERE id=$1', [a.taId]); };
const whats = (rep) => rep.diffs.map((d) => (d.ext ? d.ext + ' ' : '') + d.what);
const fields = (rep) => rep.diffs.map((d) => (d.ext ? d.ext + ' ' : '') + d.field + ' ' + d.severity);
const of = (rep, a) => rep.diffs.filter((d) => d.ext === a.ext).map((d) => d.field + ' ' + d.severity).sort();

test.before(async () => {
  fake = await FAKE.start({ port: 0, delayMs: 0, walkMs: 0 });
  client.setCredentials(async () => ({ gatewayUrl: fake.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  client.configure({ log: () => {} });
  uid = (await db.one("SELECT id FROM users WHERE email='qa-trader1@example.test'")).id;
  sample = await db.one("SELECT a.id AS fs, t.rules FROM accounts a JOIN trade_accounts t ON t.fs_account=a.id WHERE a.kind='evaluation' AND t.kind='eval' ORDER BY a.created_at DESC LIMIT 1");
  assert.ok(sample, 'a perps evaluation to copy');
  // the sample's rules at $25,000: max loss line 22,500 (10%), target 27,000 (8%)
  rules25 = Object.assign({}, sample.rules, { start: 25000, maxLoss: 2500, target: 2000, dll: 1000, lines: { max: 22500, target: 27000 } });
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_accounts WHERE engine='pte'")).n, 0, 'the lane database has no other PTE accounts');
  I.configure({ alert: async () => {}, bridge: () => ({ mirror: bridge.mirror, kick: () => {} }), log: () => {}, warn: () => {}, gapWaitMs: 50 });
  I._lead(true);
  RC.configure({ alert: async (t) => { alerts.push(t); }, lagGraceMs: 150, client: () => wrapped, nightlyRps: 1000 });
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
  await db.q("DELETE FROM kv WHERE k = ANY($1)", [[RC.REPORT_KEY, RC.LEASE_KEY, RC.RUN_KEY]]);
  await db.q("DELETE FROM audit WHERE action='pte.reconcile'");
  fake.stop();
  await db.end();
});

let A; let B;
test('without PTE accounts the tick does nothing (no lease, no engine call)', async () => {
  // a server that ran against this database leaves its tick lease behind (release keeps the row)
  await db.q('DELETE FROM kv WHERE k=$1', [RC.LEASE_KEY]);
  const r = await RC.tick();
  assert.deepEqual(r, { skipped: 'no engine accounts' });
  assert.equal(await db.one('SELECT 1 FROM kv WHERE k=$1', [RC.LEASE_KEY]), null);
});

test('Run Check Now with no engine account: no engine call, a report with accounts 0 stored and audited, lease given back', async () => {
  calls.length = 0; alerts.length = 0;
  const r = await RC.runNow({ by: uid });
  assert.equal(r.ran, true);
  assert.equal(r.report.accounts, 0); assert.equal(r.report.engineAccounts, null); assert.equal(r.report.ok, true); assert.equal(r.report.trigger, 'manual'); assert.equal(r.report.by, uid);
  assert.deepEqual(r.report.diffs, []); assert.match(r.report.notes[0], /engine was not read/);
  assert.equal(calls.length, 0, 'nothing read from the engine'); assert.equal(alerts.length, 0);
  assert.equal((await RC.report()).at, r.report.at);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='pte.reconcile' AND actor_id=$1 AND meta->>'trigger'='manual' AND meta->>'accounts'='0'", [uid]));
  assert.equal(await db.one('SELECT 1 FROM kv WHERE k=$1', [RC.RUN_KEY]), null);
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
  // the same edits also show where the dashboard and the engine's stats see them: the dashboard's balance is the mirror's before the
  // edit, and the deleted fill's fee and realized P&L are missing from our sums
  const f = fields(rep);
  for (const x of [A.ext + ' dashboard.balance money', A.ext + ' fees money', A.ext + ' realized money', A.ext + ' balance money', B.ext + ' status rule']) assert.ok(f.includes(x), 'has ' + x + ' in ' + JSON.stringify(f));
  assert.equal(rep.severity.money + rep.severity.rule, 8); assert.equal(rep.severity.info, 0);
  assert.equal(rep.diffs[0].severity, 'money', 'money differences first');
  assert.equal(rep.ok, false); assert.equal(alerts.length, 1);
  assert.match(alerts[0], /Trading Engine nightly check: 8 differences/); assert.match(alerts[0], /Nothing was changed automatically/);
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
  // (a longer grace here: the catch-up below must land inside it, and a loaded machine can take more than 150 ms)
  order(A, 'SELL', 0.01);
  RC.configure({ lagGraceMs: 800 });
  try {
    const p = RC.lagCheck();
    await new Promise((res) => setTimeout(res, 30)); await mirror(A);
    r = await p;
  } finally { RC.configure({ lagGraceMs: 150 }); }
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

// ---------- engine parity (lane B): a clean slate with a funded-config account D and an evaluation E ----------
let D; let E;
const ta = (a) => db.one('SELECT * FROM trade_accounts WHERE id=$1', [a.taId]);
test('parity: D (funding, day roll, adjustment after it) and E (rule rates, engine omits defaults) compare clean; stats and events at bulk priority', async () => {
  for (const m of [A, B]) { await db.q('DELETE FROM pte_payouts WHERE acct_id=$1', [m.taId]); await db.q('DELETE FROM trade_accounts WHERE id=$1', [m.taId]); fake.state.accounts.delete(m.ext); }
  D = await makeAccount(4); E = await makeAccount(5, { cfg: EVAL_CFG });
  // the engine records a config with default values omitted (AccountConfigRecord); the journal keeps what was sent
  const ea = acct(E.ext); ea.config = Object.assign({}, ea.config, { schedule: { timezone: 'UTC' } }); delete ea.config.drawdownType; delete ea.config.dailyLossAction; delete ea.config.payoutsEnabled;
  order(D, 'BUY', 0.1); await until(() => acct(D.ext).positions.size === 1, 2000, 'D position');
  fake.state.funding(acct(D.ext), 'BTCUSDT-PERP', 0.0001);
  order(D, 'SELL', 0.1); await until(() => acct(D.ext).positions.size === 0, 2000, 'D flat');
  fake.state.rollDay(acct(D.ext));
  fake.state.adjust(acct(D.ext), { adjustmentId: 'rc-d-adj', amount: '500', mode: 'COUNT_AS_PROFIT', reason: 'test' });
  order(D, 'BUY', 0.05); await until(() => acct(D.ext).positions.size === 1, 2000, 'D position 2');
  order(D, 'SELL', 0.05); await until(() => acct(D.ext).positions.size === 0, 2000, 'D flat 2');
  order(E, 'BUY', 0.02); await until(() => acct(E.ext).positions.size === 1, 2000, 'E position');
  order(E, 'SELL', 0.02); await until(() => acct(E.ext).positions.size === 0, 2000, 'E flat');
  const td = await mirror(D); const te = await mirror(E);
  assert.equal(Number(td.ext_seq), acct(D.ext).journal.length);
  assert.ok(acct(D.ext).journal.some((e) => e.type === 'FUNDING_APPLIED'));
  assert.equal(Number(te.rules.lines.max), 22500); assert.equal(Number(te.rules.pte.limitBase), 25000);
  assert.ok(Math.abs(Number(td.day_start_equity) - (Number(acct(D.ext).journal.find((e) => e.type === 'DAY_ROLLED').data.startOfDayBalance) + 500)) < 1e-6, 'our day base = roll + adjustment after it');
  calls.length = 0; alerts.length = 0;
  const rep = await RC.nightly();
  assert.deepEqual(rep.diffs, [], JSON.stringify(rep.diffs)); assert.deepEqual(rep.errors, []);
  assert.equal(rep.ok, true); assert.equal(rep.compared, 2); assert.deepEqual(rep.severity, { money: 0, rule: 0, info: 0 }); assert.equal(rep.trigger, 'nightly');
  assert.equal(alerts.length, 0);
  for (const a of [D, E]) for (const pth of ['/stats', '/events']) assert.ok(calls.some((c) => c.p === '/v1/accounts/' + a.ext + pth && c.prio === 'bulk'), a.ext + pth + ' read at bulk priority');
  assert.ok(calls.every((c) => c.m === 'GET'), 'reads only');
});

test('parity: every difference kind is reported with field, ours, engine and severity', async () => {
  const keep = { d: await ta(D), e: await ta(E), fd: await db.one('SELECT balance, floor, days_traded FROM accounts WHERE id=$1', [D.fsId]), fe: await db.one('SELECT balance, floor, days_traded FROM accounts WHERE id=$1', [E.fsId]) };
  // trade_fills rows cannot be changed: an extra mirrored fill (fee 1, realized 2) is added and removed afterwards
  const dFill = await db.one(`INSERT INTO trade_fills(acct_id,epoch,market,side,px,sz,fee,liquidity,kind,realized,balance_after,ext_seq,created_at)
    SELECT acct_id,epoch,market,side,px,sz,1,liquidity,kind,2,balance_after,999999,created_at FROM trade_fills WHERE acct_id=$1 ORDER BY id LIMIT 1 RETURNING id`, [D.taId]);
  const dDay = await db.one('SELECT day, funding, trades FROM trade_days WHERE acct_id=$1 AND trades > 0 ORDER BY day LIMIT 1', [D.taId]);
  const ecfg = acct(E.ext).current;
  try {
    await db.q('UPDATE trade_accounts SET ext_cfg = ext_cfg || $2::jsonb, rules = jsonb_set(rules, \'{pte,limitBase}\', \'26000\'), day_start_equity = day_start_equity + 5 WHERE id=$1', [D.taId, JSON.stringify({ takerFeeRate: '0.0005' })]);
    acct(E.ext).current = Object.assign({}, ecfg, { inactivityDays: 30 });
    await db.q('UPDATE trade_days SET funding = funding + 1, trades = 0 WHERE acct_id=$1 AND day=$2', [D.taId, dDay.day]);
    await db.q(`UPDATE trade_accounts SET rules = jsonb_set(jsonb_set(rules, '{lines,target}', '27100'), '{lines,max}', '22400'), day_start_at = now() - interval '1 day' WHERE id=$1`, [E.taId]);
    await db.q('UPDATE accounts SET balance = balance + 3, days_traded = days_traded + 1 WHERE id=$1', [E.fsId]);
    alerts.length = 0;
    const rep = await RC.nightly();
    assert.deepEqual(of(rep, D), ['config.takerFeeRate money', 'dashboard.tradingDays info', 'dayStartEquity rule', 'fees money', 'fills money', 'funding money', 'limitBase rule', 'realized money', 'tradingDays info'], JSON.stringify(rep.diffs));
    assert.deepEqual(of(rep, E), ['config.inactivityDays rule', 'dashboard.balance money', 'dashboard.floor rule', 'dashboard.tradingDays info', 'dayStartAt rule', 'lines.max rule', 'lines.target rule'], JSON.stringify(rep.diffs));
    const get = (a, field) => rep.diffs.find((d) => d.ext === a.ext && d.field === field);
    assert.deepEqual([get(D, 'config.takerFeeRate').ours, get(D, 'config.takerFeeRate').engine], ['0.0005', '0.00045']);
    assert.match(get(E, 'config.inactivityDays').what, /not sent by FundedSky/); assert.equal(get(E, 'config.inactivityDays').engine, 30);
    assert.deepEqual([get(D, 'limitBase').ours, get(D, 'limitBase').engine], [26000, 25000]);
    assert.deepEqual([get(E, 'lines.target').ours, get(E, 'lines.target').engine], [27100, 27000]);
    assert.deepEqual([get(E, 'lines.max').ours, get(E, 'lines.max').engine], [22400, 22500]);
    assert.deepEqual([get(E, 'dashboard.floor').ours, get(E, 'dashboard.floor').engine], [22500, 22400]);
    assert.ok(Math.abs(get(D, 'fees').ours - get(D, 'fees').engine - 1) < 1e-6); assert.ok(Math.abs(get(D, 'realized').ours - get(D, 'realized').engine - 2) < 1e-6);
    assert.ok(Math.abs(get(D, 'funding').ours - get(D, 'funding').engine - 1) < 1e-6);
    assert.deepEqual([get(D, 'tradingDays').ours, get(D, 'tradingDays').engine], [1, 2]);
    assert.ok(Math.abs(get(D, 'dayStartEquity').ours - get(D, 'dayStartEquity').engine - 5) < 1e-6);
    assert.ok(get(E, 'dayStartAt').ours < new Date(Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z')).toISOString());
    for (const d of rep.diffs) for (const k of ['ext', 'fs', 'field', 'severity', 'what', 'ours', 'engine']) assert.ok(k in d, k + ' in every difference');
    assert.deepEqual(rep.severity, { money: 6, rule: 7, info: 3 });
    assert.equal(alerts.length, 1); assert.match(alerts[0], /nightly check: 13 differences/); assert.match(alerts[0], /\[money\]/); assert.doesNotMatch(alerts[0], /trading days/);
  } finally {
    acct(E.ext).current = ecfg;
    await db.q('UPDATE trade_accounts SET ext_cfg=$2, rules=$3, day_start_equity=$4, day_start_at=$5 WHERE id=$1', [D.taId, JSON.stringify(keep.d.ext_cfg), JSON.stringify(keep.d.rules), keep.d.day_start_equity, keep.d.day_start_at]);
    await db.q('UPDATE trade_accounts SET rules=$2, day_start_at=$3 WHERE id=$1', [E.taId, JSON.stringify(keep.e.rules), keep.e.day_start_at]);
    await db.q('DELETE FROM trade_fills WHERE id=$1', [dFill.id]);
    await db.q('UPDATE trade_days SET funding=$3, trades=$4 WHERE acct_id=$1 AND day=$2', [D.taId, dDay.day, dDay.funding, dDay.trades]);
    await db.q('UPDATE accounts SET balance=$2, days_traded=$3 WHERE id=$1', [E.fsId, keep.fe.balance, keep.fe.days_traded]);
  }
  assert.deepEqual((await RC.nightly()).diffs, [], 'clean again once put back');
});

test('v1: effectiveConfig is judged with its defaults; the engine sums and daily results are checked', async () => {
  const sent = { phase: 'challenge', makerFeeRate: '0.00015', dailyLossRate: '0.04', orderPolicy: { maxOpenOrders: 50 }, tradingProfile: { version: 'EVALUATION_V1', thinInstrumentIds: ['b', 'a'] } };
  const eff = Object.assign({}, sent, { drawdownType: 'STATIC', dailyLossAction: 'FAIL_ACCOUNT', fundingMode: 'VENUE', breachExecution: 'BOOK', rulesVersion: 1, microContractWeight: '1', payoutRules: null,
    schedule: { timezone: 'UTC', flatByMinute: null }, orderPolicy: { maxOpenOrders: 50, marketSlippageRate: '0.05' }, tradingProfile: { version: 'EVALUATION_V1', thinInstrumentIds: ['a', 'b'], thinMaxLeverage: 3 } });
  const keys = (e) => RC.effectiveDiffs(sent, e).map((x) => x.key);
  assert.deepEqual(keys(eff), []);
  assert.deepEqual(keys(Object.assign({}, eff, { dailyLossRate: '0.05', inactivityDays: 30, breachExecution: 'MARK', orderPolicy: { maxOpenOrders: 200 } })), ['breachExecution', 'dailyLossRate', 'inactivityDays', 'orderPolicy']);
  statsPatch.set(D.ext, { realizedPnl: '12345', netPnlWithFunding: '1', balanceAdjustments: '2', payoutDebits: '0', balanceChange: '7' });
  try {
    const rep = await RC.nightly();
    assert.deepEqual(of(rep, D), ['balanceChange money', 'daily.total money', 'realized money', 'stats.balanceChange money'], JSON.stringify(rep.diffs));
    assert.equal(rep.diffs.find((d) => d.field === 'realized').engine, 12345);
  } finally { statsPatch.clear(); }
});

test('parity: info alone is reported, not alerted; a minimum-days rule makes trading days a rule; money alerts once a day per set, Run Check Now included', async () => {
  alerts.length = 0;
  statsPatch.set(D.ext, { tradingDays: 7 });
  try {
    let rep = await RC.nightly();
    assert.deepEqual(of(rep, D), ['tradingDays info']); assert.equal(rep.ok, true); assert.equal(rep.diffCount, 1); assert.equal(alerts.length, 0);
    await db.q("UPDATE trade_accounts SET ext_cfg = ext_cfg || '{\"minTradingDays\": 3}'::jsonb WHERE id=$1", [D.taId]);
    rep = await RC.nightly();
    assert.deepEqual(of(rep, D), ['config.minTradingDays rule', 'tradingDays rule']); assert.equal(alerts.length, 1);
    await db.q("UPDATE trade_accounts SET ext_cfg = ext_cfg - 'minTradingDays' WHERE id=$1", [D.taId]);
    statsPatch.set(D.ext, { fees: '999' });
    rep = await RC.nightly(); assert.deepEqual(of(rep, D), ['fees money']); assert.equal(alerts.length, 2);
    rep = await RC.nightly(); assert.equal(alerts.length, 2, 'the same set is not alerted twice in a day');
    let r = await RC.runNow({ by: uid }); assert.equal(r.ran, true); assert.deepEqual(of(r.report, D), ['fees money']); assert.equal(alerts.length, 2);
    statsPatch.set(D.ext, { fees: '998' });
    r = await RC.runNow({ by: uid }); assert.equal(alerts.length, 3); assert.match(alerts[2], /Trading Engine check \(Run Check Now\): 1 difference/);
    assert.equal((await RC.report()).trigger, 'manual');
  } finally { statsPatch.clear(); await db.q("UPDATE trade_accounts SET ext_cfg = ext_cfg - 'minTradingDays' WHERE id=$1", [D.taId]); }
});

test('parity: an account that trades while it is being checked is "behind" (moved), not a difference', async () => {
  statsPatch.set(D.ext, { fees: '999', tradingDays: 9 });
  onStats = async (a) => { if (a.accountId === D.ext) { order(D, 'BUY', 0.01); await until(() => acct(D.ext).positions.size === 1, 2000, 'D moved'); } };
  try {
    const rep = await RC.nightly();
    assert.deepEqual(of(rep, D), [], JSON.stringify(rep.diffs));
    assert.deepEqual(rep.behind.map((b) => [b.ext, !!b.moved]), [[D.ext, true]]); assert.equal(rep.compared, 1);
  } finally { onStats = null; statsPatch.clear(); }
  order(D, 'SELL', 0.01); await until(() => acct(D.ext).positions.size === 0, 2000, 'D flat'); await mirror(D);
  assert.deepEqual((await RC.nightly()).diffs, []);
});

test('parity: an account that no longer trades here must be flat on the engine with equity = the closed balance', async () => {
  order(E, 'BUY', 0.01); await until(() => acct(E.ext).positions.size === 1, 2000, 'E position'); await mirror(E);
  await db.q("UPDATE trade_accounts SET status='breached' WHERE id=$1", [E.taId]);
  try {
    let rep = await RC.nightly();
    assert.ok(of(rep, E).includes('positions money'), JSON.stringify(of(rep, E)));
    assert.equal(rep.diffs.find((d) => d.ext === E.ext && d.field === 'positions').engine, 1);
    order(E, 'SELL', 0.01); await until(() => acct(E.ext).positions.size === 0, 2000, 'E flat'); await mirror(E);
    rep = await RC.nightly();
    assert.deepEqual(of(rep, E), ['status rule'], 'flat, equity = balance: only the status we set by hand');
  } finally { await db.q("UPDATE trade_accounts SET status='active' WHERE id=$1", [E.taId]); }
  assert.deepEqual((await RC.nightly()).diffs, []);
});

test('run lease: while a run holds it, Run Check Now is busy (last report back), nightly is skipped and the tick gives the day back; two at once: one runs', async () => {
  const Lm = require(path.join(ROOT, 'server', 'lease'));
  const last = await RC.report();
  const held = await Lm.acquire(RC.RUN_KEY, { staleSec: 60 });
  assert.ok(held);
  try {
    calls.length = 0;
    const r = await RC.runNow({ by: uid });
    assert.equal(r.ran, false); assert.equal(r.busy, true); assert.equal(r.report.at, last.at);
    assert.deepEqual(await RC.nightly(), { skipped: 'running elsewhere' });
    assert.equal(calls.length, 0, 'a refused run reads nothing');
    RC.configure({ nightlyHourUtc: 0 });
    const day = 'pte.reconcile.' + new Date().toISOString().slice(0, 10);
    await db.q('DELETE FROM auto_sent WHERE key=$1', [day]); await db.q('DELETE FROM kv WHERE k=$1', [RC.LEASE_KEY]);
    const t = await RC.tick();
    assert.deepEqual(t.nightly, { skipped: 'running elsewhere' });
    assert.equal(await db.one('SELECT 1 FROM auto_sent WHERE key=$1', [day]), null, 'the day is given back for the next tick');
  } finally { await held.release(); RC.configure({ nightlyHourUtc: 3 }); await db.q('DELETE FROM kv WHERE k=$1', [RC.LEASE_KEY]); }
  const both = await Promise.all([RC.runNow(), RC.runNow()]);
  assert.deepEqual(both.map((x) => x.ran).sort(), [false, true]);
  assert.equal(await db.one('SELECT 1 FROM kv WHERE k=$1', [RC.RUN_KEY]), null, 'given back after the run');
});

test('pace: nightly engine reads go at most nightlyRps a second', async () => {
  RC.configure({ nightlyRps: 20 });
  try {
    calls.length = 0;
    const r = await RC.runNow();
    assert.equal(r.ran, true);
    const bulk = calls.filter((c) => c.prio === 'bulk');
    assert.ok(bulk.length >= 8, 'reads: ' + bulk.length);
    // each read has its own 50 ms slot (a late timer can bring two reads closer, never more of them into a second)
    for (let i = 1; i < bulk.length; i++) assert.ok(bulk[i].t - bulk[0].t >= i * 50 - 30, `read ${i} at ${bulk[i].t - bulk[0].t} ms`);
  } finally { RC.configure({ nightlyRps: 1000 }); }
});

test('dayBaseFrom and sameCfg (pure)', () => {
  const ev = (type, data, seq) => ({ type, data, sequence: seq, tsUs: 1767000000000000 + seq });
  assert.deepEqual(RC._dayBaseFrom([ev('ACCOUNT_CREATED', { initialBalance: '25000' }, 1), ev('FILLED', { balanceAfter: '24990' }, 2), ev('BALANCE_ADJUSTED', { amount: '100', balanceAfter: '25090' }, 3)]).value, 25100);
  assert.equal(RC._dayBaseFrom([ev('DAY_ROLLED', { startOfDayEquity: '25050', startOfDayBalance: '25000' }, 9), ev('FUNDING_APPLIED', { amount: '-2' }, 10), ev('PAYOUT_APPROVED', { balanceAfter: '24498' }, 11)]).value, 25050 - 500);
  assert.equal(RC._dayBaseFrom([ev('FILLED', { balanceAfter: '1' }, 5)]), null);
  assert.equal(RC._sameCfg('0.030', '0.03'), true); assert.equal(RC._sameCfg(undefined, 'STATIC', 'STATIC'), true); assert.equal(RC._sameCfg(false, undefined), true);
  assert.equal(RC._sameCfg({ timezone: 'UTC', dayStartMinute: 0, weekdaysOnly: false }, { timezone: 'UTC' }), true);
  assert.equal(RC._sameCfg({ timezone: 'UTC' }, { timezone: 'America/New_York' }), false); assert.equal(RC._sameCfg(undefined, 30), false); assert.equal(RC._sameCfg('0.1', '0.10000001'), false);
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
