const bcrypt = require('bcryptjs');
const db = require('./db');
const mail = require('./mail');
const { rid, bad, clean, emailOk, reservedEmail, nameOk, tokHash } = require('./util');
const COOKIE = 'fs_sess';
const BASE = () => process.env.PUBLIC_URL || 'http://localhost:' + (process.env.PORT || 3000);

// The trader behind a referral link code (a trader's own code, or an active affiliate's code); null when unknown
// The referrer behind a guest's link (?ref= or the fs_ref cookie). Mock traders and mock affiliates (server/mock.js) are never a
// referrer, so a guest cart never shows a friend or affiliate discount through mock data.
async function refOf(refCode) { if (!refCode) return null; const M = require('./mock'); const r = await db.one(`SELECT u.id FROM users u WHERE u.ref_code=$2 AND NOT (${M.MOCK_WHERE})`, [M.LIKE, clean(refCode, 40)]); if (r) return r.id; const m = await require('./affiliates').byCode(refCode); return m ? m.user : null; }
function parseCookies(h) { const o = {}; (h || '').split(';').forEach((p) => { const i = p.indexOf('='); if (i > 0) { const v = p.slice(i + 1).trim(); let d = v; try { d = decodeURIComponent(v); } catch (e) { /* a garbled cookie is kept as sent instead of failing every request */ } o[p.slice(0, i).trim()] = d; } }); return o; }
// The sign-in cookie and its fs_dom marker always go together with the same lifetime. fs_dom tells hosts.upgradeSession the
// cookie is already shared with every subdomain, so it is never rewritten. secs > 0 keeps both that long; 0 makes both
// session cookies that end when the browser closes ("Keep Me Logged In" off).
function sessCookies(token, secs) {
  const secure = BASE().startsWith('https') ? '; Secure' : ''; const age = secs > 0 ? '; Max-Age=' + Math.round(secs) : '';
  return [`${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax${age}${secure}`, `fs_dom=1; Path=/; SameSite=Lax${age}${secure}`];
}
function setCookie(res, token, days = 30) { res.setHeader('Set-Cookie', sessCookies(token, days * 86400)); }
// Session lengths in hours. Staff and "Keep Me Logged In" cookies last as long as the session; a trader session without it is
// SESS_H.short long in the database and its cookie ends when the browser closes.
const SESS_H = { staff: 12, keep: 720, short: 24 };
// Staff sessions last 12 hours; traders 30 days, or until the browser closes without "Keep Me Logged In"
// "New sign-in" email the first time a browser and system we have not seen signs in (not on sign-up)
function deviceOf(ua) { ua = String(ua || ''); const b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /python|curl|node/i.test(ua) ? 'an app' : 'a browser';
  const o = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : ''; return o ? `${b} on ${o}` : b; }
