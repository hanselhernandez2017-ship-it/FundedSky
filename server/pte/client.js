'use strict';
// Paper Trading Engine (PTE) REST client. Server only: no engine credential or token ever leaves this process.
//
//   const pte = require('./pte/client');
//   const { status, data, replayed, pending, commandId } = await pte.call('POST', '/v1/accounts/fs-FS-100K-1/orders',
//     { as: { role: 'trader', subject: 'u42', accounts: [] }, body: {...}, read: false });
//
// - Credentials come from Back Office › Settings › Integrations, provider 'pte' (integrations.cfg('pte'): gatewayUrl, apiKey,
//   apiSecret, ...). Tests swap the getter with setCredentials(fn).
// - Tokens: POST /v1/auth/tokens with HTTP Basic (key:secret), cached in memory per (credentials, role, subject, accounts) and
//   reused until 60 s before expiresAtMs; one exchange in flight per key (single-flight). A 401 on a call drops that token and
//   tries once more with a fresh one (a 401 is refused at the gateway, so nothing ran).
// - read:true (default for GET/HEAD): retried on 429, 5xx, timeout and network errors with jittered backoff, Retry-After honoured.
// - read:false (default otherwise): never retried. Timeout, a dropped connection or a 5xx throws HttpError with uncertain:true
//   (the engine may have acted: read orders/events by business id before doing anything else). 202 {status:'PENDING'} returns
//   { pending:true, commandId }.
// - Errors: HttpError { status, code, message (a plain sentence we can show), detail (the engine's text, for staff logs),
//   uncertain, retryAfterMs, event }. Nothing here logs a header, a token, the key pair or a response body.
// - PTE_BASE=http://127.0.0.1:<port> (or localhost) points at a local stand-in outside production only; in production
//   (NODE_ENV=production or on Railway) it is refused and the saved gateway is used.
// - The saved gateway is https on port 443 with a public host name or IP (netguard.publicHost), optionally with a path prefix
//   (https://host/pte -> https://host/pte/v1/...; netguard ptePrefix). Every connection to it
//   resolves the name through netguard.guardedLookup, so a name that later points at a private address (DNS rebinding) is refused
//   at connect time, not only when the Base URL was saved. tokenInfo() also gives expiresAtMs, so the stream (ws.js) can replace
//   its connection before the token runs out.

const crypto = require('crypto');
const http = require('http');
const https = require('https');
const net = require('net');
const ids = require('./ids');
const NG = require('../netguard');

const IS_PROD = () => process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
const LOCAL_RE = /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/;

const opts = { timeoutMs: 10000, attempts: 3, retryBaseMs: 250, maxRetryAfterMs: 10000, ttlSec: 900, refreshEarlyMs: 60000, now: () => Date.now(), log: (s) => console.error(s) };
function configure(o) { Object.assign(opts, o || {}); }

// ---------- credentials ----------
let credSource = async () => require('../integrations').cfg('pte');
function setCredentials(fn) { credSource = fn; tokens.clear(); inflight.clear(); }

let warnedBase = false;
// The engine base: PTE_BASE (local stand-in, never in production) or the saved gateway (https, normalised by the netguard 'pte'
// rule: origin plus an optional path prefix such as /pte, never ending in / or /v1; plain http only to a bare loopback origin
// outside production). Every request goes to base + checkPath(path), so the prefix comes only from the saved Base URL.
// Returns '' when there is none.
function baseUrl(c) {
  const env = String(process.env.PTE_BASE || '').trim().replace(/\/+$/, '');
  if (env) {
    if (!IS_PROD() && LOCAL_RE.test(env)) return env;
    if (!warnedBase) { warnedBase = true; opts.log('[pte] PTE_BASE ignored: ' + (IS_PROD() ? 'not allowed in production' : 'only http://127.0.0.1:<port> or http://localhost:<port>')); }
  }
  const g = String((c && c.gatewayUrl) || '').trim();
  let u; try { u = new URL(g); } catch (e) { return ''; }
  // https on 443 only, a public host (an IP literal is not looked up, so it is checked here) and a clean prefix (no '..' or '//')
  if (u.protocol === 'https:') { const x = NG.checkField('pte', 'gatewayUrl', g); return x.ok && x.value && !/\.\.|\/\/|\/$/.test(x.value.replace(/^https:\/\/[^/]+/, '')) ? x.value : ''; }
  if (u.username || u.password || u.search || u.hash || (u.pathname && u.pathname !== '/')) return '';
  if (u.protocol === 'http:' && !IS_PROD() && LOCAL_RE.test(u.origin)) return u.origin;
  return '';
}

