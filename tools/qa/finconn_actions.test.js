#!/usr/bin/env node
// Tests for the Sky actions (server/finconn.js, POST /api/intercom/fin/actions/<name>), against a running local lane.
//
//   FS_PORT=8104 DATABASE_URL=postgres://postgres@localhost:5433/fs_skyact \
//     FS_ADMIN_TOKEN=<admin> FS_SUPPORT_TOKEN=<support> FS_TRADER_TOKEN=<trader> node --test tools/qa/finconn_actions.test.js
//
// Local only: refuses any database that is not fs_<lane> on localhost, and NODE_ENV=production. Session tokens come from
// tools/dev/test-sessions.local.md (FS_ADMIN_TOKEN is needed for the switch tests; without it the switches are set in the database).
// Emails only reach the outbox: locally there is no Resend key, and the test traders have *.fundedsky.test addresses (suppressed),
// so resend-receipt, password-reset and resend-verification answer test_mode here (their "sent" answers are in finconn_unit.test.js). The suppression-list case puts trader E's address on the list and takes it off again.
// It saves and puts back: the connector's kv rows, the Intercom integrations row, Finance's receipt switch, the email suppression
// list, and the test traders' status, verified flag and settings. It deletes what it made: outbox rows, reset and verify tokens,
// tickets, audit rows and the cooldown counters. Per-trader limits live in the server's memory: run it once per server start (bash tools/dev/lane.sh up <name>).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const path = require('path');

const URL0 = process.env.DATABASE_URL || '';
if (process.env.NODE_ENV === 'production' || !/^postgres:\/\/[^@]*@(localhost|127\.0\.0\.1)(:\d+)?\/fs_[a-z0-9_]+$/.test(URL0)) {
  console.error('finconn_actions.test: set DATABASE_URL to a local lane database (postgres://postgres@localhost:5433/fs_<lane>).'); process.exit(1);
}
const PORT = +(process.env.FS_PORT || 0); if (!(PORT >= 8101 && PORT <= 8199)) { console.error('finconn_actions.test: set FS_PORT to the lane port (8101-8199).'); process.exit(1); }
const db = require(path.join(__dirname, '..', '..', 'server', 'db.js'));
const ACT = '/api/intercom/fin/actions/';
const NAMES = ['resend-receipt', 'password-reset', 'resend-verification', 'identity-link', 'open-ticket', 'two-step-reminder', 'email-notifications'];
// A: the happy paths, a *.fundedsky.test trader picked in test.before (never a fixed id: the local database is made again at times).
const A = { id: 0, tid: '', sess: '' };
let B = null; let D = null; let E = null; let F = null; let G = null; // B: a second mock trader (cooldowns, suspended); D: a third one (per-trader rate limit); E: a fourth with a paid order (suppression list); F: one with a paid $0 order; G: Forgot Password's hourly cap

function req(method, p, headers, body) {
  return new Promise((ok, no) => {
    const data = body == null ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: Object.assign({ Host: 'fundedsky.localhost:' + PORT }, data != null ? { 'Content-Type': 'application/json' } : {}, headers || {}) }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { j = null; } ok({ status: res.statusCode, headers: res.headers, text: b, json: j }); });
    });
    r.on('error', no); r.end(data == null ? undefined : data);
  });
}
let TOKEN = '';
const act = (name, body, tok) => req('POST', ACT + name, tok === null ? {} : { Authorization: 'Bearer ' + (tok || TOKEN) }, body || {});
const adm = (p, sess, body) => req('POST', '/api/admin' + p, { Host: 'admin.fundedsky.localhost:' + PORT, Origin: 'http://admin.fundedsky.localhost:' + PORT, Cookie: 'fs_sess=' + sess }, body || {});
const outboxSince = (uid, tpl) => db.all('SELECT * FROM outbox WHERE user_id=$1 AND template=$2 AND id > $3 ORDER BY id', [uid, tpl, saved.maxOut]);

