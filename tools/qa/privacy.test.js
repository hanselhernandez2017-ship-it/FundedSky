#!/usr/bin/env node
// Tests for personal data (lane night-privacy): Delete Personal Data coverage (server/privacy.js scrub, admin.js anonymize), the
// daily retention job (privacy.daily, Discord retention with the bot off), token masking in the outbox and the mail log line
// (server/mail.js), the one-time-link pages (web/dist) and the error log lines (util.errLine).
//
//   node --test tools/qa/privacy.test.js                                                       static checks only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/privacy.test.js   also the database parts
//   ... FS_PORT=<lane port> (with DATABASE_URL of that lane)                                     also the anonymize route over HTTP
//
// Database tests run only against a local database (localhost, named fs or fs_<lane>), never with NODE_ENV=production or on
// Railway. They make their own users (pv-* @example.com) and remove what they made at the end. Nothing is sent anywhere: Resend
// stays off, Discord is not set up, Sumsub is never called.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
const PORT = DB_OK && /^81\d\d$/.test(String(process.env.FS_PORT || '')) && +process.env.FS_PORT >= 8101 && +process.env.FS_PORT <= 8199 ? +process.env.FS_PORT : 0;
if (!DB_OK) delete process.env.DATABASE_URL;
delete process.env.RESEND_API_KEY;

const U = require(path.join(ROOT, 'server/util'));
const M = require(path.join(ROOT, 'server/mail'));
const P = require(path.join(ROOT, 'server/privacy'));
const sha = (t) => crypto.createHash('sha256').update(String(t), 'utf8').digest('hex');
const tag = 'pv' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex');

// ---------------- static ----------------
test('maskEmail and errLine: no address and no Postgres detail in a log line', () => {
  assert.equal(U.maskEmail('jane.doe@example.com'), 'j***@example.com');
  assert.equal(U.maskEmail(''), '');
  const pg = Object.assign(new Error('duplicate key value violates unique constraint "users_email_key"'), { code: '23505', severity: 'ERROR', constraint: 'users_email_key', detail: 'Key (email)=(jane@example.com) already exists.' });
  assert.equal(U.errLine(pg), 'pg 23505 users_email_key');
  const pg2 = Object.assign(new Error('invalid input syntax for type integer: "jane@example.com"'), { code: '22P02', severity: 'ERROR', routine: 'pg_strtoint32' });
  assert.equal(U.errLine(pg2), 'pg 22P02');
  assert.match(U.errLine(new Error('plain')), /^Error: plain/);
});

test('maskStored: security emails lose link tokens and codes; other emails are untouched', () => {
  assert.equal(M.maskStored('Go: https://x.test/reset-password?token=Ab_c-9', 'pwreset'), 'Go: https://x.test/reset-password?token=[hidden]');
  assert.equal(M.maskStored('open https://x.test/staff-invite?token=zz9\n\nFundedSky', 'staffinvite'), 'open https://x.test/staff-invite?token=[hidden]\n\nFundedSky');
  assert.equal(M.maskStored('Your FundedSky code: 482913', 'confirm', ['482913']), 'Your FundedSky code: [hidden]');
  assert.equal(M.maskStored('Code 482913 https://x.test/verify-email?code=482913&a=1', 'confirm', ['482913']), 'Code [hidden] https://x.test/verify-email?code=[hidden]&a=1');
  // a promo code in a marketing link stays: staff may send it again, and it is not a secret
  assert.equal(M.maskStored('https://x.test/checkout/payment?order=A1&code=BACK-12345', 'abandon1', ['BACK-12345']), 'https://x.test/checkout/payment?order=A1&code=BACK-12345');
});

test('redact: the trader\'s name, email, phone and username leave a staff reply, other words stay', () => {
  const who = { exact: ['Jane', 'Doe', 'Jane Doe'], any: ['jane@example.com', '+12025550101', 'janetrades'] };
  assert.equal(P.redact('Hi Jane, we wrote to JANE@example.com and +12025550101 (janetrades). Doe-nut? Janet stays.', who), 'Hi [removed], we wrote to [removed] and [removed] ([removed]). [removed]-nut? Janet stays.');
});