async function creds() {
  let c = null;
  try { c = await credSource(); } catch (e) { c = null; }
  const base = c ? baseUrl(c) : '';
  if (!c || !c.apiKey || !c.apiSecret || !base) throw new HttpError({ code: 'NOT_CONFIGURED', status: 0 });
  // Fingerprint of the pair and origin: a new pair or gateway never reuses a token minted with the old one
  const fp = crypto.createHash('sha256').update(base + '\n' + c.apiKey + '\n' + c.apiSecret).digest('hex').slice(0, 16);
  return { base, key: c.apiKey, secret: c.apiSecret, fp };
}

// ---------- errors ----------
const SENTENCES = {
  NOT_CONFIGURED: 'The trading engine is not connected yet.',
  TIMEOUT: 'The trading engine did not answer in time.',
  NETWORK: 'The trading engine could not be reached.',
  BAD_RESPONSE: 'The trading engine sent an answer we could not read.',
  AUTH_FAILED: 'The trading engine refused our API key and secret.',
  BAD_REQUEST: 'The trading engine refused the request as invalid.',
  UNAUTHORIZED: 'The trading engine refused our sign-in.',
  FORBIDDEN: 'This action is not allowed for this account.',
  NOT_FOUND: 'That account or item was not found.',
  UNKNOWN_ACCOUNT: 'That account was not found.',
  ALREADY_EXISTS: 'That account already exists.',
  RATE_LIMITED: 'Too many requests. Please try again in a moment.',
  NOT_ENABLED: 'This feature is not enabled on the trading engine.',
  INTERNAL: 'The trading engine had an internal error.',
  FEED_NOT_LIVE: 'Market data for this market is interrupted. Please try again shortly.',
  VENUE_DIVERGENCE: 'Prices for this market are unsettled right now. Please try again shortly.',
  INSUFFICIENT_MARGIN: 'Not enough margin for this order.',
  MAX_POSITION: 'This order would take the position over its size limit.',
  MAX_LEVERAGE: 'This order would go over the leverage limit.',
  DEPTH_EXCEEDED: 'This order is larger than the market can fill right now.',
  INVALID_TICK: 'The price does not match this market\'s price step.',
  INVALID_QTY: 'The size does not match this market\'s size step or minimum.',
  ACCOUNT_LOCKED: 'This account is locked.',
  DUPLICATE_CLIENT_ORDER_ID: 'This order was already sent.',
  INSTRUMENT_NOT_TRADABLE: 'This market is not open for trading.',
  REDUCE_ONLY_REJECTED: 'A reduce-only order cannot increase the position.',
  MAX_OPEN_ORDERS: 'This account has too many open orders.',
  WOULD_IMMEDIATELY_TRIGGER: 'The trigger price would fire straight away.',
  INVALID_ORDER: 'The order is not valid.',
  UNKNOWN_ORDER: 'That order was not found.',
  PAYOUTS_DISABLED: 'Payouts are not available on this account.',
  OPEN_POSITIONS: 'Close all positions first.',
  OPEN_ORDERS: 'Cancel all open orders first.',
  NO_PROFIT: 'There is no profit to pay out.',
  PAYOUT_PENDING: 'A payout is already waiting for review.',
  UNKNOWN_PAYOUT: 'That payout was not found.',
  INVALID_CONFIG: 'The account settings were refused by the trading engine.',
  DUPLICATE_PAYOUT_ID: 'This payout was already decided.',
  ACCOUNT_CLOSED: 'This account is closed.',
  MARKET_CLOSED: 'This market is closed.',
  CONTRACT_EXPIRING: 'This contract is expiring.',
  TRADING_PAUSED: 'Trading is paused on this account.',
  NEWS_WINDOW: 'Trading is paused around a news event.',
  WINNING_DAYS: 'Not enough profitable days for a payout yet.',
  CONSISTENCY: 'The payout does not meet the consistency rule.',
  SHORT_HOLD: 'The payout does not meet the holding time rule.',
  PAYOUT_BELOW_MINIMUM: 'The payout is below the minimum.',
  PAYOUT_ABOVE_LIMIT: 'The payout is above the limit.',
  PROFIT_GOAL: 'The profit goal has not been reached yet.',
  CANCEL_PENDING: 'A cancel is already in progress for this order.',
  TRADING_HALTED: 'Trading is halted right now.',
  CLOSE_ONLY_MODE: 'This account can only reduce or close positions right now.',
  DUPLICATE_ADJUSTMENT_ID: 'This balance adjustment was already made.',
  UNKNOWN_ADJUSTMENT: 'That balance adjustment was not found.',
  INVALID_ADJUSTMENT: 'The balance adjustment is not valid.',
};
const BY_STATUS = { 400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'ALREADY_EXISTS', 422: 'REFUSED', 429: 'RATE_LIMITED', 501: 'NOT_ENABLED' };
const UNCERTAIN_SENTENCE = 'The trading engine may or may not have done this. Check the account before trying again.';

