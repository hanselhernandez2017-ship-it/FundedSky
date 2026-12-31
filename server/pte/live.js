'use strict';
// Live equity of engine (PTE) accounts for the trader dashboard, Sky and the Back Office account view.
// Positions on an engine account live on the engine only (server/pte/ingest.js never writes trade_positions), so the dashboard's
// equity, Daily Loss Left and Max Loss Room must come from the engine, as /api/trade does (server/pte/tradeapi.js sumOut): equity is the
// engine's own figure, else balance + unrealized P&L.
//
// read(ta) -> { equity, balance, upnl, positions, at, status, reason, mode, sod, floor }   the engine's numbers (positions: how many
//                                                        are open; the rest: parse())
//           -> null                                      not readable now (engine down, slow, not set up): callers show the numbers as
//                                                        not live and never fall back to the balance (that would overstate the room)
// Only an account that can hold positions is read (status active or paused); for the rest the closed balance is the equity.
//
// Engine requests (gap report row I): the platform subject has one REST budget (20 a second at the gateway, 15 in our client's
// bucket) shared with payouts, reconcile, provisioning and market data, so a dashboard view must not cost one GET per account:
//   1. Stream-fed cache. The ingester's WebSocket (server/pte/ingest.js) hands every account event to onStream(), which keeps the
//      newest sequence seen per account. A read is kept while (a) the account's stream subscription is confirmed and is the same
//      one as when the read was asked for (ingest.streamLive, ws.js liveness: a reconnect may have missed events), (b) no event
//      newer than the read's lastSequence has arrived, (c) no general trading control (sequence 0) came since, and (d) it is
//      younger than maxAgeMs (flat) or openMaxAgeMs (open positions). A flat account's equity is its balance, so the read stays
//      exact until the journal moves. Open positions are moved to the current engine mark (market.js quote, the same ticker
//      SkyX's remark() uses): equity and P&L change by qty x (mark now - mark in the read). A held market without a fresh mark
//      is never guessed: the read falls back to ttlMs.
//   2. Without the stream (another instance, not followed, reconnecting): a read is kept for ttlMs, as before.
//   3. Batched reads. Accounts that need a read wait batchMs and go out together: one GET /v1/accounts?traderId= per trader with
//      two or more of them, one GET /v1/accounts/{id} for a single one, and when the backlog (this batch plus the reads waiting
//      for our budget) is at least max(sweepMin, the last sweep's page count), one sweep
//      of every account (GET /v1/accounts?status=ACTIVE then PAYOUT_REVIEW, 500 a page, at most once per sweepEveryMs). An account
//      a list did not include (just passed or failed) is read on its own.
//   4. Our own budget. Single and per-trader reads take a slot in this file's bucket (rps a second, default 5) before the client's
//      bucket, at the client's 'market' priority (a viewer is waiting; trading and account work go first). Sweep pages skip ours
//      (one sweep replaces many reads) but still go through the client's. A read that waits too long in our bucket answers null
//      and is not remembered as a failure.
// A good answer is kept for ttlMs so a dashboard reload or several callers share one engine call; a failure is remembered for ttlMs too
// (null straight away, so a page that reads twice, or many traders at once while the engine is down, do not wait each time).
// The engine call keeps its own retries; a caller waits at most WAIT_MS for it, then gets null (the call goes on and fills the cache).
// stats() counts reads served from the stream-fed cache, from the ttl cache, and the engine requests by kind (Back Office, tests).

const opts = { ttlMs: 5000, waitMs: 3000, maxAgeMs: 60000, openMaxAgeMs: 30000, batchMs: 25, sweepMin: 8, sweepEveryMs: 5000, pageLimit: 500, rps: 5,
  call: (...a) => require('./client').call(...a), now: () => Date.now(), db: () => require('../db'), alertAt: () => require('./provision').ALERT_AT || 10,
  // 'conn:generation' while the stream holds a confirmed subscription for the account (null: not on the stream here)
  streamLive: (ext) => { try { return require('./ingest').streamLive(ext); } catch (e) { return null; } },
  // the engine's current mark for an engine instrument id, or null when it is not fresh (market.js quote: halted covers stale)
  markOf: (pid) => { try { const M = require('./market'); const id = M.ourId(pid); const q = id ? M.quote(id) : null; return q && !q.halted && Number(q.mark) > 0 ? Number(q.mark) : null; } catch (e) { return null; } },
  burst: 5, slotWaitMs: 2500 };
