#!/usr/bin/env node
// Tests for server/pte/control.js through server/perpsw.js: what a refund, chargeback, dispute and ban do to a Paper Trading Engine
// account (they used to throw "trades on the new trading engine" and leave it trading), against the fake engine
// (tools/dev/pte-fake) started in this process and a local lane database. Also: the reason staff type on the Trading Engine page is
// never what the trader is told (ingest reads only the audit row's meta.public).
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/pte_control.test.js
//
// Runs only against a local database named fs or fs_<lane>. Alerts are collected, never sent. Rows it makes are removed at the end.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) { test('pte control (needs a local lane database)', { skip: 'set DATABASE_URL to a local fs_<lane> database' }, () => {}); return; }
delete process.env.PTE_BASE;

const ROOT = path.join(__dirname, '..', '..');
const db = require(path.join(ROOT, 'server', 'db'));
const client = require(path.join(ROOT, 'server', 'pte', 'client'));
const I = require(path.join(ROOT, 'server', 'pte', 'ingest'));
const C = require(path.join(ROOT, 'server', 'pte', 'control'));
const PW = require(path.join(ROOT, 'server', 'perpsw'));
const core = require(path.join(ROOT, 'server', 'core'));
const INT = require(path.join(ROOT, 'server', 'integrations'));
const bridge = require(path.join(ROOT, 'server', 'trade', 'bridge'));
const FAKE = require(path.join(ROOT, 'tools', 'dev', 'pte-fake', 'server'));

