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
// A good answer is kept for ttlMs so a dashboard reload or several callers share one engine call; a failure is remembered for ttlMs too
// (null straight away, so a page that reads twice, or many traders at once while the engine is down, do not wait each time).
// The engine call keeps its own retries; a caller waits at most WAIT_MS for it, then gets null (the call goes on and fills the cache).

const opts = { ttlMs: 5000, waitMs: 3000, call: (...a) => require('./client').call(...a), now: () => Date.now(), db: () => require('../db'), alertAt: () => require('./provision').ALERT_AT || 10 };
const PLATFORM_AS = () => ({ role: 'platform', subject: require('./ids').PLATFORM });
const CACHE = new Map();
const FLIGHT = new Map();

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
  return { equity, balance, upnl, positions: open.length, at: now, status: str(acc.status), reason: str(acc.statusReason) || '', mode: { operator: str(m.operator), platform: str(m.platform) }, sod: rk ? rk.base : null, floor: rk ? rk.max : null, daily: rk ? rk.daily : null, risk: rk };
}

async function fetchOne(ta) {
  const r = await opts.call('GET', '/v1/accounts/' + encodeURIComponent(ta.ext_id), { as: PLATFORM_AS() });
  const v = parse(r && r.data, opts.now()); if (!v) throw new Error('unexpected account shape');
  CACHE.set(String(ta.id), v);
  return v;
}

async function read(ta) {
  if (!canHold(ta)) return null;
  if (!ta.ext_id || !require('./ids').valid(ta.ext_id)) return null;
  if (CACHE.size > 5000) { const t = opts.now(); for (const [x, v] of CACHE) if (t - v.at >= opts.ttlMs) CACHE.delete(x); }
  const k = String(ta.id); const c = CACHE.get(k);
  if (c && opts.now() - c.at < opts.ttlMs) return c.fail ? null : c;
  let p = FLIGHT.get(k);
  if (!p) {
    p = fetchOne(ta).catch((e) => { console.error(`[pte] live equity of T${ta.id} not readable: ${(e && (e.code || e.message)) || e}`); CACHE.set(k, { fail: true, at: opts.now() }); return null; }).finally(() => FLIGHT.delete(k));
    FLIGHT.set(k, p);
  }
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
// -> { status, closed_reason, halt, engine } (engine: true when the engine's status replaced ours)
const HALT = 'HALT';
function effective(ta, v) {
  const x = { status: ta.status, closed_reason: ta.closed_reason || null, halt: false, engine: false };
  if (!isPte(ta) || !v || typeof v !== 'object' || !('status' in v)) return x;
  const m = v.mode || {}; const halt = [m.operator, m.platform].includes(HALT);
  if (x.status !== 'active') { if (x.status === 'paused' && halt) x.halt = true; return x; }
  const st = String(v.status || ''); const why = String(v.reason || '');
  if (st === 'FAILED') return Object.assign(x, { status: 'breached', engine: true, closed_reason: x.closed_reason || (/DAILY/.test(why) ? 'Daily loss limit' : /DRAWDOWN/.test(why) ? 'Max loss' : /MAINTENANCE/.test(why) ? 'Maintenance margin' : 'a trading rule') });
  if (st === 'PASSED') return Object.assign(x, { status: 'passed', engine: true });
  if (st === 'CLOSED') return Object.assign(x, { status: 'closed', engine: true });
  if (st === 'PAYOUT_REVIEW' && !ta.pay_lock) return Object.assign(x, { status: 'paused', engine: true, closed_reason: 'a payout is being reviewed' });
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

function reset() { CACHE.clear(); FLIGHT.clear(); }

module.exports = { read, many, view, parse, canHold, effective, openingOf, dayBase, withEngineMax, OPENING_TEXT, reset, _opts: opts, _cache: CACHE };
