// Two-step login for staff (required) and traders (optional): authenticator app codes (TOTP, RFC 6238) and one-time backup codes
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('./db');
const { bad, clean } = require('./util');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32enc = (buf) => { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)]; return out; };
const b32dec = (s) => { let bits = ''; for (const c of String(s).replace(/=+$/, '').toUpperCase()) { const v = B32.indexOf(c); if (v < 0) continue; bits += v.toString(2).padStart(5, '0'); } const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); };
function totp(secret, step) { const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(step)); const h = crypto.createHmac('sha1', b32dec(secret)).update(c).digest(); const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0'); }
const stepNow = () => Math.floor(Date.now() / 30000);
// Returns the time step the code belongs to (so it can be used only once), or false
function checkCode(secret, code) { secret = require('./integrations').dec(secret); code = String(code || '').replace(/\D/g, ''); if (code.length !== 6 || !secret) return false; const n = stepNow(); const hit = [n - 1, n, n + 1].find((s) => crypto.timingSafeEqual(Buffer.from(totp(secret, s)), Buffer.from(code))); return hit === undefined ? false : hit; }
// Marks a code's time step as used; false if this or a later code was already used (stops replays inside the 90-second window)
async function useStep(uid, step) { return !!(await db.one('UPDATE users SET mfa_step=$2 WHERE id=$1 AND COALESCE(mfa_step,0) < $2 RETURNING id', [uid, step])); }

// Wrong guesses per sign-in attempt and per person
const tries = new Map(); const bump = (k) => { const v = (tries.get(k) || 0) + 1; tries.set(k, v); setTimeout(() => tries.delete(k), 15 * 60000).unref(); return v; };