class HttpError extends Error {
  constructor({ status = 0, code, detail = '', uncertain = false, retryAfterMs = 0, event = null, method = '', path = '' }) {
    const c = code || BY_STATUS[status] || (status >= 500 ? 'INTERNAL' : 'BAD_RESPONSE');
    super(uncertain ? UNCERTAIN_SENTENCE : (SENTENCES[c] || 'The trading engine refused the request.'));
    this.name = 'HttpError';
    this.status = status;
    this.code = c;
    // The engine's own text (may be technical); for staff logs, never a token or header
    this.detail = String(detail || '').slice(0, 300);
    this.uncertain = !!uncertain;
    this.retryAfterMs = retryAfterMs;
    this.event = event;
    this.method = method;
    this.path = path;
  }
}

// ---------- request plumbing ----------
const PATH_RE = /^\/(v1\/[A-Za-z0-9._:~%/-]*|health|ready)(\?[A-Za-z0-9._:~%=&,+-]*)?$/;
function checkPath(p) {
  const s = String(p || '');
  if (!PATH_RE.test(s) || /\/\/|(^|\/)\.\.?(\/|\?|$)/.test(s.split('?')[0]) || /%2e|%2f|%5c/i.test(s.split('?')[0])) throw new TypeError('Not a PTE API path.');
  return s;
}
function withQuery(p, q) {
  if (!q) return p;
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v != null && v !== '') sp.append(k, String(v));
  const s = sp.toString();
  return s ? p + (p.includes('?') ? '&' : '?') + s : p;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Retry-After: seconds or an HTTP date; capped
function retryAfter(h) {
  if (!h) return 0;
  const n = Number(h);
  const ms = Number.isFinite(n) ? n * 1000 : Math.max(0, Date.parse(h) - Date.now());
  return Number.isFinite(ms) ? Math.min(Math.max(0, ms), opts.maxRetryAfterMs) : 0;
}
const backoff = (i) => { const b = opts.retryBaseMs * 2 ** i; return b / 2 + Math.random() * b; };
// Connection never opened: the request cannot have reached the engine
// (FS_REFUSED: netguard.guardedLookup refused the address before connecting)
const neverSent = (e) => { const k = (e && e.cause && e.cause.code) || (e && e.code) || ''; return ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'FS_REFUSED'].includes(k); };

