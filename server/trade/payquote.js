// Payout quote for a perps funded account (docs/plans/perps-conversion.md, "Funded"). Ported from Perpzy's reviewed
// apps/web/server/lib/payoutQuote.js and adapted to FundedSky's payout rows and statuses.
//
// Pure: no database, no clock. Every money value is whole micro-USD (BigInt, 6 decimals); floats only for the shares
// shown to the trader. Bad input throws (callers fail closed).
//
// - profit = equity - starting balance; cap = capPctFirst (5%) of the starting balance for payouts 1..capFirstN (3),
//   capPctLater (8%) after; requestable = min(profit, cap); trader share = requestable x split (cut to the micro-USD).
// - First payout: firstDays (3) profitable days, each day's end - start equity >= profDayPct (0.5%) of the starting balance.
// - Payout window: from funding, or from the most recent PAID payout (every paid payout closes the window, owner Dec 22 2026: leaving
//   profit behind no longer keeps an old window open; that day counts from the balance right after the payout; an old row without
//   balance_after closes nothing). When the window's profit is zero or less (losses since the payout), the best-day check has
//   nothing to judge and the carried-over profit can be requested under the other rules. Requested, approved
//   and failed payouts never close a window (they can still be denied or returned). Window profit = equity - the window's base (the
//   starting balance, or the balance right after the closing payout when that is higher) + gross of every counted payout requested
//   inside the window. Best day = highest day profit in the window; blocked when best day > bestDayPct (0.40) x window profit
//   (exactly at the limit passes).
// - daysBetween (7): a payout is requested at least this many UTC days after the previous counted payout on the account was requested
//   (requested, approved, paid or failed; denied and cancelled do not count).
// - monthCap ($20,000): the most paid to one trader (their share, all accounts) per UTC calendar month. account.monthPaid is what the
//   trader's other payouts this month already take (counted statuses); the trader's share is cut to what is left, and blocked when
//   that is under payoutMin. The Fee Back refund is the trader's own fee coming back and does not count toward it.
// - account.maxLine (optional): the max loss line. A payout never takes the balance to it: requestable <= equity - maxLine - $1.
//   (On a trailing line that has locked at the starting balance, the last dollar of profit stays in the account.)
// - newDay (default on; only an explicit false turns it off): after a payout, the next one needs one new profitable day
//   since that payout was requested. The payout's own day counts from the balance right after it; when a row has no
//   balance_after (old rows), its own day does not count at all (stricter than Perpzy, never looser).
// - Fee Back: the evaluation fee is added to the first payout (paid on top, not from the account).
// - payoutMin ($50) applies to the trader's share; the fee refund does not count toward it.
// - Statuses: requested/approved/paid/failed are counted (payout number); requested/approved/failed block a new request;
//   denied/cancelled are ignored; anything else throws.
//
// quoteFor: assigned by server/trade/bridge.js (perps-bridge lane). rules.js payoutQuote calls
// require('./trade/payquote').quoteFor(rules, account, opts) synchronously for perps accounts and must fail closed while it
// is still null (bridge not loaded) or when it throws.
'use strict';

const DEFAULTS = Object.freeze({ payoutMin: 50, bestDayPct: 0.4, newDay: true, firstDays: 3, profDayPct: 0.5, capPctFirst: 5, capPctLater: 8, capFirstN: 3, daysBetween: 7, monthCap: 20000 });
// what stays above the max loss line after a payout, in dollars
const LINE_KEEP = 1;
// one cent in micro-USD
const CENT_U = 10000n;
const KV_KEY = 'store.payouts.perps';
const COUNTED = ['requested', 'approved', 'paid', 'failed'];
const BLOCKING = ['requested', 'approved', 'failed'];
const IGNORED = ['denied', 'cancelled'];
const DECIMALS = 6;
const SCALE = 10n ** BigInt(DECIMALS);

function bad(msg) { return new TypeError('payquote: ' + msg); }

// Dollars (number, decimal string or whole-dollar BigInt) to micro-USD, digits past the 6th cut (never rounded up).
function toMicro(v) {
  if (typeof v === 'bigint') return v * SCALE;
  let s;
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw bad('not a finite number'); s = v.toFixed(DECIMALS + 2); }
  else if (typeof v === 'string') s = v.trim();
  else throw bad('not a decimal number');
  const m = /^(-)?(\d+)(?:\.(\d*))?$/.exec(s);
  if (!m) throw bad('not a decimal number: ' + String(v).slice(0, 40));
  const frac = (m[3] || '').padEnd(DECIMALS, '0').slice(0, DECIMALS);
  const n = BigInt(m[2]) * SCALE + BigInt(frac || '0');
  return m[1] ? -n : n;
}