async function verify(user, code) {
  const step = checkCode(user.mfa_secret, code); if (step !== false) return useStep(user.id, step);
  const raw = String(code || '').replace(/[^a-z0-9]/gi, '').toLowerCase(); if (raw.length !== 10) return false;
  // A backup code is used up under a lock on the user row: two sign-ins at once with the same code cannot both pass
  return db.tx(async (c) => {
    const row = await c.one('SELECT mfa_backup FROM users WHERE id=$1 FOR UPDATE', [user.id]); const list = (row && row.mfa_backup) || [];
    for (let i = 0; i < list.length; i++) if (await bcrypt.compare(raw, list[i])) { list.splice(i, 1); await c.q('UPDATE users SET mfa_backup=$2 WHERE id=$1', [user.id, JSON.stringify(list)]); user.mfa_backup = list; return 'backup'; }
    return false;
  });
}
// Lockout per person, kept in the database (users.mfa_fails, mfa_locked_until) so a new password login, another server or a restart
// does not start the count again. Wrong authenticator and backup codes count together; after LOCK_AT wrong codes, two-step login
// is locked for LOCK_MIN minutes and the person is told by email. A right code clears the count.
const LOCK_AT = 10; const LOCK_MIN = 15;
async function lockLeft(uid) { const r = await db.one('SELECT CEIL(EXTRACT(EPOCH FROM (mfa_locked_until - now())) / 60)::int m FROM users WHERE id=$1 AND mfa_locked_until > now()', [uid]); return r ? Math.max(1, r.m) : 0; }
const lockMsg = (m) => `Too many wrong codes. Two-step login is locked for ${m} more minute${m === 1 ? '' : 's'}. We emailed you about it.`;
async function notLocked(uid) { const m = await lockLeft(uid); if (m) bad(lockMsg(m), 429); }
async function failed(uid) {
  const r = await db.one(`UPDATE users SET mfa_fails = CASE WHEN mfa_fails + 1 >= $2 THEN 0 ELSE mfa_fails + 1 END,
    mfa_locked_until = CASE WHEN mfa_fails + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE mfa_locked_until END WHERE id=$1 RETURNING mfa_fails, mfa_locked_until, email, first`, [uid, LOCK_AT, String(LOCK_MIN)]);
  if (r && r.mfa_fails === 0 && r.mfa_locked_until && new Date(r.mfa_locked_until) > new Date()) {
    // locked now: any sign-in waiting for its code has to start again, and the owner hears about it (a sign of a stolen password)
    await db.q("UPDATE tokens SET used=true WHERE user_id=$1 AND kind='mfa' AND used=false", [uid]);
    require('./mail').send(r.email, 'Two-step login locked on your FundedSky account', `Hi ${r.first || 'there'},\n\nSomeone entered ${LOCK_AT} wrong two-step login codes for your account, so two-step login is locked for ${LOCK_MIN} minutes.\n\nIf this was you, wait and try again. If it was not, your password is known to someone else: reset it now at ${require('./auth').BASE()}/forgot-password and contact support.\n\nFundedSky`, 'twofalock').catch(() => {});
    require('./core').notify(null, uid, 'Two-step login locked for 15 minutes', `${LOCK_AT} wrong codes were entered. If this was not you, change your password now.`, 'settings?tab=security').catch(() => {});
    return true;
  }
  return false;
}
const cleared = (uid) => db.q('UPDATE users SET mfa_fails=0, mfa_locked_until=NULL WHERE id=$1 AND (mfa_fails<>0 OR mfa_locked_until IS NOT NULL)', [uid]);
// Second step of sign-in
async function challenge(ticket, code) {
  const A = require('./auth'); const t = await db.one(`SELECT * FROM tokens WHERE ${A.tokWhere()} AND kind='mfa' AND used=false AND expires_at > now()`, A.tokArgs(ticket));
  if (!t) bad('Your login timed out. Enter your password again.', 401);
  await notLocked(t.user_id); // checked before the code, so a right guess during the lock does not get in
  const u = await db.one('SELECT * FROM users WHERE id=$1', [t.user_id]);
  const ok = await verify(u, code);
  if (!ok) { if (await failed(u.id)) bad(lockMsg(LOCK_MIN), 429); if (bump('t' + t.token) >= 5) await db.q('UPDATE tokens SET used=true WHERE token=$1', [t.token]); bad('That code is not right. Check the time on your phone and try again.', 401); }
  await db.q('UPDATE tokens SET used=true WHERE token=$1', [t.token]); await cleared(u.id);
  return { user: u, backup: ok === 'backup', left: (u.mfa_backup || []).length };
}
// Turning two-step login on proves it is the account's owner, not just someone holding the session (a stolen cookie would
// otherwise lock the owner out with a phone of its own). Accounts with a password type it, as for turning it off. Accounts with
// no password of their own (made with Google and never given one with Forgot Password, or taken back from an unconfirmed
// sign-up in google.js) cannot type one, so their session must be a fresh sign-in: made in the last FRESH_MIN minutes.
// A session made before the account was linked to Google (settings.googleLinkedAt) never counts.
const FRESH_MIN = 10;
const noPassword = (u) => { const st = (u && u.settings) || {}; return st.noPassword === true || (st.signup === 'google' && !st.pwSetAt); };
async function sessOf(u, sess) {
  const s = await db.one(`SELECT created_at < COALESCE((SELECT (settings->>'googleLinkedAt')::timestamptz FROM users WHERE id=$2), '-infinity') AS stale,
    created_at > now() - ($3 || ' minutes')::interval AS fresh FROM sessions WHERE token=$1 AND user_id=$2`, [String(sess || ''), u.id, String(FRESH_MIN)]);
  if (!s) bad('Please log in.', 401); return s;
}
// what: the change being confirmed, for the messages ('turn on Two-Step Login', 'add a payout method').
// Returns how it was confirmed ('password' or 'fresh sign-in'), for the audit log.
async function reauth(u, sess, password, what) {
  what = what || 'turn on Two-Step Login';
  const s = await sessOf(u, sess); if (s.stale) bad(`Log in again, then ${what}.`, 403);
  if (noPassword(u)) { if (!s.fresh) bad(`For your safety, log in again with Google (or set a password with Forgot Password), then ${what} within ${FRESH_MIN} minutes.`, 403); return 'fresh sign-in'; }
  await tooMany(u.id);
  if (typeof password !== 'string' || !password) bad('Enter your password.');
  if (!(await bcrypt.compare(password, u.pass_hash))) { bump('u' + u.id); bad('Your password is not right.'); }
  return 'password';
}
// Adding a payout method (POST /api/payout-methods) must come from the account's owner, not just from someone holding the
// session (a stolen cookie, or a script on one of our pages, could otherwise add a wallet of its own and wait out the hold).
// Two-Step for Payouts on: a fresh code from the app or a backup code (payCode, which logs payout.mfa_fail). Otherwise the
// password, or for accounts with no password of their own a sign-in made in the last FRESH_MIN minutes (reauth).
// A wrong password is logged as payout.method.reauth_fail and counts toward the same 10-per-15-minutes limit.
async function methodReauth(user, sess, body) {
  const u = await db.one('SELECT * FROM users WHERE id=$1', [user.id]); if (!u) bad('Please log in.', 401);
  if (payNeedsCode(u)) return payCode(u.id, body && body.code, 'add a payout method');
  try { return await reauth(u, sess, body && body.password, 'add a payout method'); } catch (e) {
    if (/password is not right|log in again/i.test(e.message)) await require('./core').audit(u.id, 'payout.method.reauth_fail', u.tid, { why: /password/i.test(e.message) ? 'wrong password' : 'sign-in not fresh' });
    throw e;
  }
}
async function setup(user, sess) {
  const u = await db.one('SELECT id, mfa_on, mfa_secret, settings FROM users WHERE id=$1', [user.id]); if (u.mfa_on) bad('Two-step login is already on.');
  // what the page asks for: the password, or (no password) whether this sign-in is still fresh enough
  const pw = !noPassword(u); const ss = pw ? null : await sessOf(u, sess); const fresh = pw ? true : !!ss.fresh && !ss.stale;
  // Reopening setup (a reload or a second tab) shows the same key, so a QR code already scanned keeps working
  // With SECRETS_KEY set, new authenticator keys are stored encrypted (integrations.enc). Keys saved in plain text before keep
  // working, since dec returns a value without the enc: prefix as it is, and nothing existing is rewritten. Without SECRETS_KEY
  // they stay plain: the fallback key comes from DATABASE_URL, and a changed database password would lock every staff member out.
  const I = require('./integrations'); const seal = (v) => (process.env.SECRETS_KEY ? I.enc(v) : v);
  let secret = I.dec(u.mfa_secret); if (!secret) { secret = b32enc(crypto.randomBytes(20)); const w = await db.one('UPDATE users SET mfa_secret=$2 WHERE id=$1 AND mfa_secret IS NULL AND mfa_on=false RETURNING mfa_secret', [user.id, seal(secret)]); if (!w) secret = I.dec((await db.one('SELECT mfa_secret FROM users WHERE id=$1', [user.id])).mfa_secret); }
  const uri = `otpauth://totp/${encodeURIComponent('FundedSky:' + user.email)}?secret=${secret}&issuer=${encodeURIComponent('FundedSky')}&digits=6&period=30`;
  const qr = await require('qrcode').toString(uri, { type: 'svg', margin: 1, color: { dark: '#111113', light: '#FFFFFF' } });
  return { secret: secret.replace(/(.{4})/g, '$1 ').trim(), uri, qr, password: pw, fresh, freshMin: FRESH_MIN };
}
async function enable(user, sess, code, password) {
  const u = await db.one('SELECT * FROM users WHERE id=$1', [user.id]); if (u.mfa_on) bad('Two-step login is already on.'); await notLocked(u.id);
  await reauth(u, sess, password);
  const step = checkCode(u.mfa_secret, code); if (step === false || !(await useStep(u.id, step))) { if (step === false && (await failed(u.id))) bad(lockMsg(LOCK_MIN), 429); bad(step === false ? 'That code is not right. Check the time on your phone and try again.' : 'That code was already used. Wait for the next code in your app.'); }
  await cleared(u.id);
  const trader = u.role === 'trader'; const codes = await newCodes(u.id, trader ? 10 : 8, true);
  await db.q('UPDATE sessions SET mfa=true WHERE token=$1', [sess]); await db.q('DELETE FROM sessions WHERE user_id=$1 AND token<>$2', [u.id, sess]);
  require('./mail').t('twofa', u.id, { url: require('./auth').BASE() + (trader ? '/app#settings?tab=security' : '/admin') });
  await require('./core').audit(u.id, 'user.mfa_on', u.tid, { by: noPassword(u) ? 'fresh sign-in' : 'password' });
  return { codes };
}
// One-time backup codes (shown once, kept hashed). Traders get 10, staff 8.
async function newCodes(uid, n, on) {
  const AB = 'abcdefghjkmnpqrstuvwxyz23456789'; const codes = Array.from({ length: n }, () => Array.from({ length: 10 }, () => AB[crypto.randomInt(AB.length)]).join('')); // no 0/o, 1/l/i to mix up
  await db.q(`UPDATE users SET ${on ? 'mfa_on=true, ' : ''}mfa_backup=$2 WHERE id=$1`, [uid, JSON.stringify(await Promise.all(codes.map((c) => bcrypt.hash(c, 8))))]);
  return codes.map((c) => c.slice(0, 5) + '-' + c.slice(5));
}
// Trader Settings > Security: a wrong code or password counts toward the same 10-per-15-minutes limit as the code step of logging in
const tooMany = async (uid) => { await notLocked(uid); if ((tries.get('u' + uid) || 0) >= 10) bad('Too many wrong tries. Wait 15 minutes and try again.', 429); };
const when = () => new Date().toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET';
async function turnOff(user, password, code) {
  const u = await db.one('SELECT * FROM users WHERE id=$1', [user.id]); if (u.role !== 'trader') bad('Staff accounts keep Two-Step Login on. Ask an admin to reset it.', 403); if (!u.mfa_on) bad('Two-Step Login is already off.');
  await tooMany(u.id); if (!(await bcrypt.compare(String(password || ''), u.pass_hash))) { bump('u' + u.id); bad('Your password is not right.'); }
  if (!(await verify(u, code))) { if (await failed(u.id)) bad(lockMsg(LOCK_MIN), 429); bad('That code is not right. Check the time on your phone and try again.'); }
  await db.q('UPDATE users SET mfa_on=false, mfa_secret=NULL, mfa_backup=NULL WHERE id=$1', [u.id]);
  require('./mail').t('twofaoff', u.id, { time: when(), by: 'You', url: require('./auth').BASE() + '/forgot-password' });
  await require('./core').audit(u.id, 'user.mfa_off', u.tid, {}); return { ok: true };
}
async function regen(user, code) {
  const u = await db.one('SELECT * FROM users WHERE id=$1', [user.id]); if (!u.mfa_on) bad('Turn on Two-Step Login first.'); await tooMany(u.id);
  if (!(await verify(u, code))) { if (await failed(u.id)) bad(lockMsg(LOCK_MIN), 429); bad('That code is not right. Check the time on your phone and try again.'); }
  await cleared(u.id);
  await db.q('UPDATE sessions SET bknote=false WHERE user_id=$1', [u.id]); // new codes: the "You used a backup code" notice has done its job
  return { codes: await newCodes(u.id, u.role === 'trader' ? 10 : 8) };
}
// Two-Step for Payouts (the trader's settings.mfaPay; on unless they switched it off, as at sign-up): a trader with Two-Step Login on
// enters a fresh code from their app, or a backup code, to request a payout or to switch this off. Two-Step Login off: nothing to ask.
// A wrong code counts toward the same lockout as logging in (failed) and is logged (payout.mfa_fail), since it can mean a stolen session.
const payNeedsCode = (u) => !!(u && u.role === 'trader' && u.mfa_on) && ((u.settings || {}).mfaPay !== false);
async function payCode(userId, code, what) {
  const u = await db.one('SELECT * FROM users WHERE id=$1', [userId]); if (!payNeedsCode(u)) return null;
  await notLocked(u.id);
  if (!String(code || '').trim()) bad(`Enter the code from your authenticator app to ${what}. Two-Step for Payouts is on for your account.`, 403);
  const ok = await verify(u, code);
  if (!ok) { await require('./core').audit(u.id, 'payout.mfa_fail', u.tid, { for: what }); if (await failed(u.id)) bad(lockMsg(LOCK_MIN), 429); bad('That code is not right, or it was already used. Wait for the next code in your app and try again.'); }
  await cleared(u.id); return ok === 'backup' ? 'backup code' : 'app code';
}
// Back office reset for a trader who lost their phone: off, logged out everywhere, told by email
async function resetTrader(uid) { await reset(uid); require('./mail').t('twofaoff', uid, { time: when(), by: 'FundedSky Support', url: require('./auth').BASE() + '/forgot-password' }); }
// c: a transaction client, when the reset is part of a larger change (google.js reclaim)
async function reset(uid, c) { c = c || db; await c.q('UPDATE users SET mfa_on=false, mfa_secret=NULL, mfa_backup=NULL, mfa_step=0, mfa_fails=0, mfa_locked_until=NULL WHERE id=$1', [uid]); await c.q('DELETE FROM sessions WHERE user_id=$1', [uid]); }

module.exports = { totp, checkCode, challenge, setup, enable, reset, b32enc, stepNow, bump, tooMany, turnOff, regen, resetTrader, noPassword, payNeedsCode, payCode, methodReauth, FRESH_MIN };
