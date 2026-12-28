'use strict';
// Live equity of engine (PTE) accounts for the trader dashboard, Sky and the Back Office account view.
// Positions on an engine account live on the engine only (server/pte/ingest.js never writes trade_positions), so the dashboard's
// equity, Daily Loss Left and Max Loss Room must come from the engine, as /api/trade does (server/pte/tradeapi.js sumOut): equity is the
// engine's own figure, else balance + unrealized P&L.
//
// read(ta) -> { equity, balance, upnl, positions, at }   the engine's numbers (positions: how many are open)
//           -> null                                      not readable now (engine down, slow, not set up): callers show the numbers as
//                                                        not live and never fall back to the balance (that would overstate the room)
// Only an account that can hold positions is read (status active or paused); for the rest the closed balance is the equity.
// A good answer is kept for ttlMs so a dashboard reload or several callers share one engine call; a failure is remembered for ttlMs too
// (null straight away, so a page that reads twice, or many traders at once while the engine is down, do not wait each time).
// The engine call keeps its own retries; a caller waits at most WAIT_MS for it, then gets null (the call goes on and fills the cache).

const opts = { ttlMs: 5000, waitMs: 3000, call: (...a) => require('./client').call(...a), now: () => Date.now() };
const PLATFORM_AS = () => ({ role: 'platform', subject: require('./ids').PLATFORM });
const CACHE = new Map();
const FLIGHT = new Map();

const num = (v) => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const isPte = (ta) => !!ta && ta.engine === 'pte';
// an account that can have open positions on the engine
const canHold = (ta) => isPte(ta) && (ta.status === 'active' || ta.status === 'paused');

// the engine's account object -> our numbers (null when it is not an account we can trust)
function parse(acc, now) {
  if (!acc || typeof acc !== 'object' || !Array.isArray(acc.positions)) return null;
  const open = acc.positions.filter((p) => p && num(p.qty));
  const balance = num(acc.balance); if (balance == null) return null;
  let upnl = num(acc.unrealizedPnl);
  if (upnl == null) { upnl = 0; for (const p of open) { const u = num(p.unrealizedPnl); if (u == null) return null; upnl += u; } }
  const equity = num(acc.equity) != null ? num(acc.equity) : balance + upnl;
  return { equity, balance, upnl, positions: open.length, at: now };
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

// { [trade account id]: read(ta) } for every engine account that can hold positions (others are left out), read in parallel
async function many(tas) {
  const L = (Array.isArray(tas) ? tas : Object.values(tas || {})).filter(canHold);
  const out = {}; await Promise.all(L.map(async (ta) => { out[ta.id] = await read(ta).catch(() => null); }));
  return out;
}

// What the dashboard shows for a trade account. P: our engine's positions (trade_positions) for an 'fs' account.
// L: many()'s answer ({} or undefined when nothing was read). -> { eq, live, open, unknown }
//   unknown: an engine account that may hold positions but could not be read; eq is the balance only so the maths does not break,
//   and the caller must not show room or loss left from it.
function view(ta, L) {
  const bal = Number(ta.balance);
  if (!canHold(ta)) return null;
  const v = L ? L[ta.id] : undefined;
  if (!v) return { eq: bal, live: false, open: false, unknown: true };
  return { eq: v.equity, live: v.positions > 0, open: v.positions > 0, unknown: false };
}

function reset() { CACHE.clear(); FLIGHT.clear(); }

module.exports = { read, many, view, parse, canHold, reset, _opts: opts, _cache: CACHE };
