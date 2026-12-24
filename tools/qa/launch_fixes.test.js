#!/usr/bin/env node
// Launch functional-test fixes (lane fa-fixes, Dec 22 2026): the checks that are not in payments, whole_dollars or trade_payquote.
//   - marketing emails: the plain-text part carries the unsubscribe link too (the HTML and List-Unsubscribe already did)
//   - public pages asked for with a trailing slash or capitals go to the one clean address (301); other paths are left alone
//   - the trade screen's account-list read is throttled, never dropped (a trailing read), and its account card syncs while the
//     ticket has focus; the rail sits above the market-list scrim
//   - a trade order size must be a number or number text (an array or true is refused)
//   - the cookie banner is first in the tab order; the competitions Join for Free goes to the dashboard for a signed-in trader
//   - with FS_PORT (a lane server, 8101-8199): admin writes with malformed input answer 400/404, not 500; /help redirects
//
//   node --test tools/qa/launch_fixes.test.js
//   FS_PORT=8101 node --test tools/qa/launch_fixes.test.js        (adds the HTTP checks against that lane server)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('marketing email text part ends with the unsubscribe link; account emails do not get one', () => {
  const M = require(path.join(ROOT, 'server', 'mail.js'));
  const mk = Object.entries(M.DEFS.E).find(([, e]) => e.mk); assert.ok(mk, 'a marketing template exists');
  const vars = Object.assign({ url: 'https://fundedsky.com/app' }, M.DEFS.SAMPLE, { unsub: 'https://fundedsky.com/unsubscribe?u=1&s=abc', prefs: 'https://fundedsky.com/app#settings?tab=notif' });
  const t = M.text(Object.assign({ id: mk[0] }, mk[1]), vars);
  assert.match(t, /Unsubscribe: https:\/\/fundedsky\.com\/unsubscribe\?u=1&s=abc/); assert.match(t, /Email Preferences: https:\/\/fundedsky\.com\/app#settings\?tab=notif/);
  const acct = Object.entries(M.DEFS.E).find(([, e]) => !e.mk);
  assert.doesNotMatch(M.text(Object.assign({ id: acct[0] }, acct[1]), vars), /Unsubscribe:/);
});

test('trailing slash and capital letters on a public page: 301 to the clean path, query kept; other paths untouched', () => {
  const seo = require(path.join(ROOT, 'server', 'seo.js'));
  const run = (url, method = 'GET') => { const [p] = url.split('?'); let out = null; const req = { method, url, originalUrl: url, path: p, headers: {} };
    const res = { redirect: (code, to) => { out = [code, to]; }, send() {} }; seo.middleware(req, res, () => { out = out || 'next'; }); return out; };
  assert.deepEqual(run('/terms/'), [301, '/terms']);
  assert.deepEqual(run('/RULES'), [301, '/rules']);
  assert.deepEqual(run('/packs/?ref=x'), [301, '/packs?ref=x']);
  assert.equal(run('/terms'), 'next');
  assert.equal(run('/cert/AbC123'), 'next', 'certificate ids keep their case');
  assert.equal(run('//evil.com/'), 'next', 'never a redirect off the site');
  assert.equal(run('/api/Health/'), 'next');
  assert.equal(run('/terms/', 'POST'), 'next');
});

test('trade screen: list reads are throttled with a trailing read; the account card syncs while the ticket has focus; rail above scrim', () => {
  const T = read('web', 'trade', 'trade.js');
  const ls = /function listSoon\(\) \{[^\n]+\}/.exec(T)[0];
  assert.match(ls, /setTimeout\(/, 'a change inside the 4 s gets a read when they are up'); assert.doesNotMatch(ls, /< 4000\) return;/);
  assert.match(T, /else \{ ticketEst\(\); acardSync\(\); \}/);
  assert.match(T, /'<div id="tk-acard">' \+ acard\(\) \+ '<\/div>'/);
  const C = read('web', 'trade', 'trade.css');
  assert.match(C, /\.rail\{[^}]*z-index:26/); assert.match(C, /\.scrim\{[^}]*z-index:25/);
});

test('trade order: size, price, TP and SL must be numbers or number text', () => {
  const E = read('server', 'trade', 'engine.js');
  assert.match(E, /const num = \(v\) => \(typeof v === 'number' \|\| \(typeof v === 'string' && v\.trim\(\) !== ''\) \? \+v : NaN\);/);
  assert.match(E, /const sz0 = num\(b\.sz\);/); assert.match(E, /const p = num\(b\.px\);/);
});

test('cookie banner first in the tab order; competitions join goes to the dashboard when signed in; no futures art or resets', () => {
  assert.match(read('web', 'runtime', 'consent.js'), /document\.body\.insertBefore\(d, document\.body\.firstChild\)/);
  const H = read('web', 'landing2', 'HeroT.dc.html');
  assert.doesNotMatch(H, /href="\/signup">Join for Free/); assert.match(H, /joinHref: LV && LV\.me \? '\/app\/competitions' : '\/signup'/);
  const A = read('web', 'runtime', 'authart.js'); assert.doesNotMatch(A, /free resets/); assert.doesNotMatch(A, /lp\/dash/);
  assert.doesNotMatch(read('scripts', 'build-landing2.js'), /free resets/);
});

