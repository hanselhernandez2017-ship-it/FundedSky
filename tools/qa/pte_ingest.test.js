#!/usr/bin/env node
// Tests for server/pte/ingest.js (Paper Trading Engine journal ingester, plan lane 10), against the fake engine (tools/dev/pte-fake)
// started in this process and a local lane database:
//   stream follow from the cursor (ACCOUNT_CREATED -> active, first day row, 'opened' outbox); fills mirrored once (duplicates from
//   a replay, REST and the inbox ignored); a gap in the stream filled over REST; a daily loss breach -> status breached, liquidation
//   fills, 'breached' outbox row, accounts.phase breached, and bridge.handle's notification; a pass -> 'passed' outbox and phase;
//   day roll -> day_closed; close-only -> paused / OPEN -> unpaused, a payout close-only stays quiet; close -> closed (+ 'close'
//   fills); webhook inbox sweep (journal row with a gap, sequence-0 RISK_FLAG with flag_id = engine id, unknown account waits);
//   subscribe refused (account not created yet) then retried; single runner through the lease; kick() off the runner does nothing.
// Nothing reaches a real engine or a real person: the fake listens on 127.0.0.1, the bridge's outbox drain is stubbed (rows are
// handled in a rolled-back transaction), alerts are collected.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/pte_ingest.test.js
//
// Runs only against a local database named fs or fs_<lane> (never production or Railway). Rows it makes are removed at the end.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) { test('pte ingest (needs a local lane database)', { skip: 'set DATABASE_URL to a local fs_<lane> database' }, () => {}); return; }
delete process.env.PTE_BASE;

const ROOT = path.join(__dirname, '..', '..');
const db = require(path.join(ROOT, 'server', 'db'));
const client = require(path.join(ROOT, 'server', 'pte', 'client'));
const I = require(path.join(ROOT, 'server', 'pte', 'ingest'));
const bridge = require(path.join(ROOT, 'server', 'trade', 'bridge'));
const LEASE = require(path.join(ROOT, 'server', 'lease'));
const FAKE = require(path.join(ROOT, 'tools', 'dev', 'pte-fake', 'server'));