// Kept-alive connections; https ones are opened through netguard.guardedLookup (an IP literal skips the lookup: baseUrl checked it)
const AGENTS = { 'https:': new https.Agent({ keepAlive: true, maxSockets: 50 }), 'http:': new http.Agent({ keepAlive: true, maxSockets: 50 }) };
const MAX_BODY = 8 * 1024 * 1024;
// One HTTP exchange. Returns { status, data, headers } or throws { kind: 'timeout' | 'network', sent }. A redirect is never followed
// (as fetch redirect:'error' did): it counts as a network error that may have reached the engine.
function send(url, method, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url); const tls = u.protocol === 'https:';
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const h = Object.assign({}, headers); if (payload) h['content-length'] = payload.length;
    let timedOut = false; let done = false;
    const fail = (e) => { if (done) return; done = true; clearTimeout(timer); reject({ kind: timedOut ? 'timeout' : 'network', sent: timedOut || !neverSent(e) }); };
    const req = (tls ? https : http).request({ protocol: u.protocol, hostname: host, port: u.port || (tls ? 443 : 80), path: u.pathname + u.search, method, headers: h,
      agent: AGENTS[u.protocol], lookup: tls ? NG.guardedLookup : undefined, servername: tls && !net.isIP(host) ? host : undefined }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400) { res.resume(); return fail(new Error('redirect')); }
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > MAX_BODY) { req.destroy(new Error('too large')); return; } chunks.push(c); });
      res.on('error', fail);
      res.on('end', () => {
        if (done) return; done = true; clearTimeout(timer);
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        if (text) { try { data = JSON.parse(text); } catch (e) { data = undefined; } }
        resolve({ status: res.statusCode, data, headers: { get: (k) => { const v = res.headers[String(k).toLowerCase()]; return v == null ? null : String(v); } } });
      });
    });
    const timer = setTimeout(() => { timedOut = true; req.destroy(new Error('timeout')); }, opts.timeoutMs);
    req.on('error', fail);
    req.end(payload || undefined);
  });
}

// ---------- tokens ----------
const tokens = new Map();
const inflight = new Map();
const ROLES = ['platform', 'trader', 'reviewer'];
function checkAs(as) {
  if (!as || !ROLES.includes(as.role)) throw new TypeError('PTE call needs as.role platform, trader or reviewer.');
  if (!ids.valid(as.subject)) throw new TypeError('PTE call needs a valid as.subject.');
  const acc = Array.isArray(as.accounts) ? [...new Set(as.accounts)].sort() : [];
  if (acc.length && as.role !== 'trader') throw new TypeError('PTE as.accounts is for trader tokens only.');
  if (acc.length > 100 || !acc.every(ids.valid)) throw new TypeError('PTE as.accounts must be up to 100 valid ids.');
  return { role: as.role, subject: as.subject, accounts: acc };
}

async function exchange(c, a) {
  const body = { role: a.role, subject: a.subject, ttlSec: opts.ttlSec };
  if (a.accounts.length) body.accounts = a.accounts;
  const auth = 'Basic ' + Buffer.from(c.key + ':' + c.secret).toString('base64');
  let r;
  try { r = await send(c.base + '/v1/auth/tokens', 'POST', { authorization: auth, 'content-type': 'application/json', accept: 'application/json' }, body); } catch (e) {
    throw new HttpError({ code: e.kind === 'timeout' ? 'TIMEOUT' : 'NETWORK', method: 'POST', path: '/v1/auth/tokens' });
  }
  const d = r.data;
  if (r.status === 200 && d && typeof d.token === 'string' && d.token && Number.isFinite(d.expiresAtMs)) return { token: d.token, exp: d.expiresAtMs };
  const code = r.status === 200 ? 'BAD_RESPONSE' : r.status === 401 ? 'AUTH_FAILED' : (d && d.error && d.error.code) || undefined;
  const err = new HttpError({ status: r.status, code, detail: d && d.error && d.error.message, retryAfterMs: retryAfter(r.headers.get('retry-after')), method: 'POST', path: '/v1/auth/tokens' });
  opts.log('[pte] token exchange failed: ' + err.status + ' ' + err.code + ' (role ' + a.role + ')');
  throw err;
}