const PLATFORM_AS = () => ({ role: 'platform', subject: require('./ids').PLATFORM });
const PRIO = 'market';
const CACHE = new Map(); // ext_id -> { v, seq, at, live, epoch, pos: [{ pid, qty, mark }] } or { fail: true, at }
const FLIGHT = new Map(); // ext_id -> promise of the next answer
const SEEN = new Map(); // ext_id -> newest sequence the stream brought
let EPOCH = 0; // moves on each general trading control from the stream
const STATS = { stream: 0, ttl: 0, miss: 0, single: 0, trader: 0, sweepPages: 0, sweeps: 0, shed: 0 };

const num = (v) => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const isPte = (ta) => !!ta && ta.engine === 'pte';
// an account that can have open positions on the engine
const canHold = (ta) => isPte(ta) && (ta.status === 'active' || ta.status === 'paused');

// the engine's account object -> our numbers (null when it is not an account we can trust). Besides the money:
//   status, reason  the engine's own account status (ACTIVE, FAILED, PASSED, CLOSED, PAYOUT_REVIEW) and its reason code
//   mode            tradingMode { operator, platform } (OPEN, CLOSE_ONLY, HALT)
//   risk            the engine's v1 risk snapshot (acc.risk, server/pte/risk.js of), null when the engine sends none (risk is null on
//                   an older account until activation); then the fields below are null and callers use our mirror: the day start
//                   ingest keeps (DAY_ROLLED) and the line in the rules snapshot (server/pte/ingest.js trackLine / engineLine)
//   sod             the engine's day base for Daily Loss: risk.dailyLossBase (the higher of the adjusted day-opening balance and
//                   equity, our rule), else the higher of risk.startOfDayBalance and risk.startOfDayEquity
//   floor, daily    risk.maxLossLevel and risk.dailyLossLevel: the lines the engine enforces (null: disabled or not sent)
function parse(acc, now) {
  if (!acc || typeof acc !== 'object' || !Array.isArray(acc.positions)) return null;
  const open = acc.positions.filter((p) => p && num(p.qty));
  const balance = num(acc.balance); if (balance == null) return null;
  let upnl = num(acc.unrealizedPnl);
  if (upnl == null) { upnl = 0; for (const p of open) { const u = num(p.unrealizedPnl); if (u == null) return null; upnl += u; } }
  const equity = num(acc.equity) != null ? num(acc.equity) : balance + upnl;
  const m = acc.tradingMode && typeof acc.tradingMode === 'object' ? acc.tradingMode : {};
  const str = (v) => (typeof v === 'string' ? v : null);
  const rk = require('./risk').of(acc.risk);
  return { equity, balance, upnl, positions: open.length, at: now, status: str(acc.status), reason: str(acc.statusReason) || '', mode: { operator: str(m.operator), platform: str(m.platform) }, paused: acc.platformPaused === true ? 'platform' : acc.operatorPaused === true ? 'operator' : null, sod: rk ? rk.base : null, floor: rk ? rk.max : null, daily: rk ? rk.daily : null, risk: rk };
}

// the stream brought an event (ingest.js onStreamEvent, every well-formed one, before it is applied)
const CONTROL = /^(TRADING_MODE_SET|TRADING_CONTROL|MARKET_HALTED|MARKET_RESUMED)$/;
function onStream(ev) {
  if (!ev || typeof ev !== 'object') return;
  const seq = Number(ev.sequence);
  if (seq === 0) { if (CONTROL.test(String(ev.type || ''))) EPOCH++; return; }
  const id = ev.accountId; if (typeof id !== 'string' || !Number.isSafeInteger(seq) || seq < 0) return;
  if (!(SEEN.get(id) >= seq)) SEEN.set(id, seq);
  if (SEEN.size > 50000) SEEN.clear();
}

