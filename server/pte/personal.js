// SkyX Risk Settings on engine (PTE) accounts, over Platform API v1 (guide "Personal limits").
// The engine holds and enforces the limits; we send the trader's choice and show only what the engine confirmed.
//   GET / POST /v1/accounts/{id}/personal-limits (POST sends the FULL desired set: stricter applies at once, anything looser or
//   removed at the next 00:00 UTC; every change supersedes the pending set).
//   lossLimit -> dailyLossAmount, profitLock -> dailyProfitAmount, maxTrades -> maxTradesPerDay, Lock Me Out -> lockUntilUs.
//   confirmOrderAmount is not one of our controls: whatever the engine holds is sent back unchanged.
// Same input rules and sentences as our own engine (server/trade/personal.js planChange). The answers have the same shape as
// there, so SkyX shows one panel for both.
//
// Stored copy (kv pte.personal.<trade account id>): { seq, snap, hits, day }. Written from the engine's answers, its reads and its
// PERSONAL_LIMITS_* events (server/pte/ingest.js hands them to onEvent inside its transaction). It is what the dashboard shows and
// what we fall back to when the engine does not answer. No schema change.
'use strict';

const crypto = require('crypto');
const ids = require('./ids');
const R = require('../rules');
const OURS = require('../trade/personal');
const { bad, clean } = require('../util');

const NA = Object.freeze({ available: false, why: 'Risk Settings are not available on this account.' });
const LIMIT_KEY = { lossLimit: 'dailyLossAmount', profitLock: 'dailyProfitAmount', maxTrades: 'maxTradesPerDay' };
const LIVE = ['active', 'paused'];
const UNCERTAIN = 'We could not confirm this with the trading engine. Check Risk Settings before trying again.';
const CHANGED = 'Your Risk Settings changed while you were saving. Check them and try again.';
const SENTENCE = {
  PERSONAL_VERSION_CONFLICT: CHANGED, PERSONAL_REQUEST_CONFLICT: CHANGED,
  PERSONAL_NOT_APPLICABLE: 'Risk Settings cannot be changed on this account yet. Try again after 00:00 UTC.'
};
const KEY = (taId) => 'pte.personal.' + taId;

const opts = { ttlMs: 4000, missingMs: 60000 };
const deps = {
  client: () => require('./client'),
  db: () => require('../db'),
  notify: (t, userId, title, body, go) => require('../core').notify(t, userId, title, body, go),
  now: () => new Date()
};
function configure(o) { for (const [k, v] of Object.entries(o || {})) { if (k in deps) deps[k] = v; else opts[k] = v; } }

const num = (v) => (v == null || v === '' || !Number.isFinite(+v) ? null : +v);
const r2 = (x) => Math.round(x * 100) / 100;
const msOf = (us) => (num(us) > 0 ? Math.floor(+us / 1000) : null);
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const money = (v) => (Math.round(v * 100) / 100).toFixed(2);

