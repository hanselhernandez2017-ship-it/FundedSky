// Per-account Analytics for SkyX (perps) accounts: GET /api/trader/accounts/:id/analytics and its CSV export.
// Everything is computed from the account's own records, on both engines: trade_fills (our engine's and the mirrored PTE fills),
// trade_days (day start equity and funding; both engines write it), trade_funding (our engine, for the last 24 hours) and the
// live equity and rule lines the dashboard already shows (trader.perpsLive). Days are UTC. Nothing here is estimated or made up:
// a figure that cannot be computed is null and the page shows a dash.
// A trading day is a trade_days row with a fill (trades > 0), as the rules and the dashboard count it (bridge.mirror, days_traded).
// Engine (PTE) accounts: the All Time realized P&L, fees, funding and trade counts are the engine's own (GET /v1/accounts/{id}/stats);
// when that cannot be read, and for the 7 and 30 day ranges (the engine has lifetime figures only), they are our mirrored history
// and the range says source 'history' for the page's "From trade history" note.
'use strict';
const db = require('./db');
const core = require('./core');
const R = require('./rules');
const { bad } = require('./util');
const { roundTrips, marketLabel } = require('./journal_perps');

const DAY = 86400000;
const YEAR = 365; // crypto trades every day
const MIN_DAYS = 5; // Sharpe, Sortino and Calmar are not shown on fewer daily returns than this
const RANGES = { 7: 7, 30: 30, all: 0 };
const BUCKETS = [['<1m', 60000], ['1–5m', 300000], ['5–15m', 900000], ['15m–1h', 3600000], ['1–4h', 14400000], ['4–24h', DAY], ['>24h', Infinity]];
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100 || 0);
const sum = (L) => L.reduce((s, v) => s + v, 0);
const mean = (L) => (L.length ? sum(L) / L.length : null);
const dayStr = (t) => new Date(t).toISOString().slice(0, 10);
const addDays = (d, n) => dayStr(Date.parse(d + 'T12:00:00Z') + n * DAY);

// ---------- maths (pure; tools/qa/analytics.test.js) ----------
// returns: daily returns as fractions (0.01 = 1%). Risk-free rate 0, annualised by the square root of 365.
function sharpe(returns) {
  if (returns.length < MIN_DAYS) return null;
  const m = mean(returns); const sd = Math.sqrt(sum(returns.map((v) => (v - m) ** 2)) / (returns.length - 1));
  return sd > 1e-12 ? (m / sd) * Math.sqrt(YEAR) : null;
}
// downside deviation: root mean square of the losing days, over all days
function sortino(returns) {
  if (returns.length < MIN_DAYS) return null;
  const dd = Math.sqrt(sum(returns.map((v) => Math.min(0, v) ** 2)) / returns.length);
  return dd > 1e-12 ? (mean(returns) / dd) * Math.sqrt(YEAR) : null;
}
// drawdown after each day, from the compounded returns: 0 at a new high, -0.05 is 5% below the peak. A payout never counts as one.
function drawdowns(returns) {
  let v = 1; let peak = 1;
  return returns.map((r) => { v *= 1 + r; peak = Math.max(peak, v); return v / peak - 1; });
}
const maxDrawdown = (returns) => Math.max(0, ...drawdowns(returns).map((d) => -d));
// annualised average daily return over the largest drawdown
function calmar(returns) {
  if (returns.length < MIN_DAYS) return null;
  const dd = maxDrawdown(returns);
  return dd > 1e-12 ? (mean(returns) * YEAR) / dd : null;
}
function profitFactor(pnls) {
  const win = sum(pnls.filter((v) => v > 0)); const loss = -sum(pnls.filter((v) => v < 0));
  return loss > 0 ? win / loss : null;
}
// pnls in the order the trades closed. A break-even trade ends a streak. current: +3 three wins running, -2 two losses.
function streaks(pnls) {
  let cur = 0; let longestWin = 0; let longestLoss = 0; const runs = [];
  for (const v of pnls) {
    const s = Math.sign(v);
    if (s && Math.sign(cur) === s) cur += s;
    else { if (cur) runs.push(Math.abs(cur)); cur = s; }
    longestWin = Math.max(longestWin, cur); longestLoss = Math.max(longestLoss, -cur);
  }
  if (cur) runs.push(Math.abs(cur));
  return { current: cur, longestWin, longestLoss, average: r2(mean(runs)) };
}
// how long trades were held, split into profitable and unprofitable (break-even counts as unprofitable)
function durations(trips) {
  const out = BUCKETS.map(([label]) => ({ label, win: 0, loss: 0 }));
  for (const t of trips) { const i = BUCKETS.findIndex((b) => t.holdMs < b[1]); out[i][t.pnl > 0 ? 'win' : 'loss']++; }
  return out;
}
function tradeStats(trips) {
  const pnls = trips.map((t) => t.pnl); const W = pnls.filter((v) => v > 0); const L = pnls.filter((v) => v < 0); const n = trips.length;
  const side = (s) => { const T = trips.filter((t) => t.side === s); return { trades: T.length, share: n ? r2((T.length / n) * 100) : null, winRate: T.length ? r2((T.filter((t) => t.pnl > 0).length / T.length) * 100) : null, pnl: r2(sum(T.map((t) => t.pnl))) }; };
  const pick = (f) => (n ? trips.reduce((a, b) => (f(b.pnl, a.pnl) ? b : a)) : null);
  const one = (t) => (t ? { pnl: t.pnl, market: t.ins, side: t.side, day: t.day, holdMs: t.holdMs } : null);
  return {
    trades: n, wins: W.length, losses: L.length, even: n - W.length - L.length, winRate: n ? r2((W.length / n) * 100) : null,
    profitFactor: r2(profitFactor(pnls)), grossWin: r2(sum(W)), grossLoss: r2(-sum(L)), avgWin: r2(mean(W)), avgLoss: r2(mean(L)), expectancy: r2(mean(pnls)),
    best: one(pick((a, b) => a > b)), worst: one(pick((a, b) => a < b)), avgHoldMs: n ? Math.round(mean(trips.map((t) => t.holdMs))) : null,
    long: side('Long'), short: side('Short'), durations: durations(trips), streak: streaks(pnls)
  };
}

