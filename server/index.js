const path = require('path');
const fs = require('fs');
const express = require('express');
const db = require('./db');
const core = require('./core');
const auth = require('./auth');
const sim = require('./sim');
const trader = require('./trader');
const admin = require('./admin');
const pay = require('./payments');
const content = require('./content');
const I = require('./integrations');
const flows = require('./flows');
const { migrate } = require('./migrate');
const { HttpError, bad, clean, round2, emailOk } = require('./util');

const app = express();
const SHUTDOWN = { on: false };
// Client address (req.ip) for the staff network allowlist, the blocklist and rate limits. On Railway exactly one proxy (its edge)
// sits in front of the app and it overwrites X-Forwarded-For, so trust one hop there. Anywhere else nothing is trusted by default,
// or anyone could choose their own address with that header. TRUST_PROXY (a hop count, or false) overrides this.
const TP = String(process.env.TRUST_PROXY || '').trim();
app.set('trust proxy', /^\d+$/.test(TP) ? +TP : TP === 'true' ? 1 : TP === 'false' ? false : TP ? TP : (process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID ? 1 : false));
// Checking this setting (M6 in the Nov 29 security review): the staff network allowlist, the blocklist and every rate limit use
// req.ip, so it must be the visitor's address and not a proxy's. Behind Railway alone, one trusted hop is right. If Cloudflare or
// another CDN sits in front of Railway, req.ip becomes the CDN's address: then set TRUST_PROXY to the exact number of proxies in
// front (for Railway plus Cloudflare, 2), and never higher, or anyone can choose their own address with X-Forwarded-For.
// The first request after start-up in production logs req.ip next to the raw headers once, so the setting can be checked in the logs.
let ipLogged = !(process.env.NODE_ENV === 'production' || process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
app.use((req, res, next) => { if (!ipLogged && req.path.startsWith('/api/')) { ipLogged = true; console.log(`[proxy check] trust proxy=${JSON.stringify(app.get('trust proxy'))} req.ip=${req.ip} x-forwarded-for=${JSON.stringify(req.get('x-forwarded-for') || '')} cf-connecting-ip=${JSON.stringify(req.get('cf-connecting-ip') || '')} peer=${req.socket && req.socket.remoteAddress}`); } next(); });
app.disable('x-powered-by');
// Every answer carries a request id (Railway's own id when it sends one), and every 5xx is logged with it in one line: method, path
// without the query (it can hold reset tokens), status and time. While shutting down, keep-alive connections are told to close.
app.use((req, res, next) => {
  const given = String(req.get('x-railway-request-id') || req.get('x-request-id') || ''); req.id = /^[A-Za-z0-9._-]{8,80}$/.test(given) ? given : require('crypto').randomBytes(8).toString('hex');
  res.setHeader('X-Request-Id', req.id); if (SHUTDOWN.on) res.setHeader('Connection', 'close'); const t0 = Date.now();
  res.on('finish', () => { if (res.statusCode >= 500) console.error(`[5xx] ${req.id} ${req.method} ${req.hostname || ''}${req.path} ${res.statusCode} ${Date.now() - t0}ms`); });
  next();
});
// gzip for pages, scripts and API answers (the home page goes from 766 KB to about 140 KB; videos and images are left as they are)
app.use(require('compression')({ threshold: 1024 }));
// HTTPS sites tell browsers to keep using HTTPS for a year (this host only: subdomains served elsewhere are not affected)
// No includeSubDomains (Dec 2 audit, 10b): not every fundedsky.com subdomain is ours to vouch for (help. is Intercom's, and mail
// providers' link-tracking or DNS-only names may exist). Add it only after every DNS name under fundedsky.com is confirmed on HTTPS.
// Checked again Dec 3 from the code (not from DNS): fundedsky.com, www., app., checkout. and admin. are this app (HTTPS on Railway);
// help. (Intercom) is linked as https only but its certificate cannot be confirmed from here; Resend's open/click tracking may use a
// custom link domain under fundedsky.com; status. and api. appear only on design boards. Still left out. Never add preload.
// tools/qa/hooks_once.test.js guards this line.
const HSTS = /^https:/.test(process.env.PUBLIC_URL || '');
app.use((req, res, next) => { if (HSTS) res.setHeader('Strict-Transport-Security', 'max-age=31536000'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin'); res.setHeader('X-Frame-Options', 'SAMEORIGIN'); next(); });
// Changes sent from another website are refused. The session cookie is SameSite=Lax, which stops cross-site posts in modern
// browsers, but "same site" includes every *.fundedsky.com host, some of which we do not run (help.fundedsky.com is Intercom's).
// So a change (anything but GET, HEAD, OPTIONS) must name one of our own pages as where it came from: the Origin header, or the
// Referer when a browser leaves Origin out. Ours: this request's own host, fundedsky.com and www., app., checkout., admin. on
// BASE_DOMAIN, PUBLIC_URL's host, and outside production the *.fundedsky.localhost dev hosts, localhost and 127.0.0.1 (any port,
// for lanes). A request with neither header (curl, a script) is refused too.
// Exempt, because servers send them with their own proof instead of a cookie: webhooks (/api/hooks/*, /api/stripe/*, each signed),
// the Sky connector and actions for Intercom (/api/intercom/fin/*, bearer token) and one-click unsubscribe from mail providers
// (POST /unsubscribe, RFC 8058, a signed link).
// Discord's interactions endpoint (/discord/interactions) is signed with Ed25519 (server/discord.js verify).
const CSRF_FREE = /^\/api\/(hooks|stripe|intercom\/fin)\/|^\/unsubscribe\/?$|^\/discord\/interactions\/?$/;
const PROD = () => process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
function ownHosts() {
  const set = new Set(); const add = (b) => { b = String(b || '').trim().toLowerCase().replace(/^\.+|\/.*$/g, ''); if (!b) return; set.add(b); for (const p of ['www', 'app', 'checkout', 'admin', 'trade']) set.add(p + '.' + b); };
  add('fundedsky.com'); add(process.env.BASE_DOMAIN);
  try { if (process.env.PUBLIC_URL) set.add(new URL(process.env.PUBLIC_URL).hostname.toLowerCase()); } catch (e) { /* a bad PUBLIC_URL adds nothing */ }
  return set;
}
function sameOrigin(req) {
  const o = req.get('origin'); const src = o != null ? o : req.get('referer'); if (!src || src === 'null') return false;
  // in production every page of ours is https, so an http page is never ours
  let u; try { u = new URL(src); } catch (e) { return false; } if (!(u.protocol === 'https:' || (u.protocol === 'http:' && !PROD()))) return false;
  // the page's own host and port, as the browser asked for this one
  if (u.host.toLowerCase() === String(req.get('host') || '').toLowerCase()) return true;
  const hn = u.hostname.toLowerCase();
  if (!PROD() && (hn === 'localhost' || hn === '127.0.0.1' || hn === 'fundedsky.localhost' || hn.endsWith('.fundedsky.localhost'))) return true;
  return ownHosts().has(hn);
}
app.use((req, res, next) => { if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS' || CSRF_FREE.test(req.path)) return next();
  if (!sameOrigin(req)) return res.status(403).json({ error: 'This request came from another website and was blocked.' }); next(); });
// The content security policy for every page: no plugins, no <base> tricks, no framing by other sites, and scripts only from this
// site and the services it really uses. Inline scripts stay allowed (the pages are built with them); the host list is what stops a
// changed setting from loading a script from somewhere else. Third-party scripts, all loaded on demand:
//   card gateway Collect.js (netguard.js allowlist) and its Apple Pay and Google Pay scripts; Stripe.js; Crisp and Intercom chat;
//   PostHog (after analytics consent); Sumsub's identity check. Pages and files that set their own stricter policy keep theirs.
// CSP_REPORT_ONLY=1 (server settings) turns the script list into a report-only header if a provider starts loading from a new host.
const SCRIPT_HOSTS = [...require('./netguard').gatewayCsp(), 'https://pay.google.com', 'https://applepay.cdn-apple.com',
  'https://js.stripe.com', 'https://*.js.stripe.com', 'https://client.crisp.chat', 'https://settings.crisp.chat',
  'https://widget.intercom.io', 'https://js.intercomcdn.com', 'https://app.intercom.io',
  'https://us-assets.i.posthog.com', 'https://eu-assets.i.posthog.com', 'https://us.i.posthog.com', 'https://eu.i.posthog.com', 'https://static.sumsub.com'];
const CSP_BASE = "object-src 'none'; base-uri 'self'; frame-ancestors 'self'";
const CSP_SCRIPTS = `script-src 'self' 'unsafe-inline' ${SCRIPT_HOSTS.join(' ')}; worker-src 'self' blob:`;
app.use((req, res, next) => { if (res.getHeader('Content-Security-Policy')) return next();
  if (process.env.CSP_REPORT_ONLY === '1') { res.setHeader('Content-Security-Policy', CSP_BASE); res.setHeader('Content-Security-Policy-Report-Only', CSP_SCRIPTS); } else res.setHeader('Content-Security-Policy', CSP_BASE + '; ' + CSP_SCRIPTS);
  next(); });
// Incoming webhooks (server/hooks.js): raw body of at most 256 KB (Intercom 1 MB: a conversation can be long; signatures are checked
// on the exact bytes) and a per-address limit. They sit before the JSON parser.
const hooks = require('./hooks');
const hookErr = (name) => (res) => (e) => { console.error(name + ' hook', (e && e.message) || e); if (!res.headersSent) res.status(500).end(); };
app.use(['/api/hooks', '/api/stripe/webhook'], hooks.ipLimit);
app.post(['/api/stripe/webhook', '/api/hooks/stripe'], hooks.raw('stripe'), (req, res) => pay.webhook(req, res).catch(hookErr('stripe')(res)));
app.post('/api/hooks/confirmo', hooks.raw('confirmo'), (req, res) => pay.confirmoHook(req, res).catch(hookErr('confirmo')(res)));
app.post('/api/hooks/sumsub', hooks.raw('sumsub'), (req, res) => flows.sumsubHook(req, res).catch(hookErr('sumsub')(res)));
app.post('/api/hooks/resend', hooks.raw('resend'), (req, res) => require('./mail').hook(req, res).catch(hookErr('resend')(res)));
app.post('/api/hooks/crisp', hooks.raw('crisp'), (req, res) => require('./crisp').hook(req, res).catch(hookErr('crisp')(res)));
// Intercom live chat (server/intercom.js): X-Hub-Signature is checked against the raw body, so this sits before the JSON parser
app.post('/api/hooks/intercom', hooks.raw('intercom', '1mb'), (req, res) => require('./intercom').hook(req, res).catch((e) => { console.error('Intercom hook', e.message); if (!res.headersSent) res.status(500).json({ error: 'Could not save it. Send it again.' }); }));
app.post('/api/hooks/rise', hooks.raw('rise'), (req, res) => flows.riseHook(req, res).catch(hookErr('rise')(res)));
// Paper Trading Engine (server/pte/hook.js): X-PTE-Signature checked on the raw body, saved to pte_inbox, 200, then the ingester runs
app.post('/api/hooks/pte', hooks.raw('pte'), (req, res) => require('./pte/hook').hook(req, res).catch(hookErr('pte')(res)));
// Discord interactions (server/discord.js): PING, /link, Open a Ticket, I Agree to the Rules. The Ed25519 signature is checked on the
// raw body, so this sits before the JSON parser. Registered in the Developer Portal as https://fundedsky.com/discord/interactions.
app.post('/discord/interactions', hooks.ipLimit, hooks.raw('discord', '64kb'), (req, res) => require('./discord').interactions(req, res).catch((e) => { console.error('Discord interaction', e.message); if (!res.headersSent) res.status(500).end(); }));
// Request timings for System Health: last 24 hours in hourly buckets, kept in memory
const REQSTAT = global.FS_REQSTAT = { hours: {}, routes: {} };
app.use((req, res, next) => { if (!req.path.startsWith('/api') || req.path === '/api/trade/stream') return next(); const t0 = process.hrtime.bigint(); res.on('finish', () => { const ms = Number(process.hrtime.bigint() - t0) / 1e6; const hk = new Date().toISOString().slice(0, 13); const hb = REQSTAT.hours[hk] = REQSTAT.hours[hk] || { n: 0, fail: 0, ms: [] }; hb.n++; if (res.statusCode >= 500) hb.fail++; if (hb.ms.length < 2000) hb.ms.push(ms);
  const rk = req.path.replace(/\/[A-Za-z0-9_-]*\d[A-Za-z0-9_-]*/g, '/:id').split('/').slice(0, 4).join('/'); if (res.statusCode >= 400) { const r2 = REQSTAT.routes[rk] = REQSTAT.routes[rk] || {}; r2[hk] = (r2[hk] || 0) + 1; }
  const keys = Object.keys(REQSTAT.hours).sort(); while (keys.length > 25) delete REQSTAT.hours[keys.shift()]; }); next(); });
// The back office API answers only on admin.<base> (server/hosts.js adminApiOnly), before anything reads the body or the session
app.use('/api/admin', require('./hosts').adminApiOnly);
// Back office settings such as the catalog version history can be larger than other requests
app.use('/api/admin/store', express.json({ limit: '2mb' }));
// A year of marketing campaigns imported from one JSON file (server/campaigns.js importMany)
app.use('/api/admin/campaigns/import', express.json({ limit: '2mb' }));
// Marketing beacon: small bodies only, also sent as text/plain by sendBeacon
app.use('/api/mk/t', express.json({ limit: '4kb', type: ['application/json', 'text/plain'] }));
app.use('/api/admin/mk/spend/import', express.json({ limit: '3mb' }));
// Web analytics beacon (server/wa_track.js): 2 KB at most, JSON or text/plain from sendBeacon; a bad body is ignored and still answered 204
app.use('/api/wa/e', express.json({ limit: '2kb', type: ['application/json', 'text/plain'] }), (err, req, res, next) => res.status(204).end());
app.use(express.json({ limit: '200kb' }));
app.use((err, req, res, next) => (err && (err.type === 'entity.too.large' || err.status === 413) ? res.status(413).json({ error: 'This is too large to save. Remove some entries and try again.' }) : err && err.type === 'entity.parse.failed' ? res.status(400).json({ error: 'The request was not valid JSON.' }) : next(err)));
app.use(require('./hosts').shareCookies);
app.use((req, res, next) => auth.loadUser(req, res, next).catch(next));
// subdomains (app., checkout., admin.): old sessions move to every subdomain, and pages go to their own host
app.use((req, res, next) => require('./hosts').upgradeSession(req, res, next).catch(next));
app.use(require('./hosts').route);
// Titles, descriptions, share tags and structured data on every HTML page (server/seo.js)
app.use(require('./seo').middleware);
// Device id: a long-lived cookie, remembered for each trader who signs in on this browser. Used to spot self-referrals (server/affiliates.js).
const DID_SEEN = new Set();
app.use((req, res, next) => {
  try { if (req.user && req.user.id && req.user.role === 'trader') { let did = auth.parseCookies(req.headers.cookie).fs_did; if (!/^[a-f0-9]{32}$/.test(did || '')) { did = require('crypto').randomBytes(16).toString('hex'); res.append('Set-Cookie', `fs_did=${did}; Path=/; Max-Age=${730 * 86400}; SameSite=Lax; HttpOnly`); }
    const k = req.user.id + ':' + did; if (!DID_SEEN.has(k)) { if (DID_SEEN.size > 50000) DID_SEEN.clear(); DID_SEEN.add(k); return require('./affiliates').seenDevice(req.user.id, did).catch(() => {}).then(() => next()); } } } catch (e) { /* never block a request for this */ }
  next();
});

// Basic rate limit for auth endpoints
const hits = new Map();
// name: one shared count for a route whose path carries an id (/cert/:id), so walking through ids does not get a fresh limit each time
// Only requests let through are counted: a refused one does not push the window on, so a client that keeps asking gets in again
// once its oldest counted request is older than ms (Retry-After says when).
// by (optional): (req) -> the key to count under instead of the address (the trade API counts a signed-in trader by user id); a falsy
// answer falls back to the address
const limit = (n, ms, name, by) => (req, res, next) => { if (process.env.QA_NO_LIMIT === '1' && !require('./prodcheck').isProd()) return next(); const k = ((by && by(req)) || req.ip) + (name || String((req.route && req.route.path) || req.path).toLowerCase().replace(/\/+$/, '')); const now = Date.now(); const h = (hits.get(k) || []).filter((t) => now - t < ms); hits.set(k, h); if (h.length >= n) { if (name && name.startsWith('trade-')) require('./trade/refusals').hit(name); return res.status(429).set('Retry-After', String(Math.max(1, Math.ceil((h[0] + ms - now) / 1000)))).json({ error: 'Too many tries. Wait a minute and try again.' }); } h.push(now); next(); };
setInterval(() => hits.clear(), 10 * 60 * 1000).unref();

// Newsletter sign-up from the home page form
app.post('/api/newsletter', limit(5, 60 * 1000, 'newsletter'), async (req, res) => {
  try { const e = String((req.body || {}).email || '').trim().toLowerCase().slice(0, 160);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return res.status(400).json({ error: 'Enter a valid email address.' });
    await require('./maillist').subscribe(req, { email: e }, (req.body || {}).src === 'blog' ? 'blog' : 'home');
    res.json({ ok: true }); } catch (err) { if (err && err.status === 400) return res.status(400).json({ error: err.message }); console.error('newsletter', require('./util').errLine(err)); res.status(500).json({ error: 'Something went wrong. Try again in a minute.' }); }
});
// The home page welcome popup (server/maillist.js): its offer for a visitor who is not logged in, and joining the list from it
app.get('/api/welcome', async (req, res) => { try { res.set('Cache-Control', 'no-store'); res.json(await require('./maillist').publicCfg(req)); } catch (e) { console.error('welcome', require('./util').errLine(e)); res.json({ on: false }); } });
// The popup's Create My Account button opens sign-up (app.<base>) with the address already filled in. The address never goes in
// the link (it would land in page-view analytics, server logs and Referer headers): it rides in a 10-minute cookie that only
// /api/welcome/* receives (HttpOnly, SameSite=Lax, Secure on https, shared with the subdomains by hosts.shareCookies).
// Sign-up reads it once with POST /api/welcome/handoff, which clears it.
const WELCOME_EMAIL = 'fs_wem';
const welcomeCookie = (v, age) => `${WELCOME_EMAIL}=${v}; Path=/api/welcome; HttpOnly; SameSite=Lax; Max-Age=${age}${String(process.env.PUBLIC_URL || '').startsWith('https') ? '; Secure' : ''}`;
// First acceptance of analytics: the landing request had no consent, so consent.js sends the landing referrer and query once and the
// source cookies are set here, only when fs_consent=a1 is present and there is no Global Privacy Control.
app.post('/api/attr', limit(10, 10 * 60 * 1000, 'attr'), express.json({ limit: '2kb', type: ['application/json', 'text/plain'] }), (req, res) => {
  try {
    const ck = auth.parseCookies(req.headers.cookie); if (ck.fs_consent !== 'a1' || String(req.get('sec-gpc') || '').trim() === '1') return res.status(204).end();
    const b = req.body && typeof req.body === 'object' ? req.body : {}; const ref = String(b.ref || '').slice(0, 300); const qs = new URLSearchParams(String(b.qs || '').slice(0, 400).replace(/^\?/, ''));
    const q = {}; for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'ref', 'gclid', 'msclkid']) { const v = qs.get(k); if (v) q[k] = v.slice(0, 80); }
    // a referer from our own site with no campaign tags is not a first touch (Accept came after moving between our subdomains): store nothing
    let rh = ''; try { rh = ref ? new URL(ref).hostname.toLowerCase() : ''; } catch (e) { /* bad referer */ } const bd = require('./hosts').BASE();
    if (rh && bd && (rh === bd || rh.endsWith('.' + bd)) && !Object.keys(q).length) return res.status(204).end();
    const src = srcOf({ query: q, get: (h) => (h === 'referer' ? ref : h === 'host' ? req.get('host') : '') }); const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); const camp = String(q.utm_campaign || '').slice(0, 60).replace(/[^\w .-]/g, '');
    const set = []; if (!ck.fs_src) set.push(`fs_src=${encodeURIComponent(JSON.stringify({ s: src, c: camp, at: day }))}; Path=/; Max-Age=${90 * 86400}; SameSite=Lax`);
    if (src !== 'direct') set.push(`fs_lsrc=${encodeURIComponent(JSON.stringify({ s: src, c: camp, at: day }))}; Path=/; Max-Age=${30 * 86400}; SameSite=Lax`);
    if (set.length) res.append('Set-Cookie', set);
  } catch (e) { /* attribution never blocks */ }
  res.status(204).end();
});
app.post('/api/welcome', limit(5, 10 * 60 * 1000, 'welcome'), async (req, res) => {
  try { const b = req.body || {}; const out = await require('./maillist').subscribe(req, b, 'popup');
    // not for the hidden bot field (subscribe ignored that request)
    if (out && out.ok && !b.website) res.append('Set-Cookie', welcomeCookie(encodeURIComponent(String(b.email || '').trim().toLowerCase().slice(0, 160)), 600));
    res.json(out); }
  catch (err) { if (err && err.status && err.status < 500) return res.status(err.status).json({ error: err.message }); console.error('welcome join', require('./util').errLine(err)); res.status(500).json({ error: 'Something went wrong. Try again in a minute.' }); }
});
app.post('/api/welcome/handoff', (req, res) => {
  res.set('Cache-Control', 'no-store'); let e = '';
  try { e = String(auth.parseCookies(req.headers.cookie)[WELCOME_EMAIL] || '').trim().slice(0, 160); } catch (x) { e = 'bad'; /* a mangled cookie: clear it */ }
  if (e) res.append('Set-Cookie', welcomeCookie('', 0));
  res.json({ email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null });
});

const h = (fn) => async (req, res) => {
  try { const out = await fn(req, res); if (!res.headersSent) res.json(out || { ok: true }); }
  catch (e) { if (e && (e.code === '22021' || e.code === '22P05')) return res.status(400).json({ error: 'That text has characters we cannot save. Remove them and try again.' });
    // an id or number the database cannot read (not a number, or too large for the column): the request is wrong, not the server
    if (e && ['22003', '22P02', '22007', '22008'].includes(e.code)) { console.error(req.method, req.path, e.message); return res.status(400).json({ error: 'That value is not valid. Check it and try again.' }); } const st = e instanceof HttpError ? e.status : e.status === 402 ? 402 : 500; if (st === 500) { console.error(req.method, req.path, e); db.q('INSERT INTO error_log(path,msg) VALUES($1,$2)', [req.method + ' ' + req.path, String(e.message || e).slice(0, 500)]).catch(() => {}); } res.status(st).json(Object.assign({ error: st === 500 ? 'Something went wrong on our side. Try again.' : e.message }, st !== 500 && typeof e.apiCode === 'string' ? { code: e.apiCode } : {}, { fallback: e.fallback || undefined, repriced: e.repriced || undefined, handSent: st === 400 && Array.isArray(e.handSent) ? e.handSent : undefined })); }
};

// ---------- public ----------
// SkyX freshness for monitors: price feed and engine ages (seconds). fresh is null while the trade engine is off.
// A feed message within 60 s and an engine tick within 60 s count as fresh. Never part of the deploy check: a Hyperliquid
// outage must not block a deploy, so /api/health stays 200 and /api/health/trade (503 when stale) is for the outside monitor.
async function tradeHealth() {
  const FD = require('./trade/feed'); if (!FD.enabled()) return { on: false, fresh: null };
  const hh = await require('./perpsw').health(); const age = (iso) => (iso ? Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000)) : null);
  const feedAge = age(hh.priceFeed && hh.priceFeed.at); const engAge = age(hh.engine && hh.engine.at);
  return { on: true, fresh: feedAge != null && feedAge <= 60 && engAge != null && engAge <= 60, feedAgeSec: feedAge, engineAgeSec: engAge, source: hh.priceFeed ? hh.priceFeed.source : null, outboxPending: hh.outbox ? hh.outbox.pending : null, dayRollOk: hh.dayRoll ? hh.dayRoll.ok : null };
}
const tradeHealthSafe = () => tradeHealth().catch((e) => ({ on: true, fresh: false, error: 'not readable' }));
app.get('/api/health', h(async () => ({ ok: true, db: !!(await db.one('SELECT 1 AS x')), stripe: pay.enabled(), market: sim.marketOpen(), trade: await tradeHealthSafe() })));
app.get('/api/health/trade', h(async (req, res) => { const t = await tradeHealthSafe(); res.set('Cache-Control', 'no-store'); if (t.on && !t.fresh) res.status(503); return Object.assign({ ok: !t.on || !!t.fresh }, t); }));
async function publicCatalog() { const c = await core.catalog(); const RR = require('./rules');
  // Effective rules per plan and size, the same numbers the rule engine uses for a new account
  const rules = {}; c.plans.filter((p) => p.active).forEach((p) => { rules[p.id] = {}; p.sizes.forEach((z) => { const inst = p.id === 'instant' || p.kind === 'funded'; const ev = RR.rulesFor(c, { plan: p.id, size: z.size, kind: inst ? 'funded' : 'evaluation', payout_count: 0 }); const fu = inst ? ev : RR.rulesFor(c, { plan: p.id, size: z.size, kind: 'funded', payout_count: 0 }); const ov = ((c.planRules || {})[p.id] || {})[z.size] || {};
    const sf = fu.splitFirst != null && fu.splitFirstCount ? [fu.splitFirst, fu.splitFirstCount, fu.splitLater] : inst && !ov.funded && ov.split == null ? [c.instantCommon.splitFirst, c.instantCommon.splitFirstCount, c.instantCommon.splitLater] : null;
    rules[p.id][z.size] = { target: inst ? ev.goal : ev.target, dll: ev.dllOff ? 0 : ev.dll, dllOff: !!ev.dllOff || !ev.dll, dllMode: ev.dllMode, ddType: ev.ddType || 'eod', maxLoss: ev.maxLoss, contracts: ev.fullContracts || ev.contracts, minDays: ev.minDays || 0, consistency: ev.consOff ? null : ev.consistency, consOff: !!ev.consOff, split: fu.split, splitText: sf && sf[0] !== sf[2] ? `${sf[0]}% for the first ${sf[1]}, then ${sf[2]}%` : fu.split + '%', payoutMin: fu.payoutMin, winDayMin: fu.winDayMin,
      // the news window on this phase (minutes, 0 = none), and the funded account's own rules (for an evaluation: the account you get after passing)
      news: ev.news && ev.news.win ? ev.news.win : 0,
      // conduct rules: short trades, flat by the close, inactivity
      scalp: ev.scalp || null, closeAt: ev.closeAt, overnight: ev.overnight !== false, weekend: ev.weekend !== false, inactivity: ev.inactivity || null,
      funded: { maxLoss: fu.maxLoss, ddType: fu.ddType || 'eod', dll: fu.dllOff ? 0 : fu.dll, dllOff: !!fu.dllOff || !fu.dll, contracts: fu.fullContracts || fu.contracts, half: !!fu.half, lockAt: fu.lockAt, winDays: fu.winDays, winDayMin: fu.winDayMin, consistency: fu.consOff ? null : fu.consistency, split: sf ? sf[2] : fu.split, splitFirst: sf ? sf[0] : fu.split, splitFirstCount: sf ? sf[1] : 0, capFirst: fu.capFirst, capLater: fu.capLater, lifetime: fu.lifetime === Infinity ? null : fu.lifetime, payoutMin: fu.payoutMin, buffer: fu.buffer != null ? fu.buffer : fu.cushion, reviewAfter: fu.reviewAfter, news: fu.news && fu.news.win ? fu.news.win : 0, inactivity: fu.inactivity, profitPct: fu.profitPct || null } };
    // a 2-Step set (rules.rulesFor steps 2): steps, and Phase 2's own target and loss limits, as its Phase 2 account will have them
    // (target, dll and maxLoss above are Phase 1's). One-step entries have neither key.
    if (!inst && ev.steps === 2) { const e2 = RR.rulesFor(c, { plan: p.id, size: z.size, kind: 'evaluation', stage: 2, payout_count: 0 }); Object.assign(rules[p.id][z.size], { steps: 2, phase2: { target: e2.target, dll: e2.dllOff ? 0 : e2.dll, maxLoss: e2.maxLoss } }); } }); });
  // bundle: the plan is in the multi-account bundle (its Catalog › Plans › Bundles switch, as core.priceCart checks it)
  // addons: only the ones still for sale (core.addonOnSale); addonPct: each one's percent of the size price on this plan (core.addonPct)
  const pubPlans = c.plans.filter((p) => p.active).map((p) => { const adds = (p.addons || []).filter((x) => core.addonOnSale((c.addons || {})[x]));
    return Object.assign({}, p, { addons: adds, addonPct: Object.fromEntries(adds.map((x) => [x, core.addonPct(c.addons[x], p.id)])), sizes: p.sizes.map((z) => ({ size: z.size, price: core.priceOf(z), activation: z.activation, compare: z.compare && z.compare > core.priceOf(z) ? z.compare : undefined })), bundleOff: undefined, bundle: !(p.bundleOff && p.bundleOff.tier) }); });
  // the firm-wide payout limits (trade/payquote.js, kv store.payouts.perps): days between payouts on an account, most per trader per UTC month
  const PQ = require('./trade/payquote'); const PS = PQ.normalizeSettings(((await db.one('SELECT v FROM kv WHERE k=$1', [PQ.KV_KEY]).catch(() => null)) || {}).v);
  return { payLimits: { daysBetween: PS.daysBetween, monthCap: PS.monthCap }, rules, plans: pubPlans, evalRules: c.evalRules, evalCommon: c.evalCommon, fundedCommon: c.fundedCommon, fundedCaps: c.fundedCaps, instantRules: c.instantRules, instantCommon: c.instantCommon, instantCaps: c.instantCaps, addons: c.addons, resetPct: c.resetPct, bundles: c.bundles, bundleMode: c.bundleMode || 'ladder', bundleLadder: Array.isArray(c.bundleLadder) && c.bundleLadder.length ? c.bundleLadder : [0, 10, 15, 20, 100], maxDiscountPct: c.maxDiscountPct == null ? 50 : Number(c.maxDiscountPct), promos: (c.promos || []).filter((p) => p.active && !(Number(p.total) === 1) && !p.once && !p.first && !String(p.countries || '').trim() && (!p.ends || p.ends >= new Date().toISOString().slice(0, 10))).map(({ code, name, pct, plans, starts, ends, desc }) => ({ code, name, pct, plans, starts, ends, desc })), payments: pay.mode(), packLadder: await require('./packs').publicLadder(), credits: await require('./packs').publicCredits() }; }
