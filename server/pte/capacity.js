'use strict';
// Engine (PTE) stream capacity: the platform subject's WebSocket limits, where they come from, and the alert before they run out.
// Gap report row I and section 4 (Roman's defaults: 200 accounts per connection, 20 connections per subject; REST 20 a second).
//
// Limits (one set for the 'platform' pool of server/pte/ws.js: the ingester's account stream and market.js's market stream use
// the same engine subject, so the engine counts their connections together):
//   connections  connections the engine allows our platform subject (engine default 20)
//   accounts     accounts per connection (engine default 200)
//   reserve      connections kept for market data (tickers, books, trades, candles); accounts use at most connections - reserve
//   warnPct      the account room used (followed + waiting) at which staff are alerted; critical is max(warnPct + 10, 95)
// Each comes from Back Office › Trading Engine › Stream Capacity (kv pte.ws.limits, admins, with a reason, audited
// pte.ws.limits), else the env (PTE_WS_CONNECTIONS, PTE_WS_ACCOUNTS, PTE_WS_RESERVE, PTE_WS_WARN_PCT), else the default.
// Set them to what the engine team agreed: a higher number than the engine allows is refused by the engine (connections closed
// with RATE_LIMITED, subscriptions refused), and those accounts then reach us only through catch-up reads.
// Saved changes apply at once to the streams of this instance (ws.setPoolLimits); other instances pick them up within refreshMs.
// Lowering a limit never drops a subscription that is already open; it applies to new ones.
//
// Alerts: ws.js says when the account room crosses warnPct, the critical line, or runs out (a follow refused). Each step up goes
// to the 'risk' alert channel and the audit log (pte.ws.capacity, no actor), at most once per level per realertMs while it stays
// there; going back to 'ok' is audited too. The last capacity seen is kept in kv pte.ws.capacity (every snapshotMs from the
// instance that holds the account stream), so Back Office shows it from any instance.
//
//   start() / stop()        boot (server/index.js) / shutdown
//   read()                  { limits, source: { field: 'saved' | 'env' | 'default' }, saved }
//   save(user, body)        { connections?, accounts?, reserve?, warnPct?, reset?, reason, confirm: true } (adminapi.js POST)
//   status()                what the Back Office card shows (no engine call)

const db = require('../db');
const ws = require('./ws');
const { bad, clean } = require('../util');

const POOL = 'platform';
const KEY = 'pte.ws.limits';
const STATE_KEY = 'pte.ws.capacity';
const DEFAULTS = Object.freeze({ connections: 20, accounts: 200, reserve: 4, warnPct: 80 });
const ENV = Object.freeze({ connections: 'PTE_WS_CONNECTIONS', accounts: 'PTE_WS_ACCOUNTS', reserve: 'PTE_WS_RESERVE', warnPct: 'PTE_WS_WARN_PCT' });
const RANGE = Object.freeze({ connections: [1, 200], accounts: [1, 1000], reserve: [0, 20], warnPct: [50, 95] });
const LABEL = { connections: 'Connections', accounts: 'Accounts per Connection', reserve: 'Kept for Market Data', warnPct: 'Alert At' };
const opts = { refreshMs: 60000, snapshotMs: 60000, realertMs: 6 * 3600000, alert: (text) => require('../integrations').alert('risk', text), audit: (...a) => require('../core').audit(...a) };

