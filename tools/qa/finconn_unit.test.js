#!/usr/bin/env node
// In-process checks that need no server and no database (db.js is stubbed; DATABASE_URL points nowhere, so a query that slips
// past the stubs fails instead of reaching a real database):
// - integrations.alert escapes &, < and > in the text it posts to Slack (so a ticket subject cannot post <!channel> or a link)
// - a Sky action that throws still writes its intercom.fin.action audit row (code and result only, never the error text)
// - mail.sendT's opt.report gets the outbox row's final status (sent, failed, logged, test, suppressed and why), while sendT still
//   returns the outbox id; the Resend call is answered by a stand-in fetch, never the real service
// - resend-receipt turns that into its answer, and gives the cooldown counts back only when nothing went out or will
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
  // Slack addresses must be hooks.slack.com (server/netguard.js), so the post is caught by a stand-in fetch, never sent
  let got = null; let done; const arrived = new Promise((ok) => { done = ok; });
  const url = 'https://hooks.slack.com/services/T000/B000/standin';
  const realFetch = global.fetch;
  global.fetch = async (u, o) => { if (String(u) === url) { got = JSON.parse(o.body); done(); return new Response('ok'); } return realFetch(u, o); };
  STUBS = [
    [has("k='settings.alerts'"), { v: {} }],
    [has('SELECT * FROM integrations'), [{ id: 'slack', enabled: true, config: { webhookUrl: I.enc(url) } }]]
  ];
  I.bust();
  await I.alert('ticket', ':speech_balloon: New ticket #7 via Sky chat: Hi <!channel> see <https://evil.example|Reset> & more');
  await Promise.race([arrived, new Promise((ok) => setTimeout(ok, 3000))]);
  global.fetch = realFetch;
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

test('mail.sendT reports what happened to the email, and still returns the outbox id', async () => {
  const M = require(S('mail.js')); const I = require(S('integrations.js'));
  let kvs = {}; let nextId = 100; const rows = {};
  STUBS = [
    [(t, p) => has('SELECT v FROM kv WHERE k=$1')(t), (t, p) => (Object.hasOwn(kvs, p[0]) ? { v: kvs[p[0]] } : null)],
    // the suppression list (table email_suppressions, looked up by address in any letter case), filled from kvs['store.emails.supp']
    [has('FROM email_suppressions WHERE lower(email)=lower($1)'), (t, p) => { const x = (kvs['store.emails.supp'] || []).find((y) => String(y.a).toLowerCase() === String(p[0]).toLowerCase()); return x ? { k: x.k } : null; }],
    [has('FROM users WHERE id=$1'), { id: 9, country: 'US', settings: {} }],
    [has('INSERT INTO outbox'), (t, p) => { const id = ++nextId; rows[id] = { to: p[0], status: p[4] }; return { id }; }],
    [has('UPDATE outbox SET status=$2'), (t, p) => { rows[p[0]].status = p[1]; return null; }],
    [has('UPDATE outbox SET'), null],
    [has('SELECT * FROM integrations'), []]
  ];
  I.bust();
  const realFetch = global.fetch; let calls = 0; let answer = 200;
  global.fetch = async (url) => { if (!String(url).startsWith('https://api.resend.com/')) throw new Error('unexpected fetch ' + url); calls++; if (answer === 'throw') throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); return { ok: answer < 300, status: answer, json: async () => (answer < 300 ? { id: 'stand-in' } : { message: 'refused' }) }; };
  const orig = console.log; const origE = console.error; console.log = () => {}; console.error = () => {};
  const send = async (to, opt) => { const report = {}; const id = await M.sendT('order', to, { first_name: 'Ann', order: 'FS-ORD-1', total: '$1.00' }, Object.assign({ uid: 9, report }, opt || {})); return { id, report }; };
  try {
    delete process.env.RESEND_API_KEY;
    let r = await send('ann@example.test'); assert.ok(r.id > 100); assert.equal(r.report.status, 'logged'); assert.equal(rows[r.id].status, 'logged');
    process.env.RESEND_API_KEY = 'stand-in-not-a-key';
    r = await send('ann@example.test'); assert.ok(r.id > 100); assert.equal(r.report.status, 'sent'); assert.equal(rows[r.id].status, 'sent'); assert.equal(calls, 1);
    answer = 422; r = await send('ann@example.test'); assert.ok(r.id > 100); assert.equal(r.report.status, 'failed'); assert.equal(rows[r.id].status, 'failed'); assert.equal(r.report.retry, undefined, 'a refusal is final');
    // Resend busy (429/5xx) or out of reach: failed now, but kept to go again by itself
    const kept = () => seen.filter(([t, p]) => /UPDATE outbox SET retry=\$2/.test(t) && p[0] === r.id).length;
    answer = 503; r = await send('ann@example.test'); assert.equal(r.report.status, 'failed'); assert.equal(r.report.retry, true); assert.equal(kept(), 1);
    answer = 429; r = await send('ann@example.test'); assert.equal(r.report.status, 'failed'); assert.equal(r.report.retry, true); assert.equal(kept(), 1);
    answer = 'throw'; r = await send('ann@example.test'); assert.equal(r.report.status, 'failed'); assert.equal(r.report.retry, true); assert.equal(kept(), 1);
    answer = 200;
    // a bounce on the suppression list (any letter case): kept back, and the reason given
    kvs['store.emails.supp'] = [{ a: 'ANN@example.test', k: 'Bounced' }]; calls = 0;
    r = await send('ann@example.test'); assert.ok(r.id > 100); assert.equal(r.report.status, 'suppressed'); assert.equal(r.report.reason, 'bounced'); assert.equal(rows[r.id].status, 'suppressed'); assert.equal(calls, 0);
    // a spam complaint stops marketing only: a receipt still goes
    kvs['store.emails.supp'] = [{ a: 'ann@example.test', k: 'Complained' }];
    r = await send('ann@example.test'); assert.equal(r.report.status, 'sent'); assert.equal(r.report.reason, undefined);
    kvs['store.emails.supp'] = [];
    // demo and mock traders
    r = await send('x@mock.fundedsky.test'); assert.equal(r.report.status, 'suppressed'); assert.equal(r.report.reason, 'demo');
    // test mode: only logged, or sent to the test address instead of the trader
    kvs['store.emails.rules'] = { test: true, testTo: '' };
    r = await send('ann@example.test'); assert.equal(r.report.status, 'test'); assert.equal(rows[r.id].status, 'test');
    kvs['store.emails.rules'] = { test: true, testTo: 'owner@example.test' };
    r = await send('ann@example.test'); assert.equal(r.report.status, 'sent'); assert.equal(r.report.testTo, true); assert.equal(rows[r.id].to, 'owner@example.test');
    kvs['store.emails.rules'] = {};
    // without a report object nothing changes for the caller
    const id = await M.sendT('order', 'ann@example.test', { order: 'FS-ORD-1' }, { uid: 9 }); assert.ok(id > 100);
  } finally { global.fetch = realFetch; delete process.env.RESEND_API_KEY; console.log = orig; console.error = origE; }
});