// Micro-USD to a fixed 6-decimal string ('123.450000', '-0.000005').
function microText(u) {
  if (typeof u !== 'bigint') throw bad('microText needs a BigInt');
  const neg = u < 0n; const a = neg ? -u : u;
  return (neg ? '-' : '') + (a / SCALE).toString() + '.' + (a % SCALE).toString().padStart(DECIMALS, '0');
}
const usd = (u) => Number(microText(u));
const usdText = (n) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const numOf = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN);
const CHECK = {
  payoutMin: (v) => { const n = numOf(v); return Number.isFinite(n) && n >= 0 && n <= 1e9 ? n : undefined; },
  bestDayPct: (v) => { const n = numOf(v); return Number.isFinite(n) && n > 0 && n <= 1 ? n : undefined; },
  firstDays: (v) => { const n = numOf(v); return Number.isInteger(n) && n >= 0 && n <= 100 ? n : undefined; },
  profDayPct: (v) => { const n = numOf(v); return Number.isFinite(n) && n >= 0 && n <= 100 ? n : undefined; },
  capPctFirst: (v) => { const n = numOf(v); return Number.isFinite(n) && n > 0 && n <= 100 ? n : undefined; },
  capPctLater: (v) => { const n = numOf(v); return Number.isFinite(n) && n > 0 && n <= 100 ? n : undefined; },
  capFirstN: (v) => { const n = numOf(v); return Number.isInteger(n) && n >= 0 && n <= 1000 ? n : undefined; },
  daysBetween: (v) => { const n = numOf(v); return Number.isInteger(n) && n >= 0 && n <= 365 ? n : undefined; },
  // 0 = no monthly limit
  monthCap: (v) => { const n = numOf(v); return Number.isFinite(n) && n >= 0 && n <= 1e9 ? n : undefined; },
};
// Firm-wide payout limits (kv store.payouts.perps or DEFAULTS): never taken from an account's rule snapshot (withRules skips them)
const FIRM = ['daysBetween', 'monthCap'];

// kv value to a full settings object: each valid value kept, anything missing or invalid back to DEFAULTS.
// Only an explicit false turns newDay off.
function normalizeSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const k of Object.keys(CHECK)) { const v = CHECK[k](s[k]); out[k] = v === undefined ? DEFAULTS[k] : v; }
  out.newDay = s.newDay !== false;
  return out;
}

// kvGet(key) may be sync or async; a failing read throws (callers fail closed).
async function loadSettings(kvGet) {
  if (typeof kvGet !== 'function') throw bad('loadSettings needs kvGet');
  return normalizeSettings(await kvGet(KV_KEY));
}

// The account's rule snapshot wins over the kv defaults, key by key (rules may be the funded rule set or {funded: ...}).
// An invalid rule value is ignored (the kv value stays); newDay in the rules wins when it is a boolean, true or false.
function withRules(settings, rules) {
  const base = normalizeSettings(settings);
  const r = rules && typeof rules === 'object' ? (rules.funded && typeof rules.funded === 'object' ? rules.funded : rules) : {};
  for (const k of Object.keys(CHECK)) { if (FIRM.includes(k)) continue; const v = r[k] == null ? undefined : CHECK[k](r[k]); if (v !== undefined) base[k] = v; }
  if (typeof r.newDay === 'boolean') base.newDay = r.newDay;
  return base;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function dayOf(v, what) {
  let s;
  if (v instanceof Date) { if (isNaN(v)) throw bad('bad date in ' + what); s = v.toISOString().slice(0, 10); }
  else if (typeof v === 'string') s = v.slice(0, 10);
  else throw bad('bad day in ' + what);
  const t = DAY_RE.test(s) ? Date.parse(s + 'T00:00:00Z') : NaN;
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== s) throw bad('bad day in ' + what + ': ' + String(v).slice(0, 30));
  return s;
}
function timeOf(v) {
  const t = v instanceof Date ? v.getTime() : typeof v === 'string' || typeof v === 'number' ? new Date(v).getTime() : NaN;
  if (!Number.isFinite(t)) throw bad('bad requested_at on a payout');
  return t;
}

