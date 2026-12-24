#!/usr/bin/env node
// Nightly security review, Dec 4, part A (auth and access): A3, A5, A7, A8, A9 and A10, against a running lane server and its database.
//   A3  Forgot Password: at most 3 reset emails an hour per address (the 4th sends nothing, same answer); a new link withdraws the
//       older ones; Back Office › Send Reset Link is not capped
//   A5  Change Password: 10 a minute per address (the 11th gets 429), and wrong current passwords count toward the 10-per-15-minutes
//       lock of mfa.js (checked in-process)
//   A7  hidden trader videos: only a staff session that passed two-step login (auth.staffOk)
//   A8  KYC document thumbnails (?preview=1) are logged once per staff member and trader every 30 minutes; full photos every time
//   A9  GET /unsubscribe only shows Confirm Unsubscribe; the button's POST and the RFC 8058 one-click POST unsubscribe
//   A10 /cert/:id still opens a public certificate ID and refuses an unknown one
//
// Nothing reaches a real service: email is off in a lane (outbox rows are only logged), and Sumsub is a stand-in on SUMSUB_PORT that
// the lane server must use:
//   SUMSUB_BASE=http://127.0.0.1:18138 bash tools/dev/lane.sh up <lane>
//   FS_PORT=8138 SUMSUB_PORT=18138 DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/auth_night.test.js
// Wait a minute between runs: Forgot Password and Change Password keep their per-address limits for 60 seconds.
// It makes one trader (nt-auth-*@example.com) and short-lived sessions, and removes its sessions, video, counters and the stand-in
// Sumsub integration when done (the integration only if it made it).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const path = require('path');

const URLDB = process.env.DATABASE_URL || '';
if (!/^postgres:\/\/postgres@localhost:5433\/fs_[a-z0-9_]+$/.test(URLDB) || process.env.NODE_ENV === 'production' || Object.keys(process.env).some((k) => /^RAILWAY_/.test(k))) { console.error('Set DATABASE_URL to a lane database (postgres://postgres@localhost:5433/fs_<lane>).'); process.exit(1); }
const PORT = +(process.env.FS_PORT || 0); if (!(PORT >= 8101 && PORT <= 8199)) { console.error('Set FS_PORT to the lane port (8101-8199).'); process.exit(1); }
const SPORT = +(process.env.SUMSUB_PORT || PORT + 10000);
const S = (f) => path.join(__dirname, '..', '..', 'server', f);
const db = require(S('db.js'));
const bcrypt = require('bcryptjs');

const D = 'fundedsky.localhost'; const H = { main: D + ':' + PORT, app: 'app.' + D + ':' + PORT, admin: 'admin.' + D + ':' + PORT };
// one request to the lane server with the Host of one of our subdomains; resolves { status, headers, body }
function req(method, host, p, { tok, json, form, raw, origin = true, headers = {} } = {}) {
  return new Promise((ok, no) => {
    const body = json ? JSON.stringify(json) : form ? new URLSearchParams(form).toString() : raw || '';
    const h = Object.assign({ Host: host, 'User-Agent': 'auth-night-test' }, headers);
    if (tok) h.Cookie = 'fs_sess=' + tok;
    if (method !== 'GET' && origin) h.Origin = 'http://' + host;
    if (body) { h['Content-Type'] = json ? 'application/json' : 'application/x-www-form-urlencoded'; h['Content-Length'] = Buffer.byteLength(body); }
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: h }, (res) => { const ch = []; res.on('data', (c) => ch.push(c)); res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: Buffer.concat(ch).toString('utf8') })); });
    r.on('error', no); if (body) r.write(body); r.end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(200); } }

const PW = 'NightAuth1' + crypto.randomBytes(3).toString('hex');
const made = { sessions: [], users: [], video: null, sumsub: false, keys: [] };
let U = null; let TOK = null;
// Staff come from this database (an active admin and support member with two-step login set up), each with the test's own
// short-lived sessions: no fixed tokens or addresses, since the local database is made again at times.
let ADM = null; let SUP = null; let SUP_ID = null;
const staffOf = async (role) => (await db.one("SELECT id FROM users WHERE role=$1 AND status='active' AND mfa_on=true ORDER BY id LIMIT 1", [role]) || {}).id;
async function session(uid, mfa) { const t = 'ntauth' + crypto.randomBytes(16).toString('hex'); await db.q("INSERT INTO sessions(token,user_id,expires_at,mfa,hashed) VALUES($1,$2,now() + interval '1 hour',$3,false)", [t, uid, !!mfa]); made.sessions.push(t); return t; }

