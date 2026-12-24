#!/usr/bin/env node
// In-process checks that need no server and no database (db.js is stubbed; DATABASE_URL points nowhere, so a query that slips
// past the stubs fails instead of reaching a real database):
// - integrations.alert escapes &, < and > in the text it posts to Slack (so a ticket subject cannot post <!channel> or a link)
// - a Sky action that throws still writes its intercom.fin.action audit row (code and result only, never the error text)
// - mail.sendT's opt.report gets the outbox row's final status (sent, failed, logged, test, suppressed and why), while sendT still
//   returns the outbox id; the Resend call is answered by a stand-in fetch, never the real service
// - resend-receipt turns that into its answer, and gives the cooldown counts back only when nothing went out or will
// - password-reset and resend-verification do the same: "sent" only when the email went out; Forgot Password's hourly cap answers
//   limit with the real wait; auth.resetFor waits for the send, reports the cap, and never makes a link past it
// - a ticket or switch that could not be saved gives its hourly count back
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
  const audits = []; const backs = [];
  STUBS = [
    [(t, p) => has('SELECT v FROM kv WHERE k=$1')(t) && p[0] === 'intercom.fin', { v: { hash: crypto.createHash('sha256').update(TOKEN).digest('hex') } }],
    [(t, p) => has('SELECT v FROM kv WHERE k=$1')(t) && p[0] === 'intercom.fin.actions', { v: { 'email-notifications': true } }],
    [has("FROM integrations WHERE id='intercom'"), { enabled: true, config: { messengerSecret: 'dummy', enforced: 'Yes' } }],
    [has('SELECT * FROM users WHERE tid=$1'), { id: 9, tid: 'T-9', role: 'trader', status: 'active', settings: {}, email: 'a@example.test' }],
    [has('INSERT INTO rate_counts'), { n: 1, left: 3600 }],
    [has('UPDATE rate_counts SET n = GREATEST'), (t, p) => { backs.push(p[0]); return null; }],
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
  // the switch was not saved, so its hourly count is given back
  assert.deepEqual(backs, ['fin:notif:9']);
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
    [has('DELETE FROM rate_counts WHERE k=$1'), null],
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

// A Sky action call against stubbed SQL: the gate passes, trader id 9 (ann@example.test), counters from cnt (key -> { n, left }).
// Each rig has its own User ID (T-9<n>), since finconn keeps a 20-a-minute limit per User ID in memory.
let RIG = 0;
function skyRig(name, cnt, user, pend = new Set()) {
  const tid = 'T-9' + (++RIG);
  const TOKEN = 'fsky_fin_' + crypto.randomBytes(32).toString('base64url'); const backs = []; const audits = [];
  STUBS = [
    [(t, p) => has('SELECT v FROM kv WHERE k=$1')(t) && p[0] === 'intercom.fin', { v: { hash: crypto.createHash('sha256').update(TOKEN).digest('hex') } }],
    [(t, p) => has('SELECT v FROM kv WHERE k=$1')(t) && p[0] === 'intercom.fin.actions', { v: { [name]: true } }],
    [has("FROM integrations WHERE id='intercom'"), { enabled: true, config: { messengerSecret: 'dummy', enforced: 'Yes' } }],
    [has('SELECT * FROM users WHERE tid=$1'), Object.assign({ id: 9, tid, role: 'trader', status: 'active', verified: true, settings: {}, email: 'ann@example.test' }, user || {})],
    // the '<key>:pending' marker (finconn inTime) is kept in pend, so a rig behaves like rate_counts
    [has('INSERT INTO rate_counts'), (t, p) => { if (/:pending$/.test(p[0])) pend.add(p[0]); return cnt[p[0]] || { n: 1, left: 900 }; }],
    [has('UPDATE rate_counts SET n = GREATEST'), (t, p) => { backs.push(p[0]); return null; }],
    [has('DELETE FROM rate_counts WHERE k=$1'), (t, p) => { pend.delete(p[0]); return null; }],
    [has('FROM rate_counts WHERE k=$1'), (t, p) => (pend.has(p[0]) ? { n: 1, left: 800 } : null)],
    [has('INSERT INTO audit'), (t, p) => { audits.push(Object.assign({ _action: p[1] }, p[3])); return null; }],
    [has('UPDATE kv SET v=jsonb_set'), null]
  ];
  const F = require(S('finconn.js'));
  return async (body) => {
    backs.length = 0; audits.length = 0; const out = {};
    const res = { headersSent: false, set() { return res; }, status(c) { out.status = c; return res; }, json(b) { out.body = b; res.headersSent = true; return res; } };
    const req = { method: 'POST', params: { name }, query: {}, body: Object.assign({ user_id: tid }, body || {}), ip: '127.0.0.9', get: (h) => (String(h).toLowerCase() === 'authorization' ? 'Bearer ' + TOKEN : '') };
    // live arrays: a late send's own handling (count given back, late audit row) shows up in them after the answer
    await F.actRoute(req, res); return { status: out.status, body: out.body, back: backs, audit: audits };
  };
}

test('password-reset says "sent" only when the email went out, and gives the real wait at the hourly cap', async () => {
  const A = require(S('auth.js')); const real = { resetFor: A.resetFor, resetWait: A.resetWait };
  const cnt = {}; const call = skyRig('password-reset', cnt);
  let outcome = {}; let wait = 0; let calls = 0;
  A.resetFor = async (u) => { calls++; assert.equal(u.id, 9); return Object.assign({}, outcome); };
  A.resetWait = async () => wait;
  const BACK = ['fin:pwreset:9'];
  try {
    let r = await (outcome = { status: 'sent' }, call()); assert.equal(r.status, 200); assert.equal(r.body.result, 'sent'); assert.equal(r.body.ok, true); assert.match(r.body.message, /I sent a password reset link to a\*\*\*@example\.test/); assert.deepEqual(r.back, []);
    assert.ok(!JSON.stringify(r.body).includes('ann@'));
    // Forgot Password's cap: nothing sent, never "I sent", the cap's own wait, Sky's count given back, audited as limit
    r = await (outcome = { status: 'capped', left: 41 * 60 }, call()); assert.equal(r.body.result, 'limit'); assert.equal(r.body.ok, false);
    assert.doesNotMatch(r.body.message, /I sent/); assert.match(r.body.message, /about 41 minutes/); assert.match(r.body.message, /inbox and spam/); assert.deepEqual(r.back, BACK);
    assert.equal(r.audit.find((m) => m.action === 'password-reset').result, 'limit');
    r = await (outcome = { status: 'capped', left: 3599 }, call()); assert.match(r.body.message, /about an hour/);
    // no email provider, a final failure (reset emails are never retried), template off: not sent, count back
    for (const o of [{ status: 'logged' }, { status: 'failed' }, { status: 'off' }]) { r = await (outcome = o, call()); assert.equal(r.body.result, 'not_sent', JSON.stringify(o)); assert.equal(r.body.ok, false); assert.doesNotMatch(r.body.message, /I sent/); assert.deepEqual(r.back, BACK); }
    r = await (outcome = { status: 'suppressed', reason: 'demo' }, call()); assert.equal(r.body.result, 'test_mode'); assert.deepEqual(r.back, BACK);
    // inside Sky's 15 minutes: "already sent", no new send, and the wait is the longer of the cooldown and the hourly cap
    calls = 0; cnt['fin:pwreset:9'] = { n: 2, left: 5 * 60 };
    wait = 0; r = await call(); assert.equal(r.body.result, 'already_sent'); assert.match(r.body.message, /about 5 minutes/); assert.equal(calls, 0);
    wait = 33 * 60; r = await call(); assert.match(r.body.message, /about 33 minutes/); assert.equal(calls, 0);
  } finally { Object.assign(A, real); }
});

test('resend-verification says "sent" only when the code went out', async () => {
  const A = require(S('auth.js')); const real = A.resendVerify;
  const cnt = {}; const call = skyRig('resend-verification', cnt, { verified: false });
  let outcome = {}; A.resendVerify = async (req, opt) => { Object.assign(opt.report, outcome); return { ok: true }; };
  try {
    let r = await (outcome = { status: 'sent' }, call()); assert.equal(r.body.result, 'sent'); assert.deepEqual(r.back, []);
    for (const o of [{ status: 'logged' }, { status: 'failed' }, { status: 'off' }]) { r = await (outcome = o, call()); assert.equal(r.body.result, 'not_sent', JSON.stringify(o)); assert.doesNotMatch(r.body.message, /I sent/); assert.deepEqual(r.back, ['fin:verify:9']); }
    r = await (outcome = { status: 'suppressed', reason: 'demo' }, call()); assert.equal(r.body.result, 'test_mode'); assert.deepEqual(r.back, ['fin:verify:9']);
  } finally { A.resendVerify = real; }
});

test('open-ticket: a ticket that could not be opened gives its hourly count back', async () => {
  const Sup = require(S('support.js')); const real = { openTicket: Sup.openTicket, topic: Sup.topic };
  const call = skyRig('open-ticket', {});
  Sup.topic = async () => 'General'; Sup.openTicket = async () => { throw new Error('boom'); };
  const orig = console.error; console.error = () => {};
  try { const r = await call({ subject: 'Help', summary: 'Need help' }); assert.equal(r.status, 500); assert.deepEqual(r.back, ['fin:ticket:9']); } finally { Object.assign(Sup, real); console.error = orig; }
});

test('auth.resetFor: waits for the send and reports it; at the hourly cap no link is made and the wait is reported', async () => {
  const A = require(S('auth.js')); const M = require(S('mail.js')); const realSend = M.sendT;
  let bumpTo = { n: 1, left: 3600 }; const made = []; let sent = null;
  STUBS = [
    [has('INSERT INTO rate_counts'), (t, p) => { assert.match(p[0], /^forgot:[0-9a-f]{32}$/); return bumpTo; }],
    [has("UPDATE tokens SET used=true WHERE user_id=$1 AND kind='reset'"), (t, p) => { made.push('withdraw'); return null; }],
    [has('INSERT INTO tokens'), (t, p) => { made.push('token'); return null; }],
    [has('FROM rate_counts WHERE k=$1'), (t, p) => peekTo]
  ];
  let peekTo = null;
  M.sendT = async (key, to, vars, opt) => { sent = { key, to, report: opt.report }; opt.report.status = 'sent'; return 7; };
  try {
    let r = await A.resetFor({ id: 9, email: 'Ann@Example.test', status: 'active', first: 'Ann' });
    assert.deepEqual(r, { status: 'sent' }); assert.equal(sent.key, 'pwreset'); assert.equal(sent.to, 'ann@example.test'); assert.deepEqual(made, ['withdraw', 'token']);
    made.length = 0; sent = null; bumpTo = { n: 4, left: 1500 };
    r = await A.resetFor({ id: 9, email: 'ann@example.test', status: 'active', first: 'Ann' });
    assert.deepEqual(r, { status: 'capped', left: 1500 }); assert.deepEqual(made, [], 'no link made or withdrawn past the cap'); assert.equal(sent, null);
    // a closed profile gets nothing (Sky never finds one, but resetFor does not rely on that)
    r = await A.resetFor({ id: 9, email: 'ann@example.test', status: 'banned' }); assert.equal(r.status, 'off'); assert.equal(sent, null);
    // the wait at the cap (3 an hour), 0 below it
    peekTo = { n: 3, left: 1200 }; assert.equal(await A.resetWait('ann@example.test'), 1200);
    peekTo = { n: 2, left: 1200 }; assert.equal(await A.resetWait('ann@example.test'), 0);
    peekTo = null; assert.equal(await A.resetWait('ann@example.test'), 0);
    // the public form is unchanged: the same answer whatever happens to the email
    bumpTo = { n: 9, left: 100 };
    STUBS.push([has('SELECT * FROM users WHERE email=$1'), { id: 9, email: 'ann@example.test', status: 'active' }]);
    assert.deepEqual(await A.forgot({ body: { email: 'ann@example.test' } }), { ok: true });
    assert.deepEqual(await A.forgot({ body: { email: 'nobody@example.test' } }).catch(() => ({ ok: true })), { ok: true });
  } finally { M.sendT = realSend; }
});

// ---------- a slow Resend: Sky's answer deadline (finconn inTime, D.sendWait) ----------
// Intercom gives a connector 15 seconds in all. These run the real auth.resetFor / auth.resendVerify and mail.sendT against stubbed
// SQL, with a stand-in fetch for Resend that answers late (never the real service; RESEND_API_KEY is a stand-in, not a key).
// slowResend(ms, how): how is a status code (Resend's answer), 'timeout' (a TimeoutError: Resend may have taken it) or 'refused'
// (ECONNREFUSED: never reached). Returns the calls so a test can see the signal Resend was given.
function slowResend(ms, how) {
  const calls = [];
  global.fetch = (url, o) => {
    if (!String(url).startsWith('https://api.resend.com/')) return Promise.reject(new Error('unexpected fetch ' + url));
    const call = { at: Date.now(), signal: o.signal }; calls.push(call);
    return new Promise((ok, no) => setTimeout(() => {
      call.abortedAtAnswer = !!(o.signal && o.signal.aborted);
      if (how === 'timeout') return no(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }));
      if (how === 'refused') return no(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));
      ok({ ok: how < 300, status: how, json: async () => (how < 300 ? { id: 'stand-in' } : { message: 'refused' }) });
    }, ms));
  };
  return calls;
}
// the extra SQL the real send path needs (tokens, the email settings, the outbox), added to a skyRig's stubs
function mailStubs(outbox) {
  STUBS.unshift(
    // the email settings and company details (none saved); the connector's own kv rows fall through to the rig's stubs
    [(t, p) => has('SELECT v FROM kv WHERE k=$1')(t) && !/^intercom\.fin/.test(String(p[0])), null],
    [has('UPDATE tokens SET used=true'), null], [has('INSERT INTO tokens'), null],
    [has('FROM email_suppressions'), null], [has('SELECT * FROM integrations'), []],
    [has('FROM users WHERE id=$1'), { id: 9, country: 'US', settings: {} }],
    [has('INSERT INTO outbox'), (t, p) => { outbox.push({ template: p[3], status: p[4] }); return { id: 500 + outbox.length }; }],
    [has('UPDATE outbox SET status=$2'), (t, p) => { outbox[p[0] - 501].status = p[1]; return null; }],
    [has('UPDATE outbox SET'), null]
  );
}
const waitFor = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((ok) => setTimeout(ok, 20)); } return fn(); };
const quiet = async (fn) => { const l = console.log; const e = console.error; console.log = () => {}; console.error = () => {}; try { return await fn(); } finally { console.log = l; console.error = e; } };