const whole = (v, [lo, hi]) => { if (v === undefined || v === null || v === '') return null; const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
const critOf = (warnPct) => Math.min(100, Math.max(warnPct + 10, 95));
const fmt = (n) => Number(n || 0).toLocaleString('en-US');

function fromEnv() {
  const out = {};
  for (const [k, name] of Object.entries(ENV)) { const n = whole(process.env[name], RANGE[k]); if (n !== null) out[k] = n; }
  return out;
}
// the saved row (kv pte.ws.limits) as given; only valid fields count
function fromSaved(v) {
  const out = {}; if (!v || typeof v !== 'object') return out;
  for (const k of Object.keys(RANGE)) { const n = whole(v[k], RANGE[k]); if (n !== null) out[k] = n; }
  return out;
}
// strict (a save): a reserve that leaves no account connection is refused; reading clamps it instead
function merge(saved, env, strict) {
  const limits = {}; const source = {};
  for (const k of Object.keys(DEFAULTS)) {
    if (k in saved) { limits[k] = saved[k]; source[k] = 'saved'; } else if (k in env) { limits[k] = env[k]; source[k] = 'env'; } else { limits[k] = DEFAULTS[k]; source[k] = 'default'; }
  }
  if (limits.reserve >= limits.connections) { if (strict) bad('Kept for Market Data must be less than Connections.'); limits.reserve = limits.connections - 1; }
  return { limits, source };
}
async function read(c = db) {
  const row = await c.one('SELECT v FROM kv WHERE k=$1', [KEY]).catch(() => null);
  const saved = row && row.v && typeof row.v === 'object' ? row.v : null;
  return Object.assign(merge(fromSaved(saved), fromEnv()), { saved });
}
// the pool limits ws.js takes from ours
const toPool = (L) => ({ connections: L.connections, accounts: L.accounts, reserve: L.reserve, warnPct: L.warnPct, critPct: critOf(L.warnPct) });
let applied = '';
function apply(L) { const k = JSON.stringify(toPool(L)); if (k === applied) return false; applied = k; ws.setPoolLimits(POOL, toPool(L)); return true; }

// POST /api/admin/pte/capacity (admins). Only fields sent change; reset: true goes back to the env or default for every field.
async function save(user, body) {
  const b = body || {};
  if (b.confirm !== true) bad('Confirm the change first.');
  const reason = clean(b.reason, 300); if (reason.length < 3) bad('Add a reason (at least 3 characters). It is saved in the audit log with your name.');
  const next = {};
  if (b.reset !== true) {
    for (const k of Object.keys(RANGE)) {
      if (b[k] === undefined || b[k] === null || b[k] === '') continue;
      const n = whole(b[k], RANGE[k]); if (n === null) bad(`${LABEL[k]} must be a whole number from ${RANGE[k][0]} to ${RANGE[k][1]}.`);
      next[k] = n;
    }
    if (!Object.keys(next).length) bad('Change at least one number, or reset to the defaults.');
  }
  const out = await db.tx(async (c) => {
    await c.q("INSERT INTO kv(k, v) VALUES($1, '{}'::jsonb) ON CONFLICT (k) DO NOTHING", [KEY]);
    await c.one('SELECT k FROM kv WHERE k=$1 FOR UPDATE', [KEY]);
    const before = await read(c);
    const saved = b.reset === true ? {} : Object.assign(fromSaved(before.saved), next);
    const after = merge(saved, fromEnv(), true);
    const diff = {}; for (const k of Object.keys(DEFAULTS)) if (before.limits[k] !== after.limits[k]) diff[k] = { from: before.limits[k], to: after.limits[k] };
    const v = Object.assign({}, saved, { reason, by: user.id, byName: `${user.first || ''} ${user.last || ''}`.trim(), at: new Date().toISOString() });
    if (b.reset === true) await c.q('DELETE FROM kv WHERE k=$1', [KEY]); else await c.q('UPDATE kv SET v=$2, updated_at=now() WHERE k=$1', [KEY, JSON.stringify(v)]);
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [user.id, 'pte.ws.limits', KEY, { reset: b.reset === true, diff, limits: after.limits, reason }]);
    return { limits: after.limits, source: after.source, diff };
  });
  apply(out.limits);
  return Object.assign({ ok: true }, out, { capacity: live() });
}

// the account stream's capacity on this instance (the stream of the pool that follows accounts), or null
function live() {
  const all = ws.poolCapacity(POOL); if (!all.length) return null;
  const acc = all.slice().sort((a, b) => b.used + b.waiting - (a.used + a.waiting))[0];
  return Object.assign({}, acc, { poolConns: all.reduce((m, x) => Math.max(m, x.poolConns), 0) });
}