// ---------- pure helpers ----------
// the engine's snapshot as it stands at `now`: a due pending set applied, an ended lock or pause dropped, yesterday's count gone
function settle(rec, now = new Date()) {
  const s = isPlain(rec && rec.snap) ? rec.snap : { version: 1, current: {} };
  let current = isPlain(s.current) ? s.current : {}; let pending = isPlain(s.pending) ? s.pending : null; let effectiveUs = num(s.effectiveUs);
  if (pending && effectiveUs && msOf(effectiveUs) <= now.getTime()) { current = pending; pending = null; effectiveUs = null; }
  const today = R.utcDay(now); const fresh = !rec || !rec.day || rec.day === today;
  const pausedMs = msOf(s.pausedUntilUs);
  const lockMs = msOf(current.lockUntilUs);
  return {
    version: num(s.version) || 1, current, pending, effectiveUs,
    lockUntil: lockMs && lockMs > now.getTime() ? lockMs : null,
    pausedUntil: pausedMs && pausedMs > now.getTime() ? pausedMs : null,
    pauseReason: clean(s.pauseReason, 120) || '',
    trades: fresh ? num(s.tradesToday) : null,
    hits: fresh && rec && isPlain(rec.hits) ? rec.hits : {}
  };
}
// which control a pause reason names (the guide publishes no list of values, so words are matched; unknown: 'risk')
const whyOf = (reason) => (/LOSS/i.test(reason) ? 'loss' : /PROFIT/i.test(reason) ? 'profit' : /TRADE/i.test(reason) ? 'trades' : /LOCK/i.test(reason) ? 'out' : 'risk');
// the lock in force: { why, until: Date } or null (the one that ends last; Lock Me Out wins a tie), as trade/personal.js lockOf
function lockOf(v, now = new Date()) {
  const L = [];
  if (v.lockUntil) L.push({ why: 'out', until: new Date(v.lockUntil) });
  const max = num(v.current.maxTradesPerDay);
  if (v.pausedUntil && whyOf(v.pauseReason) !== 'out') L.push({ why: whyOf(v.pauseReason), until: new Date(v.pausedUntil) });
  else if (max != null && v.trades != null && v.trades >= max) L.push({ why: 'trades', until: R.utcMidnight(now, 1) });
  if (!L.length) return null; L.sort((a, b) => b.until - a.until); return L[0];
}
// pending changes as our panel reads them: only the fields that differ, null = turns off
function pendingOf(v) {
  if (!v.pending) return {};
  const out = {};
  for (const [f, k] of Object.entries(LIMIT_KEY)) { const a = num(v.current[k]); const b = num(v.pending[k]); if (a !== b) out[f] = b; }
  return out;
}
// ctx (from the account's engine state): { kind, sod, equity, positions, dll, maxLine, dayStartEquity, balance }
function firmOf(ctx) {
  const c = ctx || {}; const dll = num(c.dll) > 0 ? num(c.dll) : null;
  const maxRoom = num(c.maxLine) != null && num(c.dayStartEquity) != null ? r2(c.dayStartEquity - c.maxLine) : null;
  const bal = num(c.balance);
  return dll != null ? { lossCap: dll, capWhy: 'daily', dll, maxRoom } : maxRoom != null ? { lossCap: maxRoom, capWhy: 'max', dll, maxRoom } : { lossCap: bal, capWhy: 'balance', dll, maxRoom };
}
// the panel view (the shape of trade/personal.js viewOf). today / lossLeft / profitLeft only from the engine's own day start equity
function viewOf(rec, ctx, now = new Date()) {
  const v = settle(rec, now); const L = lockOf(v, now); const c = ctx || {};
  const base = num(c.sod); const eq = num(c.equity); const today = base != null && eq != null ? r2(eq - base) : null;
  const loss = num(v.current.dailyLossAmount); const profit = num(v.current.dailyProfitAmount); const pend = pendingOf(v);
  const dayLock = L && L.why !== 'out' ? { why: L.why, until: L.until.getTime() } : null;
  return {
    available: true, engine: 'pte', kind: c.kind || null,
    lossLimit: loss, profitLock: profit, maxTrades: num(v.current.maxTradesPerDay),
    pending: Object.keys(pend).length ? pend : null, pendingAt: Object.keys(pend).length ? msOf(v.effectiveUs) : null,
    locked: !!L, lock: L ? { why: L.why, title: OURS.TITLE[L.why] || 'Your Risk Settings', until: L.until.getTime(), msg: OURS.lockMsg(L, now) } : null,
    out: v.lockUntil ? { until: v.lockUntil, close: false } : null,
    dayLock, flatPending: !!(dayLock && (dayLock.why === 'loss' || dayLock.why === 'profit') && num(c.positions) > 0),
    hits: Object.keys(v.hits).map((k) => Object.assign({ control: k, title: OURS.TITLE[k] || 'Your Risk Settings' }, v.hits[k])), released: [],
    base, today, trades: v.trades,
    lossLine: loss != null && base != null ? r2(base - loss) : null,
    lossLeft: loss != null && today != null ? r2(loss + today) : null,
    profitLeft: profit != null && today != null ? r2(profit - today) : null,
    firm: firmOf(c),
    resetsAt: R.utcMidnight(now, 1).getTime()
  };
}
// the stored copy in the shape of a trade_personal row, for the dashboard (server/trader.js, trade/personal.js effective / lockOf)
function prow(rec, now = new Date()) {
  const v = settle(rec, now); const L = lockOf(v, now);
  return L ? { day: R.utcDay(now), lock_until: L.why === 'out' ? null : L.until, lock_why: L.why === 'out' ? null : L.why, out_until: L.why === 'out' ? L.until : null, pending: {}, released: {} } : null;
}