test('password-reset with a Resend that takes 12 s: Sky is answered in about 10 s, honestly, and the late send is audited', async () => {
  const F = require(S('finconn.js')); const I = require(S('integrations.js'));
  assert.equal(F.D.sendWait, 10000, 'the real deadline: 10 s, inside Intercom\'s 15');
  const realFetch = global.fetch; process.env.RESEND_API_KEY = 'stand-in-not-a-key';
  const pend = new Set(); const cnt = {}; const outbox = [];
  const call = skyRig('password-reset', cnt, {}, pend); mailStubs(outbox); I.bust();
  const calls = slowResend(12000, 200);
  try {
    await quiet(async () => {
      const t0 = Date.now(); const r = await call(); const took = Date.now() - t0;
      assert.ok(took >= 9500 && took < 10600, 'answered at ' + took + ' ms');
      assert.equal(r.status, 200); assert.equal(r.body.ok, false); assert.equal(r.body.result, 'slow');
      assert.match(r.body.message, /taking longer than usual/); assert.match(r.body.message, /check your inbox/i); assert.doesNotMatch(r.body.message, /I sent|was sent|queued/);
      assert.deepEqual(r.back, [], 'the cooldown stays taken: the email may still arrive');
      assert.ok(pend.has('fin:pwreset:9:pending'), 'marked as not settled');
      assert.equal(r.audit.find((m) => m.action === 'password-reset').result, 'slow');
      // the send goes on with the ordinary 15 s Resend limit (not cut at Sky's 10 s) and goes out at 12 s
      assert.ok(await waitFor(() => outbox[0] && outbox[0].status === 'sent', 4000), 'the late send finished');
      assert.equal(calls.length, 1); assert.equal(calls[0].abortedAtAnswer, false);
      assert.ok(await waitFor(() => !pend.has('fin:pwreset:9:pending'), 1000), 'settled as sent: marker cleared');
      assert.ok(await waitFor(() => r.audit.some((m) => m._action === 'intercom.fin.action.late'), 1000));
      assert.deepEqual(r.audit.find((m) => m._action === 'intercom.fin.action.late'), { _action: 'intercom.fin.action.late', action: 'password-reset', result: 'sent' });
      assert.deepEqual(r.back, [], 'sent: the count stays taken');
    });
  } finally { global.fetch = realFetch; delete process.env.RESEND_API_KEY; }
});

