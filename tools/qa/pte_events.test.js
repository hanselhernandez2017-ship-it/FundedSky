#!/usr/bin/env node
// Tests for the Platform API v1 event types (server/pte/ingest.js "v1 event types", gap report row D) and the v1 webhook settings,
// end to end against the fake engine (tools/dev/pte-fake) started in this process: the fake signs and delivers webhooks over HTTP
// to the real receiver (server/pte/hook.js), which saves them in pte_inbox and kicks the real ingester.
//   - dayRolled: no DAY_ROLLED webhook before PUT /v1/webhook {dayRolled:true}, one per roll after; previousDay totals (v2) in the
//     day_closed outbox; a tally that differs is audited and alerted
//   - RULES_*, PERSONAL_LIMITS_*, FUNDING_SKIPPED, RISK_UPDATED, PAYOUT_PAID / PAYOUT_CANCELED, BALANCE_ADJUSTED of a payout
//   - unknown types (journal and sequence 0): passed over, logged once, never stuck
//   - duplicate delivery (one inbox row, one audit row), bad signature (400, nothing saved), rotation with overlap, a dead delivery
//     redriven by id after the receiver is fixed
//   - RISK_FLAG / DAILY_REPORT / PING (no published schema) read defensively
// Nothing reaches a real engine or a real person: the fake listens on 127.0.0.1, alerts are collected, the outbox is not drained.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/pte_events.test.js
//
// Runs only against a local database named fs or fs_<lane> (never production or Railway). Rows it makes are removed at the end.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) { test('pte v1 events (needs a local lane database)', { skip: 'set DATABASE_URL to a local fs_<lane> database' }, () => {}); return; }
delete process.env.PTE_BASE;

const ROOT = path.join(__dirname, '..', '..');
const express = require('express');
const db = require(path.join(ROOT, 'server', 'db'));
const client = require(path.join(ROOT, 'server', 'pte', 'client'));
const I = require(path.join(ROOT, 'server', 'pte', 'ingest'));
const HOOK = require(path.join(ROOT, 'server', 'pte', 'hook'));
const bridge = require(path.join(ROOT, 'server', 'trade', 'bridge'));
const FAKE = require(path.join(ROOT, 'tools', 'dev', 'pte-fake', 'server'));