// ---------- engine totals ----------
const opts = { ttlMs: 15000, waitMs: 3000, call: (...a) => require('./pte/client').call(...a), now: () => Date.now() };
const STATS = new Map();
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
// the engine's AccountStats -> our numbers; null when a figure we show is missing (never half engine, half history).
// realized is before fees: realizedPnl; an engine that does not send it: gross profit less gross loss, whichever sign the loss is
// sent with.
function parseStats(x) {
  if (!x || typeof x !== 'object') return null;
  const [sent, profit, loss, fees, funding, trades, fills] = ['realizedPnl', 'grossProfit', 'grossLoss', 'fees', 'funding', 'closedTrades', 'fills'].map((k) => num(x[k]));
  const realized = sent !== null ? sent : profit !== null && loss !== null ? profit - Math.abs(loss) : null;
  return [realized, fees, funding, trades, fills].includes(null) ? null : { realized, fees, funding, closedTrades: trades, fills };
}
// kept for ttlMs, a failure too; a caller waits waitMs at most
async function engineStats(ta) {
  const ids = require('./pte/ids');
  if (ta.engine !== 'pte' || !ta.ext_id || !ids.valid(ta.ext_id) || ta.status === 'provisioning' || ta.status === 'failed') return null;
  const k = String(ta.id); const hit = STATS.get(k);
  if (hit && opts.now() - hit.at < opts.ttlMs) return hit.v;
  if (STATS.size > 5000) STATS.clear();
  const p = Promise.resolve().then(() => opts.call('GET', '/v1/accounts/' + encodeURIComponent(ta.ext_id) + '/stats', { as: { role: 'platform', subject: ids.PLATFORM } }))
    .then((r) => parseStats(r && r.data)).catch((e) => { console.error(`[pte] stats of T${ta.id} not readable: ${(e && (e.code || e.message)) || e}`); return null; })
    .then((v) => { STATS.set(k, { v, at: opts.now() }); return v; });
  let timer; const late = new Promise((res) => { timer = setTimeout(() => res(null), opts.waitMs); });
  try { return await Promise.race([p, late]); } finally { clearTimeout(timer); }
}
// the All Time range with the engine's totals; s null: the history figures stay, marked
function withStats(range, s) {
  if (!s) return Object.assign(range, { source: 'history' });
  return Object.assign(range, {
    source: 'engine', gross: r2(s.realized), fees: r2(s.fees), funding: r2(s.funding), net: r2(s.realized - s.fees + s.funding),
    feesOfGross: s.realized > 0 ? r2((s.fees / s.realized) * 100) : null, avgFee: s.closedTrades ? r2(s.fees / s.closedTrades) : null,
    closedTrades: s.closedTrades, fills: s.fills
  });
}