test('a late or unsure send: never "sent", the cap stays honest, a second ask is told it may still be on its way', async () => {
  const F = require(S('finconn.js')); const I = require(S('integrations.js')); const real = F.D.sendWait;
  const realFetch = global.fetch; process.env.RESEND_API_KEY = 'stand-in-not-a-key';
  F.D.sendWait = 300;
  const run = async (name, how, ms, user) => {
    const pend = new Set(); const cnt = {}; const outbox = [];
    const call = skyRig(name, cnt, user || {}, pend); mailStubs(outbox); I.bust(); slowResend(ms, how);
    const t0 = Date.now(); const r = await call(); r.took = Date.now() - t0;
    const k = name === 'password-reset' ? 'fin:pwreset:9' : 'fin:verify:9';
    // the late send ends (the outbox row leaves 'queued'), then its own handling and the late audit row run
    await waitFor(() => outbox[0] && outbox[0].status !== 'queued', ms + 2000);
    await waitFor(() => r.audit.some((m) => m._action === 'intercom.fin.action.late'), 1000);
    return Object.assign(r, { pend, cnt, k, call, late: (r.audit.find((m) => m._action === 'intercom.fin.action.late') || {}).result });
  };
  try {
    await quiet(async () => {
      for (const name of ['password-reset', 'resend-verification']) {
        const user = name === 'resend-verification' ? { verified: false } : {};
        // Resend times out after the answer (it may have the email): count kept, marker kept, the late outcome audited as unsure
        let r = await run(name, 'timeout', 700, user);
        assert.ok(r.took < 700, name + ' answered at ' + r.took + ' ms'); assert.equal(r.body.result, 'slow'); assert.equal(r.body.ok, false);
        assert.doesNotMatch(r.body.message, /I sent|was sent|queued/);
        assert.equal(r.late, 'slow', name); assert.deepEqual(r.back, [], name + ': not refunded, it may still arrive'); assert.ok(r.pend.has(r.k + ':pending'));
        // asked again inside the cooldown: not "already sent", but "may still be on its way", with the wait
        r.cnt[r.k] = { n: 2, left: 14 * 60 }; const again = await r.call();
        assert.equal(again.body.result, 'still_sending', name); assert.equal(again.body.ok, false); assert.match(again.body.message, /may still be on its way/); assert.match(again.body.message, /about 14 minutes/);
        assert.doesNotMatch(again.body.message, /already sent/i);
        // Resend refuses it after the answer (a sure "not sent"): the count is given back so the trader can ask again
        r = await run(name, 422, 700, user);
        assert.equal(r.body.result, 'slow'); assert.equal(r.late, 'not_sent', name); assert.ok(await waitFor(() => r.back.includes(r.k), 500), name + ' refunded'); assert.ok(!r.pend.has(r.k + ':pending'));
        // never reached Resend at all (connection refused) after the answer: also a sure "not sent"
        r = await run(name, 'refused', 700, user);
        assert.equal(r.body.result, 'slow'); assert.equal(r.late, 'not_sent', name); assert.ok(await waitFor(() => r.back.includes(r.k), 500));
        // goes out after the answer: count kept, marker cleared, so a second ask is the usual "already sent" (now true)
        r = await run(name, 200, 700, user);
        assert.equal(r.body.result, 'slow'); assert.equal(r.late, 'sent', name); assert.deepEqual(r.back, []); assert.ok(!r.pend.has(r.k + ':pending'));
        r.cnt[r.k] = { n: 2, left: 600 }; const now = await r.call(); assert.equal(now.body.result, 'already_sent', name);
      }
      // within the deadline nothing changes: a quick send is "sent", a quick refusal is "not_sent" with the count back
      F.D.sendWait = 5000;
      let r = await run('password-reset', 200, 50); assert.equal(r.body.result, 'sent'); assert.equal(r.late, undefined); assert.ok(!r.pend.has(r.k + ':pending'));
      r = await run('password-reset', 422, 50); assert.equal(r.body.result, 'not_sent'); assert.deepEqual(r.back, ['fin:pwreset:9']);
      // a time-out inside the deadline is unsure, not "not sent": the honest slow answer, and the count stays taken
      r = await run('password-reset', 'timeout', 50); assert.equal(r.body.result, 'slow'); assert.deepEqual(r.back, []); assert.ok(r.pend.has(r.k + ':pending'));
    });
  } finally { F.D.sendWait = real; global.fetch = realFetch; delete process.env.RESEND_API_KEY; }
});

