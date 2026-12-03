#!/usr/bin/env node
// In-process checks that need no server and no database (db.js is stubbed; DATABASE_URL points nowhere, so a query that slips
// past the stubs fails instead of reaching a real database):
// - integrations.alert escapes &, < and > in the text it posts to Slack (so a ticket subject cannot post <!channel> or a link)
// - a Sky action that throws still writes its intercom.fin.action audit row (code and result only, never the error text)
//
//   node --test tools/qa/finconn_unit.test.js
'use strict';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/fs_none';
delete process.env.SECRETS_KEY;
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const path = require('path');
const S = (f) => path.join(__dirname, '..', '..', 'server', f);

const db = require(S('db.js'));
// Each stub: [test on the SQL and params, answer (a value or a function)]. Anything else throws.
let STUBS = []; const seen = [];
function answer(text, params) {
  seen.push([text, params]);
  for (const [t, a] of STUBS) if (t(text, params || [])) return typeof a === 'function' ? a(text, params || []) : a;
  throw new Error('unstubbed SQL: ' + String(text).slice(0, 120));
}
db.one = async (t, p) => answer(t, p);
db.all = async (t, p) => answer(t, p);
db.q = async (t, p) => { const r = answer(t, p); return { rows: r ? [r] : [], rowCount: r ? 1 : 0 }; };
db.tx = async (fn) => fn({ q: db.q, one: db.one, all: db.all });
const has = (s) => (t) => String(t).includes(s);

test('Slack alerts: &, < and > are escaped; emoji codes kept', async () => {
  const I = require(S('integrations.js'));
  assert.equal(I.slackEsc('a <!channel> <https://x.example|Click> & <@U1>'), 'a &lt;!channel&gt; &lt;https://x.example|Click&gt; &amp; &lt;@U1&gt;');
  let got = null; let done; const arrived = new Promise((ok) => { done = ok; });
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { got = JSON.parse(b); res.end('ok'); done(); }); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${srv.address().port}/hook`;
  STUBS = [
    [has("k='settings.alerts'"), { v: {} }],
    [has('SELECT * FROM integrations'), [{ id: 'slack', enabled: true, config: { webhookUrl: I.enc(url) } }]]
  ];
  I.bust();
  await I.alert('ticket', ':speech_balloon: New ticket #7 via Sky chat: Hi <!channel> see <https://evil.example|Reset> & more');
  await Promise.race([arrived, new Promise((ok) => setTimeout(ok, 3000))]);
  srv.close();
  assert.ok(got, 'the alert reached the stand-in webhook');
  assert.equal(got.text, ':speech_balloon: New ticket #7 via Sky chat: Hi &lt;!channel&gt; see &lt;https://evil.example|Reset&gt; &amp; more');
  assert.ok(!/[<>]/.test(got.text));
});

test('a Sky action that throws is audited with its code and result only', async () => {
  const TOKEN = 'fsky_fin_' + crypto.randomBytes(32).toString('base64url');
  const audits = [];
  STUBS = [
    [(t, p) => has('SELECT v FROM kv WHERE k=$1')(t) && p[0] === 'intercom.fin', { v: { hash: crypto.createHash('sha256').update(TOKEN).digest('hex') } }],
    [(t, p) => has('SELECT v FROM kv WHERE k=$1')(t) && p[0] === 'intercom.fin.actions', { v: { 'email-notifications': true } }],
    [has("FROM integrations WHERE id='intercom'"), { enabled: true, config: { messengerSecret: 'dummy', enforced: 'Yes' } }],
    [has('SELECT * FROM users WHERE tid=$1'), { id: 9, tid: 'T-9', role: 'trader', status: 'active', settings: {}, email: 'a@example.test' }],
    [has('INSERT INTO rate_counts'), { n: 1, left: 3600 }],
    [has('UPDATE users SET settings'), () => { throw new Error('boom: secret detail'); }],
    [has('INSERT INTO audit'), (t, p) => { audits.push({ action: p[1], target: p[2], meta: p[3] }); return null; }],
    [has('UPDATE kv SET v=jsonb_set'), null]
  ];
  const F = require(S('finconn.js'));
  const out = {}; const res = { headersSent: false, set() { return res; }, status(c) { out.status = c; return res; }, json(b) { out.body = b; res.headersSent = true; return res; } };
  const req = { method: 'POST', params: { name: 'email-notifications' }, query: {}, body: { user_id: 'T-9', type: 'offers', on: true }, ip: '127.0.0.9', get: (h) => (String(h).toLowerCase() === 'authorization' ? 'Bearer ' + TOKEN : '') };
  const orig = console.error; console.error = () => {};
  try { await F.actRoute(req, res); } finally { console.error = orig; }
  assert.equal(out.status, 500); assert.equal(out.body.ok, false); assert.ok(!JSON.stringify(out.body).includes('boom'));
  const a = audits.find((x) => x.action === 'intercom.fin.action');
  assert.ok(a, 'audit row written'); assert.equal(a.target, 'T-9');
  assert.deepEqual(a.meta, { action: 'email-notifications', code: 500, result: 'error' });
  assert.ok(!JSON.stringify(audits).includes('boom'));
});

test.after(async () => { await db.pool.end().catch(() => {}); });