const saved = { kv: null, acts: null, ic: null, fin: null, supp: null, users: [], maxOut: 0, maxTicket: 0, orders: [] };
// Order codes the product makes (core.ordCode: FS-ORD-<number>). Sky uppercases what it is given, so a hand-made fixture code with
// lower-case letters (FS-ORD-QSximpby) can never be found and is not a receipt case.
const PAID_A = "user_id=$1 AND status='paid' AND paid_at IS NOT NULL AND provider NOT IN ('none') AND code ~ '^FS-ORD-[0-9]+$'"; const START = new Date();
const clearCounters = (ids) => db.q("DELETE FROM rate_counts WHERE k ~ ('^fin:[a-z]+:(' || $1 || ')$') OR k LIKE 'fin:rcpt:%'", [ids.join('|')]);
test.before(async () => {
  // A must have a *.fundedsky.test address (mail.deliver suppresses those, so resend-receipt answers test_mode): the user behind
  // FS_TRADER_TOKEN when it has one, else the first active such trader, preferring one with two paid orders
  const tok = process.env.FS_TRADER_TOKEN || ''; const h = crypto.createHash('sha256').update(tok).digest('hex');
  const qa = (tok && await db.one("SELECT u.id, u.tid FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.role='trader' AND u.status='active' AND u.email LIKE '%.fundedsky.test' AND s.token IN ($1,$2) LIMIT 1", [tok, h]))
    || await db.one("SELECT u.id, u.tid FROM users u WHERE u.role='trader' AND u.status='active' AND u.email LIKE '%.fundedsky.test' ORDER BY ((SELECT count(*) FROM orders o WHERE " + PAID_A.replace('user_id=$1', 'o.user_id=u.id') + ") >= 2) DESC, u.id LIMIT 1");
  if (!qa) throw new Error('finconn_actions.test: no active trader with a *.fundedsky.test address in this database.');
  A.id = qa.id; A.tid = qa.tid;
  // Forgot Password's own cap (auth.resetMail: 3 an hour per address, kept in rate_counts as forgot:<hash>) would make a re-run within
  // the hour send nothing; the cap has its own test (auth_night A3), so A's counter is cleared before and after
  A.forgotKey = 'forgot:' + crypto.createHash('sha256').update(String((await db.one('SELECT email FROM users WHERE id=$1', [A.id])).email).toLowerCase()).digest('hex').slice(0, 32);
  await db.q('DELETE FROM rate_counts WHERE k=$1', [A.forgotKey]);
  // A's own short-lived dashboard session (open-ticket: the trader sees the ticket), deleted at the end
  A.sess = 'qa-fa-' + crypto.randomBytes(16).toString('hex'); await db.q("INSERT INTO sessions(token,user_id,ua,ip,expires_at,hashed) VALUES($1,$2,'finconn_actions.test','127.0.0.1',now()+interval '1 hour',true)", [crypto.createHash('sha256').update(A.sess).digest('hex'), A.id]);
  // the receipt test needs two paid orders of A's (the second for the per-trader cap): any missing are made here, marked fulfilled
  // (so payments.sweepUnfulfilled leaves them alone), and deleted at the end
  const have = (await db.one('SELECT count(*)::int n FROM orders WHERE ' + PAID_A, [A.id])).n;
  for (let i = have; i < 2; i++) saved.orders.push((await db.one("INSERT INTO orders(code,user_id,kind,lines,subtotal,total,status,pay_method,provider,paid_at,meta) VALUES('FS-ORD-' || nextval('seq_order'),$1,'evaluation',$2,25,25,'paid','Test Card','test',now(),'{\"fulfilled\":true}') RETURNING id, code", [A.id, JSON.stringify([{ kind: 'plan', label: '$5K Starter · Evaluation', amount: 25 }])])));
  B = await db.one("SELECT id, tid FROM users WHERE role='trader' AND status='active' AND email LIKE '%.fundedsky.test' AND id<>$1 ORDER BY id LIMIT 1", [A.id]);
  D = await db.one("SELECT id, tid FROM users WHERE role='trader' AND status='active' AND email LIKE '%.fundedsky.test' AND id NOT IN ($1,$2) ORDER BY id LIMIT 1", [A.id, B.id]);
  E = await db.one("SELECT u.id, u.tid FROM users u WHERE u.role='trader' AND u.status='active' AND u.email LIKE '%.fundedsky.test' AND u.id NOT IN ($1,$2,$3) AND EXISTS (SELECT 1 FROM orders o WHERE o.user_id=u.id AND o.status='paid' AND o.paid_at IS NOT NULL AND o.provider NOT IN ('none')) ORDER BY u.id LIMIT 1", [A.id, B.id, D.id]);
  F = await db.one("SELECT u.id, u.tid FROM users u WHERE u.role='trader' AND u.status='active' AND u.id NOT IN ($1,$2,$3,$4) AND EXISTS (SELECT 1 FROM orders o WHERE o.user_id=u.id AND o.status='paid' AND o.paid_at IS NOT NULL AND o.provider='none') ORDER BY u.id LIMIT 1", [A.id, B.id, D.id, E.id]);
  saved.kv = await db.one("SELECT v FROM kv WHERE k='intercom.fin'");
  saved.acts = await db.one("SELECT v FROM kv WHERE k='intercom.fin.actions'");
  saved.ic = await db.one("SELECT * FROM integrations WHERE id='intercom'");
  saved.fin = await db.one("SELECT v FROM kv WHERE k='store.finance.settings'");
  // the suppression list is the table email_suppressions (it was the kv list store.emails.supp)
  saved.supp = { v: (await db.all('SELECT email AS a, kind AS k, why, src, d, created_at FROM email_suppressions ORDER BY id')) };
  G = await db.one("SELECT id, tid FROM users WHERE role='trader' AND status='active' AND email LIKE '%.fundedsky.test' AND id <> ALL($1) ORDER BY id LIMIT 1", [[A.id, B.id, D.id, E.id].concat(F ? [F.id] : [])]);
  // B's and G's too (the suspended test asks for a reset for B; G is the cap test)
  for (const x of [B, G]) { x.forgotKey = 'forgot:' + crypto.createHash('sha256').update(String((await db.one('SELECT email FROM users WHERE id=$1', [x.id])).email).toLowerCase()).digest('hex').slice(0, 32); await db.q('DELETE FROM rate_counts WHERE k=$1', [x.forgotKey]); }
  saved.users = await db.all('SELECT id, status, verified, settings FROM users WHERE id = ANY($1)', [[A.id, B.id, D.id, E.id, G.id].concat(F ? [F.id] : [])]);
  saved.maxOut = (await db.one('SELECT COALESCE(max(id),0)::int n FROM outbox')).n;
  saved.maxTicket = (await db.one('SELECT COALESCE(max(id),0)::int n FROM tickets')).n;
  await clearCounters([A.id, B.id, D.id, E.id, G.id].concat(F ? [F.id] : []));
});
test.after(async () => {
  const put = (k, row) => (row ? db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(row.v)]) : db.q('DELETE FROM kv WHERE k=$1', [k]));
  await put('intercom.fin', saved.kv); await put('intercom.fin.actions', saved.acts); await put('store.finance.settings', saved.fin); await setSupp(saved.supp.v, true);
  if (saved.ic) await db.q('UPDATE integrations SET config=$2, enabled=$3 WHERE id=$1', ['intercom', saved.ic.config, saved.ic.enabled]); else await db.q("DELETE FROM integrations WHERE id='intercom'");
  for (const u of saved.users) await db.q('UPDATE users SET status=$2, verified=$3, settings=$4 WHERE id=$1', [u.id, u.status, u.verified, JSON.stringify(u.settings)]);
  const ids = saved.users.map((u) => u.id);
  for (const x of [A, B, G]) if (x && x.forgotKey) await db.q('DELETE FROM rate_counts WHERE k=$1', [x.forgotKey]);
  if (A.sess) await db.q('DELETE FROM sessions WHERE token=$1', [crypto.createHash('sha256').update(A.sess).digest('hex')]);
  if (saved.orders.length) { await db.q('DELETE FROM mk_events WHERE order_code = ANY($1)', [saved.orders.map((o) => o.code)]).catch(() => {}); await db.q('DELETE FROM orders WHERE id = ANY($1)', [saved.orders.map((o) => o.id)]); }
  await db.q('DELETE FROM outbox WHERE id > $1 AND user_id = ANY($2)', [saved.maxOut, ids]);
  await db.q("DELETE FROM tokens WHERE user_id = ANY($1) AND kind IN ('reset','verify') AND created_at >= $2", [ids, START]);
  await db.q('DELETE FROM ticket_msgs WHERE ticket_id IN (SELECT id FROM tickets WHERE id > $1 AND user_id = ANY($2))', [saved.maxTicket, ids]);
  await db.q('DELETE FROM tickets WHERE id > $1 AND user_id = ANY($2)', [saved.maxTicket, ids]);
  await db.q("DELETE FROM audit WHERE action LIKE 'intercom.fin%' AND created_at >= $1", [START]);
  await clearCounters(ids);
  TOKEN = ''; await db.pool.end();
});