app.get('/api/catalog', h(() => publicCatalog()));
// The home page's data (also put into the page itself when it is served): catalog, live promo, packs, affiliate tiers, switches
app.get('/api/landing', h(() => require('./landing').data(publicCatalog)));
// The home page's community section: { invite, socials } (server/community.js, cached 10 minutes; also put into the home page itself)
app.get('/api/community', h(async (req, res) => { const d = await require('./community').data(); res.set('Cache-Control', 'public, max-age=600'); return d; }));
// The live offer for the bar at the top of the checkout (the same promo the home page and the dashboard show)
app.get('/api/promo', h(async () => ({ promo: require('./landing').livePromo(await core.catalog()) })));
// Live chat: Intercom when it is on (its Messenger loads only when the visitor clicks Chat With Us), otherwise Crisp
app.get('/api/public-config', h(async (req) => { const m = await pay.refreshMode(); const ic = await require('./intercom').messenger(); const crisp = ic ? null : await I.cfg('crisp'); const ph = await I.cfg('posthog'); const ss = await I.cfg('sumsub');
  const kv2 = await db.all("SELECT k, v FROM kv WHERE k IN ('settings.flags','settings.maint')"); const g = (k) => (kv2.find((r) => r.k === k) || {}).v || {};
  return { announcements: await require('./announce').banners(req.user || null), flags: g('settings.flags'), maint: g('settings.maint').on ? g('settings.maint').msg : '', card: m.card, stripePk: m.stripePk || '', backup: m.backup || '', stripeBackup: m.backup === 'stripe', crypto: m.crypto, live: m.live, tokenizationKey: m.tokenizationKey || '', gatewayUrl: m.gatewayUrl || '', crisp: crisp ? crisp.websiteId : '', crispUser: crisp ? require('./crisp').identity(req.user) : null, intercom: ic ? { appId: ic.appId, apiBase: ic.apiBase, signedIn: !!(req.user && ic.secure) } : null, support: await require('./support').publicInfo(), posthog: ph ? { key: ph.projectKey, host: ph.host } : null, sumsub: !!ss }; }));
app.get('/api/me', h(async (req) => (req.user ? { ...(req.query.bought ? { bought: !!(await db.one('SELECT 1 FROM accounts WHERE user_id=$1 AND comp IS NULL LIMIT 1', [req.user.id])) } : {}), user: { email: req.user.email, first: req.user.first, last: req.user.last, role: req.user.role, verified: req.user.verified, country: req.user.country } } : { user: null })));
app.post('/api/auth/signup', limit(8, 60000), h((req, res) => auth.signup(req, res)));
app.post('/api/auth/login', limit(10, 60000), h((req, res) => auth.login(req, res)));
app.post('/api/auth/mfa', limit(10, 60000), h((req, res) => auth.mfaLogin(req, res)));
// Continue with Google (server/google.js): the button shows only once Google Sign-In is turned on in Settings > Services
app.get('/api/auth/providers', h(async () => ({ google: await require('./google').on() })));
app.get('/api/auth/google/start', limit(20, 60000), (req, res, next) => require('./google').start(req, res).catch(next));
app.get('/api/auth/google/callback', limit(20, 60000), (req, res, next) => require('./google').callback(req, res).catch(next));
app.get('/api/auth/google/pending', h((req) => require('./google').pending(req)));
app.post('/api/auth/google/finish', limit(8, 60000), h((req, res) => require('./google').finish(req, res)));
// Link Discord (server/discord.js) from Settings › Profile: start sends the trader to Discord with a state tied to this session; Discord
// sends them back to the callback on app.<base> (the address registered in the Developer Portal), which links and returns to Settings
app.get('/api/discord/start', limit(20, 60000), (req, res, next) => require('./discord').start(req, res).catch(next));
app.get('/api/discord/callback', limit(20, 60000), (req, res, next) => require('./discord').callback(req, res).catch(next));
const needStaffUser = (req, res, next) => (req.user && auth.STAFF.includes(req.user.role) ? next() : res.status(403).json({ error: 'Staff only' }));
app.get('/api/auth/mfa/setup', needStaffUser, h((req) => require('./mfa').setup(req.user, req.sess)));
app.post('/api/auth/mfa/enable', needStaffUser, limit(10, 60000), h((req) => require('./mfa').enable(req.user, req.sess, req.body.code, req.body.password)));
// Trader Two-Step Login (Settings > Security): optional, the same authenticator codes and backup codes as staff
app.get('/api/auth/2fa/setup', auth.needUser, h((req) => require('./mfa').setup(req.user, req.sess)));
app.post('/api/auth/2fa/enable', auth.needUser, limit(10, 60000), h((req) => require('./mfa').enable(req.user, req.sess, req.body.code, req.body.password)));
app.post('/api/auth/2fa/disable', auth.needUser, limit(10, 60000), h((req) => require('./mfa').turnOff(req.user, req.body.password, req.body.code)));
app.post('/api/auth/2fa/backup', auth.needUser, limit(10, 60000), h((req) => require('./mfa').regen(req.user, req.body.code)));
// Hides the "You used a backup code. N left." notice for this login
app.post('/api/auth/2fa/notice', auth.needUser, h(async (req) => { await db.q('UPDATE sessions SET bknote=false WHERE token=$1', [req.sess]); return { ok: true }; }));
// Ticket attachments (server/files.js): the file is the whole request body, its name in X-File-Name
const FILES = require('./files');
const upRaw = express.raw({ type: () => true, limit: FILES.MAX + 1 });
app.post('/api/uploads', auth.needUser, limit(30, 60000), (req, res, next) => upRaw(req, res, (err) => (err ? res.status(err.status === 413 || err.type === 'entity.too.large' ? 413 : 400).json({ error: err.status === 413 || err.type === 'entity.too.large' ? 'That file is larger than 5 MB. Make it smaller and try again.' : 'That upload did not arrive. Try again.' }) : next())), h((req) => FILES.upload(req.user, req.body, req.get('x-file-name'))));
app.post('/api/uploads/:key/remove', auth.needUser, h((req) => FILES.remove(req.user, req.params.key)));
app.get('/api/files/:key', (req, res, next) => FILES.serve(req, res).catch(next));
// Trader videos and their covers for the website's video wall (server/videos.js); hidden ones only for staff
app.get('/v/trader/:file', (req, res, next) => require('./videos').serve(req, res).catch(next));
app.post('/api/auth/logout', h((req, res) => auth.logout(req, res)));
app.post('/api/auth/forgot', limit(5, 60000), h((req) => auth.forgot(req)));
app.post('/api/auth/reset', limit(10, 60000), h((req, res) => auth.resetPassword(req, res)));
app.post('/api/auth/reset/check', limit(20, 60000), h((req) => auth.resetCheck(req)));
app.post('/api/auth/verify', limit(10, 60000), h((req) => auth.verifyEmail(req)));
app.post('/api/auth/resend', auth.needUser, limit(4, 60000), h((req) => auth.resendVerify(req)));
app.post('/api/auth/email', auth.needUser, limit(4, 60000), h((req) => auth.changeEmail(req)));
// The trader's own unused codes that work at checkout, for the one-tap chips under the code field (nothing when logged out or rewards are off)
app.get('/api/checkout/codes', h(async (req) => ({ codes: req.user ? (await trader.myCodes(req.user.id, await flagOn('rewards'))).filter((c) => c.co && !c.used).map((c) => ({ code: c.code, label: c.label, kind: c.kind, pct: c.pct, size: c.kind === 'free_eval' ? c.size || 25000 : undefined, plan: c.plan || undefined, evalOnly: c.ev || undefined })) : [] })));
app.post('/api/cart/price', limit(60, 60000), h(async (req) => { const out = await core.priceCart(req.body.items, { promo: req.body.promo, coupon: req.body.coupon, userId: req.user && req.user.id, ref: req.user ? null : await auth.refOf(auth.parseCookies(req.headers.cookie).fs_ref) });
  // the same limits the order is checked against (blocked countries, caps), so checkout can say why before payment
  if (req.user) { try { await pay.checkLimits(req.user, out.items); } catch (e) { if (!e.status || e.status >= 500) throw e; out.blocked = e.message; } }
  // free packs earned by this cart: one summary line for every checkout step (display only; orders keep their own lines)
  { const fl = await require('./packs').ladderLine(out.items, out.total).catch(() => null); if (fl) out.lines = out.lines.concat([fl]); }
  return out; }));