// a read we can still use as it is, moved to the current marks, or null
function fresh(ext, e, t) {
  if (!e) return null;
  const age = t - e.at;
  if (e.fail) return age < opts.ttlMs ? e : null;
  const streamOk = !!e.live && e.epoch === EPOCH && !((SEEN.get(ext) || 0) > e.seq) && opts.streamLive(ext) === e.live;
  const moved = e.pos.length ? remark(e, t) : e.v;
  if (streamOk && moved && age < (e.pos.length ? opts.openMaxAgeMs : opts.maxAgeMs)) { if (age >= opts.ttlMs) STATS.stream++; else STATS.ttl++; return moved; }
  if (age < opts.ttlMs) { STATS.ttl++; return moved || e.v; }
  return null;
}
// open positions at the engine's current mark: equity and upnl move by qty x (mark now - mark in the read); null without a mark
function remark(e, t) {
  let d = 0;
  for (const p of e.pos) { const m = opts.markOf(p.pid); if (m == null) return null; d += p.qty * (m - p.mark); }
  if (!d) return e.v;
  return Object.assign({}, e.v, { equity: e.v.equity + d, upnl: e.v.upnl + d, at: t });
}
// keep an engine account object; live: the stream's subscription token when the read was asked for (null: not on the stream)
function keep(acc, live) {
  const v = parse(acc, opts.now()); if (!v) return null;
  const ext = String(acc.accountId || ''); const seq = Number(acc.lastSequence);
  const pos = []; let ok = true;
  for (const p of acc.positions) {
    const q = num(p && p.qty); if (!q) continue;
    const mk = num(p.markPrice); if (mk == null || typeof p.instrumentId !== 'string') { ok = false; continue; }
    pos.push({ pid: p.instrumentId, qty: q, mark: mk });
  }
  // without a sequence or a mark for every position the read is good for ttlMs only
  const trusted = live && ok && Number.isSafeInteger(seq) && seq >= 0 && opts.streamLive(ext) === live;
  const e = { v, seq: Number.isSafeInteger(seq) ? seq : -1, at: v.at, live: trusted ? live : null, epoch: EPOCH, pos: ok ? pos : [] };
  if (ext) CACHE.set(ext, e);
  return e;
}