const TAG = 'PTEQ' + process.pid.toString(36).toUpperCase();
let fake; let uid; let sample; const made = []; const alerts = []; const kicks = [];
const until = async (fn, ms = 4000, what = 'condition') => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await new Promise((r) => setTimeout(r, 25)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CFG = { phase: 'challenge-1', maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', dailyLossRate: '0.03', dailyLossAction: 'FAIL_ACCOUNT', maxDrawdownRate: '0.06', drawdownType: 'STATIC', profitTargetRate: '0.08', schedule: { timezone: 'UTC', dayStartMinute: 0 } };

// A FundedSky evaluation account + its trade account on engine 'pte' (status provisioning, cursor 0); created on the fake unless o.noEngine
async function makeAccount(n, o = {}) {
  const fsId = TAG + '-' + n; const ext = 'fs-' + fsId;
  await db.q(`INSERT INTO accounts SELECT (jsonb_populate_record(NULL::accounts, to_jsonb(a) || jsonb_build_object('id', $1::text, 'user_id', $2::int, 'phase', 'active', 'parent_id', NULL, 'order_id', NULL,
    'balance', 25000, 'size', 25000, 'stage', 1, 'breached_at', NULL, 'passed_at', NULL, 'closed_at', NULL, 'breach_reason', NULL, 'comp', NULL, 'steps', '{}'::jsonb, 'days_traded', 0))).* FROM accounts a WHERE a.id=$3`, [fsId, uid, sample.fs]);
  const ta = await db.one(`INSERT INTO trade_accounts(user_id, kind, fs_account, status, start_balance, balance, rules, engine, ext_id, ext_seq)
    VALUES($1,'eval',$2,'provisioning',25000,25000,$3,'pte',$4,0) RETURNING *`, [uid, fsId, JSON.stringify(Object.assign({}, sample.rules, { start: 25000, lines: { max: 23500, target: 27000 }, dll: 750 })), ext]);
  made.push({ fsId, taId: ta.id, ext });
  if (!o.noEngine) fake.state.createAccount({ accountId: ext, traderId: 'u' + uid, initialBalance: '25000', config: CFG });
  return { fsId, ext, taId: ta.id };
}
const acct = (ext) => fake.state.account(ext);
const lastSeq = (ext) => acct(ext).journal.length;
const row = (taId) => db.one('SELECT * FROM trade_accounts WHERE id=$1', [taId]);
const caughtUp = (a) => until(async () => Number((await row(a.taId)).ext_seq) === lastSeq(a.ext), 5000, a.ext + ' cursor = ' + lastSeq(a.ext));
let cidN = 0;
const order = (a, side, qty, extra = {}) => fake.state.placeOrder(acct(a.ext), Object.assign({ clientOrderId: 'testcid' + process.pid + 'x' + (++cidN), instrumentId: 'BTCUSDT-PERP', side, type: 'MARKET', qty: String(qty) }, extra));
const mark = (price) => fake.state.setMark('BTCUSDT-PERP', price);

test.before(async () => {
  fake = await FAKE.start({ port: 0, delayMs: 0, walkMs: 0 });
  client.setCredentials(async () => ({ gatewayUrl: fake.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  client.configure({ log: () => {} });
  const u = await db.one("SELECT id FROM users WHERE email='qa-trader1@example.test'");
  assert.ok(u, 'qa-trader1 exists in the lane database');
  uid = u.id;
  const s = await db.one("SELECT a.id AS fs, t.rules FROM accounts a JOIN trade_accounts t ON t.fs_account=a.id WHERE a.kind='evaluation' AND t.kind='eval' ORDER BY a.created_at DESC LIMIT 1");
  assert.ok(s, 'a perps evaluation to copy');
  sample = s;
  I.configure({ alert: async (t) => { alerts.push(t); }, bridge: () => ({ mirror: bridge.mirror, kick: () => { kicks.push(1); } }), log: () => {}, warn: () => {}, gapWaitMs: 150, leaseEveryMs: 3600e3, followEveryMs: 3600e3, sweepEveryMs: 3600e3, refusedBaseMs: 60e3 });
  await db.q("DELETE FROM kv WHERE k=$1", [I.LEASE_KEY]);
});

test.after(async () => {
  await I.stop();
  I._reset();
  for (const m of made) {
    await db.q('DELETE FROM pte_flags WHERE acct_id=$1', [m.taId]);
    await db.q('DELETE FROM trade_accounts WHERE id=$1', [m.taId]);
    await db.q("DELETE FROM audit WHERE target=$1 OR target=$2", ['T' + m.taId, m.fsId]);
    await db.q("DELETE FROM notifications WHERE user_id=$1 AND (title LIKE $2 OR body LIKE $2)", [uid, '%' + m.fsId + '%']);
    await db.q('DELETE FROM days WHERE account_id=$1', [m.fsId]);
    await db.q('DELETE FROM accounts WHERE id=$1', [m.fsId]);
  }
  await db.q("DELETE FROM pte_inbox WHERE event_id LIKE $1", [TAG + '%']);
  await db.q("DELETE FROM pte_flags WHERE flag_id LIKE $1", [TAG + '%']);
  await db.q("DELETE FROM kv WHERE k=$1", [I.LEASE_KEY]);
  fake.stop();
  await db.end();
});

let A; // the account followed by the stream through most tests

test('runner takes the lease, follows from the cursor: ACCOUNT_CREATED -> active, first day, opened outbox; a second runner is refused', async () => {
  A = await makeAccount(1);
  I.start();
  await I._tick();
  assert.equal(I.status().leader, true);
  assert.equal(await LEASE.acquire(I.LEASE_KEY, { staleSec: 60 }), null, 'one runner at a time');
  await caughtUp(A);
  const ta = await row(A.taId);
  assert.equal(ta.status, 'active'); assert.equal(ta.ext_status, 'ACTIVE'); assert.equal(Number(ta.day_start_equity), 25000);
  assert.equal((await db.all('SELECT * FROM trade_days WHERE acct_id=$1', [A.taId])).length, 1);
  const ev = await db.one("SELECT * FROM trade_events WHERE acct_id=$1 AND kind='opened'", [A.taId]);
  assert.equal(ev.key, 'opened:' + A.fsId); assert.equal(ev.data.source, 'pte');
});

test('fills mirrored in order with balance and day totals; tp/sl legs named; duplicates from replay, REST and apply are ignored', async () => {
  order(A, 'BUY', 0.1, { bracket: { takeProfitPrice: '66000', stopLossPrice: '60000' } });
  await until(() => acct(A.ext).positions.size === 1, 2000, 'position');
  mark(66100);
  await until(() => acct(A.ext).positions.size === 0, 2000, 'tp fill');
  await caughtUp(A);
  const fills = await db.all('SELECT * FROM trade_fills WHERE acct_id=$1 ORDER BY ext_seq', [A.taId]);
  assert.equal(fills.length, 2);
  assert.deepEqual(fills.map((f) => f.kind), ['trade', 'tp']);
  assert.equal(fills[0].market, 'BTC-PERP'); assert.equal(fills[0].side, 'buy'); assert.equal(Number(fills[0].pos_before), 0);
  assert.equal(Number(fills[1].pos_before), 0.1); assert.ok(Number(fills[1].entry_before) > 0, 'entry before the closing fill');
  const ta = await row(A.taId);
  assert.equal(Number(ta.balance), acct(A.ext).balance);
  const day = await db.one('SELECT * FROM trade_days WHERE acct_id=$1 ORDER BY day DESC LIMIT 1', [A.taId]);
  assert.equal(day.trades, 2); assert.ok(Number(day.realized) > 0); assert.ok(Number(day.fees) > 0);
  const fs = await db.one('SELECT balance FROM accounts WHERE id=$1', [A.fsId]);
  assert.equal(Number(fs.balance), Math.round(acct(A.ext).balance * 100) / 100, 'bridge.mirror copied the balance');
  // the whole journal again, three ways
  const again = await I.apply(A.ext, acct(A.ext).journal);
  assert.equal(again.applied, 0);
  assert.equal((await I.catchUp(A.ext)).applied, 0);
  I._onStreamEvent(acct(A.ext).journal[3]); await sleep(100);
  assert.equal((await db.one('SELECT count(*)::int n FROM trade_fills WHERE acct_id=$1', [A.taId])).n, 2);
});

test('a gap in the stream (engine skipped events) is filled from REST after a short wait', async () => {
  fake.stream.skip(A.ext, 2);
  order(A, 'BUY', 0.01); await sleep(30);
  order(A, 'SELL', 0.01);
  await until(() => acct(A.ext).positions.size === 0 && lastSeq(A.ext) >= 10, 2000, 'orders done');
  await caughtUp(A);
  assert.equal((await db.one('SELECT count(*)::int n FROM trade_fills WHERE acct_id=$1', [A.taId])).n, 4);
  assert.equal(Number((await row(A.taId)).balance), acct(A.ext).balance);
});

test('day roll closes the day (day_closed outbox) and opens the next at max(balance, equity)', async () => {
  const before = await db.one('SELECT day FROM trade_days WHERE acct_id=$1 ORDER BY day DESC LIMIT 1', [A.taId]);
  fake.state.rollDay(acct(A.ext));
  await caughtUp(A);
  const days = await db.all('SELECT * FROM trade_days WHERE acct_id=$1 ORDER BY day', [A.taId]);
  assert.equal(days.length, 2);
  assert.equal(days[0].day, before.day); assert.ok(days[0].end_equity != null);
  assert.equal(Number(days[1].start_equity), acct(A.ext).balance);
  const ev = await db.one("SELECT * FROM trade_events WHERE acct_id=$1 AND kind='day_closed'", [A.taId]);
  assert.equal(ev.key, 'day_closed:' + A.taId + ':' + before.day); assert.equal(ev.data.next.day, days[1].day);
  assert.equal(Number((await row(A.taId)).day_start_equity), Number(days[1].start_equity));
});

test('close-only from staff -> paused (+ outbox); a payout close-only is quiet; OPEN -> unpaused', async () => {
  await db.q("INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,'pte.account.trading',$1,$2)", [A.fsId, JSON.stringify({ mode: 'CLOSE_ONLY', reason: 'Checking a copy-trading alert', public: 'Paused by FundedSky' })]);
  fake.state.setTrading(acct(A.ext), { mode: 'CLOSE_ONLY', reason: 'FundedSky staff action (staff:1)' });
  await caughtUp(A);
  let ta = await row(A.taId);
  assert.equal(ta.status, 'paused');
  const p = await db.one("SELECT * FROM trade_events WHERE acct_id=$1 AND kind='paused'", [A.taId]);
  assert.equal(p.data.reason, 'Paused by FundedSky', 'the neutral wording (meta.public), never the typed staff reason or the engine text with the staff id');
  assert.equal(ta.closed_reason, 'Paused by FundedSky');
  fake.state.setTrading(acct(A.ext), { mode: 'OPEN', reason: 'FundedSky staff action (staff:1)' });
  await caughtUp(A);
  ta = await row(A.taId);
  assert.equal(ta.status, 'active');
  assert.ok(await db.one("SELECT 1 FROM trade_events WHERE acct_id=$1 AND kind='unpaused'", [A.taId]));
  fake.state.setTrading(acct(A.ext), { mode: 'CLOSE_ONLY', reason: 'Payout fs-pay-1 waiting to be paid' });
  await caughtUp(A);
  assert.equal((await row(A.taId)).status, 'active');
  assert.equal((await row(A.taId)).closed_reason, 'Payout fs-pay-1 waiting to be paid', 'the engine reason, for payouts.reopen');
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_events WHERE acct_id=$1 AND kind='paused'", [A.taId])).n, 1);
  fake.state.setTrading(acct(A.ext), { mode: 'OPEN', reason: 'Payout fs-pay-1 paid' });
  await caughtUp(A);
  assert.equal((await db.one("SELECT count(*)::int n FROM trade_events WHERE acct_id=$1 AND kind='unpaused'", [A.taId])).n, 1);
  assert.equal((await row(A.taId)).closed_reason, null);
});

test('daily loss breach: status breached, liquidation fill, breached outbox with our sentence, accounts.phase breached, bridge notifies', async () => {
  mark(65000);
  order(A, 'BUY', 1);
  await until(() => acct(A.ext).positions.size === 1, 2000, 'position');
  mark(63800);
  await until(() => acct(A.ext).status === 'FAILED', 2000, 'engine breach');
  await caughtUp(A);
  const ta = await row(A.taId);
  assert.equal(ta.status, 'breached'); assert.equal(ta.ext_status, 'FAILED');
  assert.match(ta.closed_reason, /^Daily loss limit: equity fell to \$[\d,.]+, below today's line of \$[\d,.]+$/);
  const last = await db.one('SELECT * FROM trade_fills WHERE acct_id=$1 ORDER BY ext_seq DESC LIMIT 1', [A.taId]);
  assert.equal(last.kind, 'liquidation');
  const ev = await db.one("SELECT * FROM trade_events WHERE acct_id=$1 AND kind='breached'", [A.taId]);
  assert.equal(ev.data.rule, 'dll'); assert.equal(ev.data.engineRule, 'DAILY_LOSS'); assert.ok(ev.data.line > 0 && ev.data.equity > 0);
  assert.equal(ev.data.balance, acct(A.ext).balance, 'final balance after the positions were closed');
  const fs = await db.one('SELECT phase, breach_reason, days_traded FROM accounts WHERE id=$1', [A.fsId]);
  assert.equal(fs.phase, 'breached'); assert.equal(fs.breach_reason, ta.closed_reason);
  assert.equal(fs.days_traded, (await db.one('SELECT count(*)::int n FROM trade_days WHERE acct_id=$1 AND trades > 0', [A.taId])).n, 'every day with a fill counts, the breach day included'); assert.ok(fs.days_traded >= 1);
  // bridge.handle (the outbox worker's delivery) inside a transaction that is rolled back: no email or hook is sent from a test
  let note = null;
  await db.tx(async (c) => { const after = []; await bridge.handle(c, ev, after); note = await c.one('SELECT title, body FROM notifications WHERE user_id=$1 AND title=$2', [uid, A.fsId + ' breached']); throw Object.assign(new Error('rollback'), { rollback: true }); }).catch((e) => { if (!e.rollback) throw e; });
  assert.ok(note && note.body.startsWith('Daily loss limit'), 'the breach notification is built from the mirrored row');
  assert.ok(kicks.length > 0, 'outbox kicked after commit');
});

test('pass: flat at the target -> passed outbox, accounts.phase passed', async () => {
  const B = await makeAccount(2);
  await I._followAll();
  await caughtUp(B);
  mark(65000);
  order(B, 'BUY', 1);
  await until(() => acct(B.ext).positions.size === 1, 2000, 'position');
  mark(67500);
  order(B, 'SELL', 1, { reduceOnly: true });
  await until(() => acct(B.ext).status === 'PASSED', 2000, 'engine pass');
  await caughtUp(B);
  const ta = await row(B.taId);
  assert.equal(ta.status, 'passed'); assert.equal(ta.ext_status, 'PASSED');
  const ev = await db.one("SELECT * FROM trade_events WHERE acct_id=$1 AND kind='passed'", [B.taId]);
  assert.equal(ev.data.target, 27000); assert.equal(ev.data.balance, acct(B.ext).balance);
  assert.equal((await db.one('SELECT phase FROM accounts WHERE id=$1', [B.fsId])).phase, 'passed');
});

test('close: status closed + outbox; positions flattened after the close are close fills', async () => {
  const C = await makeAccount(3);
  await I._followAll();
  await caughtUp(C);
  mark(65000);
  order(C, 'BUY', 0.1);
  await until(() => acct(C.ext).positions.size === 1, 2000, 'position');
  await db.q("INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,'pte.account.close',$1,$2)", [C.fsId, JSON.stringify({ reason: 'Duplicate account', public: 'Closed by FundedSky after a risk review' })]);
  fake.state.closeAccount(acct(C.ext), { reason: 'FundedSky staff action (staff:1)' });
  await caughtUp(C);
  const ta = await row(C.taId);
  assert.equal(ta.status, 'closed'); assert.equal(ta.ext_status, 'CLOSED'); assert.equal(ta.closed_reason, 'Closed by FundedSky after a risk review', 'never the typed staff reason');
  assert.equal((await db.one('SELECT kind FROM trade_fills WHERE acct_id=$1 ORDER BY ext_seq DESC LIMIT 1', [C.taId])).kind, 'close');
  const ev = await db.one("SELECT * FROM trade_events WHERE acct_id=$1 AND kind='closed'", [C.taId]);
  assert.equal(ev.data.reason, 'Closed by FundedSky after a risk review');
  const bell = await db.one('SELECT title, body FROM notifications WHERE user_id=$1 AND body LIKE $2 ORDER BY id DESC LIMIT 1', [uid, '%Duplicate%']).catch(() => null);
  assert.equal(bell, null, 'the typed staff reason never reaches the trader'); assert.equal(ev.data.balance, acct(C.ext).balance);
  assert.equal((await db.one('SELECT phase FROM accounts WHERE id=$1', [C.fsId])).phase, 'closed');
});

test('subscribe refused (engine has no such account yet) -> retried over REST, then followed', async () => {
  const D = await makeAccount(4, { noEngine: true });
  await I._followAll();
  await until(() => I._refused.has(D.ext), 3000, 'refusal recorded');
  fake.state.createAccount({ accountId: D.ext, traderId: 'u' + uid, initialBalance: '25000', config: CFG });
  I._refused.get(D.ext).nextAt = 0;
  await I._retryRefused();
  assert.equal(I._refused.has(D.ext), false);
  await caughtUp(D);
  assert.equal((await row(D.taId)).status, 'active');
  order(D, 'BUY', 0.01);
  await until(() => acct(D.ext).positions.size === 1, 2000, "order");
  await caughtUp(D);
  assert.equal((await db.one('SELECT count(*)::int n FROM trade_fills WHERE acct_id=$1', [D.taId])).n, 1, 'live events arrive after the resubscribe');
});

test('a refusal for an account not on the engine yet is retried within seconds; other refusals wait longer', () => {
  assert.deepEqual([0, 1, 2, 3].map((n) => I._refusedWait('NOT_FOUND', n)), [1000, 2000, 5000, 10000]);
  assert.equal(I._refusedWait('NOT_FOUND', 4), 60e3);
  assert.equal(I._refusedWait('RATE_LIMITED', 0), 60e3);
});

test('followNow (provisioning done): followed at once, an earlier refusal dropped, without waiting for followAll', async () => {
  const E = await makeAccount(90);
  assert.equal(I._followed.has(E.ext), false);
  I._refused.set(E.ext, { n: 1, nextAt: Date.now() + 1e9, code: 'NOT_FOUND' });
  await I._followNow(E.ext);
  assert.equal(I._followed.has(E.ext), true); assert.equal(I._refused.has(E.ext), false);
  await until(async () => Number((await db.one('SELECT ext_seq FROM trade_accounts WHERE id=$1', [E.taId])).ext_seq) >= 1, 5000, 'its journal applied from the stream');
});

test('webhook inbox: journal row past a gap applied via REST and marked done; repeat row done; RISK_FLAG stored by engine id; unknown account waits; kick off the runner does nothing', async () => {
  await I.stop();
  const E = await makeAccount(5);
  order(E, 'BUY', 0.01);
  await until(() => acct(E.ext).positions.size === 1, 2000, "order");
  const j = acct(E.ext).journal; const lastEv = j[j.length - 1];
  const ins = (id, ev) => db.q('INSERT INTO pte_inbox(event_id, type, account_id, seq, body) VALUES($1,$2,$3,$4,$5)', [id, ev.type, ev.accountId || '', ev.sequence, JSON.stringify(ev)]);
  await ins(TAG + '-last', lastEv);
  // not the runner: kick does nothing, the row waits
  I.kick({ eventId: TAG + '-last', accountId: E.ext, sequence: lastEv.sequence, type: lastEv.type });
  await sleep(100);
  assert.equal((await db.one('SELECT done_at FROM pte_inbox WHERE event_id=$1', [TAG + '-last'])).done_at, null);
  assert.equal(Number((await row(E.taId)).ext_seq), 0);
  I._lead(true);
  await I.kick({ eventId: TAG + '-last', accountId: E.ext, sequence: lastEv.sequence, type: lastEv.type });
  assert.ok((await db.one('SELECT done_at FROM pte_inbox WHERE event_id=$1', [TAG + '-last'])).done_at, 'done once the cursor covers it');
  assert.equal(Number((await row(E.taId)).ext_seq), lastEv.sequence);
  assert.equal((await row(E.taId)).status, 'active');
  // the sweep below must be a new one: a sweep already going (the runner of test 1 sweeps once its follow-all ends) would be
  // returned as is, having read the table before these rows
  await I.sweepInbox();
  await ins(TAG + '-old', j[0]);
  const f = fake.state.addFlag({ accounts: [E.ext], detector: 'copy_trading' });
  await ins(TAG + '-flag', { eventId: TAG + '-flag', tenantId: 'fake-tenant', accountId: E.ext, sequence: 0, type: 'RISK_FLAG', data: { id: f.id, detector: 'copy_trading', accounts: [E.ext] } });
  await ins(TAG + '-ping', { eventId: TAG + '-ping', tenantId: 'fake-tenant', accountId: '', sequence: 0, type: 'PING', data: {} });
  await ins(TAG + '-nobody', { eventId: TAG + '-nobody', tenantId: 'fake-tenant', accountId: 'fs-NOBODY-' + TAG, sequence: 3, type: 'FILLED', data: {} });
  await I.sweepInbox();
  const rows = Object.fromEntries((await db.all('SELECT event_id, done_at, tries, error FROM pte_inbox WHERE event_id LIKE $1', [TAG + '%'])).map((r) => [r.event_id.slice(TAG.length + 1), r]));
  assert.ok(rows.old.done_at && !rows.old.error, 'already covered by the cursor');
  assert.ok(rows.flag.done_at && rows.ping.done_at, JSON.stringify(rows));
  assert.equal(rows.nobody.done_at, null); assert.equal(rows.nobody.tries, 1); assert.equal(rows.nobody.error, 'unknown account');
  const flag = await db.one('SELECT * FROM pte_flags WHERE flag_id=$1', [String(f.id)]);
  assert.ok(flag, 'flag_id is the engine id as text');
  assert.equal(flag.acct_id, E.taId); assert.equal(flag.kind, 'copy_trading');
  await db.q('DELETE FROM pte_flags WHERE flag_id=$1', [String(f.id)]);
  I._lead(false);
});

test('inbox: a general TRADING_MODE_SET with no tenant is a platform restriction; one naming an account that is not ours changes nothing', async () => {
  const kvBefore = await db.one("SELECT v FROM kv WHERE k='pte.trading'");
  const E = await makeAccount(70, { noEngine: true });
  const ins = (id, ev) => db.q('INSERT INTO pte_inbox(event_id, type, account_id, seq, body) VALUES($1,$2,$3,$4,$5)', [id, ev.type, ev.accountId || '', ev.sequence, JSON.stringify(ev)]);
  const inst = 'QA' + TAG + '-PERP'; const tsUs = Date.now() * 1000;
  try {
    // as production sent them (Dec 28): sequence 0, empty accountId, no tenantId at all
    await ins(TAG + '-gen', { eventId: TAG + '-gen', accountId: '', sequence: 0, tsUs, type: 'TRADING_MODE_SET', data: { mode: 'TRADING_CLOSE_ONLY', instrumentId: inst, automatic: true, reason: 'anomaly' } });
    await ins(TAG + '-other', { eventId: TAG + '-other', accountId: 'fs-NOTOURS-' + TAG, sequence: 0, tsUs, type: 'TRADING_MODE_SET', data: { mode: 'TRADING_HALT', instrumentId: inst + 'X' } });
    await ins(TAG + '-mine', { eventId: TAG + '-mine', accountId: E.ext, sequence: 0, tsUs, type: 'TRADING_MODE_SET', data: { mode: 'TRADING_FLATTEN', instrumentId: inst + 'Y' } });
    const before = await row(E.taId);
    await I.sweepInbox();
    const rows = Object.fromEntries((await db.all('SELECT event_id, done_at, error FROM pte_inbox WHERE event_id = ANY($1)', [[TAG + '-gen', TAG + '-other', TAG + '-mine']])).map((r) => [r.event_id.slice(TAG.length + 1), r]));
    assert.ok(rows.gen.done_at && !rows.gen.error, 'general item handled');
    assert.ok(rows.other.done_at); assert.equal(rows.other.error, 'account is not ours');
    assert.ok(rows.mine.done_at && !rows.mine.error);
    const kv = (await db.one("SELECT v FROM kv WHERE k='pte.trading'")).v;
    assert.equal(kv[inst].mode, 'CLOSE_ONLY'); assert.equal(kv[inst].automatic, true);
    assert.ok(!(inst + 'X' in kv), 'another platform\'s account never becomes a platform restriction');
    assert.ok(!(inst + 'Y' in kv), 'an account item is not a platform restriction');
    const after = await row(E.taId);
    assert.equal(after.status, before.status); assert.equal(String(after.ext_seq), String(before.ext_seq));
    const a = await db.one("SELECT meta FROM audit WHERE action='pte.trading_mode' AND meta->>'instrumentId'=$1 ORDER BY id DESC LIMIT 1", [inst + 'Y']);
    assert.equal(a.meta.scope, 'account'); assert.equal(a.meta.account, E.taId);
    assert.equal(await db.one("SELECT 1 FROM audit WHERE action='pte.trading_mode' AND meta->>'instrumentId'=$1", [inst + 'X']), null);
  } finally {
    if (kvBefore) await db.q("UPDATE kv SET v=$1 WHERE k='pte.trading'", [JSON.stringify(kvBefore.v)]); else await db.q("DELETE FROM kv WHERE k='pte.trading'");
  }
});

test('a batch that fails rolls back whole and is retried; the cursor never moves past an unapplied event', async () => {
  const F = await makeAccount(6);
  I._lead(true);
  let boom = true;
  I.configure({ bridge: () => ({ mirror: async (...a) => { if (boom) throw new Error('mirror down'); return bridge.mirror(...a); }, kick: () => {} }), failBaseMs: 50 });
  await assert.rejects(I.apply(F.ext, acct(F.ext).journal), /mirror down/);
  const r0 = await row(F.taId);
  assert.equal(Number(r0.ext_seq), 0); assert.equal(r0.status, 'provisioning');
  assert.equal((await db.one('SELECT count(*)::int n FROM trade_days WHERE acct_id=$1', [F.taId])).n, 0, 'nothing half-written');
  boom = false;
  for (const e of acct(F.ext).journal) I.push(e);
  await caughtUp(F);
  assert.equal((await row(F.taId)).status, 'active');
  I.configure({ bridge: () => ({ mirror: bridge.mirror, kick: () => {} }) });
  I._lead(false);
});

test('PAYOUT_* go to payouts.onEvent inside the transaction; ext_status follows; an approval moves the balance and today\'s start, never a daily loss', async () => {
  const G = await makeAccount(7, { noEngine: true });
  I._lead(true);
  const seen = []; let fail = false;
  I.configure({ payouts: () => ({ onEvent: async (t, ta, ev) => { seen.push([ev.type, ta.id]); await t.q("INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,'test.pte_payout',$1,'{}')", ['T' + ta.id]); if (fail) throw new Error('payouts refused'); return { moved: true }; } }) });
  const ev = (sequence, type, data) => ({ eventId: TAG + '-g' + sequence, tenantId: 'fake-tenant', accountId: G.ext, sequence, tsUs: Date.now() * 1000, type, data });
  await I.apply(G.ext, [ev(1, 'ACCOUNT_CREATED', { initialBalance: '25000' }), ev(2, 'PAYOUT_REQUESTED', { payoutId: 'fs-pay-999999', amount: '500', profit: '500' })]);
  assert.equal((await row(G.taId)).ext_status, 'PAYOUT_REVIEW');
  fail = true;
  await assert.rejects(I.apply(G.ext, [ev(3, 'PAYOUT_APPROVED', { payoutId: 'fs-pay-999999', amount: '500', balanceAfter: '24500' })]), /payouts refused/);
  assert.equal(Number((await row(G.taId)).ext_seq), 2, 'a refusal from payouts rolls the batch back');
  fail = false;
  await I.apply(G.ext, [ev(3, 'PAYOUT_APPROVED', { payoutId: 'fs-pay-999999', amount: '500', balanceAfter: '24500' })]);
  const ta = await row(G.taId);
  assert.equal(ta.ext_status, 'ACTIVE'); assert.equal(Number(ta.balance), 24500); assert.equal(Number(ta.day_start_equity), 24500);
  assert.equal(Number((await db.one('SELECT start_equity FROM trade_days WHERE acct_id=$1 ORDER BY day DESC LIMIT 1', [G.taId])).start_equity), 24500);
  assert.deepEqual(seen.map((x) => x[0]), ['PAYOUT_REQUESTED', 'PAYOUT_APPROVED', 'PAYOUT_APPROVED']);
  assert.equal((await db.one("SELECT count(*)::int n FROM audit WHERE action='test.pte_payout' AND target=$1", ['T' + G.taId])).n, 2, 'written in the same transaction');
  I.configure({ payouts: () => null });
  I._lead(false);
});

test('ACCOUNT_CREATED after an activation that wrote the day row: an account with no day base gets today\'s start (Daily Loss meter)', async () => {
  const H = await makeAccount(8, { noEngine: true });
  I._lead(true);
  // a trade account made by hand: no day_start_equity; today's day row already written by an activation
  await db.q("INSERT INTO trade_days(acct_id,day,start_equity) VALUES($1,(now() AT TIME ZONE 'UTC')::date,25000)", [H.taId]);
  assert.equal((await row(H.taId)).day_start_equity, null);
  const ev = (sequence, type, data) => ({ eventId: TAG + '-h' + sequence, tenantId: 'fake-tenant', accountId: H.ext, sequence, tsUs: Date.now() * 1000, type, data });
  await I.apply(H.ext, [ev(1, 'ACCOUNT_CREATED', { initialBalance: '25000' })]);
  const ta = await row(H.taId);
  assert.equal(ta.status, 'active'); assert.equal(Number(ta.day_start_equity), 25000); assert.ok(ta.day_start_at, 'day start time set');
  assert.equal((await db.one('SELECT count(*)::int n FROM trade_days WHERE acct_id=$1', [H.taId])).n, 1);
  I._lead(false);
});

test('funded EOD_TRAILING account: rules line, trail high and high_water follow the engine (day roll peak, payout keeps the floor, breach limit wins); accounts.floor mirrors it', async () => {
  const J = await makeAccount(9, { noEngine: true });
  I._lead(true);
  const cfg = { phase: 'funded', maxLeverage: 20, makerFeeRate: '0.00015', takerFeeRate: '0.00045', maxDrawdownRate: '0.06', drawdownType: 'EOD_TRAILING', trailingLockProfit: '3000', payoutsEnabled: true, profitShareRate: '1', payoutRules: { floorAfterPayout: 'KEEP_FLOOR' } };
  const rules = Object.assign({}, sample.rules, { kind: 'funded', start: 50000, maxLoss: 3000, ddType: 'trailing_lock', target: null, lines: { max: 47000 }, trail: { high: 50000, lock: 50000, locked: null } });
  await db.q("UPDATE trade_accounts SET kind='funded', start_balance=50000, balance=50000, high_water=50000, rules=$2, ext_cfg=$3 WHERE id=$1", [J.taId, JSON.stringify(rules), JSON.stringify(cfg)]);
  await db.q("UPDATE accounts SET kind='funded', balance=50000, size=50000, start_bal=50000, floor=47000, peak_eod=50000 WHERE id=$1", [J.fsId]);
  const ev = (sequence, type, data) => ({ eventId: TAG + '-j' + sequence, tenantId: 'fake-tenant', accountId: J.ext, sequence, tsUs: Date.now() * 1000, type, data });
  await I.apply(J.ext, [ev(1, 'ACCOUNT_CREATED', { initialBalance: '50000', config: cfg })]);
  let ta = await row(J.taId);
  assert.equal(ta.rules.lines.max, 47000); assert.deepEqual([ta.rules.pte.peak, ta.rules.pte.type, ta.rules.pte.rate], [50000, 'EOD_TRAILING', 0.06]);
  // QA1's account: closed days up to 53,246.18, then the day rolls: the engine's peak and line move up (intraday balance does not)
  await I.apply(J.ext, [ev(2, 'FUNDING_APPLIED', { amount: '3246.18' })]);
  assert.equal((await row(J.taId)).rules.lines.max, 47000, 'EOD trailing: nothing moves before the day rolls');
  await I.apply(J.ext, [ev(3, 'DAY_ROLLED', { tradingDay: 2, startOfDayBalance: '53246.18', startOfDayEquity: '53246.18' })]);
  ta = await row(J.taId);
  assert.equal(ta.rules.lines.max, 50246.18); assert.equal(ta.rules.trail.high, 53246.18); assert.equal(ta.rules.trail.lock, 53000); assert.equal(ta.rules.trail.locked, null);
  assert.equal(Number(ta.high_water), 53246.18);
  let fs = await db.one('SELECT floor, peak_eod FROM accounts WHERE id=$1', [J.fsId]);
  assert.deepEqual([Number(fs.floor), Number(fs.peak_eod)], [50246.18, 53246.18], 'the dashboard reads the engine line');
  // a $2,500 payout approved on the engine (KEEP_FLOOR): the balance drops, the line and the high stay
  await I.apply(J.ext, [ev(4, 'PAYOUT_REQUESTED', { payoutId: 'fs-pay-999998', amount: '2500', profit: '2500' }), ev(5, 'PAYOUT_APPROVED', { payoutId: 'fs-pay-999998', amount: '2500', balanceAfter: '50746.18' })]);
  ta = await row(J.taId);
  assert.equal(Number(ta.balance), 50746.18); assert.equal(ta.rules.lines.max, 50246.18); assert.equal(ta.rules.trail.high, 53246.18);
  fs = await db.one('SELECT floor FROM accounts WHERE id=$1', [J.fsId]); assert.equal(Number(fs.floor), 50246.18, 'room is $500, not $3,746');
  // a COUNT_AS_PROFIT adjustment is not a capital change: the peak and the line stay (guide: only capital changes shift them)
  await I.apply(J.ext, [ev(6, 'BALANCE_ADJUSTED', { adjustmentId: 'qa-adj', amount: '100', mode: 'COUNT_AS_PROFIT', balanceAfter: '50846.18', limitBaseAfter: '50000', initialBalanceAfter: '50000' })]);
  assert.equal((await row(J.taId)).rules.lines.max, 50246.18);
  // a capital change (KEEP_LIMITS, initialBalance moves) moves the engine's peak by its amount; a lower day roll never moves it down
  await I.apply(J.ext, [ev(7, 'BALANCE_ADJUSTED', { adjustmentId: 'qa-adj2', amount: '100', mode: 'KEEP_LIMITS', balanceAfter: '50946.18', limitBaseAfter: '50000', initialBalanceAfter: '50100' })]);
  assert.equal((await row(J.taId)).rules.lines.max, 50346.18);
  await I.apply(J.ext, [ev(8, 'DAY_ROLLED', { tradingDay: 3, startOfDayBalance: '50946.18', startOfDayEquity: '50946.18' })]);
  assert.equal((await row(J.taId)).rules.lines.max, 50346.18);
  // the engine's own line on a breach wins over ours
  await I.apply(J.ext, [ev(9, 'RULE_BREACHED', { rule: 'TRAILING_DRAWDOWN', value: '50300', limit: '50346.2', provisional: false })]);
  ta = await row(J.taId); assert.equal(ta.rules.lines.max, 50346.2);
  // events that change nothing leave the rules row alone
  const before = JSON.stringify(ta.rules);
  await I.apply(J.ext, [ev(10, 'ORDER_ACCEPTED', { orderId: 'o1', order: { clientOrderId: 'c1' } })]);
  assert.equal(JSON.stringify((await row(J.taId)).rules), before);
  I._lead(false);
});

test('static evaluation: the line is initialBalance - rate x limitBase (unchanged from ours)', async () => {
  const K = await makeAccount(10, { noEngine: true });
  I._lead(true);
  await db.q('UPDATE trade_accounts SET ext_cfg=$2 WHERE id=$1', [K.taId, JSON.stringify(CFG)]);
  const ev = (sequence, type, data) => ({ eventId: TAG + '-k' + sequence, tenantId: 'fake-tenant', accountId: K.ext, sequence, tsUs: Date.now() * 1000, type, data });
  await I.apply(K.ext, [ev(1, 'ACCOUNT_CREATED', { initialBalance: '25000', config: CFG }), ev(2, 'DAY_ROLLED', { tradingDay: 2, startOfDayBalance: '26000', startOfDayEquity: '26000' })]);
  const ta = await row(K.taId);
  assert.equal(ta.rules.lines.max, 23500); assert.equal(ta.rules.lines.target, 27000, 'other lines kept');
  assert.ok(!(Number(ta.high_water) > 25000), 'a static line has no trailing high'); assert.equal(ta.rules.trail === undefined || ta.rules.trail === null || !ta.rules.trail.high || ta.rules.trail.high <= 25000, true);
  I._lead(false);
});

// v1 (Roman's Platform API v1): every event carries the engine's risk snapshot at top level; its maxLossLevel is the line
const RK = (seq, o = {}) => Object.assign({ startOfDayBalance: '25000', startOfDayEquity: '25000', dailyLossBase: '25000', dailyLossLevel: '24250', maxLossLevel: '23500', peakEquity: '25000', peakClosedBalance: '25000', targetAmount: '2000', targetProgress: '0', trailingLocked: null, tradingDays: 0, tradingState: 'OPEN', reasons: [], resumeAtUs: null, asOfUs: Date.now() * 1000, sequence: seq, trackingSinceUs: 1767000000000000, tradingDay: 20261231, historyComplete: true, rulesVersion: 1, startOfDayQuality: 'OBSERVED', targetBlockers: [] }, o);

test('v1 risk on events: the snapshot\'s maxLossLevel is the line and is kept in rules.risk; older or missing snapshots never replace it; marks do not rewrite the row', async () => {
  const V = await makeAccount(12, { noEngine: true });
  I._lead(true);
  await db.q('UPDATE trade_accounts SET ext_cfg=$2 WHERE id=$1', [V.taId, JSON.stringify(CFG)]);
  const ev = (sequence, type, data, risk) => Object.assign({ eventId: TAG + '-v' + sequence, tenantId: 'fake-tenant', accountId: V.ext, sequence, tsUs: Date.now() * 1000, type, data }, risk === undefined ? {} : { risk });
  // the engine's line differs from ours (23,500) on purpose: the engine's wins
  await I.apply(V.ext, [ev(1, 'ACCOUNT_CREATED', { initialBalance: '25000', config: CFG }, RK(1, { maxLossLevel: '23510' }))]);
  let ta = await row(V.taId);
  assert.equal(ta.rules.lines.max, 23510); assert.equal(ta.rules.lines.target, 27000, 'other lines kept');
  assert.deepEqual([ta.rules.risk.seq, ta.rules.risk.max, ta.rules.risk.daily, ta.rules.risk.base, ta.rules.risk.historyComplete], [1, 23510, 24250, 25000, true]);
  let fs = await db.one('SELECT floor FROM accounts WHERE id=$1', [V.fsId]); assert.equal(Number(fs.floor), 23510, 'the dashboard and payouts read the engine line');
  // marks: only peakEquity / asOfUs / sequence move -> the row is not rewritten
  const before = JSON.stringify(ta.rules);
  await I.apply(V.ext, [ev(2, 'MARK_APPLIED', {}, RK(2, { maxLossLevel: '23510', peakEquity: '25100' })), ev(3, 'MARK_APPLIED', {}, RK(3, { maxLossLevel: '23510', peakEquity: '25200' }))]);
  assert.equal(JSON.stringify((await row(V.taId)).rules), before);
  // RISK_UPDATED alone (no business event) moves the line
  await I.apply(V.ext, [ev(4, 'RISK_UPDATED', {}, RK(4, { maxLossLevel: '23520', tradingState: 'CLOSE_ONLY', reasons: ['stale_price'] }))]);
  ta = await row(V.taId); assert.equal(ta.rules.lines.max, 23520); assert.equal(ta.rules.risk.seq, 4); assert.equal(ta.rules.risk.state, 'CLOSE_ONLY');
  // an event whose snapshot is older than the kept one is ignored (a lagging projection); one with none keeps the kept line, and our
  // own line from the config (23,500) is not put back by a day roll
  await I.apply(V.ext, [ev(5, 'ORDER_ACCEPTED', { orderId: 'o1', order: { clientOrderId: 'c1' } }, RK(3, { maxLossLevel: '23000' }))]);
  assert.equal((await row(V.taId)).rules.lines.max, 23520, 'older snapshot ignored');
  await I.apply(V.ext, [ev(6, 'DAY_ROLLED', { tradingDay: 2, startOfDayBalance: '25000', startOfDayEquity: '25000' })]);
  ta = await row(V.taId); assert.equal(ta.rules.lines.max, 23520, 'no snapshot: the previous one stands'); assert.equal(ta.rules.risk.seq, 4);
  // a disabled line (null) leaves ours; the breach limit still wins on its own event
  await I.apply(V.ext, [ev(7, 'RULE_BREACHED', { rule: 'MAX_DRAWDOWN', value: '23519', limit: '23520.5', provisional: false }, RK(7, { maxLossLevel: '23520' }))]);
  ta = await row(V.taId); assert.equal(ta.rules.lines.max, 23520.5);
  // a snapshot that is not an object is not read
  await I.apply(V.ext, [ev(8, 'ORDER_ACCEPTED', { orderId: 'o2', order: { clientOrderId: 'c2' } }, 'nope')]);
  assert.equal((await row(V.taId)).rules.risk.seq, 7);
  fs = await db.one('SELECT floor FROM accounts WHERE id=$1', [V.fsId]); assert.equal(Number(fs.floor), 23520.5);
  I._lead(false);
});

test('v1 CLOSED_BALANCE_TRAILING funded: trail high = peakClosedBalance, locked from trailingLocked, high_water and accounts.floor follow; partial history never lowers our peak', async () => {
  const W = await makeAccount(13, { noEngine: true });
  I._lead(true);
  const cfg = { phase: 'funded', maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', maxDrawdownAmount: '4000', drawdownType: 'CLOSED_BALANCE_TRAILING', payoutsEnabled: true, profitShareRate: '1' };
  const rules = Object.assign({}, sample.rules, { kind: 'funded', start: 100000, maxLoss: 4000, ddType: 'trailing_lock', target: null, lines: { max: 96000 }, trail: { high: 100000, lock: 100000, locked: null } });
  await db.q("UPDATE trade_accounts SET kind='funded', start_balance=100000, balance=100000, high_water=100000, rules=$2, ext_cfg=$3 WHERE id=$1", [W.taId, JSON.stringify(rules), JSON.stringify(cfg)]);
  await db.q("UPDATE accounts SET kind='funded', balance=100000, size=100000, start_bal=100000, floor=96000, peak_eod=100000 WHERE id=$1", [W.fsId]);
  const ev = (sequence, type, data, risk) => Object.assign({ eventId: TAG + '-w' + sequence, tenantId: 'fake-tenant', accountId: W.ext, sequence, tsUs: Date.now() * 1000, type, data }, risk ? { risk } : {});
  const R100 = (seq, o) => RK(seq, Object.assign({ startOfDayBalance: '100000', startOfDayEquity: '100000', dailyLossBase: '100000', dailyLossLevel: null, maxLossLevel: '96000', peakEquity: '100000', peakClosedBalance: '100000', trailingLocked: false, targetAmount: null }, o));
  await I.apply(W.ext, [ev(1, 'ACCOUNT_CREATED', { initialBalance: '100000', config: cfg }, R100(1))]);
  let ta = await row(W.taId); assert.deepEqual([ta.rules.lines.max, ta.rules.trail.high, ta.rules.trail.lock, ta.rules.trail.locked], [96000, 100000, 100000, null]);
  // the guide's worked example: closing at 103,000 moves the floor to 99,000
  await I.apply(W.ext, [ev(2, 'FILLED', { orderId: 'o1', instrumentId: 'BTCUSDT-PERP', side: 'SELL', qty: '1', avgPrice: '70000', fee: '0', realizedPnl: '3000', balanceAfter: '103000', positionQtyAfter: '0' }, R100(2, { maxLossLevel: '99000', peakClosedBalance: '103000' }))]);
  ta = await row(W.taId); assert.deepEqual([ta.rules.lines.max, ta.rules.trail.high, Number(ta.high_water)], [99000, 103000, 103000]);
  let fs = await db.one('SELECT floor, peak_eod FROM accounts WHERE id=$1', [W.fsId]); assert.deepEqual([Number(fs.floor), Number(fs.peak_eod)], [99000, 103000]);
  // at a peak of 104,000 the floor locks at 100,000
  await I.apply(W.ext, [ev(3, 'FILLED', { orderId: 'o2', instrumentId: 'BTCUSDT-PERP', side: 'SELL', qty: '1', avgPrice: '70000', fee: '0', realizedPnl: '1000', balanceAfter: '104000', positionQtyAfter: '0' }, R100(3, { maxLossLevel: '100000', peakClosedBalance: '104000', trailingLocked: true }))]);
  ta = await row(W.taId); assert.equal(ta.rules.lines.max, 100000); assert.equal(ta.rules.trail.high, 104000); assert.ok(ta.rules.trail.locked, 'locked when the engine says so');
  // a payout keeps both peak and floor
  await I.apply(W.ext, [ev(4, 'PAYOUT_REQUESTED', { payoutId: 'fs-pay-999997', amount: '3000', profit: '3000' }, R100(4, { maxLossLevel: '100000', peakClosedBalance: '104000', trailingLocked: true, tradingState: 'PAYOUT_REVIEW' })),
    ev(5, 'PAYOUT_APPROVED', { payoutId: 'fs-pay-999997', amount: '3000', balanceAfter: '101000' }, R100(5, { maxLossLevel: '100000', peakClosedBalance: '104000', trailingLocked: true, dailyLossBase: '97000' }))]);
  ta = await row(W.taId); assert.deepEqual([Number(ta.balance), ta.rules.lines.max, ta.rules.trail.high], [101000, 100000, 104000]);
  fs = await db.one('SELECT floor FROM accounts WHERE id=$1', [W.fsId]); assert.equal(Number(fs.floor), 100000, 'room is $1,000');
  // a migrated account (historyComplete false) whose engine peak is below ours: ours stays
  await I.apply(W.ext, [ev(6, 'RISK_UPDATED', {}, R100(6, { maxLossLevel: '100000', peakClosedBalance: '101000', trailingLocked: true, historyComplete: false }))]);
  ta = await row(W.taId); assert.equal(ta.rules.trail.high, 104000); assert.equal(Number(ta.high_water), 104000); assert.equal(ta.rules.risk.historyComplete, false);
  I._lead(false);
});

test('risk null (older engine account): our own line is the fallback, now with CLOSED_BALANCE_TRAILING and maxDrawdownAmount (peak only on a reduction)', async () => {
  const N = await makeAccount(14, { noEngine: true });
  I._lead(true);
  const cfg = { phase: 'funded', maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', maxDrawdownAmount: '4000', drawdownType: 'CLOSED_BALANCE_TRAILING' };
  const rules = Object.assign({}, sample.rules, { kind: 'funded', start: 100000, maxLoss: 4000, ddType: 'trailing_lock', target: null, lines: { max: 96000 }, trail: { high: 100000, lock: 100000, locked: null } });
  await db.q("UPDATE trade_accounts SET kind='funded', start_balance=100000, balance=100000, high_water=100000, rules=$2, ext_cfg=$3 WHERE id=$1", [N.taId, JSON.stringify(rules), JSON.stringify(cfg)]);
  const ev = (sequence, type, data) => ({ eventId: TAG + '-n' + sequence, tenantId: 'fake-tenant', accountId: N.ext, sequence, tsUs: Date.now() * 1000, type, data, risk: null });
  await I.apply(N.ext, [ev(1, 'ACCOUNT_CREATED', { initialBalance: '100000', config: cfg })]);
  let ta = await row(N.taId); assert.equal(ta.rules.lines.max, 96000); assert.equal(ta.rules.risk, undefined, 'nothing kept from a null snapshot');
  // funding lifts the balance; an opening fill after it is no reduction: the peak does not move
  await I.apply(N.ext, [ev(2, 'FUNDING_APPLIED', { amount: '500' }), ev(3, 'FILLED', { orderId: 'o1', instrumentId: 'BTCUSDT-PERP', side: 'BUY', qty: '1', avgPrice: '70000', fee: '10', realizedPnl: '0', balanceAfter: '100490', positionQtyAfter: '1' })]);
  assert.equal((await row(N.taId)).rules.lines.max, 96000, 'opening a position is not a reduction');
  // closing it at a profit: peak = the balance after fees, line = peak - 4,000
  await I.apply(N.ext, [ev(4, 'FILLED', { orderId: 'o2', instrumentId: 'BTCUSDT-PERP', side: 'SELL', qty: '1', avgPrice: '73000', fee: '10', realizedPnl: '3000', balanceAfter: '103480', positionQtyAfter: '0' })]);
  ta = await row(N.taId); assert.deepEqual([ta.rules.lines.max, ta.rules.trail.high, Number(ta.high_water)], [99480, 103480, 103480]);
  // a loss on the next close never moves the line down; past the lock it stays at the starting balance
  await I.apply(N.ext, [ev(5, 'FILLED', { orderId: 'o3', instrumentId: 'BTCUSDT-PERP', side: 'BUY', qty: '1', avgPrice: '70000', fee: '0', realizedPnl: '0', balanceAfter: '103480', positionQtyAfter: '1' }),
    ev(6, 'FILLED', { orderId: 'o4', instrumentId: 'BTCUSDT-PERP', side: 'SELL', qty: '1', avgPrice: '69000', fee: '0', realizedPnl: '-1000', balanceAfter: '102480', positionQtyAfter: '0' })]);
  assert.equal((await row(N.taId)).rules.lines.max, 99480);
  await I.apply(N.ext, [ev(7, 'FILLED', { orderId: 'o5', instrumentId: 'BTCUSDT-PERP', side: 'BUY', qty: '1', avgPrice: '70000', fee: '0', realizedPnl: '0', balanceAfter: '102480', positionQtyAfter: '1' }),
    ev(8, 'FILLED', { orderId: 'o6', instrumentId: 'BTCUSDT-PERP', side: 'SELL', qty: '1', avgPrice: '75000', fee: '0', realizedPnl: '5000', balanceAfter: '107480', positionQtyAfter: '0' })]);
  ta = await row(N.taId); assert.equal(ta.rules.lines.max, 100000, 'locked at the starting balance'); assert.ok(ta.rules.trail.locked); assert.equal(ta.rules.trail.lock, 100000);
  I._lead(false);
});

test('RULES_APPLIED refreshes the fallback line from data.config (risk null); with a snapshot the snapshot still decides', async () => {
  const G = await makeAccount(16, { noEngine: true });
  I._lead(true);
  // a rules snapshot copied from another account, with that account's kept engine snapshot (seq 99): dropped when this journal starts
  const g0 = await row(G.taId);
  await db.q('UPDATE trade_accounts SET ext_cfg=$2, rules=$3 WHERE id=$1', [G.taId, JSON.stringify(CFG), JSON.stringify(Object.assign({}, g0.rules, { risk: { seq: 99, max: 11111 } }))]);
  const ev = (sequence, type, data, risk) => Object.assign({ eventId: TAG + '-g' + sequence, tenantId: 'fake-tenant', accountId: G.ext, sequence, tsUs: Date.now() * 1000, type, data }, risk ? { risk } : {});
  await I.apply(G.ext, [ev(1, 'ACCOUNT_CREATED', { initialBalance: '25000', config: CFG })]);
  assert.equal((await row(G.taId)).rules.lines.max, 23500); assert.equal((await row(G.taId)).rules.risk, undefined, 'another account\'s snapshot is not kept');
  // staff tighten max loss to 5% live: our line follows the new terms
  await I.apply(G.ext, [ev(2, 'RULES_APPLIED', { previousConfig: CFG, config: Object.assign({}, CFG, { maxDrawdownRate: '0.05' }), rulesVersion: 2 })]);
  let ta = await row(G.taId); assert.equal(ta.rules.lines.max, 23750); assert.equal(ta.rules.pte.rate, 0.05);
  // an amount wins over the rate
  await I.apply(G.ext, [ev(3, 'RULES_APPLIED', { config: Object.assign({}, CFG, { maxDrawdownRate: undefined, maxDrawdownAmount: '1200' }) })]);
  assert.equal((await row(G.taId)).rules.lines.max, 23800);
  // no config on the event: nothing changes
  await I.apply(G.ext, [ev(4, 'RULES_APPLIED', {})]);
  assert.equal((await row(G.taId)).rules.lines.max, 23800);
  // with a snapshot, its maxLossLevel is the line even if the config would say otherwise
  await I.apply(G.ext, [ev(5, 'RULES_APPLIED', { config: Object.assign({}, CFG, { maxDrawdownRate: '0.04' }) }, RK(5, { maxLossLevel: '23900' }))]);
  ta = await row(G.taId); assert.equal(ta.rules.lines.max, 23900); assert.equal(ta.rules.pte.rate, 0.04, 'the fallback still learns the new terms');
  I._lead(false);
});

test('against the fake engine (v1 risk on every event): a CLOSED_BALANCE_TRAILING account\'s journal leaves the engine\'s floor and peak in our rules', async () => {
  const F = await makeAccount(15, { noEngine: true });
  const cfg = { phase: 'funded', maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', maxDrawdownRate: '0.04', drawdownType: 'CLOSED_BALANCE_TRAILING', payoutsEnabled: true, profitShareRate: '1', payoutRules: { floorAfterPayout: 'KEEP_FLOOR' } };
  const rules = Object.assign({}, sample.rules, { kind: 'funded', start: 25000, maxLoss: 1000, ddType: 'trailing_lock', target: null, lines: { max: 24000 }, trail: { high: 25000, lock: 25000, locked: null } });
  await db.q("UPDATE trade_accounts SET kind='funded', high_water=25000, rules=$2, ext_cfg=$3 WHERE id=$1", [F.taId, JSON.stringify(rules), JSON.stringify(cfg)]);
  fake.state.createAccount({ accountId: F.ext, traderId: 'u' + uid, initialBalance: '25000', config: cfg });
  mark(65000); order(F, 'BUY', 0.1);
  await until(() => acct(F.ext).positions.size === 1, 2000, 'position');
  mark(70000); order(F, 'SELL', 0.1);
  await until(() => acct(F.ext).positions.size === 0, 2000, 'closed');
  I._lead(true);
  await I.apply(F.ext, acct(F.ext).journal);
  const ta = await row(F.taId); const a = acct(F.ext); const last = a.journal[a.journal.length - 1];
  assert.ok(last.risk && last.risk.maxLossLevel, 'the fake sends risk on events');
  assert.equal(ta.rules.lines.max, Number(last.risk.maxLossLevel)); assert.equal(ta.rules.trail.high, Number(last.risk.peakClosedBalance));
  assert.ok(ta.rules.lines.max > 24000, 'the floor trailed up after a profitable close'); assert.equal(Number(ta.high_water), Number(last.risk.peakClosedBalance));
  assert.equal(ta.rules.risk.seq, ta.rules.risk.seq | 0); assert.ok(ta.rules.risk.seq <= last.sequence);
  I._lead(false);
});

test('stocks (owner, Dec 28 2026): the engine\'s AAPL-PERP fill is stored as XYZ-AAPL-PERP; a position opened under the old id AAPL-PERP keeps its entry', async () => {
  const S = await makeAccount(11, { noEngine: true });
  I._lead(true);
  const ev = (sequence, type, data) => ({ eventId: TAG + '-s' + sequence, tenantId: 'fake-tenant', accountId: S.ext, sequence, tsUs: Date.now() * 1000, type, data });
  const fill = (sequence, side, qty, px, posAfter, bal) => ev(sequence, 'FILLED', { orderId: 'os' + sequence, instrumentId: 'AAPL-PERP', side, qty: String(qty), avgPrice: String(px), fee: '0.1', realizedPnl: '0', balanceAfter: String(bal), positionQtyAfter: String(posAfter), liquidity: 'TAKER' });
  await I.apply(S.ext, [ev(1, 'ACCOUNT_CREATED', { initialBalance: '25000', config: CFG }), fill(2, 'BUY', 10, 200, 10, 24999.9)]);
  let rows = await db.all('SELECT market, ext_seq FROM trade_fills WHERE acct_id=$1 ORDER BY ext_seq', [S.taId]);
  assert.deepEqual(rows.map((r) => r.market), ['XYZ-AAPL-PERP'], 'new fills carry our feed\'s id');
  // the same fill as mirrored before the change (old id): rows are never updated, so it is put back under AAPL-PERP
  await db.q('DELETE FROM trade_fills WHERE acct_id=$1', [S.taId]);
  await db.q("INSERT INTO trade_fills(acct_id,epoch,market,side,px,sz,fee,liquidity,kind,realized,balance_after,pos_before,entry_before,ext_seq) VALUES($1,1,'AAPL-PERP','buy',200,10,0.1,'taker','trade',0,24999.9,0,NULL,2)", [S.taId]);
  await I.apply(S.ext, [fill(3, 'SELL', 4, 210, 6, 25039.8)]);
  rows = await db.all('SELECT market, entry_before, pos_before FROM trade_fills WHERE acct_id=$1 ORDER BY ext_seq', [S.taId]);
  assert.deepEqual(rows.map((r) => r.market), ['AAPL-PERP', 'XYZ-AAPL-PERP']);
  assert.equal(Number(rows[1].pos_before), 10); assert.equal(Number(rows[1].entry_before), 200, 'entry found under the old id');
  I._lead(false);
});

test('breach sentence for each engine rule', () => {
  assert.equal(I.breachMsg('MAX_DRAWDOWN', { value: '23400', limit: '23500' }), 'Max loss: equity fell to $23,400.00, below the max loss line of $23,500.00');
  assert.equal(I.breachMsg('TRAILING_DRAWDOWN', { value: '23500', limit: '23500' }), 'Max loss: equity fell to $23,500.00, reaching the trailing max loss line of $23,500.00');
  assert.equal(I.breachMsg('DAILY_LOSS', { value: '9699.999999', limit: '9700' }), "Daily loss limit: equity fell to $9,700.00, reaching today's line of $9,700.00");
  assert.equal(I.breachMsg('MAINTENANCE_MARGIN', null), 'Maintenance margin reached');
  assert.equal(I.breachMsg('INACTIVITY', null), 'Account rule broken (INACTIVITY)');
});

test('the real bridge has the kick() ingest calls after applied events (the stubs above would hide a missing export)', () => {
  const B = require('../../server/trade/bridge');
  assert.equal(typeof B.kick, 'function');
  assert.equal(typeof I.configure, 'function');
});
