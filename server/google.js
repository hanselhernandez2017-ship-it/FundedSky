// Continue with Google: sign up and log in with a Google account (Back Office > Settings > Services > Google Sign-In).
//
// 1. /api/auth/google/start sends the browser to Google with a one-time state that is also kept in a cookie.
// 2. Google sends it back to /api/auth/google/callback with a code. The code is swapped for the person's Google profile
//    straight from Google's token endpoint (with our client secret), so the profile is Google's own word.
// 3. Someone we know (same Google account, or the same confirmed email) is logged in, through the two-step code when they use it.
//    Someone new goes to /finish-signup for what Google does not give us (country, phone, the Terms), held for 30 minutes
//    under a cookie that only this browser has.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('./db');
const { rid, bad, clean, nameOk } = require('./util');

const BASE = () => process.env.PUBLIC_URL || 'http://localhost:' + (process.env.PORT || 3000);
// Google sends people back to the address registered on the Google client, and the state cookie lives on the host the trader
// started on, so the return address follows that host: fundedsky.com or www.fundedsky.com (both registered with Google), or
// localhost when testing. Anything else (the Railway address, a stale PUBLIC_URL) uses https://fundedsky.com.
const SITE = 'https://fundedsky.com';
const originOf = (req) => { const h = String((req && req.get('host')) || '').toLowerCase(); if (/^(www\.)?fundedsky\.com$/.test(h)) return 'https://' + h; if (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h)) return 'http://' + h; return /localhost|127\.0\.0\.1/.test(BASE()) ? BASE().replace(/\/$/, '') : SITE; };
const CALLBACK = (req) => originOf(req) + '/api/auth/google/callback';
const cfg = () => require('./integrations').cfg('google');
const secure = () => (BASE().startsWith('https') || process.env.NODE_ENV === 'production' ? '; Secure' : '');
const cookie = (name, val, mins) => `${name}=${val}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${mins ? Math.round(mins * 60) : 0}${secure()}`;
// only a path on this site, never another host
const safeNext = (n) => { n = String(n || ''); return /^\/(?![/\\])[\w\-./?=&%#~+]*$/.test(n) ? n.slice(0, 300) : ''; };

async function on() { const c = await cfg(); return !!(c && c.clientId && c.clientSecret); }

const STATES = new Map(); // state -> { next, ref, at }
setInterval(() => { const old = Date.now() - 15 * 60000; for (const [k, v] of STATES) if (v.at < old) STATES.delete(k); }, 60000).unref();

async function start(req, res) {
  const c = await cfg();
  if (!c || !c.clientId || !c.clientSecret) return res.redirect('/login?gerr=off');
  const state = rid(24);
  STATES.set(state, { next: safeNext(req.query.next), ref: clean(req.query.ref, 40), at: Date.now() });
  res.append('Set-Cookie', cookie('fs_gst', state, 10));
  const q = new URLSearchParams({ client_id: String(c.clientId).trim(), redirect_uri: CALLBACK(req), response_type: 'code', scope: 'openid email profile', state, prompt: 'select_account', access_type: 'online' });
  res.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + q);
}

const fail = (res, code) => { res.append('Set-Cookie', cookie('fs_gst', '', 0)); return res.redirect('/login?gerr=' + code); };

async function profileFrom(req, c, code) {
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: String(c.clientId).trim(), client_secret: c.clientSecret, redirect_uri: CALLBACK(req) }), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id_token) throw new Error('token: ' + (j.error || r.status));
  const p = JSON.parse(Buffer.from(String(j.id_token).split('.')[1] || '', 'base64url').toString('utf8'));
  // the token came to us directly from Google over TLS; still check it is for our app, from Google, and current
  if (p.aud !== String(c.clientId).trim() || !['accounts.google.com', 'https://accounts.google.com'].includes(p.iss) || !(p.exp * 1000 > Date.now()) || !p.sub) throw new Error('token: claims');
  return p;
}