// ---------- batched engine reads ----------
const WANT = new Map(); // ext_id -> { ta, live, done: [fn] }
let flushT = null; let lastSweep = -Infinity; let lastPages = 2;
// our budget: opts.rps reads a second with a burst of opts.burst, oldest first; a read waiting over slotWaitMs gives up (false)
const PACE = { tokens: null, at: 0, q: [], timer: null };
function pump() {
  const t = Date.now(); if (PACE.tokens === null) { PACE.tokens = opts.burst; PACE.at = t; }
  PACE.tokens = Math.min(opts.burst, PACE.tokens + ((t - PACE.at) * opts.rps) / 1000); PACE.at = t;
  while (PACE.q.length && t - PACE.q[0].at > opts.slotWaitMs) PACE.q.shift().res(false);
  while (PACE.q.length && PACE.tokens >= 1) { PACE.tokens -= 1; PACE.q.shift().res(true); }
  if (PACE.q.length && !PACE.timer) { PACE.timer = setTimeout(() => { PACE.timer = null; pump(); }, Math.max(5, Math.ceil(((1 - PACE.tokens) * 1000) / opts.rps))); if (PACE.timer.unref) PACE.timer.unref(); }
}
const traderOf = (ta) => { try { return ta.user_id != null ? require('./ids').trader(ta.user_id) : null; } catch (e) { return null; } };
function settle(ext, v) { const w = WANT.get(ext); if (!w) return; WANT.delete(ext); for (const f of w.done) f(v); }
// quiet: nothing reached the engine or it only said "slow down" (our budget, the client's queue, a 429): answer null, remember nothing
function fail(ext, e, quiet) {
  if (e && e.code === 'RATE_LIMITED') { STATS.shed++; quiet = true; }
  if (!quiet) { console.error(`[pte] live equity of ${ext} not readable: ${(e && (e.code || e.message)) || e}`); CACHE.set(ext, { fail: true, at: opts.now() }); }
  settle(ext, null);
}
function enqueue(ta) {
  const ext = ta.ext_id; let w = WANT.get(ext);
  if (!w) { w = { ta, live: opts.streamLive(ext) || null, done: [], sent: false }; WANT.set(ext, w); }
  const p = new Promise((res) => w.done.push(res));
  if (!flushT) { flushT = setTimeout(flush, opts.batchMs); if (flushT.unref) flushT.unref(); }
  return p;
}
async function flush() {
  flushT = null;
  const items = [...WANT.values()].filter((w) => !w.sent); if (!items.length) return;
  for (const w of items) w.sent = true;
  const groups = new Map(); const singles = [];
  for (const w of items) { const t = traderOf(w.ta); if (!t) singles.push(w); else { if (!groups.has(t)) groups.set(t, []); groups.get(t).push(w); } }
  // the backlog: this batch and the reads still waiting for our budget; a sweep pays off once it is at least its own page count
  const t = opts.now(); const backlog = groups.size + singles.length + PACE.q.length;
  if (backlog >= Math.max(opts.sweepMin, lastPages) && t - lastSweep >= opts.sweepEveryMs) return sweep([...WANT.values()]);
  for (const w of singles) single(w);
  for (const [tid, L] of groups) { if (L.length === 1) single(L[0]); else byTrader(tid, L); }
}
async function slot() { const ok = await new Promise((res) => { PACE.q.push({ at: Date.now(), res }); pump(); }); if (!ok) STATS.shed++; return ok; }
async function single(w) {
  const ext = w.ta.ext_id;
  if (!(await slot())) return fail(ext, null, true);
  if (WANT.get(ext) !== w || w.reading) return;
  w.reading = true; STATS.single++;
  try {
    const r = await opts.call('GET', '/v1/accounts/' + encodeURIComponent(ext), { as: PLATFORM_AS(), prio: PRIO });
    const acc = r && r.data; const e = acc && typeof acc === 'object' ? keep(Object.assign({ accountId: ext }, acc), w.live) : null;
    if (!e) throw new Error('unexpected account shape');
    settle(ext, e.v);
  } catch (err) { fail(ext, err); }
}
// every account of one trader in one read; ours that it did not include are read on their own
async function byTrader(tid, L) {
  if (!(await slot())) { for (const w of L) fail(w.ta.ext_id, null, true); return; }
  L = L.filter((w) => WANT.get(w.ta.ext_id) === w); if (!L.length) return;
  STATS.trader++;
  let list;
  try { const r = await opts.call('GET', '/v1/accounts', { as: PLATFORM_AS(), prio: PRIO, query: { traderId: tid, limit: opts.pageLimit } }); list = Array.isArray(r && r.data) ? r.data : null; if (!list) throw new Error('unexpected account list'); }
  catch (err) { for (const w of L) fail(w.ta.ext_id, err); return; }
  const live = new Map(L.map((w) => [w.ta.ext_id, w.live]));
  for (const acc of list) { if (!acc || typeof acc.accountId !== 'string') continue; const e = keep(acc, live.has(acc.accountId) ? live.get(acc.accountId) : opts.streamLive(acc.accountId)); if (e && live.has(acc.accountId)) settle(acc.accountId, e.v); }
  for (const w of L) if (WANT.has(w.ta.ext_id)) single(w);
}
// every account that can hold positions, a page at a time (ACTIVE, then PAYOUT_REVIEW)
async function sweep(items) {
  lastSweep = opts.now(); STATS.sweeps++;
  for (const w of items) w.sent = true;
  const live = new Map(items.map((w) => [w.ta.ext_id, w.live]));
  let pages = 0;
  try {
    for (const status of ['ACTIVE', 'PAYOUT_REVIEW']) {
      let after = '';
      for (let n = 0; n < 200; n++) {
        const q = { status, limit: opts.pageLimit }; if (after) q.after = after;
        const r = await opts.call('GET', '/v1/accounts', { as: PLATFORM_AS(), prio: PRIO, query: q }); pages++; STATS.sweepPages++;
        const list = Array.isArray(r && r.data) ? r.data : null; if (!list) throw new Error('unexpected account list');
        for (const acc of list) { if (!acc || typeof acc.accountId !== 'string') continue; const e = keep(acc, live.has(acc.accountId) ? live.get(acc.accountId) : opts.streamLive(acc.accountId)); if (e && live.has(acc.accountId)) settle(acc.accountId, e.v); }
        if (list.length < opts.pageLimit) break;
        after = list[list.length - 1].accountId;
      }
    }
  } catch (err) { console.error('[pte] live sweep stopped after ' + pages + ' pages: ' + ((err && (err.code || err.message)) || err)); }
  lastPages = Math.max(1, pages);
  for (const w of items) if (WANT.has(w.ta.ext_id)) single(w);
}