// ---------- days ----------
// One row per UTC day from the first day with a fill or funding to `end`, quiet days included (a perps day is every day).
// fills: trade_fills rows; rows: trade_days rows; start: the starting balance; liveEq: today's live equity (null when not live).
function dayList({ fills, rows, start, today, end, liveEq }) {
  const by = {}; const of = (d) => (by[d] = by[d] || { realized: 0, fees: 0, volume: 0, fills: 0 });
  for (const f of fills) { const d = of(dayStr(f.created_at)); d.realized += Number(f.realized) || 0; d.fees += Number(f.fee) || 0; d.volume += Number(f.px) * Number(f.sz); d.fills++; }
  const row = {}; rows.forEach((x) => { row[x.day] = x; });
  const active = Object.keys(by).concat(rows.filter((x) => Number(x.funding) || Number(x.trades)).map((x) => x.day)).sort();
  if (!active.length) return [];
  const out = []; let prev = Number(start);
  for (let d = active[0]; d <= end; d = addDays(d, 1)) {
    const t = by[d] || { realized: 0, fees: 0, volume: 0, fills: 0 }; const x = row[d];
    const funding = x ? Number(x.funding) || 0 : 0; const net = t.realized - t.fees + funding;
    const startEq = x && Number(x.start_equity) > 0 ? Number(x.start_equity) : prev;
    const endEq = d === today && liveEq != null ? liveEq : x && x.end_equity != null ? Number(x.end_equity) : startEq + net;
    out.push({ day: d, traded: !!(x && Number(x.trades) > 0), gross: t.realized, fees: t.fees, funding, net, volume: t.volume, fills: t.fills, start: startEq, end: endEq, ret: startEq > 0 ? net / startEq : 0 });
    prev = endEq;
  }
  return out;
}

