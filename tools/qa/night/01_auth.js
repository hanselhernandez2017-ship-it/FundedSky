// Auth: sign-up, verify, sign-in, 2FA, forgot/reset, password change, sessions, sign-out, role checks
const L = require('./lib');
const { api, sql, one, rec: _r } = L;
(async () => {
  const S = L.suite('01_auth'); const rec = S.rec;
  const rnd = Date.now().toString(36);
  const email = `nt-auth-${rnd}@example.com`; const pw = 'Night' + rnd + '9A';
  const cookieOf = (r) => { const sc = [].concat(r.headers['set-cookie'] || []); const m = sc.map((c) => /^fs_sess=([^;]*)/.exec(c)).find(Boolean); return m ? m[1] : null; };
  const ob0 = await L.maxId('outbox');

  // ---- sign-up refusals
  let r = await api('app', 'POST', '/api/auth/signup', { body: { email, password: pw, first: 'Night', last: 'Tester', country: 'United States', consent: false } });
  rec('auth.signup.noconsent', r.status === 400, 'sign-up without consent refused', r.status + ' ' + r.text);
  r = await api('app', 'POST', '/api/auth/signup', { body: { email, password: 'short', first: 'Night', last: 'Tester', country: 'United States', consent: true } });
  rec('auth.signup.weakpw', r.status === 400, 'weak password refused', r.status);
  r = await api('app', 'POST', '/api/auth/signup', { body: { email, password: pw, first: 'Night', last: 'Tester', country: 'Narnia', consent: true } });
  rec('auth.signup.country', r.status === 400, 'unknown country refused', r.status);
  r = await api('app', 'POST', '/api/auth/signup', { body: { email, password: pw, first: '<b>x</b>', last: 'Tester', country: 'United States', consent: true } });
  rec('auth.signup.name', r.status === 400, 'markup in name refused', r.status);

  // ---- sign-up
  r = await api('app', 'POST', '/api/auth/signup', { body: { email, password: pw, first: 'Night', last: 'Tester', country: 'United States', consent: true, phone: '2025550123', phoneIso: 'US' } });
  let tok = cookieOf(r);
  rec('auth.signup', r.status === 200 && !!tok, 'sign-up creates a session cookie', r.status + ' ' + r.text);
  const u = await one('SELECT * FROM users WHERE email=$1', [email]);
  rec('auth.signup.row', u && u.role === 'trader' && u.verified === false && u.status === 'active' && /^T-/.test(u.tid), 'user row created as unverified trader', u && { role: u.role, verified: u.verified });
  rec('auth.signup.agreements', u && u.agreements && u.agreements.terms && u.agreements.privacy, 'consent timestamps stored', u && u.agreements);
  const sess = tok ? await one('SELECT * FROM sessions WHERE token=$1', [L.tokHash(tok)]) : null;
  rec('auth.signup.session.hashed', sess && sess.hashed === true && sess.user_id === u.id, 'session stored hashed');
  const conf = await one("SELECT * FROM outbox WHERE id>$1 AND template='confirm' AND user_id=$2", [ob0, u.id]);
  rec('auth.signup.email', !!conf, 'confirm email row in outbox', conf && conf.status);
  r = await api('app', 'POST', '/api/auth/signup', { body: { email, password: pw, first: 'Night', last: 'Tester', country: 'United States', consent: true } });
  rec('auth.signup.dup', r.status === 400, 'duplicate email refused', r.status);
  r = await api('app', 'GET', '/api/me', { tok });
  rec('auth.me', r.json && r.json.user && r.json.user.email === email, '/api/me returns the signed-in user', r.text.slice(0, 200));

  // ---- email verify
  r = await api('app', 'POST', '/api/auth/verify', { tok, body: { code: '000000' } });
  rec('auth.verify.wrong', r.status === 400, 'wrong code refused', r.status);
  r = await api('app', 'POST', '/api/auth/verify', { body: { code: '000000' } });
  rec('auth.verify.anon', r.status === 401, 'verify while logged out refused', r.status);
  const vt = await one("SELECT token FROM tokens WHERE user_id=$1 AND kind='verify' AND used=false ORDER BY created_at DESC LIMIT 1", [u.id]);
  const code = vt && vt.token.split(':')[1];
  rec('auth.verify.code.masked', conf && code && !conf.body.includes(code) && !conf.subject.includes(code) && conf.body.includes('[hidden]'), 'the outbox keeps the confirm email without the code (mail.maskStored)');
  r = await api('app', 'POST', '/api/auth/verify', { tok, body: { code } });
  const u2 = await one('SELECT verified FROM users WHERE id=$1', [u.id]);
  rec('auth.verify', r.status === 200 && u2.verified === true, 'right code confirms the email', r.status + ' ' + r.text);
  await L.wait(400);
  rec('auth.verify.welcome', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='welcome' AND user_id=$2", [ob0, u.id])), 'welcome email row after confirming');
  r = await api('app', 'POST', '/api/auth/verify', { tok, body: { code } });
  rec('auth.verify.reuse', r.status === 400, 'used code cannot be reused', r.status);

  // ---- resend / change email before verify (separate user)
  const e2 = `nt-auth2-${rnd}@example.com`;
  r = await api('app', 'POST', '/api/auth/signup', { body: { email: e2, password: pw, first: 'Night', last: 'Two', country: 'Canada', consent: true, phone: '4165550123', phoneIso: 'CA' } });
  const tok2 = cookieOf(r); const u2b = await one('SELECT id FROM users WHERE email=$1', [e2]);
  const e3 = `nt-auth3-${rnd}@example.com`;
  r = await api('app', 'POST', '/api/auth/email', { tok: tok2, body: { email: e3 } });
  const u2c = await one('SELECT email FROM users WHERE id=$1', [u2b.id]);
  rec('auth.changeEmail', r.status === 200 && u2c.email === e3, 'unconfirmed user can fix their email', r.status + ' ' + r.text);
  const oldCode = await one("SELECT 1 FROM tokens WHERE user_id=$1 AND kind='verify' AND used=false AND email=$2", [u2b.id, e2]);
  rec('auth.changeEmail.oldcode', !oldCode, 'old address code is retired');
  r = await api('app', 'POST', '/api/auth/resend', { tok: tok2 });
  rec('auth.resend', r.status === 200, 'resend confirm code', r.status);
  r = await api('app', 'POST', '/api/auth/email', { tok, body: { email: e3 + 'x' } });
  rec('auth.changeEmail.verified', r.status === 400, 'confirmed user cannot self-change email', r.status);

  // ---- login
  r = await api('app', 'POST', '/api/auth/login', { body: { email, password: pw + 'x' } });
  rec('auth.login.wrong', r.status === 401, 'wrong password refused', r.status);
  r = await api('app', 'POST', '/api/auth/login', { body: { email: 'nobody-' + rnd + '@example.com', password: pw } });
  rec('auth.login.nouser', r.status === 401, 'unknown email gives same 401', r.status);
  const ob1 = await L.maxId('outbox');
  r = await api('app', 'POST', '/api/auth/login', { body: { email, password: pw }, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0' } });
  const tokL = cookieOf(r);
  rec('auth.login', r.status === 200 && !!tokL, 'right password signs in', r.status + ' ' + r.text);
  await L.wait(300);
  rec('auth.login.newdevice', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='newlogin' AND user_id=$2", [ob1, u.id])), 'new-device sign-in email written');
  rec('auth.login.lastlogin', !!(await one('SELECT 1 FROM users WHERE id=$1 AND last_login > now() - interval \'1 minute\'', [u.id])), 'last_login updated');
  rec('auth.login.audit', !!(await one("SELECT 1 FROM audit WHERE action ILIKE '%login%' AND (target=$1 OR target=$2) AND created_at > now() - interval '5 minutes'", [String(u.id), u.tid])), 'a sign-in leaves an audit entry (staff can see it in the user log)');

  // ---- password change
  r = await api('app', 'POST', '/api/password', { tok: tokL, body: { current: 'nope', password: pw + 'B' } });
  rec('auth.password.wrongcurrent', r.status === 400, 'wrong current password refused', r.status);
  const nOther = (await one('SELECT count(*)::int n FROM sessions WHERE user_id=$1', [u.id])).n;
  const ob2 = await L.maxId('outbox');
  r = await api('app', 'POST', '/api/password', { tok: tokL, body: { current: pw, password: pw + 'B' } });
  const left = (await one('SELECT count(*)::int n FROM sessions WHERE user_id=$1', [u.id])).n;
  rec('auth.password.change', r.status === 200 && left === 1 && nOther > 1, 'password change keeps this session only', { status: r.status, before: nOther, after: left });
  await L.wait(300);
  rec('auth.password.email', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='pwchanged' AND user_id=$2", [ob2, u.id])), 'password-changed email row');
  rec('auth.password.audit', !!(await one("SELECT 1 FROM audit WHERE action ILIKE '%password%' AND (target=$1 OR target=$2) AND created_at > now() - interval '5 minutes'", [String(u.id), u.tid])), 'password change leaves an audit entry');
  const pw2 = pw + 'B';

  // ---- forgot / reset
  const ob3 = await L.maxId('outbox');
  r = await api('root', 'POST', '/api/auth/forgot', { body: { email } });
  rec('auth.forgot', r.status === 200, 'forgot answers ok', r.status);
  r = await api('root', 'POST', '/api/auth/forgot', { body: { email: 'nobody-' + rnd + '@example.com' } });
  rec('auth.forgot.nouser', r.status === 200, 'forgot for unknown email answers the same', r.status);
  await L.wait(800); // the reset email is sent after the answer since the secauth merge
  const pr = await one("SELECT * FROM outbox WHERE id>$1 AND template='pwreset' AND user_id=$2", [ob3, u.id]);
  rec('auth.forgot.email', !!pr && /reset-password\?token=\[hidden\]/.test(pr.body) && !/token=(?!\[hidden\])[A-Za-z0-9_-]/.test(pr.body), 'reset email in outbox, its link token masked');
  // the outbox no longer holds the token: the test makes its own reset link the way auth.makeToken does (only the hash is stored)
  const rt = require('crypto').randomBytes(24).toString('base64url');
  await sql("INSERT INTO tokens(token,hashed,user_id,kind,expires_at) VALUES($1,true,$2,'reset', now() + interval '30 minutes')", [require('crypto').createHash('sha256').update(rt, 'utf8').digest('hex'), u.id]);
  r = await api('root', 'POST', '/api/auth/reset/check', { body: { token: rt } });
  rec('auth.reset.check', r.json && r.json.ok === true, 'reset link checks as valid');
  r = await api('root', 'POST', '/api/auth/reset/check', { body: { token: 'bogus' } });
  rec('auth.reset.check.bad', r.json && r.json.ok === false, 'bogus link is not valid');
  r = await api('root', 'POST', '/api/auth/reset', { body: { token: rt, password: 'weak' } });
  rec('auth.reset.weak', r.status === 400, 'weak new password refused', r.status);
  const pw3 = pw + 'C';
  r = await api('root', 'POST', '/api/auth/reset', { body: { token: rt, password: pw3 } });
  const tokR = cookieOf(r);
  rec('auth.reset', r.status === 200 && !!tokR, 'reset sets the password and signs in', r.status + ' ' + r.text);
  rec('auth.reset.sessions', (await one('SELECT count(*)::int n FROM sessions WHERE user_id=$1', [u.id])).n === 1, 'reset ended older sessions');
  r = await api('root', 'POST', '/api/auth/reset', { body: { token: rt, password: pw3 + 'D' } });
  rec('auth.reset.reuse', r.status === 400, 'reset link works once', r.status);
  rec('auth.reset.audit', !!(await one("SELECT 1 FROM audit WHERE action ILIKE '%reset%' AND (target=$1 OR target=$2) AND created_at > now() - interval '5 minutes'", [String(u.id), u.tid])), 'password reset leaves an audit entry');

  // ---- trader 2FA
  r = await api('app', 'GET', '/api/auth/2fa/setup', { tok: tokR });
  const secret = r.json && (r.json.secret || r.json.key);
  rec('auth.2fa.setup', r.status === 200 && !!secret, '2FA setup returns a secret', r.text.slice(0, 200));
  r = await api('app', 'POST', '/api/auth/2fa/enable', { tok: tokR, body: { code: '123456' } });
  rec('auth.2fa.enable.wrong', r.status >= 400, 'wrong code does not enable 2FA', r.status);
  r = await api('app', 'POST', '/api/auth/2fa/enable', { tok: tokR, body: { code: L.totp(secret), password: pw3 } });
  const backups = r.json && (r.json.backup || r.json.codes || r.json.backupCodes);
  const mo = await one('SELECT mfa_on FROM users WHERE id=$1', [u.id]);
  rec('auth.2fa.enable', r.status === 200 && mo.mfa_on === true, '2FA turned on', r.status + ' ' + r.text.slice(0, 200));
  rec('auth.2fa.enable.audit', !!(await one("SELECT 1 FROM audit WHERE (action ILIKE '%mfa%' OR action ILIKE '%2fa%' OR action ILIKE '%twofa%') AND (target=$1 OR target=$2 OR actor_id=$3) AND created_at > now() - interval '5 minutes'", [String(u.id), u.tid, u.id])), '2FA on leaves an audit entry');
  await L.wait(31000); // next TOTP step (codes are single use per step)
  r = await api('app', 'POST', '/api/auth/login', { body: { email, password: pw3 } });
  rec('auth.2fa.login.ticket', r.json && r.json.mfa === true && r.json.ticket && !cookieOf(r), 'password alone gives a 2FA ticket, no session', r.text.slice(0, 200));
  const ticket = r.json && r.json.ticket;
  r = await api('app', 'POST', '/api/auth/mfa', { body: { ticket, code: '000000' } });
  rec('auth.2fa.login.wrong', r.status >= 400 && !cookieOf(r), 'wrong 2FA code refused', r.status);
  r = await api('app', 'POST', '/api/auth/mfa', { body: { ticket, code: L.totp(secret) } });
  const tokM = cookieOf(r);
  rec('auth.2fa.login', r.status === 200 && !!tokM, 'right 2FA code signs in', r.status + ' ' + r.text);
  if (Array.isArray(backups) && backups.length) {
    r = await api('app', 'POST', '/api/auth/login', { body: { email, password: pw3 } });
    r = await api('app', 'POST', '/api/auth/mfa', { body: { ticket: r.json.ticket, code: backups[0] } });
    rec('auth.2fa.backup', r.status === 200 && r.json.backupLeft != null, 'backup code signs in once', r.text.slice(0, 200));
    r = await api('app', 'POST', '/api/auth/login', { body: { email, password: pw3 } });
    r = await api('app', 'POST', '/api/auth/mfa', { body: { ticket: r.json.ticket, code: backups[0] } });
    rec('auth.2fa.backup.reuse', r.status >= 400, 'backup code cannot be reused', r.status);
  } else rec('auth.2fa.backup', false, 'enable returned backup codes', r.text.slice(0, 200));
  await L.wait(31000);
  r = await api('app', 'POST', '/api/auth/2fa/disable', { tok: tokM, body: { password: 'wrong', code: L.totp(secret) } });
  rec('auth.2fa.disable.wrongpw', r.status >= 400, 'turning 2FA off needs the password', r.status);
  r = await api('app', 'POST', '/api/auth/2fa/disable', { tok: tokM, body: { password: pw3, code: L.totp(secret) } });
  rec('auth.2fa.disable', r.status === 200 && (await one('SELECT mfa_on FROM users WHERE id=$1', [u.id])).mfa_on === false, '2FA turned off', r.status + ' ' + r.text);

  // ---- sessions
  const tA = await L.mkSession(u.id); const tB = await L.mkSession(u.id);
  r = await api('app', 'GET', '/api/trader/boot', { tok: tA });
  const sl = r.json && r.json.SESS;
  rec('auth.sessions.list', Array.isArray(sl) && sl.length >= 2, 'boot lists the trader sessions', Array.isArray(sl) ? sl.length : Object.keys(r.json || {}).slice(0, 40));
  const sidB = require('../../../server/util').sessId ? require('../../../server/util').sessId(L.tokHash(tB)) : null;
  r = await api('app', 'POST', '/api/sessions/' + sidB + '/revoke', { tok: tA });
  rec('auth.sessions.revoke', r.status === 200 && !(await one('SELECT 1 FROM sessions WHERE token=$1', [L.tokHash(tB)])), 'revoke one session', r.status + ' ' + r.text);
  const tC = await L.mkSession(u.id);
  r = await api('app', 'POST', '/api/sessions/revoke-all', { tok: tA });
  rec('auth.sessions.revokeAll', r.status === 200 && !(await one('SELECT 1 FROM sessions WHERE token=$1', [L.tokHash(tC)])) && !!(await one('SELECT 1 FROM sessions WHERE token=$1', [L.tokHash(tA)])), 'revoke all others keeps this one');
  r = await api('app', 'POST', '/api/auth/logout', { tok: tA });
  rec('auth.logout', r.status === 200 && !(await one('SELECT 1 FROM sessions WHERE token=$1', [L.tokHash(tA)])), 'logout deletes the session (own lane session)');
  r = await api('app', 'GET', '/api/trader/boot', { tok: tA });
  rec('auth.logout.after', r.status === 401, 'old token refused after logout', r.status);

  // ---- role checks
  r = await api('admin', 'GET', '/api/admin/boot'); rec('auth.role.anon.admin', r.status === 401, 'admin API without sign-in is 401', r.status);
  r = await api('admin', 'GET', '/api/admin/boot', { tok: L.TOK.trader1 }); rec('auth.role.trader.admin', r.status === 403, 'trader refused on admin API', r.status);
  r = await api('app', 'GET', '/api/trader/boot'); rec('auth.role.anon.trader', r.status === 401, 'trader API without sign-in is 401', r.status);
  const staffNoMfa = await L.mkSession(30496, { mfa: false });
  r = await api('admin', 'GET', '/api/admin/boot', { tok: staffNoMfa }); rec('auth.role.staff.nomfa', r.status === 403 && r.json && r.json.mfa === 'setup', 'staff session without 2FA step refused', r.status + ' ' + r.text.slice(0, 100));
  r = await api('admin', 'PUT', '/api/admin/settings/flags', { tok: L.TOK.support, body: {} }); rec('auth.role.support.settings', r.status === 403, 'support cannot change feature switches', r.status);
  r = await api('admin', 'POST', '/api/admin/apikeys', { tok: L.TOK.finance, body: { name: 'x' } }); rec('auth.role.finance.apikey', r.status === 403, 'finance cannot create API keys', r.status);
  r = await api('admin', 'POST', '/api/admin/payouts/PO-0/approve', { tok: L.TOK.finance, body: {} }); rec('auth.role.finance.approve', r.status === 403 || r.status === 404, 'finance cannot approve payouts', r.status);
  r = await api('admin', 'GET', '/api/admin/boot', { tok: L.TOK.admin }); rec('auth.role.admin.boot', r.status === 200, 'admin reads the back office', r.status + ' ' + r.text.slice(0, 200));
  r = await api('admin', 'GET', '/api/admin/boot', { tok: L.TOK.support }); rec('auth.role.support.boot', r.status === 200, 'support reads the back office', r.status);
  // cross-site write blocked
  r = await api('app', 'POST', '/api/settings', { tok: L.TOK.trader1, body: { nNews: true }, headers: { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://example.org' } }); rec('auth.csrf', r.status === 403, 'cross-site POST refused', r.status);

  // ---- suspended / banned
  const e4 = `nt-auth4-${rnd}@example.com`;
  await api('app', 'POST', '/api/auth/signup', { body: { email: e4, password: pw, first: 'Night', last: 'Four', country: 'Canada', consent: true, phone: '4165550123', phoneIso: 'CA' } });
  const u4 = await one('SELECT id FROM users WHERE email=$1', [e4]);
  await sql("UPDATE users SET status='suspended' WHERE id=$1", [u4.id]);
  r = await api('app', 'POST', '/api/auth/login', { body: { email: e4, password: pw } }); rec('auth.suspended.login', r.status === 403, 'suspended trader login refused', r.status + ' ' + r.text);
  await sql("UPDATE users SET status='banned' WHERE id=$1", [u4.id]);
  r = await api('app', 'POST', '/api/auth/login', { body: { email: e4, password: pw } }); rec('auth.banned.login', r.status === 403, 'banned trader login refused', r.status);
  const tb = await L.mkSession(u4.id);
  r = await api('app', 'GET', '/api/trader/boot', { tok: tb }); rec('auth.banned.session', r.status === 401, 'banned trader session refused', r.status);
  const ob4 = await L.maxId('outbox');
  r = await api('root', 'POST', '/api/auth/forgot', { body: { email: e4 } });
  rec('auth.banned.forgot', !(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='pwreset'", [ob4, u4.id])), 'banned trader gets no reset link');


  await S.done();
})().catch((e) => { console.error(e); process.exit(1); });