async function read(ta) {
  if (!canHold(ta)) return null;
  if (!ta.ext_id || !require('./ids').valid(ta.ext_id)) return null;
  const t = opts.now();
  if (CACHE.size > 20000) for (const [x, e] of CACHE) if (t - e.at >= Math.max(opts.ttlMs, opts.maxAgeMs)) CACHE.delete(x);
  const ext = ta.ext_id; const hit = fresh(ext, CACHE.get(ext), t);
  if (hit) return hit.fail ? null : hit;
  STATS.miss++;
  let p = FLIGHT.get(ext);
  if (!p) { p = enqueue(ta).finally(() => FLIGHT.delete(ext)); FLIGHT.set(ext, p); }
  let timer; const late = new Promise((res) => { timer = setTimeout(() => res(null), opts.waitMs); });
  try { return await Promise.race([p, late]); } finally { clearTimeout(timer); }
}

// { [trade account id]: read(ta) } for every engine account that can hold positions, read in parallel, and { opening } for every engine
// account still being opened (see openingOf); the rest are left out
async function many(tas) {
  const all = Array.isArray(tas) ? tas : Object.values(tas || {}); const L = all.filter(canHold);
  const out = {}; await Promise.all([...L.map(async (ta) => { out[ta.id] = await read(ta).catch(() => null); }), openingOf(all).then((o) => Object.assign(out, o)).catch(() => {})]);
  return out;
}

// Engine accounts still being opened (trade_accounts.status 'provisioning', server/pte/provision.js): { [id]: { opening } } where opening is
//   'opening'  the request is queued or the engine is still opening it (normally under a minute)
//   'setup'    the engine refused it (pte_provision 'failed'), it is still not open after provision.ALERT_AT tries (staff were alerted
//              then), or there is no opening request at all (nothing would ever open it). Staff fix it from the Trading Engine page.
// The trader's words for each opening state, the same on the dashboard (server/trader.js) and in SkyX (server/pte/tradeapi.js state)
const OPENING_TEXT = Object.freeze({
  opening: { name: 'Opening', reason: 'This account is being opened on the trading platform. It usually takes under a minute.' },
  setup: { name: 'Setup Problem', reason: 'We could not finish opening this account on the trading platform. Our team has been alerted and is fixing it.' }
});
async function openingOf(tas) {
  const ids = (Array.isArray(tas) ? tas : Object.values(tas || {})).filter((ta) => isPte(ta) && ta.status === 'provisioning').map((ta) => ta.id);
  if (!ids.length) return {};
  const rows = await opts.db().all('SELECT acct_id, status, tries FROM pte_provision WHERE acct_id = ANY($1::bigint[])', [ids]);
  const at = opts.alertAt(); const out = {};
  for (const id of ids) { const r = rows.find((x) => String(x.acct_id) === String(id)); out[id] = { opening: !r || r.status === 'failed' || Number(r.tries) >= at ? 'setup' : 'opening' }; }
  return out;
}