test('resend-receipt answers from what happened to the email: sent, queued for a retry, blocked, test mode, not sent', async () => {
  const TOKEN = 'fsky_fin_' + crypto.randomBytes(32).toString('base64url');
  const unbumps = [];
  STUBS = [
    [(t, p) => has('SELECT v FROM kv WHERE k=$1')(t) && p[0] === 'intercom.fin', { v: { hash: crypto.createHash('sha256').update(TOKEN).digest('hex') } }],
    [(t, p) => has('SELECT v FROM kv WHERE k=$1')(t) && p[0] === 'intercom.fin.actions', { v: { 'resend-receipt': true } }],
    [has("FROM integrations WHERE id='intercom'"), { enabled: true, config: { messengerSecret: 'dummy', enforced: 'Yes' } }],
    [has('SELECT * FROM users WHERE tid=$1'), { id: 9, tid: 'T-9', role: 'trader', status: 'active', settings: {}, email: 'ann@example.test' }],
    [has('SELECT * FROM orders WHERE code=$1 AND user_id=$2'), { id: 5, code: 'FS-ORD-5', user_id: 9, status: 'paid', paid_at: new Date(), provider: 'stripe', pay_method: 'Visa' }],
    [has("k='store.finance.settings'"), null],
    [has('INSERT INTO rate_counts'), { n: 1, left: 600 }],
    [has('UPDATE rate_counts SET n = GREATEST'), (t, p) => { unbumps.push(p[0]); return null; }],
    [has('INSERT INTO audit'), null],
    [has('UPDATE kv SET v=jsonb_set'), null]
  ];
  const F = require(S('finconn.js')); const P = require(S('payments.js')); const real = P.receiptMail;
  const call = async (outcome, id) => {
    P.receiptMail = async (o, prov, meth, opt) => { Object.assign(opt.report, outcome); return id; };
    unbumps.length = 0; const out = {};
    const res = { headersSent: false, set() { return res; }, status(c) { out.status = c; return res; }, json(b) { out.body = b; res.headersSent = true; return res; } };
    const req = { method: 'POST', params: { name: 'resend-receipt' }, query: {}, body: { user_id: 'T-9', order_code: 'FS-ORD-5' }, ip: '127.0.0.9', get: (h) => (String(h).toLowerCase() === 'authorization' ? 'Bearer ' + TOKEN : '') };
    await F.actRoute(req, res); return { status: out.status, body: out.body, back: unbumps.slice().sort() };
  };
  const BOTH = ['fin:rcpt:5', 'fin:rcptu:9'];
  try {
    let r = await call({ status: 'sent' }, 101); assert.equal(r.body.result, 'sent'); assert.equal(r.body.ok, true); assert.deepEqual(r.back, []);
    // kept for another try (Resend busy or out of reach): it arrives by itself, so it is queued and both counts stay taken
    r = await call({ status: 'failed', retry: true }, 102); assert.equal(r.body.result, 'queued'); assert.equal(r.body.ok, true); assert.match(r.body.message, /queued/); assert.deepEqual(r.back, []);
    // a final failure, and no email provider: not sent, both counts given back
    r = await call({ status: 'failed' }, 103); assert.equal(r.body.result, 'not_sent'); assert.equal(r.body.ok, false); assert.deepEqual(r.back, BOTH);
    r = await call({ status: 'logged' }, 104); assert.equal(r.body.result, 'not_sent'); assert.doesNotMatch(r.body.message, /test mode/); assert.deepEqual(r.back, BOTH);
    r = await call({ status: 'suppressed', reason: 'bounced' }, 105); assert.equal(r.body.result, 'email_blocked'); assert.equal(r.body.ok, false); assert.ok(!JSON.stringify(r.body).includes('ann@')); assert.deepEqual(r.back, BOTH);
    for (const o of [{ status: 'test' }, { status: 'sent', testTo: true }, { status: 'suppressed', reason: 'demo' }]) { r = await call(o, 106); assert.equal(r.body.result, 'test_mode', JSON.stringify(o)); assert.deepEqual(r.back, BOTH); }
  } finally { P.receiptMail = real; }
});

test.after(async () => { await db.pool.end().catch(() => {}); });