// ---------- Back Office report (Dec 22) ----------
test('Back Office: alert closing acts by id on the server, never only on the loaded sample; failures are reported', () => {
  const R = read('web', 'admin', 'pages', 'risk.js');
  assert.doesNotMatch(R, /x\.accts\.filter\(\(a2\) => acct\(a2\) && acct\(a2\)\.st !== 'Closed'\)/, 'no filter to accounts present in the boot sample');
  assert.match(R, /const closeAll = \(x, reason\) =>/); assert.match(R, /Promise\.allSettled\(ids\.map\(\(a2\) => F\.api\('\/accounts\/' \+ a2 \+ '\/breach'/);
  assert.match(R, /throw new Error\('Not closed: '/); assert.match(R, /const loadAcct = \(id, then\) =>/);
  assert.match(R, /first_by: y\.proposer \|\| null/, 'the proposer is saved apart from the first-seen time');
  assert.match(R, /approving it releases the hold, and the release is logged/);
  assert.match(R, /case 'scanNow':/);
});
test('Back Office: prize selects bind to the form; areas keep the URL; reinstate follows the server for FundedSky Trade', () => {
  assert.doesNotMatch(read('web', 'admin', 'pages', 'competitions.js'), /prizes\.map\(prizeRow\)/);
  for (const f of ['users.js', 'finance.js', 'risk.js', 'competitions.js']) assert.match(read('web', 'admin', 'pages', f), /case 'area': \{[^}]*F\.markFrom\(S\.view\); S\.view = lastTab\[x\.id\] \|\| x\.tabs\[0\]\[0\]; F\.mark\(S\.view, true\);/, f);
  const U = read('web', 'admin', 'pages', 'users.js'); assert.match(U, /tradeId\(d\) \? \(\['breached', 'closed'\]\.includes\(\(d\.engine \|\| \{\}\)\.status\)/);
  assert.match(read('scripts', 'build-admin.js'), /\^\(\\\\\/admin\)\?\\\\\/finance\$/, 'the finance deep link matches /finance on the admin host');
});
const URL_DB = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })() && process.env.NODE_ENV !== 'production';
(URL_DB ? test : test.skip)('competitions: a new one is checked on its own; an old one that no longer passes is kept, not blocking', async () => {
  const C = require(path.join(ROOT, 'server', 'comps.js'));
  const old = { id: 'C-QA1', n: 'Old One', st: 'upcoming', startAt: '2099-01-01', endAt: '2099-01-10', size: '50K', prizes: [{ type: 'funded', size: 25000, plan: 'no-such-plan' }] };
  const neu = { id: 'C-QA2', n: 'New One', st: 'upcoming', startAt: '2099-02-01', endAt: '2099-02-10', size: '50K', prizes: [{ type: 'credits', amount: 1000 }] };
  await assert.rejects(C.validate([neu, old]), /Prize 1/);
  const out = await C.validate([neu, old], new Set(['C-QA2']));
  assert.equal(out[0].id, 'C-QA2'); assert.deepEqual(out[0].prizes, [{ type: 'credits', amount: 1000 }]); assert.strictEqual(out[1], old, 'kept exactly as stored');
  await assert.rejects(C.validate([Object.assign({}, neu, { prizes: old.prizes }), old], new Set(['C-QA2'])), /Prize 1/, 'the one being saved is still checked');
  await require(path.join(ROOT, 'server', 'db.js')).end().catch(() => {});
});

// ---------- against a running lane server ----------
const PORT = +(process.env.FS_PORT || 0); const LIVE = PORT >= 8101 && PORT <= 8199;
const call = (host, method, p, body, tok) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: Object.assign({ Host: `${host}:${PORT}`, Origin: `http://${host}:${PORT}` }, tok ? { Cookie: 'fs_sess=' + tok } : {}, data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) }, (res) => {
    let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, body: b }));
  }); r.on('error', reject); if (data) r.write(data); r.end(); });
const LT = LIVE ? test : test.skip;
// session tokens from FS_<ROLE>_TOKEN or tools/dev/test-sessions.local.md (tools/qa/fixtures/sessions.js)
const { tok } = require('./fixtures/sessions');
const ADM = 'admin.fundedsky.localhost';
LT('admin writes with malformed input: 400 or 404, never 500 (admin session)', async () => {
  for (const b of ['{}', '[1,2]', '{"value":null}']) assert.equal((await call(ADM, 'PUT', '/api/admin/store/qa.launchfix', b, tok('admin'))).status, 400, b);
  assert.equal((await call(ADM, 'PUT', '/api/admin/integrations/no-such-thing', {}, tok('admin'))).status, 404);
  assert.equal((await call(ADM, 'PUT', '/api/admin/seo/pages', { path: '/no-such-page' }, tok('admin'))).status, 404);
  assert.equal((await call(ADM, 'POST', '/api/admin/risk/simulate', { size: true, rules: true }, tok('admin'))).status, 400);
  assert.equal((await call(ADM, 'POST', '/api/admin/risk/simulate', { size: 50000, rules: { maxLoss: true } }, tok('admin'))).status, 400);
  assert.equal((await call(ADM, 'POST', '/api/admin/risk/simulate', { size: 1 }, tok('admin'))).status, 400);
});
LT('risk detector thresholds: a negative or non-number threshold is refused (400)', async () => {
  assert.equal((await call(ADM, 'PUT', '/api/admin/store/risk.detectors', { value: { hedge: { on: true, th: [-5] } } }, tok('admin'))).status, 400);
  assert.equal((await call(ADM, 'PUT', '/api/admin/store/risk.detectors', { value: { hedge: { on: true, th: ['x'] } } }, tok('admin'))).status, 400);
});
LT('/help and trailing-slash pages redirect on the lane server', async () => {
  const h = await call('fundedsky.localhost', 'GET', '/help'); assert.equal(h.status, 301); assert.match(h.location, /help\.fundedsky\.com/);
  const t = await call('fundedsky.localhost', 'GET', '/terms/'); assert.equal(t.status, 301); assert.match(t.location, /\/terms$/);
});