const TAG = 'PTEC' + process.pid.toString(36).toUpperCase();
let fake; let uid; let sample; let banUid = null; const made = []; const alerts = [];
const until = async (fn, ms = 5000, what = 'condition') => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await new Promise((r) => setTimeout(r, 25)); } };
const CFG = { phase: 'challenge-1', maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', dailyLossRate: '0.03', dailyLossAction: 'FAIL_ACCOUNT', maxDrawdownRate: '0.06', drawdownType: 'STATIC', profitTargetRate: '0.08' };

async function makeAccount(n, user) {
  const fsId = TAG + '-' + n; const ext = 'fs-' + fsId; const u = user || uid;
  await db.q(`INSERT INTO accounts SELECT (jsonb_populate_record(NULL::accounts, to_jsonb(a) || jsonb_build_object('id', $1::text, 'user_id', $2::int, 'phase', 'active', 'parent_id', NULL, 'order_id', NULL,
    'balance', 25000, 'size', 25000, 'stage', 1, 'breached_at', NULL, 'passed_at', NULL, 'closed_at', NULL, 'breach_reason', NULL, 'comp', NULL, 'steps', '{}'::jsonb, 'days_traded', 0))).* FROM accounts a WHERE a.id=$3`, [fsId, u, sample.fs]);
  const ta = await db.one(`INSERT INTO trade_accounts(user_id, kind, fs_account, status, start_balance, balance, rules, engine, ext_id, ext_seq)
    VALUES($1,'eval',$2,'provisioning',25000,25000,$3,'pte',$4,0) RETURNING *`, [u, fsId, JSON.stringify(Object.assign({}, sample.rules, { start: 25000, lines: { max: 23500, target: 27000 }, dll: 750 })), ext]);
  made.push({ fsId, taId: ta.id, ext });
  fake.state.createAccount({ accountId: ext, traderId: 'u' + u, initialBalance: '25000', config: CFG });
  const a = { fsId, ext, taId: ta.id };
  await I._followAll(); await caughtUp(a);
  return a;
}
const acct = (ext) => fake.state.account(ext);
const row = (taId) => db.one('SELECT * FROM trade_accounts WHERE id=$1', [taId]);
const caughtUp = (a) => until(async () => Number((await row(a.taId)).ext_seq) === acct(a.ext).journal.length, 5000, a.ext + ' cursor');
const closes = (a) => acct(a.ext).journal.filter((e) => e.type === 'ACCOUNT_CLOSED').length;
const modes = (a) => acct(a.ext).journal.filter((e) => e.type === 'TRADING_MODE_SET').map((e) => e.data.mode);
const next = (body) => fetch(fake.url + '/_fake/next', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => { assert.equal(r.status, 200); });
const lastAudit = (action, target) => db.one('SELECT * FROM audit WHERE action=$1 AND target=$2 ORDER BY id DESC LIMIT 1', [action, target]);
const controlRow = (a) => db.one('SELECT * FROM pte_controls WHERE acct_id=$1 ORDER BY id DESC LIMIT 1', [a.taId]);

test.before(async () => {
  fake = await FAKE.start({ port: 0, delayMs: 0, walkMs: 0 });
  client.setCredentials(async () => ({ gatewayUrl: fake.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  client.configure({ log: () => {} });
  INT.alert = async (kind, text) => { alerts.push(String(text)); };
  const u = await db.one("SELECT id FROM users WHERE email='qa-trader1@example.test'");
  assert.ok(u, 'qa-trader1 exists in the lane database'); uid = u.id;
  sample = await db.one("SELECT a.id AS fs, t.rules FROM accounts a JOIN trade_accounts t ON t.fs_account=a.id WHERE a.kind='evaluation' AND t.kind='eval' ORDER BY a.created_at DESC LIMIT 1");
  assert.ok(sample, 'a perps evaluation to copy');
  I.configure({ alert: async (t) => { alerts.push(t); }, bridge: () => ({ mirror: bridge.mirror, kick: () => {} }), log: () => {}, warn: () => {}, gapWaitMs: 150, leaseEveryMs: 3600e3, followEveryMs: 3600e3, sweepEveryMs: 3600e3, refusedBaseMs: 60e3 });
  await db.q('DELETE FROM kv WHERE k=$1', [I.LEASE_KEY]);
  I.start(); await I._tick();
  fake.state.setMark('BTCUSDT-PERP', 65000);
});

test.after(async () => {
  await I.stop(); I._reset(); await C.stop();
  for (const m of made) {
    await db.q('DELETE FROM pte_controls WHERE acct_id=$1', [m.taId]);
    await db.q('DELETE FROM trade_accounts WHERE id=$1', [m.taId]);
    await db.q('DELETE FROM audit WHERE target=$1 OR target=$2', ['T' + m.taId, m.fsId]);
    await db.q('DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1', ['%' + m.fsId + '%']);
    await db.q('DELETE FROM days WHERE account_id=$1', [m.fsId]);
    await db.q('DELETE FROM accounts WHERE id=$1', [m.fsId]);
  }
  if (banUid) { await db.q('DELETE FROM audit WHERE target=(SELECT tid FROM users WHERE id=$1)', [banUid]); await db.q("DELETE FROM kv WHERE k=$1", ['note.user.' + banUid]); await db.q('DELETE FROM users WHERE id=$1', [banUid]); }
  await db.q('DELETE FROM kv WHERE k=$1', [I.LEASE_KEY]);
  fake.stop(); await db.end();
});

test('refund: the engine account is closed (positions flattened), the trader is told "Order refunded", a repeat does nothing', async () => {
  const A = await makeAccount(1);
  fake.state.placeOrder(acct(A.ext), { clientOrderId: 'ctl' + process.pid + 'a', instrumentId: 'BTCUSDT-PERP', side: 'BUY', type: 'MARKET', qty: '0.1' });
  await until(() => acct(A.ext).positions.size === 1, 2000, 'position');
  const key = 'refund:QA-' + TAG + ':' + A.fsId;
  const r = await PW.close(A.fsId, { reason: 'Order refunded', key, actor: null });
  assert.equal(r.status, 'closed'); assert.ok(r.pte); assert.ok(!r.queued);
  assert.equal(acct(A.ext).status, 'CLOSED'); assert.equal(acct(A.ext).positions.size, 0, 'positions closed by the engine');
  const au = await lastAudit('pte.account.close', A.fsId); assert.equal(au.meta.public, 'Order refunded'); assert.equal(au.meta.key, 'close:' + key);
  assert.ok(!/Order refunded/.test(acct(A.ext).statusReason), 'the engine gets only a neutral reason');
  await caughtUp(A);
  const ta = await row(A.taId); assert.equal(ta.status, 'closed'); assert.equal(ta.closed_reason, 'Order refunded');
  assert.equal((await db.one("SELECT data FROM trade_events WHERE acct_id=$1 AND kind='closed'", [A.taId])).data.reason, 'Order refunded');
  assert.equal((await db.one('SELECT phase, breach_reason FROM accounts WHERE id=$1', [A.fsId])).phase, 'closed');
  const again = await PW.close(A.fsId, { reason: 'Order refunded', key, actor: null });
  assert.ok(again.already || again.dup); assert.equal(closes(A), 1, 'closed once on the engine');
});

test('chargeback while the engine fails: queued (never dropped), alerted, retried until closed; a 202/timeout is retried too', async () => {
  const B = await makeAccount(2);
  alerts.length = 0;
  await next({ status: 500, method: 'POST', commit: false });
  const r = await PW.close(B.fsId, { reason: 'Chargeback', key: 'chargeback:QA-' + TAG + ':' + B.fsId, actor: null });
  assert.ok(r.queued, JSON.stringify(r)); assert.notEqual(r.status, 'closed');
  assert.equal(acct(B.ext).status, 'ACTIVE', 'the engine did not act');
  let cr = await controlRow(B); assert.equal(cr.status, 'queued'); assert.equal(cr.tries, 1); assert.equal(cr.reason, 'Chargeback');
  assert.ok(alerts.some((t) => t.includes(B.fsId) && /not closed yet/.test(t)), 'risk alerted');
  assert.ok(await lastAudit('pte.account.close.failed', B.fsId));
  // a timeout that may have acted: retried as well (a close is a state; the engine answers ACCOUNT_CLOSED if it did act)
  await db.q('UPDATE pte_controls SET next_at=now() WHERE id=$1', [cr.id]);
  await next({ status: 'drop', method: 'POST' });
  await C.run();
  cr = await controlRow(B); assert.equal(cr.status, 'queued'); assert.equal(cr.tries, 2);
  await db.q('UPDATE pte_controls SET next_at=now() WHERE id=$1', [cr.id]);
  await C.run();
  cr = await controlRow(B); assert.equal(cr.status, 'done', cr.last_error || '');
  assert.equal(acct(B.ext).status, 'CLOSED'); assert.equal(closes(B), 1);
  await caughtUp(B);
  assert.equal((await row(B.taId)).closed_reason, 'Chargeback');
});

test('dispute opened pauses (CLOSE_ONLY), a repeat does nothing, dispute closed reopens', async () => {
  const D = await makeAccount(3);
  const key = 'dispute:QA-' + TAG + ':' + D.fsId;
  const p = await PW.pause(D.fsId, { reason: 'Payment dispute under review', key });
  assert.equal(p.status, 'paused');
  await caughtUp(D);
  let ta = await row(D.taId); assert.equal(ta.status, 'paused'); assert.equal(ta.closed_reason, 'Payment dispute under review');
  const p2 = await PW.pause(D.fsId, { reason: 'Payment dispute under review', key });
  assert.ok(p2.already || p2.dup); assert.deepEqual(modes(D), ['TRADING_CLOSE_ONLY']);
  const u = await PW.unpause(D.fsId, { reason: 'Payment dispute closed', key: key + ':end' });
  assert.equal(u.status, 'active');
  await caughtUp(D);
  ta = await row(D.taId); assert.equal(ta.status, 'active'); assert.equal(ta.closed_reason, null);
  assert.deepEqual(modes(D), ['TRADING_CLOSE_ONLY', 'TRADING_OPEN']);
  const u2 = await PW.unpause(D.fsId, { reason: 'Payment dispute closed', key: key + ':end' });
  assert.ok(u2.skipped || u2.dup);
});

test('a newer pause supersedes a queued unpause: when the engine recovers the account stays Close Only', async () => {
  const G = await makeAccount(6);
  const k = 'dispute:QA-' + TAG + ':' + G.fsId;
  assert.equal((await PW.pause(G.fsId, { reason: 'Payment dispute under review', key: k })).status, 'paused');
  await caughtUp(G); assert.equal((await row(G.taId)).status, 'paused');
  await next({ status: 500, method: 'PUT', commit: false });
  const u = await PW.unpause(G.fsId, { reason: 'Payment dispute closed', key: k + ':end' });
  assert.ok(u.queued, JSON.stringify(u));
  const p2 = await PW.pause(G.fsId, { reason: 'Payment dispute under review', key: 'dispute:QA2-' + TAG + ':' + G.fsId });
  // the unpause got a 500 (uncertain: the engine may have opened), so the new pause is sent again rather than answered "already"
  assert.equal(p2.status, 'paused', JSON.stringify(p2));
  const old = await db.one('SELECT status, last_error FROM pte_controls WHERE key=$1', ['unpause:' + k + ':end']);
  assert.equal(old.status, 'done'); assert.match(old.last_error, /^Superseded by pause /);
  await db.q("UPDATE pte_controls SET next_at=now() WHERE acct_id=$1", [G.taId]);
  await C.run();
  assert.equal(acct(G.ext).mode, 'CLOSE_ONLY', 'never reopened by the stale unpause'); assert.deepEqual(modes(G), ['TRADING_CLOSE_ONLY', 'TRADING_CLOSE_ONLY']);
  // a retried webhook repeating the old unpause key does nothing and cancels nothing
  const again = await PW.unpause(G.fsId, { reason: 'Payment dispute closed', key: k + ':end' }); assert.ok(again.dup);
  assert.deepEqual(modes(G), ['TRADING_CLOSE_ONLY', 'TRADING_CLOSE_ONLY']);
});

test('mirror: an unpause (dispute won) supersedes a queued pause, so the account is not trapped in Close Only', async () => {
  const H = await makeAccount(7);
  const k = 'dispute:QA-' + TAG + ':' + H.fsId;
  await next({ status: 500, method: 'PUT', commit: false });
  const p = await PW.pause(H.fsId, { reason: 'Payment dispute under review', key: k });
  assert.ok(p.queued, JSON.stringify(p));
  const u = await PW.unpause(H.fsId, { reason: 'Payment dispute closed', key: k + ':end' });
  // the pause got a 500 (uncertain: it may have acted), so OPEN is sent to be sure
  assert.equal(u.status, 'active', JSON.stringify(u));
  const old = await db.one('SELECT status, last_error FROM pte_controls WHERE key=$1', ['pause:' + k]);
  assert.equal(old.status, 'done'); assert.match(old.last_error, /^Superseded by unpause /);
  await db.q("UPDATE pte_controls SET next_at=now() WHERE acct_id=$1", [H.taId]);
  await C.run();
  assert.deepEqual(modes(H), ['TRADING_OPEN'], 'the stale Close Only is never sent'); assert.equal(acct(H.ext).mode, 'OPEN');
});

test('a pause sent but not ingested yet still lets the unpause through (status lags the engine by seconds)', async () => {
  const J = await makeAccount(8);
  // as if a pause was sent a moment ago and its TRADING_MODE_SET is not applied yet: trade_accounts still says active
  await db.q("INSERT INTO pte_controls(acct_id, op, key, reason, status, sent_at) VALUES($1,'pause',$2,'Payment dispute under review','done', now())", [J.taId, 'pause:lag-' + TAG]);
  const u = await PW.unpause(J.fsId, { reason: 'Payment dispute closed', key: 'lag-' + TAG + ':end' });
  assert.equal(u.status, 'active', JSON.stringify(u)); assert.deepEqual(modes(J), ['TRADING_OPEN']);
  // and the mirror: an unpause sent, the status still paused -> a new pause is sent, not answered "already"
  await db.q("UPDATE trade_accounts SET status='paused' WHERE id=$1", [J.taId]);
  const p = await PW.pause(J.fsId, { reason: 'Under review', key: 'lag2-' + TAG });
  assert.equal(p.status, 'paused', JSON.stringify(p)); assert.deepEqual(modes(J), ['TRADING_OPEN', 'TRADING_CLOSE_ONLY']);
  await caughtUp(J);
});

test('staff on the Trading Engine page supersede queued system pauses and unpauses', async () => {
  const K = await makeAccount(9);
  await next({ status: 500, method: 'PUT', commit: false });
  assert.ok((await PW.pause(K.fsId, { reason: 'Under review', key: 'st-' + TAG })).queued);
  const sup = await C.supersede(K.taId, 'staff', 'staff OPEN');
  assert.equal(sup.length, 1);
  await db.q("UPDATE pte_controls SET next_at=now() WHERE acct_id=$1", [K.taId]);
  await C.run(); assert.deepEqual(modes(K), []);
});

// Holds the engine's reply to the first PUT with this mode until release(): the command has run on the engine, the answer is in flight
function holdReply(mode) {
  const real = client.call; let release; const gate = new Promise((r) => { release = r; }); let held = false; let started; const begun = new Promise((r) => { started = r; });
  client.call = async function (method, p, o) {
    const out = await real.apply(this, arguments);
    if (!held && method === 'PUT' && o && o.body && o.body.mode === mode) { held = true; started(); await gate; }
    return out;
  };
  return { begun, release: () => release(), restore: () => { client.call = real; } };
}

test('an unpause in flight when a pause arrives: the pause goes after it, the engine ends Close Only', async () => {
  const M = await makeAccount(11);
  assert.equal((await PW.pause(M.fsId, { reason: 'Payment dispute under review', key: 'fl-' + TAG })).status, 'paused');
  await caughtUp(M);
  const h = holdReply('OPEN');
  try {
    const pu = PW.unpause(M.fsId, { reason: 'Payment dispute closed', key: 'fl-' + TAG + ':end' });
    await h.begun;
    const pp = PW.pause(M.fsId, { reason: 'Payment dispute under review', key: 'fl2-' + TAG });
    await new Promise((r) => setTimeout(r, 150));
    h.release();
    const [u, p] = await Promise.all([pu, pp]);
    assert.equal(u.status, 'active'); assert.equal(p.status, 'paused', JSON.stringify(p));
  } finally { h.restore(); }
  assert.equal(acct(M.ext).mode, 'CLOSE_ONLY'); assert.deepEqual(modes(M), ['TRADING_CLOSE_ONLY', 'TRADING_OPEN', 'TRADING_CLOSE_ONLY']);
  await caughtUp(M); assert.equal((await row(M.taId)).status, 'paused');
});

test('mirror: a pause in flight when the unpause arrives: the unpause goes after it, the engine ends Open', async () => {
  const N = await makeAccount(12);
  const h = holdReply('CLOSE_ONLY');
  try {
    const pp = PW.pause(N.fsId, { reason: 'Payment dispute under review', key: 'fm-' + TAG });
    await h.begun;
    const pu = PW.unpause(N.fsId, { reason: 'Payment dispute closed', key: 'fm-' + TAG + ':end' });
    await new Promise((r) => setTimeout(r, 150));
    h.release();
    const [p, u] = await Promise.all([pp, pu]);
    assert.equal(p.status, 'paused'); assert.equal(u.status, 'active', JSON.stringify(u));
  } finally { h.restore(); }
  assert.equal(acct(N.ext).mode, 'OPEN'); assert.deepEqual(modes(N), ['TRADING_CLOSE_ONLY', 'TRADING_OPEN']);
  await caughtUp(N); assert.equal((await row(N.taId)).status, 'active');
});

test('a Superseded note survives the superseded send finishing, and the send is still recorded', async () => {
  const Q = await makeAccount(13);
  const h = holdReply('CLOSE_ONLY');
  try {
    const pp = PW.pause(Q.fsId, { reason: 'Under review', key: 'sn-' + TAG });
    await h.begun;
    // as another app instance's staff change would, outside this process's serial
    await db.q("UPDATE pte_controls SET status='done', last_error='Superseded by staff staff OPEN' WHERE key=$1", ['pause:sn-' + TAG]);
    h.release(); await pp;
  } finally { h.restore(); }
  const r = await db.one('SELECT last_error, sent_at FROM pte_controls WHERE key=$1', ['pause:sn-' + TAG]);
  assert.match(r.last_error, /^Superseded/); assert.ok(r.sent_at, 'still recorded as sent');
  await caughtUp(Q);
});

test('a control waiting on an account still provisioning is alerted after DEFER_ALERT_AT waits', async () => {
  const L = await makeAccount(10);
  await db.q("UPDATE trade_accounts SET status='provisioning' WHERE id=$1", [L.taId]);
  const r = await PW.close(L.fsId, { reason: 'Order refunded', key: 'prov-' + TAG });
  assert.ok(r.queued && r.waiting, JSON.stringify(r)); assert.equal(acct(L.ext).status, 'ACTIVE');
  alerts.length = 0;
  await db.q('UPDATE pte_controls SET defers=$2, next_at=now() WHERE acct_id=$1', [L.taId, C.DEFER_ALERT_AT - 1]);
  await C.run();
  assert.ok(alerts.some((t) => t.includes(L.fsId) && /still not open on the engine/.test(t)), alerts.join(' | '));
  await db.q("UPDATE trade_accounts SET status='active' WHERE id=$1", [L.taId]);
  await db.q('UPDATE pte_controls SET next_at=now() WHERE acct_id=$1', [L.taId]);
  await C.run(); assert.equal(acct(L.ext).status, 'CLOSED', 'sent once the account opens');
  await caughtUp(L);
});

test('ban (closeTrader): every engine account of the trader closes with "Account closed by FundedSky"', async () => {
  const u = await db.one("INSERT INTO users(tid, email, pass_hash) VALUES($1, $2, 'x') RETURNING id", [TAG + 'U', TAG.toLowerCase() + '@example.test']);
  banUid = u.id;
  const E = await makeAccount(4, banUid);
  await core.closeTrader(null, banUid, 'Banned (qa test)', null);
  assert.equal(acct(E.ext).status, 'CLOSED');
  await caughtUp(E);
  const ta = await row(E.taId); assert.equal(ta.status, 'closed'); assert.equal(ta.closed_reason, 'Account closed by FundedSky');
});

test('a typed staff reason without trader wording (meta.public) never reaches the trader', async () => {
  const F = await makeAccount(5);
  await db.q("INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,'pte.account.close',$1,$2)", [F.fsId, JSON.stringify({ reason: 'Suspected fraud, same card as Bob' })]);
  fake.state.closeAccount(acct(F.ext), { reason: 'FundedSky staff action (staff:1)' });
  await caughtUp(F);
  const ta = await row(F.taId); assert.equal(ta.closed_reason, 'Closed by FundedSky');
  assert.ok(!/Bob|fraud/i.test(JSON.stringify((await db.one("SELECT data FROM trade_events WHERE acct_id=$1 AND kind='closed'", [F.taId])).data)));
  assert.ok(!/Bob|fraud/i.test(String((await db.one('SELECT breach_reason FROM accounts WHERE id=$1', [F.fsId])).breach_reason || '')));
});

test('our own engine is untouched: a non-engine account still goes through server/trade/engine.js', async () => {
  // perpsw.close on an account with no trade account answers as before
  assert.deepEqual(await PW.close('NO-SUCH-' + TAG, { reason: 'x' }), { skipped: 'no trade account' });
  assert.equal(typeof PW.notPte, 'function');
  await assert.rejects(() => PW.reinstate(made[0].fsId, { reason: 'x' }), /new trading engine/);
});
