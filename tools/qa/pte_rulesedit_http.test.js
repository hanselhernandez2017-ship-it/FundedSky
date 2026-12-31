#!/usr/bin/env node
// Change Rules routes (/api/admin/pte/account/:id/terms, /rules/preview, /rules/apply; server/pte/rulesedit.js) over HTTP against a
// LANE server started with PTE_BASE pointing at the local fake engine (tools/dev/pte-fake). Who may use them (admins and Risk; Finance,
// Support and traders refused), a full preview -> apply as Risk, the audit rows, and Rule History open to Risk. Nothing reaches a real engine.
//
//   node tools/dev/pte-fake/server.js --port 8795 --delay 0 &
//   PTE_BASE=http://127.0.0.1:8795 bash tools/dev/lane.sh up <lane>
//   FS_PORT=<lane port> PTE_FAKE=http://127.0.0.1:8795 DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> \
//     FS_ADMIN_TOKEN=... FS_RISK_TOKEN=... FS_FINANCE_TOKEN=... FS_SUPPORT_TOKEN=... FS_TRADER_TOKEN=... node --test tools/qa/pte_rulesedit_http.test.js
//
// Saves the 'pte' integration with the fake's published test pair and puts it back at the end; the trade account it adds is removed.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const PORT = process.env.FS_PORT; const FAKE = process.env.PTE_FAKE || '';
const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
const OK = PORT && /^http:\/\/127\.0\.0\.1:\d+$/.test(FAKE) && URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
const T = { admin: process.env.FS_ADMIN_TOKEN, risk: process.env.FS_RISK_TOKEN, finance: process.env.FS_FINANCE_TOKEN, support: process.env.FS_SUPPORT_TOKEN, trader: process.env.FS_TRADER_TOKEN };
if (!OK || Object.values(T).some((x) => !x)) { test('pte change rules http (skipped: needs FS_PORT, PTE_FAKE, a fs_<lane> DATABASE_URL and the five tokens)', () => {}); return; }