test('reset and verify pages: the token leaves the address bar before any other script, and no chat or analytics load', { skip: !fs.existsSync(path.join(ROOT, 'web/dist/reset-password.html')) && 'run npm run build first' }, () => {
  for (const f of ['reset-password.html', 'reset-password-light.html', 'verify.html', 'verify-light.html']) {
    const s = fs.readFileSync(path.join(ROOT, 'web/dist', f), 'utf8');
    const strip = s.indexOf('history.replaceState(history.state'); assert.ok(strip > 0, f + ': strips the link');
    assert.ok(strip < s.indexOf('<script src='), f + ': before the first script file');
    assert.ok(!/fschat\.js|pay\.js|posthog|crisp/i.test(s.replace(/<template[\s\S]*?<\/template>/, '')), f + ': no chat or analytics');
  }
  // the other sign-in pages keep them
  assert.match(fs.readFileSync(path.join(ROOT, 'web/dist/login.html'), 'utf8'), /pay\.js/);
  assert.match(fs.readFileSync(path.join(ROOT, 'web/runtime/dc.js'), 'utf8'), /window\.__FSQ/);
});

test('the retention step runs from housekeeping, and Discord retention is not behind the bot check', () => {
  const a = fs.readFileSync(path.join(ROOT, 'server/automations.js'), 'utf8');
  const hk = a.slice(a.indexOf('async function housekeeping'), a.indexOf('const PRUNE'));
  assert.match(hk, /require\('\.\/privacy'\)\.daily\(\)/);
  for (const m of ['dc_ops', 'dc_safety']) { const p = require(path.join(ROOT, 'server', m)); assert.equal(typeof p.retention, 'function', m); assert.equal(p.tick, undefined, m + ': no retention left in the bot-only tick'); }
});