// ---------- one range ----------
// from: first UTC day of the range (null: everything). trips, fills and days are already this account's.
function rangeView({ from, trips, fills, days }) {
  const D = from ? days.filter((d) => d.day >= from) : days;
  const T = from ? trips.filter((t) => t.day >= from) : trips;
  const F = from ? fills.filter((f) => dayStr(f.created_at) >= from) : fills;
  const stats = tradeStats(T); const returns = D.map((d) => d.ret); const dd = drawdowns(returns);
  // Sharpe, Sortino and Calmar need MIN_DAYS days with a trade: the quiet days still count in the returns, not towards that
  const enough = D.filter((d) => d.traded).length >= MIN_DAYS; const ratio = (fn) => (enough ? r2(fn(returns)) : null);
  const act = D.filter((d) => d.fills > 0 || d.funding || d.traded); const up = act.filter((d) => d.net > 0); const down = act.filter((d) => d.net < 0);
  const extreme = (L, f) => (L.length ? L.reduce((a, b) => (f(b.net, a.net) ? b : a)) : null);
  const bw = (d) => (d ? { day: d.day, pnl: r2(d.net) } : null);
  const mk = {}; const m = (k) => (mk[k] = mk[k] || { market: k, trades: 0, pnl: 0, fees: 0, volume: 0 });
  F.forEach((f) => { const x = m(marketLabel(f.market)); x.pnl += (Number(f.realized) || 0) - (Number(f.fee) || 0); x.fees += Number(f.fee) || 0; x.volume += Number(f.px) * Number(f.sz); });
  T.forEach((t) => { m(t.ins).trades++; });
  const dow = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((label) => ({ label, pnl: 0, days: 0 }));
  act.forEach((d) => { const i = (new Date(d.day + 'T12:00:00Z').getUTCDay() + 6) % 7; dow[i].pnl += d.net; if (d.traded) dow[i].days++; });
  const gross = sum(D.map((d) => d.gross)); const fees = sum(D.map((d) => d.fees)); const funding = sum(D.map((d) => d.funding));
  // slippage is recorded on our engine's fills only; mirrored engine fills have none
  const slips = F.filter((f) => f.slip_bps != null).map((f) => Number(f.slip_bps));
  return Object.assign(stats, {
    from: D.length ? D[0].day : null, net: r2(gross - fees + funding), gross: r2(gross), fees: r2(fees), funding: r2(funding),
    feesOfGross: gross > 0 ? r2((fees / gross) * 100) : null, avgFee: stats.trades ? r2(fees / stats.trades) : null,
    volume: r2(sum(D.map((d) => d.volume))), activeDays: D.filter((d) => d.traded).length, fills: F.length, returnDays: returns.length,
    sharpe: ratio(sharpe), sortino: ratio(sortino), calmar: ratio(calmar), maxDrawdownPct: D.length ? r2(maxDrawdown(returns) * 100) : null,
    bestDay: bw(extreme(up, (a, b) => a > b)), worstDay: bw(extreme(down, (a, b) => a < b)), avgProfitDay: r2(mean(up.map((d) => d.net))), avgLossDay: r2(mean(down.map((d) => d.net))), dayWinRate: act.length ? r2((up.length / act.length) * 100) : null,
    slippage: slips.length ? { avgBps: r2(mean(slips)), maxBps: r2(Math.max(...slips)), fills: slips.length } : null,
    markets: Object.values(mk).map((x) => ({ market: x.market, trades: x.trades, pnl: r2(x.pnl), fees: r2(x.fees), volume: r2(x.volume) })).sort((a, b) => b.volume - a.volume),
    dow: dow.map((x) => ({ label: x.label, pnl: r2(x.pnl), days: x.days })),
    lastDays: D.filter((d) => d.traded).slice(-10).map((d) => ({ day: d.day, pnl: r2(d.net) })),
    days: D.map((d, i) => ({ day: d.day, net: r2(d.net), start: r2(d.start), end: r2(d.end), dd: r2(dd[i] * 100), dll: d.dllLine, max: d.maxLine }))
  });
}