// ---------- the stored copy ----------
// In a transaction. seq: the event's account sequence (null: a read). An older answer never replaces a newer one.
// -> { rec, hit: the control that has just been reached, or null }
async function apply(t, taId, snap, { seq = null, now = deps.now() } = {}) {
  if (!isPlain(snap) || !isPlain(snap.current)) return { rec: null, hit: null };
  // the row exists before it is locked, so two first writes cannot both read nothing
  await t.q("INSERT INTO kv(k, v) VALUES($1, '{}'::jsonb) ON CONFLICT (k) DO NOTHING", [KEY(taId)]);
  const row = await t.one('SELECT v FROM kv WHERE k=$1 FOR UPDATE', [KEY(taId)]);
  const old = row && isPlain(row.v) && isPlain(row.v.snap) ? row.v : null;
  if (old) {
    if (seq != null && old.seq != null && seq <= old.seq) return { rec: old, hit: null };
    if (seq == null && (num(snap.version) || 1) < (num(old.snap.version) || 1)) return { rec: old, hit: null };
  }
  const today = R.utcDay(now);
  const rec = { seq: seq != null ? seq : old ? old.seq : null, snap, day: today, hits: old && old.day === today && isPlain(old.hits) ? Object.assign({}, old.hits) : {} };
  const before = old ? lockOf(settle(old, now), now) : null; const after = lockOf(settle(rec, now), now);
  let hit = null;
  if (after && ['loss', 'profit', 'trades'].includes(after.why) && !rec.hits[after.why] && !(before && before.why === after.why)) { rec.hits[after.why] = { at: now.toISOString() }; hit = after.why; }
  await t.q('UPDATE kv SET v=$2, updated_at=now() WHERE k=$1', [KEY(taId), JSON.stringify(rec)]);
  return { rec, hit };
}
async function stored(taId, q) {
  const row = await (q || deps.db()).one('SELECT v FROM kv WHERE k=$1', [KEY(taId)]);
  return row && isPlain(row.v) && isPlain(row.v.snap) ? row.v : null;
}
// { trade account id: a trade_personal-shaped row } for the accounts that are locked now (dashboard)
async function lockRows(taIds) {
  const out = {}; if (!taIds || !taIds.length) return out;
  const rows = await deps.db().all('SELECT k, v FROM kv WHERE k = ANY($1::text[])', [taIds.map(KEY)]);
  for (const r of rows) { const p = isPlain(r.v) ? prow(r.v) : null; if (p) out[r.k.slice(KEY('').length)] = p; }
  return out;
}
async function tell(t, ta, kind) {
  const title = OURS.TITLE[kind]; const acct = ta.fs_account || 'T' + ta.id;
  // LEG engine-v1 review item 4: the closes happen at market and count toward the account's rules, so no promise that it cannot fail
  const what = kind === 'trades' ? 'New trades are locked until 00:00 UTC. Your open positions stay open and still count toward your account\'s rules.'
    : 'Your open positions are being closed at market and new trades are locked until 00:00 UTC.';
  const own = kind === 'trades' ? 'This is your own setting, not a FundedSky rule: reaching it does not fail the account.'
    : 'This is your own setting, not a FundedSky rule: reaching it does not fail the account, but the closing trades count toward your account\'s rules like any other trade.';
  await deps.notify(t, ta.user_id, title + ' Reached', `${title} on ${acct} was reached. ${what} ${own}`, ta.fs_account ? 'account?acct=' + ta.fs_account : 'accounts');
}
const audit = (t, actor, ta, action, meta) => t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actor || null, action, 'T' + ta.id, JSON.stringify(Object.assign({ fsAccount: ta.fs_account || null, source: 'pte' }, meta))]);
// apply, and tell the trader once when a control has just been reached
async function save(t, ta, snap, o) {
  const r = await apply(t, ta.id, snap, o);
  if (r.hit) await tell(t, ta, r.hit);
  return r;
}

// PERSONAL_LIMITS_CHANGED / _REJECTED / _UPDATED / _REPLAYED, inside the ingester's transaction. A replay repeats an old
// decision, so it is not taken as the state now.
async function onEvent(t, ta, ev) {
  if (!ta || !ev || ev.type === 'PERSONAL_LIMITS_REPLAYED') return;
  const snap = ev.data && ev.data.state;
  const seq = Number.isSafeInteger(ev.sequence) && ev.sequence > 0 ? ev.sequence : null;
  cache.delete(+ta.id);
  await save(t, ta, snap, { seq, now: deps.now() });
}