const db = require('../../server/db');
const ADMIN = `http://admin.fundedsky.localhost:${PORT}`;
async function api(who, method, path, body) {
  const r = await fetch(`http://127.0.0.1:${PORT}/api/admin${path}`, { method, headers: { host: `admin.fundedsky.localhost:${PORT}`, cookie: 'fs_sess=' + T[who], origin: ADMIN, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  let j = null; try { j = await r.json(); } catch (e) { j = null; }
  return { status: r.status, body: j };
}
const fakeGet = async (path, tok) => (await fetch(FAKE + path, { headers: { authorization: 'Bearer ' + tok } })).json();
let before = {}; let acct = null; let PTOK = ''; const FS_ID = 'PTRH-' + Date.now(); const EXT = 'fs-' + FS_ID;

test.before(async () => {
  before.integ = await db.one("SELECT config, enabled, status, last_check, last_error FROM integrations WHERE id='pte'");
  const r = await api('admin', 'PUT', '/integrations/pte', { enabled: true, config: { gatewayUrl: '', environment: 'sandbox', apiKey: 'pte_test_key', apiSecret: 'pte_test_secret', tenantId: 'qa-tenant' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const tok = await (await fetch(FAKE + '/v1/auth/tokens', { method: 'POST', headers: { authorization: 'Basic ' + Buffer.from('pte_test_key:pte_test_secret').toString('base64'), 'content-type': 'application/json' }, body: JSON.stringify({ role: 'platform', subject: 'fs-backend', ttlSec: 600 }) })).json();
  PTOK = tok.token;
  const cr = await fetch(FAKE + '/v1/accounts', { method: 'POST', headers: { authorization: 'Bearer ' + PTOK, 'content-type': 'application/json' }, body: JSON.stringify({ accountId: EXT, traderId: 'u1', initialBalance: '10000', config: { phase: 'challenge', maxLeverage: 10, dailyLossRate: '0.03', dailyLossAction: 'FAIL_ACCOUNT', maxDrawdownRate: '0.1', drawdownType: 'STATIC', profitTargetRate: '0.1', makerFeeRate: '0.00015', takerFeeRate: '0.00045', schedule: { timezone: 'UTC', dayStartMinute: 0, weekdaysOnly: false }, payoutsEnabled: false } }) });
  assert.ok([200, 201].includes(cr.status), 'fake account ' + cr.status);
  const u = await db.one("SELECT id FROM users WHERE email='qa-trader1@example.test'");
  acct = await db.one("INSERT INTO trade_accounts(user_id, kind, fs_account, status, start_balance, balance, engine, ext_id, ext_status) VALUES($1,'eval',$2,'active',10000,10000,'pte',$3,'ACTIVE') RETURNING id", [u.id, FS_ID, EXT]);
});
test.after(async () => {
  if (acct) { await db.q('DELETE FROM pte_rule_edits WHERE acct_id=$1', [acct.id]); await db.q('DELETE FROM trade_accounts WHERE id=$1', [acct.id]); }
  if (before.integ) await db.q("UPDATE integrations SET config=$1, enabled=$2, status=$3, last_check=$4, last_error=$5 WHERE id='pte'", [before.integ.config, before.integ.enabled, before.integ.status, before.integ.last_check, before.integ.last_error]);
  else await db.q("DELETE FROM integrations WHERE id='pte'");
  await db.pool.end().catch(() => {});
});

test('who: admins and Risk read and change; Finance, Support and traders are refused, and nothing reaches the engine', async () => {
  for (const who of ['admin', 'risk']) { const r = await api(who, 'GET', `/pte/account/${FS_ID}/terms`); assert.equal(r.status, 200, who + ' ' + JSON.stringify(r.body)); assert.equal(r.body.rulesVersion, 1); assert.equal(r.body.kind, 'eval'); assert.deepEqual(r.body.terms.map((t) => [t.k, t.value]), [['dll', 300], ['maxLoss', 1000], ['target', 1000], ['minDays', 0]]); assert.deepEqual(r.body.grounds.map((g) => g.k), ['legal', 'error', 'abuse']); assert.equal(r.body.planMinDays, 0); }
  for (const who of ['finance', 'support', 'trader']) {
    for (const [m, p, body] of [['GET', `/pte/account/${FS_ID}/terms`], ['POST', `/pte/account/${FS_ID}/rules/preview`, { op: 'change', set: { dll: 200 }, reason: 'not allowed' }], ['POST', `/pte/account/${FS_ID}/rules/apply`, { edit: 1, confirm: true }], ['GET', `/pte/account/${FS_ID}/rules`]]) {
      const r = await api(who, m, p, body); assert.ok([401, 403].includes(r.status), `${who} ${m} ${p}: ${r.status}`);
    }
  }
  assert.equal((await db.one('SELECT count(*)::int n FROM pte_rule_edits WHERE acct_id=$1', [acct.id])).n, 0, 'no preview was made');
  assert.equal((await fakeGet('/v1/accounts/' + EXT, PTOK)).rulesVersion, 1);
});

test('Risk: preview, then apply with confirm; audit rows; Rule History shows it', async () => {
  const bad = await api('risk', 'POST', `/pte/account/${FS_ID}/rules/preview`, { op: 'change', category: 'abuse', set: { dll: 200 } });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /note/);
  const noCat = await api('risk', 'POST', `/pte/account/${FS_ID}/rules/preview`, { op: 'change', set: { dll: 200 }, reason: 'no ground' });
  assert.equal(noCat.status, 400); assert.match(noCat.body.error, /Pick the reason/);
  const later = await api('risk', 'POST', `/pte/account/${FS_ID}/rules/preview`, { op: 'change', category: 'error', when: 'now', set: { dll: 200 }, reason: 'stricter now for an error' });
  assert.equal(later.status, 400); assert.match(later.body.error, /applies from the next UTC day/);
  const p = await api('risk', 'POST', `/pte/account/${FS_ID}/rules/preview`, { op: 'change', category: 'abuse', when: 'now', set: { dll: 200 }, reason: 'qa http preview' });
  assert.equal(p.status, 200, JSON.stringify(p.body)); assert.equal(p.body.outcome, 'now'); assert.equal(p.body.changes[0].to, '$200.00');
  const nc = await api('risk', 'POST', `/pte/account/${FS_ID}/rules/apply`, { edit: p.body.edit });
  assert.equal(nc.status, 400, 'confirm is required');
  const notMine = await api('admin', 'POST', `/pte/account/${FS_ID}/rules/apply`, { edit: p.body.edit, confirm: true });
  assert.equal(notMine.status, 403, 'only the previewer applies');
  const a = await api('risk', 'POST', `/pte/account/${FS_ID}/rules/apply`, { edit: p.body.edit, confirm: true });
  assert.equal(a.status, 200, JSON.stringify(a.body)); assert.equal(a.body.status, 'applied'); assert.equal(a.body.version, 2);
  const eng = await fakeGet('/v1/accounts/' + EXT, PTOK); assert.equal(eng.rulesVersion, 2); assert.equal(eng.currentConfig.dailyLossRate, '0.02');
  const risk = await db.one("SELECT id FROM users WHERE email='qa-risk@example.test'");
  const au = await db.all("SELECT action, actor_id, meta FROM audit WHERE target=$1 AND action LIKE 'pte.rules.%' ORDER BY id", [FS_ID]);
  assert.deepEqual(au.map((x) => x.action), ['pte.rules.preview', 'pte.rules.apply']); assert.ok(au.every((x) => x.actor_id === risk.id && x.meta.reason === 'qa http preview' && x.meta.category === 'abuse'));
  assert.equal(au[1].meta.changes[0].from, '$300.00'); assert.equal(au[1].meta.changes[0].to, '$200.00');
  const h = await api('risk', 'GET', `/pte/account/${FS_ID}/rules`); assert.equal(h.status, 200); assert.equal(h.body.rows[0].type, 'RULES_APPLIED'); assert.ok(h.body.rows[0].changes.some((c) => c.field === 'dailyLossRate'));
  const t = await api('risk', 'GET', `/pte/account/${FS_ID}/terms`); assert.equal(t.body.terms.find((x) => x.k === 'dll').value, 200); assert.equal(t.body.recent[0].status, 'applied');
  // a second staff member previews on the new version (left unapplied: it expires)
  const old = await api('admin', 'POST', `/pte/account/${FS_ID}/rules/preview`, { op: 'pause', category: 'abuse', reason: 'qa pause for the screenshot check' });
  assert.equal(old.body.outcome, 'now');
});