test('not set up, wrong token, wrong method, not enforced', async () => {
  await db.q("DELETE FROM kv WHERE k='intercom.fin'");
  assert.equal((await act('password-reset', { user_id: A.tid }, 'fsky_fin_' + 'x'.repeat(43))).status, 503);
  TOKEN = 'fsky_fin_' + crypto.randomBytes(32).toString('base64url');
  await db.q("INSERT INTO kv(k,v) VALUES('intercom.fin',$1)", [JSON.stringify({ hash: crypto.createHash('sha256').update(TOKEN).digest('hex'), tail: TOKEN.slice(-4), at: new Date().toISOString(), by: null })]);
  await db.q("INSERT INTO integrations(id,config,enabled) VALUES('intercom',$1,true) ON CONFLICT (id) DO UPDATE SET config=$1, enabled=true", [JSON.stringify({ appId: 'localtest', messengerSecret: 'dummy-not-a-key', enforced: 'No' })]);
  const r0 = await act('password-reset', { user_id: A.tid }, null); assert.equal(r0.status, 401); assert.equal(r0.json.ok, false);
  assert.equal((await act('password-reset', { user_id: A.tid }, 'fsky_fin_' + 'A'.repeat(43))).status, 401);
  const g = await req('GET', ACT + 'password-reset?user_id=' + A.tid, { Authorization: 'Bearer ' + TOKEN }); assert.equal(g.status, 405); assert.equal(g.headers.allow, 'POST');
  const ne = await act('password-reset', { user_id: A.tid }); assert.equal(ne.status, 503); assert.match(ne.json.message, /Messenger Security/);
  await db.q("UPDATE integrations SET config=$1 WHERE id='intercom'", [JSON.stringify({ appId: 'localtest', messengerSecret: 'dummy-not-a-key', enforced: 'Yes' })]);
  const unk = await act('change-email', { user_id: A.tid }); assert.equal(unk.status, 404);
  assert.equal((await outboxSince(A.id, 'pwreset')).length, 0, 'nothing sent');
});

test('every action is off by default: 403 "This action is turned off."', async () => {
  await db.q("DELETE FROM kv WHERE k='intercom.fin.actions'");
  for (const n of NAMES) { const r = await act(n, { user_id: A.tid }); assert.equal(r.status, 403, n); assert.equal(r.json.ok, false); assert.equal(r.json.message, 'This action is turned off.'); }
  assert.equal((await outboxSince(A.id, 'pwreset')).length, 0);
});