async function seenDevice(req, user) {
  const dev = deviceOf(req.headers['user-agent']); const k = 'devices.' + user.id; const r = await db.one('SELECT v FROM kv WHERE k=$1', [k]); const list = (r && r.v) || [];
  if (list.includes(dev)) return; list.push(dev); await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', [k, JSON.stringify(list.slice(-20))]);
  if (!user.last_login) return;
  if (STAFF.includes(user.role)) { const { sec } = await staffPolicy(req); if (sec.newDevice === false) return; }
  const where = String(req.get('cf-ipcountry') || req.get('x-vercel-ip-country') || '').toUpperCase(); const when = new Date().toLocaleString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' UTC';
  mail.t('newlogin', user.id, { device: dev, location: where && where !== 'XX' ? where : 'Unknown location', when, url: BASE() + '/app#settings?tab=security' });
}
async function startSession(req, res, user, opt = {}) {
  if (opt.login) await seenDevice(req, user).catch(() => {});
  // a new login replaces the session this browser had (another account's, or an old one of the same account)
  if (req.sess) await db.q('DELETE FROM sessions WHERE token=$1', [req.sess]).catch(() => {});
  const token = rid(32); const staff = STAFF.includes(user.role); const keep = !(req.body && req.body.remember === false);
  const hours = staff ? SESS_H.staff : keep ? SESS_H.keep : SESS_H.short;
  // only the token's hash is stored; the browser keeps the token itself
  // opt.passHash (a password sign-in): the session is made only while the account still has the password that was checked, with a
  // share lock on the user row. google.js reclaim changes the password under an update lock, so a password sign-in racing it
  // either finishes first (and its session is deleted by the reclaim) or finds the password changed and gets no session.
  const vals = [tokHash(token), user.id, clean(req.headers['user-agent'], 300), clean(req.ip, 80), String(hours), !!opt.mfa, !!opt.backup];
  if (opt.passHash) { if (!(await db.one("INSERT INTO sessions(token,hashed,user_id,ua,ip,expires_at,mfa,bknote) SELECT $1,true,$2,$3,$4, now() + ($5 || ' hours')::interval, $6, $7 FROM (SELECT id FROM users WHERE id=$2 AND pass_hash=$8 FOR SHARE) x RETURNING user_id", vals.concat([opt.passHash])))) return false; }
  else await db.q("INSERT INTO sessions(token,hashed,user_id,ua,ip,expires_at,mfa,bknote) VALUES($1,true,$2,$3,$4, now() + ($5 || ' hours')::interval, $6, $7)", vals);
  await db.q('UPDATE users SET last_login=now() WHERE id=$1', [user.id]);
  setCookie(res, token, staff || keep ? hours / 24 : 0);
  if (opt.login) authLog(user.id, 'auth.login', req, { mfa: !!opt.mfa || undefined, backup: !!opt.backup || undefined, google: /google/i.test(String(req.originalUrl || req.path || '')) || undefined });
  return true;
}
// req.sess is the session's key in the database (the token's hash, or the raw token on a row not hashed yet); every query on
// sessions uses it. req.sessTok is the cookie value itself, only for writing the cookie again (hosts.upgradeSession).
async function loadUser(req, res, next) {
  const t0 = parseCookies(req.headers.cookie)[COOKIE]; const t = typeof t0 === 'string' && t0.length <= 200 ? t0 : '';
  req.user = null; req.sess = null; req.sessTok = null;
  if (t) {
    // a raw token matches only a row that was never hashed, so a hash read from the database is no use as a cookie
    const r = await db.one('SELECT s.token, s.mfa AS sess_mfa, s.seen_at AS seen_at_s, u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE (s.token=$1 OR (s.token=$2 AND NOT s.hashed)) AND s.expires_at > now()', [tokHash(t), t]);
    // Suspended staff lose their back-office sessions (traders who are suspended can still sign in to a limited dashboard)
    if (r && STAFF.includes(r.role) && r.status === 'suspended') { await db.q('DELETE FROM sessions WHERE user_id=$1', [r.id]); return next(); }
    if (r && r.status !== 'banned') {
      if (STAFF.includes(r.role)) { const { sec, nets } = await staffPolicy(req); const mins = parseInt(sec.timeout, 10);
        if (mins > 0 && r.seen_at_s && Date.now() - new Date(r.seen_at_s) > mins * 60000) { await db.q('DELETE FROM sessions WHERE token=$1', [r.token]); return next(); }
        if (sec.ipOnly && nets.length && !nets.some((x) => ipIn(req.ip, x))) r.netBlocked = true; }
      req.user = r; req.sess = r.token; req.sessTok = t;
      // last seen is written at most once a minute per session (it was a write on every request)
      if (!r.seen_at_s || Date.now() - new Date(r.seen_at_s) > 60000) db.q('UPDATE sessions SET seen_at=now() WHERE token=$1', [r.token]).catch(() => {}); }
  }
  next();
}
const STAFF = ['admin', 'support', 'risk', 'finance'];
const needUser = (req, res, next) => (req.user ? next() : res.status(401).json({ error: 'Please log in.' }));
const staffOk = (u) => !!(u && STAFF.includes(u.role) && u.status !== 'suspended' && u.status !== 'banned' && u.mfa_on && u.sess_mfa && !u.netBlocked);
// Team > Security: allowed networks and the inactivity timeout for staff. Entries are one IPv4 or IPv6 address, or a range like 10.0.0.0/24 or 2001:db8::/48.
const net = require('net');
const normIp = (ip) => String(ip || '').trim().replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, '$1');
const netRule = (rule) => { const m = /^([^/\s]+)(?:\/(\d{1,3}))?$/.exec(String(rule || '').trim()); if (!m) return null; const base = normIp(m[1]); const v = net.isIP(base); if (!v) return null; const bits = m[2] === undefined ? null : +m[2]; if (bits !== null && bits > (v === 4 ? 32 : 128)) return null; return { base, bits, fam: v === 4 ? 'ipv4' : 'ipv6' }; };
const ipIn = (ip, rule) => { ip = normIp(ip); const v = net.isIP(ip); const r = netRule(rule); if (!v || !r) return false; const bl = new net.BlockList(); if (r.bits === null) bl.addAddress(r.base, r.fam); else bl.addSubnet(r.base, r.bits, r.fam); return bl.check(ip, v === 4 ? 'ipv4' : 'ipv6'); };
async function staffPolicy(req) { const sec = ((await db.one("SELECT v FROM kv WHERE k='store.team.security'")) || {}).v || {}; const nets = ((await db.one("SELECT v FROM kv WHERE k='store.team.networks'")) || {}).v || []; return { sec, nets }; }
const needStaff = (req, res, next) => (staffOk(req.user) ? next() : !req.user ? res.status(401).json({ error: 'Please log in.' }) : req.user && req.user.netBlocked ? res.status(403).json({ error: 'The back office only opens from your company network. Ask an admin to add this network in Team.' }) : req.user && STAFF.includes(req.user.role) ? res.status(403).json({ error: 'Set up two-step login first.', mfa: 'setup' }) : res.status(403).json({ error: 'Staff only' }));
const needAdmin = (req, res, next) => (req.user && req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Admins only' }));

// One-time link and ticket tokens (reset, mfa): the hash is stored, the token goes in the link. tokWhere matches a token the way
// loadUser matches a session: by its hash, or as itself on a row made before hashing (hashed=false).
async function makeToken(userId, kind, hours) {
  const t = rid(24);
  await db.q(`INSERT INTO tokens(token,hashed,user_id,kind,expires_at) VALUES($1,true,$2,$3, now() + ($4 || ' hours')::interval)`, [tokHash(t), userId, kind, String(hours)]);
  return t;
}
const tokWhere = (col = 'token') => `(${col}=$1 OR (${col}=$2 AND NOT hashed))`;
const tokArgs = (t) => { const v = clean(t, 100); return [tokHash(v), v]; };
// Sessions and one-time tokens saved before hashing (or by a server still on the old code during a deploy) are hashed in place.
// Run shortly after start-up and in every automations run. Email codes (kind verify) are looked up by user and code, not hashed.
async function hashOld() {
  const a = await db.q("UPDATE sessions SET token=encode(sha256(convert_to(token,'UTF8')),'hex'), hashed=true WHERE NOT hashed");
  const b = await db.q("UPDATE tokens SET token=encode(sha256(convert_to(token,'UTF8')),'hex'), hashed=true WHERE NOT hashed AND kind<>'verify'");
  return a.rowCount + b.rowCount;
}
async function blockedReq(req, email) {
  const bl = ((await db.one("SELECT v FROM kv WHERE k='list.blocklist'")) || {}).v || []; const ip = String(req.ip || '').replace(/^::ffff:/, ''); const em = String(email || '').toLowerCase();
  return bl.some((x) => x && x.type !== 'watch' && x.value && ((x.type === 'ip' && String(x.value).replace(/^::ffff:/, '') === ip) || (x.type === 'email' && (em === String(x.value).toLowerCase() || (String(x.value).startsWith('@') && em.endsWith(String(x.value).toLowerCase()))))));
}
// Same rule the sign-up and reset pages show: 8+ characters, a number and an uppercase letter
const pwRule = (p) => { if (p.replace(/\s/g, '').length < 8 || !/\d/.test(p) || !/[A-Z]/.test(p)) bad('Use at least 8 characters, with a number and an uppercase letter.'); };
// The account row both sign-up paths make (the form here, and Google in google.js): referral, tracking source and the
// agreements accepted on the form are saved the same way
async function createAccount(req, f) {
  const n = (await db.one("SELECT nextval('seq_tid') n")).n;
  let ref = null; const refCode = f.ref || parseCookies(req.headers.cookie).fs_ref; if (refCode) { const M = require('./mock'); const r = await db.one(`SELECT u.id FROM users u WHERE upper(u.ref_code)=upper($2) AND NOT (${M.MOCK_WHERE})`, [M.LIKE, clean(refCode, 40)]); ref = r ? r.id : null; if (!ref) { const m = await require('./affiliates').byCode(refCode); if (m) ref = m.user; } }
  // Staff roles (ADMIN_EMAILS or a Team invite) are only given once the email is confirmed
  const role = 'trader';
  const now = new Date().toISOString();
  return db.one(`INSERT INTO users(tid,email,pass_hash,first,last,country,role,ref_code,referred_by,settings,agreements,phone) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    ['T-' + n, f.email, f.passHash, f.first, f.last, f.country, role, 't' + n, ref,
      Object.assign({ nEmail: true, nSms: false, nPush: true, nNews: true, nMkt: !!f.offers, nComp: true, mfaPay: true, phoneIso: f.ph.iso }, (() => { try { const c = parseCookies(req.headers.cookie); const fs = c.fs_src ? JSON.parse(c.fs_src) : null; const l = c.fs_lsrc ? JSON.parse(c.fs_lsrc) : null; return fs || l ? { src: fs || l, lsrc: l || fs } : {}; } catch (e) { return {}; } })(), f.settings || {}),
      // only what the form showed and the trader accepted: the payment page also shows the Refund Policy (refund: true)
      Object.assign({ terms: now, privacy: now, age18: now }, f.refund ? { refund: now } : {}), f.ph.phone]);
}
async function signup(req, res) {
  const b = req.body || {}; if (['email', 'password', 'first', 'last', 'country', 'ref', 'phone', 'phoneIso'].some((k) => b[k] != null && typeof b[k] !== 'string')) bad('Check your details and try again.');
  const email = clean(b.email, 200).toLowerCase(); const pass = String(b.password || '');
  const first = clean(b.first, 60), last = clean(b.last, 60);
  // Country must be one from the sign-up list (the same list as the phone codes), stored with its usual spelling
  const cRow = require('./phone').DIAL.find((r) => r[0].toLowerCase() === clean(b.country, 60).toLowerCase()); const country = cRow ? cRow[0] : '';
  if (!emailOk(email)) bad('Enter a valid email address.');
  if (reservedEmail(email)) bad('That email address can\'t be used. Enter your own email address.');
  pwRule(pass);
  // consent is required on every sign-up form (Terms, Privacy Policy, 18 or older): the forms send consent: true when the box is ticked
  if (b.consent !== true) bad('Accept the Terms and Privacy Policy, and confirm you are 18 or older, to create an account.');
  if (!first || !last) bad('Enter your first and last name.');
  // names go into the heading of the emails we send (including the code email to the address typed here), so only real names:
  // letters, spaces, apostrophes, dots and hyphens, up to 40 characters, and nothing shaped like a link or an address
  if (!nameOk(first) || !nameOk(last)) bad('Use only letters in your name (no links, emails or symbols), up to 40 characters each.');
  if (!country) bad('Choose your country of residence from the list.');
  const ph = require('./phone').parse(req.body.phoneIso, req.body.phone); if (ph.err) bad(ph.err);
  const rc = await db.one("SELECT v FROM kv WHERE k='list.countries'"); if (rc && (rc.v || []).some((c) => c.blocked && String(c.name || '').trim().toLowerCase() === country.toLowerCase())) bad('FundedSky is not available in ' + country + ' yet.');
  if (await blockedReq(req, email)) bad('We could not create an account. Contact support if you think this is a mistake.');
  // Sign-up makes the account and signs in at once (checkout pays straight after it), so an address with an account cannot get the
  // same answer as a new one. To slow anyone checking which addresses have accounts, this answer is given 5 times an hour per
  // network address (counted in the database, server/guard.js); after that, sign-up from there waits.
  if (await db.one('SELECT 1 FROM users WHERE email=$1', [email])) { if (!limitsOff() && (await require('./guard').bump('signup-dup:' + String(req.ip || ''), 3600)).n > 5) bad('Too many sign-up tries. Wait an hour, or log in if you already have an account.', 429); bad('An account with this email already exists. Log in instead.'); }
  const u = await createAccount(req, { email, passHash: await bcrypt.hash(pass, 10), first, last, country, ph, offers: req.body.offers === true, refund: b.refund === true, ref: req.body.ref });
  require('./integrations').alert('user', `New sign-up: ${first} ${last} from ${country || 'unknown country'}`, { user: { id: u.tid, email: u.email, first: u.first, last: u.last, country: u.country || null }, referredBy: u.referred_by ? true : false, createdAt: u.created_at });
  await sendVerify(u);
  await startSession(req, res, u);
  return { ok: true, user: { email, first, role: u.role } };
}
async function login(req, res) {
  const email = clean(req.body.email, 200).toLowerCase();
  const u = await db.one('SELECT * FROM users WHERE email=$1', [email]);
  // Wrong passwords are counted per email and address (10 in 15 minutes), so someone else cannot lock a person out of their account
  // just by typing wrong passwords for their email. A much higher count per email (50) still slows guessing from many addresses.
  const M = require('./mfa'); const ipk = email + '|' + String(req.ip || ''); const fails = loginFails.get(ipk) || 0; const all = loginFails.get(email) || 0;
  if (fails >= await lockAfter() || all >= 50) bad('Too many wrong tries. Wait 15 minutes or reset your password.', 429);
  const okPw = await bcrypt.compare(String(req.body.password || ''), u ? u.pass_hash : DUMMY_HASH);
  if (u && !okPw) authLog(u.id, 'auth.login.fail', req, { why: 'wrong password' });
  if (!u || !okPw) { for (const k of [ipk, email]) { loginFails.set(k, (loginFails.get(k) || 0) + 1); setTimeout(() => { const v = loginFails.get(k); if (v > 1) loginFails.set(k, v - 1); else loginFails.delete(k); }, 15 * 60000).unref(); } bad('That email and password do not match.', 401); }
  loginFails.delete(ipk);
  if (u.status === 'banned') bad('This account is closed. Contact support.', 403);
  if (STAFF.includes(u.role) && u.status === 'suspended') bad('Your back office access is suspended. Ask an admin to turn it back on.', 403);
  if (u.status === 'suspended') bad(`This account is locked while our team reviews it. Reply to the email we sent you, or write to ${(await mail.cfg()).brand.support}.`, 403);
  // Staff always, traders when they turned on Two-Step Login in Settings > Security: the code step comes next
  if (u.mfa_on) { const ticket = await makeToken(u.id, 'mfa', 0.1); return { ok: true, mfa: true, ticket, role: u.role }; }
  if (!(await startSession(req, res, u, { login: true, passHash: u.pass_hash }))) bad('That email and password do not match.', 401);
  return { ok: true, role: u.role, mfaSetup: STAFF.includes(u.role) };
}
const loginFails = new Map();
const limitsOff = () => process.env.QA_NO_LIMIT === '1' && !require('./prodcheck').isProd();
// Users > Settings > Lock Login After Wrong Passwords: how many wrong passwords from one network lock that email for 15 minutes (3 to 20, 10 if unset)
const lockAfterOf = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 3 && n <= 20 ? n : 10; };
const lockAfter = async () => lockAfterOf((((await db.one("SELECT v FROM kv WHERE k='store.users.settings'")) || {}).v || {}).lockAfter);
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password-' + Date.now(), 10);
// Sign-in events in the audit log, on the user's TID (their profile log): device and address, never the password.
// Written without waiting and never fails the sign-in itself. Admins and Risk see the address; other staff see the device.
function authLog(uid, action, req, meta) {
  const m = Object.assign(req ? { ip: clean(req.ip, 80) || undefined, device: require('./util').uaLabel(req.get ? req.get('user-agent') : '') } : {}, meta || {});
  return db.q('INSERT INTO audit(actor_id,action,target,meta) SELECT id, $2, tid, $3 FROM users WHERE id=$1', [uid, action, m]).catch((e) => console.error('auth audit', action, e.message));
}
async function mfaLogin(req, res) { const r = await require('./mfa').challenge(req.body.ticket, req.body.code); if (r.user.status === 'banned') bad('This account is closed. Contact support.', 403); if (STAFF.includes(r.user.role) && r.user.status === 'suspended') bad('Your back office access is suspended. Ask an admin to turn it back on.', 403); if (r.user.status === 'suspended') bad(`This account is locked while our team reviews it. Reply to the email we sent you, or write to ${(await mail.cfg()).brand.support}.`, 403); if (!(await startSession(req, res, r.user, { mfa: true, login: true, backup: r.backup && r.user.role === 'trader', passHash: r.user.pass_hash }))) bad('Your login timed out. Enter your password again.', 401); return { ok: true, role: r.user.role, backupLeft: r.backup ? r.left : undefined }; }
async function logout(req, res) { if (req.sess) await db.q('DELETE FROM sessions WHERE token=$1', [req.sess]); res.setHeader('Set-Cookie', [`${COOKIE}=; Path=/; Max-Age=0`, 'fs_dom=; Path=/; Max-Age=0']); return { ok: true }; }
// opt.staff: Back Office › Send Reset Link (a staff member chose to send it; not counted toward the hourly cap)
async function forgot(req, opt = {}) {
  const email = clean(req.body.email, 200).toLowerCase();
  const u = await db.one('SELECT * FROM users WHERE email=$1', [email]);
  // the link is made and sent after the answer, so an address with an account takes no longer to answer than one without
  if (u && u.status !== 'banned') resetMail(req, u, email, !!opt.staff).catch((e) => console.error('forgot-password email', e.message));
  return { ok: true };
}
// At most RESET_CAP reset emails an hour per address (counted in the database, server/guard.js), so nobody can flood an inbox with
// them. Past the cap nothing is sent and the answer stays the same, so it says nothing about whether the address has an account.
// A new link withdraws the earlier unused ones: only the latest reset email works.
const RESET_CAP = 3;
const resetKey = (email) => 'forgot:' + require('crypto').createHash('sha256').update(String(email).toLowerCase()).digest('hex').slice(0, 32);
// report (optional object): 'capped' with left (seconds until the hourly cap lets another go), else what mail.sendT reports
async function resetMail(req, u, email, staff, report) {
  const cap = !staff && !limitsOff() ? await require('./guard').bump(resetKey(email), 3600) : null;
  const capped = !!cap && cap.n > RESET_CAP;
  if (req.get) authLog(u.id, 'auth.reset.request', req, capped ? { sent: false, why: 'more than ' + RESET_CAP + ' an hour' } : {});
  if (capped) { if (report) Object.assign(report, { status: 'capped', left: cap.left }); return; }
  await db.q("UPDATE tokens SET used=true WHERE user_id=$1 AND kind='reset' AND used=false", [u.id]);
  const t = await makeToken(u.id, 'reset', 0.5);
  await mail.sendT('pwreset', email, { first_name: u.first, url: `${BASE()}/reset-password?token=${t}` }, { uid: u.id, report });
}
// Sky's Password Reset action (server/finconn.js): the same email and the same hourly cap as Forgot Password, but waited for, so
// Sky only says "sent" when it was. Only for a trader Sky already found by their signed-in User ID, so it reveals nothing new.
async function resetFor(u) {
  const report = {};
  if (!u || u.status === 'banned') return { status: 'off' };
  await resetMail({}, u, String(u.email).toLowerCase(), false, report);
  return report;
}
// Seconds until Forgot Password's hourly cap lets another reset email go to this address (0 when it is not at the cap)
async function resetWait(email) {
  if (limitsOff()) return 0;
  const p = await require('./guard').peek(resetKey(email));
  return p && p.n >= RESET_CAP ? p.left : 0;
}
// Lets the reset page say at once when a link is bad, used or expired (before the person types a new password)
async function resetCheck(req) { const t = await db.one(`SELECT 1 FROM tokens t JOIN users u ON u.id=t.user_id WHERE ${tokWhere('t.token')} AND t.kind='reset' AND t.used=false AND t.expires_at > now() AND u.status<>'banned'`, tokArgs(req.body.token)); return { ok: !!t }; }
async function resetPassword(req, res) {
  const t = await db.one(`SELECT * FROM tokens WHERE ${tokWhere()} AND kind='reset' AND used=false AND expires_at > now()`, tokArgs(req.body.token));
  if (!t) bad('This reset link has expired. Ask for a new one.');
  const pass = String(req.body.password || ''); pwRule(pass);
  // the account now has a password of its own (mfa.noPassword: a Google account asks for it from now on)
  await db.q("UPDATE users SET pass_hash=$2, settings = COALESCE(settings,'{}'::jsonb) || jsonb_build_object('noPassword', false, 'pwSetAt', now()::text) WHERE id=$1", [t.user_id, await bcrypt.hash(pass, 10)]);
  await db.q("UPDATE tokens SET used=true WHERE user_id=$1 AND kind='reset'", [t.user_id]);
  await db.q('DELETE FROM sessions WHERE user_id=$1', [t.user_id]);
  authLog(t.user_id, 'auth.password.reset', req, { by: 'email link' });
  const u = await db.one('SELECT * FROM users WHERE id=$1', [t.user_id]); { const em = String(u.email).toLowerCase(); for (const k of [...loginFails.keys()]) if (k === em || k.startsWith(em + '|')) loginFails.delete(k); }
  mail.t('pwchanged', u.id, { time: new Date().toLocaleString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' UTC', device: require('./util').uaLabel(req.get('user-agent')), location: req.get('cf-ipcountry') || req.get('x-vercel-ip-country') || 'Unknown', url: BASE() + '/forgot-password' });
  if (u.status === 'banned' || u.status === 'suspended') return { ok: true, relogin: true };
  // Anyone with two-step login (staff, and traders who turned it on) logs in again with their code: a reset link alone never skips the code
  if (u.mfa_on) return { ok: true, relogin: true };
  await startSession(req, res, u);
  return { ok: true };
}
// The 6-digit email code is for one address: the token keeps the email it was sent to, and verifyEmail only accepts it while the
// account still has that email. Changing the email (changeEmail) and confirming it lock the same user row, so they cannot interleave.
async function issueVerify(c, u) {
  const code = String(require('crypto').randomInt(100000, 1000000));
  await c.q("UPDATE tokens SET used=true WHERE user_id=$1 AND kind='verify' AND used=false", [u.id]);
  await c.q(`INSERT INTO tokens(token,user_id,kind,expires_at,email) VALUES($1,$2,'verify', now() + interval '30 minutes', $3)
    ON CONFLICT (token) DO UPDATE SET used=false, expires_at=now() + interval '30 minutes', email=$3, created_at=now()`, ['V' + u.id + ':' + code, u.id, String(u.email).toLowerCase()]);
  return code;
}
// report (optional object): told what happened to the email (mail.sendT opt.report)
const mailVerify = (u, code, report) => mail.sendT('confirm', u.email, { first_name: u.first, code, url: `${BASE()}/verify-email?code=${code}` }, { uid: u.id, report });
async function sendVerify(u, report) { const code = await db.tx((c) => issueVerify(c, u)); await mailVerify(u, code, report); }
// The staff role an email is entitled to (ADMIN_EMAILS or an unexpired Team invite). Used up when given.
async function staffRoleFor(email) {
  email = String(email || '').toLowerCase();
  const adminEmails = (process.env.ADMIN_EMAILS || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  if (adminEmails.includes(email)) return 'admin';
  const invs = ((await db.one("SELECT v FROM kv WHERE k='store.team.invites'")) || {}).v || []; const inv = invs.find((x) => String(x.email).toLowerCase() === email && new Date(x.at) > new Date(Date.now() - 7 * 864e5));
  if (!inv || !['admin', 'support', 'risk', 'finance'].includes(inv.role)) return null;
  await db.q("UPDATE kv SET v=$1 WHERE k='store.team.invites'", [JSON.stringify(invs.filter((x) => x !== inv))]);
  return inv.role;
}
// Team invite for an address that already has a confirmed trader account. The account being "confirmed" is not enough on its own
// (it may have been confirmed long ago, or for another reason), so the role waits until whoever reads that inbox now opens a fresh
// link sent there after the invite and presses Accept. The link is for that account and that address only.
const ROLE_NAME = { admin: 'Admin', support: 'Support', risk: 'Risk', finance: 'Finance' };
async function staffInviteSend(u, role, byName) {
  const t = rid(24);
  await db.q("UPDATE tokens SET used=true WHERE user_id=$1 AND kind='staffinv' AND used=false", [u.id]);
  await db.q("INSERT INTO tokens(token,hashed,user_id,kind,expires_at,email) VALUES($1,true,$2,'staffinv', now() + interval '7 days', $3)", [tokHash(t), u.id, String(u.email).toLowerCase()]);
  await mail.send(u.email, 'Confirm your FundedSky team access', `Hi ${u.first || 'there'},\n\n${byName || 'An admin'} invited this email address to the FundedSky back office with the ${ROLE_NAME[role] || role} role.\n\nTo accept, open this link and press Accept (it works for 7 days):\n${BASE()}/staff-invite?token=${t}\n\nIf you did not expect this, ignore this email. Nothing changes unless you accept.\n\nFundedSky`, 'staffinvite');
}
// The invite page names the role before anyone presses Accept (reads only; the link stays unused)
async function staffInvitePeek(token) {
  const t = await db.one(`SELECT user_id, email FROM tokens WHERE ${tokWhere()} AND kind='staffinv' AND used=false AND expires_at > now()`, tokArgs(token)); if (!t) return null;
  const inv = ((((await db.one("SELECT v FROM kv WHERE k='store.team.invites'")) || {}).v) || []).find((x) => String(x.email).toLowerCase() === t.email && new Date(x.at) > new Date(Date.now() - 7 * 864e5));
  return inv && STAFF.includes(inv.role) ? { role: ROLE_NAME[inv.role] || inv.role, by: inv.byName || '' } : null;
}
async function staffInviteAccept(token) {
  return db.tx(async (c) => {
    const t = await c.one(`SELECT * FROM tokens WHERE ${tokWhere()} AND kind='staffinv' AND used=false AND expires_at > now() FOR UPDATE`, tokArgs(token));
    if (!t) return { err: 'This invitation link has expired or was already used. Ask the admin who invited you to send it again.' };
    const u = await c.one('SELECT id, email, verified, role FROM users WHERE id=$1 FOR UPDATE', [t.user_id]);
    if (!u || !u.verified || String(u.email).toLowerCase() !== t.email) return { err: 'This invitation is for a different email address. Ask the admin who invited you to send it again.' };
    const invs = ((await c.one("SELECT v FROM kv WHERE k='store.team.invites' FOR UPDATE")) || {}).v || [];
    const inv = invs.find((x) => String(x.email).toLowerCase() === t.email && new Date(x.at) > new Date(Date.now() - 7 * 864e5));
    if (!inv || !STAFF.includes(inv.role)) return { err: 'This invitation was withdrawn or has expired. Ask an admin to invite you again.' };
    await c.q('UPDATE users SET role=$2 WHERE id=$1', [u.id, inv.role]); await c.q('DELETE FROM sessions WHERE user_id=$1', [u.id]);
    await c.q('UPDATE tokens SET used=true WHERE token=$1', [t.token]);
    await c.q("UPDATE kv SET v=$1, updated_at=now() WHERE k='store.team.invites'", [JSON.stringify(invs.filter((x) => x !== inv))]);
    return { role: inv.role, user: u.id, by: inv.by, email: u.email };
  });
}
async function verifyEmail(req) {
  if (!req.user) bad('Log in first, then enter your code.', 401);
  const code = clean(req.body.code, 10).replace(/\D/g, '');
  // One transaction with the user row locked: the code must be unused, unexpired and sent to the email the account has right now,
  // and the account is marked confirmed for that same email
  const r = await db.tx(async (c) => {
    const u = await c.one('SELECT id, email, verified, role FROM users WHERE id=$1 FOR UPDATE', [req.user.id]);
    const t = await c.one("SELECT * FROM tokens WHERE token=$1 AND kind='verify' AND used=false AND expires_at > now() FOR UPDATE", ['V' + req.user.id + ':' + code]);
    if (!u || !t) return { wrong: true };
    if (!t.email || t.email !== String(u.email).toLowerCase()) { await c.q('UPDATE tokens SET used=true WHERE token=$1', [t.token]); return t.email ? { other: true, email: u.email } : { wrong: true }; } // a code from before codes kept their address: send a new one
    await c.q('UPDATE users SET verified=true WHERE id=$1 AND email=$2', [u.id, u.email]);
    await c.q('UPDATE tokens SET used=true WHERE token=$1', [t.token]);
    return { was: u.verified, email: u.email, role: u.role, id: u.id };
  });
  if (r.wrong) { if (require('./mfa').bump('v' + req.user.id) >= 6) await db.q("UPDATE tokens SET used=true WHERE user_id=$1 AND kind='verify'", [req.user.id]); bad('That code is wrong or has expired. Send a new one.'); }
  if (r.other) bad(`That code was sent to a different email address. Use the newest code we sent to ${r.email}, or send a new one.`);
  // a new address staff changed it to (admin.js PUT /users/:id/details) is a re-confirmation: no welcome, offer or staff role again
  if (!r.was && (await db.one("UPDATE users SET settings = settings - 'reconfirm' WHERE id=$1 AND settings ? 'reconfirm' RETURNING id", [r.id]))) { r.was = true; authLog(r.id, 'auth.email.confirm', req, { email: r.email }); }
  // the staff role an address is entitled to is read for the address that was just confirmed
  if (!r.was && r.role === 'trader') { const inv = ((((await db.one("SELECT v FROM kv WHERE k='store.team.invites'")) || {}).v) || []).find((x) => String(x.email).toLowerCase() === r.email); const sr = await staffRoleFor(r.email);
    // logged like the Google path (google.js user.staff_role): who became what, how, and who invited them
    if (sr && (await db.one('UPDATE users SET role=$2 WHERE id=$1 AND email=$3 RETURNING id', [r.id, sr, r.email]))) await authLog(r.id, 'user.staff_role', null, { role: sr, via: 'email confirmation', invitedBy: sr === 'admin' && !inv ? 'ADMIN_EMAILS' : inv ? inv.byName || inv.by : undefined }); }
  if (!r.was) require('./fills').sendWelcome(r.id);
  // the welcome offer's free pack, when this address joined the email list (server/maillist.js)
  if (!r.was) require('./maillist').onVerified(r.id, r.email).catch((e) => console.error('maillist', e.message));
  return { ok: true };
}
// opt.report (Sky's Resend Email Verification): told what happened to the email
async function resendVerify(req, opt = {}) {
  const u = req.user; if (u.verified) return { ok: true, verified: true };
  await sendVerify(u, opt.report);
  return { ok: true };
}
// Fixes a typo in the sign-up email before it is confirmed (keeps the same account instead of making a second one)
async function changeEmail(req) {
  const u = await db.one('SELECT * FROM users WHERE id=$1', [req.user.id]); if (u.verified) bad('Your email is already confirmed. Contact support to change it.');
  if (req.body.email != null && typeof req.body.email !== 'string') bad('Enter a valid email address.');
  const email = clean(req.body.email, 200).toLowerCase(); if (!emailOk(email)) bad('Enter a valid email address.');
  if (email === u.email) return resendVerify(req);
  if (reservedEmail(email)) bad('That email address can\'t be used. Enter your own email address.');
  // an address our team changed it to (two people approved it) is confirmed with its code or changed by support, never re-pointed here
  if (u.settings && u.settings.reconfirm) bad('Our team changed your email to this address. Enter the code we sent there, or contact support to change it.');
  if (await blockedReq(req, email)) bad('We could not use that email. Contact support if you think this is a mistake.');
  // An address that already has an account gets the same answer as any other, so this cannot be used to find out who has one.
  // Nothing changes here; that inbox is told it already has an account (at most once in 6 hours, so this cannot flood it).
  if (await db.one('SELECT 1 FROM users WHERE email=$1', [email])) {
    if ((await require('./guard').bump('email-taken:' + email, 6 * 3600)).n === 1) mail.send(email, 'You already have a FundedSky account', `Hi,\n\nSomeone asked to use this email address for a new FundedSky account. This address already has an account, so nothing was changed.\n\nIf it was you, log in to your existing account at ${BASE()}/login. Forgot your password? Reset it at ${BASE()}/forgot-password.\n\nIf it was not you, you can ignore this email.\n\nFundedSky`, 'emailtaken').catch(() => {});
    return { ok: true, email };
  }
  // the new email and its code are saved together with the user row locked, so a code being confirmed at the same moment waits
  // and then finds it was for the old address
  const nu = await db.tx(async (c) => { const x = await c.one("SELECT id FROM users WHERE id=$1 AND verified=false AND NOT (COALESCE(settings,'{}'::jsonb) ? 'reconfirm') FOR UPDATE", [u.id]); if (!x) return null;
    const row = await c.one("UPDATE users SET email=$2 WHERE id=$1 AND verified=false AND NOT (COALESCE(settings,'{}'::jsonb) ? 'reconfirm') RETURNING *", [u.id, email]); return { row, code: await issueVerify(c, row) }; });
  if (!nu) bad('Your email is already confirmed, or our team changed it. Contact support to change it.');
  // sent after the answer, like the note to an address that has an account, so both answers take the same time
  mailVerify(nu.row, nu.code).catch((e) => console.error('change-email code', e.message)); return { ok: true, email };
}
async function changePassword(req) {
  const u = await db.one('SELECT * FROM users WHERE id=$1', [req.user.id]); const M = require('./mfa');
  // wrong current passwords count toward the same 10-per-15-minutes limit as Turn Off Two-Step Login (mfa.js), so a stolen session
  // cannot be used to guess the password
  await M.tooMany(u.id);
  if (!(await bcrypt.compare(String(req.body.current || ''), u.pass_hash))) { M.bump('u' + u.id); bad('Your current password is not right.'); }
  const pass = String(req.body.password || ''); pwRule(pass);
  if (await bcrypt.compare(pass, u.pass_hash)) bad('Your new password must be different from your current one.');
  await db.q('UPDATE users SET pass_hash=$2 WHERE id=$1', [u.id, await bcrypt.hash(pass, 10)]);
  await db.q('DELETE FROM sessions WHERE user_id=$1 AND token<>$2', [u.id, req.sess]);
  authLog(u.id, 'auth.password.change', req, { otherSessionsEnded: true });
  await db.q("UPDATE tokens SET used=true WHERE user_id=$1 AND kind='reset'", [u.id]);
  mail.t('pwchanged', u.id, { time: new Date().toLocaleString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' UTC', device: require('./util').uaLabel(req.get('user-agent')), location: req.get('cf-ipcountry') || req.get('x-vercel-ip-country') || 'Unknown', url: BASE() + '/forgot-password' });
  return { ok: true };
}
module.exports = { staffPolicy, hashOld, tokWhere, tokArgs, sessCookies, SESS_H, createAccount, staffRoleFor, seenDevice, makeToken, loginFails, lockAfterOf, staffInviteSend, staffInvitePeek, staffInviteAccept, ROLE_NAME, ipIn, netRule, normIp, parseCookies, refOf, blockedReq, loadUser, needUser, needStaff, staffOk, mfaLogin, startSession, needAdmin, signup, login, logout, forgot, resetFor, resetWait, resetPassword, resetCheck, verifyEmail, resendVerify, changeEmail, changePassword, STAFF, BASE };