// The status the trader sees, by the same rule as SkyX (server/pte/tradeapi.js effective): our mirrored status wins when it is not
// active (a risk pause, a breach already mirrored, closed); while it is active the engine's own read wins (a breach, pass or close the
// journal has not brought yet, a payout under review, a halt or close-only mode). v: read()'s answer (null: not read, ours stands).
// -> { status, closed_reason, halt, pause, engine } (engine: true when the engine's status replaced ours)
//   halt   the engine refuses every order on the account but cancels (an account HALT mode, or a full pause: PAUSE_TRADING by us,
//          platformPaused, or the operator's, operatorPaused; guide: a staff pause takes precedence over close-only exits)
//   pause  true when that is a full pause, not a halt (the trader's words differ: STOP_TEXT)
const HALT = 'HALT';
// what the trader reads while the account takes no orders but cancels (dashboard, SkyX banner and refusals; SUP review rows 1, 3, 5)
const STOP_TEXT = Object.freeze({
  halt: 'Trading on this account is halted right now. You can cancel waiting orders, but no orders can be placed, changed, closed or filled until it reopens.',
  pause: 'Trading on this account is paused right now. You can cancel waiting orders, but no orders can be placed, changed or closed until it reopens.'
});
function effective(ta, v) {
  const x = { status: ta.status, closed_reason: ta.closed_reason || null, halt: false, pause: false, engine: false };
  if (!isPte(ta) || !v || typeof v !== 'object' || !('status' in v)) return x;
  const m = v.mode || {}; const halt = [m.operator, m.platform].includes(HALT); const full = !halt && !!v.paused;
  if (x.status !== 'active') { if (x.status === 'paused' && (halt || full)) Object.assign(x, { halt: true, pause: full }); return x; }
  const st = String(v.status || ''); const why = String(v.reason || '');
  if (st === 'FAILED') return Object.assign(x, { status: 'breached', engine: true, closed_reason: x.closed_reason || (/DAILY/.test(why) ? 'Daily loss limit' : /DRAWDOWN/.test(why) ? 'Max loss' : /MAINTENANCE/.test(why) ? 'Maintenance margin' : 'a trading rule') });
  if (st === 'PASSED') return Object.assign(x, { status: 'passed', engine: true });
  if (st === 'CLOSED') return Object.assign(x, { status: 'closed', engine: true });
  if (st === 'PAYOUT_REVIEW' && !ta.pay_lock) return Object.assign(x, { status: 'paused', engine: true, closed_reason: 'a payout is being reviewed' });
  // a full pause blocks closes too, so it wins over a payout's Close Only as a halt does
  if (full) return Object.assign(x, { status: 'paused', engine: true, closed_reason: v.paused === 'platform' ? 'Paused by FundedSky' : 'trading is paused', halt: true, pause: true });
  const mode = halt ? HALT : [m.operator, m.platform].find((y) => y && y !== 'OPEN');
  if (ta.pay_lock && mode !== HALT) return x;
  if (mode) return Object.assign(x, { status: 'paused', engine: true, closed_reason: mode === HALT ? 'trading is halted' : 'close-only mode', halt: mode === HALT });
  return x;
}