// What one account of each plan and size costs with the code (or sale, or referral) that applies now: the Evaluation Type and Account
// Size choices at checkout show it, priced by core.priceCart itself so the shown price is the one charged. Reward cards are left out
// (noCard: they come off the whole cart, shown in the summary). A size the code can't apply to, or that can't be bought, is null.
// a request that carries a code also counts against /api/cart/price's limit, so quoting adds no extra code guesses
app.post('/api/cart/quote', limit(30, 60000), (req, res, next) => (req.body && typeof req.body.promo === 'string' && req.body.promo.trim() ? limit(60, 60000, '/api/cart/price')(req, res, next) : next()), h(async (req) => {
  const opts = (Array.isArray(req.body && req.body.items) ? req.body.items : []).slice(0, 12).filter((x) => x && typeof x === 'object' && typeof x.plan === 'string' && Number(x.size) > 0);
  const promo = req.body && typeof req.body.promo === 'string' && req.body.promo.trim() ? req.body.promo.trim().slice(0, 64) : undefined;
  const ctx = { promo, noCard: true, userId: req.user && req.user.id, ref: req.user ? null : await auth.refOf(auth.parseCookies(req.headers.cookie).fs_ref) };
  const quotes = []; for (const o of opts) { let total = null; try { const pr = await core.priceCart([{ plan: o.plan, size: Number(o.size), qty: 1, addons: [] }], ctx); total = pr.applied && pr.applied.coupon ? null : pr.total; } catch (e) { if (!e.status || e.status >= 500) throw e; } quotes.push({ plan: o.plan, size: Number(o.size), total }); }
  return { quotes }; }));

// Sky Data Connector (server/finconn.js): Intercom's Fin reads one trader's own account summary, read only. Called by Intercom's
// servers with a bearer token, never with a session, so it sits before the trader router (which would ask for a sign-in).
// Every method is answered here: anything but GET gets 405.
app.all(require('./finconn').PATH, (req, res) => require('./finconn').route(req, res));
// Sky actions (server/finconn.js): a few low-risk tasks Sky does for the signed-in trader (POST only, each switched on by an admin)
app.all(require('./finconn').ACT_PATH + '/:name', (req, res) => require('./finconn').actRoute(req, res));