function computeQuote({ account, days = [], payouts = [], settings, feeRefundCents = 0, stop = '' } = {}) {
  const a = account;
  if (!a || typeof a !== 'object') throw bad('account is required');
  if (typeof a.kind !== 'string' || typeof a.phase !== 'string') throw bad('account.kind and account.phase must be strings');
  if (!Array.isArray(days) || !Array.isArray(payouts)) throw bad('days and payouts must be arrays');
  if (stop != null && typeof stop !== 'string') throw bad('stop must be a string');
  const S = normalizeSettings(settings);
  const today = dayOf(a.today, 'account.today');
  const startU = toMicro(a.startBalance);
  if (startU <= 0n) throw bad('account.startBalance must be above 0');
  const equityU = toMicro(a.equity);
  const split = a.splitPct;
  if (!Number.isInteger(split) || split < 1 || split > 100) throw bad('account.splitPct must be a whole percent (80 or 90)');
  const open = a.openPositions == null ? 0 : Array.isArray(a.openPositions) ? a.openPositions.length : a.openPositions;
  if (!Number.isInteger(open) || open < 0) throw bad('account.openPositions must be a count');
  if (a.feeBack != null && typeof a.feeBack !== 'boolean') throw bad('account.feeBack must be a boolean');
  let feeC;
  if (typeof feeRefundCents === 'bigint') feeC = feeRefundCents;
  else if (Number.isSafeInteger(feeRefundCents)) feeC = BigInt(feeRefundCents);
  else throw bad('feeRefundCents must be whole cents');
  if (feeC < 0n) throw bad('feeRefundCents must not be negative');
  const monthPaidU = a.monthPaid == null ? 0n : toMicro(a.monthPaid);
  if (monthPaidU < 0n) throw bad('account.monthPaid must not be negative');
  const lineU = a.maxLine == null ? null : toMicro(a.maxLine);

  // Day rows, oldest first. Today counts with the current equity. With no row for today: when the last row is still open
  // (end_equity null: the day roll was postponed) it is the current day; otherwise today starts at the last day's end.
  const rows = days.map((d) => {
    if (!d || typeof d !== 'object') throw bad('bad day row');
    const day = dayOf(d.day, 'days');
    if (day > today) throw bad('day row after account.today: ' + day);
    return { day, startU: toMicro(d.start_equity), endU: d.end_equity == null ? null : toMicro(d.end_equity) };
  }).sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : 0));
  for (let i = 1; i < rows.length; i++) if (rows[i].day === rows[i - 1].day) throw bad('two day rows for ' + rows[i].day);
  const lastRow = rows[rows.length - 1] || null;
  let current = today;
  if (!lastRow) rows.push({ day: today, startU, endU: null });
  else if (lastRow.day !== today) {
    if (lastRow.endU == null) current = lastRow.day;
    else rows.push({ day: today, startU: lastRow.endU, endU: null });
  }
  const per = rows.map((r) => ({ day: r.day, startU: r.startU, endU: r.day === current ? equityU : r.endU })).filter((r) => r.endU != null);
  // Day profits from fromDay on; that day counts from base (the balance right after a payout), or is left out when skip.
  const dayProfits = (fromDay, base, skip) => {
    const out = [];
    for (const r of per) {
      if (fromDay && r.day < fromDay) continue;
      if (fromDay && r.day === fromDay && skip) continue;
      const begin = fromDay && r.day === fromDay && base != null ? base : r.startU;
      out.push({ day: r.day, profitU: r.endU - begin });
    }
    return out;
  };

  const pays = payouts.map((p) => {
    if (!p || typeof p !== 'object') throw bad('bad payout row');
    if (IGNORED.includes(p.status)) return null;
    if (!COUNTED.includes(p.status)) throw bad('unknown payout status: ' + String(p.status).slice(0, 20));
    const at = timeOf(p.requested_at);
    const qd = p.quote && typeof p.quote === 'object' && p.quote.day != null ? dayOf(p.quote.day, 'payout quote.day') : null;
    return { status: p.status, at, day: qd || new Date(at).toISOString().slice(0, 10), grossU: p.gross == null ? 0n : toMicro(p.gross), afterU: p.balance_after == null ? null : toMicro(p.balance_after) };
  }).filter(Boolean).sort((x, y) => x.at - y.at);
  const blocking = pays.filter((p) => BLOCKING.includes(p.status));
  const seq = pays.length + 1;

  const profitU = equityU - startU;
  const capPct = seq <= S.capFirstN ? S.capPctFirst : S.capPctLater;
  const capU = (startU * BigInt(Math.round(capPct * 100))) / 10000n;
  let reqU = profitU <= 0n ? 0n : profitU < capU ? profitU : capU;
  let limitBy = reqU > 0n && reqU === capU && profitU > capU ? 'cap' : null;
  // the max loss line: the balance after the payout stays at least LINE_KEEP above it
  const roomU = lineU == null ? null : equityU - lineU - BigInt(LINE_KEEP) * SCALE;
  if (roomU != null && reqU > (roomU > 0n ? roomU : 0n)) { reqU = roomU > 0n ? roomU : 0n; limitBy = 'line'; }
  let traderU = (reqU * BigInt(split)) / 100n;
  // the monthly limit per trader (their share): what is left this UTC month
  const monthCapU = S.monthCap > 0 ? toMicro(S.monthCap) : null;
  const monthLeftU = monthCapU == null ? null : (monthCapU > monthPaidU ? monthCapU - monthPaidU : 0n);
  if (monthLeftU != null && traderU > monthLeftU) { traderU = monthLeftU; reqU = (traderU * 100n + BigInt(split) - 1n) / BigInt(split); limitBy = 'month'; }
  const feeU = seq === 1 && a.feeBack === true ? feeC * 10000n : 0n;
  const thresholdU = (startU * BigInt(Math.round(S.profDayPct * 100))) / 10000n;
  const minU = toMicro(S.payoutMin);
  const bestBp = BigInt(Math.round(S.bestDayPct * 10000));

  // The window: from the last paid payout, or from funding.
  // every paid payout closes the window (owner, Dec 22 2026); an old paid row without balance_after cannot (no base to count from)
  let closer = null;
  for (let i = pays.length - 1; i >= 0; i--) { const p = pays[i]; if (p.status === 'paid' && p.afterU != null) { closer = p; break; } }
  const windowDay = closer ? closer.day : null;
  const inWin = dayProfits(windowDay, closer ? closer.afterU : null, false);
  const withdrawnU = (closer ? pays.filter((p) => p.at > closer.at) : pays).reduce((s, p) => s + p.grossU, 0n);
  // profit carried over from before the window is not this window's profit (it would dilute the best-day rule)
  const winBaseU = closer && closer.afterU != null && closer.afterU > startU ? closer.afterU : startU;
  // payouts.balance_after is kept to the cent while balances carry micro-dollars, so right after a payout the window shows the
  // rounding (under half a cent) as "profit": a window under one cent either way is no profit, so the best-day rule (and the share
  // shown) waits for real trading instead of calling that rounding a 100% best day
  const windowRawU = equityU - winBaseU + withdrawnU;
  const windowProfitU = windowRawU < CENT_U && windowRawU > -CENT_U ? 0n : windowRawU;
  const profitableDays = inWin.filter((d) => d.profitU >= thresholdU).length;
  const bestU = inWin.reduce((m, d) => (d.profitU > m ? d.profitU : m), 0n);
  // Share in basis points, half up, from whole numbers (0.5333 for 16K of 30K).
  const shareBp = windowProfitU > 0n ? (bestU * 20000n + windowProfitU) / (2n * windowProfitU) : null;
  const bestShare = shareBp == null ? null : Number(shareBp) / 10000;

  // New profitable days since the last counted payout was requested.
  const last = pays[pays.length - 1] || null;
  // days since the previous counted payout was requested (UTC days), and the first day the next one may be requested
  const DAY_MS = 86400000;
  const gapDays = last ? Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(last.day + 'T00:00:00Z')) / DAY_MS) : null;
  const nextDay = last && S.daysBetween > 0 ? new Date(Date.parse(last.day + 'T00:00:00Z') + S.daysBetween * DAY_MS).toISOString().slice(0, 10) : null;
  const nextMonth = (() => { const d = new Date(today + 'T00:00:00Z'); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10); })();
  const newDays = last ? dayProfits(last.day, last.afterU, last.afterU == null).filter((d) => d.profitU >= thresholdU).length : null;

  const reasons = [];
  const add = (code, message, extra) => reasons.push(Object.assign({ code, message }, extra || {}));
  const pct = (n) => `${Math.round(n * 1000) / 10}%`;
  if (a.kind !== 'funded') add('not_funded', 'Payouts start once you have a funded account.');
  else {
    if (a.phase !== 'active') add('account_not_active', 'This account is not active, so it cannot request a payout.');
    if (stop) add('payouts_stopped', stop);
    if (blocking.length) {
      const failed = blocking.some((p) => p.status === 'failed');
      add('pending_payout', failed ? 'Your last payout could not be sent. Support will send it again or return it to your balance first.' : 'A payout request from this account is already in review. You can request the next one once it is paid.');
    }
    if (open > 0) add('open_positions', 'Close all open positions before you request a payout.', { count: open });
    if (seq === 1 && profitableDays < S.firstDays) add('profitable_days', `Your first payout needs ${S.firstDays} profitable days of at least ${S.profDayPct}% of your starting balance. You have ${profitableDays}.`, { count: profitableDays, needed: S.firstDays });
    if (last && S.newDay && newDays < 1) add('new_day_required', `After a payout, you need at least one new profitable day (${S.profDayPct}% of your starting balance or more) before you request the next one.`, { count: newDays, needed: 1 });
    if (windowProfitU > 0n && bestU * 10000n > windowProfitU * bestBp) add('best_day', `Your best day is ${pct(bestShare)} of the profit made in this payout window (since ${windowDay || 'funding'}); it can be at most ${pct(S.bestDayPct)}. Keep trading to bring it under ${pct(S.bestDayPct)}.`, { share: bestShare, limit: S.bestDayPct });
    if (last && S.daysBetween > 0 && gapDays < S.daysBetween) add('payout_gap', `Payouts on an account are at least ${S.daysBetween} days apart. Your last payout on this account was requested on ${last.day}, so the next one can be requested from ${nextDay}.`, { days: gapDays, needed: S.daysBetween, next: nextDay });
    if (monthLeftU != null && monthLeftU < minU) add('monthly_cap', `You have reached the limit of ${usdText(S.monthCap)} requested per calendar month (UTC, all your accounts). Your next payout can be requested from ${nextMonth}.`, { cap: S.monthCap, paid: usd(monthPaidU), next: nextMonth });
    else if (roomU != null && reqU <= 0n && profitU > 0n) add('max_loss_line', `A payout can't take your balance down to the max loss line of ${usdText(usd(lineU))}, and your equity is only ${usdText(usd(equityU - lineU > 0n ? equityU - lineU : 0n))} above it, so there is nothing to pay out yet.`, { line: usd(lineU) });
    else if (traderU < minU) add('below_minimum', `The minimum payout is ${usdText(S.payoutMin)} (your share).`, { min: S.payoutMin });
  }

  const quote = {
    eligible: reasons.length === 0,
    reasonsBlocked: reasons,
    day: today,
    equity: usd(equityU),
    profit: usd(profitU),
    cap: usd(capU),
    requestable: usd(reqU),
    split,
    sharePct: split / 100,
    traderUsdc: usd(traderU),
    feeRefundUsdc: usd(feeU),
    seq,
    profitableDays,
    requiredDays: seq === 1 ? S.firstDays : 0,
    bestDayProfit: usd(bestU),
    bestDayShare: bestShare,
    bestDayLimit: S.bestDayPct,
    windowStart: windowDay,
    windowProfit: usd(windowProfitU),
    windowDays: inWin.map((d) => ({ day: d.day, profit: usd(d.profitU) })),
    newDayRequired: S.newDay && !!last,
    daysSinceLastPayout: newDays,
    payoutMin: S.payoutMin,
    // the 7-day gap, the monthly limit per trader and the max loss line (null when not set)
    daysBetween: S.daysBetween, lastPayoutDay: last ? last.day : null, nextPayoutDay: nextDay, gapDays,
    monthCap: S.monthCap || null, monthPaid: usd(monthPaidU), monthLeft: monthLeftU == null ? null : usd(monthLeftU), nextMonth,
    maxLine: lineU == null ? null : usd(lineU), limitBy,
  };
  Object.defineProperty(quote, 'units', {
    value: Object.freeze({ equity: equityU, start: startU, profit: profitU, cap: capU, requestable: reqU, trader: traderU, feeRefund: feeU, windowProfit: windowProfitU, bestDay: bestU, threshold: thresholdU, min: minU, monthLeft: monthLeftU, line: lineU }),
    enumerable: false,
  });
  return quote;
}

module.exports = { DEFAULTS, LINE_KEEP, FIRM, KV_KEY, COUNTED, BLOCKING, computeQuote, normalizeSettings, loadSettings, withRules, toMicro, microText };
// Set by server/trade/bridge.js: (rules, account, opts) => quote, synchronous. null until the bridge loads (callers fail closed).
module.exports.quoteFor = null;