test.before(async () => {
  const email = `nt-auth-${crypto.randomBytes(4).toString('hex')}@example.com`; const n = (await db.one("SELECT nextval('seq_tid') n")).n;
  U = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,country,role,ref_code,settings,verified) VALUES($1,$2,$3,'Night','Check','United States','trader',$4,$5,true) RETURNING *",
    ['T-' + n, email, await bcrypt.hash(PW, 10), 'nt' + n, JSON.stringify({ nMkt: true, nEmail: true })]);
  made.users.push(U.id); made.keys.push('forgot:' + email); TOK = await session(U.id, false);
  const adm = await staffOf('admin'); SUP_ID = await staffOf('support'); assert.ok(adm && SUP_ID, 'an active admin and support member with two-step login');
  ADM = await session(adm, true); SUP = await session(SUP_ID, true);
});
test.after(async () => {
  for (const t of made.sessions) await db.q("DELETE FROM sessions WHERE token=$1 OR token=encode(sha256(convert_to($1,'UTF8')),'hex')", [t]).catch(() => {});
  if (made.video) await db.q('DELETE FROM trader_videos WHERE id=$1', [made.video]).catch(() => {});
  if (made.sumsub) await db.q("DELETE FROM integrations WHERE id='sumsub'").catch(() => {});
  for (const k of made.keys) await db.q('DELETE FROM rate_counts WHERE k=$1', [k]).catch(() => {});
  for (const id of made.users) { await db.q('DELETE FROM tokens WHERE user_id=$1', [id]).catch(() => {}); await db.q("UPDATE users SET status='banned' WHERE id=$1", [id]).catch(() => {}); }
  await db.end().catch(() => {});
});

test('A3: the 4th reset request in an hour sends nothing, answers the same, and only the newest link works', async () => {
  const sent = async () => (await db.one("SELECT count(*)::int n FROM outbox WHERE template='pwreset' AND user_id=$1", [U.id])).n;
  const answers = [];
  for (let i = 1; i <= 3; i++) { const r = await req('POST', H.main, '/api/auth/forgot', { json: { email: U.email } }); answers.push(r.status + r.body); assert.ok(await until(async () => (await sent()) === i), 'reset email ' + i + ' was sent'); }
  // a new link withdraws the earlier ones: of the three links made, only the newest is still usable (the stored email has
  // token=[hidden] since Dec 4, mail.maskStored, and tokens.token is a hash, so the links themselves are checked below)
  const toks = await db.all("SELECT used FROM tokens WHERE user_id=$1 AND kind='reset' ORDER BY created_at", [U.id]);
  assert.deepEqual(toks.map((x) => x.used), [true, true, false], 'only the newest link is unused');
  assert.ok((await db.all("SELECT body FROM outbox WHERE template='pwreset' AND user_id=$1", [U.id])).every((x) => /token=\[hidden\]/.test(x.body)), 'no link stored in the outbox');
  const r4 = await req('POST', H.main, '/api/auth/forgot', { json: { email: U.email } }); answers.push(r4.status + r4.body);
  const none = await req('POST', H.main, '/api/auth/forgot', { json: { email: 'nt-auth-nobody-' + crypto.randomBytes(4).toString('hex') + '@example.com' } }); answers.push(none.status + none.body);
  assert.deepEqual(new Set(answers).size, 1, 'every answer is the same: ' + answers.join(' | '));
  assert.ok(await until(async () => (await db.one("SELECT 1 FROM audit WHERE action='auth.reset.request' AND target=$1 AND meta->>'sent'='false'", [U.tid]))), 'the skipped request is in the audit log');
  await sleep(500); assert.equal(await sent(), 3, 'the 4th request sent nothing');
  // the links over HTTP: two more made in-process by the same resetMail (staff path, past the cap), the email transport stubbed to
  // keep the link; the lane server checks them against the shared tokens table
  const mail = require(S('mail.js')); const auth = require(S('auth.js')); const sendT = mail.sendT; const urls = [];
  mail.sendT = async (key, to, vars) => { if (key === 'pwreset' && to === U.email) urls.push(vars.url); return null; };
  try { for (let i = 1; i <= 2; i++) { await auth.forgot({ body: { email: U.email } }, { staff: true }); assert.ok(await until(async () => urls.length === i), 'link ' + i + ' made'); } } finally { mail.sendT = sendT; }
  const links = urls.map((u) => new URL(u).searchParams.get('token')); assert.ok(links.every(Boolean));
  const check = async (t) => JSON.parse((await req('POST', H.main, '/api/auth/reset/check', { json: { token: t } })).body).ok;
  assert.equal(await check(links[0]), false, 'the older link was withdrawn'); assert.equal(await check(links[1]), true, 'the newest link works');
  assert.equal(await check('x' + links[1]), false, 'a made-up link does not');
  const old = await req('POST', H.main, '/api/auth/reset', { json: { token: links[0], password: 'Another1' + crypto.randomBytes(3).toString('hex') } });
  assert.equal(old.status, 400, 'an older link cannot set a password');
  assert.ok(await bcrypt.compare(PW, (await db.one('SELECT pass_hash FROM users WHERE id=$1', [U.id])).pass_hash), 'password unchanged');
  // Back Office › Send Reset Link: a staff member's choice, not capped
  const st = await req('POST', H.admin, `/api/admin/users/${U.id}/reset-password`, { tok: ADM, json: {} });
  assert.equal(st.status, 200, st.body); assert.ok(await until(async () => (await sent()) === 4), 'staff reset link sent past the cap');
});