const TAG = 'PTEV' + process.pid.toString(36).toUpperCase();
const PLATFORM = { role: 'platform', subject: 'fs-backend' };
let fake; let uid; let sample; let recv; let hookUrl; let A; const made = []; const alerts = []; const logs = []; const zeroIds = [];
const kvBefore = {}; const t0 = new Date();
const CONF = { secrets: [], tenantId: '' };
const calls = { rules: [], personal: [], payouts: [] };
const until = async (fn, ms = 6000, what = 'condition') => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await new Promise((r) => setTimeout(r, 30)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CFG = { phase: 'challenge-1', maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', dailyLossRate: '0.03', dailyLossAction: 'FAIL_ACCOUNT', maxDrawdownRate: '0.06', drawdownType: 'STATIC', profitTargetRate: '0.08', schedule: { timezone: 'UTC', dayStartMinute: 0 } };
const plat = (method, p, body, query) => client.call(method, p, { as: PLATFORM, body, query });
const fakePost = async (p, body) => { const r = await fetch(fake.url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, body: await r.json().catch(() => null) }; };
const acct = (ext) => fake.state.account(ext);
const lastSeq = (ext) => acct(ext).journal.length;
const row = (taId) => db.one('SELECT * FROM trade_accounts WHERE id=$1', [taId]);
const inbox = (type) => db.all('SELECT * FROM pte_inbox WHERE account_id=$1 AND type=$2 ORDER BY id', [A.ext, type]);
const audits = (action) => db.all('SELECT meta FROM audit WHERE action=$1 AND target=$2 ORDER BY id', [action, 'T' + A.taId]);
// The engine journal as the stream would bring it (the stream is off here; webhooks carry only their types)
const pull = () => I.catchUp(A.ext);
const caughtUp = () => until(async () => { await I.sweepInbox(); await pull(); return Number((await row(A.taId)).ext_seq) === lastSeq(A.ext); }, 6000, 'cursor = ' + lastSeq(A.ext));
const event = (type, data, extra) => fakePost('/_fake/event', Object.assign({ accountId: A.ext, type, data }, extra || {}));

async function makeAccount(n) {
  const fsId = TAG + '-' + n; const ext = 'fs-' + fsId;
  await db.q(`INSERT INTO accounts SELECT (jsonb_populate_record(NULL::accounts, to_jsonb(a) || jsonb_build_object('id', $1::text, 'user_id', $2::int, 'phase', 'active', 'parent_id', NULL, 'order_id', NULL,
    'balance', 25000, 'size', 25000, 'stage', 1, 'breached_at', NULL, 'passed_at', NULL, 'closed_at', NULL, 'breach_reason', NULL, 'comp', NULL, 'steps', '{}'::jsonb, 'days_traded', 0))).* FROM accounts a WHERE a.id=$3`, [fsId, uid, sample.fs]);
  const ta = await db.one(`INSERT INTO trade_accounts(user_id, kind, fs_account, status, start_balance, balance, rules, engine, ext_id, ext_seq)
    VALUES($1,'eval',$2,'provisioning',25000,25000,$3,'pte',$4,0) RETURNING *`, [uid, fsId, JSON.stringify(Object.assign({}, sample.rules, { start: 25000, lines: { max: 23500, target: 27000 }, dll: 750 })), ext]);
  made.push({ fsId, taId: ta.id, ext });
  fake.state.createAccount({ accountId: ext, traderId: 'u' + uid, initialBalance: '25000', config: CFG });
  return { fsId, ext, taId: ta.id };
}

test.before(async () => {
  fake = await FAKE.start({ port: 0, delayMs: 0, walkMs: 0 });
  client.setCredentials(async () => ({ gatewayUrl: fake.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  client.configure({ log: () => {} });
  const u = await db.one("SELECT id FROM users WHERE email='qa-trader1@example.test'");
  assert.ok(u, 'qa-trader1 exists in the lane database'); uid = u.id;
  sample = await db.one("SELECT a.id AS fs, t.rules FROM accounts a JOIN trade_accounts t ON t.fs_account=a.id WHERE a.kind='evaluation' AND t.kind='eval' ORDER BY a.created_at DESC LIMIT 1");
  assert.ok(sample, 'a perps evaluation to copy');
  for (const k of ['pte.webhook.ping', 'pte.daily_report']) kvBefore[k] = await db.one('SELECT v FROM kv WHERE k=$1', [k]);
  // the receiver as server/index.js mounts it (raw body before any JSON parser); secret and tenant from the fake, not a real one
  HOOK.conf = async () => CONF;
  const app = express();
  app.post('/api/hooks/pte', express.raw({ type: () => true, limit: '1mb' }), (req, res) => HOOK.hook(req, res).catch((e) => { res.status(500).json({ ok: false }); logs.push('hook error ' + e.message); }));
  recv = http.createServer(app); await new Promise((r) => recv.listen(0, '127.0.0.1', r));
  hookUrl = 'http://127.0.0.1:' + recv.address().port + '/api/hooks/pte';
  CONF.tenantId = fake.state.tenantId;
  I.configure({ alert: async (t) => { alerts.push(t); }, bridge: () => ({ mirror: bridge.mirror, kick: () => {} }), log: (s) => logs.push(s), warn: () => {}, gapWaitMs: 50,
    payouts: () => ({ onEvent: async (t, ta, ev) => { calls.payouts.push(ev.type); return null; } }) });
  I._evHooks.rules = () => ({ onEvent: async (t, ta, ev) => { assert.equal(typeof t.one, 'function', 'inside the transaction'); calls.rules.push([ta.id, ev.type]); } });
  I._evHooks.personal = () => ({ onEvent: async (t, ta, ev) => { calls.personal.push([ta.id, ev.type]); } });
  I._lead(true);
  A = await makeAccount(1);
  await pull();
  assert.equal((await row(A.taId)).status, 'active');
});

test.after(async () => {
  I._reset();
  for (const m of made) {
    await db.q('DELETE FROM pte_flags WHERE acct_id=$1', [m.taId]);
    await db.q('DELETE FROM trade_accounts WHERE id=$1', [m.taId]);
    await db.q('DELETE FROM audit WHERE target=$1 OR target=$2', ['T' + m.taId, m.fsId]);
    await db.q('DELETE FROM notifications WHERE user_id=$1 AND (title LIKE $2 OR body LIKE $2)', [uid, '%' + m.fsId + '%']);
    await db.q('DELETE FROM days WHERE account_id=$1', [m.fsId]);
    await db.q('DELETE FROM accounts WHERE id=$1', [m.fsId]);
    await db.q('DELETE FROM pte_inbox WHERE account_id=$1', [m.ext]);
  }
  if (zeroIds.length) await db.q('DELETE FROM pte_inbox WHERE event_id = ANY($1)', [zeroIds]);
  await db.q("DELETE FROM pte_flags WHERE flag_id LIKE $1", [TAG + '%']);
  await db.q("DELETE FROM webhook_log WHERE provider='pte' AND created_at >= $1", [t0]);
  for (const [k, r] of Object.entries(kvBefore)) { if (r) await db.q('UPDATE kv SET v=$2 WHERE k=$1', [k, JSON.stringify(r.v)]); else await db.q('DELETE FROM kv WHERE k=$1', [k]); }
  await db.q("DELETE FROM kv WHERE k=$1", [I.LEASE_KEY]);
  fake.stop(); recv.close();
  await db.end();
});

test('webhook settings: PUT without dayRolled keeps it off; no DAY_ROLLED webhook until dayRolled:true, then one per roll', async () => {
  const put = await plat('PUT', '/v1/webhook', { url: hookUrl });
  assert.equal(typeof put.data.secret, 'string'); CONF.secrets = [put.data.secret];
  assert.equal((await plat('GET', '/v1/webhook')).data.dayRolled, false, 'off at first');
  await assert.rejects(plat('PUT', '/v1/webhook', { url: hookUrl, extra: 1 }), (e) => e.status === 400, 'unknown field refused (additionalProperties false)');
  fake.state.rollDay(acct(A.ext));
  await sleep(300);
  assert.equal((await inbox('DAY_ROLLED')).length, 0, 'no daily reset webhook before the opt-in');
  await caughtUp();
  const again = await plat('PUT', '/v1/webhook', { url: hookUrl, dayRolled: true });
  assert.equal(again.data.secret, undefined, 'secret shown once');
  assert.equal((await plat('GET', '/v1/webhook')).data.dayRolled, true);
  await plat('PUT', '/v1/webhook', { url: hookUrl });
  assert.equal((await plat('GET', '/v1/webhook')).data.dayRolled, true, 'omitting it keeps the setting');
  fake.state.rollDay(acct(A.ext));
  await until(async () => (await inbox('DAY_ROLLED')).length === 1, 4000, 'DAY_ROLLED webhook');
  await until(async () => (await inbox('DAY_ROLLED'))[0].done_at, 4000, 'applied by the ingester from the webhook alone');
  assert.equal(Number((await row(A.taId)).ext_seq), lastSeq(A.ext));
});

test('DAY_ROLLED previousDay (v2): engine totals in day_closed; equal tallies are quiet; a different tally is audited and alerted', async () => {
  // trade, then roll: our tally (from FILLED) and the engine's previousDay agree
  fake.state.setMark('BTCUSDT-PERP', 65000);
  fake.state.placeOrder(acct(A.ext), { clientOrderId: 'evtest' + process.pid + 'a', instrumentId: 'BTCUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.1' });
  fake.state.setMark('BTCUSDT-PERP', 65200);
  fake.state.placeOrder(acct(A.ext), { clientOrderId: 'evtest' + process.pid + 'b', instrumentId: 'BTCUSDT-PERP', side: 'SELL', type: 'MARKET', qty: '0.1' });
  await until(() => acct(A.ext).positions.size === 0, 2000, 'flat');
  await pull();
  const day = await db.one('SELECT day FROM trade_days WHERE acct_id=$1 ORDER BY day DESC LIMIT 1', [A.taId]);
  fake.state.rollDay(acct(A.ext));
  await caughtUp();
  const ev = await db.one('SELECT data FROM trade_events WHERE key=$1', ['day_closed:' + A.taId + ':' + day.day]);
  assert.ok(ev.data.engine, 'engine totals present'); assert.equal(ev.data.engine.fills, 2); assert.equal(ev.data.engine.complete, true);
  assert.ok(Math.abs(ev.data.engine.realizedPnl - ev.data.realized) < 0.01 && Math.abs(ev.data.engine.fees - ev.data.fees) < 0.01, JSON.stringify(ev.data));
  assert.ok(ev.data.engine.balanceChange != null && ev.data.engine.payoutDebits === 0);
  assert.equal((await audits('trade.pte_day_mismatch')).length, 0);
  // our copy of today loses $5 of realized profit (a bug we must hear about): the next roll says so, the row is not rewritten
  fake.state.placeOrder(acct(A.ext), { clientOrderId: 'evtest' + process.pid + 'c', instrumentId: 'BTCUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.1' });
  fake.state.setMark('BTCUSDT-PERP', 65400);
  fake.state.placeOrder(acct(A.ext), { clientOrderId: 'evtest' + process.pid + 'd', instrumentId: 'BTCUSDT-PERP', side: 'SELL', type: 'MARKET', qty: '0.1' });
  await until(() => acct(A.ext).positions.size === 0, 2000, 'flat');
  await pull();
  const d2 = await db.one('UPDATE trade_days SET realized=realized-5 WHERE acct_id=$1 AND day=(SELECT max(day) FROM trade_days WHERE acct_id=$1) RETURNING day, realized', [A.taId]);
  const n0 = alerts.length;
  fake.state.rollDay(acct(A.ext));
  await caughtUp();
  const mm = await audits('trade.pte_day_mismatch');
  assert.equal(mm.length, 1); assert.ok(mm[0].meta.diffs.realized, JSON.stringify(mm[0].meta)); assert.ok(!mm[0].meta.diffs.fees);
  await until(() => alerts.length > n0, 2000, 'alert');
  assert.match(alerts[alerts.length - 1], /day totals differ/);
  assert.equal(Number((await db.one('SELECT realized FROM trade_days WHERE acct_id=$1 AND day=$2', [A.taId, d2.day])).realized), Number(d2.realized), 'our row is not rewritten');
});

test('RULES_*: audited with the changed keys, handed to the rules module inside the transaction; delivered by webhook too', async () => {
  const base = calls.rules.length;
  await event('RULES_SCHEDULED', { requestId: 'rq1', expectedVersion: 1, action: 'NEXT_DAY', actor: 'staff:1', reason: 'FundedSky staff action (staff:1)', rulesVersion: 1, effectiveUs: (Date.now() + 864e5) * 1000, automatic: false, byOperator: false, platformPaused: false, operatorPaused: false, config: Object.assign({}, CFG, { dailyLossRate: '0.04' }), previousConfig: CFG });
  await event('RULES_APPLIED', { requestId: 'rq1', expectedVersion: 1, action: 'NEXT_DAY', actor: 'staff:1', reason: 'x', rulesVersion: 2, automatic: true, byOperator: false, platformPaused: false, operatorPaused: false, config: Object.assign({}, CFG, { dailyLossRate: '0.04', schedule: { timezone: 'UTC', dayStartMinute: 60 } }), previousConfig: CFG });
  await event('RULES_CANCELLED', { requestId: 'rq2', scheduledRequestId: 'rq3', action: 'CANCEL_CHANGE', actor: 'fs-backend', reason: 'x', rulesVersion: 2, expectedVersion: 2, automatic: false, byOperator: false, platformPaused: false, operatorPaused: false });
  await event('RULES_REJECTED', { requestId: 'rq4', action: 'APPLY_NOW', actor: 'fs-backend', reason: 'x', rulesVersion: 2, expectedVersion: 1, code: 'VERSION_CONFLICT', detail: 'expected 1, is 2', automatic: false, byOperator: false, platformPaused: false, operatorPaused: false });
  await until(async () => (await inbox('RULES_REJECTED')).length === 1, 4000, 'RULES_* webhooks');
  await caughtUp();
  const a = await audits('trade.pte_rules');
  assert.deepEqual(a.map((x) => x.meta.type), ['RULES_SCHEDULED', 'RULES_APPLIED', 'RULES_CANCELLED', 'RULES_REJECTED']);
  assert.deepEqual(a[0].meta.changed, { dailyLossRate: ['0.03', '0.04'] });
  assert.match(a[0].meta.effectiveAt, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(a[1].meta.changed, { dailyLossRate: ['0.03', '0.04'], schedule: 'changed' });
  assert.equal(a[1].meta.rulesVersion, 2); assert.equal(a[1].meta.automatic, true);
  assert.equal(a[2].meta.scheduledRequestId, 'rq3');
  assert.equal(a[3].meta.code, 'VERSION_CONFLICT'); assert.equal(a[3].meta.changed, null);
  assert.ok(!JSON.stringify(a).includes('"config"'), 'never the whole config');
  assert.deepEqual(calls.rules.slice(base).map((c) => c[1]), ['RULES_SCHEDULED', 'RULES_APPLIED', 'RULES_CANCELLED', 'RULES_REJECTED']);
  assert.equal(calls.rules[base][0], A.taId);
  assert.equal((await row(A.taId)).status, 'active', 'a rules event never changes the status');
});

test('PERSONAL_LIMITS_*: audited with the snapshot, handed to the personal module', async () => {
  const lock = (Date.now() + 3600e3) * 1000;
  await event('PERSONAL_LIMITS_CHANGED', { requestId: 'pl1', actor: 'u' + uid, state: { version: 2, current: { dailyLossAmount: '300', maxTradesPerDay: 10 }, pending: { dailyLossAmount: null }, effectiveUs: (Date.now() + 864e5) * 1000 } });
  await event('PERSONAL_LIMITS_UPDATED', { state: { version: 2, current: { dailyLossAmount: '300', lockUntilUs: lock }, pauseReason: 'LOCK_ME_OUT', pausedUntilUs: lock, tradesToday: 3 } });
  await event('PERSONAL_LIMITS_REJECTED', { requestId: 'pl2', code: 'INVALID', detail: 'amount', state: { version: 2, current: {} } });
  await until(async () => (await inbox('PERSONAL_LIMITS_REJECTED')).length === 1, 4000, 'personal limit webhooks');
  await caughtUp();
  const a = await audits('trade.pte_personal');
  assert.deepEqual(a.map((x) => x.meta.type), ['PERSONAL_LIMITS_CHANGED', 'PERSONAL_LIMITS_UPDATED', 'PERSONAL_LIMITS_REJECTED']);
  assert.equal(a[0].meta.current.dailyLossAmount, 300); assert.equal(a[0].meta.current.maxTradesPerDay, 10); assert.equal(a[0].meta.pending.dailyLossAmount, null); assert.equal(a[0].meta.version, 2);
  assert.equal(a[1].meta.pauseReason, 'LOCK_ME_OUT'); assert.equal(a[1].meta.current.lockUntil, new Date(Math.floor(lock / 1000)).toISOString()); assert.equal(a[1].meta.tradesToday, 3);
  assert.equal(a[2].meta.code, 'INVALID');
  assert.deepEqual(calls.personal.slice(-3).map((c) => c[1]), ['PERSONAL_LIMITS_CHANGED', 'PERSONAL_LIMITS_UPDATED', 'PERSONAL_LIMITS_REJECTED']);
  assert.equal((await row(A.taId)).status, 'active');
});

test('FUNDING_SKIPPED: no balance change, audited with the hours; RISK_UPDATED: cursor only (lane A hook), no unknown-type note', async () => {
  const bal = Number((await row(A.taId)).balance);
  const h0 = Math.floor(Date.now() / 3600e3) * 3600e3;
  await event('FUNDING_SKIPPED', { instrumentId: 'BTCUSDT-PERP', fundingTsUs: (h0 - 2 * 3600e3) * 1000, throughTsUs: h0 * 1000, reason: 'SNAPSHOT_GAP' });
  await event('RISK_UPDATED', {}, { risk: { startOfDayBalance: '25000', startOfDayEquity: '25000', dailyLossBase: '25000', dailyLossLevel: '24250', maxLossLevel: '23500', peakEquity: '25100', peakClosedBalance: '25050', targetAmount: '27000', targetProgress: '0.02', trailingLocked: null, tradingDays: 2, tradingState: 'OPEN', reasons: [], resumeAtUs: null, asOfUs: Date.now() * 1000, sequence: lastSeq(A.ext) + 1, trackingSinceUs: 1, tradingDay: 20261231, historyComplete: true, rulesVersion: 2, startOfDayQuality: 'OBSERVED', targetBlockers: [] } });
  await pull();
  assert.equal(Number((await row(A.taId)).ext_seq), lastSeq(A.ext));
  assert.equal(Number((await row(A.taId)).balance), bal, 'nothing charged');
  const a = await audits('trade.pte_funding_skipped');
  assert.equal(a.length, 1); assert.equal(a[0].meta.hours, 3); assert.equal(a[0].meta.reason, 'SNAPSHOT_GAP'); assert.equal(a[0].meta.instrumentId, 'BTC-PERP');
  assert.ok(!I.status().unknownTypes.some((u) => u.type === 'RISK_UPDATED' || u.type === 'FUNDING_SKIPPED'));
  assert.equal(typeof I.onRiskUpdated, 'function');
});

test('BALANCE_ADJUSTED of a payout (fs-pay-<id>:back) is marked payout and reaches payouts.onEvent; a staff one is not marked', async () => {
  const n = calls.payouts.length;
  await plat('POST', '/v1/accounts/' + A.ext + '/balance-adjustments', { adjustmentId: 'fs-pay-424242:back', amount: '100', mode: 'COUNT_AS_PROFIT', reason: 'Payout credit back' });
  await plat('POST', '/v1/accounts/' + A.ext + '/balance-adjustments', { adjustmentId: 'fs-adj-' + process.pid, amount: '-20', mode: 'KEEP_LIMITS', reason: 'Staff correction' });
  await until(async () => (await inbox('BALANCE_ADJUSTED')).length === 2, 4000, 'adjustment webhooks');
  await caughtUp();
  const p = await db.one('SELECT data FROM trade_events WHERE key=$1', ['adjusted:pte:' + A.taId + ':fs-pay-424242:back']);
  assert.equal(p.data.payout, 424242); assert.equal(p.data.amount, 100);
  const s = await db.one('SELECT data FROM trade_events WHERE key=$1', ['adjusted:pte:' + A.taId + ':fs-adj-' + process.pid]);
  assert.equal(s.data.payout, undefined); assert.equal(s.data.amount, -20);
  assert.deepEqual(calls.payouts.slice(n), ['BALANCE_ADJUSTED', 'BALANCE_ADJUSTED']);
  assert.equal(Number((await row(A.taId)).balance), acct(A.ext).balance);
  assert.equal(I.payoutOfAdjustment('fs-pay-7'), 7); assert.equal(I.payoutOfAdjustment('fs-pay-0'), null); assert.equal(I.payoutOfAdjustment('fs-adj-7'), null); assert.equal(I.payoutOfAdjustment('fs-pay-7:back:x y'), null);
});

test('PAYOUT_PAID / PAYOUT_CANCELED (engine settlement profile we do not use): balance follows the debit, never a daily loss; audited; alerted', async () => {
  const before = await row(A.taId); const bal = Number(before.balance); const dse = Number(before.day_start_equity);
  const n0 = alerts.length;
  await event('PAYOUT_PAID', { payoutId: 'pay-x1', paymentId: 'p1', amount: '80', profit: '100', feeBackAmount: '0', balanceAfter: String(bal - 100), paidAtUs: Date.now() * 1000, payoutNumber: 1, termsVersion: 1, actor: 'fs-backend', nextEligibleAtUs: 1 });
  await event('PAYOUT_CANCELED', { payoutId: 'pay-x2', reason: 'test', reviewer: 'fs-backend' });
  await until(async () => (await inbox('PAYOUT_CANCELED')).length === 1, 4000, 'payout webhooks');
  await caughtUp();
  const after = await row(A.taId);
  assert.equal(Number(after.balance), bal - 100, 'our copy follows the engine debit');
  assert.equal(Number(after.day_start_equity), dse - 100, "today's start moves with it (not a daily loss)");
  const a = await audits('trade.pte_payout_unexpected');
  assert.deepEqual(a.map((x) => x.meta.type), ['PAYOUT_PAID', 'PAYOUT_CANCELED']);
  assert.equal(a[0].meta.balanceAfter, bal - 100); assert.equal(a[1].meta.balanceAfter, null);
  await until(() => alerts.length >= n0 + 2, 2000, 'two alerts');
  assert.match(alerts[n0], /PAYOUT_PAID for payout pay-x1/); assert.match(alerts[n0], /took \$100\.00 off/); assert.match(alerts[n0 + 1], /Nothing was deducted/);
  assert.equal(after.status, 'active');
});

test('unknown types: journal and sequence 0 are passed over, logged once per type, never stuck', async () => {
  const before = logs.filter((l) => /SOMETHING_NEW/.test(l)).length;
  await event('SOMETHING_NEW', { x: 1 });
  await event('SOMETHING_NEW', { x: 2 });
  await event('ORDER_ACCEPTED', { orderId: 'o-z', order: {} });
  await pull();
  assert.equal(Number((await row(A.taId)).ext_seq), lastSeq(A.ext));
  assert.equal(logs.filter((l) => /SOMETHING_NEW/.test(l)).length - before, 1, 'logged once');
  const u = I.status().unknownTypes.find((x) => x.type === 'SOMETHING_NEW');
  assert.equal(u.events, 2); assert.ok(!I.status().unknownTypes.some((x) => x.type === 'ORDER_ACCEPTED'), 'known types are quiet');
  // sequence 0: a platform item of a type we have never seen
  const h = await I.handleZero({ eventId: TAG + '-zero-new', tenantId: CONF.tenantId, accountId: '', sequence: 0, tsUs: Date.now() * 1000, type: 'BRAND_NEW_PLATFORM_ITEM', data: { a: [1, 2] } });
  assert.deepEqual(h, { done: true });
  assert.ok(I.status().unknownTypes.some((x) => x.type === 'BRAND_NEW_PLATFORM_ITEM' && x.where === 'sequence 0'));
  assert.deepEqual(await I.handleZero({ eventId: 'x', type: 42 }), { done: true, error: 'not an event' });
});

test('sequence-0 RULES_REJECTED / PERSONAL_LIMITS_REJECTED: audited once on our account; another account is passed over', async () => {
  const ev = { eventId: TAG + '-z-rules', tenantId: CONF.tenantId, accountId: A.ext, sequence: 0, tsUs: Date.now() * 1000, type: 'RULES_REJECTED', data: { requestId: 'rq9', code: 'POSITIONS_OPEN', action: 'APPLY_NOW', actor: 'fs-backend', reason: 'x', rulesVersion: 2, expectedVersion: 2, automatic: false, byOperator: false, platformPaused: false, operatorPaused: false } };
  const n = (await audits('trade.pte_rules')).length;
  assert.deepEqual(await I.handleZero(ev), { done: true });
  assert.deepEqual(await I.handleZero(ev), { done: true, repeat: true });
  I._reset(); I._lead(true);
  assert.deepEqual(await I.handleZero(ev), { done: true }, 'after a restart the audit row is still written once (by event id)');
  const a = await audits('trade.pte_rules');
  assert.equal(a.length, n + 1); assert.equal(a[a.length - 1].meta.code, 'POSITIONS_OPEN'); assert.equal(a[a.length - 1].meta.seq, 0);
  assert.deepEqual(await I.handleZero(Object.assign({}, ev, { eventId: TAG + '-z-other', accountId: 'fs-NOT-OURS-1' })), { done: true, error: 'account is not ours' });
  assert.deepEqual(await I.handleZero({ eventId: TAG + '-z-pl', accountId: A.ext, sequence: 0, type: 'PERSONAL_LIMITS_REJECTED', data: { code: 'INVALID', state: { version: 1, current: {} } } }), { done: true });
  assert.equal((await audits('trade.pte_personal')).filter((x) => x.meta.seq === 0).length, 1);
});

test('RISK_FLAG / DAILY_REPORT / PING (no published schema): read defensively', async () => {
  // flag nested under data.flag, accounts as objects, numeric id
  assert.deepEqual(await I.handleZero({ eventId: TAG + '-f1', sequence: 0, accountId: '', type: 'RISK_FLAG', data: { flag: { id: TAG + '-77', kind: 'martingale', accounts: [{ accountId: A.ext }] } } }), { done: true });
  const f = await db.one('SELECT * FROM pte_flags WHERE flag_id=$1', [TAG + '-77']);
  assert.equal(Number(f.acct_id), Number(A.taId)); assert.equal(f.kind, 'martingale');
  assert.equal((await I.handleZero({ eventId: TAG + '-f2', sequence: 0, type: 'RISK_FLAG', data: { detector: 'x', id: { nested: 1 } } })).error, 'flag without an id');
  assert.equal((await I.handleZero({ eventId: TAG + '-f3', sequence: 0, type: 'RISK_FLAG', data: 'not an object' })).error, 'flag without an id');
  // the fake's own flag (data.id number, accounts strings), from the journal-free platform path
  const fl = fake.state.addFlag({ detector: 'copy_trading', accounts: [A.ext] });
  await until(async () => db.one('SELECT 1 FROM pte_flags WHERE flag_id=$1', [String(fl.id)]).then((x) => x || I.sweepInbox().then(() => null)), 4000, 'flag by webhook');
  await db.q('DELETE FROM pte_flags WHERE flag_id=$1', [String(fl.id)]);
  // a very large daily report is kept as its keys
  const big = { reportUrl: 'https://engine.example/v1/reports/daily?from=2026-12-30', rows: 'x'.repeat(70000) };
  await I.handleZero({ eventId: TAG + '-dr', sequence: 0, type: 'DAILY_REPORT', data: big });
  const kv = (await db.one("SELECT v FROM kv WHERE k='pte.daily_report'")).v;
  assert.equal(kv.data.truncated, true); assert.equal(kv.data.reportUrl, big.reportUrl); assert.deepEqual(kv.data.keys, ['reportUrl', 'rows']);
  await I.handleZero({ eventId: TAG + '-dr2', sequence: 0, type: 'DAILY_REPORT', data: { activeAccounts: 3 } });
  assert.equal((await db.one("SELECT v FROM kv WHERE k='pte.daily_report'")).v.data.activeAccounts, 3);
  // PING from Send Test, signed by the fake, through the receiver
  const t = await plat('POST', '/v1/webhook/test'); zeroIds.push(t.data.eventId);
  await until(async () => { await I.sweepInbox(); const r = await db.one("SELECT v FROM kv WHERE k='pte.webhook.ping'"); return r && r.v.event === t.data.eventId; }, 4000, 'PING noted');
});

test('duplicate delivery: one inbox row and one audit row; a bad signature is 400 and saves nothing', async () => {
  await event('RULES_REJECTED', { requestId: 'dup1', action: 'APPLY_NOW', actor: 'fs-backend', reason: 'x', rulesVersion: 2, expectedVersion: 2, code: 'X', automatic: false, byOperator: false, platformPaused: false, operatorPaused: false });
  await until(async () => (await inbox('RULES_REJECTED')).length === 2, 4000, 'webhook');
  await caughtUp();
  const d = (await plat('GET', '/v1/webhook/deliveries', undefined, { limit: 5 })).data.find((x) => x.type === 'RULES_REJECTED');
  const n = (await audits('trade.pte_rules')).length;
  await fakePost('/_fake/webhook/replay', { id: d.id });
  await fakePost('/_fake/webhook/replay', { id: d.id });
  await sleep(300); await I.sweepInbox();
  assert.equal((await db.one('SELECT count(*)::int n FROM pte_inbox WHERE event_id=$1', [d.eventId])).n, 1);
  assert.equal((await audits('trade.pte_rules')).length, n, 'no second audit row');
  const repeat = await db.one("SELECT 1 FROM webhook_log WHERE provider='pte' AND event='repeat ignored' AND created_at >= $1 LIMIT 1", [t0]);
  assert.ok(repeat, 'the repeat was answered and logged');
  // a forged delivery: right shape, wrong key
  const body = JSON.stringify({ eventId: TAG + '-forged', tenantId: CONF.tenantId, accountId: A.ext, sequence: lastSeq(A.ext) + 1, tsUs: Date.now() * 1000, type: 'PAYOUT_PAID', data: { balanceAfter: '1' } });
  const ts = Math.floor(Date.now() / 1000);
  const sig = 't=' + ts + ',v1=' + crypto.createHmac('sha256', 'not-the-secret').update(ts + '.' + body).digest('hex');
  const r = await fetch(hookUrl, { method: 'POST', headers: { 'content-type': 'application/json', 'x-pte-signature': sig, 'x-pte-event-id': TAG + '-forged' }, body });
  assert.equal(r.status, 400);
  assert.equal(await db.one('SELECT 1 FROM pte_inbox WHERE event_id=$1', [TAG + '-forged']), null);
});

test('rotation with overlap: both signatures verify; overlap 0 with a stale secret goes dead, redrive by id after the fix delivers it once', async () => {
  const old = CONF.secrets[0];
  const rot = await plat('POST', '/v1/webhook/rotate-secret', { overlapHours: 1 });
  assert.ok(rot.data.previousSecretValidUntilMs > Date.now());
  // we still hold only the old secret: deliveries carry two v1 and the old one verifies
  await event('RULES_REJECTED', { requestId: 'rot1', action: 'APPLY_NOW', actor: 'fs-backend', reason: 'x', rulesVersion: 2, expectedVersion: 2, automatic: false, byOperator: false, platformPaused: false, operatorPaused: false });
  await until(async () => (await inbox('RULES_REJECTED')).length === 3, 4000, 'delivered during the overlap');
  CONF.secrets = [rot.data.secret];
  // overlap 0 and we keep the stale secret: refused (400) until dead
  await fakePost('/_fake/webhook', { maxAttempts: 2, retryMs: [50] });
  const rot2 = await plat('POST', '/v1/webhook/rotate-secret', { overlapHours: 0 });
  assert.equal(rot2.data.previousSecretValidUntilMs, null);
  await event('RULES_REJECTED', { requestId: 'rot2', action: 'APPLY_NOW', actor: 'fs-backend', reason: 'x', rulesVersion: 2, expectedVersion: 2, automatic: false, byOperator: false, platformPaused: false, operatorPaused: false });
  const dead = await until(async () => (await plat('GET', '/v1/webhook/deliveries', undefined, { status: 'dead' })).data.find((x) => x.type === 'RULES_REJECTED'), 4000, 'dead delivery');
  assert.match(dead.lastError, /400/);
  assert.equal((await inbox('RULES_REJECTED')).length, 3, 'nothing saved from a delivery that did not verify');
  CONF.secrets = [rot2.data.secret];
  const rd = await plat('POST', '/v1/webhook/deliveries/redrive', { id: dead.id });
  assert.equal(rd.data.requeued, 1);
  await until(async () => (await inbox('RULES_REJECTED')).length === 4, 4000, 'redriven delivery saved');
  await caughtUp();
  assert.equal((await plat('POST', '/v1/webhook/deliveries/redrive', { id: dead.id })).data.requeued, 0, 'only dead deliveries are requeued');
  assert.notEqual(old, rot2.data.secret);
  await fakePost('/_fake/webhook', { maxAttempts: 15, retryMs: [5000] });
});