// ---------------- database ----------------
const DB = DB_OK ? require(path.join(ROOT, 'server/db')) : null;
const made = { users: [], kv: [], audit: [], orders: [], tickets: [], dctk: [], news: [] };
async function mkUser(n, extra = {}) {
  const tid = `T-${tag}-${n}`.toUpperCase(); const email = `${tag}-${n}@example.com`;
  const u = await DB.one(`INSERT INTO users(tid,email,pass_hash,first,last,phone,role,kyc_ref,tax_ref,stripe_customer,settings) VALUES($1,$2,'x',$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [tid, email, extra.first || 'Jane', extra.last || 'Doe', extra.phone || '+12025550101', extra.role || 'trader', extra.kyc_ref || null, extra.tax_ref || null, extra.stripe || null, JSON.stringify(extra.settings || {})]);
  made.users.push(u.id); return u;
}
// A trader with a row in every table anonymize must clear, and a second trader whose rows must stay
async function seed(u, o) {
  await require(path.join(ROOT, 'server/maillist')).init();
  await DB.q("INSERT INTO newsletter(email,src,user_id,consent_at,ip,country) VALUES($1,'popup',$2,now(),'203.0.113.7','us')", [u.email, u.id]);
  await DB.q("INSERT INTO newsletter(email,src,user_id,consent_at,ip) VALUES($1,'home',$2,now(),'203.0.113.8')", [o.email, o.id]); made.news.push(u.email, o.email);
  await DB.q("INSERT INTO tokens(token,hashed,user_id,kind,expires_at,email) VALUES($1,true,$2,'reset',now()+interval '1 hour',NULL),($3,true,$2,'emailchg',now()+interval '1 hour','new-' || $4)", [sha(tag + 'r' + u.id), u.id, sha(tag + 'e' + u.id), u.email]);
  await DB.q("INSERT INTO tokens(token,hashed,user_id,kind,expires_at) VALUES($1,true,$2,'reset',now()+interval '1 hour')", [sha(tag + 'o' + o.id), o.id]);
  await DB.q("INSERT INTO outbox(to_email,subject,body,template,status,user_id) VALUES($1,'Welcome, Jane','Hi Jane, your code BACK-1','welcome','logged',$2),($1,'Old mail','by address only','','logged',NULL),($3,'Hi Other','keep me','welcome','logged',$4)", [u.email, u.id, o.email, o.id]);
  const t1 = await DB.one("INSERT INTO tickets(user_id,subject,status) VALUES($1,'Jane Doe payout question','solved') RETURNING id", [u.id]);
  const t2 = await DB.one("INSERT INTO tickets(user_id,subject,channel,status,guest_name,guest_email) VALUES(NULL,'Chat from Jane','Chat','solved','Jane D',$1) RETURNING id", [u.email]);
  const t3 = await DB.one("INSERT INTO tickets(user_id,subject,status) VALUES($1,'Other ticket','open') RETURNING id", [o.id]); made.tickets.push(t1.id, t2.id, t3.id);
  const m1 = await DB.one("INSERT INTO ticket_msgs(ticket_id,author_id,staff,body) VALUES($1,$2,false,'My SSN is 123-45-6789') RETURNING id", [t1.id, u.id]);
  // staff replies come from a support user made here (a fixed id such as 9 may not exist after the mock data is reseeded)
  const st = await mkUser('staff' + u.id, { role: 'support', first: 'Sam', last: 'Agent', phone: '+12025550199' });
  await DB.q("INSERT INTO ticket_msgs(ticket_id,author_id,staff,body) VALUES($1,$2,true,$3)", [t1.id, st.id, `Hi Jane, we emailed ${u.email} about the payout P-1 for $500.`]);
  await DB.q("INSERT INTO ticket_msgs(ticket_id,author_id,staff,body) VALUES($1,NULL,false,'guest says hi, I am Jane D'),($1,$2,true,'Hello Jane D')", [t2.id, st.id]);
  await DB.q("INSERT INTO ticket_msgs(ticket_id,author_id,staff,body) VALUES($1,$2,false,'other trader text')", [t3.id, o.id]);
  await DB.q("INSERT INTO ticket_files(key,ticket_id,msg_id,owner_id,name,mime,size,sha256,data) VALUES($1,$2,$3,$4,'id.png','image/png',1,'x','\\x00')", [tag + 'f1', t1.id, m1.id, u.id]);
  for (const x of [u, o]) { await DB.q("INSERT INTO kv(k,v) VALUES($1,'[\"Chrome on Mac\"]'),($2,'[\"abcdef0123456789\"]') ON CONFLICT (k) DO NOTHING", ['devices.' + x.id, 'did.' + x.id]); made.kv.push('devices.' + x.id, 'did.' + x.id); }
  const a = await DB.all(`INSERT INTO audit(actor_id,action,target,meta) VALUES($1,'auth.login',$2,'{"ip":"203.0.113.7","device":"Chrome on Mac","mfa":true}'),
    (NULL,'payment.decline_cap','O-${tag}',jsonb_build_object('ip','203.0.113.9','user',$1::int,'caps',jsonb_build_array('ip'))),
    ($3,'auth.login',$4,'{"ip":"198.51.100.1","device":"Safari on iPhone"}') RETURNING id`, [u.id, u.tid, o.id, o.tid]); made.audit.push(...a.map((r) => r.id));
  return { t1: t1.id, t2: t2.id, t3: t3.id };
}
async function check(u, o, t, newEmail) {
  const n = async (q, p) => (await DB.one(q, p)).n;
  assert.equal(await n('SELECT count(*)::int n FROM newsletter WHERE user_id=$1 OR lower(email)=lower($2)', [u.id, u.email]), 0, 'email list row gone');
  assert.equal(await n('SELECT count(*)::int n FROM newsletter WHERE user_id=$1', [o.id]), 1, 'other trader keeps theirs');
  assert.equal(await n('SELECT count(*)::int n FROM tokens WHERE user_id=$1', [u.id]), 0, 'tokens gone');
  assert.equal(await n('SELECT count(*)::int n FROM tokens WHERE user_id=$1', [o.id]), 1);
  const ob = await DB.all('SELECT * FROM outbox WHERE user_id=$1 OR lower(to_email)=lower($2) OR lower(to_email)=lower($3) ORDER BY id', [u.id, u.email, newEmail]);
  assert.equal(ob.length, 2); for (const r of ob) { assert.equal(r.to_email, newEmail); assert.equal(r.body, ''); assert.equal(r.subject, P.GONE); assert.ok(r.template != null); }
  assert.equal((await DB.one('SELECT body FROM outbox WHERE user_id=$1', [o.id])).body, 'keep me');
  const tk = await DB.all('SELECT * FROM tickets WHERE id = ANY($1) ORDER BY id', [[t.t1, t.t2, t.t3]]);
  assert.deepEqual(tk.map((x) => x.subject), [P.GONE, P.GONE, 'Other ticket'], 'subjects blanked, rows kept');
  assert.equal(tk[1].guest_email, null); assert.equal(tk[1].guest_name, null);
  const msgs = (await DB.all('SELECT ticket_id, staff, body FROM ticket_msgs WHERE ticket_id = ANY($1) ORDER BY id', [[t.t1, t.t2, t.t3]]));
  assert.ok(!JSON.stringify(msgs).includes('123-45-6789') && !JSON.stringify(msgs).includes(u.email) && !/Jane/.test(JSON.stringify(msgs)), 'no personal data left in messages: ' + JSON.stringify(msgs));
  assert.ok(msgs.some((m) => m.staff && /payout P-1 for \$500/.test(m.body)), 'staff reply keeps the facts');
  assert.ok(msgs.some((m) => m.body === 'other trader text'));
  assert.equal(await n('SELECT count(*)::int n FROM ticket_files WHERE key=$1', [tag + 'f1']), 0, 'files gone');
  assert.equal(await n('SELECT count(*)::int n FROM kv WHERE k = ANY($1)', [['devices.' + u.id, 'did.' + u.id]]), 0, 'device lists gone');
  assert.equal(await n('SELECT count(*)::int n FROM kv WHERE k = ANY($1)', [['devices.' + o.id, 'did.' + o.id]]), 2);
  const au = await DB.all('SELECT target, meta FROM audit WHERE id = ANY($1) ORDER BY id', [made.audit.slice(-3)]);
  assert.deepEqual(au[0].meta, { mfa: true }, 'sign-in keeps the row, loses ip and device');
  assert.equal(au[1].meta.ip, undefined); assert.equal(au[1].meta.user, u.id);
  assert.equal(au[2].meta.ip, '198.51.100.1', 'another trader\'s entry untouched');
  const after = await DB.one('SELECT * FROM users WHERE id=$1', [u.id]);
  assert.equal(after.stripe_customer, null); assert.equal(after.settings.googleSub, undefined); assert.equal(after.settings.nMkt, false);
  assert.equal(after.kyc_ref, 'fs-' + u.id, 'kyc_ref kept'); assert.ok(after.settings.kyc_delete_pending, 'Sumsub deletion marked pending');
  assert.equal(after.tax_ref, 'self:W-9', 'tax record reference kept');
}

test('scrub: every table of the deleted trader, nothing of anyone else', { skip: !DB_OK && 'needs DATABASE_URL' }, async () => {
  const u = await mkUser('a', { kyc_ref: 'pending', tax_ref: 'self:W-9', stripe: 'cus_test', settings: { googleSub: '1234567890', nMkt: true } });
  await DB.q("UPDATE users SET kyc_ref='fs-' || id WHERE id=$1", [u.id]); u.kyc_ref = 'fs-' + u.id;
  const o = await mkUser('b', { first: 'Other', last: 'Person' });
  const t = await seed(u, o);
  const gone = 'deleted-' + u.id + '@deleted.fundedsky.invalid';
  const r = await DB.tx(async (c) => { await c.q("UPDATE users SET email=$2 WHERE id=$1", [u.id, gone]); return P.scrub(c, u, gone); });
  assert.equal(r.newsletter, 1); assert.equal(r.tokens, 2); assert.equal(r.outbox, 2); assert.equal(r.tickets, 2); assert.equal(r.devices, 2); assert.equal(r.audit, 2); assert.equal(r.kycDeletePending, true);
  await check(u, o, t, gone);
  // a second run (a retry after a failure) finds nothing new and breaks nothing
  await DB.tx((c) => P.scrub(c, Object.assign({}, u, { email: gone }), gone)); await check(u, o, t, gone);
});

function req(host, method, p, tok, body) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const headers = { Host: host + ':' + PORT, Cookie: 'fs_sess=' + tok, Origin: 'http://' + host + ':' + PORT, 'User-Agent': 'privacy-test' };
    if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = data.length; }
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, text: b })); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
test('anonymize route: admin only; covers every table; audit entry keeps counts only', { skip: !PORT && 'needs FS_PORT and DATABASE_URL of a lane' }, async () => {
  const admin = await mkUser('adm', { role: 'admin' }); const sup = await mkUser('sup', { role: 'support' });
  const toks = {}; for (const [k, x] of [['admin', admin], ['support', sup]]) { toks[k] = tag + k + crypto.randomBytes(8).toString('hex'); await DB.q("INSERT INTO sessions(token,hashed,user_id,ua,ip,expires_at,mfa) VALUES($1,true,$2,'privacy-test','127.0.0.1',now()+interval '1 hour',true)", [sha(toks[k]), x.id]); }
  await DB.q("UPDATE users SET mfa_on=true, verified=true WHERE id = ANY($1)", [[admin.id, sup.id]]);
  const u = await mkUser('c', { tax_ref: 'self:W-9', stripe: 'cus_test2', settings: { googleSub: '99887766', nMkt: true } }); await DB.q("UPDATE users SET kyc_ref='fs-' || id WHERE id=$1", [u.id]); u.kyc_ref = 'fs-' + u.id;
  const o = await mkUser('d', { first: 'Other', last: 'Person' });
  toks.trader = tag + 'tr' + crypto.randomBytes(8).toString('hex'); await DB.q("INSERT INTO sessions(token,hashed,user_id,ua,ip,expires_at) VALUES($1,true,$2,'privacy-test','127.0.0.1',now()+interval '1 hour')", [sha(toks.trader), o.id]);
  const t = await seed(u, o);
  assert.equal((await req('admin.fundedsky.localhost', 'POST', `/api/admin/users/${u.id}/anonymize`, toks.support, {})).status, 403, 'support refused');
  assert.ok([401, 403].includes((await req('admin.fundedsky.localhost', 'POST', `/api/admin/users/${u.id}/anonymize`, toks.trader, {})).status), 'trader refused');
  assert.equal((await DB.one('SELECT count(*)::int n FROM newsletter WHERE user_id=$1', [u.id])).n, 1, 'nothing changed by a refused call');
  // an open chargeback keeps the evidence: refused with 409 until Finance closes it
  const cb = 'CB-' + tag.toUpperCase(); made.kv.push('dispute.' + cb);
  await DB.q('INSERT INTO kv(k,v) VALUES($1,$2)', ['dispute.' + cb, JSON.stringify({ id: cb, user: u.id, status: 'evidence', amount: 99 })]);
  const r409 = await req('admin.fundedsky.localhost', 'POST', `/api/admin/users/${u.id}/anonymize`, toks.admin, {});
  assert.equal(r409.status, 409, r409.text); assert.match(r409.text, new RegExp(cb));
  assert.equal((await DB.one('SELECT email FROM users WHERE id=$1', [u.id])).email, u.email, 'nothing deleted while the chargeback is open');
  await DB.q("UPDATE kv SET v = v || '{\"status\":\"lost\"}' WHERE k=$1", ['dispute.' + cb]);
  const r = await req('admin.fundedsky.localhost', 'POST', `/api/admin/users/${u.id}/anonymize`, toks.admin, {});
  assert.equal(r.status, 200, r.text);
  const gone = 'deleted-' + u.id + '@deleted.fundedsky.invalid';
  await check(u, o, t, gone);
  const a = await DB.one("SELECT meta FROM audit WHERE action='user.anonymize' AND target=$1 ORDER BY id DESC LIMIT 1", [u.tid]); made.audit.push(...(await DB.all("SELECT id FROM audit WHERE actor_id=$1 OR target=$2", [admin.id, u.tid])).map((x) => x.id));
  assert.equal(a.meta.kycDeletePending, true); assert.equal(a.meta.cleared.newsletter, 1); assert.ok(!JSON.stringify(a.meta).includes(u.email), 'the entry names no address');
  // staff cannot send a deleted trader's email again
  const ob = await DB.one('SELECT id FROM outbox WHERE to_email=$1 LIMIT 1', [gone]);
  assert.equal((await req('admin.fundedsky.localhost', 'POST', `/api/admin/emails/resend/${ob.id}`, toks.admin, {})).status, 400);
  await DB.q('DELETE FROM sessions WHERE user_id = ANY($1)', [[admin.id, sup.id, o.id, u.id]]);
});

test('outbox and log: a reset link and a sign-up code are stored masked; the log line has no address or subject', { skip: !DB_OK && 'needs DATABASE_URL' }, async () => {
  const u = await mkUser('m');
  const logs = []; const keep = console.log; console.log = (...a) => { logs.push(a.join(' ')); };
  let id1, id2;
  try {
    id1 = await M.deliverRaw({ to: u.email, subject: 'Reset your FundedSky password', body: 'Choose: http://x.test/reset-password?token=RAWTOKEN123abc', template: 'pwreset', uid: u.id });
    id2 = await M.deliverRaw({ to: u.email, subject: 'Your FundedSky code: 731904', body: 'Code 731904 http://x.test/verify-email?code=731904', template: 'confirm', uid: u.id, secrets: ['731904'] });
  } finally { console.log = keep; }
  const rows = await DB.all('SELECT * FROM outbox WHERE id = ANY($1) ORDER BY id', [[id1, id2]]);
  assert.ok(!JSON.stringify(rows).includes('RAWTOKEN123abc') && !JSON.stringify(rows).includes('731904'), JSON.stringify(rows));
  assert.match(rows[0].body, /token=\[hidden\]/); assert.equal(rows[1].subject, 'Your FundedSky code: [hidden]');
  const line = logs.filter((l) => /^\[mail\]/.test(l)).join('\n');
  assert.ok(line && !line.includes(u.email) && !line.includes('731904') && !/Reset your/.test(line), line);
  assert.ok(line.includes(U.maskEmail(u.email)));
  // a click on the reset link reported by Resend is saved with the token hidden too
  await DB.q('UPDATE outbox SET ext_id=$2 WHERE id=$1', [id1, 'qa-' + tag]);
  await M._resendEvent({ created_at: new Date().toISOString() }, 'clicked', { email_id: 'qa-' + tag, click: { link: 'http://x.test/reset-password?token=RAWTOKEN123abc' } });
  const ev = (await DB.one('SELECT events FROM outbox WHERE id=$1', [id1])).events;
  assert.equal(ev[ev.length - 1].link, 'http://x.test/reset-password?token=[hidden]');
  await DB.q('DELETE FROM outbox WHERE id = ANY($1)', [[id1, id2]]);
});

test('retention: tickets 3 years after solved, device and address fields 2 years, Discord with the bot off; once a day', { skip: !DB_OK && 'needs DATABASE_URL' }, async () => {
  const D = require(path.join(ROOT, 'server/discord'));
  assert.equal(await D.bot(), null, 'the lane has no Discord bot set up: retention must run anyway');
  const u = await mkUser('r');
  const tOld = await DB.one("INSERT INTO tickets(user_id,subject,status,guest_name,guest_email) VALUES($1,'Old ticket','solved','G','g@example.com') RETURNING id", [u.id]);
  const tNew = await DB.one("INSERT INTO tickets(user_id,subject,status) VALUES($1,'Recent ticket','solved') RETURNING id", [u.id]);
  const tOpen = await DB.one("INSERT INTO tickets(user_id,subject,status) VALUES($1,'Open old ticket','open') RETURNING id", [u.id]); made.tickets.push(tOld.id, tNew.id, tOpen.id);
  await DB.q("UPDATE tickets SET solved_at = now() - interval '3 years 1 day' WHERE id=$1", [tOld.id]); await DB.q("UPDATE tickets SET solved_at = now() - interval '3 years' + interval '1 day' WHERE id=$1", [tNew.id]);
  await DB.q("UPDATE tickets SET created_at = now() - interval '5 years' WHERE id=$1", [tOpen.id]);
  for (const t of [tOld, tNew, tOpen]) { const m = await DB.one("INSERT INTO ticket_msgs(ticket_id,author_id,staff,body) VALUES($1,$2,false,'hello') RETURNING id", [t.id, u.id]); await DB.q("INSERT INTO ticket_files(key,ticket_id,msg_id,owner_id,name,mime,size,sha256,data) VALUES($1,$2,$3,$4,'f.png','image/png',1,'x','\\x00')", [tag + 'rf' + t.id, t.id, m.id, u.id]); }
  const au = await DB.all(`INSERT INTO audit(actor_id,action,target,meta,created_at) VALUES($1,'auth.login',$2,'{"ip":"203.0.113.1","device":"Chrome on Mac","mfa":true}', now() - interval '2 years 1 day'),
    ($1,'auth.login',$2,'{"ip":"203.0.113.2","device":"Chrome on Mac"}', now() - interval '2 years' + interval '1 day'), ($1,'odd',$2,'"scalar"', now() - interval '3 years') RETURNING id`, [u.id, u.tid]); made.audit.push(...au.map((r) => r.id));
  const kOld = 'devices.' + (900000000 + Math.floor(Math.random() * 99999)); const kNew = 'did.' + (900000000 + Math.floor(Math.random() * 99999)); made.kv.push(kOld, kNew);
  await DB.q("INSERT INTO kv(k,v,updated_at) VALUES($1,'[\"Chrome on Mac\"]', now() - interval '2 years 1 day'),($2,'[\"abc\"]', now() - interval '1 year')", [kOld, kNew]);
  await require(path.join(ROOT, 'server/maillist')).init();
  const nOld = tag + '-nlold@example.com', nNew = tag + '-nlnew@example.com'; made.news.push(nOld, nNew);
  await DB.q("INSERT INTO newsletter(email,ip,created_at) VALUES($1,'203.0.113.3', now() - interval '2 years 1 day'),($2,'203.0.113.4', now() - interval '1 year')", [nOld, nNew]);
  const oOld = await DB.one("INSERT INTO orders(code,user_id,kind,meta,created_at) VALUES($1,$2,'evaluation','{\"payIp\":\"203.0.113.5\",\"cardFp\":\"fp1\"}', now() - interval '2 years 1 day') RETURNING id", ['PV' + tag + 'a', u.id]);
  const oNew = await DB.one("INSERT INTO orders(code,user_id,kind,meta) VALUES($1,$2,'evaluation','{\"payIp\":\"203.0.113.6\"}') RETURNING id", ['PV' + tag + 'b', u.id]); made.orders.push(oOld.id, oNew.id);
  const th = (n) => '7999' + tag.replace(/\D/g, '').slice(0, 6).padEnd(6, '0') + String(n).padStart(6, '0'); made.dctk.push(th(1), th(2));
  await DB.q("INSERT INTO discord_tickets(thread_id, channel_id, discord_id, status, closed_at, transcript) VALUES($1,'1','300000000000000001','closed', now() - interval '13 months','{}'),($2,'1','300000000000000001','closed', now() - interval '11 months','{}')", [th(1), th(2)]);
  const day = new Date('2031-01-02T15:00:00Z'); const key = 'retention:2031-01-02';
  await DB.q('DELETE FROM auto_sent WHERE key=$1', [key]);
  try {
    const n = await P.daily(day); assert.ok(n >= 5, 'counted ' + n);
    assert.equal(await P.daily(day), 0, 'once a day');
  } finally { await DB.q('DELETE FROM auto_sent WHERE key=$1', [key]); }
  const tk = await DB.all('SELECT id, subject, guest_name, guest_email FROM tickets WHERE id = ANY($1) ORDER BY id', [[tOld.id, tNew.id, tOpen.id]]);
  assert.deepEqual(tk.map((x) => x.subject), [P.RETIRED, 'Recent ticket', 'Open old ticket']); assert.equal(tk[0].guest_email, null);
  const msgs = await DB.all('SELECT ticket_id FROM ticket_msgs WHERE ticket_id = ANY($1)', [[tOld.id, tNew.id, tOpen.id]]);
  assert.deepEqual(msgs.map((m) => m.ticket_id).sort(), [tNew.id, tOpen.id].sort(), 'old messages gone, others kept');
  assert.equal((await DB.one('SELECT count(*)::int n FROM ticket_files WHERE ticket_id=$1', [tOld.id])).n, 0);
  const a = await DB.all('SELECT meta FROM audit WHERE id = ANY($1) ORDER BY id', [au.map((r) => r.id)]);
  assert.deepEqual(a[0].meta, { mfa: true }); assert.equal(a[1].meta.ip, '203.0.113.2'); assert.equal(a[2].meta, 'scalar');
  assert.equal((await DB.all('SELECT k FROM kv WHERE k = ANY($1)', [[kOld, kNew]])).map((r) => r.k).join(), kNew);
  assert.equal((await DB.one('SELECT ip FROM newsletter WHERE email=$1', [nOld])).ip, null); assert.equal((await DB.one('SELECT ip FROM newsletter WHERE email=$1', [nNew])).ip, '203.0.113.4');
  const om = await DB.all('SELECT id, meta FROM orders WHERE id = ANY($1) ORDER BY id', [[oOld.id, oNew.id]]);
  assert.deepEqual(om[0].meta, { cardFp: 'fp1' }); assert.equal(om[1].meta.payIp, '203.0.113.6');
  assert.deepEqual((await DB.all('SELECT thread_id FROM discord_tickets WHERE thread_id = ANY($1)', [[th(1), th(2)]])).map((r) => r.thread_id), [th(2)], 'Discord transcript over a year old deleted with the bot off');
});

test('chargeback evidence: Emails Delivered still lists a trader\'s sent emails (masked security emails included)', { skip: !DB_OK && 'needs DATABASE_URL' }, async () => {
  const u = await mkUser('ev');
  await DB.q("INSERT INTO outbox(to_email,subject,body,template,status,user_id) VALUES($1,'Your receipt for FS-1','x','order','sent',$2),($1,'Your FundedSky code: [hidden]','x','confirm','sent',$2)", [u.email, u.id]);
  const pk = await require(path.join(ROOT, 'server/disputes')).buildPack({ id: 'CB-T', user: u.id, amount: 1 });
  assert.equal(pk.ev.emails, true); assert.match(pk.text, /Your receipt for FS-1/); assert.match(pk.text, /code: \[hidden\]/);
});

test('Sumsub: a late event or a staff Sync KYC never brings a deleted trader\'s details back', { skip: !DB_OK && 'needs DATABASE_URL' }, async () => {
  const u = await mkUser('del'); await DB.q("UPDATE users SET email=$2, kyc_ref='fs-' || id WHERE id=$1", [u.id, 'deleted-' + u.id + '@deleted.fundedsky.invalid']);
  const FL = require(path.join(ROOT, 'server/flows'));
  assert.deepEqual(await FL.sumsubHandle({ type: 'applicantReviewed', externalUserId: 'fs-' + u.id, createdAtMs: '2026-12-04 10:00:00.000', reviewResult: { reviewAnswer: 'GREEN' } }, {}), { skipped: 'personal data deleted' });
  await assert.rejects(FL.kycSync(u.id), (e) => e.status === 409 && /deleted/.test(e.message));
  assert.equal((await DB.one('SELECT kyc_status FROM users WHERE id=$1', [u.id])).kyc_status, 'none');
});

test('retention: a failed step is tried again at most once an hour, not every 15 minutes', { skip: !DB_OK && 'needs DATABASE_URL' }, async () => {
  const keep = Object.assign({}, P.STEPS); let calls = 0; for (const k of Object.keys(P.STEPS)) P.STEPS[k] = async () => 0;
  P.STEPS.devices = async () => { calls++; throw new Error('boom'); };
  const day = '2031-02-03'; const at = (h, m) => new Date(`${day}T${String(h + 5).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`);
  const errs = console.error; console.error = () => {};
  try {
    await P.daily(at(9, 0)); assert.equal(calls, 1);
    await P.daily(at(9, 15)); await P.daily(at(9, 45)); assert.equal(calls, 1, 'not again in the same hour');
    await P.daily(at(10, 0)); assert.equal(calls, 2, 'again the next hour');
    P.STEPS.devices = async () => { calls++; return 0; };
    await P.daily(at(11, 0)); assert.equal(calls, 3, 'the hour after, it works');
    await P.daily(at(12, 0)); assert.equal(calls, 3, 'done for the day once it worked');
  } finally { console.error = errs; Object.assign(P.STEPS, keep); await DB.q("DELETE FROM auto_sent WHERE key LIKE $1", ['retention:' + day + '%']); }
});

test('cleanup', { skip: !DB_OK && 'needs DATABASE_URL' }, async () => {
  const ids = made.users;
  await DB.q('DELETE FROM discord_tickets WHERE thread_id = ANY($1)', [made.dctk]);
  await DB.q('DELETE FROM ticket_files WHERE owner_id = ANY($1) OR ticket_id = ANY($2)', [ids, made.tickets]);
  await DB.q('DELETE FROM ticket_msgs WHERE ticket_id = ANY($1)', [made.tickets]); await DB.q('DELETE FROM tickets WHERE id = ANY($1) OR user_id = ANY($2)', [made.tickets, ids]);
  await DB.q('DELETE FROM newsletter WHERE email = ANY($1) OR user_id = ANY($2)', [made.news, ids]);
  await DB.q('DELETE FROM outbox WHERE user_id = ANY($1)', [ids]); await DB.q('DELETE FROM kv WHERE k = ANY($1)', [made.kv]);
  await DB.q('DELETE FROM audit WHERE id = ANY($1) OR actor_id = ANY($2)', [made.audit, ids]);
  await DB.q("DELETE FROM jobs_log WHERE job='retention' AND created_at > now() - interval '10 minutes'");
  await DB.q('DELETE FROM orders WHERE id = ANY($1) OR user_id = ANY($2)', [made.orders, ids]);
  for (const t of ['sessions', 'tokens', 'notifications', 'payout_methods', 'data_exports', 'accounts']) await DB.q(`DELETE FROM ${t} WHERE user_id = ANY($1)`, [ids]).catch(() => {});
  await DB.q('DELETE FROM users WHERE id = ANY($1)', [ids]);
  await DB.pool.end();
});