test('A5: Change Password gets 429 on the 11th quick try', async () => {
  const codes = []; for (let i = 0; i < 11; i++) codes.push((await req('POST', H.app, '/api/password', { tok: TOK, json: { current: 'Wrong' + i + 'pass', password: 'NewPass1xyz' } })).status);
  assert.deepEqual(codes.slice(0, 10), Array(10).fill(400), codes.join(',')); assert.equal(codes[10], 429);
  assert.ok(await bcrypt.compare(PW, (await db.one('SELECT pass_hash FROM users WHERE id=$1', [U.id])).pass_hash), 'password unchanged');
});

test('A5: wrong current passwords count toward the mfa.js lock (in-process)', async () => {
  const auth = require(S('auth.js'));
  const fake = { user: { id: U.id }, sess: 'none', body: { current: 'Wrong', password: 'NewPass1xyz' }, ip: '127.0.0.9', get: () => '' };
  for (let i = 0; i < 10; i++) await assert.rejects(auth.changePassword(fake), (e) => e.status !== 429 && /not right/.test(e.message));
  await assert.rejects(auth.changePassword(fake), (e) => e.status === 429 && /15 minutes/.test(e.message));
  await assert.rejects(auth.changePassword(Object.assign({}, fake, { body: { current: PW, password: 'NewPass1xyz' } })), (e) => e.status === 429, 'even the right password waits');
});

test('A7: a hidden video opens only for staff who passed two-step login', async () => {
  made.video = (await db.one("INSERT INTO trader_videos(name,live,mime,size,poster,poster_mime) VALUES('Night Auth Hidden Test',false,'video/mp4',0,$1,'image/jpeg') RETURNING id", [Buffer.from('fakejpeg')])).id;
  const p = `/v/trader/${made.video}.jpg`;
  const noMfa = await session(SUP_ID, false);
  assert.equal((await req('GET', H.main, p)).status, 404, 'signed out');
  assert.equal((await req('GET', H.main, p, { tok: TOK })).status, 404, 'trader');
  assert.equal((await req('GET', H.main, p, { tok: noMfa })).status, 404, 'staff session without two-step login');
  assert.equal((await req('GET', H.main, p, { tok: ADM })).status, 200, 'admin with two-step login');
});