// Per-trader tokens: drop expired ones once the cache grows, so it never holds more than it needs
function prune() { if (tokens.size < 2000) return; const t = opts.now(); for (const [k, v] of tokens) if (v.exp <= t) tokens.delete(k); }
// A bearer token for (role, subject, accounts): cached until refreshEarlyMs before expiry; one exchange in flight per key.
// tokenInfo -> { token, expiresAtMs } (the shape ws.js getToken takes); token -> the bearer string only.
async function tokenInfo(as, fresh) {
  const a = checkAs(as);
  const c = await creds();
  const key = c.fp + '|' + a.role + '|' + a.subject + '|' + a.accounts.join(',');
  const hit = tokens.get(key);
  const out = (t) => ({ token: t.token, expiresAtMs: t.exp });
  if (!fresh && hit && hit.exp - opts.refreshEarlyMs > opts.now()) return out(hit);
  if (inflight.has(key)) return out(await inflight.get(key));
  const p = exchange(c, a).then((t) => { prune(); tokens.set(key, t); return t; }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return out(await p);
}
async function token(as, fresh) { return (await tokenInfo(as, fresh)).token; }
function dropToken(as) { const a = checkAs(as); for (const k of [...tokens.keys()]) if (k.endsWith('|' + a.role + '|' + a.subject + '|' + a.accounts.join(','))) tokens.delete(k); }

// ---------- call ----------
async function call(method, path, o = {}) {
  const m = String(method || '').toUpperCase();
  if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(m)) throw new TypeError('Not a PTE method.');
  const p = checkPath(withQuery(checkPath(path), o.query));
  const read = o.read == null ? (m === 'GET' || m === 'HEAD') : !!o.read;
  const c = await creds();
  const attempts = read ? Math.max(1, opts.attempts) : 1;
  let authRetried = false;
  for (let i = 0; ; i++) {
    const headers = { accept: 'application/json' };
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    if (o.as) headers.authorization = 'Bearer ' + (await token(o.as));
    const t0 = Date.now();
    let r;
    try { r = await send(c.base + p, m, headers, o.body); } catch (e) {
      const code = e.kind === 'timeout' ? 'TIMEOUT' : 'NETWORK';
      if (read && i + 1 < attempts) { await sleep(backoff(i)); continue; }
      const err = new HttpError({ code, uncertain: !read && e.sent, method: m, path: p });
      opts.log('[pte] ' + m + ' ' + p + ' -> ' + code + (err.uncertain ? ' (uncertain)' : '') + ' ' + (Date.now() - t0) + 'ms');
      throw err;
    }
    const s = r.status;
    if (s === 401 && o.as && !authRetried) { authRetried = true; dropToken(o.as); i--; continue; }
    if (s >= 200 && s < 300) {
      if (r.data === undefined) throw new HttpError({ status: s, code: 'BAD_RESPONSE', uncertain: !read, method: m, path: p });
      const d = r.data;
      const res = { status: s, data: d };
      if (d && typeof d === 'object' && d.replayed === true) res.replayed = true;
      if (s === 202 && d && d.status === 'PENDING') { res.pending = true; res.commandId = typeof d.commandId === 'string' ? d.commandId : ''; }
      return res;
    }
    const ra = retryAfter(r.headers.get('retry-after'));
    if (read && (s === 429 || s >= 500) && i + 1 < attempts) { await sleep(ra || backoff(i)); continue; }
    const e = (r.data && r.data.error) || {};
    const err = new HttpError({ status: s, code: typeof e.code === 'string' ? e.code : undefined, detail: e.message, uncertain: !read && s >= 500, retryAfterMs: ra, event: (r.data && r.data.event) || null, method: m, path: p });
    if (s >= 500 || s === 401 || s === 403 || s === 429) opts.log('[pte] ' + m + ' ' + p + ' -> ' + s + ' ' + err.code + (err.uncertain ? ' (uncertain)' : '') + ' ' + (Date.now() - t0) + 'ms');
    throw err;
  }
}

// The WebSocket address for ws.js (same origin and prefix, ws/wss: wss://host/prefix/v1/ws). Node's WebSocket takes no lookup hook, so a saved gateway's name is checked
// here (every address public, netguard.pteCheckHost) each time a stream is opened; plain http (loopback, outside production) is not.
async function wsUrl() {
  const c = await creds();
  if (c.base.startsWith('https:')) try { await NG.pteCheckHost(c.base); } catch (e) { throw new HttpError({ code: 'NETWORK', detail: e && e.code === 'FS_REFUSED' ? e.message : 'engine host lookup failed', path: '/v1/ws' }); }
  return c.base.replace(/^http/, 'ws') + '/v1/ws';
}
function reset() { tokens.clear(); inflight.clear(); warnedBase = false; }

module.exports = { call, token, tokenInfo, dropToken, wsUrl, baseUrl, HttpError, SENTENCES, configure, setCredentials, reset };