test('resend-receipt with a slow send: answered by the deadline, counts kept while it may arrive, given back only when it surely did not', async () => {
  const F = require(S('finconn.js')); const P = require(S('payments.js')); const realMail = P.receiptMail; const real = F.D.sendWait;
  F.D.sendWait = 300;
  const pend = new Set(); const cnt = {}; const call = skyRig('resend-receipt', cnt, {}, pend);
  STUBS.unshift([has('SELECT * FROM orders WHERE code=$1 AND user_id=$2'), { id: 5, code: 'FS-ORD-5', user_id: 9, status: 'paid', paid_at: new Date(), provider: 'stripe', pay_method: 'Visa' }], [has("k='store.finance.settings'"), null]);
  const slowMail = (ms, outcome, id) => { let done; const fin = new Promise((ok) => { done = ok; }); P.receiptMail = (o, prov, meth, opt) => new Promise((ok) => setTimeout(() => { Object.assign(opt.report, outcome); ok(id); done(); }, ms)); return fin; };
  const BOTH = ['fin:rcpt:5', 'fin:rcptu:9'];
  try {
    await quiet(async () => {
      for (const [outcome, id, back, late] of [[{ status: 'failed', retry: true }, 7, [], 'queued'], [{ status: 'failed', unsure: true }, 7, [], 'slow'], [{ status: 'failed' }, 7, BOTH, 'not_sent'], [{ status: 'sent' }, 7, [], 'sent']]) {
        pend.clear(); const fin = slowMail(700, outcome, id);
        const t0 = Date.now(); const r = await call({ order_code: 'FS-ORD-5' });
        assert.ok(Date.now() - t0 < 700); assert.equal(r.body.result, 'slow', JSON.stringify(outcome)); assert.equal(r.body.ok, false); assert.match(r.body.message, /taking longer than usual/); assert.match(r.body.message, /Dashboard > Billing/);
        await fin; await waitFor(() => r.audit.some((m) => m._action === 'intercom.fin.action.late'), 1000);
        assert.equal(r.audit.find((m) => m._action === 'intercom.fin.action.late').result, late, JSON.stringify(outcome));
        assert.deepEqual(r.back.slice().sort(), back, JSON.stringify(outcome)); assert.equal(pend.has('fin:rcpt:5:pending'), late === 'slow');
      }
      // asked again while the unsure one may still arrive: not "already sent"
      pend.add('fin:rcpt:5:pending'); cnt['fin:rcpt:5'] = { n: 2, left: 500 };
      const again = await call({ order_code: 'FS-ORD-5' }); assert.equal(again.body.result, 'still_sending'); assert.equal(again.body.ok, false); assert.doesNotMatch(again.body.message, /already sent/i);
    });
  } finally { P.receiptMail = realMail; F.D.sendWait = real; }
});