// ---------- the account ----------
// id: the FundedSky account id (FS-25K-1234) or the SkyX one (T123). Only the signed-in trader's own account is ever read.
async function load(user, id) {
  const key = String(id || '').trim(); const tm = /^T(\d{1,15})$/i.exec(key);
  const ta = tm ? await db.one('SELECT * FROM trade_accounts WHERE id=$1 AND user_id=$2 AND fs_account IS NOT NULL', [tm[1], user.id]) : await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1 AND user_id=$2', [key, user.id]);
  const a = await db.one('SELECT * FROM accounts WHERE id=$1 AND user_id=$2', [ta ? ta.fs_account : key, user.id]);
  if (!a) bad('Account not found', 404);
  if (!ta) return { a, ta: null };
  const [fills, rows, P, cat] = await Promise.all([
    db.all('SELECT id, acct_id, market, side, px, sz, fee, realized, kind, slip_bps, balance_after, created_at FROM (SELECT * FROM trade_fills WHERE acct_id=$1 AND epoch=$2 ORDER BY id DESC LIMIT 100000) f ORDER BY id', [ta.id, ta.epoch]),
    db.all('SELECT * FROM trade_days WHERE acct_id=$1 ORDER BY day', [ta.id]),
    db.all('SELECT * FROM trade_positions WHERE acct_id=$1', [ta.id]),
    core.catalog()
  ]);
  return { a, ta, fills, rows, P, cat };
}
// The rule lines for each day: the daily loss line from that day's start equity, and the max loss line as it stood that day
// (static, or trailing the highest closed balance up to then and never above the level it is at now)
function addLines(days, fills, S, lineNow) {
  const dll = S && S.dll > 0 ? Number(S.dll) : 0; const ml = S ? Number(S.maxLoss) || 0 : 0; const start = S ? Number(S.start) : 0; let i = 0; let high = start;
  for (const d of days) {
    for (; i < fills.length && dayStr(fills[i].created_at) <= d.day; i++) if (fills[i].balance_after != null) high = Math.max(high, Number(fills[i].balance_after));
    d.dllLine = dll ? r2(d.start - dll) : null;
    d.maxLine = lineNow == null ? null : R.isTrail(S) ? r2(Math.min(lineNow, R.trailLine(S, high))) : r2(lineNow);
  }
  return ml || dll;
}
// today's live equity and the rule lines, from the same function as the Account page
function status(a, ta, P, cat, v, days) {
  const S = v.S; const lineMax = v.ck.lines.max; const dll = v.dll; const ml = v.ml; const ref = lineMax != null ? lineMax + ml : null;
  const target = S.target > 0 ? Number(S.target) : 0; const gain = Number(ta.balance) - Number(S.start);
  const known = !v.unknown;
  return {
    state: ta.status, live: v.live, unknown: !known,
    // an engine account not open yet (trader.perpsLive state): 'opening' or 'setup', named as on the dashboard
    opening: v.state || null,
    target: target ? { amount: target, gain: r2(gain), pct: r2(Math.max(0, gain / target) * 100) } : null,
    maxLoss: ml ? { amount: ml, floor: lineMax, used: known && ref != null ? r2(Math.max(0, ref - v.eq)) : null, pct: known && ref != null ? r2(Math.min(100, Math.max(0, ref - v.eq) / ml * 100)) : null, trailing: R.isTrail(S) } : null,
    daily: dll ? (v.dayStale ? { amount: dll, dayStart: null, level: null, used: null, pct: null, stale: true, resetsAt: R.utcDay(new Date(Date.now() + DAY)) + 'T00:00:00Z' } : { amount: dll, dayStart: r2(v.dse), level: v.ck.lines.daily, used: known ? r2(v.used) : null, pct: known ? r2(Math.min(100, v.used / dll * 100)) : null, resetsAt: R.utcDay(new Date(Date.now() + DAY)) + 'T00:00:00Z' }) : null,
    daysLimit: null, tradingDays: days
  };
}
async function funding24h(ta, rows, since, today) {
  if (ta.engine === 'pte') return Number((rows.find((x) => x.day === today) || {}).funding) || 0; // the engine reports funding per UTC day
  return Number((await db.one('SELECT COALESCE(sum(amount),0) v FROM trade_funding WHERE acct_id=$1 AND epoch=$2 AND created_at > $3', [ta.id, ta.epoch, since])).v) || 0;
}
// BTC daily closes for the vs BTC line, from the price feed the platform already runs. Never the replay (made-up) feed in production.
async function btcCloses(n) {
  try {
    const feed = require('./trade/feed'); const prod = process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
    if (!feed.enabled()) return {};
    const F = feed.get(); if (prod && F.name === 'replay') return {};
    const wait = new Promise((res) => { const t = setTimeout(() => res([]), 2500); if (t.unref) t.unref(); });
    const bars = await Promise.race([F.candles('BTC-PERP', '1d', n, 'bulk'), wait]);
    return Object.fromEntries((bars || []).map((b) => [dayStr(b.t), Number(b.c)]));
  } catch (e) { return {}; }
}

async function compute(user, id, now = new Date()) {
  const { a, ta, fills, rows, P, cat } = await load(user, id);
  const acct = { id: a.id, size: Number(a.size), start: Number(a.start_bal), kind: a.kind, phase: a.phase };
  if (!ta) return { acct, skyx: false };
  const L = await require('./pte/live').many([ta]).catch(() => ({}));
  const v = require('./trader').perpsLive(cat, a, ta, P, L);
  if (!v) return { acct, skyx: false };
  const start = Number(v.S.start) > 0 ? Number(v.S.start) : Number(ta.start_balance);
  const today = R.utcDay(now); const open = ta.status === 'active' || ta.status === 'paused';
  // an account that has ended stops on the day it ended, so its quiet days since do not count
  const ended = ta.breached_at || ta.passed_at || ta.closed_at || ta.updated_at;
  const end = open ? today : [dayStr(ended), fills.length ? dayStr(fills[fills.length - 1].created_at) : ''].sort()[1];
  const eq = v.unknown ? null : v.eq;
  const days = dayList({ fills, rows, start, today, end, liveEq: open ? eq : null });
  addLines(days, fills, v.S, v.ck.lines.max);
  // engine account whose day roll for today has not reached us (trader.perpsLive dayStale, server/pte/live.js dayBase): no daily loss
  // line for today, as the dashboard and the trade screen show Updating rather than yesterday's level
  if (v.dayStale && days.length && days[days.length - 1].day === today) days[days.length - 1].dllLine = null;
  const trips = roundTrips(fills.map((f) => Object.assign({ fs: a.id }, f)));
  const since = new Date(now.getTime() - DAY);
  const recent = fills.filter((f) => new Date(f.created_at) > since);
  const net24h = sum(recent.map((f) => (Number(f.realized) || 0) - (Number(f.fee) || 0))) + await funding24h(ta, rows, since, today);
  return { a, acct, ta, v, today, start, fills, days, trips, net24h, eq, open, cat, P, tradingDays: rows.filter((x) => Number(x.trades) > 0).length };
}
const fromOf = (range, today) => (RANGES[range] ? addDays(today, 1 - RANGES[range]) : null);

