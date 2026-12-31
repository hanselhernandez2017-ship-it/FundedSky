#!/usr/bin/env node
// Tests for the Trading Engine back-office routes (/api/admin/pte/*, server/pte/adminapi.js), over HTTP against a LANE server that
// was started with PTE_BASE pointing at the local fake engine (tools/dev/pte-fake). Nothing here reaches a real engine.
//
//   node tools/dev/pte-fake/server.js --port 8794 &
//   PTE_BASE=http://127.0.0.1:8794 bash tools/dev/lane.sh up <lane>
//   FS_PORT=<lane port> PTE_FAKE=http://127.0.0.1:8794 DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> \
//     FS_ADMIN_TOKEN=... FS_RISK_TOKEN=... FS_FINANCE_TOKEN=... FS_SUPPORT_TOKEN=... FS_TRADER_TOKEN=... node --test tools/qa/pte_adminapi.test.js
//
// Runs only against a local database named fs_<lane> (never fs, production or Railway). It saves the 'pte' integration with the fake's
// published test pair, adds one engine='pte' trade account for the first trader, and puts the integration row, kv pte.mode and that
// trade account back as they were at the end. Audit rows it writes stay (they are the record of what the test did).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const PORT = process.env.FS_PORT; const FAKE = process.env.PTE_FAKE || '';
const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
const OK = PORT && /^http:\/\/127\.0\.0\.1:\d+$/.test(FAKE) && URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
const T = { admin: process.env.FS_ADMIN_TOKEN, risk: process.env.FS_RISK_TOKEN, finance: process.env.FS_FINANCE_TOKEN, support: process.env.FS_SUPPORT_TOKEN, trader: process.env.FS_TRADER_TOKEN };
if (!OK || Object.values(T).some((x) => !x)) { test('pte admin api (skipped: needs FS_PORT, PTE_FAKE, a fs_<lane> DATABASE_URL and the five tokens)', () => {}); return; }