async function callback(req, res) {
  const auth = require('./auth');
  const st = String(req.query.state || ''); const ck = auth.parseCookies(req.headers.cookie).fs_gst || '';
  const s = STATES.get(st); STATES.delete(st);
  if (req.query.error) return fail(res, req.query.error === 'access_denied' ? 'denied' : 'failed');
  if (!st || !s || !ck || ck.length !== st.length || !crypto.timingSafeEqual(Buffer.from(ck), Buffer.from(st))) return fail(res, 'state');
  const c = await cfg(); if (!c || !c.clientSecret) return fail(res, 'off');
  let p; try { p = await profileFrom(req, c, String(req.query.code || '')); } catch (e) { console.error('Google sign-in:', e.message); return fail(res, 'failed'); }
  const email = clean(p.email, 200).toLowerCase();
  if (!email || p.email_verified !== true) return fail(res, 'unverified');
  // test-data addresses (*.fundedsky.test) never sign in or sign up
  if (require('./util').reservedEmail(email)) return fail(res, 'failed');
  res.append('Set-Cookie', cookie('fs_gst', '', 0));

  let u = await db.one("SELECT * FROM users WHERE settings->>'googleSub'=$1", [String(p.sub)]);
  if (!u) { u = await db.one('SELECT * FROM users WHERE email=$1', [email]);
    // an account with this email that is already tied to another Google account
    if (u && u.settings && u.settings.googleSub && u.settings.googleSub !== String(p.sub)) return fail(res, 'other'); }
  if (u) {
    if (u.status === 'banned') return fail(res, 'closed');
    if (u.status === 'suspended') return fail(res, auth.STAFF.includes(u.role) ? 'staffoff' : 'review');
    // A confirmed account whose sign-in email staff changed (admin.js PUT /users/:id/details sets settings.reconfirm): it is not a
    // fresh sign-up, so nothing is reclaimed and no staff role is given. Google showing this person owns the new inbox confirms it,
    // as the emailed code would (auth.verifyEmail); a Google account found by its link but with another address confirms nothing.
    const reconfirm = !u.verified && !!(u.settings && u.settings.reconfirm); const sameInbox = String(u.email || '').toLowerCase() === email;
    if (reconfirm) { if (sameInbox && (await db.one("UPDATE users SET settings = settings - 'reconfirm' WHERE id=$1 AND settings ? 'reconfirm' RETURNING id", [u.id]))) await require('./core').audit(u.id, 'auth.email.confirm', u.tid, { email: u.email, via: 'google' }); }
    else if (!u.verified) {
      // Never confirmed: whoever signed up may not own the inbox. Google just showed this person does, so the account is cleared
      // of what that sign-up set up (reclaim) before it is theirs; only then can a staff role it is entitled to be given
      const done = await reclaim(u, String(p.sub));
      if (done) {
        await require('./core').audit(u.id, 'user.google_reclaim', u.tid, done);
        if (done.openPayouts) require('./integrations').alert('user', `${u.tid} was taken back by the owner of its email with Google. It has ${done.openPayouts} open payout request${done.openPayouts === 1 ? '' : 's'} made before that: check them in Payouts.`).catch(() => {});
        if (u.role === 'trader') { const sr = await auth.staffRoleFor(u.email); if (sr) { await db.q('UPDATE users SET role=$2 WHERE id=$1', [u.id, sr]); await require('./core').audit(u.id, 'user.staff_role', u.tid, { role: sr, via: 'google' }); } }
      }
    }
    // Google confirmed the address, so the account is tied to this Google account and its email counts as confirmed
    await db.q("UPDATE users SET settings = COALESCE(settings,'{}'::jsonb) || jsonb_build_object('googleSub', $2::text), verified = (verified OR $3) WHERE id=$1", [u.id, String(p.sub), !reconfirm || sameInbox]);
    // read again: a reclaim turned two-step login off and may have given a staff role
    u = await db.one('SELECT * FROM users WHERE id=$1', [u.id]);
    if (u.mfa_on) { const ticket = await auth.makeToken(u.id, 'mfa', 0.1); return res.redirect('/login?mfa=' + encodeURIComponent(ticket) + (s.next ? '&next=' + encodeURIComponent(s.next) : '')); }
    await auth.startSession(req, res, u, { login: true });
    return res.redirect(s.next || (auth.STAFF.includes(u.role) ? '/admin' : '/app'));
  }
  // someone new: hold what Google told us until they finish the form
  const t = rid(24);
  await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', ['gsu.' + t,
    JSON.stringify({ email, sub: String(p.sub), first: clean(p.given_name, 60), last: clean(p.family_name, 60), picture: /^https:\/\/[\w.-]+\.googleusercontent\.com\//.test(String(p.picture || '')) ? String(p.picture).slice(0, 400) : '', next: s.next, ref: s.ref, at: Date.now() })]);
  res.append('Set-Cookie', cookie('fs_gsu', t, 30));
  return res.redirect('/finish-signup');
}

// An unconfirmed account (anyone can sign up with any address) that its inbox's owner now signs in to with Google. Everything
// the earlier sign-up set up goes, in one transaction with the user row locked, before the account is linked and confirmed:
// every session, the password (a random one nobody knows: the owner signs in with Google and can set one with Forgot Password),
// two-step login (mfa.reset), unused links and sign-in tickets, and payout methods (an account is never unconfirmed again once
// confirmed, so every method on it was added while unconfirmed). googleLinkedAt (database time) lets mfa.enable refuse any
// session older than this. Returns what was removed, for the audit log, or null when the account was confirmed in the meantime.
async function reclaim(u, sub) {
  const hash = await bcrypt.hash(rid(32), 10); const core = require('./core');
  return db.tx(async (c) => {
    const x = await c.one('SELECT id, verified, mfa_on FROM users WHERE id=$1 FOR UPDATE', [u.id]); if (!x || x.verified) return null;
    const ss = await c.q('DELETE FROM sessions WHERE user_id=$1', [u.id]);
    await require('./mfa').reset(u.id, c);
    const pm = await c.all('DELETE FROM payout_methods WHERE user_id=$1 RETURNING label', [u.id]);
    const tk = await c.q('UPDATE tokens SET used=true WHERE user_id=$1 AND used=false', [u.id]);
    const open = await c.one('SELECT count(*)::int n FROM payouts WHERE user_id=$1 AND status = ANY($2)', [u.id, core.OPEN_PAY]);
    await c.q("UPDATE users SET pass_hash=$2, verified=true, settings = COALESCE(settings,'{}'::jsonb) || jsonb_build_object('googleSub', $3::text, 'googleLinkedAt', now()::text, 'noPassword', true) WHERE id=$1", [u.id, hash, sub]);
    return { sessions: ss.rowCount, mfaWasOn: !!x.mfa_on, payoutMethods: pm.map((r) => r.label), links: tk.rowCount, openPayouts: open.n };
  });
}

async function pendingOf(req) {
  const t = require('./auth').parseCookies(req.headers.cookie).fs_gsu; if (!t || !/^[\w-]{20,64}$/.test(t)) return null;
  const r = await db.one('SELECT v FROM kv WHERE k=$1', ['gsu.' + t]); const v = r && r.v;
  if (!v || Date.now() - v.at > 30 * 60000) return null;
  return Object.assign({ token: t }, v);
}
// What the Finish Setting Up page shows
async function pending(req) {
  const p = await pendingOf(req); if (!p) return { ok: false };
  return { ok: true, email: p.email, first: p.first, last: p.last, picture: p.picture };
}
async function finish(req, res) {
  const auth = require('./auth');
  const p = await pendingOf(req); if (!p) bad('This sign-up timed out. Choose Continue with Google again.', 410);
  const b = req.body || {}; if (['first', 'last', 'country', 'phone', 'phoneIso'].some((k) => b[k] != null && typeof b[k] !== 'string')) bad('Check your details and try again.');
  const first = clean(b.first, 60), last = clean(b.last, 60);
  if (!first || !last) bad('Enter your first and last name.');
  if (!nameOk(first) || !nameOk(last)) bad('Use only letters in your name (no links, emails or symbols), up to 40 characters each.');
  const cRow = require('./phone').DIAL.find((r) => r[0].toLowerCase() === clean(b.country, 60).toLowerCase()); const country = cRow ? cRow[0] : '';
  if (!country) bad('Choose your country of residence from the list.');
  const ph = require('./phone').parse(b.phoneIso, b.phone); if (ph.err) bad(ph.err);
  if (b.consent !== true) bad('Accept the Terms and Privacy Policy, and confirm you are 18 or older, to create an account.');
  const rc = await db.one("SELECT v FROM kv WHERE k='list.countries'"); if (rc && (rc.v || []).some((c) => c.blocked && String(c.name || '').trim().toLowerCase() === country.toLowerCase())) bad('FundedSky is not available in ' + country + ' yet.');
  if (await auth.blockedReq(req, p.email)) bad('We could not create an account. Contact support if you think this is a mistake.');
  // someone made an account with this email in the meantime: log in with Google instead
  if (await db.one('SELECT 1 FROM users WHERE email=$1', [p.email])) { await db.q('DELETE FROM kv WHERE k=$1', ['gsu.' + p.token]); bad('An account with this email already exists. Choose Continue with Google on Log In.'); }
  // no password: the account signs in with Google until the trader sets one with Forgot Password
  const u0 = await auth.createAccount(req, { email: p.email, passHash: await bcrypt.hash(rid(32), 10), first, last, country, ph, offers: b.offers === true, ref: p.ref, settings: { googleSub: p.sub, signup: 'google' } });
  await db.q('DELETE FROM kv WHERE k=$1', ['gsu.' + p.token]);
  await db.q('UPDATE users SET verified=true WHERE id=$1', [u0.id]);
  const sr = await auth.staffRoleFor(p.email); if (sr) await db.q('UPDATE users SET role=$2 WHERE id=$1', [u0.id, sr]);
  const u = await db.one('SELECT * FROM users WHERE id=$1', [u0.id]);
  require('./integrations').alert('user', `New sign-up: ${first} ${last} from ${country} (Google)`, { user: { id: u.tid, email: u.email, first: u.first, last: u.last, country: u.country || null }, referredBy: !!u.referred_by, createdAt: u.created_at });
  require('./fills').sendWelcome(u.id);
  await auth.startSession(req, res, u);
  res.append('Set-Cookie', cookie('fs_gsu', '', 0));
  return { ok: true, next: p.next || (auth.STAFF.includes(u.role) ? '/admin' : '/app') };
}

module.exports = { on, start, callback, pending, finish, CALLBACK, safeNext };