test('mail: a time-out or cut-off send is unsure (Resend may have it); a connection never made is not', async () => {
  const M = require(S('mail.js')); const I = require(S('integrations.js'));
  const outbox = [];
  STUBS = [
    [has('SELECT v FROM kv WHERE k=$1'), null], [has('FROM email_suppressions'), null], [has('SELECT * FROM integrations'), []],
    [has('FROM users WHERE id=$1'), { id: 9, country: 'US', settings: {} }],
    [has('INSERT INTO outbox'), (t, p) => { outbox.push(p[4]); return { id: 700 + outbox.length }; }],
    [has('UPDATE outbox SET'), null]
  ];
  I.bust(); const realFetch = global.fetch; process.env.RESEND_API_KEY = 'stand-in-not-a-key';
  try {
    await quiet(async () => {
      for (const [how, unsure] of [['timeout', true], ['refused', undefined], [503, undefined]]) {
        slowResend(10, how); const report = {};
        await M.sendT('pwreset', 'ann@example.test', { first_name: 'Ann', url: 'https://x.example/reset-password?token=t' }, { uid: 9, report });
        assert.equal(report.status, 'failed', String(how)); assert.equal(report.unsure, unsure, String(how)); assert.equal(report.retry, undefined, 'reset emails are never retried');
      }
    });
  } finally { global.fetch = realFetch; delete process.env.RESEND_API_KEY; }
});

test.after(async () => { await db.pool.end().catch(() => {}); });