const db = require('../../server/db');
const ADMIN = `http://admin.fundedsky.localhost:${PORT}`;
// Node fetch cannot resolve *.localhost on every system: send to 127.0.0.1 with the admin Host header
async function api(who, method, path, body) {
  const r = await fetch(`http://127.0.0.1:${PORT}/api/admin${path}`, { method, headers: { host: `admin.fundedsky.localhost:${PORT}`, cookie: 'fs_sess=' + T[who], origin: ADMIN, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  let j = null; try { j = await r.json(); } catch (e) { j = null; }
  return { status: r.status, body: j, cc: r.headers.get('cache-control') };
}
const fake = async (path, body, auth) => { const r = await fetch(FAKE + path, { method: body === undefined ? 'GET' : 'POST', headers: Object.assign({ 'content-type': 'application/json' }, auth ? { authorization: auth } : {}), body: body === undefined ? undefined : JSON.stringify(body) }); return r.json().catch(() => null); };
const lastAudit = async (action) => db.one('SELECT actor_id, target, meta FROM audit WHERE action=$1 ORDER BY id DESC LIMIT 1', [action]);

let before = {}; let acct = null; let PTOK = ''; let extId = null; const FS_ID = 'PTEQA-' + Date.now();
test.before(async () => {
  before.integ = await db.one("SELECT config, enabled, status, last_check, last_error FROM integrations WHERE id='pte'");
  before.mode = await db.one("SELECT v FROM kv WHERE k='pte.mode'");
  // the fake's published test pair (tools/dev/pte-fake/README.md); not a real credential
  const r = await api('admin', 'PUT', '/integrations/pte', { enabled: true, config: { gatewayUrl: '', environment: 'sandbox', apiKey: 'pte_test_key', apiSecret: 'pte_test_secret', tenantId: 'qa-tenant' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await db.q("DELETE FROM kv WHERE k='pte.mode'");
  // one engine account in the fake and its trade account here
  const tok = await fake('/v1/auth/tokens', { role: 'platform', subject: 'fs-backend', ttlSec: 300 }, 'Basic ' + Buffer.from('pte_test_key:pte_test_secret').toString('base64'));
  PTOK = tok.token; extId = 'fs-' + FS_ID;
  const cr = await fetch(FAKE + '/v1/accounts', { method: 'POST', headers: { authorization: 'Bearer ' + tok.token, 'content-type': 'application/json' }, body: JSON.stringify({ accountId: extId, traderId: 'u1', initialBalance: '10000', config: { phase: 'challenge', maxLeverage: 10, maxDrawdownRate: '0.1', drawdownType: 'STATIC', profitTargetRate: '0.1', makerFeeRate: '0.00015', takerFeeRate: '0.00045', schedule: { timezone: 'UTC', dayStartMinute: 0, weekdaysOnly: false }, payoutsEnabled: false } }) });
  assert.ok([200, 201].includes(cr.status), 'fake account ' + cr.status + ' ' + (await cr.text()));
  const u = await db.one("SELECT id FROM users WHERE email='qa-trader1@example.test'");
  acct = await db.one("INSERT INTO trade_accounts(user_id, kind, fs_account, status, start_balance, balance, engine, ext_id, ext_status) VALUES($1,'eval',$2,'active',10000,10000,'pte',$3,'ACTIVE') RETURNING id", [u.id, FS_ID, extId]);
});
test.after(async () => {
  for (const o of made) await dropOpening(o);
  if (acct) await db.q('DELETE FROM trade_accounts WHERE id=$1', [acct.id]);
  if (before.integ) await db.q("UPDATE integrations SET config=$1, enabled=$2, status=$3, last_check=$4, last_error=$5 WHERE id='pte'", [before.integ.config, before.integ.enabled, before.integ.status, before.integ.last_check, before.integ.last_error]);
  else await db.q("DELETE FROM integrations WHERE id='pte'");
  if (before.mode) await db.q("INSERT INTO kv(k,v) VALUES('pte.mode',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify(before.mode.v)]); else await db.q("DELETE FROM kv WHERE k='pte.mode'");
  await db.pool.end().catch(() => {});
});

test('reads: platforms board roles get status; support and traders are refused', async () => {
  for (const who of ['admin', 'risk', 'finance']) {
    const r = await api(who, 'GET', '/pte/status');
    assert.equal(r.status, 200, who + ' ' + JSON.stringify(r.body)); assert.equal(r.cc, 'no-store');
    assert.equal(r.body.connected, true); assert.equal(r.body.mode.mode, 'off'); assert.match(r.body.hookUrl, /\/api\/hooks\/pte$/);
    assert.equal(r.body.engine.health.ok, true); assert.equal(r.body.engine.webhook.ok, true);
    assert.ok(!JSON.stringify(r.body).includes('pte_test_secret'));
  }
  assert.equal((await api('support', 'GET', '/pte/status')).status, 403);
  assert.ok([401, 403].includes((await api('trader', 'GET', '/pte/status')).status));
  assert.equal((await api('support', 'GET', '/pte/deliveries')).status, 403);
  assert.equal((await api('finance', 'GET', '/pte/flags')).status, 403);
  assert.equal((await api('risk', 'GET', '/pte/usage')).status, 200);
});

test('status: health and ready read the status only; a gateway without /health shows Not Offered, a 503 is a plain failure', async () => {
  try {
    let s = (await api('admin', 'GET', '/pte/status')).body.engine;
    assert.deepEqual(s.health, { ok: true, data: { status: 200, offered: true } }); assert.deepEqual(s.ready, { ok: true, data: { status: 200, offered: true } });
    // as production answered on Dec 28: /health 404, /ready a plain-text 200 (was "Could Not Load" / BAD_RESPONSE)
    await fake('/_fake/service', { mode: 'gateway' });
    s = (await api('admin', 'GET', '/pte/status')).body.engine;
    assert.deepEqual(s.health, { ok: true, data: { status: 404, offered: false } });
    assert.deepEqual(s.ready, { ok: true, data: { status: 200, offered: true } });
    await fake('/_fake/service', { mode: 'down' });
    s = (await api('admin', 'GET', '/pte/status')).body.engine;
    assert.equal(s.health.ok, false); assert.equal(s.health.status, 503); assert.match(s.health.error, /processing has stopped/);
    assert.equal(s.ready.ok, false); assert.match(s.ready.error, /not ready/);
  } finally { await fake('/_fake/service', {}); }
});

test('diagnostics: admins only; the list, mapping, reasons and probes; never a key', async () => {
  for (const who of ['risk', 'finance', 'support']) assert.equal((await api(who, 'GET', '/pte/diagnostics')).status, 403, who);
  assert.ok([401, 403].includes((await api('trader', 'GET', '/pte/diagnostics')).status));
  const r = await api('admin', 'GET', '/pte/diagnostics');
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.cc, 'no-store');
  const d = r.body;
  assert.equal(d.connected, true); assert.equal(d.error, null); assert.ok(d.engineCount >= 3 && d.mappedCount >= 3);
  assert.ok(d.mapped.some((m) => m.id === 'BTC-PERP' && m.pteId === 'BTCUSDT-PERP'));
  assert.ok(d.kinds.PERPETUAL_LINEAR >= 3 && Array.isArray(d.unmapped) && d.sample.length === 3);
  // BTC first, then up to three other mapped markets (server/pte/adminapi.js): at most 4 probes
  assert.equal(d.probes[0].id, 'BTC-PERP'); assert.ok(d.probes.length <= 4, 'at most 4 probes: ' + d.probes.length);
  assert.equal(d.probes.length, 1 + Math.min(3, d.mapped.filter((x) => x.id !== 'BTC-PERP').length));
  for (const p of d.probes) for (const k of ['ticker', 'book', 'trades', 'candles']) assert.ok(p[k].ok, p.id + ' ' + k + ' ' + JSON.stringify(p[k]));
  assert.deepEqual(d.probes[0].candles.query, { source: 'last', interval: '1h', limit: 500 });
  const txt = JSON.stringify(d); assert.ok(!/pte_test_key|pte_test_secret|Bearer|authorization/i.test(txt), 'no credential in the answer');
});

test('mode cannot be switched on before the webhook is registered; admins only', async () => {
  const r = await api('admin', 'POST', '/pte/mode', { mode: 'staff', reason: 'qa test', confirm: true });
  assert.equal(r.status, 400); assert.match(r.body.error, /Register the webhook/);
  assert.equal((await api('risk', 'POST', '/pte/mode', { mode: 'staff', reason: 'qa test', confirm: true })).status, 403);
});

test('register-webhook: admin only, saves the secret, never returns it, audits pte.webhook.register', async () => {
  assert.equal((await api('risk', 'POST', '/pte/register-webhook', { confirm: true })).status, 403);
  assert.equal((await api('admin', 'POST', '/pte/register-webhook', {})).status, 400);
  const r = await api('admin', 'POST', '/pte/register-webhook', { confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.secretSaved, true);
  assert.ok(!('secret' in r.body));
  // v1: the registration opts in to per-account DAY_ROLLED webhooks, read back from GET /v1/webhook and audited
  assert.equal(r.body.dayRolled, true, 'dayRolled opt-in read back');
  assert.equal((await lastAudit('pte.webhook.register')).meta.dayRolled, true);
  const a = await lastAudit('pte.webhook.register'); assert.ok(['set', 'replaced'].includes(a.meta.webhookSecret) || a.meta.rotated, JSON.stringify(a.meta));
  const row = await db.one("SELECT config FROM integrations WHERE id='pte'"); assert.equal(typeof row.config.webhookSecret, 'string'); assert.ok(row.config.webhookSecret.length > 10);
  // again: the engine keeps its secret and we keep ours
  const r2 = await api('admin', 'POST', '/pte/register-webhook', { confirm: true });
  assert.equal(r2.status, 200); assert.equal(r2.body.kept, true);
  // rotate: a new one is saved
  const r3 = await api('admin', 'POST', '/pte/register-webhook', { confirm: true, rotate: true });
  assert.equal(r3.status, 200); assert.equal(r3.body.rotated, true);
  const s = await api('admin', 'GET', '/pte/status'); assert.equal(s.body.secretSaved, true); assert.equal(s.body.engine.webhook.data.hasSecret, true);
  assert.equal(s.body.engine.webhook.data.dayRolled, true, 'status shows the daily resets opt-in');
  assert.ok(!JSON.stringify(s.body).match(/"secret"/));
});

test('test-webhook and redrive (one id only)', async () => {
  assert.equal((await api('finance', 'POST', '/pte/test-webhook', { confirm: true })).status, 403);
  const t = await api('risk', 'POST', '/pte/test-webhook', { confirm: true });
  assert.equal(t.status, 200, JSON.stringify(t.body)); assert.match(t.body.eventId, /^ping-/);
  const d = await api('finance', 'GET', '/pte/deliveries?limit=5'); assert.equal(d.status, 200); assert.ok(Array.isArray(d.body.rows));
  assert.equal((await api('risk', 'POST', '/pte/redrive', { confirm: true })).status, 400);
  assert.equal((await api('risk', 'POST', '/pte/redrive', { confirm: true, id: 'all' })).status, 400);
  const rd = await api('risk', 'POST', '/pte/redrive', { confirm: true, id: 999999 });
  assert.equal(rd.status, 409); assert.equal((await lastAudit('pte.webhook.redrive')).meta.requeued, 0);
});

test('account trading: admin only, reason and confirm, neutral reason to the engine, pay lock keeps it closed', async () => {
  assert.equal((await api('risk', 'POST', `/pte/account/${FS_ID}/trading`, { mode: 'CLOSE_ONLY', reason: 'qa test', confirm: true })).status, 403);
  assert.equal((await api('admin', 'POST', `/pte/account/${FS_ID}/trading`, { mode: 'CLOSE_ONLY', confirm: true })).status, 400);
  assert.equal((await api('admin', 'POST', `/pte/account/${FS_ID}/trading`, { mode: 'HALT', reason: 'qa test', confirm: true })).status, 400);
  assert.equal((await api('admin', 'POST', '/pte/account/NOPE-1/trading', { mode: 'CLOSE_ONLY', reason: 'qa test', confirm: true })).status, 404);
  // state for the drawer (mirror), by FundedSky id or engine id; admins only
  for (const id of [FS_ID, extId]) { const g = await api('admin', 'GET', `/pte/account/${id}`); assert.equal(g.status, 200); assert.equal(g.body.account, FS_ID); assert.ok(g.body.status && g.body.mode); }
  assert.equal((await api('risk', 'GET', `/pte/account/${FS_ID}`)).status, 403);
  assert.equal((await api('admin', 'GET', '/pte/account/fs-NOPE-1')).status, 404);
  const r = await api('admin', 'POST', `/pte/account/${FS_ID}/trading`, { mode: 'CLOSE_ONLY', reason: 'qa test reason with a name', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const a = await lastAudit('pte.account.trading'); assert.equal(a.target, FS_ID); assert.equal(a.meta.reason, 'qa test reason with a name'); assert.equal(a.meta.public, 'Paused by FundedSky', 'the trader is told the neutral wording, never the typed reason');
  // the engine got the neutral reason, never the staff text
  const ev = await fetch(FAKE + '/v1/accounts/' + extId + '/events?afterSeq=0', { headers: { authorization: 'Bearer ' + PTOK } }).then((x) => x.json());
  const set = (Array.isArray(ev) ? ev : ev.events || []).filter((e) => e.type === 'TRADING_MODE_SET').pop();
  assert.ok(set, 'TRADING_MODE_SET in the journal'); assert.ok(!JSON.stringify(set).includes('with a name')); assert.match(JSON.stringify(set), /FundedSky staff action \(staff:\d+\)/);
  await db.q("UPDATE trade_accounts SET pay_lock='qa' WHERE id=$1", [acct.id]);
  const o = await api('admin', 'POST', `/pte/account/${FS_ID}/trading`, { mode: 'OPEN', reason: 'qa test', confirm: true });
  assert.equal(o.status, 409); await db.q('UPDATE trade_accounts SET pay_lock=NULL WHERE id=$1', [acct.id]);
  assert.equal((await api('admin', 'POST', `/pte/account/${FS_ID}/trading`, { mode: 'OPEN', reason: 'qa test', confirm: true })).status, 200);
});

test('flags: risk reviews with a staff reviewer token', async () => {
  await fake('/_fake/flag', { detector: 'martingale', accounts: [extId], score: '0.9' });
  const l = await api('risk', 'GET', '/pte/flags?status=open');
  assert.equal(l.status, 200, JSON.stringify(l.body));
  const f = l.body.rows.find((x) => (x.accounts || []).includes(extId)); assert.ok(f, 'flag listed');
  assert.equal(f.fs[0].account, FS_ID);
  assert.equal((await api('risk', 'POST', `/pte/flags/${f.id}/review`, { decision: 'maybe', confirm: true })).status, 400);
  const rv = await api('risk', 'POST', `/pte/flags/${f.id}/review`, { decision: 'dismiss', note: 'qa', confirm: true });
  assert.equal(rv.status, 200, JSON.stringify(rv.body)); assert.equal(rv.body.status, 'DISMISSED');
  // status filter as the engine's enum: dismissed and all list it, open no longer does
  const has = async (st) => ((await api('risk', 'GET', '/pte/flags?status=' + st)).body.rows || []).some((x) => x.id === f.id);
  assert.equal(await has('open'), false); assert.equal(await has('dismissed'), true); assert.equal(await has('all'), true);
  const again = await api('risk', 'POST', `/pte/flags/${f.id}/review`, { decision: 'confirm', confirm: true });
  assert.ok(again.status >= 400, 'second decision refused by the engine: ' + again.status);
  assert.ok(await lastAudit('pte.flag.review.failed'));
});

test('mode: admin switches with a reason; same mode is unchanged; audited', async () => {
  const r = await api('admin', 'POST', '/pte/mode', { mode: 'staff', reason: 'qa test', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.mode.mode, 'staff');
  assert.equal((await api('admin', 'POST', '/pte/mode', { mode: 'staff', reason: 'qa test', confirm: true })).body.unchanged, true);
  const a = await lastAudit('pte.mode'); assert.deepEqual([a.meta.from, a.meta.to], ['off', 'staff']);
  assert.equal((await api('finance', 'GET', '/pte/mode')).body.mode, 'staff');
  assert.equal((await api('admin', 'POST', '/pte/mode', { mode: 'off', reason: 'qa test', confirm: true })).status, 200);
});

test('mode all needs the new trading platform switched on for everyone (engine accounts trade only there)', async () => {
  const t2 = await db.one("SELECT v FROM kv WHERE k='trade.v2'");
  const setT2 = (mode) => db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', ['trade.v2', JSON.stringify({ mode, beta: [] })]);
  try {
    await setT2('staff');
    const r = await api('admin', 'POST', '/pte/mode', { mode: 'all', reason: 'qa test', confirm: true });
    assert.equal(r.status, 400, JSON.stringify(r.body)); assert.match(r.body.error, /New Trading Platform to Everyone first/);
    assert.equal((await api('finance', 'GET', '/pte/mode')).body.mode, 'off', 'nothing written');
    // staff mode is fine whatever the switch: staff always get Trade 2
    assert.equal((await api('admin', 'POST', '/pte/mode', { mode: 'staff', reason: 'qa test', confirm: true })).status, 200);
    await setT2('all');
    const ok = await api('admin', 'POST', '/pte/mode', { mode: 'all', reason: 'qa test', confirm: true });
    assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.mode.mode, 'all');
  } finally {
    await api('admin', 'POST', '/pte/mode', { mode: 'off', reason: 'qa test', confirm: true });
    if (t2) await db.q("UPDATE kv SET v=$1 WHERE k='trade.v2'", [JSON.stringify(t2.v)]); else await db.q("DELETE FROM kv WHERE k='trade.v2'");
  }
});

test('close: admin only, then the engine refuses a second close', async () => {
  assert.equal((await api('risk', 'POST', `/pte/account/${FS_ID}/close`, { reason: 'qa test', confirm: true })).status, 403);
  assert.equal((await api('admin', 'POST', `/pte/account/${FS_ID}/close`, { reason: 'qa test' })).status, 400);
  const r = await api('admin', 'POST', `/pte/account/${FS_ID}/close`, { reason: 'qa test close', confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await lastAudit('pte.account.close')).target, FS_ID);
  const r2 = await api('admin', 'POST', `/pte/account/${FS_ID}/close`, { reason: 'qa test close', confirm: true });
  assert.ok(r2.status >= 400 && r2.status < 500, 'second close ' + r2.status + ' ' + JSON.stringify(r2.body));
  assert.ok(r2.body.code);
});

// ---------- lane C: Reconciliation panel, Run Check Now, Account Opening (server/pte/opening.js) ----------
const OP = require('../../server/pte/opening');
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const uidOf = async (who) => (await db.one('SELECT id FROM users WHERE email=$1', ['qa-' + who + '@example.test'])).id;
const until = async (fn, ms = 20000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(300); } };
const CFG0 = { phase: 'challenge', maxLeverage: 10, maxDrawdownRate: '0.1', drawdownType: 'STATIC', profitTargetRate: '0.1', makerFeeRate: '0.00015', takerFeeRate: '0.00045', schedule: { timezone: 'UTC', dayStartMinute: 0, weekdaysOnly: false }, payoutsEnabled: false };
// a failed opening of our own: trade account 'provisioning' and its pte_provision row 'failed' (as a 422 leaves it)
async function failedOpening(fsId) {
  const u = await db.one("SELECT id FROM users WHERE email='qa-trader1@example.test'");
  const ext = 'fs-' + fsId; const body = { accountId: ext, traderId: 'u' + u.id, initialBalance: '10000', config: CFG0 };
  const ta = await db.one("INSERT INTO trade_accounts(user_id, kind, fs_account, status, start_balance, balance, engine, ext_id, ext_cfg) VALUES($1,'eval',$2,'provisioning',10000,10000,'pte',$3,$4) RETURNING id", [u.id, fsId, ext, JSON.stringify(CFG0)]);
  const p = await db.one("INSERT INTO pte_provision(acct_id, ext_id, body, status, tries, last_error, created_at) VALUES($1,$2,$3,'failed',1,'The engine refused the account (VALIDATION 422): qa', now() - interval '1 hour') RETURNING id", [ta.id, ext, JSON.stringify(body)]);
  return { trade: Number(ta.id), pid: Number(p.id), ext, body, user: u.id };
}
const made = [];
async function dropOpening(o) {
  await db.q('DELETE FROM notifications WHERE user_id=$1 AND title = ANY($2::text[])', [o.user, [OP.WAIT(o.fs).title, OP.READY(o.fs).title]]);
  await db.q('DELETE FROM auto_sent WHERE key = ANY($1::text[])', [['pte.open.wait.' + o.pid, 'pte.open.ready.' + o.pid]]);
  for (const t of ['trade_events', 'trade_days', 'pte_provision']) await db.q(`DELETE FROM ${t} WHERE acct_id=$1`, [o.trade]).catch(() => {});
  await db.q('DELETE FROM trade_accounts WHERE id=$1', [o.trade]).catch((e) => console.error('cleanup', e.message));
}

test('opening guard: what may be requeued (unit)', () => {
  const B = OP._blocked; const old = new Date(Date.now() - 3600e3); const fresh = new Date();
  assert.equal(B({ status: 'failed', trade_status: 'provisioning', phase: 'active', order_status: 'paid', created_at: fresh }), '');
  assert.equal(B({ status: 'queued', tries: 3, trade_status: 'provisioning', created_at: old }), '', 'late and tried: retry now');
  assert.match(B({ status: 'queued', tries: 0, trade_status: 'provisioning', created_at: old }), /already queued/);
  assert.match(B({ status: 'pending', tries: 2, trade_status: 'provisioning', created_at: fresh }), /still being opened/);
  assert.match(B({ status: 'done', trade_status: 'active', created_at: old }), /already open/);
  assert.match(B({ status: 'failed', trade_status: 'active', created_at: old }), /already open/);
  assert.match(B({ status: 'failed', trade_status: 'provisioning', phase: 'closed', created_at: old }), /closed/);
  assert.match(B({ status: 'failed', trade_status: 'provisioning', phase: 'active', order_status: 'refunded', created_at: old }), /refunded.*Finance/);
});

test('reconcile and opening reads: the board readers get them, support and traders are refused', async () => {
  for (const who of ['admin', 'risk', 'finance']) {
    const r = await api(who, 'GET', '/pte/reconcile'); assert.equal(r.status, 200, who); assert.equal(r.cc, 'no-store'); assert.equal(typeof r.body.running, 'boolean');
    const p = await api(who, 'GET', '/pte/provision'); assert.equal(p.status, 200, who); assert.equal(p.body.lateMin, 10); assert.ok(Array.isArray(p.body.rows));
  }
  for (const path of ['/pte/reconcile', '/pte/provision']) {
    assert.equal((await api('support', 'GET', path)).status, 403, 'support ' + path);
    assert.ok([401, 403].includes((await api('trader', 'GET', path)).status), 'trader ' + path);
  }
});

test('Run Check Now: risk and admins, confirm, one at a time, audited, report with a severity on each difference', async () => {
  for (const who of ['finance', 'support']) assert.equal((await api(who, 'POST', '/pte/reconcile/run', { confirm: true })).status, 403, who);
  assert.ok([401, 403].includes((await api('trader', 'POST', '/pte/reconcile/run', { confirm: true })).status));
  assert.equal((await api('risk', 'POST', '/pte/reconcile/run', {})).status, 400);
  // another run holds the lease: refused, nothing started
  await db.q("INSERT INTO kv(k,v) VALUES('pte.reconcile.run', jsonb_build_object('at', now(), 'by', 'qa')) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v");
  const busy = await api('risk', 'POST', '/pte/reconcile/run', { confirm: true });
  assert.equal(busy.status, 409, JSON.stringify(busy.body)); assert.match(busy.body.error, /already running/);
  assert.equal((await api('finance', 'GET', '/pte/reconcile')).body.running, true);
  await db.q("DELETE FROM kv WHERE k='pte.reconcile.run'");
  const t0 = Date.now() - 1000;
  const r = await api('risk', 'POST', '/pte/reconcile/run', { confirm: true });
  assert.equal(r.status, 202, JSON.stringify(r.body)); assert.equal(r.body.started, true);
  const a = await lastAudit('pte.reconcile.run'); assert.equal(a.actor_id, await uidOf('risk'));
  const rep = await until(async () => { const g = await api('finance', 'GET', '/pte/reconcile'); const x = g.body.report; return x && Date.parse(x.at) >= t0 && !g.body.running ? x : null; }, 60000);
  assert.ok(rep, 'a new report within a minute');
  assert.equal(typeof rep.diffCount, 'number'); assert.ok(rep.accounts >= 1);
  for (const d of rep.diffs) assert.ok(['high', 'medium', 'low'].includes(d.severity), JSON.stringify(d));
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='pte.reconcile' AND created_at >= to_timestamp($1 / 1000.0)", [t0]), 'the check wrote its own audit row');
  assert.equal((await db.one("SELECT count(*)::int n FROM kv WHERE k='pte.reconcile.run'")).n, 0, 'lease released');
});

test('requeue: risk and admins with a reason; replays the same request; never twice; audited; trader bell on failure and when ready', async () => {
  const fsId = 'PTEOPEN-' + Date.now(); const o = Object.assign(await failedOpening(fsId), { fs: fsId }); made.push(o);
  // listed with the order, trader, error and age; Requeue allowed
  const l = await api('finance', 'GET', '/pte/provision'); const row = l.body.rows.find((x) => x.account === fsId);
  assert.ok(row, 'listed'); assert.equal(row.status, 'failed'); assert.equal(row.canRequeue, true); assert.match(row.error, /VALIDATION 422/); assert.ok(row.ageSec >= 3500);
  assert.equal(row.trader.id, o.user); assert.equal(row.trade, o.trade);
  // the trader is told once that it is being set up
  await OP.bells(); await OP.bells();
  const bells = async (title) => (await db.one('SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND title=$2', [o.user, title])).n;
  assert.equal(await bells(OP.WAIT(fsId).title), 1); assert.equal(await bells(OP.READY(fsId).title), 0, 'not ready yet');
  // permissions, confirm, reason
  const path = `/pte/provision/${o.trade}/requeue`;
  for (const who of ['finance', 'support']) assert.equal((await api(who, 'POST', path, { reason: 'qa requeue', confirm: true })).status, 403, who);
  assert.ok([401, 403].includes((await api('trader', 'POST', path, { reason: 'qa requeue', confirm: true })).status));
  assert.equal((await api('risk', 'POST', path, { reason: 'qa requeue' })).status, 400, 'needs confirm');
  assert.equal((await api('risk', 'POST', path, { confirm: true, reason: 'x' })).status, 400, 'needs a reason');
  assert.equal((await api('risk', 'POST', '/pte/provision/999999999/requeue', { reason: 'qa requeue', confirm: true })).status, 404);
  assert.equal((await db.one('SELECT status FROM pte_provision WHERE id=$1', [o.pid])).status, 'failed', 'refused calls changed nothing');
  // requeue: audited with the staff member and reason
  const ok = await api('risk', 'POST', path, { reason: 'qa requeue after config fix', confirm: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.from, 'failed');
  const a = await lastAudit('pte.provision.requeue');
  assert.equal(a.target, fsId); assert.equal(a.actor_id, await uidOf('risk')); assert.equal(a.meta.reason, 'qa requeue after config fix'); assert.equal(a.meta.from, 'failed'); assert.equal(a.meta.ext, o.ext);
  // a second click is refused (queued, or already open by now) and writes no second audit row
  const again = await api('admin', 'POST', path, { reason: 'qa requeue twice', confirm: true });
  assert.equal(again.status, 409, JSON.stringify(again.body)); assert.match(again.body.error, /already (queued|open)/);
  assert.equal((await db.one("SELECT count(*)::int n FROM audit WHERE action='pte.provision.requeue' AND target=$1", [fsId])).n, 1);
  // the worker opens it on the (fake) engine with the stored request
  const live = await until(async () => (await db.one("SELECT status FROM trade_accounts WHERE id=$1 AND status='active'", [o.trade])));
  assert.ok(live, 'opened on the engine'); assert.equal((await db.one('SELECT status FROM pte_provision WHERE id=$1', [o.pid])).status, 'done');
  const eng = await fetch(FAKE + '/v1/accounts/' + o.ext, { headers: { authorization: 'Bearer ' + PTOK } }).then((x) => x.json());
  assert.equal(eng.accountId, o.ext); assert.equal(String(eng.traderId), o.body.traderId);
  assert.equal((await api('admin', 'POST', path, { reason: 'qa requeue open', confirm: true })).status, 409, 'an open account is not requeued');
  assert.ok(!(await api('finance', 'GET', '/pte/provision')).body.rows.some((x) => x.account === fsId), 'no longer listed');
  // ready bell once (the server's own minute sweep may have sent it already: still exactly one)
  await OP.bells(); await OP.bells();
  assert.equal(await bells(OP.READY(fsId).title), 1); assert.equal(await bells(OP.WAIT(fsId).title), 1);
});

test('requeue when the engine already has the account (a 201 that was lost): matched and opened, never a second account', async () => {
  const fsId = 'PTEOPEN2-' + Date.now(); const o = Object.assign(await failedOpening(fsId), { fs: fsId }); made.push(o);
  const cr = await fetch(FAKE + '/v1/accounts', { method: 'POST', headers: { authorization: 'Bearer ' + PTOK, 'content-type': 'application/json' }, body: JSON.stringify(o.body) });
  assert.ok([200, 201].includes(cr.status));
  const ok = await api('admin', 'POST', `/pte/provision/${o.trade}/requeue`, { reason: 'qa requeue existing', confirm: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.ok(await until(async () => db.one("SELECT 1 FROM trade_accounts WHERE id=$1 AND status='active'", [o.trade])), 'opened');
  const via = await db.one("SELECT meta FROM audit WHERE action='pte.provision.done' AND target=$1 ORDER BY id DESC LIMIT 1", [fsId]);
  assert.ok(['replay', 'conflict_match', 'create', 'journal'].includes(via.meta.via), JSON.stringify(via.meta));
  // a ready bell only follows a wait bell (the purchase already said ready): none here unless the server's sweep sent a wait bell first
  await OP.bells();
  const n = async (t) => (await db.one('SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND title=$2', [o.user, t])).n;
  assert.equal(await n(OP.READY(fsId).title), await n(OP.WAIT(fsId).title));
});

test('Engine Rules Check: the read-back state of opened accounts (lane A) is listed for the board readers', async () => {
  const fsId = 'PTECHK-' + Date.now(); const o = Object.assign(await failedOpening(fsId), { fs: fsId }); made.push(o);
  const diff = { diffs: [{ field: 'config.maxLeverage', sent: 10, held: 20 }], extra: [{ field: 'config.inactivityDays', held: 30 }], omitted: [] };
  await db.q("UPDATE pte_provision SET status='done', verify='mismatch', verify_diff=$2, verified_at=now() WHERE id=$1", [o.pid, JSON.stringify(diff)]);
  await db.q("UPDATE trade_accounts SET status='active' WHERE id=$1", [o.trade]);
  const r = await api('finance', 'GET', '/pte/provision'); assert.equal(r.status, 200);
  const c = r.body.checks; assert.ok(c.counts.mismatch >= 1);
  const row = c.rows.find((x) => x.account === fsId); assert.ok(row, 'listed'); assert.equal(row.state, 'mismatch');
  assert.deepEqual(row.diffs.map((d) => d.field), ['config.maxLeverage', 'config.inactivityDays']); assert.equal(row.diffs[1].extra, true);
  assert.ok(!r.body.rows.some((x) => x.account === fsId), 'an open account is not in the opening list');
  assert.equal((await api('support', 'GET', '/pte/provision')).status, 403);
});
