const crypto = require('crypto');
const rid = (n = 24) => crypto.randomBytes(n).toString('base64url');
const money = (v) => '$' + Math.round(Number(v) || 0).toLocaleString('en-US');
const money2 = (v) => '$' + (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
// A price as buyers see it: whole dollars without ".00" ($110), cents only when the amount really has them (an old order, $110.05)
const usd = (v) => { const n = round2(v); return Number.isInteger(n) ? money(n) : money2(n); };
// One formatter for a whole document (a receipt, an email): when every amount on it is whole dollars none shows ".00", otherwise all keep cents
const usdFor = (list) => ((list || []).every((v) => Number.isInteger(round2(v))) ? money : money2);
const ET = 'America/New_York';
// Trading date: the UTC calendar date (YYYY-MM-DD). FundedSky X runs perpetuals around the clock: weekends are trading days
// and there is no session roll (the old futures rule rolled at 17:00 Chicago and skipped Saturday and Sunday).
function tradeDate(d = new Date()) {
  const t = +new Date(d); if (!Number.isFinite(t)) return new Date().toISOString().slice(0, 10);
  return new Date(t).toISOString().slice(0, 10);
}
function etParts(d = new Date()) {
  const p = {}; new Intl.DateTimeFormat('en-US', { timeZone: ET, hour12: false, weekday: 'short', hour: '2-digit', minute: '2-digit' }).formatToParts(d).forEach((x) => { p[x.type] = x.value; });
  return { wd: p.weekday, h: +p.hour % 24, m: +p.minute };
}
// Business date, YYYY-MM-DD on the New York calendar (midnight to midnight ET, no 6 PM roll like tradeDate).
// Every promo, code and sale `starts`/`ends` day is judged on it, so the home banner, /api/promo, the trader promo card
// and the price check agree on when an offer ends.
const BDF = new Intl.DateTimeFormat('en-US', { timeZone: ET, year: 'numeric', month: '2-digit', day: '2-digit' });
function bizDate(d = new Date()) {
  const p = {}; BDF.formatToParts(new Date(d)).forEach((x) => { p[x.type] = x.value; });
  return `${p.year}-${p.month}-${p.day}`;
}
const shortDate = (d) => (d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: ET }) : '');
const longDate = (d) => (d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: ET }) : '');
const dayLabel = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
function ago(d) {
  if (!d) return ''; const s = (Date.now() - new Date(d).getTime()) / 1000;
  if (s < 60) return 'Just now'; if (s < 3600) return Math.floor(s / 60) + ' min ago'; if (s < 86400) return Math.floor(s / 3600) + (s < 7200 ? ' hour ago' : ' hours ago');
  if (s < 172800) return 'Yesterday'; return shortDate(d);
}
// Text from a request: objects and arrays are not text, and control characters (the database refuses NUL) are dropped; line breaks and tabs stay
const clean = (s, n = 500) => (s == null || (typeof s === 'object' && !(s instanceof Date)) ? '' : String(s)).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, n);
const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
// Addresses at fundedsky.test (and its subdomains: mock., demo., ...) belong to generated test data. Nobody may sign up with one or
// change to one, so a real person can never look like mock data (server/mock.js deletes mock traders).
const reservedEmail = (e) => /@([a-z0-9-]+\.)*fundedsky\.(test|invalid)$/i.test(String(e || '').trim());
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg, status = 400) => { throw new HttpError(status, msg); };
// Short device name from a user agent, e.g. "Edge on Windows"; tools and scripts that are not browsers show as "Unknown Device"
const uaLabel = (ua) => { ua = String(ua || '');
  const b = /Edg(e|A|iOS)?\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox' : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  const o = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Mac OS/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : '';
  return b && o ? `${b} on ${o}` : b || (o ? `Browser on ${o}` : 'Unknown Device'); };
// Public id of a session for the Settings list: a hash, so the page never holds any part of the session token
// What is stored for a session or one-time link token: its SHA-256, so a copy of the database cannot be used to sign in (auth.js)
const tokHash = (t) => crypto.createHash('sha256').update(String(t), 'utf8').digest('hex');
const sessId = (token) => crypto.createHash('sha256').update('fs-sess:' + String(token)).digest('hex').slice(0, 16);
// A person's name as it may appear in an email heading or on a page: letters (any language), spaces, apostrophes, dots and hyphens,
// at most 40 characters. Anything that looks like a link or an address is dropped first, so a sign-up with someone else's email
// cannot put "Visit https://evil.example" in the heading of an email we send them.
const safeName = (s) => String(s == null ? '' : s).replace(/\b(?:https?:\/\/|www\.)\S*/gi, ' ').replace(/\S+@\S+/g, ' ').replace(/\S*[\p{L}\d-]{2,}\.[\p{L}]{2,}\S*/gu, ' ')
  .replace(/[^\p{L}\p{M}' .-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).trim();
// The same rule at sign-up: a name with anything else in it is refused, so what is stored is what is shown
const nameOk = (s) => /^[\p{L}\p{M}][\p{L}\p{M}' .-]{0,39}$/u.test(String(s || '')) && !/(https?:|www\.|\.\w{2,}\/|@)/i.test(String(s || '')) && !/[\p{L}\d-]{2,}\.[\p{L}]{2,}/u.test(String(s || '')); // nothing shaped like a domain
// For logs: an email address shown as its first character and its domain (j***@example.com), never in full
const maskEmail = (e) => { const s = String(e == null ? '' : e).trim(); const at = s.lastIndexOf('@'); return at > 0 ? s[0] + '***' + s.slice(at) : (s ? '***' : ''); };
// For logs: an error as one line. A Postgres error gives its code and constraint only (its message and detail can quote the
// values in the row, such as an email address); anything else gives its stack (or message).
const errLine = (e) => { if (e && typeof e === 'object' && /^[0-9A-Z]{5}$/.test(String(e.code || '')) && ('severity' in e || 'routine' in e)) return 'pg ' + e.code + (e.constraint ? ' ' + e.constraint : '');
  return String((e && (e.stack || e.message)) || e); };
// SQL condition for a real user (alias a): no .test, example.com or .example address (mock, demo and QA users), and no
// mock or demo flag in settings. Every public page and total uses this (standing rules 3 and 8).
const realUserSql = (a) => `(${a}.email NOT LIKE '%.test' AND ${a}.email NOT LIKE '%@example.com' AND ${a}.email NOT LIKE '%.example' AND COALESCE(${a}.settings->>'mock', '') <> 'true' AND COALESCE(${a}.settings->>'demo', '') <> 'true')`;
// The trading platform is shown as FundedSky X (owner, Dec 28 2026). accounts.platform, order lines and the catalog keep the
// stored key 'FundedSky Trade' (schema default, filters, comparisons): map it wherever a stored value is shown to someone.
const platformName = (v) => (v === 'FundedSky Trade' ? 'FundedSky X' : v);

module.exports = { platformName, realUserSql, maskEmail, errLine, tokHash, safeName, nameOk, sessId, uaLabel, rid, money, money2, usd, usdFor, round2, tradeDate, bizDate, etParts, shortDate, longDate, dayLabel, ago, clean, emailOk, reservedEmail, HttpError, bad, ET };