async function view(user, id) {
  const c = await compute(user, id);
  if (!c.v) return { account: c.acct, skyx: false };
  const ranges = {}; Object.keys(RANGES).forEach((k) => { ranges[k] = rangeView({ from: fromOf(k, c.today), trips: c.trips, fills: c.fills, days: c.days }); });
  if (c.ta.engine === 'pte') { withStats(ranges.all, await engineStats(c.ta)); ranges[7].source = ranges[30].source = 'history'; }
  const btc = c.days.length ? await btcCloses(Math.min(1000, Math.round((Date.parse(c.today) - Date.parse(c.days[0].day)) / DAY) + 2)) : {};
  // each day of the chart carries BTC's close; btc0 is the close the day before the range starts
  Object.values(ranges).forEach((r) => { if (!r.days.length) return; r.btc0 = btc[addDays(r.days[0].day, -1)] || null; r.days.forEach((d) => { d.btc = btc[d.day] || null; }); });
  return {
    account: c.acct, skyx: true, engine: c.ta.engine === 'pte' ? 'pte' : 'fs', today: c.today, start: c.start, traded: c.fills.length > 0,
    net24h: r2(c.net24h), lifetime: ranges.all.net, equity: c.eq == null ? null : r2(c.eq), live: c.v.live,
    status: status(c.a, c.ta, c.P, c.cat, c.v, c.tradingDays), ranges
  };
}

// CSV: what = 'trades' (closed round trips) or 'days' (one row per UTC day)
const cell = (v) => { let s = v == null ? '' : String(v); if (/^[=@\t\r]|^[+-](?![\d.]+$)/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const toCsv = (head, rows) => [head].concat(rows).map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
async function csv(user, id, what, range) {
  const w = what === 'days' ? 'days' : 'trades'; const key = RANGES[range] != null ? String(range) : 'all';
  const c = await compute(user, id);
  if (!c.v) bad('There is no SkyX trading on this account to export.', 404);
  const from = fromOf(key, c.today);
  const body = w === 'trades'
    ? toCsv(['Opened (UTC)', 'Closed (UTC)', 'Market', 'Side', 'Max Size', 'Net P&L (USD)', 'Hold (Minutes)', 'Closed By'], c.trips.filter((t) => !from || t.day >= from).map((t) => [new Date(Date.parse(t.ts) - t.holdMs).toISOString(), t.ts, t.ins, t.side, t.qty, t.pnl.toFixed(2), t.holdMin, t.tag]))
    : toCsv(['Day (UTC)', 'Gross P&L (USD)', 'Fees (USD)', 'Funding (USD)', 'Net P&L (USD)', 'Volume (USD)', 'Fills', 'Start Equity (USD)', 'End Equity (USD)'], c.days.filter((d) => !from || d.day >= from).map((d) => [d.day, d.gross.toFixed(2), d.fees.toFixed(2), d.funding.toFixed(2), d.net.toFixed(2), d.volume.toFixed(2), d.fills, d.start.toFixed(2), d.end.toFixed(2)]));
  return { name: `${c.acct.id}-${w}-${key === 'all' ? 'all-time' : 'last-' + key + '-days'}-${c.today}.csv`, body };
}

module.exports = { view, csv, sharpe, sortino, calmar, drawdowns, maxDrawdown, profitFactor, streaks, durations, tradeStats, dayList, rangeView, addLines, toCsv, parseStats, engineStats, withStats, MIN_DAYS, _opts: opts, _stats: STATS };