test('switches: admin only, audited, then all on', async () => {
  for (const k of ['FS_SUPPORT_TOKEN', 'FS_TRADER_TOKEN']) {
    if (!process.env[k]) continue;
    const r = await adm('/integrations/intercom/fin/action', process.env[k], { name: 'password-reset', on: true });
    assert.ok([401, 403].includes(r.status), k + ' must be refused, got ' + r.status);
  }
  if (process.env.FS_ADMIN_TOKEN) {
    assert.equal((await adm('/integrations/intercom/fin/action', process.env.FS_ADMIN_TOKEN, { name: 'nope', on: true })).status, 400);
    assert.equal((await adm('/integrations/intercom/fin/action', process.env.FS_ADMIN_TOKEN, { name: 'password-reset', on: 'yes' })).status, 400);
    let last;
    for (const n of NAMES) { last = await adm('/integrations/intercom/fin/action', process.env.FS_ADMIN_TOKEN, { name: n, on: true }); assert.equal(last.status, 200, last.text); }
    assert.ok(last.json.actions.every((x) => x.on === true)); assert.match(last.json.actionsUrl, /\/api\/intercom\/fin\/actions$/);
    const au = await db.all("SELECT target, meta FROM audit WHERE action='intercom.fin.action.switch' AND created_at >= $1", [START]);
    assert.equal(au.length, NAMES.length);
  } else await db.q("INSERT INTO kv(k,v) VALUES('intercom.fin.actions',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify(Object.fromEntries(NAMES.map((n) => [n, true])))]);
});

test('unknown, staff and banned users: one generic 404', async () => {
  const staff = await db.one("SELECT tid FROM users WHERE role='admin' LIMIT 1");
  const banned = await db.one("SELECT tid FROM users WHERE role='trader' AND status='banned' LIMIT 1");
  const bodies = new Set();
  for (const id of ['T-0000000', '', staff && staff.tid, banned && banned.tid, String(A.id), 12345].filter((x) => x != null)) {
    const r = await act('password-reset', { user_id: id }); assert.equal(r.status, 404, JSON.stringify(id)); bodies.add(r.text);
  }
  const arr = await act('password-reset', { user_id: [A.tid] }); assert.equal(arr.status, 404); bodies.add(arr.text);
  assert.equal(bodies.size, 1);
});

const count = async (k) => ((await db.one('SELECT n FROM rate_counts WHERE k=$1', [k])) || { n: 0 }).n;
const setSupp = async (list, exact) => db.tx(async (t) => { await t.q('DELETE FROM email_suppressions');
  for (const x of list) await t.q('INSERT INTO email_suppressions(email,kind,why,src,d,created_at) VALUES($1,$2,$3,$4,$5,COALESCE($6::timestamptz, now())) ON CONFLICT ((lower(email))) DO NOTHING', [x.a, x.k || 'Bounced', x.why || '', (exact && x.src) || 'staff', x.d || null, (exact && x.created_at) || null]); });
test('resend-receipt: own paid order, test mode, cooldown, ownership, other states', async () => {
  const o = await db.one('SELECT id, code FROM orders WHERE ' + PAID_A + ' ORDER BY created_at DESC LIMIT 1', [A.id]);
  // locally nothing leaves (no Resend key, a *.fundedsky.test address): Sky must not say it was sent, and gives the counts back
  const r = await act('resend-receipt', { user_id: A.tid, order_code: o.code.toLowerCase() }); assert.equal(r.status, 200, r.text);
  assert.equal(r.json.ok, false); assert.equal(r.json.result, 'test_mode'); assert.match(r.json.message, /test mode/); assert.doesNotMatch(r.json.message, /Done|I sent/);
  const email = (await db.one('SELECT email FROM users WHERE id=$1', [A.id])).email; assert.ok(!r.text.includes(email), 'never the full address');
  let rows = await outboxSince(A.id, 'order'); assert.equal(rows.length, 1); assert.match(rows[0].body, new RegExp(o.code)); assert.match(rows[0].body, /copy of your receipt/i); assert.equal(rows[0].to_email, email); assert.equal(rows[0].status, 'suppressed');
  assert.equal(await count('fin:rcpt:' + o.id), 0); assert.equal(await count('fin:rcptu:' + A.id), 0);
  // the per-order cooldown: a receipt that went out in the last 10 minutes is not sent again
  await db.q("INSERT INTO rate_counts(k,n,until) VALUES($1,1,now()+interval '10 minutes') ON CONFLICT (k) DO UPDATE SET n=1, until=now()+interval '10 minutes'", ['fin:rcpt:' + o.id]);
  const again = await act('resend-receipt', { user_id: A.tid, order_code: o.code }); assert.equal(again.json.result, 'already_sent'); assert.equal(again.json.ok, true);
  rows = await outboxSince(A.id, 'order'); assert.equal(rows.length, 1, 'not sent twice');
  await db.q('DELETE FROM rate_counts WHERE k=$1', ['fin:rcpt:' + o.id]);
  // someone else's order: not found, the same as a made-up one
  const other = await db.one("SELECT code FROM orders WHERE user_id<>$1 AND status='paid' AND code ~ '^FS-ORD-[0-9]+$' LIMIT 1", [A.id]);
  const x1 = await act('resend-receipt', { user_id: A.tid, order_code: other.code }); const x2 = await act('resend-receipt', { user_id: A.tid, order_code: 'FS-ORD-0' });
  assert.equal(x1.status, 404); assert.equal(x1.text, x2.text);
  const pend = await db.one("SELECT code FROM orders WHERE user_id=$1 AND status='pending' LIMIT 1", [A.id]);
  if (pend) { const p = await act('resend-receipt', { user_id: A.tid, order_code: pend.code }); assert.equal(p.json.result, 'not_paid'); }
  assert.equal((await act('resend-receipt', { user_id: A.tid })).status, 400);
  assert.equal((await outboxSince(A.id, 'order')).length, 1);
  // the per-trader cap (5 an hour) is checked after taking the count, and a refused call gives it back
  const o2 = await db.one('SELECT code FROM orders WHERE ' + PAID_A + ' AND code<>$2 ORDER BY created_at DESC LIMIT 1', [A.id, o.code]);
  await db.q("INSERT INTO rate_counts(k,n,until) VALUES($1,5,now()+interval '1 hour') ON CONFLICT (k) DO UPDATE SET n=5, until=now()+interval '1 hour'", ['fin:rcptu:' + A.id]);
  const cap = await act('resend-receipt', { user_id: A.tid, order_code: o2.code }); assert.equal(cap.json.result, 'limit'); assert.equal(cap.json.ok, false);
  assert.equal((await db.one('SELECT n FROM rate_counts WHERE k=$1', ['fin:rcptu:' + A.id])).n, 5);
  assert.equal((await outboxSince(A.id, 'order')).length, 1);
  await db.q('DELETE FROM rate_counts WHERE k=$1', ['fin:rcptu:' + A.id]);
});

test('resend-receipt: a $0 order has a receipt too, sent again as a copy', async (t) => {
  if (!F) return t.skip('no trader with a paid $0 order in this database');
  const o = await db.one("SELECT id, code FROM orders WHERE user_id=$1 AND status='paid' AND provider='none' ORDER BY created_at DESC LIMIT 1", [F.id]);
  const r = await act('resend-receipt', { user_id: F.tid, order_code: o.code }); assert.equal(r.status, 200, r.text);
  assert.notEqual(r.json.result, 'free');
  // locally nothing leaves (no Resend key): the copy is in the outbox and Sky says it did not go out
  assert.ok(['not_sent', 'test_mode'].includes(r.json.result), r.text);
  const rows = (await outboxSince(F.id, 'order')).filter((x) => x.body.includes(o.code)); assert.equal(rows.length, 1);
  assert.match(rows[0].body, /copy of your receipt/i); assert.match(rows[0].body, /\$0\.00/); assert.match(rows[0].body, /No charge/);
});
test('resend-receipt: an address on the suppression list is told so, and can ask again', async () => {
  const o = await db.one("SELECT id, code FROM orders WHERE user_id=$1 AND status='paid' AND paid_at IS NOT NULL AND provider NOT IN ('none') ORDER BY created_at DESC LIMIT 1", [E.id]);
  const email = (await db.one('SELECT email FROM users WHERE id=$1', [E.id])).email;
  const base = (saved.supp && Array.isArray(saved.supp.v) ? saved.supp.v : []).filter((x) => String(x.a).toLowerCase() !== email.toLowerCase());
  const n0 = (await outboxSince(E.id, 'order')).length;
  try {
    await setSupp([{ a: email.toUpperCase(), k: 'Bounced', why: 'test' }].concat(base));
    for (let i = 0; i < 2; i++) {
      const r = await act('resend-receipt', { user_id: E.tid, order_code: o.code }); assert.equal(r.status, 200, r.text);
      assert.equal(r.json.ok, false); assert.equal(r.json.result, 'email_blocked', 'call ' + i);
      assert.match(r.json.sentTo, /^.\*\*\*@/); assert.match(r.json.message, /bounced or were blocked/); assert.match(r.json.message, /teammate/);
      assert.ok(!r.text.includes(email) && !r.text.toLowerCase().includes(email.toLowerCase()), 'never the full address');
      // nothing kept back: the cooldown and the hourly count are given back, so a second ask is answered the same, not "already sent"
      assert.equal(await count('fin:rcpt:' + o.id), 0); assert.equal(await count('fin:rcptu:' + E.id), 0);
    }
    const rows = await outboxSince(E.id, 'order'); assert.equal(rows.length, n0 + 2); assert.ok(rows.slice(n0).every((x) => x.status === 'suppressed'));
    // a spam complaint stops marketing only: a receipt still goes (here test mode, as the address is a demo one)
    await setSupp([{ a: email, k: 'Complained', why: 'test' }].concat(base));
    const c = await act('resend-receipt', { user_id: E.tid, order_code: o.code }); assert.equal(c.json.result, 'test_mode', c.text);
  } finally {
    await setSupp(base);
  }
  // off the list again: back to the normal local answer
  const r2 = await act('resend-receipt', { user_id: E.tid, order_code: o.code }); assert.equal(r2.json.result, 'test_mode', r2.text);
  const au = await db.all("SELECT meta FROM audit WHERE action='intercom.fin.action' AND target=$1 AND created_at >= $2", [E.tid, START]);
  assert.ok(au.some((x) => x.meta.action === 'resend-receipt' && x.meta.result === 'email_blocked' && x.meta.ref === o.code));
});

const counter = (k) => db.one('SELECT n, GREATEST(0, EXTRACT(EPOCH FROM (until - now())))::int AS left, until FROM rate_counts WHERE k=$1', [k]);
const setCounter = (k, n, mins) => db.q("INSERT INTO rate_counts(k,n,until) VALUES($1,$2,now() + ($3 || ' minutes')::interval) ON CONFLICT (k) DO UPDATE SET n=$2, until=now() + ($3 || ' minutes')::interval", [k, n, String(mins)]);
test('password-reset: the public reset email; Sky says sent only when it went out', async () => {
  const email = (await db.one('SELECT email FROM users WHERE id=$1', [A.id])).email;
  // A has a *.fundedsky.test address: the email is made and logged, but nothing leaves this server, and Sky says so
  const r = await act('password-reset', { user_id: A.tid }); assert.equal(r.status, 200, r.text); assert.equal(r.json.result, 'test_mode'); assert.equal(r.json.ok, false);
  assert.doesNotMatch(r.json.message, /I sent/); assert.ok(!r.text.includes(email), 'the address is never shown in full');
  // waited for (no polling): the outbox row is there when the answer arrives
  const rows = await outboxSince(A.id, 'pwreset'); assert.equal(rows.length, 1); assert.match(rows[0].body, /reset-password\?token=/); assert.equal(rows[0].status, 'suppressed');
  assert.ok(await db.one("SELECT 1 FROM tokens WHERE user_id=$1 AND kind='reset' AND created_at >= $2", [A.id, START]));
  // nothing went out, so Sky's 15-minute count is given back (a retry is not told "already sent"); Forgot Password's own count stays
  assert.equal((await counter('fin:pwreset:' + A.id)).n, 0); assert.equal((await counter(A.forgotKey)).n, 1);
  // inside Sky's cooldown (as after a real send): "already sent", nothing new, and the real wait
  await setCounter('fin:pwreset:' + A.id, 1, 10);
  const again = await act('password-reset', { user_id: A.tid }); assert.equal(again.json.result, 'already_sent'); assert.match(again.json.message, /about 10 minutes/);
  assert.equal((await outboxSince(A.id, 'pwreset')).length, 1);
  // ...and when Forgot Password's hourly cap ends later than the cooldown, the wait given is the cap's
  await setCounter(A.forgotKey, 3, 40);
  const later = await act('password-reset', { user_id: A.tid }); assert.equal(later.json.result, 'already_sent'); assert.match(later.json.message, /about 40 minutes/);
});

test('password-reset at Forgot Password\'s hourly cap: nothing sent, and Sky says so with the real wait', async () => {
  // as if 3 reset emails went to G's address in the last hour (from the public form or Sky), 40 minutes before the cap ends
  await db.q('DELETE FROM rate_counts WHERE k=$1', ['fin:pwreset:' + G.id]); await setCounter(G.forgotKey, 3, 40);
  const until0 = (await counter(G.forgotKey)).until; const tok0 = (await db.one("SELECT count(*)::int n FROM tokens WHERE user_id=$1 AND kind='reset' AND used=false", [G.id])).n;
  const out0 = (await outboxSince(G.id, 'pwreset')).length;
  const r = await act('password-reset', { user_id: G.tid }); assert.equal(r.status, 200, r.text);
  assert.equal(r.json.ok, false); assert.equal(r.json.result, 'limit'); assert.doesNotMatch(r.json.message, /I sent/);
  assert.match(r.json.message, /already requested .* in the last hour/); assert.match(r.json.message, /inbox and spam/); assert.match(r.json.message, /about 40 minutes/);
  assert.match(r.json.sentTo, /^.\*\*\*@/);
  assert.equal((await outboxSince(G.id, 'pwreset')).length, out0, 'no email');
  assert.equal((await db.one("SELECT count(*)::int n FROM tokens WHERE user_id=$1 AND kind='reset' AND used=false", [G.id])).n, tok0, 'no new link, the newest one still works');
  // the cap is not loosened: still counted, same end time; Sky's own count is given back
  const c = await counter(G.forgotKey); assert.equal(c.n, 4); assert.equal(+c.until, +until0);
  assert.equal((await counter('fin:pwreset:' + G.id)).n, 0);
  // asking again is checked again (not "already sent"), and still capped
  const r2 = await act('password-reset', { user_id: G.tid }); assert.equal(r2.json.result, 'limit');
  const au = await db.all("SELECT meta FROM audit WHERE action='intercom.fin.action' AND target=$1 AND created_at >= $2", [G.tid, START]);
  assert.ok(au.some((x) => x.meta.action === 'password-reset' && x.meta.result === 'limit'));
  // once the cap ends, the email is made again
  await db.q('DELETE FROM rate_counts WHERE k=$1', [G.forgotKey]);
  const r3 = await act('password-reset', { user_id: G.tid }); assert.equal(r3.json.result, 'test_mode'); assert.equal((await outboxSince(G.id, 'pwreset')).length, out0 + 1);
});

test('resend-verification: already confirmed says so; unconfirmed gets one code per 15 minutes', async () => {
  const r = await act('resend-verification', { user_id: A.tid }); assert.equal(r.json.result, 'already_verified'); assert.equal((await outboxSince(A.id, 'confirm')).length, 0);
  await db.q('UPDATE users SET verified=false WHERE id=$1', [B.id]);
  // B has a *.fundedsky.test address: a new code is made and logged, nothing leaves this server, and Sky says so (count given back)
  const s = await act('resend-verification', { user_id: B.tid }); assert.equal(s.json.result, 'test_mode', s.text); assert.equal(s.json.ok, false); assert.doesNotMatch(s.json.message, /I sent/);
  assert.equal((await outboxSince(B.id, 'confirm')).length, 1); assert.equal((await counter('fin:verify:' + B.id)).n, 0);
  // inside the cooldown (as after a real send): "already sent", nothing new (the counter stays for the suspended test)
  await setCounter('fin:verify:' + B.id, 1, 12);
  const again = await act('resend-verification', { user_id: B.tid }); assert.equal(again.json.result, 'already_sent'); assert.match(again.json.message, /about 12 minutes/);
  assert.equal((await outboxSince(B.id, 'confirm')).length, 1);
});

test('identity-link and two-step-reminder: link or already done', async () => {
  const u = await db.one('SELECT kyc_status, mfa_on FROM users WHERE id=$1', [A.id]);
  const k = await act('identity-link', { user_id: A.tid }); assert.equal(k.status, 200);
  if (u.kyc_status === 'verified') { assert.equal(k.json.result, 'already_verified'); assert.equal(k.json.link, undefined); } else assert.match(k.json.link, /\/app#settings\?tab=identity$/);
  const t = await act('two-step-reminder', { user_id: A.tid }); assert.equal(t.status, 200);
  if (u.mfa_on) assert.equal(t.json.result, 'already_on'); else { assert.equal(t.json.result, 'link'); assert.match(t.json.link, /\/app#settings\?tab=security$/); }
  const kb = await act('identity-link', { user_id: B.tid }); assert.equal(kb.status, 200); assert.ok(kb.json.message.length > 10);
});

test('open-ticket: our own Support inbox, source Sky chat, text cleaned and capped; 3 an hour', async () => {
  const long = 'Line one <script>alert(1)</script> <https://evil.example|Click> ' + 'x'.repeat(3000);
  const r = await act('open-ticket', { user_id: A.tid, subject: '  Payout <b>question</b>\n about FS-50K  ', summary: long, category: 'payouts' }); assert.equal(r.status, 200, r.text);
  assert.equal(r.json.result, 'created'); assert.match(r.json.ticket.code, /^#\d+$/); assert.match(r.json.ticket.link, /\/app#support\?tkt=\d+$/);
  const id = +r.json.ticket.code.slice(1);
  const t = await db.one('SELECT * FROM tickets WHERE id=$1', [id]); assert.equal(t.user_id, A.id); assert.equal(t.channel, 'Sky chat'); assert.equal(t.category, 'Payouts');
  assert.equal(t.subject, 'Payout bquestion/b about FS-50K');
  const msgs = await db.all('SELECT * FROM ticket_msgs WHERE ticket_id=$1 ORDER BY id', [id]);
  const first = msgs.find((m) => !m.staff); assert.equal(first.author_id, A.id); assert.ok(first.body.length <= 2000); assert.ok(!/[<>]/.test(first.body));
  assert.ok(msgs.some((m) => m.internal && /Sky/.test(m.body)), 'internal note for staff');
  // the trader sees it in Support > Tickets
  const boot = await req('GET', '/api/trader/boot', { Host: 'app.fundedsky.localhost:' + PORT, Cookie: 'fs_sess=' + A.sess }); assert.equal(boot.status, 200); assert.ok(boot.text.includes('"id":' + id), 'ticket in the dashboard data'); assert.ok(!boot.text.includes(A.sess));
  assert.equal((await act('open-ticket', { user_id: A.tid, subject: 'x' })).status, 400);
  // the hourly cap (counter set as if 3 were opened)
  await db.q("INSERT INTO rate_counts(k,n,until) VALUES($1,3,now()+interval '1 hour') ON CONFLICT (k) DO UPDATE SET n=3, until=now()+interval '1 hour'", ['fin:ticket:' + B.id]);
  const n0 = (await db.one('SELECT count(*)::int n FROM tickets WHERE user_id=$1', [B.id])).n;
  const lim = await act('open-ticket', { user_id: B.tid, subject: 'Help', summary: 'Need help' }); assert.equal(lim.json.result, 'limit'); assert.equal(lim.json.ok, false);
  assert.equal((await db.one('SELECT count(*)::int n FROM tickets WHERE user_id=$1', [B.id])).n, n0);
});

test('email-notifications: list, switch with the dashboard store, required emails stay on, cap', async () => {
  const l = await act('email-notifications', { user_id: A.tid }); assert.equal(l.json.result, 'listed');
  assert.deepEqual(l.json.notifications.map((n) => n.type), ['progress', 'news', 'competitions', 'offers']);
  assert.match(l.json.message, /Receipts and billing emails, payout emails and security emails .* always come through/);
  // Progress Emails covers every optional account email that is not news or marketing (mail.js gate), and says so
  const E = require(path.join(__dirname, '..', '..', 'server', 'emaildefs.json')).E;
  const covers = Object.keys(E).filter((k) => !E[k].req && !E[k].mk && !E[k].hide && k !== 'news').map((k) => E[k].n);
  assert.deepEqual(l.json.notifications[0].covers, covers); assert.ok(covers.includes('You Can Request a Payout') && covers.includes('Commission Earned'));
  const off = await act('email-notifications', { user_id: A.tid, type: 'Progress Emails', on: 'off' }); assert.equal(off.json.result, 'off', off.text);
  assert.match(off.json.message, /also covers the other optional account updates/); assert.match(off.json.message, /payout/); assert.match(off.json.message, /commission/);
  assert.equal((await db.one('SELECT settings FROM users WHERE id=$1', [A.id])).settings.nEmail, false);
  const same = await act('email-notifications', { user_id: A.tid, type: 'progress', on: false }); assert.equal(same.json.result, 'unchanged');
  const on = await act('email-notifications', { user_id: A.tid, type: 'nEmail', on: true }); assert.equal(on.json.result, 'on');
  assert.equal((await db.one('SELECT settings FROM users WHERE id=$1', [A.id])).settings.nEmail, true);
  const req1 = await act('email-notifications', { user_id: B.tid, type: 'receipts', on: false }); assert.equal(req1.json.result, 'required'); assert.equal(req1.json.ok, false);
  assert.match(req1.json.message, /always come through/);
  const offers = await act('email-notifications', { user_id: B.tid, type: 'offers' }); assert.equal(offers.json.result, 'listed'); assert.ok(!/also covers/.test(offers.json.message));
  const req2 = await act('email-notifications', { user_id: B.tid, type: 'security alerts', on: false }); assert.equal(req2.json.result, 'required');
  assert.equal((await act('email-notifications', { user_id: B.tid, type: 'weather', on: false })).status, 400);
  const before = (await db.one('SELECT settings FROM users WHERE id=$1', [B.id])).settings;
  await db.q("INSERT INTO rate_counts(k,n,until) VALUES($1,20,now()+interval '1 hour') ON CONFLICT (k) DO UPDATE SET n=20, until=now()+interval '1 hour'", ['fin:notif:' + B.id]);
  const cap = await act('email-notifications', { user_id: B.tid, type: 'offers', on: !(before.nMkt === true) }); assert.equal(cap.json.result, 'limit');
  assert.deepEqual((await db.one('SELECT settings FROM users WHERE id=$1', [B.id])).settings, before, 'nothing changed at the cap');
});

test('suspended trader: receipt, reset, verification and ticket only', async () => {
  await db.q("UPDATE users SET status='suspended' WHERE id=$1", [B.id]);
  for (const n of ['identity-link', 'two-step-reminder', 'email-notifications']) { const r = await act(n, { user_id: B.tid }); assert.equal(r.status, 403, n); assert.equal(r.json.result, 'not_available'); }
  const pw = await act('password-reset', { user_id: B.tid }); assert.equal(pw.status, 200); assert.equal(pw.json.result, 'test_mode');
  const v = await act('resend-verification', { user_id: B.tid }); assert.equal(v.status, 200); assert.equal(v.json.result, 'already_sent');
  const t = await act('open-ticket', { user_id: B.tid, subject: 'Help', summary: 'Need help' }); assert.equal(t.status, 200); assert.equal(t.json.result, 'limit');
  await db.q("UPDATE users SET status='active' WHERE id=$1", [B.id]);
});

test('switched off again: 403 at once', async () => {
  if (process.env.FS_ADMIN_TOKEN) assert.equal((await adm('/integrations/intercom/fin/action', process.env.FS_ADMIN_TOKEN, { name: 'password-reset', on: false })).status, 200);
  else await db.q("UPDATE kv SET v = v || '{\"password-reset\": false}' WHERE k='intercom.fin.actions'");
  const r = await act('password-reset', { user_id: D.tid }); assert.equal(r.status, 403); assert.equal(r.json.message, 'This action is turned off.');
});

test('per-trader limit: 20 action calls a minute', async () => {
  let n = 0; let r;
  do { r = await act('two-step-reminder', { user_id: D.tid }); n++; } while (r.status === 200 && n < 40);
  assert.equal(r.status, 429); assert.ok(n <= 21, 'took ' + n);
});

test('audit: every call, action and result only, never the text', async () => {
  const au = await db.all("SELECT target, meta FROM audit WHERE action='intercom.fin.action' AND created_at >= $1", [START]);
  assert.ok(au.length > 20);
  for (const x of au) {
    for (const k of Object.keys(x.meta)) assert.ok(['action', 'code', 'result', 'ref'].includes(k), 'audit key ' + k);
    const t = JSON.stringify(x); assert.ok(!/Need help|Line one|question|@/.test(t), 'no payload text: ' + t); assert.ok(!t.includes(TOKEN));
  }
  assert.ok(au.some((x) => x.target === A.tid && x.meta.action === 'resend-receipt' && x.meta.result === 'test_mode' && /^FS-ORD-/.test(x.meta.ref)));
  assert.ok(au.some((x) => x.meta.code === 403 && x.meta.result === 'off'));
  assert.ok(au.some((x) => x.meta.code === 401));
});