// ---------- alerts ----------
const lastAlert = new Map(); // level -> at
let lastLevel = 'ok';
function words(c) {
  const room = `${fmt(c.used)} of ${fmt(c.cap)} accounts followed live (${c.pct}%; ${fmt(c.connCap - c.reserve)} connections x ${fmt(c.perConn)}, ${fmt(c.reserve)} kept for market data)`;
  const ask = 'Ask the engine team to raise our connection cap, then raise it in Back Office, Trading Engine, Stream Capacity.';
  if (c.level === 'full') return `Trading engine stream is full: ${fmt(c.waiting)} more ${c.waiting === 1 ? 'account is' : 'accounts are'} waiting for room. ${room}. Their trades reach FundedSky late, only through catch-up reads. ${ask}`;
  if (c.level === 'critical') return `Trading engine stream is almost full: ${room}. ${ask}`;
  if (c.level === 'warn') return `Trading engine stream is filling up: ${room}. ${ask}`;
  return `Trading engine stream has room again: ${room}.`;
}
async function onCapacity(c) {
  if (!c || c.pool !== POOL) return;
  const up = ['ok', 'warn', 'critical', 'full'].indexOf(c.level) > ['ok', 'warn', 'critical', 'full'].indexOf(lastLevel);
  lastLevel = c.level;
  snapshot(c).catch(() => {});
  const t = Date.now();
  if (c.level === 'ok') { lastAlert.clear(); await opts.audit(null, 'pte.ws.capacity', POOL, pick(c)).catch(() => {}); return; }
  if (!up) return;
  const was = lastAlert.get(c.level); if (was && t - was < opts.realertMs) return;
  lastAlert.set(c.level, t);
  await Promise.all([Promise.resolve().then(() => opts.alert(words(c))).catch(() => {}), opts.audit(null, 'pte.ws.capacity', POOL, pick(c)).catch(() => {})]);
}
const pick = (c) => ({ level: c.level, from: c.from || null, used: c.used, waiting: c.waiting, cap: c.cap, pct: c.pct, conns: c.conns, connCap: c.connCap, perConn: c.perConn, reserve: c.reserve });
async function snapshot(c) {
  const x = c || live(); if (!x || (!x.used && !x.waiting && !x.conns)) return;
  await db.q("INSERT INTO kv(k, v) VALUES($1, $2::jsonb) ON CONFLICT (k) DO UPDATE SET v=$2::jsonb, updated_at=now()", [STATE_KEY, JSON.stringify(Object.assign(pick(x), { level: x.level, poolConns: x.poolConns, at: new Date().toISOString() }))]);
}

// ---------- Back Office ----------
async function status() {
  const [r, snap] = await Promise.all([read(), db.one('SELECT v FROM kv WHERE k=$1', [STATE_KEY]).catch(() => null)]);
  const s = r.saved || {};
  return { limits: r.limits, source: r.source, critPct: critOf(r.limits.warnPct), cap: Math.max(0, r.limits.connections - r.limits.reserve) * r.limits.accounts,
    defaults: DEFAULTS, ranges: RANGE, changed: s.at ? { at: s.at, byName: s.byName || null, reason: s.reason || null } : null,
    live: live(), last: snap && snap.v ? snap.v : null };
}

// ---------- runner ----------
let timers = [];
let listening = false;
async function refresh() { try { apply((await read()).limits); } catch (e) { console.error('[pte] stream limits: ' + (e && e.message)); } }
function start() {
  if (!listening) { ws.pools.on('capacity', (c) => { onCapacity(c).catch(() => {}); }); listening = true; }
  refresh();
  const every = (ms, fn) => { const h = setInterval(fn, ms); if (h.unref) h.unref(); timers.push(h); };
  every(opts.refreshMs, refresh);
  every(opts.snapshotMs, () => { snapshot().catch(() => {}); });
}
function stop() { for (const h of timers) clearInterval(h); timers = []; }
function configure(o) { Object.assign(opts, o || {}); }
function _reset() { applied = ''; lastAlert.clear(); lastLevel = 'ok'; }

module.exports = { start, stop, read, save, status, apply, refresh, configure, words, critOf, onCapacity, POOL, KEY, STATE_KEY, DEFAULTS, RANGE, ENV, _reset, _opts: opts };