test('A8: two thumbnail previews make one audit entry; a full photo is logged each time', async () => {
  const srv = http.createServer((q, r) => { if (/^\/resources\/applicants\/nt-app-1\/resources\/\d+/.test(q.url)) { r.writeHead(200, { 'Content-Type': 'image/jpeg' }); return r.end(Buffer.from('fakejpeg')); } r.writeHead(404, { 'Content-Type': 'application/json' }); r.end('{"description":"not found"}'); });
  await new Promise((ok) => srv.listen(SPORT, '127.0.0.1', ok));
  try {
    if (!(await db.one("SELECT 1 FROM integrations WHERE id='sumsub'"))) {
      const I = require(S('integrations.js')); const cfg = { appToken: I.enc('standin-app'), secretKey: I.enc('standin-key'), webhookSecret: I.enc('standin-hook'), levelName: 'basic-kyc-level' };
      await db.q("INSERT INTO integrations(id,config,enabled,status) VALUES('sumsub',$1,true,'ok')", [cfg]); made.sumsub = true;
    }
    await db.q("UPDATE users SET kyc = COALESCE(kyc,'{}'::jsonb) || '{\"applicantId\":\"nt-app-1\",\"inspectionId\":\"nt-insp-1\"}'::jsonb WHERE id=$1", [U.id]);
    const sup = SUP; const supId = SUP_ID; made.keys.push('kycprev:' + supId + ':' + U.id);
    const rows = async (prev) => (await db.one(`SELECT count(*)::int n FROM audit WHERE actor_id=$1 AND action='user.documents.image' AND target=$2 AND ${prev ? "meta->>'preview'='true'" : "meta->>'preview' IS NULL"}`, [supId, String(U.id)])).n;
    // the server keeps integrations for 10 seconds: wait until it sees the stand-in
    const first = await until(async () => { const r = await req('GET', H.admin, `/api/admin/users/${U.id}/kyc-docs/101?preview=1`, { tok: sup }); return r.status === 200 ? r : null; }, 15000);
    assert.ok(first, 'the preview opened through the Sumsub stand-in (start the lane with SUMSUB_BASE=http://127.0.0.1:' + SPORT + ')');
    assert.equal((await req('GET', H.admin, `/api/admin/users/${U.id}/kyc-docs/102?preview=1`, { tok: sup })).status, 200);
    assert.equal(await rows(true), 1, 'one audit entry for two previews');
    assert.equal((await req('GET', H.admin, `/api/admin/users/${U.id}/kyc-docs/101`, { tok: sup })).status, 200);
    assert.equal((await req('GET', H.admin, `/api/admin/users/${U.id}/kyc-docs/101`, { tok: sup })).status, 200);
    assert.equal(await rows(false), 2, 'full photos logged each time');
    assert.equal((await req('GET', H.admin, `/api/admin/users/${U.id}/kyc-docs/101?preview=1`, { tok: TOK })).status, 403, 'a trader is refused');
  } finally { srv.close(); }
});

test('A9: GET only asks; the Confirm button and the one-click POST unsubscribe', async () => {
  const link = await require(S('mail.js')).unsubLink(U.id); const p = new URL(link).pathname + new URL(link).search;
  const nMkt = async () => (await db.one("SELECT settings->>'nMkt' v FROM users WHERE id=$1", [U.id])).v;
  const g = await req('GET', H.main, p); assert.equal(g.status, 200); assert.match(g.body, /Confirm Unsubscribe/); assert.match(g.body, /<form method="post" action="\/unsubscribe\?u=\d+&amp;t=[a-f0-9]{32}">/);
  assert.equal(await nMkt(), 'true', 'opening the link changes nothing');
  const bad = await req('GET', H.main, `/unsubscribe?u=${U.id}&t=${'0'.repeat(32)}`); assert.equal(bad.status, 400); assert.match(bad.body, /This Link Is Not Valid/); assert.doesNotMatch(bad.body, /Confirm Unsubscribe/);
  assert.equal((await req('POST', H.main, `/unsubscribe?u=${U.id}&t=${'0'.repeat(32)}`, { form: { confirm: '1' } })).status, 400); assert.equal(await nMkt(), 'true', 'a bad signature changes nothing');
  const c = await req('POST', H.main, p, { form: { confirm: '1' } }); assert.equal(c.status, 200); assert.match(c.body, /You Are Unsubscribed/); assert.equal(await nMkt(), 'false', 'the button unsubscribes');
  await db.q("UPDATE users SET settings = settings || '{\"nMkt\":true}'::jsonb WHERE id=$1", [U.id]);
  const one = await req('POST', H.main, p, { raw: 'List-Unsubscribe=One-Click', origin: false, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert.equal(one.status, 200); assert.equal(one.body, ''); assert.equal(await nMkt(), 'false', 'RFC 8058 one-click POST unsubscribes');
});

test('A10: a public certificate ID opens and an unknown one does not', async () => {
  const C = require(S('certs.js')); const p = await db.one("SELECT code FROM payouts WHERE status='paid' ORDER BY id DESC LIMIT 1"); if (!p) return;
  const mine = await C.find(C.certId('o' + p.code)); assert.ok(mine, 'found by its plain ID'); assert.match(mine.id, /^CF-O-[A-Z0-9]{12}$/);
  assert.equal((await req('GET', H.main, '/cert/' + mine.id)).status, 200);
  const r = await req('GET', H.main, '/cert/CF-O-AAAAAAAAAAAA'); assert.notEqual(r.status, 200);
});