// ---------- the engine ----------
const cache = new Map(); // trade account id -> { at, rec, missing }
function pathOf(ta) {
  if (!ta.ext_id || !ids.valid(ta.ext_id)) bad('This account is still being set up. Try again in a minute.', 409);
  return '/v1/accounts/' + encodeURIComponent(ta.ext_id) + '/personal-limits';
}
const asOf = (ta) => ({ role: 'trader', subject: ids.trader(ta.user_id) });
function refused(e) {
  const C = deps.client();
  if (!(e instanceof C.HttpError)) throw e;
  const code = (e.event && e.event.data && e.event.data.code) || e.code;
  if (SENTENCE[code]) bad(SENTENCE[code], 409);
  if (e.status === 429) bad('Too many requests. Wait a moment and try again.', 429);
  if (e.status === 400 || e.status === 422) bad('The trading engine did not accept that setting. Check the value and try again.', 400);
  bad('Risk Settings are not available right now. Try again in a moment.', 503);
}
// a fresh read, saved. Throws the client's error.
async function read(ta) {
  const r = await deps.client().call('GET', pathOf(ta), { as: asOf(ta) });
  const db = deps.db();
  const out = await db.tx((t) => save(t, ta, r.data, { seq: null, now: deps.now() }));
  cache.set(+ta.id, { at: Date.now(), rec: out.rec });
  return out.rec;
}
// The stored copy, refreshed from the engine at most every ttlMs. Never throws; null = not available on this account.
async function current(ta) {
  const c = cache.get(+ta.id);
  if (c && Date.now() - c.at < (c.missing ? opts.missingMs : opts.ttlMs)) return c.rec;
  try { return await read(ta); } catch (e) {
    let rec = null; try { rec = await stored(ta.id); } catch (err) { rec = null; }
    cache.set(+ta.id, { at: Date.now(), rec, missing: !rec });
    return rec;
  }
}
// acct.personal for SkyX
async function view(ta, ctx) {
  if (!ta || ta.status === 'provisioning' || !ta.ext_id) return NA;
  const rec = await current(ta);
  return rec ? viewOf(rec, ctx, deps.now()) : NA;
}

// one change at a time per account
const queue = new Map();
function serial(k, fn) {
  const p = (queue.get(k) || Promise.resolve()).then(fn);
  const q = p.catch(() => {}); queue.set(k, q); q.then(() => { if (queue.get(k) === q) queue.delete(k); });
  return p;
}
const usable = (ta) => { if (!LIVE.includes(ta.status)) bad('Risk Settings can only be changed on an account that can trade.', 409); };
// the set a change starts from: the pending one (what the engine will hold after midnight), else the current one; a lock in force
// is always kept (we never send a shorter one)
function baseSet(v) {
  const out = {};
  for (const [k, x] of Object.entries(v.pending || v.current)) if (x != null) out[k] = x;
  delete out.lockUntilUs;
  const lock = Math.max(num(v.current.lockUntilUs) || 0, num(v.pending && v.pending.lockUntilUs) || 0);
  if (v.lockUntil && lock) out.lockUntilUs = lock;
  return out;
}
const put = (set, f, v) => { const k = LIMIT_KEY[f]; if (v == null) delete set[k]; else set[k] = f === 'maxTrades' ? v : money(v); };
// sends the full desired set and returns the engine's confirmed state. A pending or unknown answer is retried once with the same
// request id (guide); after that the trader is told to check.
async function send(ta, version, limits, userId) {
  const C = deps.client(); const path = pathOf(ta);
  const body = { requestId: 'fs-risk-' + ta.id + '-' + crypto.randomBytes(8).toString('hex'), expectedVersion: version, limits };
  let res = null;
  for (let i = 0; i < 2 && !res; i++) {
    try { const r = await C.call('POST', path, { as: asOf(ta), body, read: false }); if (!r.pending) res = r; } catch (e) {
      if (e instanceof C.HttpError && e.uncertain) continue;
      cache.delete(+ta.id);
      return refused(e);
    }
  }
  cache.delete(+ta.id);
  const ev = res && res.data && res.data.event;
  if (ev && ev.type === 'PERSONAL_LIMITS_REJECTED') bad(SENTENCE[ev.data && ev.data.code] || 'The trading engine did not accept that setting. Check the value and try again.', 409);
  if (ev && ev.type === 'PERSONAL_LIMITS_CHANGED' && ev.data && isPlain(ev.data.state)) {
    const out = await deps.db().tx((t) => save(t, ta, ev.data.state, { seq: ev.sequence > 0 ? ev.sequence : null, now: deps.now() }));
    return { rec: out.rec, hit: out.hit, requestId: body.requestId };
  }
  // a replay, or no answer: only the engine's own read says what happened
  let rec = null; try { rec = await read(ta); } catch (e) { rec = null; }
  if (!rec || rec.snap.requestId !== body.requestId) { await deps.db().tx((t) => audit(t, userId, ta, 'trade.personal.uncertain', { requestId: body.requestId, limits })); bad(UNCERTAIN, 409); }
  return { rec, hit: null, requestId: body.requestId };
}
async function fresh(ta) { try { return await read(ta); } catch (e) { return refused(e); } }