// ---------- trader ----------
const T = express.Router(); T.use((req, res, next) => (req.path.startsWith('/admin/') ? next('router') : auth.needUser(req, res, next)));
// A suspended trader can sign in, read their dashboard and talk to support, but cannot buy, get paid or redeem
T.use((req, res, next) => { if (req.method !== 'POST' || !req.user || req.user.status !== 'suspended') return next(); if (/^\/(tickets|privacy-request|privacy\/export|articles|notifications|settings|password|profile|kyc|tax|sessions|journal|courses)/.test(req.path)) return next(); return res.status(403).json({ error: 'Your account is suspended. Contact support for details.' }); });
const traderByUser = (req) => (req.user && req.user.id ? 'u:' + req.user.id + ':' : null);
T.get('/trader/live', limit(120, 60000, 'trader-live', traderByUser), h(async (req, res) => { res.set('Cache-Control', 'no-store'); return trader.live(req.user); }));
// per-account Analytics page and its CSV export (server/analytics.js): the trader's own accounts only
T.get('/trader/accounts/:id/analytics', limit(60, 60000, 'analytics', traderByUser), h(async (req, res) => { res.set('Cache-Control', 'no-store'); return require('./analytics').view(req.user, req.params.id); }));
T.get('/trader/accounts/:id/analytics.csv', limit(20, 60000, 'analytics-csv', traderByUser), async (req, res) => { try { const f = await require('./analytics').csv(req.user, req.params.id, req.query.what, req.query.range); res.set('Cache-Control', 'no-store'); res.attachment(f.name); res.type('text/csv; charset=utf-8').send(f.body); } catch (e) { if (!e.status) console.error('analytics csv', e.message); res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not make the file' }); } });
T.get('/trader/boot', h(async (req, res) => { res.set('Cache-Control', 'no-store'); const host = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/^https?:\/\//, ''); return trader.boot(req.user, req.sess, host); }));
const maintOn = async () => { const r = await db.one("SELECT v FROM kv WHERE k='settings.maint'"); return r && r.v.on ? r.v.msg : ''; };
// Settings > Maintenance Mode says staff can still use the site: a staff session that passed two-step login skips the purchase stop
// (so they can test checkout; payments.maintGuard logs it). Traders get the maintenance message.
const maintStop = async (req) => { const m = await maintOn(); if (m && !auth.staffOk(req.user)) bad(m, 503); };
// Feature switches from Settings: off means hidden in the dashboard and refused here
const flagOn = async (k) => ((((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {})[k]) !== false;
const needFlag = (k, msg) => async (req, res, next) => { try { if (await flagOn(k)) return next(); res.status(403).json({ error: msg }); } catch (e) { next(e); } };
T.post('/agreements/accept', h(async (req) => require('./legal').accept(req.user, Array.isArray(req.body.keys) ? req.body.keys : null)));
// Card testing (server/guard.js): limits on making and paying orders and on pack buys, counted in the database per address, trader
// and order, and the decline caps checked before a card is charged
const G = require('./guard');
T.post(['/orders', '/orders/reset', '/orders/activation', '/orders/credits'], G.limit('order'));
T.post('/orders/:code/pay', G.limit('pay'), G.payGate);
T.post('/packs/buy', G.limit('packs'));
T.post(['/orders', '/orders/reset', '/orders/activation', '/orders/credits', '/packs/buy', '/packs/tradeup', '/payouts', '/accounts/:id/agreement'], (req, res, next) => require('./legal').guard(req, res, next));
// Packs and credits (switched by settings.flags.packs)
const PK = require('./packs');
T.get('/packs', h(async (req) => { const d = await PK.traderData(req.user.id); if (!d) bad('Packs are switched off right now.', 403); return d; }));
T.get('/packs/history', h((req) => PK.history(req.user.id, req.query.before)));
T.post('/packs/buy', limit(30, 60000), h((req) => PK.buy(req.user, clean(req.body.pack, 30))));
T.post('/packs/open', limit(30, 60000), h((req) => PK.openOwned(req.user, req.body.id)));
T.post('/packs/:id/reveal', limit(60, 60000), h((req) => PK.reveal(req.user, { pack: req.params.id })));
T.post('/cards/:id/reveal', limit(120, 60000), h((req) => PK.reveal(req.user, { card: req.params.id })));
T.post('/cards/:id/use', limit(20, 60000), h((req) => PK.useCard(req.user, req.params.id, req.body || {})));
// launch (server/packs_launch.js): trade-up, equip a status item, set progress
T.post('/packs/tradeup', limit(20, 60000), h((req) => require('./packs_launch').tradeUp(req.user, req.body || {})));
T.post('/cards/:id/equip', limit(60, 60000), h(async (req) => { await PK.need(); return require('./packs_launch').equip(req.user, req.params.id, (req.body || {}).on !== false); }));
T.get('/packs/sets', h(async (req) => { await PK.need(); const cfg = await PK.config(); return { sets: await require('./packs_launch').setProgress(req.user.id, cfg), status: await require('./packs_launch').statusOf(req.user.id, cfg) }; }));
T.post('/orders/credits', h(async (req) => { await maintStop(req); if (await auth.blockedReq(req, req.user.email)) bad('This purchase could not be completed. Contact support.', 403); return PK.createCreditsOrder(req.user, req.body || {}); }));
T.post('/orders', h(async (req) => { await maintStop(req); if (await auth.blockedReq(req, req.user.email)) bad('This purchase could not be completed. Contact support.', 403); { const sw = ((await db.one("SELECT v FROM kv WHERE k='store.risk.switches'")) || {}).v || {}; if (sw.sales) bad('New purchases are paused for a short time. Try again soon.', 503); } return pay.createOrder(req.user, req.body); }));
T.post('/orders/reset', h((req) => pay.createResetOrder(req.user, req.body)));
T.post('/orders/reset/price', h((req) => pay.quoteReset(req.user, req.body)));
T.post('/orders/:code/code', limit(20, 60000), h((req) => pay.applyCode(req.user, req.params.code, req.body)));
T.post('/orders/activation', h((req) => pay.createActivationOrder(req.user, req.body)));
T.get('/orders/:code', h((req) => pay.getOrder(req.user, req.params.code, req.query.session_id)));
// An order made before its email or network was put on the Blocklist cannot be paid either (the same check as making an order)
T.post('/orders/:code/pay', h(async (req) => { if (await auth.blockedReq(req, req.user.email)) bad('This purchase could not be completed. Contact support.', 403); return pay.payOrder(req.user, req.params.code, req.body, { ip: req.ip }); }));
T.get('/orders/:code/receipt', async (req, res) => { try { res.type('html').send(await pay.receipt(req.user, req.params.code)); } catch (e) { res.status(404).send('Not found'); } });
T.post('/accounts/:id/agreement', h(async (req) => { const r = await core.signAgreement(req.user.id, req.params.id); if (r.activation) { const o = await pay.createActivationOrder(req.user, { account: req.params.id }); return { checkout: '/checkout/payment?order=' + o.code }; } return r; }));
T.post('/payouts', limit(10, 60000, 'payouts'), h(async (req) => { const sw = ((await db.one("SELECT v FROM kv WHERE k='store.risk.switches'")) || {}).v || {}; if (sw.payouts) bad('Payout requests are paused for a short time. Try again later.', 503); const out = await core.requestPayout(req.user.id, clean(req.body.account, 40), req.body.amount, parseInt(req.body.method, 10), { code: clean(req.body.code, 20) }); await require('./riskscan').onRequest(out.code, req.user.id); return out; }));
// The trader cancels their own payout request while it is still waiting for review (core.cancelPayout checks owner and status)
T.post('/payouts/:code/cancel', limit(10, 60000, 'paycancel'), h((req) => core.cancelPayout(req.user.id, clean(req.params.code, 30))));
T.post('/payout-methods', h(async (req) => {
  const rail = req.body.rail; if (!['Rise', 'USDC'].includes(rail)) bad('Choose Rise or a USDC wallet as the payout method type.'); if (rail === 'USDC' && !(await flagOn('cryptoPayouts'))) bad('USDC payouts are switched off right now. Pick another method.'); const railsOff = ((await db.one("SELECT v FROM kv WHERE k='store.finance.rails'")) || {}).v || {}; if (railsOff[rail.toLowerCase()] === false) bad(rail + ' payouts are not offered right now. Pick another method.'); const raw = clean(req.body.label, 120); if (!raw) bad(rail === 'USDC' ? 'Enter your wallet address.' : 'Enter the email of your Rise account.');
  // Each type takes one kind of detail: Rise pays to the email of the trader's Rise account, USDC to a wallet address
  if (rail === 'USDC' && !/^0x[a-fA-F0-9]{40}$/.test(raw)) bad(emailOk(raw) ? 'That is an email. Choose Rise to be paid through your Rise account.' : 'Enter a full wallet address that starts with 0x.');
  if (rail === 'Rise' && !emailOk(raw)) bad(/^0x[a-fA-F0-9]+$/.test(raw) ? 'That is a wallet address. Choose USDC Wallet for a wallet address.' : 'Enter the email of your Rise account.');
  const label = rail === 'USDC' ? `USDC · Wallet ${raw.slice(0, 6)}…${raw.slice(-4)}` : `Rise · ${raw.toLowerCase().replace(/^(.{1,2})[^@]*@/, '$1•••@')}`;
  const norm = raw.toLowerCase();
  if (await db.one('SELECT 1 FROM payout_methods WHERE user_id=$1 AND dest_hash=$2', [req.user.id, I.mac(rail + ':' + norm)])) bad('You already added this payout method.');
  const n = (await db.one('SELECT count(*)::int n FROM payout_methods WHERE user_id=$1', [req.user.id])).n; if (n >= 5) bad('You can keep up to 5 payout methods. Remove one you no longer use first.');
  // The full wallet address or Rise email is stored encrypted for Finance; traders and other staff only see the masked label. The keyed hash finds one destination saved by several traders.
  // The owner confirms it (mfa.methodReauth): the Two-Step for Payouts code, or the password (a fresh sign-in for Google-only accounts)
  const how = await require('./mfa').methodReauth(req.user, req.sess, req.body);
  // The safety wait follows Finance > Settings (core.methodHoldHours: 48 hours, or none if an admin switched it off)
  const waitH = await core.methodHoldHours();
  await db.q("INSERT INTO payout_methods(user_id,rail,label,is_default,unlock_at,dest,dest_hash) VALUES($1,$2,$3,$4, now() + ($7 || ' hours')::interval,$5,$6)", [req.user.id, rail, label, n === 0, I.enc(rail === 'USDC' ? raw : norm), I.mac(rail + ':' + norm), String(waitH)]);
  await core.notify(null, req.user.id, 'New payout method added', `${label}. ${waitH ? `It can be used in ${waitH} hours.` : 'It can be used now.'} If this wasn't you, contact support now.`, 'settings?tab=pay');
  await core.audit(req.user.id, 'payout.method.add', req.user.tid, { label, waitHours: waitH, confirmedBy: how });
  // A Rise invite went out: the bell, and the Set Up Rise email (risesetup) with the masked Rise address it went to
  if (rail === 'Rise') { const r = await flows.riseInvite(req.user, norm); if (r === 'invited') { await core.notify(null, req.user.id, 'Check your email for a Rise invite', 'Finish Rise onboarding so we can send your payouts.', 'settings?tab=pay'); require('./mail').t('risesetup', req.user.id, { rise_email: label.replace(/^Rise · /, ''), url: require('./auth').BASE() + '/app#settings?tab=pay' }); } }
}));
// Only the trader's own methods: an id that is not a number is refused, an id that is not theirs is not found (and changes nothing)
const ownMethod = async (req) => { if (!/^\d{1,9}$/.test(String(req.params.id))) bad('Unknown payout method'); const m = await db.one('SELECT * FROM payout_methods WHERE id=$1 AND user_id=$2', [+req.params.id, req.user.id]); if (!m) bad('Payout method not found', 404); return m; };
T.post('/payout-methods/:id/default', h(async (req) => { const m = await ownMethod(req); await db.q('UPDATE payout_methods SET is_default=(id=$2) WHERE user_id=$1', [req.user.id, m.id]); }));
// Remove a method. Not while a payout is on its way to it. If it was the default, the oldest one left becomes the default.
// Adding the same details again later starts a new safety hold (core.methodHoldHours), so removing never shortens the safety check.
T.post('/payout-methods/:id/remove', h(async (req) => { const m = await ownMethod(req);
  if (await db.one('SELECT 1 FROM payouts WHERE user_id=$1 AND method=$2 AND status = ANY($3) LIMIT 1', [req.user.id, m.label, core.OPEN_PAY])) bad('A payout is on its way to this method. You can remove it once that payout is finished.');
  await db.q('DELETE FROM payout_methods WHERE id=$1 AND user_id=$2', [m.id, req.user.id]);
  if (m.is_default) await db.q('UPDATE payout_methods SET is_default=true WHERE id=(SELECT id FROM payout_methods WHERE user_id=$1 ORDER BY created_at, id LIMIT 1)', [req.user.id]);
  await core.notify(null, req.user.id, 'Payout method removed', `${m.label}. If this wasn't you, change your password and contact support now.`, 'settings?tab=pay');
  await core.audit(req.user.id, 'payout.method.remove', req.user.tid, { label: m.label });
}));
T.post('/notifications/read', h(async (req) => { if (req.body.all) await db.q('UPDATE notifications SET read=true WHERE user_id=$1', [req.user.id]); else await db.q('UPDATE notifications SET read=true WHERE user_id=$1 AND id=$2', [req.user.id, +req.body.id]); }));
// Ticket ids are whole numbers; anything else is not a ticket
T.use('/tickets/:id', (req, res, next) => (/^\d{1,9}$/.test(req.params.id) ? next() : res.status(404).json({ error: 'Ticket not found' })));
T.post('/tickets', limit(5, 10 * 60000), h(async (req) => { // each new ticket sends an email and a staff alert
  if (req.body.subject != null && typeof req.body.subject !== 'string') bad('Add a subject.');
  if (req.body.body != null && typeof req.body.body !== 'string') bad('Add a few details so we can help.');
  return require('./support').openTicket(req.user, { subject: req.body.subject, body: req.body.body, category: req.body.category, files: FILES.fileIds(req.body) });
}));
T.post('/tickets/:id/reply', limit(10, 60000, 'tkt-reply'), h(async (req) => {
  const t = await db.one('SELECT * FROM tickets WHERE id=$1 AND user_id=$2', [+req.params.id, req.user.id]); if (!t) bad('Ticket not found', 404);
  const body = typeof req.body.body === 'string' ? clean(req.body.body, 5000) : ''; const nf = Array.isArray(req.body.files) ? req.body.files.length : 0; if (!body && !nf) bad('Write a reply first.');
  await db.tx(async (c) => { const m = await c.one('INSERT INTO ticket_msgs(ticket_id,author_id,body) VALUES($1,$2,$3) RETURNING id', [t.id, req.user.id, body]); await FILES.attach(c, req.user, t.id, m.id, FILES.fileIds(req.body)); });
  await db.q("UPDATE tickets SET status='open', updated_at=now() WHERE id=$1", [t.id]);
  await require('./support').onTraderMessage(t.id, body);
}));
T.post('/tickets/:id/rate', h(async (req) => {
  const t = await db.one('SELECT * FROM tickets WHERE id=$1 AND user_id=$2', [+req.params.id, req.user.id]); if (!t) bad('Ticket not found', 404);
  if (t.status !== 'solved') bad('You can rate a ticket once it is solved.');
  const good = !!req.body.good; await db.q('UPDATE tickets SET rating=$2, rated_at=now() WHERE id=$1', [t.id, good ? 'good' : 'bad']);
  if (!good) { await db.q('INSERT INTO ticket_msgs(ticket_id,author_id,body) VALUES($1,$2,$3)', [t.id, req.user.id, clean(req.body.body, 2000) || 'This is not solved yet.']); await db.q("UPDATE tickets SET status='open', updated_at=now() WHERE id=$1", [t.id]); }
  return { reopened: !good };
}));
// Privacy requests: a support ticket plus an entry in the Users board's Privacy Requests queue (answer within 30 days).
// The ticket goes through the same steps as any new ticket (assignee, urgent words, after-hours reply, staff alert), and the trader
// gets one acknowledgement: the deletion email for a deletion, the "we got your message" email for the others, plus a bell entry.
const DR_KIND = {
  delete: { type: 'Delete My Account', subj: 'Close My Account', body: 'Please close my FundedSky account and delete my personal data.', bell: 'We got your request to delete your account. We finish it within 30 days.' },
  marketing: { type: 'Stop Marketing', subj: 'Stop Marketing Emails', body: 'Please stop all marketing emails.', bell: 'Marketing emails are off. Account emails, like receipts and security alerts, still reach you.' },
  export: { type: 'Copy of My Data', subj: 'Data Export Request', body: 'Please send me a copy of my data.', bell: 'We got your request for a copy of your data. We send it within 30 days.' }
};
T.post('/privacy-request', h(async (req) => {
  const SUP = require('./support'); const K = DR_KIND[req.body.type === 'delete' ? 'delete' : req.body.type === 'marketing' ? 'marketing' : 'export'];
  if (K.type === 'Copy of My Data' && await require('./dataexport').readyFor(req.user.id)) bad('Your data export is ready. Download it in Settings › Privacy.');
  // The queue is one kv list: it is locked while the request is checked and added, so a double click cannot add two
  const out = await db.tx(async (c) => {
    await c.q("INSERT INTO kv(k,v) VALUES('store.users.datareq','[]'::jsonb) ON CONFLICT (k) DO NOTHING");
    const all = ((await c.one("SELECT v FROM kv WHERE k='store.users.datareq' FOR UPDATE")) || {}).v || [];
    if (all.some((x) => x.uid === req.user.id && x.type === K.type && x.st !== 'done')) bad('You already asked for this. We will email you within 30 days of your request.');
    const t = await c.one("INSERT INTO tickets(user_id,subject,category,channel) VALUES($1,$2,'Account Changes','Web') RETURNING id", [req.user.id, K.subj]);
    await c.q('INSERT INTO ticket_msgs(ticket_id,author_id,body) VALUES($1,$2,$3)', [t.id, req.user.id, K.body]);
    const id = 'DR-' + String(1000 + all.length + 1); all.unshift({ id, uid: req.user.id, type: K.type, at: new Date().toISOString(), st: 'open', note: '', ticket: t.id });
    await c.q("UPDATE kv SET v=$1, updated_at=now() WHERE k='store.users.datareq'", [JSON.stringify(all)]);
    if (K.type === 'Stop Marketing') await c.q('UPDATE users SET settings = settings || $2::jsonb WHERE id=$1', [req.user.id, JSON.stringify({ nMkt: false, nNews: false })]);
    return { id, ticket: t.id };
  });
  const r = await SUP.onTraderMessage(out.ticket, K.body, { isNew: true });
  const url = require('./auth').BASE() + '/app#support?tkt=' + out.ticket;
  if (K.type === 'Delete My Account') require('./mail').t('delreq', req.user.id, { url });
  else require('./mail').t('ticket', req.user.id, { ticket: out.ticket, subject: K.subj, reply_time: K.bell, url });
  await core.notify(null, req.user.id, K.subj, K.bell, 'support?tkt=' + out.ticket);
  I.alert('ticket', `:lock: New privacy request ${out.id} (#${out.ticket}${r.urgent ? ', urgent' : ''}): ${K.type}`);
  await core.audit(req.user.id, 'privacy.request', out.id, { type: K.type, ticket: out.ticket });
  return out;
}));
// Data export download (server/dataexport.js): Download mints a one-time token, then the file is fetched with it (POST body) while signed in
T.post('/privacy/export/link', limit(10, 60000, 'dexp-link'), h((req) => require('./dataexport').link(req.user)));
T.post('/privacy/export/download', limit(10, 60000, 'dexp-dl'), async (req, res) => { try { await require('./dataexport').download(req, res); } catch (e) { console.error('data export download', e.message); if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Try again in a minute.' }); } });
// Help Center (server/helpcenter.js): views and Yes/No votes by Intercom article id (an old built-in title still counts)
T.post('/articles/stat', limit(120, 60000), h(async (req) => { await require('./support').articleStat(req.body.id != null ? { id: req.body.id } : req.body.t, req.body.kind, req.user.id); }));
// One Help Center article, sanitized when it was copied from Intercom; and body-text search over the copy. Never calls Intercom.
T.get('/help/article/:id', h(async (req, res) => { if (!/^\d{1,20}$/.test(req.params.id)) bad('Article not found', 404); const a = await require('./helpcenter').article(req.params.id); if (!a) bad('Article not found', 404); res.set('Cache-Control', 'private, max-age=300'); return a; }));
T.get('/help/search', limit(60, 60000, 'help-search'), h(async (req) => ({ ids: await require('./helpcenter').search(clean(String(req.query.q || ''), 120)) })));
// Discord: unlink (takes the community roles off) and Share My Wins on Discord (server/discord.js)
T.post('/discord/unlink', limit(10, 60000, 'dc-unlink'), h((req) => require('./discord').unlink(req.user)));
T.post('/discord/share', limit(30, 60000, 'dc-share'), h((req) => require('./discord').setShare(req.user, (req.body || {}).on)));
// Discord plugin actions for the signed-in trader (server/dc_*.js traderActions, e.g. alert switches): one route, each action's own method
// A suspended trader can read (GET) them but not change anything, whatever the method (server/discord.js xGuard)
T.use('/discord/x', (req, res, next) => require('./discord').xGuard(req, res, next));
T.all('/discord/x/:mod/:act', limit(60, 60000, 'dc-x'), h(async (req) => { const a = require('./discord').action('trader', req.params.mod, req.params.act); if (!a) bad('There is no such Discord action.', 404);
  if (req.method !== a.method || (a.method === 'GET' && !a.readOnly)) bad(`Send this as ${a.method}.`, 405); return a.run(req.user, a.method === 'GET' ? req.query : (req.body || {}), req); }));
const SETTING_KEYS = ['nEmail', 'nSms', 'nPush', 'nNews', 'nMkt', 'nComp', 'mfaPay', 'certFull', 'hideBr']; // certFull: full name on certificates (Settings › Privacy); hideBr: Hide Breached Accounts (Accounts page, on unless false)
// each switch is true or false (the strings "true" and "false" too); anything else is refused, so "false" can never be saved as on
const onOff = (v) => (v === true || v === false ? v : /^(true|false)$/i.test(String(v)) && typeof v === 'string' ? v.toLowerCase() === 'true' : null);
// The trader's own switches and phone number go in the audit log (their profile log) when they change: which switch, old and new;
// the phone only by its last 4 digits ('none' when removed)
const phoneLog = (req, to) => { const last4 = (v) => (v ? '•••' + String(v).replace(/\D/g, '').slice(-4) : 'none'); return to !== (req.user.phone || '') ? core.audit(req.user.id, 'trader.phone', req.user.tid, { from: last4(req.user.phone), to: last4(to) }) : null; };
T.post('/settings', h(async (req) => { const o = {}; for (const k of SETTING_KEYS) if (k in req.body) { const v = onOff(req.body[k]); if (v === null) bad('Each setting must be on or off (true or false).'); o[k] = v; }
  // Two-Step for Payouts can only be switched off with a code (mfa.payCode), or a stolen session could switch it off and then ask for a payout
  if (o.mfaPay === false) await require('./mfa').payCode(req.user.id, req.body.code, 'turn off Two-Step for Payouts');
  await db.q('UPDATE users SET settings = settings || $2 WHERE id=$1', [req.user.id, JSON.stringify(o)]);
  const was = req.user.settings || {}; const ch = Object.keys(o).filter((k) => o[k] !== (was[k] === undefined ? undefined : !!was[k])); if (ch.length) await core.audit(req.user.id, 'trader.settings', req.user.tid, { changes: Object.fromEntries(ch.map((k) => [k, { from: was[k] === undefined ? null : !!was[k], to: o[k] }])) }); }));
// an empty phone number removes it (it is optional); anything typed must be a valid number for the picked country
T.post('/profile', h(async (req) => { if (!String(req.body.phone == null ? '' : req.body.phone).trim()) { await db.q("UPDATE users SET phone='' WHERE id=$1", [req.user.id]); await phoneLog(req, ''); return { ok: true, phone: '' }; } const ph = require('./phone').parse(req.body.phoneIso, req.body.phone); if (ph.err) bad(ph.err); await db.q("UPDATE users SET phone=$2, settings=COALESCE(settings,'{}'::jsonb)||jsonb_build_object('phoneIso',$3::text) WHERE id=$1", [req.user.id, ph.phone, ph.iso]); await phoneLog(req, ph.phone); return { ok: true, phone: ph.phone }; }));
T.post('/password', limit(10, 60000, 'pw'), h((req) => auth.changePassword(req)));
// The id is the hash shown in the sessions list (util.sessId), never part of the token itself
T.post('/sessions/:id/revoke', h(async (req) => { const p = String(req.params.id || ''); if (!/^[a-f0-9]{16}$/.test(p)) bad('Unknown session'); const { sessId } = require('./util');
  const hit = (await db.all('SELECT token FROM sessions WHERE user_id=$1 AND token<>$2', [req.user.id, req.sess])).filter((s) => sessId(s.token) === p);
  for (const s of hit) await db.q('DELETE FROM sessions WHERE user_id=$1 AND token=$2', [req.user.id, s.token]); }));
T.post('/sessions/revoke-all', h(async (req) => { await db.q('DELETE FROM sessions WHERE user_id=$1 AND token<>$2', [req.user.id, req.sess]); }));
T.post('/journal/note', h(async (req) => {
  const day = typeof req.body.day === 'string' ? req.body.day.trim() : ''; if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) bad('Pick a day first.');
  // a real calendar day (no Feb 30), not in the future and not older than two years
  const dt = new Date(day + 'T12:00:00Z'); if (isNaN(dt) || dt.toISOString().slice(0, 10) !== day) bad('That is not a real date.');
  if (day > require('./util').tradeDate()) bad('You can only add notes for days up to today.');
  if (dt.getTime() < Date.now() - 731 * 86400000) bad('Notes can be added for the last two years.');
  // everything is checked before anything is saved, so a refused request changes nothing
  if (req.body.text != null && typeof req.body.text !== 'string') bad('The note must be text.'); const text = clean(req.body.text, 2000);
  // day review: an optional mood and tags saved next to the note
  const rev = req.body.mood !== undefined || req.body.tags !== undefined; let mood = ''; let tags = [];
  if (rev) {
    const MOODS = ['rough', 'okay', 'great']; const TAGS = ['plan', 'over', 'revenge', 'patient', 'tired'];
    mood = MOODS.includes(req.body.mood) ? req.body.mood : ''; if (req.body.mood && !mood) bad('Pick Rough, Okay or Great.');
    if (req.body.tags != null && !Array.isArray(req.body.tags)) bad('Tags must be a list.'); tags = Array.isArray(req.body.tags) ? TAGS.filter((t) => req.body.tags.includes(t)) : [];
  }
  // one statement for the note and the review; an empty note or an empty review is removed instead of kept as a blank entry
  await db.q(`UPDATE users SET settings = jsonb_set(jsonb_set(COALESCE(settings,'{}'::jsonb), '{notes}', (COALESCE(settings->'notes','{}'::jsonb) - $2::text) || CASE WHEN $3::text = '' THEN '{}'::jsonb ELSE jsonb_build_object($2::text, $3::text) END),
    '{reviews}', CASE WHEN NOT $6::boolean THEN COALESCE(settings->'reviews','{}'::jsonb) ELSE (COALESCE(settings->'reviews','{}'::jsonb) - $2::text) || CASE WHEN $4::text = '' AND $5::jsonb = '[]'::jsonb THEN '{}'::jsonb ELSE jsonb_build_object($2::text, jsonb_build_object('m', $4::text, 't', $5::jsonb)) END END) WHERE id=$1`, [req.user.id, day, text, mood, JSON.stringify(tags), rev]);
}));
T.post('/courses/:id/lesson', needFlag('education', 'Courses are switched off right now'), h(async (req) => {
  // Only courses traders can see (published, with lessons). Progress and the 100 credits are settled under a lock on the
  // trader's row, so two requests at once cannot both count. The credits are paid once per trader per course, ever:
  // settings.coursesPaid remembers it, and the ledger has one row per course (unique ref 'course:<id>').
  const c = content.liveCourses(await content.all()).find((x) => x.id === req.params.id); if (!c) bad('Course not found', 404);
  const want = req.body && req.body.lesson != null ? parseInt(req.body.lesson, 10) : null;
  // A course with modules: lessons are marked by key, in any order (settings.courseLessons). A draft lesson cannot be marked.
  // settings.courses keeps the count of lessons done, as for older courses. The course is finished when every lesson traders
  // can see is done; a lesson published later makes it unfinished again, but never pays twice.
  const keyed = !!(c.modules && c.modules.length);
  const key = keyed ? (req.body && req.body.key != null ? clean(req.body.key, 60) : want != null && c.lessons[want - 1] ? c.lessons[want - 1].k : '') : '';
  if (keyed && !c.lessons.some((l) => l.k === key)) bad('That lesson is not in this course.', 404);
  const r = await db.tx(async (t) => {
    const u = await t.one('SELECT settings FROM users WHERE id=$1 FOR UPDATE', [req.user.id]); const st = (u && u.settings) || {};
    let prev, done;
    if (keyed) {
      const had = require('./edu').doneKeys(st, c); prev = had.length; if (had.includes(key)) return { done: prev, paid: false };
      const keys = [...new Set([...(((st.courseLessons || {})[c.id]) || []).filter((k) => typeof k === 'string'), key])].slice(-200); done = prev + 1;
      await t.q("UPDATE users SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{courseLessons}', COALESCE(settings->'courseLessons','{}'::jsonb) || jsonb_build_object($2::text, $3::jsonb)) WHERE id=$1", [req.user.id, c.id, JSON.stringify(keys)]);
    } else {
      prev = Math.max(0, Math.min(c.l, parseInt((st.courses || {})[c.id], 10) || 0));
      // The page says which lesson it is marking, so a repeated click or a retry does not skip ahead
      if (want != null && want !== prev + 1) return { done: prev, paid: false };
      done = Math.min(c.l, prev + 1);
    }
    const pay = done >= c.l && prev < c.l && !(st.coursesPaid || {})[c.id];
    await t.q("UPDATE users SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{courses}', COALESCE(settings->'courses','{}'::jsonb) || jsonb_build_object($2::text, $3::int)) WHERE id=$1", [req.user.id, c.id, done]);
    let paid = false;
    if (pay) {
      await t.q("UPDATE users SET settings = jsonb_set(settings, '{coursesPaid}', COALESCE(settings->'coursesPaid','{}'::jsonb) || jsonb_build_object($2::text, true)) WHERE id=$1", [req.user.id, c.id]);
      const row = await t.one("INSERT INTO points_log(user_id,label,delta,kind,ref) VALUES($1,$2,100,'earned',$3) ON CONFLICT (user_id, ref) WHERE ref LIKE 'course:%' DO NOTHING RETURNING id", [req.user.id, clean('Finished ' + c.n, 160), 'course:' + c.id]);
      if (row) { await t.q('UPDATE users SET points=points+100 WHERE id=$1', [req.user.id]); paid = true; }
    }
    return { done, paid };
  });
  // the credits are already paid and recorded in the ledger: a failed audit write must not show the trader an error
  if (r.paid) await core.audit(req.user.id, 'course.finished', c.id, { course: c.n, lessons: c.l, credits: 100 }).catch((e) => console.error('course.finished audit failed', e.message));
  return r;
}));
T.post('/rewards/:id/redeem', needFlag('rewards', 'Rewards are switched off right now'), h(async (req) => {
  // what a reward gives comes from the reward itself (type and value in the catalog); one with no usable effect is not in this list
  const r = (await content.rewards()).find((x) => x.id === req.params.id); if (!r) bad('Reward not found', 404);
  const b = req.body || {}; const uid = req.user.id; let ship = null;
  // affordability first, so a trader short of credits hears that (not "Pick a size."); it is checked again under the row lock below
  const have = await db.one('SELECT points FROM users WHERE id=$1', [uid]); if (!have || have.points < r.pts) bad('You need more credits for this reward.');
  if (r.type === 'merch') { const need = (k, n, lab) => { const v = clean(b[k], n); if (!v) bad('Add ' + lab); return v; }; if (!['S', 'M', 'L', 'XL', 'XXL'].includes(b.size)) bad('Pick a size.');
    ship = { size: b.size, name: need('name', 80, 'the name for the parcel'), line1: need('line1', 120, 'your street address'), line2: clean(b.line2, 120), city: need('city', 80, 'your city'), region: clean(b.region, 80), postal: need('postal', 20, 'your postal code'), country: need('country', 60, 'your country') }; }
  return db.tx(async (c) => {
    const u = await c.one('SELECT points FROM users WHERE id=$1 FOR UPDATE', [uid]); if (u.points < r.pts) bad('You need more credits for this reward.');
    let ref = ''; let out = {}; let cost = r.pts;
    if (r.type === 'split') { // a split boost goes on a funded account the trader picks, for its next payout
      const a = await c.one("SELECT * FROM accounts WHERE id=$1 AND user_id=$2 AND kind='funded' AND phase='active' FOR UPDATE", [clean(b.account, 40), uid]); if (!a) bad('Pick one of your funded accounts.');
      // priced by the account's size (server/rewardprice.js): a size with no price cannot take it; checked before anything is spent
      const k = '$' + Number(a.size) / 1000 + 'K'; cost = (r.bySize || {})[String(Number(a.size))];
      if (!(cost > 0)) bad(`${r.n} isn't available for ${k} accounts. Your credits were not spent.`);
      if (u.points < cost) bad(`${r.n} on a ${k} account costs ${cost.toLocaleString('en-US')} credits. You have ${u.points.toLocaleString('en-US')}.`);
      // A payout already open on the account was quoted at the split it had then, and paying it clears the boost (core.reviewPayout):
      // a boost redeemed now would be lost. Checked under the account lock that requestPayout also takes, so the two cannot cross.
      if (await c.one('SELECT 1 FROM payouts WHERE account_id=$1 AND status = ANY($2) LIMIT 1', [a.id, core.OPEN_PAY])) bad(`${a.id} has a payout in progress. Redeem the split boost once that payout is sent or returned to your balance.`);
      const rcat = await core.catalog(); const now = require('./rules').rulesFor(rcat, a).split; if (now >= r.value) bad(`${a.id} already pays you ${now}% on its next payout.`);
      // SkyX pays at most 90% (rules.perpsFinish caps it), so a reward set above that is refused before any credits are spent
      if (r.value > 90 && await require('./perpsw').isPerps(a, rcat, c)) bad(`${r.n} is above the 90% highest split on SkyX accounts, so it can't go on ${a.id}. Your credits were not spent.`);
      await c.q('UPDATE accounts SET perks=$2 WHERE id=$1', [a.id, JSON.stringify(Object.assign({}, a.perks || {}, { splitOnce: r.value }))]);
      await core.notify(c, uid, `${r.value}% split on your next payout`, `Your next payout from ${a.id} is paid at a ${r.value}% split.`, 'account?acct=' + a.id); ref = 'acct:' + a.id; out = { account: a.id, split: r.value };
    } else if (r.type === 'free_reset' && require('./catalog').isPerpsCatalog(await core.catalog())) { bad('SkyX accounts cannot be reset, so this reward is no longer available. Your credits were not spent.');
    } else if (r.type === 'merch') { // merchandise: a support ticket the trader can see, with the size and where to ship
      const t = await c.one('INSERT INTO tickets(user_id,subject,category,channel) VALUES($1,$2,$3,$4) RETURNING id', [uid, `Reward: ${r.n} (size ${ship.size})`, 'Account Changes', 'Web']);
      await c.q('INSERT INTO ticket_msgs(ticket_id,author_id,body) VALUES($1,$2,$3)', [t.id, uid, `I redeemed ${r.n} for ${r.pts.toLocaleString('en-US')} credits.\nSize: ${ship.size}\nShip to: ${[ship.name, ship.line1, ship.line2, [ship.city, ship.region, ship.postal].filter(Boolean).join(', '), ship.country].filter(Boolean).join('\n')}`]);
      await core.notify(c, uid, `We are getting your ${r.n} ready`, `Follow it in support ticket #${t.id}. We reply there with tracking.`, 'support'); ref = 'ticket:' + t.id; out = { ticket: t.id };
    } else {
      let code; do { code = 'FS-' + r.id.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) + '-' + require('crypto').randomBytes(3).toString('hex').toUpperCase(); } while (await c.one('SELECT 1 FROM coupons WHERE code=$1', [code]));
      // a discount code carries its dollar cap (core.priceCart cardTake reads meta.maxOff)
      const meta = Object.assign({ reward: r.id }, r.type === 'free_eval' ? { size: r.value, plan: r.plan || 'classic' } : {}, r.type === 'discount' && r.maxOff >= 1 ? { maxOff: r.maxOff } : {}, r.resets ? { resets: true } : {});
      await c.q("INSERT INTO coupons(code,user_id,pct,label,kind,source,meta,size) VALUES($1,$2,$3,$4,$5,'reward',$6,$7)", [code, uid, r.type === 'discount' ? r.value : 0, 'Reward: ' + r.n, r.type, JSON.stringify(meta), r.type === 'free_eval' ? r.value : null]); ref = code; out = { code };
    }
    await c.q("INSERT INTO points_log(user_id,label,delta,kind,ref) VALUES($1,$2,$3,'redeem',$4)", [uid, 'Redeemed ' + r.n, -cost, r.id + '|' + ref]);
    await c.q('UPDATE users SET points=points-$2 WHERE id=$1', [uid, cost]);
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [uid, 'reward.redeem', req.user.tid, Object.assign({ reward: r.id, name: r.n, type: r.type, credits: cost, ref }, r.type === 'discount' ? { maxOff: r.maxOff } : {})]);
    return Object.assign({ type: r.type, name: r.n }, out);
  });
}));
// Credits History, a page at a time (the first page and the all-time totals come with the dashboard data)
T.get('/points', h(async (req) => trader.pointsPage(req.user.id, req.query.page)));
T.post('/competitions/:id/join', h(async (req) => { const fl = ((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {}; if (fl.competitions === false) bad('Competitions are not open right now.', 403); const acct = await require('./comps').join(clean(req.params.id, 30), req.user.id); return { account: acct }; }));
// Certificates: found by their public ID in server/certs.js
const findCert = (id) => require('./certs').find(id);
// Sharing a certificate earns 50 credits, at most once a week
T.post('/certs/:id/share', h(async (req) => {
  const c = await findCert(req.params.id); if (!c || c.user !== req.user.id) bad('Certificate not found', 404);
  const rev = ((await db.one("SELECT v FROM kv WHERE k='store.rewards.revoked'")) || {}).v || []; if (rev.includes(c.key)) bad('This certificate is no longer valid.');
  await require('./certs').markShared(c.key); // the trader chose to share it: its plain ID keeps working too (server/certs.js)
  // the weekly check and the credits happen under a lock on the trader's row, so two taps at once pay once
  const paid = await db.tx(async (t) => { await t.one('SELECT id FROM users WHERE id=$1 FOR UPDATE', [req.user.id]);
    if (await t.one("SELECT 1 FROM points_log WHERE user_id=$1 AND label LIKE 'Shared certificate%' AND created_at > now() - interval '7 days'", [req.user.id])) return false;
    await core.points(t, req.user.id, 50, 'Shared certificate ' + c.key); return true; });
  return { url: require('./auth').BASE() + '/cert/' + c.id, points: paid ? 50 : 0 };
}));
T.post('/kyc/sumsub', h((req) => flows.sumsubToken(req.user)));
T.post('/tax/form', h((req) => flows.taxForm(req.user, req.body || {})));
// Identity details typed in by the trader (used when Sumsub is not connected). Staff review them by hand.
const ID_TYPES = ['Passport', "Driver's License", 'National ID Card'];
T.post('/kyc', h(async (req) => {
  const b = req.body || {}; if (req.user.kyc_status === 'verified') bad('Your identity is already verified. Nothing more to send.');
  if (req.user.kyc_status === 'submitted') bad('Your details are in review. Contact support if something needs to change.');
  const name = clean(b.name, 120); if (name.length < 3 || !/\s/.test(name)) bad('Enter your full legal name, first and last, as it is on your ID.');
  const dob = clean(b.dob, 12); const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob); const dd = dm && new Date(Date.UTC(+dm[1], +dm[2] - 1, +dm[3]));
  if (!dd || dd.getUTCMonth() !== +dm[2] - 1 || dd.getUTCDate() !== +dm[3]) bad('Enter your date of birth.');
  const now = new Date(); const age = now.getUTCFullYear() - +dm[1] - ((now.getUTCMonth() + 1) * 100 + now.getUTCDate() < +dm[2] * 100 + +dm[3] ? 1 : 0);
  if (dd > now) bad('Your date of birth cannot be in the future.'); if (age < 18) bad('You must be 18 or older to trade with FundedSky.'); if (age > 120) bad('Check the year of your date of birth.');
  const crow = require('./phone').DIAL.find((x) => x[0].toLowerCase() === clean(b.country, 60).toLowerCase()); if (!crow) bad('Choose your country of residence from the list.');
  const idType = ID_TYPES.find((x) => x === clean(b.idType, 40)); if (!idType) bad('Choose your ID type.');
  const idn = clean(b.idNumber, 40).replace(/[\s-]/g, ''); if (!/^[A-Za-z0-9]{5,20}$/.test(idn) || !/\d/.test(idn)) bad('Enter the ID number exactly as it is on the document (5 to 20 letters and numbers).');
  const k = { name, dob, country: crow[0], idType, idLast4: idn.slice(-4), at: new Date().toISOString() };
  const sent = await db.one("UPDATE users SET kyc=$2, kyc_status='submitted' WHERE id=$1 AND kyc_status NOT IN ('verified','submitted') RETURNING id", [req.user.id, k]);
  // logged without the ID number or date of birth (the profile shows those only with a reason)
  if (sent) await core.audit(req.user.id, 'kyc.submit', req.user.tid, { via: 'form', idType, country: crow[0] });
}));
T.post('/affiliate/apply', needFlag('affiliates', 'The affiliate program is not taking applications right now'), h((req) => require('./affiliates').apply(req.user, req.body || {}, core)));
// Marketing board (server/mk_track.js): the tracking beacon and /api/admin/mk. Here, because the trader router below signs in
// every /api path and the /api/admin router answers every /api/admin path.
require('./mk_track').mount(app, { h, limit });
// SkyX (trade.<base>): markets, prices, the live stream and the Practice account's orders (server/trade/api.js)
require('./trade/api').mount(app, { h, limit });
// SkyX News and Economic Calendar tabs (server/trade/feedsapi.js)
require('./trade/feedsapi').mount(app, { h, limit });
// Web analytics (server/wa_track.js): the cookieless beacon /api/wa/e, the 404 hook and /api/admin/wa. Here for the same reason.
require('./wa_track').mount(app, { h });
// Intercom Messenger Security: a short-lived JWT naming the signed-in user (server/intercom.js). Behind needUser; never cached.
T.get('/support/intercom-jwt', h(async (req, res) => { res.set('Cache-Control', 'no-store'); return require('./intercom').jwt(req.user); }));
app.use('/api', T);

// ---------- back office ----------
// Read-only API keys made in Settings: they can download the CSV exports
app.use('/api/admin/export', async (req, res, next) => { const m = /^Bearer (fsk_[A-Za-z0-9]+)$/.exec(req.headers.authorization || ''); if (!m || req.method !== 'GET') return next();
  // One statement finds the key and stamps its last use on that entry only, so a revoke saved at the same moment is never undone,
  // and a key revoked a moment ago no longer matches (revoked holds a date once set)
  try { const hsh = require('crypto').createHash('sha256').update(m[1]).digest('hex');
    // Team > Security > Allowed Networks covers keys too: with "only from allowed networks" on, a key works only from those networks (checked first, so a refused call never stamps its last use)
    { const { sec, nets } = await auth.staffPolicy(req); if (sec.ipOnly && nets.length && !nets.some((x) => auth.ipIn(req.ip, x))) return res.status(403).json({ error: 'This API key only works from your company network. Ask an admin to add this network in Team, Security, Allowed Networks.' }); }
    const k = await db.one(`UPDATE kv SET v = (SELECT jsonb_agg(CASE WHEN e->>'hash' = $1 THEN jsonb_set(e, '{last}', to_jsonb($2::text)) ELSE e END ORDER BY i) FROM jsonb_array_elements(kv.v) WITH ORDINALITY x(e, i))
      WHERE k='store.apikeys' AND jsonb_typeof(v)='array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(kv.v) e WHERE e->>'hash' = $1 AND COALESCE(e->'revoked', 'null'::jsonb) IN ('null'::jsonb, 'false'::jsonb, '""'::jsonb))
      RETURNING (SELECT e->>'name' FROM jsonb_array_elements(v) e WHERE e->>'hash' = $1 LIMIT 1) AS name`, [hsh, new Date().toISOString()]);
    if (!k) return res.status(401).json({ error: 'Unknown API key' }); req.user = { id: 0, role: 'finance', first: 'API key', last: k.name || '', email: '' }; next(); } catch (e) { next(e); } });
// a coarse cap on back-office changes per address (reads are not limited)
app.use('/api/admin', (req, res, next) => (req.method === 'GET' ? next() : limit(240, 60000, 'admin-write')(req, res, next)));
// SkyX control board API (/api/admin/trade): its own staff check, refuses API keys
require('./trade/adminapi').mount(app, { h });
app.use('/api/admin', (req, res, next) => (req.user && req.user.id === 0 ? next() : auth.needStaff(req, res, next)), admin.router(h));

// ---------- pages ----------
const DIST = path.join(__dirname, '..', 'web', 'dist');
// Built pages are read once (again when the file changes) and sent with res.send, so server/seo.js can set their tags
const HTMLC = {};
function distHtml(f) { const fp = path.join(DIST, f); const st = fs.statSync(fp); const c = HTMLC[f]; if (c && c.m === st.mtimeMs) return c.h; const h = fs.readFileSync(fp, 'utf8'); HTMLC[f] = { m: st.mtimeMs, h }; return h; }
const sendDist = (res, f) => res.type('html').send(distHtml(f));
const page = (f) => (req, res) => sendDist(res, f);
// Page handlers that wait on the database: a failure goes to the error page at the end of this file instead of stopping the server
const safe = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch(next);
// next= is the path the routes know (/app/journal, /checkout/payment), so it works from whichever subdomain the sign-in happens on
const needPage = (staff) => (req, res, next) => { if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.url)); if (staff && !auth.STAFF.includes(req.user.role)) return res.redirect('/app'); if (staff && req.user.netBlocked) return res.status(403).send(blockedPage(req)); if (staff && !auth.staffOk(req.user)) return res.redirect('/admin-2fa?next=' + encodeURIComponent(req.url)); next(); };
app.get('/admin-2fa', (req, res) => { if (!req.user) return res.redirect('/login?next=/admin'); if (!auth.STAFF.includes(req.user.role)) return res.redirect('/app'); if (auth.staffOk(req.user)) return res.redirect('/admin'); if (req.user.netBlocked && req.user.mfa_on && req.user.sess_mfa) return res.status(403).send(blockedPage(req)); res.setHeader('Vary', 'Cookie'); if (!/(?:^|;\s*)fs_theme=light/.test(req.headers.cookie || '')) return res.sendFile(path.join(__dirname, 'mfa-setup.html')); res.type('html').send(MFA_LIGHT || (MFA_LIGHT = require('../scripts/lighten').lighten(require('fs').readFileSync(path.join(__dirname, 'mfa-setup.html'), 'utf8')))); });
let MFA_LIGHT = null; // light-theme copy of the two-step setup page, made once
// Staff outside Team > Security > Allowed Networks: say why instead of showing the two-step login page
function blockedPage(req) { const hd = fs.readFileSync(path.join(__dirname, 'mfa-setup.html'), 'utf8'); const ip = String(req.ip || '').replace(/^::ffff:/, '').replace(/[^0-9a-fA-F:.]/g, '');
  return hd.slice(0, hd.indexOf('<body>')).replace(/<title>[^<]*<\/title>/, '<title>Network Not Allowed · FundedSky</title>') + `<body><main class="card"><h1>This Network Is Not Allowed</h1><p>The back office only opens from your company network or VPN. You are connecting from <b>${ip || 'an unknown address'}</b>.</p><p>Connect to the office network or VPN and refresh, or ask an admin to add this address in Team, Security, Allowed Networks.</p><p class="foot"><a href="/logout?next=/login">Log Out</a></p></main></body></html>`; }
// Files whose address changes when they change (?v=build, or named by their content under /lp2) are kept by browsers for a year
app.use('/static', express.static(path.join(DIST, 'static'), { maxAge: '1h', setHeaders: (res, fp) => { const q = (res.req && res.req.query) || {}; if (q.v || /[\\/]lp2[\\/][0-9a-f]{32}\.\w+$/.test(fp)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); } }));
// Visitor counting for Analytics: one count per browser per day on public pages, with the traffic source (first touch kept in fs_src, only after the visitor accepted analytics).
const VPAGES = new Set(['/', '/checkout', '/checkout/payment', '/signup', '/login', '/terms', '/privacy', '/refund-policy', '/rules', '/status', '/blog']);
function srcOf(req) {
  const q = req.query || {}; const ref = String(req.get('referer') || ''); let host = ''; try { host = ref ? new URL(ref).hostname.replace(/^www\./, '') : ''; } catch (e) { /* bad referer */ }
  const us = String(q.utm_source || '').toLowerCase(), um = String(q.utm_medium || '').toLowerCase();
  if (q.ref) return 'aff'; if (um === 'email' || us === 'email') return 'email'; if (q.gclid || q.msclkid || ['cpc', 'ppc', 'paid', 'paidsearch'].includes(um)) return 'paid';
  const h = us || host; if (!h || (req.get('host') && host === req.get('host').split(':')[0])) return 'direct';
  if (/google|bing|duckduckgo|yahoo|ecosia|brave/.test(h)) return 'organic'; if (/youtube|youtu\.be/.test(h)) return 'youtube'; if (/discord/.test(h)) return 'discord';
  if (/facebook|instagram|t\.co|twitter|x\.com|tiktok|reddit|linkedin|threads|fb/.test(h)) return 'social'; if (/mail|newsletter/.test(h)) return 'email'; return 'direct';
}
app.use((req, res, next) => {
  if (req.method !== 'GET' || !VPAGES.has(req.path)) return next();
  if (!/bot|crawl|spider|preview|headless/i.test(req.get('user-agent') || '')) db.q('INSERT INTO pageviews(day,path,n) VALUES((now() AT TIME ZONE \'America/New_York\')::date,$1,1) ON CONFLICT (day,path) DO UPDATE SET n=pageviews.n+1', [req.path]).catch(() => {});
  try {
    const ck = auth.parseCookies(req.headers.cookie); const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); const src = srcOf(req); const camp = String(req.query.utm_campaign || '').slice(0, 60).replace(/[^\w .-]/g, '');
    // Attribution cookies are optional: set only after the visitor accepted analytics (fs_consent=a1) and sends no Global Privacy Control.
    // A visit is counted once per entry for everyone: not when the referer is our own site or one of its subdomains, and with consent
    // not again the same day (fs_vd). Without consent nothing is stored.
    const ok = ck.fs_consent === 'a1' && String(req.get('sec-gpc') || '').trim() !== '1'; const bot = /bot|crawl|spider|preview|headless/i.test(req.get('user-agent') || '');
    let rh = ''; try { const rf = String(req.get('referer') || ''); rh = rf ? new URL(rf).hostname.toLowerCase() : ''; } catch (e) { /* bad referer */ }
    const bd = require('./hosts').BASE(); const internal = !!rh && !!bd && (rh === bd || rh.endsWith('.' + bd));
    const set = []; if (ok && !internal && !ck.fs_src) set.push(`fs_src=${encodeURIComponent(JSON.stringify({ s: src, c: camp, at: day }))}; Path=/; Max-Age=${90 * 86400}; SameSite=Lax`);
    if (ok && src !== 'direct') set.push(`fs_lsrc=${encodeURIComponent(JSON.stringify({ s: src, c: camp, at: day }))}; Path=/; Max-Age=${30 * 86400}; SameSite=Lax`);
    const entry = !internal && (!ok || ck.fs_vd !== day);
    if (ok && !bot && ck.fs_vd !== day) set.push(`fs_vd=${day}; Path=/; Max-Age=${2 * 86400}; SameSite=Lax`);
    if (entry && !bot) {
      const dev = /mobile|iphone|android/i.test(req.get('user-agent') || '') ? 'phone' : 'desktop'; const country = String(req.get('cf-ipcountry') || req.get('x-vercel-ip-country') || req.get('x-country-code') || '').slice(0, 2).toUpperCase();
      db.q('INSERT INTO visits(day,src,camp,country,dev,n) VALUES($1,$2,$3,$4,$5,1) ON CONFLICT (day,src,camp,country,dev) DO UPDATE SET n=visits.n+1', [day, src, camp, country, dev]).catch(() => {});
    }
    if (set.length) res.append('Set-Cookie', set);
  } catch (e) { /* never block a page for counting */ }
  next();
});
app.get('/', safe(async (req, res) => {
  // Link previews (X, Facebook, WhatsApp, Telegram, Slack…) open a shared referral link to draw its card: they get the home page and
  // its preview tags, and are not counted as clicks for the affiliate or given the referral cookie
  if (req.query.ref && /bot|crawl|spider|preview|facebookexternalhit|facebot|whatsapp|telegram|slack|discord|linkedin|embedly|skype|headless/i.test(req.get('user-agent') || '')) { /* fall through to the home page */ }
  else if (req.query.ref) {
    const code = clean(req.query.ref, 40); res.append('Set-Cookie', `fs_ref=${encodeURIComponent(code)}; Path=/; Max-Age=${30 * 86400}; SameSite=Lax`);
    const d = new Date().toISOString().slice(0, 10);
    // Clicks are counted under the code in capital letters, and never for the owner opening their own link
    const own = req.user && (String(req.user.ref_code || '').toUpperCase() === code.toUpperCase() || await require('./affiliates').list().then((L) => L.some((x) => x.user === req.user.id && require('./affiliates').up(x.code) === code.toUpperCase())).catch(() => false));
    if (/^[A-Za-z0-9_-]{2,40}$/.test(code) && !own) await db.q("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object($2::text, 1)) ON CONFLICT (k) DO UPDATE SET v = kv.v || jsonb_build_object($2::text, COALESCE((kv.v->>$2)::int,0)+1), updated_at=now()", ['refclicks.' + code.toUpperCase(), d]).catch(() => {});
    return res.redirect(req.user ? '/app' : '/signup?ref=' + encodeURIComponent(code));
  }
  await require('./landing').page(req, res, publicCatalog, req.user || null);
}));
// The Packs page: what is in each pack, the odds, the free packs with multi-account orders and the cards (Back Office › Packs).
// It goes away with the packs switch, like everything else about packs.
// Public competitions page (switched off with the competitions flag, like /leaderboard)
app.get('/competitions', safe(async (req, res) => { const fl = ((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {}; if (fl.competitions === false) return res.redirect('/'); await require('./landing').page(req, res, publicCatalog, req.user || null, 'competitions.html'); }));
app.get('/affiliates', safe(async (req, res) => { const fl = ((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {}; if (fl.affiliates === false) return res.redirect('/'); await require('./landing').page(req, res, publicCatalog, req.user || null, 'affiliates.html'); }));
app.get('/packs', safe(async (req, res) => { if (!(await require('./packs').enabled())) return res.redirect('/'); const L = require('./landing'); res.locals.seoDesc = L.packsDesc((await L.data(publicCatalog)).packs); await L.page(req, res, publicCatalog, req.user || null, 'packs.html'); }));
// Blog (server/blog.js): the list at /blog (?page=, ?sort=oldest), a category at /blog/category/<slug>, an article at /blog/<slug>.
// The page is the site's own design (blog.html, post.html); the posts ride in window.__LP.blog. A draft opens only for signed-in staff,
// as a preview that search engines never index. An unknown article, category or page is a 404.
const blogNotFound = (res) => res.status(404).set('X-Robots-Tag', 'noindex').sendFile(path.join(DIST, '404.html'), (e) => e && !res.headersSent && res.status(404).send('Not found'));
const blogList = safe(async (req, res) => {
  const BL = require('./blog'); const sort = req.query.sort === 'oldest' ? 'oldest' : 'newest';
  const d = await BL.indexData({ cat: req.params.cat || null, page: req.query.page == null ? 1 : String(req.query.page), sort }); if (!d) return blogNotFound(res);
  const base = req.params.cat ? d.cat.href : '/blog'; const def = require('./seo').meta('/blog') || {};
  const nth = d.page > 1 ? ` (Page ${d.page})` : '';
  res.locals.seo = d.cat ? { path: base, title: `${d.cat.name} Articles${nth} | FundedSky Blog`, desc: `FundedSky articles on ${d.cat.name.toLowerCase()}: practical guides for perpetual futures traders working toward a funded account.`, index: d.cat.n > 0 && sort === 'newest' }
    : { path: base, title: d.page > 1 ? `FundedSky Blog${nth}` : def.title, desc: def.desc, index: d.has && sort === 'newest' && def.index !== false };
  // page 2 and on are their own address (?page=2); the sort order is not, so the oldest-first list is left out of search results
  if (d.page > 1) res.locals.seo.path = base + '?page=' + d.page;
  await require('./landing').page(req, res, publicCatalog, req.user || null, 'blog.html', { blog: d }, BL.noscript(d));
});
app.get('/blog', blogList);
app.get('/blog/category/:cat', blogList);
// Branded covers (server/blogcover.js): /blog/cover/<slug>.svg for the pages, .png for share cards. Published posts only (a draft's
// for signed-in staff, never cached). The ?v= in the address changes with the title or category, so that address is cached for a year.
app.get('/blog/cover/:file', safe(async (req, res) => {
  const m = /^([a-z0-9-]{1,80})\.(svg|png)$/.exec(req.params.file); const BL = require('./blog'); const BC = require('./blogcover');
  const p = m && await BL.coverPost(m[1], auth.staffOk(req.user)); if (!p) return res.status(404).set('Cache-Control', 'no-store').type('text/plain').send('Not found');
  const v = BC.version(p);
  res.set({ 'Content-Type': m[2] === 'svg' ? 'image/svg+xml; charset=utf-8' : 'image/png', ETag: '"' + v + '-' + m[2] + '"', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    'Cache-Control': p.draft ? 'private, no-store' : req.query.v === v ? 'public, max-age=31536000, immutable' : 'public, max-age=300' });
  if (p.draft) res.set('Vary', 'Cookie');
  res.send(BC.get(p, m[2]));
}));
app.get('/blog/:slug', safe(async (req, res) => {
  const BL = require('./blog'); const staff = auth.staffOk(req.user);
  const d = await BL.postData(req.params.slug, staff); if (!d) return blogNotFound(res);
  // share image: the post's photo, or its branded cover as a PNG on the main domain
  const p = d.post; const sh = p.share || {}; const img = !sh.url ? '' : sh.url.startsWith('/') ? require('./seo').urlOf(req, sh.url) : sh.url;
  res.locals.seo = { path: p.href, title: p.seoTitle || `${p.title} | FundedSky Blog`, desc: p.seoDesc || p.summary, index: !d.draft, type: 'article', image: img || undefined, imageW: sh.w, imageH: sh.h, imageAlt: p.title,
    ld: [{ '@type': 'BlogPosting', headline: p.title.slice(0, 110), description: p.seoDesc || p.summary, image: img || undefined, datePublished: p.iso, dateModified: p.updatedIso, articleSection: p.cat, author: p.author === BL.AUTHOR ? { '@id': '#org' } : { '@type': 'Person', name: p.author }, publisher: { '@id': '#org' }, mainEntityOfPage: { '@id': '#page' } }] };
  // a draft preview is never kept by a browser or a cache (landing.page sets this as its final Cache-Control)
  if (d.draft) res.locals.noStore = true;
  const { share, ...pub } = p;
  await require('./landing').page(req, res, publicCatalog, req.user || null, 'post.html', { blog: Object.assign({}, d, { post: pub }) }, BL.noscript(d));
}));
const themed = (f) => (req, res) => { const lt = /(?:^|;\s*)fs_theme=light/.test(req.headers.cookie || ''); const ff = typeof f === 'function' ? f(req) : f; res.setHeader('Vary', 'Cookie'); res.setHeader('Cache-Control', 'private, no-cache'); sendDist(res, lt ? ff.replace('.html', '-light.html') : ff); };
app.get('/checkout', themed('checkout.html'));
app.get('/checkout/payment', themed((req) => (req.user ? 'payment-member.html' : 'payment.html')));
app.get('/checkout/confirmed', themed('confirmed.html'));
// buying credits needs packs on and the credits shop on (Back Office › Packs › Launch Rules); otherwise the rewards store, where credits are spent
app.get('/checkout/credits', needPage(false), safe(async (req, res, next) => { const PK = require('./packs'); if (!(await PK.enabled())) return res.redirect('/app'); if (!(await PK.config()).rules.shop) return res.redirect('/app/rewards'); themed('credits.html')(req, res, next); }));
// Someone already logged in never sees Log In or Sign Up: they go where the link was taking them (a page on this site only),
// or to their dashboard. To use another account they log out first (/logout).
const signedInTo = (req) => { const n = require('./google').safeNext(req.query.next); return (n && !/^\/(login|signup)(\b|\/|\?|$)/.test(n) ? n : '') || (auth.STAFF.includes(req.user.role) && req.query.admin ? '/admin' : '/app'); };
app.get('/login', (req, res, next) => (req.user && !req.query.mfa ? res.redirect(signedInTo(req)) : next()), themed('login.html'));
app.get('/signup', (req, res, next) => (req.user ? res.redirect(signedInTo(req)) : next()), themed('signup.html'));
// Policy pages: the text published in Content > Website Pages, otherwise the built-in summary (the FAQ has a built-in one too, in server/policy.js)
const PO = require('./policy'); PO.coInfo();
const editable = (slug) => safe(async (req, res) => {
  const pg = ((await db.one("SELECT v FROM kv WHERE k='content.pages'").catch(() => null)) || {}).v || {}; const p = pg[slug]; res.setHeader('Vary', 'Cookie');
  // the full legal documents (server/legal) are shown unless staff published their own text for that page after them
  const LD = require('./legaldocs'); const isDoc = LD.DOCS.some((x) => x[0] === slug);
  const pubAt = p && p.at ? new Date(p.at) : null; const staffNewer = !isDoc || (pubAt && !isNaN(pubAt) && pubAt > new Date(LD.EFFECTIVE + 'T23:59:59-05:00'));
  if (isDoc && !(p && p.status === 'Published' && p.txt && staffNewer)) return res.send(await LD.render(slug, req));
  if (p && p.status === 'Published' && p.txt) { const d = p.at && new Date(p.at); return res.send(PO.page({ req, chat: true, title: p.title || slug, note: d && !isNaN(d) ? 'Last updated ' + PO.esc(d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })) : '', body: PO.fromText(p.txt) })); }
  const bi = PO.builtIn(slug, (await require('./mail').company()).support);
  if (bi) return res.send(PO.page(Object.assign({ req, chat: true }, bi)));
  res.status(404).set('X-Robots-Tag', 'noindex').sendFile(path.join(DIST, '404.html'), (e) => e && !res.headersSent && res.status(404).send('Not found'));
});
// Unsubscribe from marketing emails (signed link in every marketing email). Opening the link (GET) only checks it and shows a
// Confirm Unsubscribe button, because mail scanners open every link in an email; the button POSTs back to the same address.
// A POST unsubscribes: the button (confirm=1) gets the result page, the RFC 8058 one-click POST from a mail provider gets no page.
async function unsub(req, res) {
  const uid = /^\d{1,9}$/.test(String(req.query.u || '')) ? parseInt(req.query.u, 10) : 0; const sid = /^\d{1,9}$/.test(String(req.query.s || '')) ? parseInt(req.query.s, 10) : 0; const t = String(req.query.t || '');
  const ML = require('./maillist'); const post = req.method === 'POST';
  const ok = uid ? await require('./mail').unsubCheck(uid, t) : sid ? await ML.unsubCheck(sid, t) : false;
  if (ok && post && uid) { await db.q('UPDATE users SET settings = settings || $2::jsonb WHERE id=$1', [uid, JSON.stringify({ nMkt: false })]); const u = await db.one('SELECT email FROM users WHERE id=$1', [uid]); if (u) await ML.unsubscribe(u.email); }
  else if (ok && post && sid) { await ML.init(); const n = await db.one('SELECT email FROM newsletter WHERE id=$1', [sid]); if (n) { await ML.unsubscribe(n.email); await db.q("UPDATE users SET settings = settings || '{\"nMkt\":false}'::jsonb WHERE lower(email)=$1", [n.email]); } }
  if (post && !(req.body && req.body.confirm === '1')) return res.status(ok ? 200 : 400).end();
  const ask = ok && !post; const act = '/unsubscribe?' + (uid ? 'u=' + uid : 's=' + sid) + '&t=' + encodeURIComponent(t);
  const h1 = !ok ? 'This Link Is Not Valid.' : ask ? 'Unsubscribe From Offers?' : 'You Are Unsubscribed.';
  const p1 = !ok ? 'Open the latest email from us and use its link, or change your emails in Settings.' : ask ? 'You will stop getting offers and sales emails from FundedSky. Receipts, payout updates and security emails still come, because they are about your account.' : 'You will not get offers or sales emails any more. Receipts, payout updates and security emails still come, because they are about your account.';
  const form = ask ? `<form method="post" action="${PO.esc(act)}"><input type="hidden" name="confirm" value="1"><button type="submit" class="b">Confirm Unsubscribe</button></form>` : '';
  res.setHeader('Vary', 'Cookie'); res.setHeader('Cache-Control', 'no-store');
  res.status(ok ? 200 : 400).send(`<!doctype html><html lang="en"${PO.light(req) ? ' class="lt"' : ''}><head><meta charset="utf-8">${PO.THEME_JS}<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>FundedSky: Email Preferences</title><style>${PO.VARS}body{margin:0;background:var(--bg);color:var(--hd);font:15px/1.55 "Mona Sans",system-ui,sans-serif}main{max-width:720px;margin:0 auto;padding:56px 24px}${PO.TOP_CSS}.c{max-width:440px;margin:28px 0 0;background:var(--cd);border:1px solid var(--ln);border-radius:12px;padding:32px}h1{margin:0 0 10px;font-size:24px}p{margin:0 0 14px;color:var(--tx)}a{color:var(--lk)}form{margin:20px 0 16px}.b{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:0 22px;border:0;border-radius:6px;background:var(--hd);color:var(--bg);font:600 15px "Mona Sans",system-ui,sans-serif;cursor:pointer}.b:hover{opacity:.88}.b:focus-visible{outline:2px solid var(--lk);outline-offset:2px}@media (max-width:480px){main{padding:32px 16px}.c{padding:24px}.b{width:100%}}</style></head><body><main>${PO.TOP_FOR(req)}<div class="c"><h1>${h1}</h1><p>${p1}</p>${form}<p><a href="/app#settings?tab=notif">Manage All Emails</a></p></div></main></body></html>`);
}
app.get('/unsubscribe', safe(unsub)); app.post('/unsubscribe', express.urlencoded({ extended: false }), safe(unsub));
// Team invite for an existing trader account (auth.staffInviteSend): the link opens a page with an Accept button, so a mail
// scanner that opens links cannot accept for the person. Pressing it gives the role.
// The token leaves the address bar at once (it rides in the form below), so it is not in the history or a shared screenshot
const NO_TOKEN_URL = '<script>try{history.replaceState(null,\'\',location.pathname)}catch(e){}</script>';
app.get('/staff-invite', safe(async (req, res) => { const t = String(req.query.token || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 100); res.setHeader('Cache-Control', 'no-store'); const inv = await auth.staffInvitePeek(t);
  if (!inv) { res.status(400).send(PO.page({ req, title: 'Invitation Not Valid', body: '<p>This invitation link has expired, was already used or was withdrawn. Ask the admin who invited you to send it again.</p>' + NO_TOKEN_URL }).replace('<head>', '<head><meta name="robots" content="noindex">')); return; }
  res.send(PO.page({ req, title: 'Join the FundedSky Team', body: `<p>${inv.by ? PO.esc(inv.by) + ' invited you' : 'You were invited'} to the FundedSky back office with the <b>${PO.esc(inv.role)}</b> role. Press Accept to take it. You will be asked to sign in again and to set up two-step login for the back office.</p><form method="post" action="/staff-invite"><input type="hidden" name="token" value="${PO.esc(t)}"><p><button type="submit" style="font:inherit;font-weight:600;padding:10px 20px;border-radius:8px;cursor:pointer">Accept</button></p></form><p>If you did not expect this, close this page. Nothing changes.</p>${NO_TOKEN_URL}` }).replace('<head>', '<head><meta name="robots" content="noindex">')); }));
app.post('/staff-invite', limit(10, 60000), express.urlencoded({ extended: false }), safe(async (req, res) => { const r = await auth.staffInviteAccept(req.body && req.body.token); res.setHeader('Cache-Control', 'no-store');
  if (!r.err) await core.audit(r.user, 'staff.invite.accept', r.email, { role: r.role, by: r.by });
  res.status(r.err ? 400 : 200).send(PO.page({ req, title: r.err ? 'Invitation Not Valid' : 'Welcome to the Team', body: r.err ? `<p>${PO.esc(r.err)}</p>` : `<p>You now have ${PO.esc(auth.ROLE_NAME[r.role] || r.role)} access. <a href="/login?next=/admin">Log in to the back office</a>.</p>` })); }));
// Public certificate page: the real certificate, proof it is genuine, and ways to share or print it
app.get('/cert/:id', limit(30, 60000, '/cert'), (req, res, next) => require('./certs').page(req, res).catch(next));
app.get('/status', safe(async (req, res) => {
  const e = (x) => String(x || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const inc = (((await db.one("SELECT v FROM kv WHERE k='list.incidents'").catch(() => null)) || {}).v || []).filter((x) => x.pub !== false).slice(0, 10);
  const list = (await require('./integrations').list()).filter((x) => x.enabled);
  const open = inc.filter((x) => x.st !== 'resolved');
  // traders see what a service does, not the vendor's name; services that are not set up yet ('off') are left out, and several payment providers make one row
  const SVC = { tailoredpay: 'Payments', stripe: 'Payments', confirmo: 'Payments', rise: 'Payouts', sumsub: 'Identity Checks', resend: 'Email Delivery' };
  const svc = {}; list.filter((x) => SVC[x.id] && x.status !== 'off').forEach((x) => { const n = SVC[x.id]; svc[n] = svc[n] === 'w' || x.status !== 'live' ? 'w' : 'ok'; });
  // System Health: 3 or more server errors, or any failed background job, in the last 15 minutes make the site rows Degraded
  const errN = ((await db.one("SELECT count(*)::int n FROM error_log WHERE created_at > now() - interval '15 minutes' AND path NOT IN ('startup','unhandledRejection')").catch(() => null)) || {}).n || 0;
  const jobN = ((await db.one("SELECT count(*)::int n FROM jobs_log WHERE ok=false AND created_at > now() - interval '15 minutes'").catch(() => null)) || {}).n || 0;
  const hs = errN >= 3 || jobN > 0 ? 'w' : 'ok';
  // Open incidents from the back office name a service and how bad it is. Traders see the service by what it does, the severity in plain words,
  // and the row of that service (and the pages that depend on it) is marked.
  const SEVW = { Minor: { w: 'Minor Issue', n: 1 }, Major: { w: 'Major Outage', n: 2 }, 'Everything Down': { w: 'Full Outage', n: 3 } };
  const sevOf = (x) => SEVW[x.sev] || SEVW.Minor;
  const pubSvc = (n) => { n = String(n || ''); return /^(Payments|Backup Payments|Crypto)/.test(n) ? 'Payments' : /^Payouts/.test(n) ? 'Payouts' : /^KYC/.test(n) ? 'Identity Checks' : /^Email/.test(n) ? 'Email Delivery' : /^(Website and Checkout|Trader Dashboard)$/.test(n) ? n : /^Simulated Trade Feed/.test(n) ? 'Data Feed' : ''; };
  const STW = { investigating: 'Investigating', watching: 'Watching', resolved: 'Resolved' };
  const stOf = (x) => (x.st === 'resolved' ? 'resolved' : x.st === 'investigating' ? 'investigating' : 'watching');
  const rowMap = new Map([['Website and Checkout', hs], ['Trader Dashboard', hs]].concat(Object.entries(svc)));
  const bump = (n, st) => { const cur = rowMap.get(n) || 'ok'; if (st === 'e' || cur === 'ok') rowMap.set(n, st === 'e' ? 'e' : cur === 'e' ? 'e' : 'w'); };
  open.forEach((x) => { const n = pubSvc(x.service); if (!n) return; if (n === 'Data Feed') return; bump(n, sevOf(x).n >= 2 ? 'e' : 'w'); if (n === 'Payments') bump('Website and Checkout', 'w'); });
  const rows = [...rowMap.entries()];
  const slow = rows.filter((r) => r[1] !== 'ok').map((r) => r[0]);
  const worst = open.reduce((m, x) => Math.max(m, sevOf(x).n), 0);
  const incLine = (x) => (pubSvc(x.service) ? pubSvc(x.service) + ': ' : '') + sevOf(x).w;
  const simFeed = sim.feedOn();
  res.setHeader('Vary', 'Cookie');
  res.send(`<!doctype html><html lang="en"${PO.light(req) ? ' class="lt"' : ''}><head><meta charset="utf-8">${PO.THEME_JS}<meta name="viewport" content="width=device-width,initial-scale=1"><title>FundedSky: System Status</title><meta http-equiv="refresh" content="60"><style>${PO.VARS}:root{--erb:#2A1417}html.lt{--erb:#FBE6E8}${PO.FOOT_CSS}body{margin:0;background:var(--bg);color:var(--tx);font-family:"Mona Sans",system-ui;line-height:1.5}main{max-width:720px;margin:0 auto;padding:56px 24px}h1{color:var(--hd);font-size:28px;margin:28px 0 18px}${PO.TOP_CSS}.bar{padding:14px 18px;border-radius:12px;background:${worst >= 2 ? 'var(--erb)' : open.length || slow.length ? 'var(--wnb)' : 'var(--okb)'};color:${worst >= 2 ? 'var(--er)' : open.length || slow.length ? 'var(--wn)' : 'var(--ok)'};font-weight:600;margin-bottom:22px}.r{display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding:12px 0;border-bottom:1px solid var(--ln)}.ok{color:var(--ok)}.w{color:var(--wn)}.e{color:var(--er)}h2{color:var(--hd);font-size:17px;margin:30px 0 8px}.i{padding:12px 0;border-bottom:1px solid var(--ln)}.i b{color:var(--hd)}.n{color:var(--mu);font-size:13px}a{color:var(--lk)}</style></head><body><main>${PO.TOP_FOR(req)}<h1>System Status</h1><div class="bar">${open.length ? e(incLine(open[0])) + (open.length > 1 ? ' and ' + (open.length - 1) + (open.length === 2 ? ' other incident' : ' other incidents') : '') : slow.length ? e(slow.join(' and ') + (slow.length > 1 ? ' are' : ' is') + ' degraded. Everything else is working.') : 'Everything Is Working'}</div>${rows.map(([n, st]) => `<div class="r"><span>${e(n)}</span><span class="${st}">${st === 'ok' ? 'Normal' : st === 'e' ? 'Major Outage' : 'Degraded'}</span></div>`).join('')}${simFeed ? '<div class="r"><span>Data Feed</span><span class="n">Simulated</span></div>' : ''}<h2>Recent Incidents</h2>${inc.map((x) => `<div class="i"><b>${e(x.t)}</b> <span class="n">· ${STW[stOf(x)]}${x.service && pubSvc(x.service) ? ' · ' + e(incLine(x)) : ''} · ${e(new Date(x.at).toUTCString().slice(0, 22))} UTC</span>${x.body ? `<div>${e(x.body)}</div>` : ''}${(x.upd || []).slice(-1).map((u) => { const t = typeof u === 'string' ? u : u.text; return t && t !== x.t && t !== x.body ? `<div class="n">${e(t)}</div>` : ''; }).join('')}</div>`).join('') || '<p class="n">No incidents reported.</p>'}</main>${PO.footer()}<script src="/static/sitebanner.js" defer></script></body></html>`);
}));
app.get('/terms', editable('terms'));
app.get('/privacy', editable('privacy'));
app.get('/refund-policy', editable('refund-policy'));
app.get('/risk-disclosure', editable('risk-disclosure'));
app.get('/funded-trader-agreement', editable('funded-trader-agreement'));
app.get('/affiliate-terms', editable('affiliate-terms'));
app.get('/cookies', editable('cookies'));
app.get(['/legal', '/cookie-policy'], safe(async (req, res) => { res.setHeader('Vary', 'Cookie'); if (req.path === '/cookie-policy') return res.redirect(301, '/cookies'); res.send(await require('./legaldocs').index(req)); }));
// Rules page: staff-written text if published in Content, otherwise the live rules for every plan and size from the catalog
app.get('/rules', safe(async (req, res, next) => {
  const pg = ((await db.one("SELECT v FROM kv WHERE k='content.pages'").catch(() => null)) || {}).v || {}; if (pg.rules && pg.rules.status === 'Published' && pg.rules.txt) return editable('rules')(req, res, next);
  try { const c = await core.catalog();
    if (require('./catalog').isPerpsCatalog(c)) { const RP = require('./rulespage'); const sup0 = PO.esc((await require('./mail').company()).support); res.setHeader('Vary', 'Cookie');
      return res.send(PO.page({ req, chat: true, wide: true, title: 'Trading Rules', note: `The rules every new account starts with, straight from our live catalog. Your own accounts show their rules in the dashboard. Questions: <a href="mailto:${sup0}">${sup0}</a>`, css: RP.CSS, body: `${PO.RISK_NOTE}${RP.body(c, require('./trade/payquote').normalizeSettings(((await db.one('SELECT v FROM kv WHERE k=$1', [require('./trade/payquote').KV_KEY]).catch(() => null)) || {}).v))}<p class="end" style="margin-top:32px"><a href="/checkout">Choose an Account</a><span> · </span><a href="/terms">Terms of Service</a></p>` })); }
    const RR = require('./rules'); const e = (x) => String(x == null ? '' : x).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch])); const m = (v) => '$' + Number(v || 0).toLocaleString('en-US');
    const RT = require('./ruletable');
    const tables = c.plans.filter((p) => p.active).map((p, pi) => { const t = RT.planTable(c, p.id); if (!t || !t.sizes.length) return '';
      // On a phone the table shows one size at a time, picked with the size buttons (radio inputs, so it works without scripts)
      return `<h2>${e(p.name || p.short)}</h2><p>${e(p.desc || '')}</p><div class="rs">${t.sizes.map((z, i) => `<input type="radio" name="rs${pi}" id="rs${pi}_${i}"${i ? '' : ' checked'}><label for="rs${pi}_${i}">$${z / 1000}K</label>`).join('')}<div class="tw"><table><thead><tr><th></th>${t.sizes.map((z) => `<th>$${z / 1000}K</th>`).join('')}</tr></thead><tbody>${t.rows.map((r) => (r.length === 1 ? `<tr class="g"><th colspan="${t.sizes.length + 1}">${e(r[0])}</th></tr>` : `<tr><th>${e(r[0])}</th>${r.slice(1).map((v) => `<td>${e(v)}</td>`).join('')}</tr>`)).join('')}</tbody></table></div></div>`; }).join('');
    const sup = e((await require('./mail').company()).support); res.setHeader('Vary', 'Cookie');
    res.send(PO.page({ req, chat: true, wide: true, title: 'Trading Rules', note: `The rules every new account starts with, straight from our live catalog. Your own accounts show their rules in the dashboard. Questions: <a href="mailto:${sup}">${sup}</a>`, css: 'h2{font-size:21px;margin:36px 0 4px}.tw{overflow-x:auto;border:1px solid var(--ln);border-radius:10px;margin-top:12px}table{border-collapse:collapse;width:100%;font-size:14px;min-width:560px}th,td{padding:10px 14px;border-bottom:1px solid var(--ln2);text-align:right;white-space:nowrap}tbody th{text-align:left;color:var(--mu);font-weight:500}thead th{color:var(--hd)}tr:last-child th,tr:last-child td{border-bottom:0}tr.g th{color:var(--hd);font-weight:600;padding-top:18px;text-align:left}td{white-space:normal;min-width:120px}.rs>input{position:absolute;opacity:0;pointer-events:none}.rs>label{display:none}@media (max-width:700px){.rs{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}.rs>label{display:block;flex:1;text-align:center;box-sizing:border-box;min-height:44px;padding:10px 0;border:1px solid var(--ln);border-radius:8px;font-size:14px;font-weight:500;color:var(--mu);cursor:pointer}.rs>input:checked+label{color:var(--hd);border-color:var(--lk);box-shadow:inset 0 0 0 1px var(--lk)}.rs>input:focus-visible+label{outline:2px solid var(--lk);outline-offset:2px}.rs .tw{flex:1 0 100%;margin-top:6px;overflow:visible}table,tbody{display:block;min-width:0}thead{display:none}tr{display:flex;gap:14px;border-bottom:1px solid var(--ln2)}tr:last-child{border-bottom:0}th,td{border-bottom:0;display:block;flex:1 1 0;white-space:normal;min-width:0;overflow-wrap:break-word}tbody th{flex:1.4 1 0}' + [1, 2, 3, 4, 5, 6].map((i) => `.rs>input:nth-of-type(${i}):checked~.tw td:not(:nth-child(${i + 1}))`).join(',') + '{display:none}}', body: `${PO.RISK_NOTE}${tables}<p class="end" style="margin-top:32px"><a href="/checkout">Choose an Account</a><span> · </span><a href="/terms">Terms of Service</a></p>` })); } catch (err) { next(err); }
}));
// The FAQ moved to the Help Center (help.fundedsky.com, Intercom), which the dashboard's Support > Help Center also shows
app.get('/faq', (req, res) => res.redirect(301, require('./helpcenter').HOME));
// /help is the address people guess for the Help Center: the same place as /faq
app.get('/help', (req, res) => res.redirect(301, require('./helpcenter').HOME));
// Credits: the freely licensed data and art the site uses, with the attribution their licences ask for. /credits is the checkout's
// Buy With Credits page on checkout.<base>, so this page lives at /attributions.
app.get('/attributions', (req, res) => { res.setHeader('Vary', 'Cookie'); res.send(PO.page({ req, chat: true, title: 'Credits', note: 'Freely licensed work that FundedSky uses, with the credit each licence asks for.',
  body: '<h2>IP Geolocation</h2><p>The country, region and city in our own anonymous site statistics come from <a href="https://db-ip.com">IP Geolocation by DB-IP</a> (the IP to City Lite database), licensed under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. The address is looked up on our own server and is never stored.</p>'
    + '<h2>Country Flags</h2><p>Flags are drawn with art from <a href="https://github.com/jdecked/twemoji">Twemoji</a>, licensed under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>, through the Twemoji Country Flags font (MIT).</p>'
    + '<h2>Charts</h2><p>Charts on SkyX are drawn with <a href="https://www.tradingview.com/lightweight-charts/">TradingView Lightweight Charts™</a> (TradingView Lightweight Charts™ Copyright (с) 2025 TradingView, Inc. <a href="https://www.tradingview.com/">https://www.tradingview.com/</a>), licensed under the <a href="https://www.apache.org/licenses/LICENSE-2.0">Apache License 2.0</a> (<a href="/static/lwc-LICENSE.txt">licence text</a>).</p>'
    + '<h2>Coin Logos</h2><p>Coin logos on SkyX come from <a href="https://github.com/spothq/cryptocurrency-icons">cryptocurrency-icons</a>, released under <a href="https://creativecommons.org/publicdomain/zero/1.0/">CC0 1.0</a>. Names and marks belong to their owners.</p>'
    + '<h2>Photos</h2><p>Photos in the blog come from <a href="https://unsplash.com">Unsplash</a> under the Unsplash License. Each photo is credited with its article.</p>' })); });
// Public competition leaderboard (Back Office > Competitions > Leaderboard > Settings switches it on and off)
app.get('/leaderboard', async (req, res, next) => {
  try { const fl = ((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {}; const d = fl.competitions === false ? null : await require('./comps').forPublic();
    if (!d) return res.status(404).set('X-Robots-Tag', 'noindex').sendFile(path.join(DIST, '404.html'), (e) => e && !res.headersSent && res.status(404).send('Not found'));
    const e = PO.esc; const m = (v) => (v < 0 ? '−' : v > 0 ? '+' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const tbl = (c) => (c.lb && c.lb.length ? `<div class="tw"><table><thead><tr><th>Rank</th><th>Trader</th><th>Country</th><th>Return</th><th>Profit</th></tr></thead><tbody>${c.lb.map((x) => `<tr><td>#${x.rank}</td><th>${e(x.name)}</th><td>${e(x.country)}</td><td>${((v) => { const t = Math.abs(v).toFixed(2); return (t === '0.00' ? '' : v > 0 ? '+' : '\u2212') + t + '%'; })(Number(x.pct || 0))}</td><td>${m(x.pnl)}</td></tr>`).join('')}</tbody></table></div>${c.total.ranked > c.lb.length ? `<p class="n">Showing the top ${c.lb.length} of ${c.total.ranked} ranked traders.</p>` : ''}` : `<p class="n">${c.st === 'ended' ? 'No ranked traders in this one.' : 'Nobody has traded yet.'}</p>`);
    const sec = (c) => `<h2>${e(c.n)}</h2><p class="n">${c.st === 'live' ? 'Live Now' : c.st === 'ended' ? 'Finished' : 'Coming Up'} · ${e(c.start)} to ${e(c.end)} · ${e(c.size)} · ${e(c.prize)}</p>${c.st === 'ended' && c.winners && c.winners.length ? `<p>${c.winners.map((w) => `<b>${e(w.place)}</b> ${e(w.name)}, ${e(w.prize)}`).join(' · ')}</p>` : ''}${c.st === 'upcoming' ? '' : tbl(c)}`;
    const endAt = new Map((await require('./comps').list()).map((c) => [c.id, String(c.endAt || '')])); const L = d.comps.filter((c) => c.st === 'live').concat(d.comps.filter((c) => c.st === 'upcoming'), d.comps.filter((c) => c.st === 'ended').sort((a, b) => String(endAt.get(b.id)).localeCompare(String(endAt.get(a.id))))); res.setHeader('Vary', 'Cookie');
    res.send(PO.page({ req, wide: true, title: 'Competition Leaderboard', note: 'Free trading competitions on practice accounts. Ranked by profit, updated every minute.', css: 'h2{font-size:21px;margin:36px 0 4px}.n{color:var(--mu);font-size:14px;margin:4px 0 0}.tw{overflow-x:auto;border:1px solid var(--ln);border-radius:10px;margin-top:12px}table{border-collapse:collapse;width:100%;font-size:14px;min-width:480px}th,td{padding:10px 14px;border-bottom:1px solid var(--ln2);text-align:right;white-space:nowrap}th:nth-child(-n+3),td:nth-child(-n+3){text-align:left}tbody th{font-weight:500;color:var(--hd)}thead th{color:var(--mu);font-weight:500}tr:last-child th,tr:last-child td{border-bottom:0}.tp .lg{display:inline-flex;align-items:center;min-height:44px}.tp nav a{display:inline-flex;align-items:center;justify-content:center;min-height:44px;min-width:44px}.jn{display:inline-flex;align-items:center;justify-content:center;height:48px;padding:0 24px;border-radius:6px;background:var(--hd);color:var(--bg);font-weight:600;text-decoration:none}@media (max-width:760px){h1,h2{text-wrap:balance}table{min-width:0;font-size:13px}th,td{padding:10px 6px;white-space:normal}td{white-space:nowrap}th:nth-child(3),td:nth-child(3){display:none}.ft2-c>summary::after{margin-right:4px}.ft2-legal{margin-top:0;border-top:0;padding-top:20px}}', body: `${PO.RISK_NOTE}${L.length ? L.map(sec).join('') : '<p>No competitions right now.</p>'}<h2>How Ranking Works</h2><ul>${d.rules.map((x) => `<li>${e(x)}</li>`).join('')}</ul><p style="margin-top:32px"><a class="jn" href="/app/competitions">Join a Competition</a></p>` })); } catch (err) { next(err); }
});
// Public pages for search engines and Crisp's AI agent crawler (the home page is drawn in the browser, so these list what to read)
// every public page that search engines may list (Back Office > Analytics > SEO can hide one)
const SITE_PAGES = () => Object.keys(require('./seo').PAGES).filter((p) => (require('./seo').meta(p) || {}).index !== false && !['/login', '/signup', '/status', '/checkout', '/blog'].includes(p));
// Addresses use the host that was asked for (fundedsky.com), not PUBLIC_URL, so a crawler keeps them as the same site
// (only one of our own hosts, server/seo.js ownHost: any other Host header gets PUBLIC_URL, so a cache cannot keep a stranger's host)
const siteOf = (req) => (require('./seo').ownHost(req.get('host')) ? req.protocol + '://' + req.get('host').toLowerCase().replace(/^www\./, '') : require('./auth').BASE());
// The blog adds itself, its categories with posts and every published post (none while it has no posts; drafts never).
// /blog is left out when it is hidden in Analytics > SEO, and its categories and posts are still listed.
app.get('/sitemap.xml', safe(async (req, res) => { const b = siteOf(req); const fl = ((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {}; const off = ['packs', 'competitions', 'affiliates'].filter((k) => fl[k] === false).map((k) => '/' + k);
  const bx = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const blog = (await require('./blog').sitemap().catch((e) => { console.error('sitemap blog', e.message); return []; })).filter((x) => x.path !== '/blog' || (require('./seo').meta('/blog') || {}).index !== false);
  res.type('application/xml').set('Cache-Control', 'public, max-age=300').send('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + SITE_PAGES().filter((p) => !off.includes(p)).map((p) => `<url><loc>${b}${p === '/' ? '/' : p}</loc></url>`).join('') + blog.map((x) => `<url><loc>${bx(b + x.path)}</loc><lastmod>${new Date(x.mod).toISOString().slice(0, 10)}</lastmod></url>`).join('') + '</urlset>\n'); }));
// browsers and some link previews ask for /favicon.ico even when the page names an icon
app.get('/favicon.ico', (req, res) => { const H = require('./hosts'); const b = H.BASE(); const x = b && H.kindOf(String(req.hostname || '').toLowerCase(), b) === 'trade'; res.set('Cache-Control', 'public, max-age=86400').type('image/x-icon').sendFile(require('path').join(__dirname, '..', 'web', 'runtime', x ? 'x-favicon.ico' : 'favicon.ico')); });
// trade.<base> is an application screen with live prices: nothing on it is for search engines (its page also says noindex)
app.get('/robots.txt', (req, res) => { res.type('text/plain').set('Cache-Control', 'public, max-age=3600'); const H = require('./hosts'); const b = H.BASE(); if (b && H.kindOf(String(req.hostname || '').toLowerCase(), b) === 'trade') return res.send('User-agent: *\nDisallow: /\n'); res.send(`User-agent: *\nDisallow: /app\nDisallow: /admin\nDisallow: /trade\nDisallow: /api/\nSitemap: ${siteOf(req)}/sitemap.xml\n`); });
app.get('/logout', safe(async (req, res) => { if (req.get('sec-fetch-site') === 'cross-site') return res.redirect('/login'); await auth.logout(req, res); const n = String(req.query.next || '/login'); res.redirect(/^\/(?![\/\\])/.test(n) && !/[\u0000-\u001f\\]/.test(n) ? n : '/login'); }));
app.get('/forgot-password', (req, res) => themed('forgot.html')(req, res));
app.get('/reset-password', (req, res) => themed('reset-password.html')(req, res));
app.get('/verify-email', (req, res) => themed('verify.html')(req, res));
app.get('/finish-signup', (req, res) => (req.user ? res.redirect('/app') : themed('finish-signup.html')(req, res)));
app.get('/reset', needPage(false), (req, res, next) => themed('reset.html')(req, res, next));
app.get('/app/packs', safe(async (req, res, next) => { if (!(await require('./packs').enabled())) return res.redirect('/app'); next(); }));
app.get(['/app', '/app/*'], needPage(false), page('app.html'));
// SkyX: open to everyone (signed out it is read only); /trade/<MARKET-ID> opens that market. Its own stricter CSP:
// scripts and styles from this site (plus Google Fonts), and connect-src 'self' for the API and the live stream (server-sent events).
const TRADE_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
// While the platform is off (production until TRADE_ON=1, server/trade/feed.js enabled) it shows a Coming Soon page instead.
// Trade 2 (trade2.html) or the current page (trade.html): server/trade/version.js (kv trade.v2, staff first, ?v=1 / fs_tv=1 for the
// current page). Trade 2 is served only when its file was built; both pages use the same /api/trade.
app.get(['/trade', '/trade/:m'], safe(async (req, res, next) => { if (req.params.m && !require('./trade/instruments').ID_RE.test(req.params.m)) return next(); res.setHeader('Content-Security-Policy', TRADE_CSP); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Cache-Control', 'private, no-cache');
  if (!require('./trade/feed').enabled()) { const H = require('./hosts'); const b = H.BASE(); const u = (kind, p) => (b ? H.urlFor(kind, p, b) : p); return res.type('html').send(distHtml('trade-soon.html').replace('__HOME__', u('root', '/')).replace('__APP__', u('app', '/')).replace('__CHECKOUT__', u('checkout', '/'))); }
  const V = require('./trade/version'); const d = await V.decide(req); res.setHeader('Vary', 'Cookie'); if (d.cookie) res.append('Set-Cookie', V.cookieHeader(d.cookie));
  const f = d.v2 && fs.existsSync(path.join(DIST, 'trade2.html')) ? 'trade2.html' : 'trade.html';
  // Trade 2 served for an engine account is marked, so its start-up error offers the dashboard instead of the old platform
  if (f === 'trade2.html' && d.engine) return res.type('html').send(distHtml(f).replace('<html ', () => '<html data-fs-engine="1" '));
  sendDist(res, f); }));
app.get(['/admin', '/admin/*'], needPage(true), (req, res) => { const dc = /^Admin([A-Za-z]+?)(?:Light)?\.dc\.html$/.exec((req.params[0] || '').split('/')[0]); if (dc) return res.redirect('/admin/' + dc[1].toLowerCase()); const b = ((req.params[0] || 'home').split('/')[0] || 'home').replace(/[^a-z]/g, ''); const f = path.join(DIST, 'admin', b + '.html'); if (fs.existsSync(f)) return res.sendFile(f); res.redirect('/admin/home'); });
app.use((req, res) => (req.path.startsWith('/api/') || req.path === '/api' ? res.status(404).json({ error: 'Not found' }) : res.status(404).set('X-Robots-Tag', 'noindex').sendFile(path.join(DIST, '404.html'), (e) => e && !res.headersSent && res.status(404).send('Not found')))); // unknown API routes answer in JSON, like every other API error
// Last stop for anything a page or middleware threw: a short answer with no stack trace, and a line in the log and in System Health for real faults
app.use((err, req, res, next) => { const st = err && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (st === 500) { console.error(req.method, req.path, require('./util').errLine(err)); db.q('INSERT INTO error_log(path,msg) VALUES($1,$2)', [req.method + ' ' + String(req.path).slice(0, 200), String(err && err.severity ? require('./util').errLine(err) : (err && err.message) || err).slice(0, 500)]).catch(() => {}); }
  if (res.headersSent) return next(err);
  if (req.path.startsWith('/api/')) return res.status(st).json({ error: st === 500 ? 'Something went wrong on our side. Try again.' : 'That request is not valid.' });
  res.status(st).type('text').send(st === 500 ? 'Something went wrong on our side. Try again.' : st === 404 ? 'Not found' : 'That address is not valid'); });
// Faults nothing caught. Logged as one line (util.errLine: a Postgres error gives its code and constraint only, as its message and
// detail can quote row values; anything else its stack), and kept in System Health's error list.
const fault = (kind, e) => { const line = require('./util').errLine(e); console.error(kind, line); return db.q('INSERT INTO error_log(path,msg) VALUES($1,$2)', [kind, String(e && e.severity ? line : (e && e.message) || e).slice(0, 500)]).catch(() => {}); };
// A promise nobody waited for has only failed its own task (a request already answered, a job step): the process is still sound,
// so it is logged and the server carries on.
process.on('unhandledRejection', (e) => { fault('unhandledRejection', e); });
// A synchronous throw nobody caught (a timer, an event handler) can leave the process half-way through a change, with state that
// can no longer be trusted. Node's default is to exit at once; here it is logged first, then the server shuts down as for a deploy
// (requests in progress get up to 10 seconds) and exits with code 1 so Railway starts a fresh one. A second fault exits at once.
let shutdown = null; let crashed = false;
process.on('uncaughtException', (e) => {
  if (crashed) { console.error('uncaughtException during shutdown', (e && e.stack) || String(e)); process.exit(1); }
  crashed = true; setTimeout(() => process.exit(1), 15000).unref();
  Promise.race([fault('uncaughtException', e), new Promise((ok) => setTimeout(ok, 2000))]).then(() => (shutdown ? shutdown('uncaughtException', { code: 1, ms: 10000 }) : process.exit(1)));
});

const PORT = process.env.PORT || 3000;
// Start-up migrations, back-fills and every background job run on the job pool (db.job, server/db.js): their timers keep it, so
// they never use the connections requests need. The HTTP server itself is started outside it.
db.job(() => migrate()).then(() => db.job(async () => {
  // Accounts bought before rule snapshots existed keep the rules in force today from now on
  try { const cat = await core.catalog(true); const RR = require('./rules'); for (const a of await db.all('SELECT id, plan, size FROM accounts WHERE rs IS NULL')) await db.q('UPDATE accounts SET rs=$2 WHERE id=$1', [a.id, RR.snapshot(cat, a.plan, a.size)]); } catch (e) { console.error('rules backfill', e.message); }
  // The old futures one-time updates (planmigr's full rule sets and Instant $150K, launch plans, Keep 100%, the 2027 lineup) run only
  // while the catalog is not perps yet; a fresh database starts with the perps catalog (server/catalog.js) and never gets them
  let perps = false; try { perps = await require('./lineupperps').done(); } catch (e) { console.error('perps check', e.message); perps = true; }
  if (!perps) {
    try { if (await require('./planmigr').run()) console.log('Catalog updated: full rule sets'); } catch (e) { console.error('plan update', e.message); }
    try { if (await require('./plans2026').run()) console.log('Catalog updated: launch plans'); } catch (e) { console.error('launch plans update', e.message); }
    try { if (await require('./keep100').run()) console.log('Catalog updated: Keep 100% add-on'); } catch (e) { console.error('keep 100% add-on update', e.message); }
    // the 2027 lineup (Starter, new prices and caps, 50% of profit per payout, Keep 100% on all plans): once, new purchases only
    try { if (await require('./lineup2027').run()) console.log('Catalog updated: 2027 lineup'); } catch (e) { console.error('2027 lineup update', e.message); }
  }
  // the perps plans (Sprint, Classic, Wide on SkyX), futures plans and Keep 100% retired: once, new purchases only
  try { if (await require('./lineupperps').run()) console.log('Catalog updated: perps plans'); } catch (e) { console.error('perps plans update', e.message); }
  // the two-step plans (Starter, Classic, Pro 2-Step) as Draft, not sold, and the plan names Starter / Classic / Pro: once (server/lineup2step.js)
  try { const r = await require('./lineup2step').run(); if (r) console.log('Catalog two-step plans: ' + (r.skipped || r.did.join(', '))); } catch (e) { console.error('two-step plans update', e.message); }
  // funded max loss trails and locks at the starting balance on every perps rule set, new purchases only: once (server/lineuptrail.js)
  try { const r = await require('./lineuptrail').run(); if (r) console.log('Catalog funded max loss: ' + (r.skipped || `trailing on ${r.did.length} rule sets`)); } catch (e) { console.error('funded trailing update', e.message); }
  // once the catalog is perps: saved content, the packs config and the legal versions move to the perps defaults, once each
  // (server/contentperps.js, packs.migratePerps; staff-edited entries are kept and listed in the audit log)
  let perpsNow = false; try { perpsNow = await require('./lineupperps').done(); } catch (e) { console.error('perps check', e.message); }
  if (perpsNow) {
    try { const r = await require('./contentperps').run(); if (r) console.log('Content updated for perps: ' + r.result); } catch (e) { console.error('perps content update', e.message); }
    // help articles for the trailing funded max loss and the payout limits, where staff left the built-in text: once
    try { const r = await require('./contenttrail').run(); if (r) console.log('Help articles for the funded rules: ' + (r.skipped || `${r.replaced.length} updated, ${r.kept.length} kept`)); } catch (e) { console.error('funded rules help update', e.message); }
    // help articles changed by the readiness copy audit, where staff left the built-in text: once (server/contentaudit.js)
    try { const r = await require('./contentaudit').articles(); if (r) console.log(`Help articles after the copy audit: ${r.replaced.length} updated, ${r.kept.length} kept`); } catch (e) { console.error('help copy audit update', e.message); }
    try { const r = await require('./packs').migratePerps(); if (r) console.log('Packs updated for perps: ' + r.result); } catch (e) { console.error('perps packs update', e.message); }
    // the Mythic chance halved on every pack still on its old default odds (owner, Dec 2026); staff-set odds kept and listed
    try { const r = await require('./packs').migrateOdds(); if (r) console.log('Pack odds updated: ' + r.result); } catch (e) { console.error('pack odds update', e.message); }
    // competitions and rewards on the Classic plan (owner, Dec 21 2026): the C-08 $150K prize becomes $200K Classic funded, the free
    // evaluation reward names Classic, and live competitions listed in COMPS_MOVE_TO_PERPS move their futures-era accounts (server/compsperps.js)
    try { const r = await require('./compsperps').run(); for (const [k, v] of Object.entries(r)) if (v) console.log(`[comps] ${k}: ${v.result}${v.why ? ' (' + v.why + ')' : ''}`); } catch (e) { console.error('comps perps fixes', e.message); }
    // pack lineup A+ (owner, Dec 2026): the new checkout cards, Fast Track and the dollar caps on every % card; staff edits kept and listed
    try { const r = await require('./packs').migrateAplus(); if (r) console.log('Packs updated to lineup A+: ' + r.result); } catch (e) { console.error('packs A+ update', e.message); }
    // rewards store and pack rewards (readiness audit, owner Dec 22 2026): split reward by size, dollar caps, free evaluation price,
    // the 5-account step trimmed with a $500 minimum; staff edits kept and listed (server/rewardprice.js, kv migr.rewardsfix.v1)
    try { const r = await require('./rewardprice').migrate(); if (r) console.log('Rewards store and pack rewards updated: ' + r.result); } catch (e) { console.error('rewards fix update', e.message); }
    // packs launch lineup (owner, Dec 23 2026): the 22 launch cards, launch odds, checkout reward minimums, the $500 Balance Card held and
    // buying credits switched off; staff edits kept and listed (server/packs_launch.js, kv migr.packslaunch.v1)
    try { const r = await require('./packs_launch').migrate(); if (r) console.log('Packs updated to the launch lineup: ' + r.result); } catch (e) { console.error('packs launch update', e.message); }
    // the public Packs page's card sections split (owner, Dec 2026: "Money Off" held most cards); staff edits kept and listed (kv migr.packskinds.v1)
    try { const r = await require('./packs').migrateKinds(); if (r) console.log('Pack card sections updated: ' + r.result); } catch (e) { console.error('pack sections update', e.message); }
    // Comeback Pass after any paid evaluation (owner, Dec 23 2026): the old built-in "full price" words go; staff edits kept (kv migr.comebackwords.v1)
    try { const r = await require('./packs_launch').migrateWords(); if (r) console.log('Comeback Pass words updated: ' + r.result); } catch (e) { console.error('comeback words update', e.message); }
    try { const r = await require('./contentperps').legalOnce(); if (r && r.length) console.log('Legal documents: new versions recorded (' + r.map((x) => x.doc).join(', ') + ')'); } catch (e) { console.error('perps legal versions', e.message); }
  }
  // plan names in saved text: Sprint is Starter and Wide is Pro (owner, Dec 21 2026); only still-default text changes (server/planrename.js)
  try { const r = await require('./planrename').run(); if (r) console.log('Plan names updated in saved text: ' + r.result); } catch (e) { console.error('plan rename update', e.message); }
  // the trading platform's new name (SkyX) in saved text, once, after the other content updates (server/brandrename.js)
  try { const r = await require('./brandrename').run(); if (r) console.log('Platform name updated in saved text: ' + r.result); } catch (e) { console.error('platform rename update', e.message); }
  // accounts sold without saved fees get them from their sale record (order line or evaluation); the rest are listed, never guessed
  try { const f = await require('./lineup2027').backfillFees(); if (f.filled.length || f.skipped.length) console.log(`Account fees: ${f.filled.length} filled, ${f.skipped.length} skipped (listed in kv migr.feesbackfill.v1)`); } catch (e) { console.error('fees backfill', e.message); }
  try { const n = await flows.taxEncryptOld(); if (n) console.log('Tax forms encrypted: ' + n); } catch (e) { console.error('tax form encryption', e.message); }
  // A missing SECRETS_KEY in production is logged loudly and kept in System Health's error list (integrations.js keyWarning)
  if (I.keyWarning()) db.q('INSERT INTO error_log(path,msg) VALUES($1,$2)', ['startup', 'SECURITY: ' + I.keyWarning()]).catch(() => {});
  // Production server settings that are missing or left on (PUBLIC_URL, BASE_DOMAIN, ALLOW_TEST_PAYMENTS, QA_NO_LIMIT, SEED_DEMO, SIM_FEED):
  // logged loudly here and in System Health's error list; the Health board lists them too (admin.healthWarnings)
  for (const w of require('./prodcheck').envWarnings()) { console.error('[SECURITY WARNING] ' + w); db.q('INSERT INTO error_log(path,msg) VALUES($1,$2)', ['startup', 'SECURITY: ' + w]).catch(() => {}); }
  // USDC Mark Sent: one transaction hash per payout (schema.sql payouts_tx_hash_one). Left out when old rows share a hash: say so
  db.one("SELECT 1 AS x FROM pg_indexes WHERE indexname='payouts_tx_hash_one'").then((r) => { if (!r) { const w = 'Two or more payouts share one transaction hash, so the unique hash check is not in place. Finance: find them (payouts.tx_hash) and correct the wrong one; the check turns on at the next start.'; console.error('[SECURITY WARNING] ' + w); return db.q('INSERT INTO error_log(path,msg) VALUES($1,$2)', ['startup', 'SECURITY: ' + w]); } }).catch(() => {});
  // the payment mode is read now, so the start-up line and /api/health are right from the first second (not after 15 s)
  try { await pay.refreshMode(); } catch (e) { console.error('payment mode', e.message); }
  // MOCK_DATA=seed or wipe (server/mock.js): pre-launch sample data, run once the server is up so start-up is not held back
  setTimeout(() => require('./mock').run().catch((e) => console.error('[mock]', e)), 8000);
  // Audit log indexes are built in the background once the server is up (migrate.js auditIndexes)
  setTimeout(() => require('./migrate').auditIndexes().catch((e) => console.error('[audit indexes]', e && e.message)), 15000);
  require('./trade/api').start().catch((e) => console.error('[trade] start', e.message));
  try { require('./trade/feedsapi').start(); } catch (e) { console.error('[feeds] start', e.message); }
  // SkyX bridge (server/trade/bridge.js): accounts mirror, trade events outbox, payout quotes, nightly reconcile
  try { require('./trade/bridge').start(); } catch (e) { console.error('[bridge] start', e.message); }
  // Paper Trading Engine (server/pte): the journal ingester (webhook kicks + inbox sweep + stream, one runner by lease), the payout
  // worker and the balance adjustment sender (adjust.js; reconcile.js runs from automations). They stay idle while the
  // integration is not set up or no account has engine 'pte' (the bridge runs the provision worker).
  try { require('./pte/capacity').start(); } catch (e) { console.error('[pte] capacity start', e.message); }
  try { require('./pte/ingest').start(); } catch (e) { console.error('[pte] ingest start', e.message); }
  try { require('./pte/payouts').start(); } catch (e) { console.error('[pte] payouts start', e.message); }
  try { require('./pte/adjust').start(); } catch (e) { console.error('[pte] adjust start', e.message); }
  sim.start(); require('./riskscan').start(); require('./automations').start(); require('./helpcenter').start(); try { require('./mk_track').start(); } catch (e) { console.error('[mk] start', e.message); } try { require('./wa_track').start(); } catch (e) { console.error('[wa] start', e.message); }
  // Sessions and one-time links saved before tokens were hashed are hashed in place. Not at once: during a deploy the old server
  // still answers for a short time and looks sessions up by the raw token. Until then this server accepts both (auth.loadUser).
  setTimeout(() => auth.hashOld().then((n) => n && console.log('Tokens hashed: ' + n)).catch((e) => console.error('token hashing', e.message)), 120000).unref();
})).then(() => {
  const server = app.listen(PORT, () => console.log('FundedSky listening on ' + PORT + (pay.enabled() ? ' (Stripe on)' : pay.testAllowed() ? ' (test payments)' : ' (no payment processor: checkout is off)')));
  // the engine's market list and logos, read at once and kept fresh (server/trade/offered.js; idle while no engine is connected)
  if (require('./trade/feed').enabled()) require('./trade/offered').start();
  // Graceful shutdown (Railway sends SIGTERM before it stops a deploy): stop taking connections, let requests in progress finish
  // (20 seconds at most), stop the timers and the automations run, then close the database pools. A second signal exits at once.
  // An uncaught exception uses the same path with a shorter wait and exit code 1.
  const stop = async (sig, { code = 0, ms = 20000 } = {}) => {
    if (SHUTDOWN.on) { console.error('Second ' + sig + ': exiting now'); process.exit(1); }
    SHUTDOWN.on = true; console.log(sig + ': shutting down'); const until = Date.now() + ms;
    const closed = new Promise((ok) => server.close(ok)); server.closeIdleConnections();
    // the trade bridge's outbox and nightly timers stop before the pools close (a promise it returns, such as a run in progress, is waited for)
    const br = Promise.resolve().then(() => require('./trade/bridge').stop()).catch((e) => console.error('[bridge] stop', e.message)); require('./migrate').stopQty();
    const pte = Promise.all(['./pte/ingest', './pte/payouts', './pte/adjust'].map((m) => Promise.resolve().then(() => require(m).stop()).catch((e) => console.error('[pte] stop ' + m, e.message))));
    require('./trade/api').stop(); require('./trade/feedsapi').stop(); require('./trade/offered').stop(); sim.stop(); require('./riskscan').stop(); require('./helpcenter').stop(); const auto = require('./automations').stop(); const mk = Promise.resolve().then(() => require('./mk_track').stop()).catch((e) => console.error('[mk] stop', e.message)); const wa = Promise.resolve().then(() => require('./wa_track').stop()).catch((e) => console.error('[wa] stop', e.message));
    const left = () => new Promise((ok) => setTimeout(ok, Math.max(0, until - Date.now())));
    await Promise.race([Promise.all([closed, auto, mk, wa, br, pte]), left()]);
    server.closeAllConnections();
    await db.end().catch((e) => console.error('db close', e.message));
    console.log('Shutdown complete'); process.exit(code);
  };
  shutdown = stop;
  process.once('SIGTERM', () => { stop('SIGTERM'); process.on('SIGTERM', () => stop('SIGTERM')); });
  process.once('SIGINT', () => { stop('SIGINT'); process.on('SIGINT', () => stop('SIGINT')); });
}).catch((e) => { console.error('Startup failed', e); process.exit(1); });
module.exports = app;