// The day's base for Daily Loss, one rule for the dashboard (server/trader.js perpsLive), SkyX (server/pte/tradeapi.js rulesOut) and
// the Back Office account card (server/perpsw.js engineView). v: read()'s answer or null; eq: the equity to fall back on when we have
// no day start at all. -> { dse, stale, src }
//   src 'engine'  the engine's risk snapshot on the account read gave the day base (risk.dailyLossBase): used as it is, never stale
//   src 'ours'    our mirrored day start (ingest sets day_start_equity / day_start_at on DAY_ROLLED); stale when it is not from today's
//                 UTC day on an engine account that can trade, so Daily Loss Left and its level are not shown from yesterday's base
function dayBase(ta, v, eq, now) {
  const R = require('../rules');
  if (v && v.sod != null) return { dse: v.sod, stale: false, src: 'engine' };
  const dse = ta.day_start_equity != null ? Number(ta.day_start_equity) : R.dayStartEquity(ta.balance, eq);
  const stale = canHold(ta) && !(ta.day_start_at && new Date(ta.day_start_at) >= R.utcMidnight(now || new Date()));
  return { dse, stale, src: 'ours' };
}
// The rule snapshot with the engine's own lines from the account read (v: read()'s answer, its risk snapshot), else as stored.
//   lines.max    risk.maxLossLevel
//   lines.daily  risk.dailyLossLevel while the plan has a daily loss limit (rules.perpsLines uses it in place of base - dll)
//   trail        on a trailing line: high = the engine's peak for its drawdown type (CLOSED_BALANCE_TRAILING: peakClosedBalance,
//                TRAILING: peakEquity; EOD_TRAILING keeps our day-roll peak, the engine has no field for it), never below ours when
//                the engine's history is partial (historyComplete false); locked from risk.trailingLocked when it says
// -> { S, src }  src 'engine': the max loss line is the engine's, from this read or from the last snapshot ingest stored (rules.risk,
//                server/pte/ingest.js trackLine); 'calculated': our line from the engine's config (ingest engineLine)
function withEngineMax(S, v) {
  const sr = S && S.risk && typeof S.risk === 'object' ? S.risk : null;
  const storedSrc = sr && sr.max != null && S.lines && Number(S.lines.max) === Number(sr.max) ? 'engine' : 'calculated';
  if (!(v && (v.floor != null || v.daily != null || v.risk))) return { S, src: storedSrc };
  const L = Object.assign({}, (S && S.lines) || {});
  if (v.floor != null) L.max = v.floor;
  if (v.daily != null && Number(S && S.dll) > 0) L.daily = v.daily;
  const out = Object.assign({}, S, { lines: L });
  const rk = v.risk; const R = require('../rules');
  if (rk && S && R.isTrail(S)) {
    const T = Object.assign({}, S.trail && typeof S.trail === 'object' ? S.trail : {}); const type = (S.pte && S.pte.type) || null;
    const hi = type === 'CLOSED_BALANCE_TRAILING' ? rk.peakClosed : type === 'TRAILING' ? rk.peakEq : null;
    if (hi != null) T.high = rk.historyComplete === false && Number(T.high) > hi ? Number(T.high) : hi;
    if (rk.locked === true) T.locked = T.locked || (rk.asOfUs ? new Date(Math.floor(rk.asOfUs / 1000)).toISOString() : new Date(opts.now()).toISOString());
    else if (rk.locked === false) T.locked = null;
    out.trail = T;
  }
  return { S: out, src: v.floor != null ? 'engine' : storedSrc };
}

// What the dashboard shows for a trade account. P: our engine's positions (trade_positions) for an 'fs' account.
// L: many()'s answer ({} or undefined when nothing was read). -> { eq, live, open, unknown }
//   unknown: an engine account that may hold positions but could not be read; eq is the balance only so the maths does not break,
//   and the caller must not show room or loss left from it.
function view(ta, L) {
  const bal = Number(ta.balance);
  if (!canHold(ta)) return null;
  const v = L ? L[ta.id] : undefined;
  if (!v || !('equity' in v)) return { eq: bal, live: false, open: false, unknown: true };
  return { eq: v.equity, live: v.positions > 0, open: v.positions > 0, unknown: false };
}

function reset() { CACHE.clear(); FLIGHT.clear(); SEEN.clear(); for (const w of WANT.values()) for (const f of w.done) f(null); WANT.clear(); if (flushT) clearTimeout(flushT); flushT = null; for (const x of PACE.q) x.res(false); PACE.q = []; PACE.tokens = null; if (PACE.timer) clearTimeout(PACE.timer); PACE.timer = null; lastSweep = -Infinity; lastPages = 2; for (const k of Object.keys(STATS)) STATS[k] = 0; }
const stats = () => Object.assign({}, STATS, { cached: CACHE.size, seen: SEEN.size, epoch: EPOCH });

module.exports = { read, many, view, parse, canHold, effective, openingOf, dayBase, withEngineMax, onStream, stats, OPENING_TEXT, STOP_TEXT, reset, _opts: opts, _cache: CACHE };