// { lossLimit?, profitLock?, maxTrades? } number sets, null removes, missing keeps. -> { changes, hit, personal }
async function set(ta, input, ctx, userId) {
  usable(ta);
  return serial(ta.id, async () => {
    const now = deps.now(); const v = settle(await fresh(ta), now);
    const e = { loss_limit: num(v.current.dailyLossAmount), profit_lock: num(v.current.dailyProfitAmount), max_trades: num(v.current.maxTradesPerDay), pending: pendingOf(v) };
    const pl = OURS.planChange(e, input, firmOf(ctx), now);
    if (!pl.changes.length) return { changes: [], hit: null, personal: viewOf(await stored(ta.id), ctx, now) };
    const next = baseSet(v);
    for (const c of pl.changes) put(next, c.field, c.when === 'cancelled' ? c.from : c.to);
    const r = await send(ta, v.version, next, userId);
    await deps.db().tx((t) => audit(t, userId, ta, 'trade.personal.set', { changes: pl.changes, requestId: r.requestId }));
    return { changes: pl.changes, hit: r.hit ? [r.hit] : null, personal: viewOf(r.rec, ctx, deps.now()) };
  });
}
async function cancelPending(ta, field, ctx, userId) {
  const f = field == null || field === '' || field === 'all' ? null : LIMIT_KEY[field] ? field : bad('Choose a pending change to cancel.');
  usable(ta);
  return serial(ta.id, async () => {
    const now = deps.now(); const v = settle(await fresh(ta), now); const pend = pendingOf(v);
    const gone = {}; for (const k of Object.keys(pend)) if (!f || k === f) gone[k] = pend[k];
    if (!Object.keys(gone).length) bad('There is no pending change to cancel.', 409);
    const next = baseSet(v);
    for (const k of Object.keys(gone)) put(next, k, num(v.current[LIMIT_KEY[k]]));
    const r = await send(ta, v.version, next, userId);
    await deps.db().tx((t) => audit(t, userId, ta, 'trade.personal.pending_cancelled', { cancelled: gone, requestId: r.requestId }));
    return { personal: viewOf(r.rec, ctx, deps.now()) };
  });
}
// { duration: '1h' | '4h' | 'day', closePositions, confirm: 'LOCK' }. tidy(closePositions) runs once the engine holds the lock:
// it cancels opening orders and, when asked, closes positions -> { cancelled, closed, left }
async function lockMeOut(ta, input, ctx, userId, tidy) {
  const b = isPlain(input) ? input : {};
  if (!Object.prototype.hasOwnProperty.call(OURS.DUR, b.duration)) bad('Choose how long to lock: 1 Hour, 4 Hours or Until 00:00 UTC.');
  if (b.confirm !== 'LOCK') bad('Confirm Lock Me Out first.');
  usable(ta);
  return serial(ta.id, async () => {
    const now = deps.now(); const v = settle(await fresh(ta), now);
    const until = OURS.DUR[b.duration] ? new Date(now.getTime() + OURS.DUR[b.duration]) : R.utcMidnight(now, 1);
    if (v.lockUntil && until.getTime() <= v.lockUntil) bad(`You are already locked out until ${OURS.whenText(v.lockUntil, now)}. A lock can be extended, not shortened.`, 409);
    const next = baseSet(v); next.lockUntilUs = until.getTime() * 1000;
    const r = await send(ta, v.version, next, userId);
    const close = b.closePositions === true;
    let done = { cancelled: 0, closed: 0, left: 0 };
    // the lock is on whatever happens here
    if (tidy) { try { done = await tidy(close); } catch (e) { console.error('[pte] personal lock tidy T' + ta.id, e.message); done = { cancelled: 0, closed: 0, left: close ? 1 : 0 }; } }
    await deps.db().tx((t) => audit(t, userId, ta, 'trade.personal.lock_me_out', { duration: b.duration, until: until.toISOString(), extended: v.lockUntil ? new Date(v.lockUntil).toISOString() : null, closePositions: close, requestId: r.requestId, cancelled: done.cancelled, closed: done.closed, left: done.left }));
    const ctx2 = close ? Object.assign({}, ctx, { positions: done.left }) : ctx;
    return { personal: viewOf(r.rec, ctx2, deps.now()), closeFailed: done.left || 0 };
  });
}

module.exports = { onEvent, view, set, cancelPending, lockMeOut, lockRows, stored, apply, configure, settle, lockOf, viewOf, pendingOf, firmOf, prow, NA, KEY, _cache: cache };
