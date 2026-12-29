// SkyX: the simulated execution engine. Server-side and authoritative: every fill, fee, funding payment, liquidation
// and prop-account rule decision happens here, on prices from server/trade/feed.js, and is written to Postgres (server/trade/schema.sql).
//
// Orders      market: fills on the first book received at least execDelayMs (300 ms) after the order, never on the book seen
//                     when it was sent (no trading on moves we have not seen yet); none within bookMaxAge (1 s) after that: 409.
//                     It walks that book from the best price for the full size (that walk is the slippage); levels more than
//                     maxSlipPct (5%) from the mid are not used and any rest is cancelled (immediate or cancel).
//             depth:  size a trader took from one side of a market's book (market, crossing limit, resting limit, TP/SL) stays
//                     taken for depthWindowMs (3 s), per user (so across all of that user's trade accounts), market and side:
//                     the next walk starts after it, so splitting a big order gets the same prices as sending it whole.
//                     In memory per server process.
//             limit:  a price that crosses the book (after the same delay) fills at once as a taker (walking the book, never past
//                     the limit price, nor past maxSlipPct from the mid: a price further through is moved to that bound, the order's
//                     price from then on); the rest waits. A waiting limit fills at its price, as a maker, once the other side
//                     reaches it, but only for the size shown at or through its price that this trader has not just taken
//                     (partial fills over time). Several waiting orders are served best price first, then oldest first.
//             tp/sl:  reduce-only triggers on the mark price; they then close by walking the book like a market order (within
//                     maxSlipPct of the mid, after the trader's recently taken depth). What the book cannot cover stays open
//                     and keeps filling on the next prices, even if the mark moves back. Placed with an entry order, they wait
//                     until it fills. A position that goes flat cancels its reduce-only orders.
//             trailing stop: a stop loss (type 'sl', whole position, trail_* columns) whose trigger the price loop moves. It trails
//                     the mark by a price distance (trail_by 'px') or a percent of the mark ('pct', 0.1% to 50%): each new best mark
//                     (highest for a long, lowest for a short; trail_ext) moves the trigger to that mark minus (plus) the distance,
//                     never back: the UPDATE only ever tightens it (trailStep). It starts at the distance from trail_base: the mark when
//                     set on a position, the first fill's price when placed with an entry order. With an activation price (trail_act)
//                     it waits at that starting level until the mark reaches the activation price, then trails. It triggers on the
//                     mark and fills like any stop loss (book walk within maxSlipPct), counts as the position's one stop loss
//                     (replaceOlder, setPositionTpSl), and cannot be moved by hand (set a new one). Halted or stale: it neither moves
//                     nor triggers. Engine (PTE) accounts do not have it (api.js refuses `trail` for them).
//             tp levels ("brackets"): an entry order may carry up to 3 take profit levels (tps: [{ px, pct }], TP1 nearest, shares
//                     adding to 100%) instead of one tp. Each is a sized, reduce-only 'tp' leg (leg_no, leg_pct) waiting for the entry;
//                     on each fill of the entry they are re-sized from what it filled (sizeLegs: share of min(filled, position), rounded
//                     down to the size step, the last level takes the rest, never below what a leg already closed). They do not grow
//                     with later adds (the whole-position SL covers those) and the price loop caps every leg at the position, so they
//                     never close more than is open. Newest wins between kinds: a later whole-position TP (dialog or an entry's own tp)
//                     cancels the position's levels; levels that become active cancel an older whole-position TP; levels of two orders
//                     stack. TP1 may carry on_fill: at its first fill, in the same transaction, the position's stop loss moves to
//                     break-even (be) and / or becomes a trailing stop (trail), only ever tighter than the current one (afterTp1).
//                     Engine (PTE) accounts do not have them (api.js).
//             chase:  a limit order (stored as type 'limit' with a chase column) placed at the best bid (buy) / best ask (sell), never
//                     through it (post-only: it never takes, so every fill is a maker fill at its own price, as any waiting limit). The
//                     price loop moves it to the new best bid (ask) when the book runs away from it (buy: the best bid rose above it;
//                     sell: the best ask fell below it), at most once per chaseMinMs (500 ms) per order; it never moves away from the
//                     market (a falling bid leaves a buy where it is, and it fills there when the ask comes down to it, like any limit).
//                     It ends, the unfilled rest cancelled with a bell and an audit row (trade.order.chase_end), when the best price is
//                     more than chase.max % (0.1-10, default 1) from its first price, or after chase.ttl seconds (10-3600, default 300).
//                     A move is one UPDATE (no account lock, like a trailing stop); margin and the position cap were checked at placement
//                     at the furthest price it may chase to (a buy's first price + max %), and are checked again at the fill
//                     (execResting), like every waiting limit. It cannot be moved by hand (cancel it and place a new one). Engine (PTE)
//                     accounts do not have it (api.js refuses type 'chase'; Trade 2 hides it, caps.chase).
//             slip:   a market order may carry its own max slippage (percent, 0.1-10): the walk then stops at min(slip, maxSlipPct) from
//                     the mid instead of maxSlipPct (never above the engine's bound); the max-at-market refusal and the rest-cancelled
//                     reason use the same bound. Other order types ignore it.
// Thin        a market on thinMarkets, on a dex in thinDexes, or with 24h volume under thinVolume ($10M) is thin: leverage at
//             most thinMaxLev (3) for every account, and for prop accounts an open-interest cap of at most thinOiPct (0.25%)
//             unless kv trade.markets sets one for that market. limits() says so for the order ticket.
//             cid:    the browser's id for the order; the same cid twice on one account returns the first order (no double fill).
// Margin      cross margin for v1 (one pool per account; isolated can come later): equity = balance + unrealized P&L;
//             initial margin = |size| x mark / leverage; maintenance = |size| x mark / (2 x Hyperliquid's max leverage), the
//             same rule Hyperliquid uses. Open limit orders reserve their margin. An order is refused when
//             equity - margin in use - reserved < its margin + fee. An order that closes the opposite position and opens the
//             other way (Reverse) needs margin only for the opening part; the part that fills at once first frees the closed
//             position's margin (closeFrees), which counts as available for it. A resting limit frees nothing until it fills.
// Leverage    per market, 1 to min(Hyperliquid max, TRADE_LEV_CAP 20), chosen with setLeverage (default 10 or the max if lower).
//             A change applies to the waiting limit orders of that market too: lowering it is refused when the position and
//             those orders together would need more margin than is free (cancel orders or pick a higher leverage first).
//             Prop accounts: never above rules.levCap(snapshot, market) (policy.js); a class at 0 (forex) cannot be traded.
// Fees        taker / maker basis points on notional, by market class (kv trade.cfg, Back Office › Trading Platforms › Trading Fees):
//             crypto (main dex) takerBps / makerBps, stocks, indices and commodities (cat other than 'crypto') tradfiTakerBps /
//             tradfiMakerBps; crypto default 4.5 / 1.5, stocks, indices and commodities 2 / 0.5 (owner, 28 Dec 2026). feesFor(cfg, instrument) picks the pair. Each fill stores the fee it paid.
// Funding     on the hour, every position opened before that hour pays or gets size x oracle x hourly rate (trade_funding,
//             one row per account, market and hour, so a second run of the same hour does nothing).
// Liquidation (Practice) equity below maintenance: every order is cancelled and every position closed at market; the account is
//             flagged 'liquidated' and the trader resets it. A negative balance is set to 0 (practice money). Never while one of
//             its markets is halted (stale prices); it is tried again as soon as prices are fresh.
// Status      every order checks the account's status again under its row lock: active trades; paused can only close
//             (reduce-only orders, close, TP/SL) and cancel; breached, passed, closed and liquidated can only cancel.
//             pay_lock (a payout on the account is open; bridge.payLockSync) works like paused: no new exposure and no leverage
//             change until the payout is paid, denied or cancelled. Rule checks and the day roll go on as usual; the request needed
//             no open positions, so equity stays the balance and nothing can breach meanwhile.
// Markets    the control board's status for each market (kv trade.markets / trade.halt, adminapi.readControls / statusOf), for
//             every account (Practice too). Cached here: refreshed at once on adminapi.events 'change', every CTRL_MS (2 s) and,
//             at most that old, before each order and each price-loop pass. 'controls' is emitted after a change.
//             close_only: only orders that make a position smaller (reduce-only, close, TP/SL) and cancels; a resting order that
//               would add exposure is cancelled when it would fill (policy.marketGate).
//             not offered (not on the trading engine's list, server/trade/offered.js; Dec 28 2026): the same as close_only, with
//               offered.MSG ("This market is no longer offered. You can still close your position."). Prices, TP/SL, funding,
//               liquidation and rule checks carry on: the market stays in our feed while it is priced.
//             halted (or Halt All): cancels only. The market reads as halted in quote() (like a stale feed), so nothing is placed
//               or filled, TP/SL do not trigger, and rule checks, liquidation and the day roll of every account holding it wait
//               (nothing is decided or closed at a halted price). Funding for that market is skipped while it is halted.
//               Resume: the next price-loop pass and rollDue pick the waiting accounts up (a sweep and a rollDue are started at once).
//             A prop account whose checks are waiting (it holds a halted or stale market) can only reduce positions anywhere until
//             they run again, so it cannot trade past its lines unseen; resting orders that add exposure wait (not cancelled).
// Personal   the trader's own Risk Settings (server/trade/personal.js: loss limit, profit lock, max trades, Lock Me Out), after the
//             firm checks in the same transaction: afterFill, funding and the price loop (PSN.fast). While locked, placeOrder and
//             modifyOrder refuse new exposure and execResting cancels an opening order; a personal close walks the book like a stop
//             (fill kind 'personal'). Never a breach or a status change.
// Concurrency every change to an account runs in one transaction that first locks its trade_accounts row (locked()). When the
//             FundedSky account (accounts) is needed too, it is locked second (withAccount): always trade_accounts first.
//
// Prop accounts (kind eval | funded | comp; docs/plans/perps-conversion.md "Rule engine contract")
//   - rules: trade_accounts.rules is the snapshot from rules.snapshotForTrade. rules.perpsCheck judges the account after every
//     fill, on the price loop (from memory, then again under the lock), after funding and after staff changes (adjust, setRules,
//     unpause). Paused accounts are checked for breaches too (they can still hold positions) but never pass.
//   - breach (max loss or daily loss touched, or equity below maintenance): every order cancelled, every position closed at the
//     mark price (taker fee, fills of kind 'breach'), status 'breached' with closed_reason = the rule message. Never 'liquidated'.
//   - pass (evaluation only): flat and at or above the target -> open orders cancelled, status 'passed'.
//   - a stale price (missing or halted quote on any market held) postpones the check and the day roll; nothing is decided on it.
//   - UTC days: at 00:00 UTC (rollDue every 15 s, and before an order) the day row in trade_days gets end_equity, a new row starts
//     with start_equity = rules.dayStartEquity(balance, equity) (the higher of the two), stored in trade_accounts.day_start_equity
//     (the daily loss base the API reads) and day_start_at. Fills and funding add to the account's current day row.
//   - outbox: trade_events rows (opened, day_closed, breached, passed, adjusted, paused, unpaused, reinstated, closed,
//     rules_changed), each with a unique key and an audit row (action 'trade.<kind>'), in the same transaction as the change.
//     Keys: opened:<fs_account>, day_closed:<acct>:<day>, adjusted:<caller key>, <kind>:<acct>:<n> otherwise (or the caller's key).
//     After the commit the engine emits 'event' ({ id, acctId, kind, key }) for each and 'acct' (id, userId) as always.
//   - onTx(fn): fn(t, acct, { events, positions, sum }) runs inside every committed change of a prop account, after the engine's
//     own writes (the bridge mirrors balance/phase/days into accounts/days there; it may lock accounts, never before trade_accounts).
//     get() (the app's engine) attaches the bridge's mirror itself, so no prop change can be committed without it.
//   - lastTick(): when the price loop (a sweep or a market pass with a live price), the day roll pass (rollDue) and funding last
//     finished in this process ({ at, price, roll, funding }, Dates or null). Back Office > Health reads it.
//   - create({ scope }): tests only. An async function returning the trade account ids this engine may touch in its database-wide
//     passes (start, funding, rollDue), so a test on a shared database never funds, rolls or breaches anyone else's account.
'use strict';

const EventEmitter = require('events');
const INS = require('./instruments');
const POL = require('./policy');
const OFF = require('./offered');
const R = require('../rules');
const { bad, clean, money2 } = require('../util');
const PROP = (a) => !!a && a.kind !== 'practice';
// accounts that live on another engine (trade_accounts.engine 'pte', server/pte): this engine never changes or sweeps them
const notOurs = (a) => !!a && a.engine != null && a.engine !== 'fs';
// statuses that can hold positions: checked, rolled and paid funding (paused included)
const LIVE = ['active', 'paused'];
const PROP_KINDS = ['eval', 'funded', 'comp'];

// kv trade.cfg overrides any of these (numbers; thinMarkets and thinDexes are lists of market ids and dex names)
const DEF = { startBalance: 50000, takerBps: 4.5, makerBps: 1.5, tradfiTakerBps: 2, tradfiMakerBps: 0.5, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e6, bookMaxAge: 1000,
  execDelayMs: 300, depthWindowMs: 3000, thinVolume: 10e6, thinMaxLev: 3, thinOiPct: 0.25, thinMarkets: [], thinDexes: [], chaseMinMs: 500 };
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const r10 = (x) => Math.round(x * 1e10) / 1e10;
const r2 = (x) => Math.round(x * 100) / 100;
const sgn = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);
const mmrOf = (ins) => 1 / (2 * Math.max(1, (ins && ins.hlMaxLev) || 1));
// The fee pair (basis points) for a market: crypto, or stocks, indices and commodities (any category other than crypto). An unknown
// instrument pays the crypto pair. c: a config() value; a missing tradfi pair falls back to DEF.
// an instrument the feed does not know yet goes by its id: a dex market is <DEX>-<NAME>-PERP (three parts)
const isTradfi = (ins) => !!(ins && (ins.cat ? ins.cat !== 'crypto' : String(ins.id || '').split('-').length === 3));
function feesFor(c, ins) {
  const C = c || DEF; const t = isTradfi(ins); const n = (v, d) => (Number.isFinite(+v) && v !== null && v !== '' && +v >= 0 ? +v : d);
  return t ? { taker: n(C.tradfiTakerBps, DEF.tradfiTakerBps), maker: n(C.tradfiMakerBps, DEF.tradfiMakerBps), cls: 'tradfi' } : { taker: n(C.takerBps, DEF.takerBps), maker: n(C.makerBps, DEF.makerBps), cls: 'crypto' };
}

// ---------- pure helpers (unit-tested) ----------
// Walks book levels ([[px, sz], ...] best first) for sz. stopPx: never past this price (limit price or the slippage bound).
// fillRest: anything the book cannot cover fills at the last level used (liquidation must close).
// skip: size at the top of the book that is already taken (this trader's recent fills): the walk starts after it.
function walk(levels, sz, side, stopPx, fillRest, skip = 0) {
  let left = sz, ntl = 0, filled = 0, last = null; const best = levels.length ? levels[0][0] : null; let gone = Math.max(0, +skip || 0);
  for (const [px, q0] of levels) {
    if (left <= 1e-12) break;
    if (stopPx != null && (side === 'buy' ? px > stopPx + 1e-12 : px < stopPx - 1e-12)) break;
    let q = q0; if (gone > 1e-12) { const g = Math.min(gone, q); gone -= g; q -= g; if (q <= 1e-12) continue; }
    const take = Math.min(left, q); ntl += take * px; filled += take; left -= take; last = px;
  }
  if (fillRest && left > 1e-12) { const px = last != null ? last : best; if (px != null) { ntl += left * px; filled += left; left = 0; } }
  return { filled: r10(filled), avg: filled > 0 ? ntl / filled : null, best, worst: last, rest: r10(Math.max(0, left)) };
}
// New position after a fill. pos: { sz (signed), entry } or null. -> { sz, entry, realized, flipped, opened }
function applyFill(pos, side, sz, px) {
  const old = pos ? pos.sz : 0; const e = pos ? pos.entry : 0; const d = side === 'buy' ? sz : -sz;
  if (!old || sgn(old) === sgn(d)) { const n = old + d; return { sz: r10(n), entry: (Math.abs(old) * e + sz * px) / Math.abs(n), realized: 0, flipped: false, opened: !old }; }
  const close = Math.min(Math.abs(old), sz); const realized = close * (px - e) * sgn(old); const rest = sz - close;
  if (rest > 1e-12) return { sz: r10(sgn(d) * rest), entry: px, realized, flipped: true, opened: true };
  const n = r10(old + d); return { sz: n, entry: n ? e : 0, realized, flipped: false, opened: false };
}
// Account summary from its rows and current prices. P: position rows; O: open order rows; quote(id) and inst(id) from the feed.
function summary(acct, P, O, quote, inst) {
  const bal = +acct.balance; let upnl = 0, used = 0, maint = 0, ntl = 0; const pos = [];
  for (const p of P) {
    const q = quote(p.market) || {}; const ins = inst(p.market); const mark = q.mark || +p.entry_px; const sz = +p.sz;
    const u = sz * (mark - +p.entry_px); const n = Math.abs(sz) * mark; upnl += u; ntl += n; used += n / p.lev; maint += n * mmrOf(ins);
    pos.push({ market: p.market, sz, entry: +p.entry_px, mark, lev: p.lev, upnl: r6(u), margin: r6(n / p.lev), notional: r6(n), realized: +p.realized, funding: +p.funding, openedAt: p.opened_at, halted: !!q.halted, roe: n ? r6(u / (n / p.lev)) : 0, mmr: r10(mmrOf(ins)), maint: r6(n * mmrOf(ins)) });
  }
  let reserved = 0; for (const o of O || []) if (o.type === 'limit' && o.status === 'open' && !o.reduce_only) reserved += (+o.sz - +o.filled_sz) * +o.px / (o.lev || 1);
  const equity = bal + upnl; const free = equity - used - reserved;
  for (const p of pos) {
    const others = equity - maint; const mmr = mmrOf(inst(p.market)); const s = p.sz; let liq = null;
    if (s > 0) liq = p.mark - others / (s * (1 - mmr)); else if (s < 0) liq = p.mark + others / (-s * (1 + mmr));
    p.liqPx = liq != null && liq > 0 && Number.isFinite(liq) ? liq : null;
  }
  const health = equity > 0 ? Math.max(0, Math.min(1, 1 - maint / equity)) : 0;
  return { balance: r6(bal), upnl: r6(upnl), equity: r6(equity), used: r6(used), reserved: r6(reserved), maint: r6(maint), free: r6(free), notional: r6(ntl), lev: equity > 0 ? r6(ntl / equity) : 0, health: r6(health), positions: pos };
}
// What closing sz of position p (a summary() position) at price px gives back to free, for an order that closes it and opens the
// other way in the same fill (Reverse, a flip): that part's margin (|size| x mark / leverage, as summary() counts it) plus the
// gap between px and the mark (equity already holds the unrealized P&L at the mark; the close realizes it at px instead, so a
// worse fill than the mark lowers it). Fees are not in it (the order's margin check adds the fee for its whole size).
function closeFrees(p, sz, px) {
  const held = p ? Math.abs(+p.sz) : 0; if (!(held > 0) || !(sz > 0) || !(px > 0)) return 0;
  const k = Math.min(1, sz / held);
  return k * +p.margin + k * held * (px - +p.mark) * sgn(+p.sz);
}
// the trader-facing refusal for an order the margin cannot carry; frees: what closing the opposite position gives back first
const marginMsg = (need, free, frees, ins) => (frees > 0
  ? `Not enough margin. This order needs ${money2(need)}: closing your ${ins.sym || ins.label} position frees ${money2(frees)} and you have ${money2(Math.max(0, free))} available.`
  : `Not enough margin. This order needs ${money2(need)} and you have ${money2(Math.max(0, free))} available.`);

// ---------- engine ----------
function create(o) {
  const db = o.db; const feed = o.feed; const audit = o.audit || (async () => {}); const E = new EventEmitter(); E.setMaxListeners(0);
  let cfg = Object.assign({}, DEF, o.cfg || {}); let cfgAt = 0;
  // the trade account ids a test engine is limited to (null: every account, the app's engine)
  const scopeIds = async () => { if (typeof o.scope !== 'function') return null; const v = await o.scope(); return (Array.isArray(v) ? v : []).map(Number).filter((x) => x > 0); };
  // last finished passes in this process (Health): price loop, day roll, funding
  const ticks = { price: null, roll: null, funding: null };
  const lastTick = () => { const all = [ticks.price, ticks.roll].filter(Boolean); return { at: all.length ? new Date(Math.max(...all.map((d) => d.getTime()))) : null, price: ticks.price, roll: ticks.roll, funding: ticks.funding }; };
  // cfgGen: bumped when the Back Office saves trade.cfg (adminapi events 'cfg', trading fees), so a read that started before the save
  // never keeps the old values for another 30 seconds
  let cfgGen = 0;
  async function config() {
    if (o.cfg || Date.now() - cfgAt < 30000) return cfg;
    const gen = cfgGen;
    try { const r = await db.one("SELECT v FROM kv WHERE k='trade.cfg'"); const v = (r && r.v) || {}; const c = Object.assign({}, DEF); for (const k of Object.keys(DEF)) { if (Array.isArray(DEF[k])) { if (Array.isArray(v[k])) c[k] = v[k].map((x) => String(x)).filter((x) => x && x.length <= 40).slice(0, 1000); } else if (v[k] != null && v[k] !== '' && Number.isFinite(+v[k]) && +v[k] >= 0) c[k] = +v[k]; } cfg = c; } catch (e) { /* keep the last */ }
    if (gen === cfgGen) cfgAt = Date.now(); return cfg;
  }
  const onCfgChange = () => { cfgGen++; cfgAt = 0; };
  if (!o.cfg) require('./adminapi').events.on('cfg', onCfgChange);
  // The control board's settings: { markets: kv trade.markets (oiPct fractions, status), halt: kv trade.halt }.
  // Tests: o.controls (object or function) replaces them; o.markets alone stands for trade.markets with no Halt All.
  const ADM = () => require('./adminapi');
  const CTRL_MS = o.ctrlMs || 2000;
  const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  let ctrl = { markets: {}, halt: {} }; let ctrlAt = 0; let ctrlLoad = null;
  const fixedCtrl = () => (o.controls ? (typeof o.controls === 'function' ? o.controls() : o.controls) : o.markets ? { markets: o.markets, halt: {} } : null);
  const ctrlNow = () => fixedCtrl() || ctrl;
  // the effective status of a market now: 'open' | 'close_only' | 'halted'
  const statusNow = (id) => ADM().statusOf(ctrlNow(), id);
  function setControls(c) {
    const before = ctrl; ctrl = { markets: plain(c && c.markets), halt: plain(c && c.halt) }; ctrlAt = Date.now();
    const was = (id) => ADM().statusOf(before, id) === 'halted'; const is = (id) => ADM().statusOf(ctrl, id) === 'halted';
    const resumed = [...byMarket.keys()].filter((m) => was(m) && !is(m));
    if (JSON.stringify(before) !== JSON.stringify(ctrl)) E.emit('controls', ctrl);
    // waiting orders, checks and day rolls on markets that reopened: at once rather than on the next timer
    if (resumed.length && listening) { bg(() => sweep()); bg(() => rollDue()); }
  }
  // the settings, at most CTRL_MS old (force: read now). A failed read keeps the last known settings and is tried again next time.
  async function controls(force) {
    const f = fixedCtrl(); if (f) return f;
    if (!force && ctrlAt && Date.now() - ctrlAt < CTRL_MS) return ctrl;
    if (!ctrlLoad) ctrlLoad = ADM().readControls(db).then(setControls).catch((e) => console.error('[trade] controls', e.message)).then(() => { ctrlLoad = null; });
    await ctrlLoad; return ctrl;
  }
  const onCtrlChange = (c) => { if (c && typeof c === 'object') setControls(c); else ctrlAt = 0; };
  if (!fixedCtrl()) ADM().events.on('change', onCtrlChange);
  // kv trade.markets: per-market settings ({ "<MARKET-ID>": { oiPct: 0.01, status } }, fractions)
  const marketsCfg = async () => (await controls()).markets;
  // markets that are not open, for the API: { all: Halt All on, status: { "<MARKET-ID>": 'close_only' | 'halted' } }
  function marketStatus() {
    const c = ctrlNow(); const out = { all: plain(c.halt).all === true, status: {} };
    for (const id of Object.keys(plain(c.markets))) { const s = ADM().statusOf(c, id); if (s !== 'open') out.status[id] = s; }
    return out;
  }
  const inst = (id) => feed.instrument(id);
  // the feed's quote; a market the board halted reads as halted (ctrlHalt) so every price-driven path waits as on a stale feed
  const quote = (id) => { const q = feed.quote(id); if (!q || statusNow(id) !== 'halted') return q; return Object.assign({}, q, { halted: true, haltWhy: q.halted ? q.haltWhy : 'halted by FundedSky', ctrlHalt: true }); };
  // a market held in P whose quote is not live (halted by the board, or a stale feed): checks wait while there is one
  const waitingOn = (P) => { const p = P.find((x) => { const q = quote(x.market); return !q || q.halted || !(+q.mark > 0); }); return p ? p.market : null; };
  const labelOf = (id) => { const i = inst(id); return (i && i.label) || id; };
  // ---------- position sizes on the size step (owner, Dec 28 2026) ----------
  // Partial fills add up in floating point, so a position that should be flat could keep a dust size (WLD-PERP -1e-10) that no
  // close can match (an order's size is rounded to the step, so it is 0: "The smallest size is 1"). fill() keeps every position
  // on its market's size step and anything under half a step is flat. A market the feed does not know (yet): under DUST is flat,
  // anything else is kept to 1e-10 as before.
  const DUST = 1e-8;
  const stepOf = (m) => { const i = inst(m); return i && Number.isInteger(i.szDec) && i.szDec >= 0 ? INS.sizeStepOf(i.szDec) : null; };
  const isDust = (sz, m) => { const st = stepOf(m); return Math.abs(+sz) < (st ? st / 2 : DUST); };
  function onStep(sz, m) {
    if (isDust(sz, m)) return 0; const st = stepOf(m); if (!st) return r10(sz);
    return sgn(sz) * +(Math.round(Math.abs(sz) / st) * st).toFixed(inst(m).szDec);
  }
  // a market held in P that the board halted (or null)
  const haltedIn = (P) => { const p = P.find((x) => statusNow(x.market) === 'halted'); return p ? p.market : null; };
  // a market SkyX no longer offers (not on the trading engine's list, server/trade/offered.js): nothing that adds exposure; closing,
  // reducing and cancelling still work, and its prices, triggers, liquidation and rule checks carry on (it stays in our feed)
  const offeredGate = (id, posSz, dirn, sz) => { if (!OFF.exact(id) && POL.grows(posSz, dirn, sz)) bad(OFF.MSG, 409); };
  // highest leverage for this account on a market: the market's own, and for prop accounts the rules' class cap (0: not tradable)
  // a thin market (see the header): why ('list' | 'dex' | 'volume') or null. 24h volume counts only once the feed has one.
  const thinOf = (ins) => {
    if (!ins) return null; const c = cfg;
    if ((c.thinMarkets || []).includes(ins.id)) return 'list';
    if (ins.dex && (c.thinDexes || []).includes(ins.dex)) return 'dex';
    const q = feed.quote(ins.id); const v = q ? q.dayNtlVlm : null;
    return c.thinVolume > 0 && v != null && Number.isFinite(+v) && +v < c.thinVolume ? 'volume' : null;
  };
  const thinLev = () => Math.max(1, Math.floor(cfg.thinMaxLev) || 1);
  // the open-interest share (fraction) a thin market allows prop accounts (null: not thin)
  const thinOiOf = (ins) => (thinOf(ins) && cfg.thinOiPct > 0 ? Math.min(1, cfg.thinOiPct / 100) : null);
  // the market's own ceiling for everyone: Hyperliquid's (with TRADE_LEV_CAP), lower on a thin market
  const marketMaxLev = (ins) => (thinOf(ins) ? Math.min(ins.maxLev, thinLev()) : ins.maxLev);
  const capOf = (a, ins) => { const m = marketMaxLev(ins); const c = POL.forAccount(a).maxLev(ins); return c == null ? m : Math.max(0, Math.min(m, c)); };
  const levOf = (a, m) => { const ins = inst(m); const L = (a.lev || {})[m]; const max = ins ? capOf(a, ins) : 1; return Math.max(1, Math.min(max, parseInt(L, 10) || Math.min(cfg.defaultLev, max))); };
  // every market the positions are in has a live price (a missing or halted quote postpones rule checks and the day roll)
  const fresh = (P) => P.every((p) => { const q = quote(p.market); return !!q && !q.halted && +q.mark > 0; });
  // ---------- realistic fills: execution delay and depth taken ----------
  // clock: { now() ms, sleep(ms) } (tests inject one, so the delay and the depth window are deterministic)
  const clock = o.clock || { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
  // depth taken: "<user>|<market>|<side>" -> [{ at, sz }], newest last (see the header)
  const taken = new Map();
  const takenKey = (a, m, side) => `${a.user_id}|${m}|${side}`;
  function takenSz(key, now = clock.now()) {
    const L = taken.get(key); if (!L) return 0; const w = cfg.depthWindowMs; let i = 0;
    while (i < L.length && now - L[i].at >= w) i++; if (i) L.splice(0, i);
    if (!L.length) { taken.delete(key); return 0; }
    return L.reduce((s, x) => s + x.sz, 0);
  }
  function pruneTaken() { const now = clock.now(); for (const k of [...taken.keys()]) takenSz(k, now); }
  // walk the book after what this trader took in the window and reserve what it fills, in one synchronous step (so two orders
  // of the same trader on two accounts at once cannot both get the same depth). release() gives it back (the order was refused).
  function take(a, m, side, levels, sz, stopPx) {
    const key = takenKey(a, m, side); const now = clock.now(); const skip = takenSz(key, now);
    const w = walk(levels || [], sz, side, stopPx, false, skip); w.skipped = r10(skip);
    let rec = null; if (w.filled > 0) { rec = { at: now, sz: w.filled }; if (!taken.has(key)) taken.set(key, []); taken.get(key).push(rec); }
    w.release = () => { if (!rec) return; const L = taken.get(key); const i = L ? L.indexOf(rec) : -1; if (i >= 0) L.splice(i, 1); rec = null; };
    return w;
  }
  // what a walk would fill now for this trader, without reserving it
  const peek = (a, m, side, levels, sz, stopPx) => walk(levels || [], sz, side, stopPx, false, takenSz(takenKey(a, m, side)));
  // The most a market order of this trader fills on this book right now: the levels within maxSlipPct of the mid, after the depth
  // they took in the last depthWindowMs, rounded down to the size step (the same walk as the fill). -> { sz, skipped } | null
  // (no book, mid or instrument: not known, nothing is refused on it). limits() gives the ticket maxSlipPct to show the same number.
  function maxAtMarket(a, m, side, book, c) {
    const q = feed.quote(m); const ins = inst(m); if (!book || !q || !(q.mid > 0) || !ins) return null;
    const skip = takenSz(takenKey(a, m, side)); const bound = q.mid * (1 + (side === 'buy' ? 1 : -1) * c.maxSlipPct);
    const w = walk(side === 'buy' ? book.asks : book.bids, 1e15, side, bound, false, skip);
    return { sz: INS.roundSz(w.filled, ins.szDec), skipped: r10(skip) };
  }
  // a walk past a fast book's top 5 levels whose deeper levels are old reads REST depth first (feed.depthFor; on failure the book as
  // it was). sz is the order's own size (depth this trader took in the window is not added: at worst no extra read).
  // The feed bounds the wait (about 1.2 s, then a 10 s per-market cooldown, one shared read); whatever happens there, a fill,
  // a resting order (execResting) or a liquidation goes on with the book it already holds, never with none
  const deep = async (m, book, side, sz, bound) => {
    if (!book || typeof feed.depthFor !== 'function') return book;
    try { return (await feed.depthFor(m, book, side, sz, bound)) || book; } catch (e) { console.error('[trade] order book depth ' + m, e.message); return book; }
  };
  const slipText = (c) => `${r6(c.maxSlipPct * 100)}%`;
  const baseOf = (ins) => ins.sym || ins.coin || ins.label;
  const maxAtMarketMsg = (ins, mx, c) => `Max size at market right now is ${mx.sz.toLocaleString('en-US', { maximumFractionDigits: ins.szDec })} ${baseOf(ins)} (not enough liquidity within ${slipText(c)}). Lower the size or use a limit order.`;
  const noLiqMsg = (ins, c, skipped) => (skipped > 0 ? `Not enough liquidity for ${ins.label} within ${slipText(c)} of the price right now: your orders of the last few seconds already took the size near the price. Try again in a few seconds.` : `Not enough liquidity for ${ins.label} within ${slipText(c)} of the price.`);
  // the first book received at or after since (ms): waits for it, at most bookMaxAge after since; then one direct read.
  // null: none came (the caller refuses or waits).
  async function bookAfter(m, since, c) {
    const wait = since - clock.now(); if (wait > 0) await clock.sleep(wait);
    const until = since + Math.max(250, c.bookMaxAge);
    for (let i = 0; i < 1000; i++) {
      const b = await feed.bookFor(m, c.bookMaxAge); if (b && b.t >= since) return b;
      if (clock.now() >= until) break; await clock.sleep(25);
    }
    const b = await feed.bookFor(m, 0); return b && b.t >= since ? b : null;
  }

  const txCtx = new WeakMap(); // transaction client -> { events } (outbox rows written in it, emitted after the commit)
  const hooks = [];
  function onTx(fn) { if (typeof fn === 'function') hooks.push(fn); return () => { const i = hooks.indexOf(fn); if (i >= 0) hooks.splice(i, 1); }; }

  // in-memory index of what the price loop has to look at: open orders and positions by market
  const byMarket = new Map(); // market -> { orders: Map(id -> row), accts: Set(acctId) }
  const acctMarkets = new Map(); // acctId -> Set(market) it appears in
  const acctCache = new Map(); // acctId -> { a: account row, P: position rows }, refreshed after every committed change (hot-path liquidation checks)
  const watched = new Set();
  const slot = (m) => { let s = byMarket.get(m); if (!s) { s = { orders: new Map(), accts: new Set() }; byMarket.set(m, s); } return s; };
  async function refresh(acctId) {
    for (const m of acctMarkets.get(acctId) || []) { const s = byMarket.get(m); if (!s) continue; s.accts.delete(acctId); for (const [id, r] of s.orders) if (r.acct_id === acctId) s.orders.delete(id); }
    const ms = new Set();
    const [a, P, O] = await Promise.all([db.one('SELECT * FROM trade_accounts WHERE id=$1', [acctId]), db.all('SELECT * FROM trade_positions WHERE acct_id=$1', [acctId]), db.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND status='open' ORDER BY created_at, id", [acctId])]);
    if (a && P.length) acctCache.set(acctId, { a, P }); else acctCache.delete(acctId);
    for (const p of P) { slot(p.market).accts.add(acctId); ms.add(p.market); }
    for (const r of O) { slot(r.market).orders.set(r.id, r.trail_by ? trailKeep(r) : r); ms.add(r.market); }
    acctMarkets.set(acctId, ms); syncWatch();
  }
  function syncWatch() {
    const need = new Set(); for (const [m, s] of byMarket) if (s.orders.size || s.accts.size) need.add(m); else byMarket.delete(m);
    // a market the feed does not know yet (cold start before its market list loaded) is tried again on the next 'markets' event
    for (const m of need) if (!watched.has(m) && feed.watch && feed.watch(m, 'book')) { feed.watch(m, 'ctx'); watched.add(m); }
    for (const m of [...watched]) if (!need.has(m)) { if (feed.unwatch) { feed.unwatch(m, 'book'); feed.unwatch(m, 'ctx'); } watched.delete(m); }
  }
  // an account that no longer exists (a mock wipe, a test clean-up) leaves the price loop's memory at once, so the loop stops
  // asking for it (every lookup would end in "not found")
  function evict(acctId) {
    for (const m of acctMarkets.get(acctId) || []) { const s = byMarket.get(m); if (!s) continue; s.accts.delete(acctId); for (const [id, r] of s.orders) if (r.acct_id === acctId) s.orders.delete(id); }
    acctMarkets.delete(acctId); acctCache.delete(acctId); syncWatch();
  }
  const changed = async (acctId, userId) => { await refresh(acctId).catch((e) => console.error('[trade] refresh', e.message)); await PSN.reload(acctId).catch((e) => console.error('[trade] personal refresh', e.message)); E.emit('acct', acctId, userId); };
  const emitEvents = (L) => { for (const e of L || []) E.emit('event', e); if (L && L.length) E.emit('outbox', L.length); };
  // after a change committed by someone else's transaction (bridge: openProp, adjust, pauseIn, closeIn in its own tx)
  async function notify(acctId) { const a = await db.one('SELECT user_id FROM trade_accounts WHERE id=$1', [acctId]); if (a) await changed(+acctId, a.user_id); }

  // one transaction holding the account's row lock; fn(t, acct, positions, openOrders, fsAccount)
  // opts.fs: also lock the FundedSky account row (accounts), always after trade_accounts
  async function locked(acctId, fn, opts = {}) {
    const ctx = { events: [], quiet: false };
    const out = await db.tx(async (t) => {
      txCtx.set(t, ctx);
      const a = await t.one('SELECT * FROM trade_accounts WHERE id=$1 FOR UPDATE', [acctId]); if (!a) { evict(+acctId); bad('That trading account was not found.', 404); }
      // an account on the Paper Trading Engine (server/pte) is never changed here: PTE owns its orders, balance and rules (fail closed)
      if (notOurs(a)) { evict(+acctId); bad('This account trades on the new trading engine; this action is not available here.', 409); }
      const fs = opts.fs && a.fs_account ? await t.one('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [a.fs_account]) : null;
      const P = await t.all('SELECT * FROM trade_positions WHERE acct_id=$1 ORDER BY market', [acctId]);
      const O = await t.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND status IN ('open','waiting') ORDER BY id", [acctId]);
      const r = await fn(t, a, P, O, fs); await t.q('UPDATE trade_accounts SET balance=$2, updated_at=now() WHERE id=$1', [a.id, r6(+a.balance)]);
      if (PROP(a)) await finish(t, a, ctx);
      return { r, a };
    });
    // quiet: nothing the trader sees changed (a day base stored for an account that had none): no 'acct' event
    if (ctx.quiet && !ctx.events.length) await refresh(+acctId).catch((e) => console.error('[trade] refresh', e.message));
    else await changed(+acctId, out.a.user_id);
    emitEvents(ctx.events); return out.r;
  }
  // end of every prop change, in its transaction: the high-water mark, then the bridge's hooks
  async function finish(t, a, ctx) {
    const P = await t.all('SELECT * FROM trade_positions WHERE acct_id=$1 ORDER BY market', [a.id]);
    const s = summary(a, P, [], quote, inst);
    if (fresh(P) && (a.high_water == null || s.equity > +a.high_water)) { a.high_water = s.equity; await t.q('UPDATE trade_accounts SET high_water=$2 WHERE id=$1', [a.id, s.equity]); }
    // funded trailing max loss (rules.trailLines): a new highest closed balance moves the line up, never down; the lock is audited once
    { const S2 = R.trailLines(a.rules, +a.balance); if (S2) { const wasLocked = !!((a.rules || {}).trail || {}).locked; await t.q('UPDATE trade_accounts SET rules=$2 WHERE id=$1', [a.id, JSON.stringify(S2)]); a.rules = S2;
      if (S2.trail.locked && !wasLocked) await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['trade.max_line_locked', 'T' + a.id, JSON.stringify({ fsAccount: a.fs_account || null, line: S2.lines.max, high: S2.trail.high, balance: r6(+a.balance) })]); } }
    for (const h of hooks) await h(t, a, { events: ctx.events.slice(), positions: P, sum: s });
  }

  // ---------- prop accounts: outbox, days, rule checks ----------
  // One outbox row and its audit row, in the caller's transaction. A key already used writes nothing (returns null).
  async function event(t, a, kind, data, key, actor) {
    if (!key) { const n = await t.one('SELECT count(*)::int AS n FROM trade_events WHERE acct_id=$1 AND kind=$2', [a.id, kind]); key = `${kind}:${a.id}:${n.n + 1}`; }
    const d = Object.assign({ fsAccount: a.fs_account || null }, data || {});
    const row = await t.one('INSERT INTO trade_events(acct_id,fs_account,kind,key,data) VALUES($1,$2,$3,$4,$5) ON CONFLICT (key) WHERE key IS NOT NULL DO NOTHING RETURNING id, key', [a.id, a.fs_account || null, kind, key, JSON.stringify(d)]);
    if (!row) return null;
    await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actor || null, 'trade.' + kind, 'T' + a.id, JSON.stringify(Object.assign({ key, event: row.id }, d))]);
    const c = txCtx.get(t); if (c) c.events.push({ id: row.id, acctId: a.id, kind, key });
    return row;
  }
  // the account's current trading day ('YYYY-MM-DD'): the day of day_start_at (a postponed roll keeps the old day), else today
  // the account's UTC day is over (or it has none yet): roll it before anything is booked or judged on it
  const dayDue = (a, now = new Date()) => !a.day_start_at || new Date(a.day_start_at) < R.utcMidnight(now);
  const dayOfAcct = (a) => (a.day_start_at ? R.utcDay(a.day_start_at) : R.utcDay());
  async function dayAdd(t, a, d) {
    await t.q(`INSERT INTO trade_days(acct_id,day,start_equity,realized,fees,funding,trades,volume) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (acct_id,day) DO UPDATE SET realized=trade_days.realized+EXCLUDED.realized, fees=trade_days.fees+EXCLUDED.fees, funding=trade_days.funding+EXCLUDED.funding, trades=trade_days.trades+EXCLUDED.trades, volume=trade_days.volume+EXCLUDED.volume`,
    [a.id, dayOfAcct(a), a.day_start_equity != null ? +a.day_start_equity : r6(+a.balance), r6(d.realized || 0), r6(d.fees || 0), r6(d.funding || 0), d.trades || 0, r6(d.volume || 0)]);
  }
  // UTC day roll for one locked account: close the day row, start the next at dayStartEquity(balance, equity). An account without a
  // day yet (made before this column) just starts one. Postponed (returns { stale }) while a market it holds has no live price.
  async function rollIn(t, a, P, O, now = new Date()) {
    if (!PROP(a) || !LIVE.includes(a.status)) return null;
    const mid = R.utcMidnight(now); if (a.day_start_at && new Date(a.day_start_at) >= mid) return null;
    if (!fresh(P)) return { stale: true };
    const s = summary(a, P, O, quote, inst); const eq = s.equity;
    const old = a.day_start_at ? R.utcDay(a.day_start_at) : null; const oldDse = a.day_start_equity == null ? null : +a.day_start_equity;
    const dse = R.dayStartEquity(a.balance, eq); const day = R.utcDay(mid);
    let row = null;
    if (old) row = await t.one('INSERT INTO trade_days(acct_id,day,start_equity,end_equity) VALUES($1,$2,$3,$4) ON CONFLICT (acct_id,day) DO UPDATE SET end_equity=EXCLUDED.end_equity RETURNING *', [a.id, old, oldDse != null ? oldDse : dse, eq]);
    await t.q('INSERT INTO trade_days(acct_id,day,start_equity) VALUES($1,$2,$3) ON CONFLICT (acct_id,day) DO UPDATE SET start_equity=EXCLUDED.start_equity', [a.id, day, dse]);
    await t.q('UPDATE trade_accounts SET day_start_equity=$2, day_start_at=$3 WHERE id=$1', [a.id, dse, mid]);
    a.day_start_equity = dse; a.day_start_at = mid;
    if (old) await event(t, a, 'day_closed', { day: old, startEquity: oldDse, endEquity: eq, balance: r6(+a.balance), realized: +row.realized, fees: +row.fees, funding: +row.funding, trades: row.trades, volume: +row.volume, open: P.length, next: { day, startEquity: dse } }, `day_closed:${a.id}:${old}`);
    return { rolled: !!old, init: !old, day, closed: old, dayStartEquity: dse };
  }
  // close every position at its mark (taker fee), inside the lock; prices must be fresh (checked by the caller)
  async function closeAll(t, a, P, O, kind) {
    const out = [];
    for (const p of [...P]) {
      const side = +p.sz > 0 ? 'sell' : 'buy'; const mark = +quote(p.market).mark;
      await fill(t, a, P, O, { market: p.market, side, sz: Math.abs(+p.sz), px: mark, liquidity: 'taker', kind, bookPx: null });
      out.push({ market: p.market, sz: +p.sz, px: mark });
    }
    return out;
  }
  async function breachIn(t, a, P, O, b) {
    const n = await t.q("UPDATE trade_orders SET status='cancelled', reason='A rule was broken', updated_at=now() WHERE acct_id=$1 AND status IN ('open','waiting')", [a.id]); O.length = 0;
    const closed = await closeAll(t, a, P, O, 'breach');
    const msg = clean(b.msg, 500);
    await t.q("UPDATE trade_accounts SET status='breached', breached_at=now(), closed_reason=$2 WHERE id=$1", [a.id, msg]); const was = a.status; a.status = 'breached'; a.closed_reason = msg;
    await event(t, a, 'breached', { rule: b.rule, line: b.line, equity: b.equity, msg, was, closed, cancelled: n.rowCount, balance: r6(+a.balance), dayStartEquity: a.day_start_equity != null ? +a.day_start_equity : null });
    console.log(`[trade] account T${a.id} breached: ${msg}`);
  }
  async function passIn(t, a, O, s, c) {
    const n = await t.q("UPDATE trade_orders SET status='cancelled', reason='The evaluation passed', updated_at=now() WHERE acct_id=$1 AND status IN ('open','waiting')", [a.id]); O.length = 0;
    await t.q("UPDATE trade_accounts SET status='passed', passed_at=now() WHERE id=$1", [a.id]); a.status = 'passed';
    await event(t, a, 'passed', { equity: s.equity, balance: r6(+a.balance), target: c.lines.target, cancelled: n.rowCount });
  }
  // Judge a locked prop account on fresh prices: breach (rule or margin) -> breachIn; flat at target -> passIn.
  // -> { skipped } | { stale } | { breach, check } | { pass, check } | { check }
  async function judge(t, a, P, O) {
    if (!PROP(a) || !LIVE.includes(a.status)) return { skipped: true };
    if (!fresh(P)) return { stale: true };
    const s = summary(a, P, O, quote, inst);
    // a day that is over rolls first, so a resting fill or funding just after 00:00 UTC is judged against today's line, not yesterday's
    if (a.day_start_equity == null || dayDue(a)) { const r = await rollIn(t, a, P, O); if (r && r.stale) return { stale: true }; }
    const c = R.perpsCheck(a.rules || {}, { equity: s.equity, dayStartEquity: a.day_start_equity, open: P.length > 0, status: 'active' });
    let b = c.breach;
    if (!b && P.length && s.equity < s.maint) b = { rule: 'margin', line: s.maint, equity: Math.round(s.equity * 100) / 100, msg: 'Margin: equity fell below the maintenance margin' };
    if (b) { await breachIn(t, a, P, O, b); return { breach: b, check: c }; }
    if (c.pass && a.status === 'active') { await passIn(t, a, O, s, c); return { pass: true, check: c }; }
    return { check: c };
  }
  const freshRows = async (t, a) => [await t.all('SELECT * FROM trade_positions WHERE acct_id=$1 ORDER BY market', [a.id]), await t.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND status IN ('open','waiting') ORDER BY id", [a.id])];
  const needProp = (a) => { if (!PROP(a)) bad('Only evaluation, funded and competition accounts can do that.', 403); };

  // a fill inside locked(): position, balance, the fill row and the order's progress
  async function fill(t, a, P, O, f) {
    const c = await config(); const fp = feesFor(c, inst(f.market) || { id: f.market }); const bps = f.liquidity === 'maker' ? fp.maker : fp.taker;
    const fee = r6(f.sz * f.px * bps / 1e4); const i = P.findIndex((p) => p.market === f.market); const pos = i >= 0 ? P[i] : null;
    const n = applyFill(pos ? { sz: +pos.sz, entry: +pos.entry_px } : null, f.side, f.sz, f.px);
    // the new size on the market's size step; under half a step is flat (no dust row left behind, see onStep)
    n.sz = onStep(n.sz, f.market); if (!n.sz) n.flipped = false;
    a.balance = r6(+a.balance + n.realized - fee);
    const lev = levOf(a, f.market);
    if (!n.sz) { await t.q('DELETE FROM trade_positions WHERE acct_id=$1 AND market=$2', [a.id, f.market]); if (i >= 0) P.splice(i, 1); }
    else {
      const row = await t.one(`INSERT INTO trade_positions(acct_id,market,sz,entry_px,lev,realized,opened_at) VALUES($1,$2,$3,$4,$5,$6,now())
        ON CONFLICT (acct_id,market) DO UPDATE SET sz=$3, entry_px=$4, lev=$5, realized=trade_positions.realized+$6, opened_at=CASE WHEN $7 THEN now() ELSE trade_positions.opened_at END, updated_at=now() RETURNING *`, [a.id, f.market, n.sz, r10(n.entry), lev, r6(n.realized), n.opened]);
      if (i >= 0) P[i] = row; else P.push(row);
    }
    const slip = f.bookPx ? r6(Math.abs(f.px / f.bookPx - 1) * 1e4) : null; const q = quote(f.market) || {};
    // the position before this fill (signed size, entry) and the leverage: a fill that reduces, closes or flips records the closed
    // position's leverage (for the closed part's return on margin), any other fill the leverage it opens or adds at
    const pb = pos ? +pos.sz : 0; const closes = pb !== 0 && (pb > 0) !== (f.side === 'buy'); const flev = closes && pos.lev ? +pos.lev : lev;
    const fr = await t.one('INSERT INTO trade_fills(acct_id,epoch,order_id,market,side,px,sz,fee,liquidity,kind,realized,mark_px,book_px,slip_bps,balance_after,pos_before,entry_before,lev) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *',
      [a.id, a.epoch, f.orderId || null, f.market, f.side, f.px, f.sz, fee, f.liquidity || 'taker', f.kind || 'trade', r6(n.realized), q.mark || null, f.bookPx || null, slip, a.balance, pb, pos ? +pos.entry_px : null, flev]);
    if (f.orderId) {
      await t.q('UPDATE trade_orders SET filled_sz=filled_sz+$2, avg_px=CASE WHEN filled_sz+$2 > 0 THEN (COALESCE(avg_px,0)*filled_sz + $3*$2)/(filled_sz+$2) END, updated_at=now() WHERE id=$1', [f.orderId, f.sz, f.px]);
      const on = await t.all("UPDATE trade_orders SET status='open', updated_at=now() WHERE parent_id=$1 AND status='waiting' RETURNING id, type, side, sz, trigger_px, trail_by, trail_val, trail_act, trail_base, leg_pct, leg_no", [f.orderId]);
      // a trailing stop leg active for the first time starts from this fill's price (a parked leg coming back keeps its trigger)
      for (const x of on) if (x.trail_by && x.trail_base == null) await trailStart(t, x, f.px, inst(f.market));
      // its take profit levels, sized again from what it has filled now
      await sizeLegs(t, f.orderId, f.market, P);
      if (on.length && n.sz && !n.flipped) await replaceOlder(t, a, f, on, n.sz);
    }
    // the position closed (flat) or flipped (one order larger than it): the reduce-only orders and TP/SL that protected it no longer
    // fit, so they are cancelled. Kept: this order; on a flip, its own TP/SL (they protect the new side); and the TP/SL of another
    // entry order still resting in this market (they belong to that order: 'waiting' ones stay waiting, and ones a partial fill
    // made active go back to waiting, so they become active again when that entry fills). The waiting TP/SL of a reduce-only order
    // cancelled here go with it.
    if (!n.sz || n.flipped) {
      const why = n.sz ? 'Position flipped' : 'Position closed'; const oid = f.orderId || null;
      await t.q("UPDATE trade_orders c SET status='waiting', updated_at=now() FROM trade_orders p WHERE c.parent_id=p.id AND c.acct_id=$1 AND c.market=$2 AND c.reduce_only AND c.status='open' AND p.status='open' AND NOT p.reduce_only AND p.id <> COALESCE($3::bigint, 0)", [a.id, f.market, oid]);
      // a waiting trailing stop (parked now or earlier) followed the position that is gone: it starts again from its entry's next fill
      // (trailStart), never at the old position's trigger
      const rs = await t.all("UPDATE trade_orders SET trail_base=NULL, trail_ext=NULL WHERE acct_id=$1 AND market=$2 AND status='waiting' AND trail_by IS NOT NULL AND trail_base IS NOT NULL RETURNING id", [a.id, f.market]);
      for (const x of rs) trailMem.delete(String(x.id));
      const gone = await t.all("UPDATE trade_orders SET status='cancelled', reason=$4, updated_at=now() WHERE acct_id=$1 AND market=$2 AND reduce_only AND status='open' AND id <> COALESCE($3::bigint, 0) AND ($5 OR $3::bigint IS NULL OR parent_id IS DISTINCT FROM $3::bigint) RETURNING id", [a.id, f.market, oid, why, !n.sz]);
      if (gone.length) await t.q("UPDATE trade_orders SET status='cancelled', reason=$2, updated_at=now() WHERE parent_id = ANY($1::bigint[]) AND status='waiting'", [gone.map((x) => x.id), why]);
    }
    if (PROP(a)) await dayAdd(t, a, { realized: n.realized, fees: fee, trades: 1, volume: f.sz * f.px });
    return fr;
  }
  // One take profit and one stop loss per position: the newest wins. When an entry's own TP / SL become active (its first fill,
  // part or whole) on a position that already has a whole-position TP and/or SL, the older one of the same kind is cancelled in
  // this same transaction, so there is never a moment with two stops or none. Only kinds the new order has (a new SL alone keeps
  // the old TP), only legs on the position's closing side, and never a leg that has started to fill (it is closing the position
  // now). The trader is told (bell, the order's reason, the order answer's `replaced`) and it is audited.
  // An older leg that belongs to another entry order still resting (partly filled, not reduce-only) is not cancelled but goes back
  // to 'waiting' on that order, as when a position goes flat (fill, below): it becomes active again when that order fills more, so
  // the rest of that order never opens without its stop. Those parked legs are audited (parked) and left out of the bell and `replaced`.
  const REPLACED = { tp: 'Replaced by the take profit of a newer order', sl: 'Replaced by the stop loss of a newer order' };
  async function replaceOlder(t, a, f, on, psz) {
    // the new order's own whole-position legs, and its take profit levels (they count as its take profit)
    const side = psz > 0 ? 'sell' : 'buy'; const mine = on.filter((x) => x.side === side && (x.sz == null || x.leg_pct != null)); const kinds = [...new Set(mine.map((x) => x.type))]; if (!kinds.length) return;
    const parked = await t.all("UPDATE trade_orders c SET status='waiting', updated_at=now() FROM trade_orders p WHERE c.parent_id=p.id AND c.acct_id=$1 AND c.market=$2 AND c.status='open' AND c.reduce_only AND c.sz IS NULL AND c.side=$3 AND c.type = ANY($4::text[]) AND c.filled_sz = 0 AND NOT (c.id = ANY($5::bigint[])) AND p.status='open' AND NOT p.reduce_only AND p.id <> COALESCE($6::bigint, 0) RETURNING c.id, c.type, c.trigger_px, c.parent_id",
      [a.id, f.market, side, kinds, on.map((x) => x.id), f.orderId || null]);
    const gone = await t.all("UPDATE trade_orders SET status='cancelled', reason=CASE WHEN type='tp' THEN $5 ELSE $6 END, updated_at=now() WHERE acct_id=$1 AND market=$2 AND status='open' AND reduce_only AND sz IS NULL AND side=$3 AND type = ANY($4::text[]) AND filled_sz = 0 AND NOT (id = ANY($7::bigint[])) RETURNING id, type, trigger_px, trail_by, leg_no",
      [a.id, f.market, side, kinds, REPLACED.tp, REPLACED.sl, on.map((x) => x.id)]);
    // a whole-position take profit also replaces the position's take profit levels (open ones that have not started to fill, and the
    // waiting ones of a partly filled entry, which belong to the position too); levels of an entry that has not filled stay with it
    if (mine.some((x) => x.type === 'tp' && x.sz == null && x.leg_pct == null)) gone.push(...await legsGone(t, a, f.market, side, REPLACED.tp, on.map((x) => x.id), f.orderId));
    if (parked.length && !gone.length) await auditIn(t, a, 'trade.order.tpsl_replaced', { market: f.market, order: f.orderId, by: mine.map((x) => ({ id: x.id, type: x.type, trig: +x.trigger_px })), replaced: [], parked: parked.map((x) => ({ id: x.id, type: x.type, trig: +x.trigger_px, entry: x.parent_id })), position: psz });
    if (!gone.length) return;
    gone.sort((x, y) => (x.type === y.type ? Number(x.id) - Number(y.id) : x.type === 'tp' ? -1 : 1));
    const usd = (v) => '$' + (+v).toLocaleString('en-US', { maximumFractionDigits: 10 }); const label = labelOf(f.market);
    const was = gone.map((x) => `${x.trail_by ? 'trailing stop' : x.leg_no ? 'take profit ' + x.leg_no : TPSL_NAME[x.type]} at ${usd(x.trigger_px)}`).join(' and '); const what = [...new Set(gone.map((x) => x.type))].map((k) => TPSL_NAME[k]).join(' and ');
    await auditIn(t, a, 'trade.order.tpsl_replaced', { market: f.market, order: f.orderId, by: mine.map((x) => ({ id: x.id, type: x.type, trig: +x.trigger_px })), replaced: gone.map((x) => ({ id: x.id, type: x.type, trig: +x.trigger_px })), parked: parked.map((x) => ({ id: x.id, type: x.type, trig: +x.trigger_px, entry: x.parent_id })), position: psz });
    // the order that filled may be newer or older than the legs it replaced (a parked leg comes back when its resting entry fills
    // more), so the text says neither: its type (market / limit) and the position's previous legs
    const ot = f.orderId ? await t.one('SELECT type FROM trade_orders WHERE id=$1', [f.orderId]) : null; const kind = ot && (ot.type === 'limit' || ot.type === 'market') ? ot.type + ' ' : '';
    await require('../core').notify(t, a.user_id, `${what[0].toUpperCase() + what.slice(1)} replaced on ${label}`, `Your ${label} ${kind}order filled with its own ${what}, so the position's previous ${was} ${gone.length > 1 ? 'were' : 'was'} cancelled. A position keeps one stop loss and one take profit (one price, or take profit levels): the newest to become active replaces the older one.`, a.fs_account ? 'account?acct=' + a.fs_account : 'accounts');
    const c = txCtx.get(t); if (c) c.replaced = (c.replaced || []).concat(gone.map((x) => ({ id: x.id, type: x.type, trig: +x.trigger_px, market: f.market })));
  }

  // ---------- accounts ----------
  async function ensurePractice(userId) {
    const c = await config();
    let a = await db.one("SELECT * FROM trade_accounts WHERE user_id=$1 AND kind='practice'", [userId]);
    if (a) return a;
    a = await db.one("INSERT INTO trade_accounts(user_id,kind,start_balance,balance) VALUES($1,'practice',$2,$2) ON CONFLICT (user_id) WHERE kind='practice' DO NOTHING RETURNING *", [userId, c.startBalance]);
    if (a) { await audit(userId, 'trade.account.open', 'T' + a.id, { kind: 'practice', balance: c.startBalance }); return a; }
    return db.one("SELECT * FROM trade_accounts WHERE user_id=$1 AND kind='practice'", [userId]);
  }
  async function state(acctId) {
    const a = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [acctId]); if (!a) return null;
    const [P, O] = await Promise.all([db.all('SELECT * FROM trade_positions WHERE acct_id=$1 ORDER BY market', [acctId]), db.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND status IN ('open','waiting') ORDER BY id DESC", [acctId])]);
    const c = await config(); await controls(); const s = summary(a, P, O, quote, inst);
    // each position's market status ('open' | 'close_only' | 'halted'); checksWait: a held market is halted, so rule checks,
    // liquidation and the day roll wait (prop accounts can then only reduce)
    for (const p of s.positions) p.status = statusNow(p.market);
    const hm = haltedIn(P);
    const acct = { id: a.id, kind: a.kind, status: a.status, start: +a.start_balance, epoch: a.epoch, resets: a.resets, liquidatedAt: a.liquidated_at, lev: a.lev || {}, checksWait: !!hm, haltedMarket: hm, payLock: a.pay_lock || null };
    // prop accounts: the linked FundedSky account, the day's starting equity (daily loss base) and the rule lines on current prices
    if (PROP(a)) {
      const dse = a.day_start_equity != null ? +a.day_start_equity : null; const k = R.perpsCheck(a.rules || {}, { equity: s.equity, dayStartEquity: dse, open: P.length > 0, status: 'active' });
      Object.assign(acct, { fsAccount: a.fs_account, dayStartEquity: dse, dayStartAt: a.day_start_at, highWater: a.high_water != null ? +a.high_water : null, closedReason: a.closed_reason || null, stale: !fresh(P), lines: k.lines, left: k.left });
      const S = a.rules || {}; const d = await db.one('SELECT count(*)::int AS n FROM trade_days WHERE acct_id=$1 AND trades > 0', [a.id]);
      Object.assign(acct, { rules: rulesView(S, s, k, dse), tradingDays: d ? d.n : 0, minDays: +S.minDays > 0 ? +S.minDays : null });
    } else {
      // Practice (no rules): the day's starting equity for today's P&L is the balance at 00:00 UTC (today's fills and funding taken
      // back off the balance; unrealized P&L at midnight is not known), and the trading days are the UTC days with a fill
      const x = await db.one(`SELECT (SELECT COALESCE(sum(realized - fee), 0) FROM trade_fills WHERE acct_id=$1 AND epoch=$2 AND created_at >= $3) AS f,
        (SELECT COALESCE(sum(amount), 0) FROM trade_funding WHERE acct_id=$1 AND epoch=$2 AND created_at >= $3) AS u,
        (SELECT count(DISTINCT (created_at AT TIME ZONE 'UTC')::date)::int FROM trade_fills WHERE acct_id=$1 AND epoch=$2) AS n`, [a.id, a.epoch, R.utcMidnight()]);
      Object.assign(acct, { dayStartEquity: r2(+a.balance - +x.f - +x.u), dayStartAt: R.utcMidnight(), rules: null, tradingDays: x.n, minDays: null });
    }
    // the trader's personal risk controls (Risk Settings): settings, pending loosening, lock and today's progress
    acct.personal = await PSN.view(a, P, O, s);
    return { acct, sum: s, orders: O.map(orderOut), fees: { taker: c.takerBps, maker: c.makerBps, tradfi: { taker: feesFor(c, { cat: 'stocks' }).taker, maker: feesFor(c, { cat: 'stocks' }).maker } }, defaultLev: c.defaultLev, minNotional: c.minNotional, markets: marketStatus() };
  }
  // Trade 2's rules shape from the snapshot and rules.perpsCheck's lines (k). Nothing is recomputed: the max loss floor is lines.max,
  // already trailed by rules.trailLines; daily loss is null when the plan has none; live perps always breach (dllMode 'breach').
  // used = limit - left (never below 0). Profit target null for funded and competition accounts.
  function rulesView(S, s, k, dse) {
    if (!S || S.mode !== 'perps') return null;
    const n = (v) => (v == null || v === '' || !Number.isFinite(+v) ? null : +v); const used = (lim, left) => (lim != null && left != null ? r2(Math.max(0, lim - left)) : null);
    const dll = n(S.dll) > 0 ? n(S.dll) : null; const ml = n(S.maxLoss) > 0 ? n(S.maxLoss) : null; const tg = n(S.target) > 0 ? n(S.target) : null; const trail = R.isTrail(S);
    return {
      start: n(S.start), ddType: S.ddType || 'static',
      dailyLoss: dll ? { limit: dll, floor: k.lines.daily, left: k.left.daily, used: used(dll, k.left.daily), base: dse, resetsAt: R.utcMidnight(new Date(), 1).getTime(), action: 'breach' } : null,
      maxLoss: ml || k.lines.max != null ? { limit: ml, floor: k.lines.max, left: k.left.max, used: used(ml, k.left.max), type: trail ? 'trailing' : 'static', high: trail ? n((S.trail || {}).high) : null, locked: trail ? !!(S.trail || {}).locked : null } : null,
      profitTarget: k.lines.target != null ? { target: tg, line: k.lines.target, left: k.left.target, progress: tg != null && k.left.target != null ? r2(Math.max(0, Math.min(tg, tg - k.left.target))) : null } : null
    };
  }
  // trail (trailing stops only): { by 'px' | 'pct', value, activation, from (trail_base, null while waiting for its entry), best (trail_ext), active }
  const trailOut = (r) => ({ by: r.trail_by, value: +r.trail_val, activation: r.trail_act != null ? +r.trail_act : null, from: r.trail_base != null ? +r.trail_base : null, best: r.trail_ext != null ? +r.trail_ext : null, active: r.trail_ext != null });
  const orderOut = (r) => Object.assign({ id: r.id, cid: r.cid, market: r.market, side: r.side, type: r.type, px: r.px, trig: r.trigger_px, sz: r.sz, filled: +r.filled_sz, avg: r.avg_px, reduceOnly: r.reduce_only, parent: r.parent_id, status: r.status, reason: r.reason, lev: r.lev, at: r.created_at, upd: r.updated_at }, r.trail_by ? { trail: trailOut(r) } : {}, r.leg_pct != null ? { leg: { no: r.leg_no, pct: +r.leg_pct }, then: r.on_fill || null } : {}, r.chase ? { chase: chaseOut(r.chase) } : {});
  // chase (chase orders only): { maxPct, ttlSec, from (its first price), until (ms), moves }
  const chaseOut = (c) => ({ maxPct: +c.max, ttlSec: +c.ttl, from: +c.from, until: +c.until, moves: +c.n || 0 });
  // History for one account's current epoch, newest first. o: { limit (1-500, default 200), before (id: older rows), after (id: newer
  // rows, the `limit` next after it, so catching up never skips one) }. Orders page on (updated_at, id), the order they are listed in; fills and funding on id.
  const ID = /^\d{1,18}$/;
  const fillDir = (f) => {
    const buy = f.side === 'buy'; const pb = f.pos_before == null ? null : +f.pos_before;
    // rows from before pos_before was recorded: a fill with realized P&L closed something, any other opened or added
    const closing = pb == null ? +f.realized !== 0 : pb !== 0 && (pb > 0) !== buy;
    return closing ? (buy ? 'Close Short' : 'Close Long') : (buy ? 'Open Long' : 'Open Short');
  };
  const fillOut = (f) => {
    const pb = f.pos_before == null ? null : +f.pos_before; const closing = pb != null && pb !== 0 && (pb > 0) !== (f.side === 'buy');
    return { id: f.id, order: f.order_id, market: f.market, side: f.side, px: +f.px, sz: +f.sz, fee: +f.fee, liquidity: f.liquidity, kind: f.kind, realized: +f.realized, slipBps: f.slip_bps, at: f.created_at,
      direction: fillDir(f), posBefore: pb, flipped: closing && +f.sz > Math.abs(pb), entryPrice: closing && f.entry_before != null ? +f.entry_before : null, closedSize: closing ? Math.min(+f.sz, Math.abs(pb)) : null, leverage: f.lev != null ? +f.lev : null };
  };
  async function history(acctId, kind, o = {}) {
    const a = await db.one('SELECT epoch FROM trade_accounts WHERE id=$1', [acctId]); if (!a) return [];
    const n = Math.max(1, Math.min(500, parseInt(o.limit, 10) || 200)); const before = ID.test(String(o.before || '')) ? String(o.before) : null; const after = before ? null : ID.test(String(o.after || '')) ? String(o.after) : null;
    const p = [acctId, a.epoch, n]; const cur = before || after; if (cur) p.push(cur);
    const ord = (k) => (after ? `ORDER BY ${k} LIMIT $3` : `ORDER BY ${k.replace(/,/g, ' DESC,')} DESC LIMIT $3`);
    const page = async (sql) => { const r = await db.all(sql, p); return after ? r.reverse() : r; };
    if (kind === 'fills') return (await page(`SELECT * FROM trade_fills WHERE acct_id=$1 AND epoch=$2${cur ? ` AND id ${after ? '>' : '<'} $4` : ''} ${ord('id')}`)).map(fillOut);
    if (kind === 'funding') return (await page(`SELECT * FROM trade_funding WHERE acct_id=$1 AND epoch=$2${cur ? ` AND id ${after ? '>' : '<'} $4` : ''} ${ord('id')}`)).map((f) => ({ id: f.id, market: f.market, hour: f.hour, rate: +f.rate, oracle: +f.oracle_px, sz: +f.sz, amount: +f.amount }));
    const kc = cur ? ` AND (updated_at, id) ${after ? '>' : '<'} (SELECT updated_at, id FROM trade_orders WHERE id=$4 AND acct_id=$1)` : '';
    return (await page(`SELECT * FROM trade_orders WHERE acct_id=$1 AND epoch=$2 AND status NOT IN ('open','waiting')${kc} ${ord('updated_at, id')}`)).map(orderOut);
  }

  // ---------- orders ----------
  const CID = /^[A-Za-z0-9_-]{8,64}$/;
  // the smallest size as text on the market's own step (10 ** -5 prints as 0.000009999999999999999)
  const stepTxt = (ins) => INS.sizeStepOf(ins.szDec).toFixed(Math.max(0, ins.szDec));
  // reduceOnly: true (or the text "true"), false (or "false") or left out; anything else is refused rather than read as an opening order
  const roIn = (v) => (v === true || v === 'true' ? true : v == null || v === false || v === 'false' ? false : bad('Reduce Only must be true or false.'));
  // number text: plain decimals with an optional exponent ("0x10", "Infinity" and "1_0" are not numbers here)
  const NUMTXT = /^\s*[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i;
  function parse(input) {
    const b = input || {}; const m = typeof b.market === 'string' ? b.market : ''; const ins = INS.ID_RE.test(m) ? inst(m) : null;
    if (!ins) bad('That market is not available.');
    if (typeof b.cid !== 'string' || !CID.test(b.cid)) bad('The order is missing its id. Refresh the page and try again.');
    const side = b.side === 'buy' || b.side === 'sell' ? b.side : bad('Choose Buy / Long or Sell / Short.');
    const type = b.type === 'market' || b.type === 'limit' || b.type === 'chase' ? b.type : bad('Choose Market, Limit or Chase.');
    // numbers come as numbers or number text only: a list ([1]) or true is not read as a number
    const num = (v) => (typeof v === 'number' || (typeof v === 'string' && NUMTXT.test(v)) ? +v : NaN);
    const sz0 = num(b.sz); if (!(sz0 > 0) || !Number.isFinite(sz0)) bad('Enter a size above zero.');
    const sz = INS.roundSz(sz0, ins.szDec); if (!(sz > 0)) bad(`The smallest size for ${ins.label} is ${stepTxt(ins)}.`);
    let px = null; if (type === 'limit') { const p = num(b.px); if (!(p > 0) || !Number.isFinite(p)) bad('Enter a limit price.'); px = INS.roundPx(p, ins.szDec); }
    // chase: its own limits (percent, seconds); the price comes from the book (placeOrder). slip: a market order's own max slippage
    const chase = type === 'chase' ? chaseIn(b.chase, num) : null;
    const slip = slipIn(b.slip, num);
    const opt = (k) => (b[k] == null || b[k] === '' ? null : num(b[k]) > 0 && Number.isFinite(num(b[k])) ? INS.roundPx(num(b[k]), ins.szDec) : bad(`Enter a valid ${k === 'tp' ? 'take profit' : 'stop loss'} price.`));
    const sl = opt('sl'); const trail = trailIn(b.trail, ins) || null;
    if (trail && sl != null) bad(BOTH_SL);
    const tp = opt('tp'); const tps = legsIn(b.tps, ins); if (tps && tp != null) bad(BOTH_TP);
    const be = b.beAfterTp1 === true; const trailAfter = trailIn(b.trailAfterTp1, ins) || null;
    if ((be || trailAfter) && !tps) bad(NEED_LEGS);
    const reduceOnly = roIn(b.reduceOnly);
    return { ins, market: m, cid: b.cid, side, type, sz, px, reduceOnly, tp, sl, trail, tps, chase, slip, onFill: be || trailAfter ? Object.assign({}, be ? { be: true } : {}, trailAfter ? { trail: { by: trailAfter.by, value: trailAfter.val } } : {}) : null };
  }
  // chase limits: { max: percent 0.1-10 (default 1), ttl: whole seconds 10-3600 (default 300) }; anything else is refused
  const CHASE_FIXED = 'A chase order moves its own price. Cancel it and place a new one to change it.';
  const CHASE = { max: 1, ttl: 300, maxLo: 0.1, maxHi: 10, ttlLo: 10, ttlHi: 3600 };
  function chaseIn(v, num) {
    if (v != null && (typeof v !== 'object' || Array.isArray(v))) bad('Chase settings are not valid. Refresh the page and try again.');
    const x = v || {}; const pick = (k) => (x[k] == null || x[k] === '' ? null : num(x[k]));
    const max = pick('maxPct'); const ttl = pick('ttlSec');
    if (max != null && !(max >= CHASE.maxLo && max <= CHASE.maxHi)) bad(`The max chase distance must be between ${CHASE.maxLo}% and ${CHASE.maxHi}%.`);
    if (ttl != null && !(Number.isInteger(ttl) && ttl >= CHASE.ttlLo && ttl <= CHASE.ttlHi)) bad(`The chase time limit must be a whole number of seconds from ${CHASE.ttlLo} to ${CHASE.ttlHi} (60 minutes).`);
    return { max: max != null ? r6(max) : CHASE.max, ttl: ttl != null ? ttl : CHASE.ttl };
  }
  // a market order's max slippage: percent 0.1-10 -> fraction, or null (the engine's bound); placeOrder never lets it above maxSlipPct
  function slipIn(v, num) {
    if (v == null || v === '') return null; const p = num(v);
    if (!(p >= 0.1 && p <= 10)) bad('Max slippage must be between 0.1% and 10%.');
    return r6(p / 100);
  }
  // where a chase order rests now: the best bid (buy) / best ask (sell) of the book, never at or through the other side of the book or
  // of the quote (crosses() fills a waiting limit on the quote): null when there is no such price (empty or crossed)
  function chaseTarget(side, book, q, ins) {
    if (!book || !book.bids || !book.asks || !book.bids.length || !book.asks.length) return null;
    const bb = +book.bids[0][0]; const ba = +book.asks[0][0]; const qb = q && +q.bid > 0 ? +q.bid : null; const qa = q && +q.ask > 0 ? +q.ask : null;
    if (side === 'buy') { const px = Math.min(bb, qb != null ? qb : bb); const ask = Math.min(ba, qa != null ? qa : ba); const r = INS.roundPx(px, ins.szDec); return r > 0 && r < ask ? r : null; }
    const px = Math.max(ba, qa != null ? qa : ba); const bid = Math.max(bb, qb != null ? qb : bb); const r = INS.roundPx(px, ins.szDec); return r > 0 && r > bid ? r : null;
  }
  // the furthest price a chase may move to (its first price + / - max %)
  const chaseBound = (side, ch) => (side === 'buy' ? +ch.from * (1 + ch.max / 100) : +ch.from * (1 - ch.max / 100));
  const halted = (ins) => { if (statusNow(ins.id) === 'halted') POL.marketGate('halted'); const q = quote(ins.id); if (!q || q.halted) bad(`Trading in ${ins.label} is paused because its price feed is not live${q && q.haltWhy ? ' (' + q.haltWhy + ')' : ''}. Try again in a moment.`, 409); return q; };
  // the status gate under the row lock (api.js gate() checks the same before the lock). op: 'open' (can add risk, leverage) | 'reduce'
  // pay_lock (a payout on this account is open, bridge.payLockSync): like paused, only reduce and close (cancels never come here)
  function gateIn(a, op) {
    if (a.status === 'active' && !a.pay_lock) return;
    if ((a.status === 'paused' || a.status === 'active') && op === 'reduce') return;
    if (a.status === 'liquidated') bad('This practice account was liquidated. Reset it to trade again.', 409);
    let msg = null; try { msg = require('./api').reasonOf(a); } catch (e) { msg = null; }
    bad(msg || 'This account cannot trade right now.', 409);
  }
  const active = (a) => gateIn(a, 'open');
  // a prop account whose UTC day is over rolls (and is judged) in its own transaction before the order's, so a breach found at the
  // roll is kept even when the order is then refused
  async function rollFirst(acctId) {
    const a = await db.one('SELECT kind, status, day_start_at, engine FROM trade_accounts WHERE id=$1', [acctId]);
    if (a && PROP(a) && !notOurs(a) && LIVE.includes(a.status) && (!a.day_start_at || new Date(a.day_start_at) < R.utcMidnight())) await enforce(acctId).catch((e) => console.error('[trade] roll T' + acctId, e.message));
  }

  // An order this account already made with this cid -> { order, dup: true }, or null. A cid used before a Practice reset (an older
  // epoch) is refused: it is never answered with a pre-reset order as if it were today's (cids stay unique per account, schema.sql)
  async function byCid(q, acctId, cid) {
    const r = await q.one('SELECT o.*, a.epoch AS acct_epoch FROM trade_orders o JOIN trade_accounts a ON a.id=o.acct_id WHERE o.acct_id=$1 AND o.cid=$2', [acctId, cid]); if (!r) return null;
    if (String(r.epoch) !== String(r.acct_epoch)) bad('That order id was used before this account was reset. Refresh the page and try again.', 409);
    return { order: orderOut(r), dup: true };
  }
  async function placeOrder(acctId, input) {
    const c0 = await config(); const o = parse(input); const { ins } = o;
    // a market order's own max slippage narrows the engine's bound for this order only (walk, max at market, reasons); never wider
    const c = o.type === 'market' && o.slip != null ? Object.assign({}, c0, { maxSlipPct: Math.min(c0.maxSlipPct, o.slip) }) : c0;
    // an order already made with this cid is returned as it is, before any price checks
    const dup = await byCid(db, acctId, o.cid); if (dup) return dup;
    await controls(); await OFF.ensure(); halted(ins);
    const t0 = clock.now(); const crossing = (b) => !!b && o.type === 'limit' && (o.side === 'buy' ? o.px >= b.asks[0][0] : o.px <= b.bids[0][0]);
    let book = await feed.bookFor(o.market, c.bookMaxAge); const mk = await marketsCfg();
    const q0 = quote(o.market); const bnd0 = q0 && q0.mid > 0 ? q0.mid * (1 + (o.side === 'buy' ? 1 : -1) * c.maxSlipPct) : null;
    if (book && (o.type === 'market' || crossing(book))) book = await deep(o.market, book, o.side, o.sz, bnd0);
    if (o.type === 'market' && !book) bad(`There is no live order book for ${ins.label} right now. Try again in a moment.`, 409);
    // execution delay: an order that takes liquidity fills on the first book received execDelayMs after it was sent (no row lock
    // is held while it waits); a limit that no longer crosses that book just rests. An account that cannot trade is refused
    // first, without the wait (everything is checked again under the lock).
    // pre: the most a market order fills on the book seen when it came in (maxAtMarket), for the depth check under the lock
    let pre = null;
    if (c.execDelayMs > 0 && (o.type === 'market' || crossing(book))) {
      const a0 = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [acctId]); if (!a0) bad('That trading account was not found.', 404);
      gateIn(a0, o.reduceOnly ? 'reduce' : 'open');
      if (o.type === 'market' && !o.reduceOnly) pre = maxAtMarket(a0, o.market, o.side, book, c);
      book = await bookAfter(o.market, t0 + c.execDelayMs, c);
      if (book) book = await deep(o.market, book, o.side, o.sz, bnd0);
      if (o.type === 'market' && !book) bad(`There is no live order book for ${ins.label} right now. Try again in a moment.`, 409);
    }
    await rollFirst(acctId);
    return locked(acctId, async (t, a, P, O) => {
      const again = await byCid(t, a.id, o.cid); if (again) return again;
      gateIn(a, o.reduceOnly ? 'reduce' : 'open');
      const q = halted(ins); const lev = levOf(a, o.market);
      if (O.filter((x) => x.status === 'open').length >= c.maxOpenOrders) bad(`You can have at most ${c.maxOpenOrders} open orders.`);
      // chase: rests at the best bid (buy) / best ask (sell) of the book now, never through it (post-only)
      if (o.chase) { const cp = chaseTarget(o.side, (await feed.bookFor(o.market, c.bookMaxAge)) || book, q, ins); if (cp == null) bad(`There is no live order book for ${ins.label} right now. Try again in a moment.`, 409); o.px = cp; }
      const pos = P.find((p) => p.market === o.market); const psz = pos ? +pos.sz : 0; const dirn = o.side === 'buy' ? 1 : -1;
      let sz = o.sz;
      if (o.reduceOnly) { if (!psz || sgn(psz) === dirn) bad('A reduce-only order can only make an open position smaller.'); sz = Math.min(sz, Math.abs(psz)); }
      // the trader's own lock (personal risk controls): nothing that adds or flips exposure
      if (!o.reduceOnly && POL.grows(psz, dirn, sz)) await PSN.gate(t, a);
      // the market's status (close-only: nothing that adds exposure), then a prop account whose rule checks are waiting
      POL.marketGate(statusNow(o.market), { posSz: psz, sz, dirn }); offeredGate(o.market, psz, dirn, sz);
      if (PROP(a) && POL.grows(psz, dirn, sz)) { const w = waitingOn(P); if (w) bad(`Rule checks on this account are waiting while ${labelOf(w)} ${statusNow(w) === 'halted' ? 'is halted' : 'has no live price'}, so you can only close or reduce positions until it is back.`, 409); }
      POL.forAccount(a).preOrder(a, o, { ins, quote: q, posSz: psz, sz, dirn, reduceOnly: o.reduceOnly, markets: mk, thinOi: thinOiOf(ins) });
      // a market order that opens, adds or flips is refused before anything fills when it is bigger than the book held within
      // maxSlipPct of the mid when it came in (owner, Dec 28 2026: "stop it in the ticket"; the ticket shows the same number).
      // Reduce-only orders and closes are never refused here: they fill what they can and the rest is cancelled, as before.
      if (o.type === 'market' && !o.reduceOnly && POL.grows(psz, dirn, sz)) {
        const mx = pre || maxAtMarket(a, o.market, o.side, book, c);
        if (mx && sz > mx.sz + 1e-12) bad(mx.sz > 0 ? maxAtMarketMsg(ins, mx, c) : noLiqMsg(ins, c, mx.skipped), 409);
      }
      // the walk this order fills with (market, or a limit crossing the book), after the depth this trader took in the last
      // depthWindowMs; it is reserved now and given back if the order is refused below
      const levels = book ? (o.side === 'buy' ? book.asks : book.bids) : [];
      const bound = q.mid * (1 + dirn * c.maxSlipPct);
      const takes = o.type === 'market' || crossing(book);
      // a limit that crosses the book is held to the same slippage bound as a market order: a price further through the book than
      // maxSlipPct from the mid is moved to that bound (a better price for the trader, still within their limit). The walk stops
      // there, any rest waits (and reserves margin) at that price, and the checks below use it, so a sell limit far below the market
      // cannot pass the margin and position caps at its own price and then fill near the market.
      const px = o.type === 'limit' && takes && q.mid > 0 ? INS.roundPx(dirn > 0 ? Math.min(o.px, bound) : Math.max(o.px, bound), ins.szDec) : o.px;
      const w = takes && book ? take(a, o.market, o.side, levels, sz, o.type === 'market' ? bound : px) : null;
      try {
        if (o.type === 'market' && !(w.filled > 0)) bad(noLiqMsg(ins, c, w.skipped), 409);
        // the price this order is likely to get, for the margin and size checks: the book walk for market orders; for a crossing
        // limit the walk for what fills and its (bounded) price for the rest, never below that price (a buy is checked at its limit
        // as before; a sell at what it really fills at); a resting limit: its price
        const refPx = o.type === 'market' ? w.avg : w && w.filled > 0 ? Math.max(px, (w.avg * w.filled + px * (sz - w.filled)) / sz) : px;
        const ntl = sz * refPx; if (!o.reduceOnly && ntl < c.minNotional) bad(`The smallest order is $${c.minNotional} of value.`);
        const inc = !psz || sgn(psz) === dirn ? sz : Math.max(0, sz - Math.abs(psz));
        // a chase buy may move up to its first price + max %: margin and the position cap are checked at that price (a sell only moves down)
        const capPx = o.chase && dirn > 0 ? INS.roundPx(chaseBound('buy', { from: px, max: o.chase.max }), ins.szDec) : refPx;
        // the position cap on the position after this order, also when it flips to the other side (a market flip, or a limit that
        // would otherwise rest and then be cancelled whole when it fills, dropping its closing part too)
        if (POL.grows(psz, dirn, sz) && Math.abs(psz + dirn * sz) * capPx > c.maxPositionNotional) bad(`A position can be at most $${c.maxPositionNotional.toLocaleString('en-US')} of value.`);
        const s = summary(a, P, O, quote, inst);
        const need = inc * capPx / lev + sz * capPx * feesFor(c, ins).taker / 1e4;
        // an order that closes the opposite position and opens the other way (Reverse, a flip): the part that fills now closes the
        // position first, so its margin is back before the new side opens. Only the opening part (inc) needs margin, checked
        // against free plus what that close frees (closeFrees, at this order's average fill price). A limit's resting part frees
        // nothing until it fills (its margin stays reserved in full), so a flip that rests is checked against free alone, as before.
        const sp = inc > 0 && psz && sgn(psz) !== dirn && w && w.filled > 0 ? s.positions.find((p) => p.market === o.market) : null;
        const frees = sp ? closeFrees(sp, Math.min(Math.abs(psz), w.filled), w.avg) : 0;
        if (inc > 0 && s.free + frees < need) bad(marginMsg(need, s.free, frees, ins));
        // TP / SL must be on the right side of the price this order opens at
        const isLong = dirn > 0;
        if (o.tp != null && (isLong ? o.tp <= refPx : o.tp >= refPx)) bad(`Take profit must be ${isLong ? 'above' : 'below'} the entry price for a ${isLong ? 'long' : 'short'}.`);
        if (o.sl != null && (isLong ? o.sl >= refPx : o.sl <= refPx)) bad(`Stop loss must be ${isLong ? 'below' : 'above'} the entry price for a ${isLong ? 'long' : 'short'}.`);
        // a trailing stop: its distance and activation against the price this order opens at; the trigger stored now is only a
        // placeholder (it is measured again from the first fill's price when the leg becomes active, trailStart)
        const trailPx = o.trail ? trailCheck(o.trail, refPx, isLong, ins, 'the entry price') : null;
        // take profit levels: each on the profit side of that price, TP1 nearest, and each big enough at this order's size
        const legSz = o.tps ? legsCheck(o.tps, refPx, isLong, ins, sz) : null;
        if (o.onFill && o.onFill.trail) trailCheck({ by: o.onFill.trail.by, val: o.onFill.trail.value, act: null }, refPx, isLong, ins, 'the entry price');
        const ch = o.chase ? { max: o.chase.max, ttl: o.chase.ttl, from: px, until: clock.now() + o.chase.ttl * 1000, n: 0 } : null;
        const ord = await t.one('INSERT INTO trade_orders(acct_id,epoch,cid,market,side,type,px,sz,lev,reduce_only,chase) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *', [a.id, a.epoch, o.cid, o.market, o.side, ch ? 'limit' : o.type, px, sz, lev, o.reduceOnly, ch ? JSON.stringify(ch) : null]);
        for (const [k, px] of [['tp', o.tp], ['sl', o.sl]]) if (px != null) {
          const dir = (k === 'tp') === isLong ? 'above' : 'below';
          await t.q("INSERT INTO trade_orders(acct_id,epoch,cid,market,side,type,trigger_px,trigger_dir,sz,lev,reduce_only,parent_id,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,NULL,$9,true,$10,'waiting')", [a.id, a.epoch, o.cid + '~' + k, o.market, isLong ? 'sell' : 'buy', k, px, dir, lev, ord.id]);
        }
        if (o.trail) await t.q("INSERT INTO trade_orders(acct_id,epoch,cid,market,side,type,trigger_px,trigger_dir,sz,lev,reduce_only,parent_id,status,trail_by,trail_val,trail_act) VALUES($1,$2,$3,$4,$5,'sl',$6,$7,NULL,$8,true,$9,'waiting',$10,$11,$12)",
          [a.id, a.epoch, o.cid + '~sl', o.market, isLong ? 'sell' : 'buy', trailPx, isLong ? 'below' : 'above', lev, ord.id, o.trail.by, o.trail.val, o.trail.act]);
        if (o.tps) for (let i = 0; i < o.tps.length; i++) await t.q("INSERT INTO trade_orders(acct_id,epoch,cid,market,side,type,trigger_px,trigger_dir,sz,lev,reduce_only,parent_id,status,leg_no,leg_pct,on_fill) VALUES($1,$2,$3,$4,$5,'tp',$6,$7,$8,$9,true,$10,'waiting',$11,$12,$13)",
          [a.id, a.epoch, o.cid + '~tp' + (i + 1), o.market, isLong ? 'sell' : 'buy', o.tps[i].px, isLong ? 'above' : 'below', legSz[i], lev, ord.id, i + 1, o.tps[i].pct, i === 0 && o.onFill ? JSON.stringify(o.onFill) : null]);
        const fills = [];
        if (w) {
          if (w.filled > 0) fills.push(await fill(t, a, P, O, { orderId: ord.id, market: o.market, side: o.side, sz: w.filled, px: w.avg, liquidity: 'taker', kind: o.reduceOnly ? 'close' : 'trade', bookPx: w.best }));
          const left = r10(sz - w.filled);
          if (o.type === 'market') await t.q("UPDATE trade_orders SET status=$2, reason=$3, updated_at=now() WHERE id=$1", [ord.id, left > 0 ? 'cancelled' : 'filled', left > 0 ? `Filled ${w.filled} of ${sz}; the rest was cancelled (not enough liquidity within ${slipText(c)}${w.skipped > 0 ? ' after the size your orders of the last few seconds took' : ''}).` : '']);
          // the rest of a market order never fills: a take profit level left with nothing to close (size 0, waiting) goes too
          if (o.type === 'market' && left > 0) await t.q("UPDATE trade_orders SET status='cancelled', reason='Cancelled: its share of what filled was below the smallest order size', updated_at=now() WHERE parent_id=$1 AND status='waiting' AND leg_pct IS NOT NULL", [ord.id]);
          else if (left <= 0) await t.q("UPDATE trade_orders SET status='filled', updated_at=now() WHERE id=$1", [ord.id]);
        }
        if (fills.length) await afterFill(t, a, P, O);
        const out = { order: orderOut(await t.one('SELECT * FROM trade_orders WHERE id=$1', [ord.id])), fills: fills.map((f) => ({ px: +f.px, sz: +f.sz, fee: +f.fee, slipBps: f.slip_bps })) };
        // the position's earlier TP / SL this order's own replaced (replaceOlder); left out when none, so the answer is as before
        const rep = (txCtx.get(t) || {}).replaced; if (rep && rep.length) out.replaced = rep;
        return out;
      } catch (e) { if (w) w.release(); throw e; }
    });
  }
  // What the order ticket shows for one market and account (acctId null: signed out): the highest leverage, whether the market is
  // thin and why, and for prop accounts the open-interest cap (percent, size and about how much in dollars). maxSlipPct: the ticket's
  // Max At Market walks its live book within this of the mid (maxAtMarket); engine (PTE) accounts do not send it.
  async function limits(acctId, marketId, row) {
    const c = await config(); const ins = INS.ID_RE.test(String(marketId || '')) ? inst(marketId) : null; if (!ins) bad('That market is not available.', 404);
    const a = row || (acctId ? await db.one('SELECT * FROM trade_accounts WHERE id=$1', [acctId]) : null); const q = feed.quote(ins.id) || {}; const th = thinOf(ins);
    const out = { market: ins.id, maxLev: capOf(a || { kind: 'practice' }, ins), marketMaxLev: marketMaxLev(ins), thin: th, thinMaxLev: th ? thinLev() : null, thinOiPct: th && PROP(a) ? c.thinOiPct : null,
      execDelayMs: c.execDelayMs, depthWindowMs: c.depthWindowMs, maxSlipPct: c.maxSlipPct, maxNotional: c.maxPositionNotional, oiPct: null, oiCap: null, oiCapUsd: null };
    if (PROP(a)) {
      const frac = POL.oiFrac(a.rules, ins.id, (await controls()).markets, thinOiOf(ins));
      if (frac) { out.oiPct = r6(frac * 100); if (+q.oi > 0) { out.oiCap = r6(frac * +q.oi); const px = +q.mark || +q.mid; if (px > 0) out.oiCapUsd = Math.round(out.oiCap * px); } }
    }
    return out;
  }
  async function firmAfter(t, a, P, O) { if (PROP(a)) return judge(t, a, P, O); const s = summary(a, P, O, quote, inst); return POL.forAccount(a).afterFill(t, a, s); }
  // the firm checks first, then the trader's personal risk controls (server/trade/personal.js), in the same transaction
  async function afterFill(t, a, P, O) { const r = await firmAfter(t, a, P, O); await PSN.check(t, a, P, O); return r; }

  async function cancel(acctId, orderId) {
    if (!/^\d{1,18}$/.test(String(orderId))) bad('That order was not found.', 404);
    return locked(acctId, async (t, a) => {
      const r = await t.one("UPDATE trade_orders SET status='cancelled', reason='Cancelled by you', updated_at=now() WHERE id=$1 AND acct_id=$2 AND status IN ('open','waiting') RETURNING *", [orderId, a.id]);
      if (!r) { const x = await t.one('SELECT status FROM trade_orders WHERE id=$1 AND acct_id=$2', [orderId, a.id]); bad(x ? `That order is already ${x.status}.` : 'That order was not found.', x ? 409 : 404); }
      await t.q("UPDATE trade_orders SET status='cancelled', reason='Its entry order was cancelled', updated_at=now() WHERE parent_id=$1 AND status='waiting'", [r.id]);
      return { order: orderOut(r) };
    });
  }
  async function cancelAll(acctId, market) {
    return locked(acctId, async (t, a) => { const r = await t.q("UPDATE trade_orders SET status='cancelled', reason='Cancelled by you', updated_at=now() WHERE acct_id=$1 AND status IN ('open','waiting') AND ($2::text IS NULL OR market=$2)", [a.id, market || null]); return { cancelled: r.rowCount }; });
  }
  async function closePosition(acctId, market, cid) {
    // a retried close (same cid) gets its first answer back, even though the position is gone by now
    if (typeof cid === 'string' && CID.test(cid)) { const dup = await byCid(db, acctId, cid); if (dup) return dup; }
    const p = await db.one('SELECT sz FROM trade_positions WHERE acct_id=$1 AND market=$2', [acctId, String(market || '')]); if (!p) bad('There is no open position in that market.', 404);
    // dust (under half a size step, left by partial fills before sizes were kept on the step): cleared, never a 400
    if (isDust(+p.sz, market)) return clearDust(acctId, market, 'close');
    // the size sent on the nearest step (parse() rounds down; reduce-only then caps it at the position, so it closes in full)
    const st = stepOf(market); const sz = st ? Math.max(st, Math.round(Math.abs(+p.sz) / st) * st) : Math.abs(+p.sz);
    return placeOrder(acctId, { market, cid, side: +p.sz > 0 ? 'sell' : 'buy', type: 'market', sz, reduceOnly: true });
  }
  // A dust position: removed with no fill and no balance change (it is worth far less than a cent). Its reduce-only orders go as
  // when a position closes (those of an entry order still resting wait for it again). In the caller's transaction, which holds the
  // account's row lock. Audit trade.position.dust_cleared (by: 'close' | 'boot').
  async function dropDust(t, a, p, by) {
    await t.q('DELETE FROM trade_positions WHERE acct_id=$1 AND market=$2', [a.id, p.market]);
    await t.q("UPDATE trade_orders c SET status='waiting', updated_at=now() FROM trade_orders p WHERE c.parent_id=p.id AND c.acct_id=$1 AND c.market=$2 AND c.reduce_only AND c.status='open' AND p.status='open' AND NOT p.reduce_only", [a.id, p.market]);
    const gone = await t.all("UPDATE trade_orders SET status='cancelled', reason='Position closed', updated_at=now() WHERE acct_id=$1 AND market=$2 AND reduce_only AND status='open' RETURNING id", [a.id, p.market]);
    if (gone.length) await t.q("UPDATE trade_orders SET status='cancelled', reason='Position closed', updated_at=now() WHERE parent_id = ANY($1::bigint[]) AND status='waiting'", [gone.map((x) => x.id)]);
    await auditIn(t, a, 'trade.position.dust_cleared', { market: p.market, sz: +p.sz, entry: +p.entry_px, balance: r6(+a.balance), by, cancelled: gone.map((x) => String(x.id)) });
  }
  // Close on a dust position: cleared under the account's lock. -> { order: null, fills: [], cleared: { market, sz } | null (already gone) }
  async function clearDust(acctId, market, by) {
    return locked(acctId, async (t, a, P) => {
      const i = P.findIndex((x) => x.market === market); if (i < 0) return { order: null, fills: [], cleared: null };
      const p = P[i]; if (!isDust(+p.sz, market)) bad('That position changed. Try again.', 409);
      await dropDust(t, a, p, by); P.splice(i, 1);
      return { order: null, fills: [], cleared: { market, sz: +p.sz } };
    });
  }
  // At start, once: the dust rows left from before fill() kept sizes on the step (owner, Dec 28 2026: WLD-PERP sz -1e-10 that no
  // close could match). One transaction with its claim (kv migr.tradedust.v1): a failed run leaves no claim and is tried again at
  // the next start; a second run (or a second server) finds the claim and does nothing. Our engine's accounts only (PTE owns its
  // own); account rows are locked in id order, like every other multi-account change. -> number cleared, or null (already ran)
  // (o.dustKey: a test engine's own claim key; a test engine (scope) without one does not sweep, so it never claims the app's)
  const DUST_KEY = o.dustKey || 'migr.tradedust.v1';
  async function dustSweep() {
    const sc = await scopeIds(); const touched = []; if (sc && !o.dustKey) return null;
    const n = await db.tx(async (t) => {
      const claim = await t.one("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now()::text, 'state', 'claimed')) ON CONFLICT (k) DO NOTHING RETURNING k", [DUST_KEY]); if (!claim) return null;
      const R = await t.all("SELECT p.acct_id, p.market FROM trade_positions p JOIN trade_accounts a ON a.id=p.acct_id WHERE abs(p.sz) < 0.5 AND (a.engine IS NULL OR a.engine='fs') AND ($1::bigint[] IS NULL OR p.acct_id = ANY($1::bigint[])) ORDER BY p.acct_id, p.market", [sc]);
      let k = 0;
      for (const id of [...new Set(R.map((r) => r.acct_id))]) {
        const a = await t.one('SELECT * FROM trade_accounts WHERE id=$1 FOR UPDATE', [id]); if (!a || notOurs(a)) continue;
        for (const p of await t.all('SELECT * FROM trade_positions WHERE acct_id=$1 AND abs(sz) < 0.5 ORDER BY market FOR UPDATE', [id])) {
          if (!isDust(+p.sz, p.market)) continue;
          await dropDust(t, a, p, 'boot'); k++; if (!touched.includes(+id)) touched.push(+id);
        }
      }
      await t.q("UPDATE kv SET v=jsonb_build_object('at', now()::text, 'state', 'done', 'cleared', $2::int), updated_at=now() WHERE k=$1", [DUST_KEY, k]);
      return k;
    });
    for (const id of touched) evict(id);
    if (n) console.log(`[trade] cleared ${n} dust position(s)`);
    return n;
  }
  async function setLeverage(acctId, market, lev) {
    const ins = INS.ID_RE.test(String(market || '')) ? inst(market) : null; if (!ins) bad('That market is not available.');
    // a whole number (or whole-number text): "5abc", "1e1", 2.9 and [5] are refused, not read as 5, 1, 2 and 5
    const L = Number.isInteger(lev) ? lev : typeof lev === 'string' && /^\s*\d{1,4}\s*$/.test(lev) ? +lev : NaN; if (!(L >= 1 && L <= ins.maxLev)) bad(`Leverage for ${ins.label} can be 1× to ${ins.maxLev}×.`);
    // a halted market takes cancels only (its margin would be judged on a halted price)
    await controls(); if (statusNow(ins.id) === 'halted') POL.marketGate('halted');
    return locked(acctId, async (t, a, P, O) => {
      active(a); const cap = capOf(a, ins);
      if (cap < 1) bad(`${ins.label} cannot be traded on this account.`, 403);
      if (L > cap) bad(`Leverage for ${ins.label} can be 1× to ${cap}×${thinOf(ins) && cap === thinLev() ? ' (a thin market)' : ' on this account'}.`);
      // the new leverage applies to the position and to this market's waiting limit orders (their reserved margin), so lowering
      // it needs the extra margin for both; when that is more than is free, nothing changes (the trader cancels orders first)
      const pos = P.find((p) => p.market === market);
      const W = O.filter((x) => x.market === market && x.type === 'limit' && x.status === 'open' && !x.reduce_only);
      const before = summary(a, P, O, quote, inst); let extra = 0;
      if (pos) { const n = Math.abs(+pos.sz) * (quote(market) || {}).mark; extra += n / L - n / pos.lev; }
      for (const x of W) { const n = (+x.sz - +x.filled_sz) * +x.px; extra += n / L - n / (x.lev || 1); }
      if (extra > 1e-9 && before.free < extra) bad(`Not enough margin to lower leverage to ${L}×: ${pos && W.length ? 'your position and open orders' : W.length ? 'your open orders' : 'it'} in ${ins.label} need ${money2(extra)} more and you have ${money2(Math.max(0, before.free))} available.${W.length ? ' Cancel some of those orders or choose a higher leverage.' : ''}`);
      if (pos) await t.q('UPDATE trade_positions SET lev=$3, updated_at=now() WHERE acct_id=$1 AND market=$2', [a.id, market, L]);
      if (W.length) await t.q('UPDATE trade_orders SET lev=$2, updated_at=now() WHERE id = ANY($1::bigint[])', [W.map((x) => x.id), L]);
      const nl = Object.assign({}, a.lev || {}, { [market]: L }); await t.q('UPDATE trade_accounts SET lev=$2 WHERE id=$1', [a.id, JSON.stringify(nl)]); a.lev = nl;
      return { market, lev: L };
    });
  }
  // ---------- Trade 2: position TP / SL, order changes, equity history ----------
  const numIn = (v) => (typeof v === 'number' || (typeof v === 'string' && NUMTXT.test(v)) ? +v : NaN);
  // a price from the request, rounded like parse(): undefined = not sent, null / '' = remove, else a positive number
  const priceIn = (v, ins, what) => { if (v === undefined) return undefined; if (v === null || v === '') return null; const x = numIn(v); if (!(x > 0) || !Number.isFinite(x)) bad(`Enter a valid ${what} price.`); return INS.roundPx(x, ins.szDec); };
  const TPSL_NAME = { tp: 'take profit', sl: 'stop loss' };

  // ---------- trailing stops (see the header) ----------
  const TRAIL_MIN = 0.1; const TRAIL_MAX = 50;
  const BOTH_SL = 'Choose a stop loss price or a trailing stop, not both.';
  const TRAIL_FIXED = 'A trailing stop moves by itself and cannot be dragged or edited. Set a new stop loss or trailing stop instead.';
  // the trailing settings from a request: undefined = not sent, null = none, else { by: 'px' | 'pct', val, act (null: trails at once) }
  function trailIn(v, ins) {
    if (v === undefined) return undefined; if (v === null || v === '' || v === false) return null;
    if (typeof v !== 'object' || Array.isArray(v)) bad('Enter a trailing distance.');
    const by = v.by === 'pct' ? 'pct' : v.by === 'px' || v.by == null ? 'px' : bad('Choose a trailing distance in price or in percent.');
    const x = numIn(v.value != null ? v.value : v.val); if (!(x > 0) || !Number.isFinite(x)) bad('Enter a trailing distance above zero.');
    const val = by === 'pct' ? Math.round(x * 1e4) / 1e4 : INS.roundPx(x, ins.szDec);
    const act = v.activation == null || v.activation === '' ? null : priceIn(v.activation, ins, 'activation');
    return { by, val, act };
  }
  // the trigger at the trailing distance from a price, on the closing side (long: below), rounded like a price; null if not a price
  function trailTrig(T, from, isLong, ins) {
    const by = T.by || T.trail_by; const val = +(T.val != null ? T.val : T.trail_val); const d = by === 'pct' ? from * val / 100 : val;
    const x = INS.roundPx(isLong ? from - d : from + d, ins.szDec); return x > 0 && (isLong ? x < from : x > from) ? x : null;
  }
  // a trailing stop checked against ref (the mark, or the price an entry opens at): the distance 0.1% to 50% of ref, the activation price
  // on the profit side of ref. -> its starting trigger
  function trailCheck(T, ref, isLong, ins, refName) {
    const pct = T.by === 'pct' ? T.val : T.val / ref * 100; const usd = (v) => '$' + INS.roundPx(v, ins.szDec).toLocaleString('en-US', { maximumFractionDigits: 10 });
    if (!(pct >= TRAIL_MIN - 1e-9 && pct <= TRAIL_MAX + 1e-9)) bad(T.by === 'pct' ? `The trailing distance must be between ${TRAIL_MIN}% and ${TRAIL_MAX}%.` : `The trailing distance must be between ${TRAIL_MIN}% and ${TRAIL_MAX}% of the price (${usd(ref * TRAIL_MIN / 100)} to ${usd(ref * TRAIL_MAX / 100)} for ${ins.label} right now).`);
    if (T.act != null && (isLong ? T.act <= ref : T.act >= ref)) bad(`The activation price must be ${isLong ? 'above' : 'below'} ${refName} for a ${isLong ? 'long' : 'short'}.`);
    const trig = trailTrig(T, ref, isLong, ins); if (trig == null) bad('That trailing distance is too large for this price.');
    return trig;
  }
  // an entry order's trailing leg becomes active for the first time (fill(), in its transaction): it starts from the fill's price
  async function trailStart(t, x, from, ins) {
    const isLong = x.side === 'sell'; const trig = ins ? trailTrig(x, from, isLong, ins) : null; if (trig == null) return;
    await t.q('UPDATE trade_orders SET trigger_px=$2, trail_base=$3, trail_ext=$4 WHERE id=$1', [x.id, trig, from, x.trail_act == null ? from : null]); trailMem.delete(String(x.id));
    x.trigger_px = trig; x.trail_base = from;
  }
  // The price loop: a new best mark moves an open trailing stop's trigger. One UPDATE that tightens only (GREATEST for a long's stop,
  // LEAST for a short's), re-checked against the stored best mark and activation, so a stale row in memory, a second server or a
  // concurrent cancel can never loosen it or bring it back. It takes no account lock (nothing else is held, so it cannot deadlock).
  const TRAIL_UP = { sell: "UPDATE trade_orders SET trail_ext=$2, trigger_px=GREATEST(trigger_px, $3), updated_at=now() WHERE id=$1 AND status='open' AND type='sl' AND filled_sz=0 AND trail_by IS NOT NULL AND side='sell' AND (trail_ext IS NULL OR trail_ext < $2) AND (trail_ext IS NOT NULL OR trail_act IS NULL OR trail_act <= $2) RETURNING *",
    buy: "UPDATE trade_orders SET trail_ext=$2, trigger_px=LEAST(trigger_px, $3), updated_at=now() WHERE id=$1 AND status='open' AND type='sl' AND filled_sz=0 AND trail_by IS NOT NULL AND side='buy' AND (trail_ext IS NULL OR trail_ext > $2) AND (trail_ext IS NOT NULL OR trail_act IS NULL OR trail_act >= $2) RETURNING *" };
  // ---------- take profit levels (see the header "tp levels") ----------
  const BOTH_TP = 'Choose one take profit price or take profit levels, not both.';
  const NEED_LEGS = 'Break-even and trailing after TP1 need take profit levels.';
  const LEG_MAX = 3;
  // the levels from a request: null when none, else [{ px, pct }] in the order sent (TP1 first)
  function legsIn(v, ins) {
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) return null;
    if (!Array.isArray(v)) bad('Enter the take profit levels as a list.');
    if (v.length > LEG_MAX) bad(`You can set at most ${LEG_MAX} take profit levels.`);
    const L = v.map((x) => {
      const o = x && typeof x === 'object' && !Array.isArray(x) ? x : {};
      const px = priceIn(o.px != null ? o.px : o.price, ins, 'take profit'); if (px == null) bad('Enter a price for each take profit level.');
      const pct = numIn(o.pct); if (!(pct > 0) || !Number.isFinite(pct) || pct > 100) bad('Enter a size above 0% for each take profit level.');
      return { px, pct: Math.round(pct * 100) / 100 };
    });
    if (Math.abs(L.reduce((t, x) => t + x.pct, 0) - 100) > 0.011) bad('The take profit levels must add up to 100% of the order.');
    return L;
  }
  // sizes for shares (percent) of total, rounded down to the size step; the last takes the rest
  function legShares(pcts, total, szDec) {
    const out = []; let used = 0;
    for (let i = 0; i < pcts.length; i++) { const x = i === pcts.length - 1 ? r10(Math.max(0, total - used)) : INS.roundSz(total * pcts[i] / 100, szDec); out.push(x); used = r10(used + x); }
    return out;
  }
  // the levels checked against ref (the price the entry opens at) and this order's size -> each level's size at the full order
  function legsCheck(L, ref, isLong, ins, sz) {
    L.forEach((x, i) => { if (isLong ? x.px <= ref : x.px >= ref) bad(`Take profit ${i + 1} must be ${isLong ? 'above' : 'below'} the entry price for a ${isLong ? 'long' : 'short'}.`); });
    for (let i = 1; i < L.length; i++) if (isLong ? L[i].px <= L[i - 1].px : L[i].px >= L[i - 1].px) bad('Take profit levels must go from the nearest to the farthest (TP1 nearest).');
    const S = legShares(L.map((x) => x.pct), sz, ins.szDec); const step = stepTxt(ins);
    S.forEach((x, i) => { if (!(x > 0)) bad(`Take profit ${i + 1} is too small: ${L[i].pct}% of ${sz} ${ins.sym || ''} is below the smallest size (${step}).`.replace('  ', ' ')); });
    return S;
  }
  // In fill() for an entry order (its transaction): its levels sized again from min(filled, position) on the entry's side. A leg never
  // goes below what it already closed; one left with nothing to close waits (or is cancelled when the entry has filled in full).
  async function sizeLegs(t, entryId, market, P) {
    const L = await t.all('SELECT id, leg_no, leg_pct, sz, filled_sz, status FROM trade_orders WHERE parent_id=$1 AND leg_pct IS NOT NULL ORDER BY leg_no, id', [entryId]); if (!L.length) return;
    const e = await t.one('SELECT filled_sz, sz, side FROM trade_orders WHERE id=$1', [entryId]); const ins = inst(market);
    const pos = P.find((p) => p.market === market); const psz = pos ? +pos.sz : 0; if (!ins || !psz || (psz > 0) !== (e.side === 'buy')) return;
    // the base counts what this entry's levels already closed (a TP1 that filled between two entry fills), so the last level still takes
    // the whole rest; a level that is done (filled or cancelled) counts only what it closed and is never reopened
    const live = (x) => x.status === 'open' || x.status === 'waiting'; const closed = L.reduce((t0, x) => t0 + +x.filled_sz, 0);
    const base = Math.min(+e.filled_sz, r10(Math.abs(psz) + closed)); const done = +e.filled_sz >= +e.sz - 1e-12; const S = legShares(L.map((x) => +x.leg_pct), base, ins.szDec);
    const want = []; let used = 0;
    for (let i = 0; i < L.length - 1; i++) { const f = +L[i].filled_sz; want[i] = live(L[i]) ? Math.max(S[i], f) : f; used = r10(used + want[i]); }
    want[L.length - 1] = Math.max(+L[L.length - 1].filled_sz, r10(base - used));
    for (let i = 0; i < L.length; i++) {
      const x = L[i]; if (!live(x)) continue;
      const f = +x.filled_sz; const nsz = r10(want[i]); const st = nsz - f > 1e-12 ? 'open' : f > 0 ? 'filled' : done ? 'cancelled' : 'waiting';
      if (nsz !== +x.sz || st !== x.status) await t.q("UPDATE trade_orders SET sz=$2, status=$3, reason=CASE WHEN $3='cancelled' THEN 'Cancelled: its share of what filled was below the smallest order size' ELSE reason END, updated_at=now() WHERE id=$1", [x.id, nsz, st]);
    }
  }
  // cancel the position's take profit levels in this market (a whole-position take profit replaces them): open legs (one that has
  // started to fill keeps what it closed; the rest of it is cancelled), and the waiting legs of a partly filled entry still resting. not: ids kept (the new order's own), entry: the order
  // whose own levels stay (null: none). -> the cancelled rows (id, type, trigger_px, trail_by, leg_no)
  async function legsGone(t, a, market, side, reason, not, entry) {
    return t.all(`UPDATE trade_orders c SET status='cancelled', reason=$4, updated_at=now() WHERE c.acct_id=$1 AND c.market=$2 AND c.side=$3 AND c.type='tp' AND c.leg_pct IS NOT NULL AND NOT (c.id = ANY($5::bigint[]))
      AND c.parent_id IS DISTINCT FROM $6::bigint AND (c.status='open' OR (c.status='waiting' AND EXISTS (SELECT 1 FROM trade_orders p WHERE p.id=c.parent_id AND p.status='open' AND p.filled_sz > 0)))
      RETURNING c.id, c.type, c.trigger_px, c.trail_by, c.leg_no`, [a.id, market, side, reason, not || [], entry || null]);
  }
  // TP1's first fill (execResting, its transaction): the position's stop loss to break-even and / or a trailing stop, only ever tighter
  // than the stop it has now (whole-position SLs that have not started to fill are replaced in this same transaction: never a moment
  // without one). Skipped, with an audit row, when the new level would not be on the protective side of the mark.
  async function afterTp1(t, a, P, r, q) {
    const of = r.on_fill || {}; if (!of.be && !of.trail) return;
    const pos = P.find((p) => p.market === r.market); if (!pos) return; const isLong = +pos.sz > 0; if ((r.side === 'sell') !== isLong) return;
    const ins = inst(r.market); const mark = +q.mark; if (!ins || !(mark > 0)) return;
    const cur = await t.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND market=$2 AND type='sl' AND status='open' AND reduce_only AND sz IS NULL AND side=$3 ORDER BY id", [a.id, r.market, r.side]);
    // the stop has started to fill: it is closing the position now, so it is left alone
    if (cur.some((x) => +x.filled_sz > 0)) { await auditIn(t, a, 'trade.order.after_tp1', { market: r.market, tp1: r.id, be: !!of.be, trail: of.trail || null, mark: +q.mark, done: 'skipped', why: 'the stop loss has started to fill', before: cur.map((x) => ({ id: x.id, trig: +x.trigger_px, filled: +x.filled_sz })) }); return; }
    const tight = (x, y) => (x == null ? y : y == null ? x : isLong ? Math.max(x, y) : Math.min(x, y));
    let now = null; for (const x of cur) now = tight(now, +x.trigger_px);
    let want = of.be ? INS.roundPx(+pos.entry_px, ins.szDec) : null; const T = of.trail ? { by: of.trail.by, val: +of.trail.value } : null;
    if (T) want = tight(want, trailTrig(T, mark, isLong, ins));
    const meta = { market: r.market, tp1: r.id, be: !!of.be, trail: of.trail || null, mark, entry: +pos.entry_px, before: cur.map((x) => ({ id: x.id, trig: +x.trigger_px, trail: x.trail_by ? { by: x.trail_by, value: +x.trail_val } : null })) };
    if (want == null || (isLong ? want >= mark : want <= mark)) { await auditIn(t, a, 'trade.order.after_tp1', Object.assign(meta, { done: 'skipped', why: 'not on the protective side of the mark', level: want })); return; }
    const trig = tight(now, want);
    // only break-even and the current stop is already at or past it: nothing to change
    if (!T && now != null && trig === now) { await auditIn(t, a, 'trade.order.after_tp1', Object.assign(meta, { done: 'kept', level: want })); return; }
    const why = T ? 'Replaced by a trailing stop after take profit 1' : 'Moved to break-even after take profit 1';
    if (cur.length) await t.q("UPDATE trade_orders SET status='cancelled', reason=$2, updated_at=now() WHERE id = ANY($1::bigint[]) AND status='open' AND filled_sz=0", [cur.map((x) => x.id), why]);
    const cid = `tp1-sl-${require('crypto').randomBytes(8).toString('hex')}`;
    const row = await t.one("INSERT INTO trade_orders(acct_id,epoch,cid,market,side,type,trigger_px,trigger_dir,sz,lev,reduce_only,status,trail_by,trail_val,trail_base,trail_ext,reason) VALUES($1,$2,$3,$4,$5,'sl',$6,$7,NULL,$8,true,'open',$9,$10,$11,$11,$12) RETURNING id",
      [a.id, a.epoch, cid, r.market, r.side, trig, isLong ? 'below' : 'above', levOf(a, r.market), T ? T.by : null, T ? T.val : null, T ? mark : null, T ? 'Set by take profit 1 (trailing)' : 'Set by take profit 1 (break-even)']);
    await auditIn(t, a, 'trade.order.after_tp1', Object.assign(meta, { done: T ? 'trailing' : 'break_even', level: trig, sl: row.id }));
    const label = labelOf(r.market); const usd = (v) => '$' + (+v).toLocaleString('en-US', { maximumFractionDigits: 10 });
    const dist = T ? (T.by === 'pct' ? `${T.val}%` : usd(T.val)) : '';
    const body = T ? `Take profit 1 on ${label} filled, so your stop loss is now a trailing stop at ${usd(trig)}, trailing the mark price by ${dist}${of.be ? ' and never below break-even' : ''}.`.replace('never below', isLong ? 'never below' : 'never above')
      : `Take profit 1 on ${label} filled, so your stop loss moved to break-even at ${usd(trig)}.`;
    await require('../core').notify(t, a.user_id, `Stop loss moved on ${label}`, body, a.fs_account ? 'account?acct=' + a.fs_account : 'accounts');
  }
  const trailPushed = new Map(); // acctId -> ms of the last 'acct' event sent for a trailing move (at most one a second)
  // order id -> { trigger_px, trail_ext, at }: the last trigger trailStep wrote. trailStep writes outside locked(), so a refresh() that read
  // the row just before that UPDATE could put a looser copy back in the price loop's memory; refresh keeps the tighter of the two (trailKeep)
  const trailMem = new Map();
  function trailKeep(r) {
    const m = trailMem.get(String(r.id)); if (!m) return r; const long = r.side === 'sell';
    const better = (x, y) => (x == null ? y : y == null ? x : long ? Math.max(+x, +y) : Math.min(+x, +y));
    const trig = better(r.trigger_px, m.trigger_px); const ext = better(r.trail_ext, m.trail_ext);
    return +trig === +r.trigger_px && (ext == null ? r.trail_ext == null : +ext === +r.trail_ext) ? r : Object.assign({}, r, { trigger_px: trig, trail_ext: ext });
  }
  async function trailStep(s, r, mark) {
    const long = r.side === 'sell'; const ext = r.trail_ext == null ? null : +r.trail_ext; const act = r.trail_act == null ? null : +r.trail_act;
    if (ext != null ? (long ? mark <= ext : mark >= ext) : act != null && (long ? mark < act : mark > act)) return false;
    const ins = inst(r.market); const trig = ins ? trailTrig(r, mark, long, ins) : null; if (trig == null) return false;
    const u = await db.one(TRAIL_UP[r.side], [r.id, mark, trig]);
    // nothing matched though memory said it would move: memory is out of date (cancelled, filling, or already tighter): read it again
    if (!u) {
      const x = await db.one('SELECT * FROM trade_orders WHERE id=$1', [r.id]);
      if (s.orders.has(r.id)) { if (x && x.status === 'open') s.orders.set(r.id, x); else { s.orders.delete(r.id); trailMem.delete(String(r.id)); } }
      return false;
    }
    trailMem.set(String(u.id), { trigger_px: u.trigger_px, trail_ext: u.trail_ext, at: Date.now() });
    if (s.orders.has(r.id)) s.orders.set(r.id, u);
    const moved = +u.trigger_px !== +r.trigger_px; const now = Date.now();
    if (moved && now - (trailPushed.get(+u.acct_id) || 0) >= 1000) { trailPushed.set(+u.acct_id, now); E.emit('acct', +u.acct_id, null); }
    return moved;
  }
  // ---------- chase orders (header "chase") ----------
  // chaseAt: order id -> when it last moved (ms, clock); chasePush: coalesced 'acct' events so the trader sees the new price soon,
  // at most every 300 ms per account and always the last move
  const chaseAt = new Map(); const chasePush = new Map();
  function pushAcct(acctId) {
    const k = +acctId; if (chasePush.has(k)) return;
    const h = setTimeout(() => { chasePush.delete(k); E.emit('acct', k, null); }, 300); if (h.unref) h.unref(); chasePush.set(k, h);
  }
  // one move: to the best bid (buy) / ask (sell) when the book ran away from the order, at most once per chaseMinMs; past its max
  // distance it ends. One conditional UPDATE (its price as memory knows it), no account lock: a fill holding the order's row first wins.
  async function chaseStep(s, r, q) {
    const ch = r.chase; if (!ch || r.status !== 'open' || r.type !== 'limit') return false;
    const id = String(r.id); const now = clock.now(); if (now - (chaseAt.get(id) || 0) < cfg.chaseMinMs) return false;
    const ins = inst(r.market); if (!ins) return false;
    const tgt = chaseTarget(r.side, await feed.bookFor(r.market, cfg.bookMaxAge), q, ins); if (tgt == null) return false;
    const buy = r.side === 'buy'; const cur = +r.px;
    if (buy ? tgt <= cur : tgt >= cur) return false;
    const lim = chaseBound(r.side, ch);
    if (buy ? tgt > lim + 1e-12 : tgt < lim - 1e-12) { await chaseEnd(s, r, 'distance', tgt); return false; }
    const u = await db.one("UPDATE trade_orders SET px=$2, chase = chase || jsonb_build_object('n', COALESCE((chase->>'n')::int, 0) + 1), updated_at=now() WHERE id=$1 AND status='open' AND chase IS NOT NULL AND px=$3 RETURNING *", [r.id, tgt, r.px]);
    if (!u) {
      // memory was out of date (filled, cancelled or moved meanwhile): read it again
      const x = await db.one('SELECT * FROM trade_orders WHERE id=$1', [r.id]);
      if (s.orders.has(r.id)) { if (x && x.status === 'open') s.orders.set(r.id, x); else { s.orders.delete(r.id); chaseAt.delete(id); } }
      return false;
    }
    chaseAt.set(id, now); if (s.orders.has(r.id)) s.orders.set(r.id, u); pushAcct(u.acct_id);
    return true;
  }
  // why 'time' (its time limit) | 'distance' (the best price went past its max distance, best: that price): the unfilled rest is
  // cancelled (with any TP / SL still waiting for it), the trader gets a bell and it is audited
  async function chaseEnd(s, r, why, best) {
    chaseAt.delete(String(r.id));
    const done = await locked(r.acct_id, async (t, a) => {
      const x = await t.one("SELECT * FROM trade_orders WHERE id=$1 AND acct_id=$2 AND status='open' AND chase IS NOT NULL FOR UPDATE", [r.id, a.id]); if (!x) return null;
      const ch = x.chase; const ins = inst(x.market) || { label: x.market, szDec: 8 }; const label = ins.label || x.market; const base = baseOf(ins) || '';
      const filled = +x.filled_sz; const rest = r10(+x.sz - filled); const mins = Math.round(+ch.ttl / 6) / 10;
      const cause = why === 'time' ? `it reached its ${+ch.ttl % 60 ? +ch.ttl + ' second' : mins + ' minute'} time limit` : `the price moved more than ${+ch.max}% from where it started (${+ch.from})`;
      const reason = clean(`Chase ended: ${cause}.${filled > 0 ? ` ${filled} of ${+x.sz} filled; the rest was cancelled.` : ''}`, 300);
      await t.q("UPDATE trade_orders SET status='cancelled', reason=$2, updated_at=now() WHERE id=$1", [x.id, reason]);
      await t.q("UPDATE trade_orders SET status='cancelled', reason='Its entry order was cancelled', updated_at=now() WHERE parent_id=$1 AND status='waiting'", [x.id]);
      await auditIn(t, a, 'trade.order.chase_end', { order: x.id, market: x.market, side: x.side, why, from: +ch.from, px: +x.px, best: best != null ? best : null, max: +ch.max, ttl: +ch.ttl, moves: +ch.n || 0, sz: +x.sz, filled, rest });
      await require('../core').notify(t, a.user_id, `Chase Order Ended on ${label}`, `Your ${label} chase ${x.side} order stopped because ${cause}. ${filled > 0 ? `${filled} ${base} filled; the unfilled ${rest} ${base} was cancelled.` : `Nothing filled; the order was cancelled.`}`, a.fs_account ? 'account?acct=' + a.fs_account : 'accounts');
      return x.id;
    });
    if (!done && s && s.orders.has(r.id)) { const x = await db.one('SELECT * FROM trade_orders WHERE id=$1', [r.id]); if (!x || x.status !== 'open') s.orders.delete(r.id); else s.orders.set(r.id, x); }
    return done;
  }
  // a TP / SL on the right side of ref (long: TP above, SL below; short the other way), the same sentences as placeOrder.
  // refName: 'the entry price' (a TP / SL waiting on its entry order) or 'the mark price' (a position's: it triggers on the mark)
  function tpslSide(k, px, isLong, ref, refName) {
    const up = (k === 'tp') === isLong;
    if (up ? px <= ref : px >= ref) bad(`${k === 'tp' ? 'Take profit' : 'Stop loss'} must be ${up ? 'above' : 'below'} ${refName} for a ${isLong ? 'long' : 'short'}.`);
  }
  // in the caller's transaction, so the trader's own changes to resting orders can be looked up later (orders are not audited otherwise)
  const auditIn = (t, a, action, meta) => t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [a.user_id || null, action, 'T' + a.id, JSON.stringify(meta)]);

  // Set, move or remove the TP and SL of an open position. o: { tp, sl }: a price sets or replaces it, null removes it, left out keeps it.
  // The position's TP / SL are its open reduce-only tp / sl rows on that market (whole position, sz null): a new price cancels every
  // open row of that type (also ones placed with entry orders) and adds one row, in one transaction; the same price keeps the row as
  // it is. Rows still 'waiting' on an unfilled entry order belong to that order and are not touched. An open row that belongs to an
  // entry order still resting (partly filled, not reduce-only, the row not filling) is not cancelled but goes back to 'waiting' on
  // that order (as replaceOlder parks it), so the rest of that entry never fills without its stop; the parked rows are audited.
  // Setting needs a live, not halted, market and an account that may reduce (active, paused, payout lock); the trigger must be on the right side of the mark, like placeOrder checks
  // it against the entry price. Removing works like a cancel (any status). -> { market, tp, sl (orders or null), cancelled }
  async function setPositionTpSl(acctId, market, o = {}) {
    const m = String(market || ''); const ins = INS.ID_RE.test(m) ? inst(m) : null; if (!ins) bad('That market is not available.');
    const b = o && typeof o === 'object' ? o : {}; const want = { tp: priceIn(b.tp, ins, 'take profit'), sl: priceIn(b.sl, ins, 'stop loss') };
    // trail: a trailing stop as the position's stop loss (instead of an sl price)
    const T = trailIn(b.trail, ins) || null; if (T && want.sl != null) bad(BOTH_SL);
    if (want.tp === undefined && want.sl === undefined && !T) bad('Enter a take profit or stop loss price, or remove one.');
    const setting = want.tp != null || want.sl != null || !!T; const c = await config(); await controls();
    return locked(acctId, async (t, a, P, O) => {
      const pos = P.find((p) => p.market === m); const psz = pos ? +pos.sz : 0; const isLong = psz > 0;
      if (setting) {
        gateIn(a, 'reduce'); if (!psz) bad('There is no open position in that market.', 404);
        const q = halted(ins); const mark = +q.mark; if (!(mark > 0)) bad(`There is no live price for ${ins.label} right now. Try again in a moment.`, 409);
        for (const k of ['tp', 'sl']) if (want[k] != null) tpslSide(k, want[k], isLong, mark, 'the mark price');
        // a trailing stop starts at its distance from the mark (trails at once, or waits there for its activation price)
        if (T) { want.sl = trailCheck(T, mark, isLong, ins, 'the mark price'); T.base = mark; }
      }
      let open = O.filter((x) => x.status === 'open').length; let cancelled = 0; const before = {}; const parked = [];
      for (const k of ['tp', 'sl']) {
        const v = want[k]; if (v === undefined) continue;
        const cur = O.filter((x) => x.market === m && x.type === k && x.status === 'open'); before[k] = cur.map((x) => +x.trigger_px);
        const tr = k === 'sl' && T ? T : null;
        if (v != null && !tr && cur.length === 1 && !cur[0].trail_by && +cur[0].trigger_px === v && cur[0].sz == null && cur[0].side === (isLong ? 'sell' : 'buy')) continue;
        // a TP / SL that has started to fill is closing the position now: it can be cancelled, not moved
        // (a take profit level that has started to fill is not refused: a new whole-position take profit replaces the rest of it, newest
        // wins; a take profit never protects the position, so stopping the rest of its close leaves the stop loss as it was)
        if (v != null && cur.some((x) => +x.filled_sz > 0 && x.leg_pct == null)) bad(`That ${TPSL_NAME[k]} has already triggered and is closing the position.`, 409);
        if (cur.length) {
          const pk = await t.all("UPDATE trade_orders c SET status='waiting', updated_at=now() FROM trade_orders p WHERE c.id = ANY($1::bigint[]) AND c.status='open' AND c.parent_id=p.id AND c.reduce_only AND c.sz IS NULL AND c.filled_sz = 0 AND c.side <> p.side AND p.status='open' AND NOT p.reduce_only RETURNING c.id, c.type, c.trigger_px, c.parent_id", [cur.map((x) => x.id)]);
          parked.push(...pk.map((x) => ({ id: x.id, type: x.type, trig: +x.trigger_px, entry: x.parent_id }))); open -= pk.length;
          const r = await t.q("UPDATE trade_orders SET status='cancelled', reason=$2, updated_at=now() WHERE id = ANY($1::bigint[]) AND status='open'", [cur.map((x) => x.id), v == null ? 'Removed by you' : `Replaced by a new ${TPSL_NAME[k]}`]); cancelled += r.rowCount; open -= r.rowCount;
        }
        // the position's take profit levels still waiting on a partly filled entry go too (a whole-position take profit replaces them)
        if (k === 'tp' && psz) { const lg = await legsGone(t, a, m, isLong ? 'sell' : 'buy', v == null ? 'Removed by you' : 'Replaced by a new take profit', [], null); cancelled += lg.length; }
        if (v != null) {
          if (open >= c.maxOpenOrders) bad(`You can have at most ${c.maxOpenOrders} open orders.`);
          const cid = `pos-${k}-${require('crypto').randomBytes(8).toString('hex')}`;
          await t.q("INSERT INTO trade_orders(acct_id,epoch,cid,market,side,type,trigger_px,trigger_dir,sz,lev,reduce_only,status,trail_by,trail_val,trail_act,trail_base,trail_ext) VALUES($1,$2,$3,$4,$5,$6,$7,$8,NULL,$9,true,'open',$10,$11,$12,$13,$14)",
            [a.id, a.epoch, cid, m, isLong ? 'sell' : 'buy', k, v, (k === 'tp') === isLong ? 'above' : 'below', levOf(a, m), tr ? tr.by : null, tr ? tr.val : null, tr ? tr.act : null, tr ? tr.base : null, tr && tr.act == null ? tr.base : null]); open++;
        }
      }
      const rows = await t.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND market=$2 AND type IN ('tp','sl') AND status='open' ORDER BY id DESC", [a.id, m]);
      const one = (k) => { const r = rows.find((x) => x.type === k && x.sz == null && x.parent_id == null) || rows.find((x) => x.type === k); return r ? orderOut(r) : null; };
      await auditIn(t, a, 'trade.order.tpsl', Object.assign({ market: m, tp: want.tp, sl: want.sl, before, cancelled, position: psz }, T ? { trail: { by: T.by, value: T.val, activation: T.act, from: T.base } } : {}, parked.length ? { parked } : {}));
      return { market: m, tp: one('tp'), sl: one('sl'), cancelled };
    });
  }

  // Change a resting order in place (it keeps its id, cid and time). o: { price, size } for a limit, { trigger } for a TP / SL.
  // The same checks as placing it: account status (reduce-only orders: reduce), market status, a live price, the prop account's
  // rules, the smallest order, the position cap, margin for any extra reserve, TP / SL sides. A limit may not be moved to a price that
  // crosses the book (it would fill as a maker at once: place a new order to trade now). Size: at least what has filled (equal ends
  // the order as filled); a reduce-only order stays reduce-only and at most the position. A TP / SL that has started to fill is not
  // changed. -> { order }
  async function modifyOrder(acctId, orderId, o = {}) {
    if (!ID.test(String(orderId))) bad('That order was not found.', 404);
    // engine names px / sz / trigger (the API's); price / size / triggerPrice (Trade 2's) are read too
    const i0 = o && typeof o === 'object' ? o : {}; const pick = (...ks) => { for (const k of ks) if (i0[k] !== undefined && i0[k] !== null && i0[k] !== '') return i0[k]; return undefined; };
    const b = { price: pick('px', 'price'), size: pick('sz', 'size'), trigger: pick('trigger', 'triggerPrice', 'trig') }; const has = (k) => b[k] !== undefined;
    const r0 = await db.one('SELECT market FROM trade_orders WHERE id=$1 AND acct_id=$2', [orderId, acctId]); if (!r0) bad('That order was not found.', 404);
    const ins = inst(r0.market); if (!ins) bad('That market is not available.');
    const c = await config(); await controls(); await OFF.ensure(); const mk = await marketsCfg(); const book = await feed.bookFor(r0.market, c.bookMaxAge);
    await rollFirst(acctId);
    return locked(acctId, async (t, a, P, O) => {
      const r = await t.one('SELECT * FROM trade_orders WHERE id=$1 AND acct_id=$2', [orderId, a.id]); if (!r) bad('That order was not found.', 404);
      if (r.status !== 'open' && r.status !== 'waiting') bad(`That order is already ${r.status}.`, 409);
      const q = halted(ins); const pos = P.find((p) => p.market === r.market); const psz = pos ? +pos.sz : 0; const filled = +r.filled_sz;
      if (r.type === 'tp' || r.type === 'sl') {
        const name = TPSL_NAME[r.type];
        if (has('price') || has('size')) bad(`Only the trigger price of a ${name} can be changed.`);
        if (!has('trigger')) bad('Enter a new trigger price.');
        gateIn(a, 'reduce'); if (filled > 0) bad(`That ${name} has already triggered and is closing the position.`, 409);
        if (r.trail_by) bad(TRAIL_FIXED, 409);
        const trig = priceIn(b.trigger, ins, name); const isLong = r.side === 'sell';
        // waiting on its entry order: against the entry's limit price, as when it was placed; on a position: against the mark
        const parent = r.status === 'waiting' && r.parent_id ? await t.one('SELECT px FROM trade_orders WHERE id=$1', [r.parent_id]) : null;
        if (parent && +parent.px > 0) tpslSide(r.type, trig, isLong, +parent.px, 'the entry price'); else { if (!(+q.mark > 0)) bad('There is no live price for this market right now. Try again in a moment.', 409); tpslSide(r.type, trig, isLong, +q.mark, 'the mark price'); }
        // a take profit level stays in order with its live siblings (TP1 nearest), as when they were placed
        if (r.leg_pct != null && r.parent_id) {
          const sib = await t.all("SELECT leg_no, trigger_px FROM trade_orders WHERE parent_id=$1 AND leg_pct IS NOT NULL AND id <> $2 AND status IN ('open','waiting')", [r.parent_id, r.id]);
          const far = (x, y) => (isLong ? x > y : x < y);
          if (sib.some((x) => (x.leg_no < r.leg_no && !far(trig, +x.trigger_px)) || (x.leg_no > r.leg_no && !far(+x.trigger_px, trig)))) bad('Take profit levels must go from the nearest to the farthest (TP1 nearest).');
        }
        const u = await t.one('UPDATE trade_orders SET trigger_px=$2, updated_at=now() WHERE id=$1 RETURNING *', [r.id, trig]);
        await auditIn(t, a, 'trade.order.modify', { order: r.id, market: r.market, type: r.type, trigger: [+r.trigger_px, trig] });
        return { order: orderOut(u) };
      }
      if (r.type !== 'limit') bad('Only waiting limit, take profit and stop loss orders can be changed.', 409);
      if (r.chase) bad(CHASE_FIXED, 409);
      if (has('trigger')) bad('A limit order has no trigger price. Change its price instead.');
      if (!has('price') && !has('size')) bad('Enter a new price or size.');
      gateIn(a, r.reduce_only ? 'reduce' : 'open');
      const px = has('price') ? priceIn(b.price, ins, 'limit') : +r.px; let sz = +r.sz;
      if (has('size')) { const x = numIn(b.size); if (!(x > 0) || !Number.isFinite(x)) bad('Enter a size above zero.'); sz = INS.roundSz(x, ins.szDec); if (!(sz > 0)) bad(`The smallest size for ${ins.label} is ${stepTxt(ins)}.`); }
      if (sz < filled - 1e-12) bad(`The size cannot be less than the ${filled} already filled.`);
      const dirn = r.side === 'buy' ? 1 : -1; let rest = r10(sz - filled);
      if (r.reduce_only) { if (!psz || sgn(psz) === dirn) bad('A reduce-only order can only make an open position smaller.'); if (rest > Math.abs(psz)) { rest = Math.abs(psz); sz = r10(filled + rest); } }
      // never to a price that fills at once (the price loop would fill it at its own price as a maker)
      const moved = px !== +r.px || sz > +r.sz;
      if (moved && rest > 0) {
        const bid = book && book.bids && book.bids.length ? book.bids[0][0] : q.bid; const ask = book && book.asks && book.asks.length ? book.asks[0][0] : q.ask;
        if (!(bid > 0) || !(ask > 0)) bad(`There is no live order book for ${ins.label} right now. Try again in a moment.`, 409);
        if (dirn > 0 ? px >= ask : px <= bid) bad(`A ${dirn > 0 ? 'buy' : 'sell'} limit at ${px} would fill at once (the best ${dirn > 0 ? 'ask' : 'bid'} is ${dirn > 0 ? ask : bid}). Choose a ${dirn > 0 ? 'lower' : 'higher'} price, or place a new order to trade now.`);
      }
      if (rest > 0) {
        POL.marketGate(statusNow(r.market), { posSz: psz, sz: rest, dirn }); offeredGate(r.market, psz, dirn, rest);
        if (!r.reduce_only && POL.grows(psz, dirn, rest)) await PSN.gate(t, a);
        if (PROP(a) && POL.grows(psz, dirn, rest)) { const w = waitingOn(P); if (w) bad(`Rule checks on this account are waiting while ${labelOf(w)} ${statusNow(w) === 'halted' ? 'is halted' : 'has no live price'}, so you can only close or reduce positions until it is back.`, 409); }
        POL.forAccount(a).preOrder(a, { market: r.market, ins }, { ins, quote: q, posSz: psz, sz: rest, dirn, reduceOnly: r.reduce_only, markets: mk, thinOi: thinOiOf(ins) });
        if (!r.reduce_only && rest * px < c.minNotional) bad(`The smallest order is $${c.minNotional} of value.`);
        const inc = !psz || sgn(psz) === dirn ? rest : Math.max(0, rest - Math.abs(psz));
        // the position cap on the position after this order, also when it flips to the other side
        if (POL.grows(psz, dirn, rest) && Math.abs(psz + dirn * rest) * px > c.maxPositionNotional) bad(`A position can be at most $${c.maxPositionNotional.toLocaleString('en-US')} of value.`);
        // margin: only when the order reserves more than before, on the account without this order's current reserve
        const lev = r.lev || levOf(a, r.market); const oldRes = r.reduce_only ? 0 : (+r.sz - filled) * +r.px / lev; const newRes = r.reduce_only ? 0 : rest * px / lev;
        if (newRes > oldRes + 1e-9 && inc > 0) {
          const s = summary(a, P, O.filter((x) => String(x.id) !== String(r.id)), quote, inst); const need = inc * px / lev + rest * px * feesFor(c, inst(r.market)).taker / 1e4;
          // a waiting limit frees nothing until it fills, so a flipping one gets no credit for the position it would close
          if (s.free < need) bad(marginMsg(need, s.free, 0, ins));
        }
        // its own TP / SL still waiting for it: still on the right side of the new entry price
        // (a trailing stop is measured from the fill, so only its distance and activation are checked again and its placeholder moves)
        if (px !== +r.px) for (const x of O.filter((y) => String(y.parent_id) === String(r.id) && y.status === 'waiting')) {
          if (!x.trail_by) { tpslSide(x.type, +x.trigger_px, dirn > 0, px, 'the entry price'); continue; }
          const tp0 = trailCheck({ by: x.trail_by, val: +x.trail_val, act: x.trail_act != null ? +x.trail_act : null }, px, dirn > 0, ins, 'the entry price');
          await t.q('UPDATE trade_orders SET trigger_px=$2, updated_at=now() WHERE id=$1', [x.id, tp0]);
        }
      }
      const u = await t.one("UPDATE trade_orders SET px=$2, sz=$3, status=$4, reason=$5, updated_at=now() WHERE id=$1 RETURNING *", [r.id, px, sz, rest > 0 ? 'open' : 'filled', rest > 0 ? r.reason : 'Size lowered to the part already filled']);
      // ended at its filled size: a take profit level still waiting with nothing to close goes too
      if (rest <= 0) await t.q("UPDATE trade_orders SET status='cancelled', reason='Cancelled: its share of what filled was below the smallest order size', updated_at=now() WHERE parent_id=$1 AND status='waiting' AND leg_pct IS NOT NULL AND sz = 0", [r.id]);
      // an order ended at its filled size: its TP / SL are already live on the position (fill() opened them with the first fill)
      await auditIn(t, a, 'trade.order.modify', { order: r.id, market: r.market, type: 'limit', px: [+r.px, px], sz: [+r.sz, sz] });
      return { order: orderOut(u) };
    });
  }

  // The account's equity and balance over time, current epoch: [[ms, equity, balance], ...] oldest first, at most 2000 points.
  // From what is stored: each fill's balance_after, funding, staff adjustments (prop), the equity at each UTC day roll
  // (trade_days.end_equity, prop) and the live equity now. Between those, equity is estimated: the balance plus the open positions
  // (rebuilt from each fill's pos_before / entry_before) at the last known mark of each market (the fill's mark_px). Fills from before
  // pos_before was recorded count as flat. o: { from, to (ms), step (ms, the smallest gap between points; raised to fit 2000) }.
  // Reads at most the newest 20000 fills of the epoch (older ones: the series starts at the first one read).
  async function equityHistory(acctId, o = {}) {
    const a = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [acctId]); if (!a) return [];
    const ms = (v) => { const x = numIn(v); return Number.isFinite(x) && x > 0 ? x : null; }; const now = Date.now();
    const to = Math.min(now, ms(o.to) || now); const from = Math.min(to, ms(o.from) || 0); const MAXF = 20000;
    const [F0, U, J, D, rs] = await Promise.all([
      db.all('SELECT id, created_at, market, side, sz, px, mark_px, balance_after, realized, fee, pos_before, entry_before FROM trade_fills WHERE acct_id=$1 AND epoch=$2 ORDER BY id DESC LIMIT $3', [a.id, a.epoch, MAXF]),
      db.all('SELECT created_at, market, oracle_px, amount FROM trade_funding WHERE acct_id=$1 AND epoch=$2 ORDER BY id', [a.id, a.epoch]),
      PROP(a) ? db.all("SELECT created_at, data FROM trade_events WHERE acct_id=$1 AND kind='adjusted' ORDER BY id", [a.id]) : [],
      PROP(a) ? db.all('SELECT day, end_equity FROM trade_days WHERE acct_id=$1 AND end_equity IS NOT NULL ORDER BY day', [a.id]) : [],
      a.epoch > 1 ? db.one("SELECT created_at FROM audit WHERE target=$1 AND action='trade.account.reset' ORDER BY id DESC LIMIT 1", ['T' + a.id]) : null
    ]);
    const F = F0.reverse(); const capped = F0.length >= MAXF; const tOf = (d) => new Date(d).getTime();
    // the epoch's start: the account's creation (first epoch) or its last reset; capped: just before the first fill read
    let t0 = a.epoch > 1 ? (rs ? tOf(rs.created_at) : null) : tOf(a.created_at); let bal = +a.start_balance;
    if (capped && F.length) { t0 = tOf(F[0].created_at) - 1; bal = r6(+F[0].balance_after - +F[0].realized + +F[0].fee); }
    const ev = [];
    for (const f of F) ev.push({ t: tOf(f.created_at), k: 'f', f });
    for (const u of U) { const t = tOf(u.created_at); if (!capped || t > t0) ev.push({ t, k: 'u', u }); }
    for (const j of J) { const t = tOf(j.created_at); const v = +((j.data || {}).balanceAfter); if (Number.isFinite(v) && (!capped || t > t0)) ev.push({ t, k: 'j', v }); }
    for (const d of D) { const t = R.utcMidnight(new Date(d.day + 'T00:00:00Z'), 1).getTime(); if (!capped || t > t0) ev.push({ t, k: 'd', v: +d.end_equity }); }
    ev.sort((x, y) => x.t - y.t);
    const pos = new Map(); const marks = new Map();
    const upnl = () => { let u = 0; for (const [m, p] of pos) { const mk = marks.get(m); if (mk > 0) u += p.sz * (mk - p.entry); } return u; };
    const pts = []; if (t0 != null) pts.push([t0, bal, bal]);
    for (const e of ev) {
      let eq = null;
      if (e.k === 'f') {
        const f = e.f; if (+f.mark_px > 0) marks.set(f.market, +f.mark_px); else marks.set(f.market, +f.px);
        // position after this fill, from the position before it (rows without pos_before: unknown, counted as flat)
        if (f.pos_before == null) pos.delete(f.market);
        else { const n = applyFill(+f.pos_before ? { sz: +f.pos_before, entry: +f.entry_before } : null, f.side, +f.sz, +f.px); if (n.sz) pos.set(f.market, { sz: n.sz, entry: n.entry }); else pos.delete(f.market); }
        if (f.balance_after != null) bal = +f.balance_after;
      } else if (e.k === 'u') { bal = r6(bal + +e.u.amount); if (+e.u.oracle_px > 0) marks.set(e.u.market, +e.u.oracle_px); }
      else if (e.k === 'j') bal = e.v;
      else if (e.k === 'd') eq = e.v;
      pts.push([e.t, r2(eq != null ? eq : bal + upnl()), r2(bal)]);
    }
    // now, on live prices
    if (to >= now - 1000) { const [P, O] = await Promise.all([db.all('SELECT * FROM trade_positions WHERE acct_id=$1', [a.id]), db.all("SELECT * FROM trade_orders WHERE acct_id=$1 AND status='open'", [a.id])]); const s = summary(a, P, O, quote, inst); pts.push([now, r2(s.equity), r2(s.balance)]); }
    // the window: the last point before `from` is carried to `from`, so the line starts at the window's left edge
    let i0 = 0; while (i0 < pts.length && pts[i0][0] < from) i0++;
    const win = pts.slice(i0).filter((p) => p[0] <= to); if (i0 > 0 && from > 0) win.unshift([from, pts[i0 - 1][1], pts[i0 - 1][2]]);
    if (!win.length) return [];
    const span = win[win.length - 1][0] - win[0][0]; const step = Math.max(ms(o.step) || 0, Math.ceil(span / 1999) || 0);
    if (!(step > 0)) return win.slice(-2000);
    // one point per step: the last in each bucket (the newest point always kept)
    const out = []; let cur = null;
    for (const p of win) { const bk = Math.floor((p[0] - win[0][0]) / step); if (out.length && bk === cur) out[out.length - 1] = p; else { out.push(p); cur = bk; } }
    return out.slice(-2000);
  }

  async function reset(acctId, actorId) {
    const c = await config();
    const out = await locked(acctId, async (t, a) => {
      if (!POL.forAccount(a).resettable) bad('This account cannot be reset.', 403);
      const n = await t.q("UPDATE trade_orders SET status='cancelled', reason='Account reset', updated_at=now() WHERE acct_id=$1 AND status IN ('open','waiting')", [a.id]);
      const p = await t.all('DELETE FROM trade_positions WHERE acct_id=$1 RETURNING market, sz', [a.id]);
      const was = { balance: +a.balance, status: a.status, epoch: a.epoch, positions: p.length, orders: n.rowCount };
      a.balance = c.startBalance;
      await t.q("UPDATE trade_accounts SET status='active', start_balance=$2, epoch=epoch+1, resets=resets+1, liquidated_at=NULL, lev='{}' WHERE id=$1", [a.id, c.startBalance]);
      return was;
    });
    await audit(actorId, 'trade.account.reset', 'T' + acctId, out); return { ok: true };
  }

  // ---------- the price loop: resting limits, triggers, liquidation ----------
  const pending = new Map(); // market -> timer
  const busy = new Set();
  function onTick(m) { if (pending.has(m) || !byMarket.has(m)) return; const h = setTimeout(() => { pending.delete(m); bg(() => processMarket(m)); }, 200); if (h.unref) h.unref(); pending.set(m, h); }
  const bg = (fn) => Promise.resolve().then(() => (db.job ? db.job(fn) : fn())).catch((e) => console.error('[trade] engine', e && e.message));
  function crosses(r, q) {
    if (r.type === 'limit') return r.side === 'buy' ? q.ask <= +r.px : q.bid >= +r.px;
    // a TP/SL that has started to fill keeps closing on the next prices, even if the mark moved back
    if (r.type === 'tp' || r.type === 'sl') return +r.filled_sz > 0 || (r.trigger_dir === 'above' ? q.mark >= +r.trigger_px : q.mark <= +r.trigger_px);
    return false;
  }
  // the order waiting orders are served in: TP/SL first (they reduce risk), then limits best price first, then oldest first
  const tms = (r) => (r.created_at ? new Date(r.created_at).getTime() : 0);
  function priority(x, y) {
    const tx = x.type === 'limit' ? 1 : 0, ty = y.type === 'limit' ? 1 : 0; if (tx !== ty) return tx - ty;
    if (tx && x.side === y.side && +x.px !== +y.px) return x.side === 'buy' ? +y.px - +x.px : +x.px - +y.px;
    return tms(x) - tms(y) || Number(x.id) - Number(y.id);
  }
  async function processMarket(m) {
    if (busy.has(m)) return; busy.add(m);
    try {
      await controls(); const s = byMarket.get(m); const q = quote(m);
      // chase orders past their time limit end even while the market is halted (a cancel needs no price)
      if (s) for (const r of [...s.orders.values()]) if (r.chase && clock.now() >= +r.chase.until) await chaseEnd(s, r, 'time').catch((e) => console.error('[trade] chase end ' + r.id, e.message));
      if (!s || !q || q.halted) return;
      // trailing stops follow a new best mark first (tighten only), then every order is checked against the same mark
      if (+q.mark > 0) for (const r of [...s.orders.values()]) if (r.trail_by && r.type === 'sl' && !(+r.filled_sz > 0)) await trailStep(s, r, +q.mark).catch((e) => console.error('[trade] trailing ' + r.id, e.message));
      for (const r of [...s.orders.values()].filter((x) => crosses(x, q)).sort(priority)) await execResting(r.id, r.acct_id).catch((e) => console.error('[trade] order ' + r.id, e.message));
      // chase orders still waiting follow the book (after the fills: a price that came to them fills them where they are)
      for (const r of [...s.orders.values()]) if (r.chase) await chaseStep(s, r, q).catch((e) => console.error('[trade] chase ' + r.id, e.message));
      for (const id of [...s.accts]) await checkLiqFast(id).catch((e) => console.error('[trade] liquidation check ' + id, e.message));
      for (const id of [...s.accts]) await PSN.fast(id, acctCache.get(id)).catch((e) => console.error('[trade] personal check ' + id, e.message));
      ticks.price = new Date();
    } finally { busy.delete(m); }
  }
  // a waiting order refused when it would fill (a cap or margin it no longer fits): cancelled with the reason, with its waiting TP / SL
  async function cancelAtFill(t, id, why) {
    await t.q("UPDATE trade_orders SET status='cancelled', reason=$2, updated_at=now() WHERE id=$1", [id, clean('Cancelled when it would fill: ' + why, 300)]);
    await t.q("UPDATE trade_orders SET status='cancelled', reason='Its entry order was cancelled', updated_at=now() WHERE parent_id=$1 AND status='waiting'", [id]);
  }
  async function execResting(orderId, acctId) {
    const r0 = await db.one("SELECT o.market, o.type, o.side, o.px, o.sz, o.filled_sz, a.user_id FROM trade_orders o JOIN trade_accounts a ON a.id=o.acct_id WHERE o.id=$1 AND o.status='open'", [orderId]); if (!r0) return null;
    // every waiting order fills against the book (a limit: the size shown at or through its price; a trigger: the walk)
    let book = await feed.bookFor(r0.market, cfg.bookMaxAge); if (!book) return null;
    const qr = quote(r0.market); const bndR = r0.type === 'limit' ? +r0.px : qr && qr.mid > 0 ? qr.mid * (1 + (r0.side === 'buy' ? 1 : -1) * cfg.maxSlipPct) : null;
    book = await deep(r0.market, book, r0.side, r10(+r0.sz - +r0.filled_sz), bndR);
    const lv = r0.side === 'buy' ? book.asks : book.bids;
    // a limit whose size at its price this trader has just taken waits for the next book (no lock taken)
    if (r0.type === 'limit' && !(peek(r0, r0.market, r0.side, lv, r10(+r0.sz - +r0.filled_sz), +r0.px).filled > 0)) return null;
    // the same for a TP/SL with nothing left within maxSlipPct of the mid (a gap): it waits without taking the account's lock
    if (r0.type !== 'limit') { const q0 = quote(r0.market); if (q0 && q0.mid > 0 && !(peek(r0, r0.market, r0.side, lv, 1e15, q0.mid * (1 + (r0.side === 'buy' ? 1 : -1) * cfg.maxSlipPct)).filled > 0)) return null; }
    return locked(acctId, async (t, a, P, O) => {
      const r = await t.one("SELECT * FROM trade_orders WHERE id=$1 AND status='open' FOR UPDATE", [orderId]); if (!r) return null;
      const q = quote(r.market); if (!q || q.halted || !crosses(r, q)) return null;
      // paused or payout-locked: reduce-only orders (TP/SL, reduce-only limits) still work; an order that would add exposure is cancelled
      // (a payout lock cancels waiting orders when it is set, so this only catches an order that slipped past it)
      if ((a.status === 'paused' || a.pay_lock) && !r.reduce_only) { await t.q("UPDATE trade_orders SET status='cancelled', reason=$2, updated_at=now() WHERE id=$1", [r.id, a.pay_lock ? 'Cancelled: trading is paused while your payout is reviewed' : 'Account paused']); return null; }
      if (a.status !== 'active' && a.status !== 'paused') return null;
      // a prop account whose UTC day is over rolls before the fill, so the fill is booked on the new day
      if (PROP(a) && dayDue(a)) await rollIn(t, a, P, O);
      if (r.type === 'limit') {
        const pos = P.find((p) => p.market === r.market); let sz = r10(+r.sz - +r.filled_sz); let opening = null;
        if (r.reduce_only) { const ps = pos ? +pos.sz : 0; if (!ps || (ps > 0) === (r.side === 'buy')) { await t.q("UPDATE trade_orders SET status='cancelled', reason='No position to reduce', updated_at=now() WHERE id=$1", [r.id]); return null; } sz = Math.min(sz, Math.abs(ps)); }
        else if (POL.grows(pos ? +pos.sz : 0, r.side === 'buy' ? 1 : -1, sz)) {
          // adds exposure: cancelled in a close-only market; on a prop account whose checks are waiting it waits (stays open)
          if (statusNow(r.market) === 'close_only') { await t.q("UPDATE trade_orders SET status='cancelled', reason='The market is in close-only mode', updated_at=now() WHERE id=$1", [r.id]); await t.q("UPDATE trade_orders SET status='cancelled', reason='Its entry order was cancelled', updated_at=now() WHERE parent_id=$1 AND status='waiting'", [r.id]); return null; }
          // a market SkyX no longer offers (server/trade/offered.js): cancelled like a close-only market
          if (!OFF.exact(r.market)) { await t.q("UPDATE trade_orders SET status='cancelled', reason='This market is no longer offered', updated_at=now() WHERE id=$1", [r.id]); await t.q("UPDATE trade_orders SET status='cancelled', reason='Its entry order was cancelled', updated_at=now() WHERE parent_id=$1 AND status='waiting'", [r.id]); return null; }
          if (PROP(a) && waitingOn(P)) return null;
          // the trader's own lock (personal risk controls): cancelled, like a close-only market
          if (await PSN.blocks(t, a)) { await t.q("UPDATE trade_orders SET status='cancelled', reason='Cancelled: new trades are locked by your risk settings', updated_at=now() WHERE id=$1", [r.id]); await t.q("UPDATE trade_orders SET status='cancelled', reason='Its entry order was cancelled', updated_at=now() WHERE parent_id=$1 AND status='waiting'", [r.id]); return null; }
          // the account's rules (open-interest cap, tradable class) and the position cap again on the position as it is now: each resting
          // order was checked against the position when it was placed, so several of them could otherwise fill past the cap together
          // (open interest missing for a moment, a 409, makes it wait for the next price instead)
          const dirn = r.side === 'buy' ? 1 : -1; const psz = pos ? +pos.sz : 0; const ins = inst(r.market); let over = null;
          try { POL.forAccount(a).preOrder(a, { market: r.market, ins }, { ins, quote: q, posSz: psz, sz, dirn, reduceOnly: false, markets: ctrlNow().markets, thinOi: thinOiOf(ins) }); } catch (e) { if (e.status === 409) return null; over = e.message; }
          const cap = (await config()).maxPositionNotional;
          // the position after this fill, also when it flips to the other side (several opposite limits that each only closed the
          // position when placed would otherwise flip it past the cap one after another)
          if (!over && Math.abs(psz + dirn * sz) * +r.px > cap) over = `A position can be at most $${cap.toLocaleString('en-US')} of value.`;
          if (over) { await cancelAtFill(t, r.id, over); return null; }
          opening = { psz, dirn, ins };
        }
        // only the size shown at or through the limit price, after what this trader took in the last depthWindowMs
        const w = take(a, r.market, r.side, lv, sz, +r.px); if (!(w.filled > 0)) return null;
        // margin again at the fill for the part that opens or flips: a limit that only closed the position when it was placed was
        // never margin-checked (it needed none then), so opposite limits stacked against a position could fill into a position the
        // account's margin (and so its leverage cap) never allowed. Free margin without this order's own reserve, plus what closing
        // the current position first gives back.
        if (opening) {
          const { psz, dirn, ins } = opening; const inc = !psz || sgn(psz) === dirn ? w.filled : Math.max(0, w.filled - Math.abs(psz));
          if (inc > 0) {
            const s = summary(a, P, O.filter((x) => String(x.id) !== String(r.id)), quote, inst); const sp = psz && sgn(psz) !== dirn ? s.positions.find((p) => p.market === r.market) : null;
            const frees = sp ? sp.margin + Math.abs(psz) * (+r.px - sp.mark) * sgn(psz) : 0; const lev = r.lev || levOf(a, r.market);
            const need = inc * +r.px / lev + w.filled * +r.px * feesFor(await config(), ins).maker / 1e4;
            if (s.free + frees < need - 1e-9) { w.release(); await cancelAtFill(t, r.id, `Not enough margin. This order needed $${need.toFixed(2)} and the account had $${Math.max(0, s.free + frees).toFixed(2)} available.`); return null; }
          }
        }
        try {
          const f = await fill(t, a, P, O, { orderId: r.id, market: r.market, side: r.side, sz: w.filled, px: +r.px, liquidity: 'maker', kind: r.reduce_only ? 'close' : 'trade', bookPx: r.side === 'buy' ? q.ask : q.bid });
          if (r10(sz - w.filled) <= 0) await t.q("UPDATE trade_orders SET status='filled', updated_at=now() WHERE id=$1", [r.id]);
          await afterFill(t, a, P, O); return f;
        } catch (e) { w.release(); throw e; }
      }
      // tp / sl: close by walking the book like a market order (the whole position when sz is empty); what the book cannot
      // cover within maxSlipPct stays open and fills on the next prices
      const pos = P.find((p) => p.market === r.market); const ps = pos ? +pos.sz : 0;
      if (!ps || (ps > 0) === (r.side === 'buy')) { await t.q("UPDATE trade_orders SET status='cancelled', reason='No position to close', updated_at=now() WHERE id=$1", [r.id]); return null; }
      const sz = r.sz != null ? Math.min(r10(+r.sz - +r.filled_sz), Math.abs(ps)) : Math.abs(ps);
      const c = await config(); const bound = q.mid * (1 + (r.side === 'buy' ? 1 : -1) * c.maxSlipPct);
      const w = take(a, r.market, r.side, lv, sz, bound); if (!(w.filled > 0)) return null;
      try {
        const f = await fill(t, a, P, O, { orderId: r.id, market: r.market, side: r.side, sz: w.filled, px: w.avg, liquidity: 'taker', kind: r.type, bookPx: w.best });
        const tr = r.trail_by ? ` (its stop was at ${+r.trigger_px}${r.trail_ext != null ? ', best mark ' + (+r.trail_ext) : ''})` : '';
        const why = (r.type === 'tp' ? 'Take profit' + (r.leg_no ? ' ' + r.leg_no : '') : r.trail_by ? 'Trailing stop' : 'Stop loss') + ' triggered at mark ' + q.mark + tr; const left = r10(sz - w.filled);
        // a trailing stop's first fill: where it had trailed to, for "why did it close there?"
        if (r.trail_by && !(+r.filled_sz > 0)) await auditIn(t, a, 'trade.order.trail_triggered', { order: r.id, market: r.market, mark: +q.mark, trigger: +r.trigger_px, best: r.trail_ext != null ? +r.trail_ext : null, from: r.trail_base != null ? +r.trail_base : null, by: r.trail_by, value: +r.trail_val, activation: r.trail_act != null ? +r.trail_act : null, filled: w.filled, px: w.avg });
        if (left > 0) await t.q("UPDATE trade_orders SET reason=$2, updated_at=now() WHERE id=$1 AND status='open'", [r.id, `${why}; ${r10(+r.filled_sz + w.filled)} closed so far, the rest closes as the book allows (not enough within ${c.maxSlipPct * 100}%).`]);
        else await t.q("UPDATE trade_orders SET status='filled', reason=$2, updated_at=now() WHERE id=$1", [r.id, why]);
        // TP1 of an order with break-even / trailing after TP1: at its first fill, the position's stop loss moves (same transaction)
        if (r.type === 'tp' && r.on_fill && !(+r.filled_sz > 0)) await afterTp1(t, a, P, r, q);
        await afterFill(t, a, P, O); return f;
      } catch (e) { w.release(); throw e; }
    });
  }
  // liquidation: equity below maintenance (checked with fresh prices only; a halted market postpones it).
  // The price loop checks from memory (acctCache) and goes to the database only for an account that looks liquidatable;
  // liquidate() checks again under the row lock before closing anything.
  // Prop accounts: the rule lines from memory; one that looks broken (or below maintenance) is judged again under the lock (enforce).
  function propLooksBroken(a, P) {
    if (!LIVE.includes(a.status) || !P.length || !fresh(P)) return false;
    const s = summary(a, P, [], quote, inst);
    const k = R.perpsCheck(a.rules || {}, { equity: s.equity, dayStartEquity: a.day_start_equity, open: true, status: 'active' });
    return !!k.breach || s.equity < s.maint;
  }
  async function checkLiqFast(acctId) {
    const c = acctCache.get(acctId); if (!c || !c.P.length) return false;
    if (PROP(c.a)) { if (!propLooksBroken(c.a, c.P)) return false; const r = await enforce(acctId); return !!(r && r.breach); }
    if (c.a.status !== 'active') return false;
    if (c.P.some((p) => { const q = quote(p.market); return !q || q.halted; })) return false;
    const s = summary(c.a, c.P, [], quote, inst); const pol = POL.forAccount(c.a).onEquity(c.a, s);
    if (s.equity >= s.maint && !pol) return false;
    return liquidate(acctId, pol ? pol.breach : null);
  }
  async function checkLiq(acctId) {
    const a = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [acctId]); if (!a) return false;
    const P = await db.all('SELECT * FROM trade_positions WHERE acct_id=$1', [acctId]); if (!P.length) return false;
    if (PROP(a)) { if (!propLooksBroken(a, P)) return false; const r = await enforce(acctId); return !!(r && r.breach); }
    if (a.status !== 'active') return false;
    if (P.some((p) => { const q = quote(p.market); return !q || q.halted; })) return false;
    const s = summary(a, P, [], quote, inst); const pol = POL.forAccount(a).onEquity(a, s);
    if (s.equity >= s.maint && !pol) return false;
    return liquidate(acctId, pol ? pol.breach : null);
  }
  async function liquidate(acctId, why) {
    const P0 = await db.all('SELECT market, sz FROM trade_positions WHERE acct_id=$1', [acctId]); const books = {};
    for (const p of P0) { books[p.market] = await feed.bookFor(p.market, cfg.bookMaxAge); if (!books[p.market]) return false; books[p.market] = await deep(p.market, books[p.market], +p.sz > 0 ? 'sell' : 'buy', Math.abs(+p.sz), null); }
    let info = null;
    await locked(acctId, async (t, a, P, O) => {
      // a prop account is never liquidated: it is judged by its rules (a margin call is a breach)
      if (PROP(a)) { await judge(t, a, P, O); return; }
      if (a.status !== 'active' || !P.length) return;
      const s = summary(a, P, O, quote, inst); if (!why && s.equity >= s.maint) return;
      if (P.some((p) => !books[p.market] || (quote(p.market) || {}).halted)) return;
      await t.q("UPDATE trade_orders SET status='cancelled', reason='Liquidation', updated_at=now() WHERE acct_id=$1 AND status IN ('open','waiting')", [a.id]);
      const closed = [];
      for (const p of [...P]) { const side = +p.sz > 0 ? 'sell' : 'buy'; const b = books[p.market]; const w = walk(side === 'buy' ? b.asks : b.bids, Math.abs(+p.sz), side, null, true);
        await fill(t, a, P, O, { market: p.market, side, sz: w.filled, px: w.avg, liquidity: 'taker', kind: 'liquidation', bookPx: w.best }); closed.push({ market: p.market, sz: +p.sz, px: r6(w.avg) }); }
      const shortfall = +a.balance < 0 ? r6(-a.balance) : 0; if (shortfall) a.balance = 0;
      await t.q("UPDATE trade_accounts SET status='liquidated', liquidated_at=now() WHERE id=$1", [a.id]);
      info = { user: a.user_id, equity: s.equity, maint: s.maint, closed, shortfall, balance: +a.balance, reason: why || 'Equity fell below maintenance margin' };
    });
    if (info) { await audit(null, 'trade.liquidated', 'T' + acctId, info); E.emit('liquidated', acctId, info.user); console.log(`[trade] account T${acctId} liquidated (equity ${info.equity}, maintenance ${info.maint})`); }
    return !!info;
  }

  // ---------- funding (hourly) ----------
  const HOUR = 3600e3;
  async function fundingRun(hourMs = Math.floor(Date.now() / HOUR) * HOUR) {
    const hour = new Date(hourMs); let paid = 0;
    const accts = await db.all("SELECT DISTINCT p.acct_id FROM trade_positions p JOIN trade_accounts a ON a.id = p.acct_id AND a.engine = 'fs' WHERE p.opened_at < $1 AND ($2::bigint[] IS NULL OR p.acct_id = ANY($2::bigint[]))", [hour, await scopeIds()]);
    for (const { acct_id: id } of accts) {
      try {
        await locked(id, async (t, a, P, O) => {
          if (!(a.status === 'active' || (PROP(a) && a.status === 'paused'))) return; let n = 0;
          // funding just after 00:00 UTC belongs to the new day: roll first
          if (PROP(a) && dayDue(a)) await rollIn(t, a, P, O);
          for (const p of P) {
            if (!(new Date(p.opened_at) < hour)) continue; const q = quote(p.market); if (!q || q.halted || !(q.oracle > 0) || !Number.isFinite(q.funding)) continue;
            const amt = r6(-(+p.sz) * q.oracle * q.funding);
            const ins = await t.one('INSERT INTO trade_funding(acct_id,epoch,market,hour,rate,oracle_px,sz,amount) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (acct_id,market,hour) DO NOTHING RETURNING id', [a.id, a.epoch, p.market, hour, q.funding, q.oracle, p.sz, amt]);
            if (!ins) continue; a.balance = r6(+a.balance + amt); paid++;
            await t.q('UPDATE trade_positions SET funding=funding+$3, updated_at=now() WHERE acct_id=$1 AND market=$2', [a.id, p.market, amt]); n++;
            if (PROP(a)) await dayAdd(t, a, { funding: amt });
          }
          if (n && PROP(a)) await judge(t, a, P, O);
          if (n) await PSN.check(t, a, P, O);
        });
      } catch (e) { console.error('[trade] funding T' + id, e.message); }
    }
    return paid;
  }
  // Each hour once in this process. No cross-server lock is needed: every payment runs under its account's row lock and the
  // UNIQUE (acct_id, market, hour) key, so a second server (or a rerun) running the same hour pays nothing twice.
  let lastHour = 0; let fundingBusy = false;
  async function fundingTick(now = Date.now()) {
    const h = Math.floor(now / HOUR) * HOUR; if (h <= lastHour || fundingBusy) return 0; fundingBusy = true;
    try { const n = await fundingRun(h); lastHour = h; ticks.funding = new Date(); if (n) console.log(`[trade] funding for ${new Date(h).toISOString()}: ${n} payments`); return n; }
    finally { fundingBusy = false; }
  }

  // ---------- prop accounts: opening, staff changes, enforcement ----------
  const kindOk = (k) => (PROP_KINDS.includes(k) ? k : bad('The account kind must be eval, funded or comp.'));
  const perpsRules = (S) => (S && typeof S === 'object' && !Array.isArray(S) && S.mode === 'perps' ? S : bad('The trade account needs a perps rules snapshot (rules.snapshotForTrade).'));
  // Open the trade account of a FundedSky account inside the caller's transaction (the purchase). One per fs account: a repeat
  // (a retried webhook) returns the existing row with created false. -> the trade_accounts row (+ created)
  async function openProp(t, o = {}) {
    const kind = kindOk(o.kind); const fsId = clean(o.fsAccount, 64); if (!fsId) bad('The FundedSky account id is missing.');
    const uid = parseInt(o.userId, 10); if (!(uid > 0)) bad('The user is missing.');
    const start = r6(+o.start); if (!(start > 0) || !Number.isFinite(start)) bad('The starting balance must be above zero.');
    const S = perpsRules(o.rules); const now = new Date(); const mid = R.utcMidnight(now);
    let a = await t.one(`INSERT INTO trade_accounts(user_id,kind,fs_account,start_balance,balance,rules,day_start_equity,day_start_at,high_water)
      VALUES($1,$2,$3,$4,$4,$5,$4,$6,$4) ON CONFLICT (fs_account) WHERE fs_account IS NOT NULL DO NOTHING RETURNING *`, [uid, kind, fsId, start, JSON.stringify(S), mid]);
    if (!a) {
      a = await t.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [fsId]);
      if (!a || a.user_id !== uid) bad('That FundedSky account already has a trade account for another trader.', 409);
      return Object.assign(a, { created: false });
    }
    await t.q('INSERT INTO trade_days(acct_id,day,start_equity) VALUES($1,$2,$3) ON CONFLICT (acct_id,day) DO NOTHING', [a.id, R.utcDay(mid), start]);
    await event(t, a, 'opened', { kind, start, plan: S.plan || null, size: S.size || null, user: uid }, 'opened:' + fsId, o.actor);
    return Object.assign(a, { created: true });
  }
  const byFs = (fsId) => db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [String(fsId || '')]);
  // fn(t, tradeAcct, fsAccount, positions, openOrders) in one transaction: trade_accounts locked first, then accounts
  const withAccount = (id, fn) => locked(id, (t, a, P, O, fs) => fn(t, a, fs, P, O), { fs: true });
  async function withFs(fsId, fn) { const a = await byFs(fsId); if (!a) bad('That account has no trade account.', 404); return withAccount(a.id, fn); }

  // Add amount (negative takes) to the balance of a locked prop account, inside its transaction (withAccount / withFs), once per
  // key (outbox key adjusted:<key>). shiftDay: the day's starting equity moves by the same amount, so a payout hold or release is
  // not counted as a daily gain or loss. The account is judged afterwards (a staff change). -> { dup } | { balance, check }
  async function adjust(t, a, o = {}) {
    needProp(a); const amt = r6(+o.amount); if (!Number.isFinite(amt) || amt === 0) bad('Enter an amount other than zero.');
    const key = clean(o.key, 200); if (!key) bad('An adjustment needs a key.');
    const reason = clean(o.reason, 300) || 'Adjustment';
    const before = r6(+a.balance); const dse0 = a.day_start_equity != null ? +a.day_start_equity : null;
    a.balance = r6(before + amt);
    const ev = await event(t, a, 'adjusted', { amount: amt, reason, key, shiftDay: !!o.shiftDay, balanceBefore: before, balanceAfter: a.balance, dayStartEquity: o.shiftDay && dse0 != null ? r6(dse0 + amt) : dse0 }, 'adjusted:' + key, o.actor);
    if (!ev) { a.balance = before; return { dup: true, balance: before }; }
    await t.q('UPDATE trade_accounts SET balance=$2, updated_at=now() WHERE id=$1', [a.id, a.balance]);
    if (o.shiftDay && dse0 != null) {
      a.day_start_equity = r6(dse0 + amt);
      await t.q('UPDATE trade_accounts SET day_start_equity=$2 WHERE id=$1', [a.id, a.day_start_equity]);
      await t.q('UPDATE trade_days SET start_equity=start_equity+$3 WHERE acct_id=$1 AND day=$2', [a.id, dayOfAcct(a), amt]);
    }
    const [P, O] = await freshRows(t, a); const j = await judge(t, a, P, O);
    if (j.breach) await t.q('UPDATE trade_accounts SET balance=$2 WHERE id=$1', [a.id, r6(+a.balance)]);
    return Object.assign({ balance: r6(+a.balance), event: ev.id }, j);
  }
  // Pause a locked prop account (dispute, review): new exposure refused, close and reduce-only allowed. Open orders that could
  // add exposure are cancelled (TP/SL stay). reason is shown to the trader.
  // A staff change with a key that was already used does nothing at all (no status change without its event and audit row)
  const keyUsed = async (t, kind, key) => !!key && !!(await t.one('SELECT 1 FROM trade_events WHERE key=$1', [kind + ':' + clean(key, 200)]));
  async function pauseIn(t, a, o = {}) {
    needProp(a); if (a.status === 'paused') return { already: true, status: a.status };
    if (await keyUsed(t, 'paused', o.key)) return { dup: true, status: a.status };
    if (a.status !== 'active') bad(`Only an active account can be paused; this one is ${a.status}.`, 409);
    const reason = clean(o.reason, 300) || 'Under review';
    const c = await t.all("UPDATE trade_orders SET status='cancelled', reason='Account paused', updated_at=now() WHERE acct_id=$1 AND status IN ('open','waiting') AND NOT reduce_only RETURNING id", [a.id]);
    if (c.length) await t.q("UPDATE trade_orders SET status='cancelled', reason='Its entry order was cancelled', updated_at=now() WHERE parent_id = ANY($1::bigint[]) AND status='waiting'", [c.map((x) => x.id)]);
    await t.q("UPDATE trade_accounts SET status='paused', paused_at=now(), closed_reason=$2 WHERE id=$1", [a.id, reason]); a.status = 'paused'; a.closed_reason = reason;
    await event(t, a, 'paused', { reason, cancelled: c.length }, o.key ? 'paused:' + clean(o.key, 200) : null, o.actor);
    return { status: 'paused', cancelled: c.length };
  }
  // Close a locked prop account for good (refund, dispute lost, staff): orders cancelled, positions closed at the mark.
  // Refused while a market it holds has no live price.
  async function closeIn(t, a, o = {}) {
    needProp(a); if (a.status === 'closed') return { already: true, status: a.status };
    if (await keyUsed(t, 'closed', o.key)) return { dup: true, status: a.status };
    const reason = clean(o.reason, 300) || 'Closed by FundedSky';
    const [P, O] = await freshRows(t, a);
    if (P.length && !fresh(P)) bad(haltedIn(P) ? `${labelOf(haltedIn(P))} is halted, so this account's positions cannot be closed until it reopens.` : 'A market this account holds has no live price right now, so its positions cannot be closed. Try again in a moment.', 409);
    const n = await t.q("UPDATE trade_orders SET status='cancelled', reason='Account closed', updated_at=now() WHERE acct_id=$1 AND status IN ('open','waiting')", [a.id]); O.length = 0;
    const closed = await closeAll(t, a, P, O, 'close');
    await t.q('UPDATE trade_accounts SET balance=$2 WHERE id=$1', [a.id, r6(+a.balance)]);
    const was = a.status; await t.q("UPDATE trade_accounts SET status='closed', closed_at=now(), closed_reason=$2 WHERE id=$1", [a.id, reason]); a.status = 'closed'; a.closed_reason = reason;
    await event(t, a, 'closed', { reason, was, closed, cancelled: n.rowCount, balance: r6(+a.balance) }, o.key ? 'closed:' + clean(o.key, 200) : null, o.actor);
    return { status: 'closed', closed, balance: r6(+a.balance) };
  }
  const pause = (id, o = {}) => locked(id, (t, a) => pauseIn(t, a, o));
  const close = (id, o = {}) => locked(id, (t, a) => closeIn(t, a, o));
  async function unpause(id, o = {}) {
    return locked(id, async (t, a, P, O) => {
      needProp(a); if (a.status === 'active') return { already: true, status: a.status };
      if (a.status !== 'paused') bad(`Only a paused account can be unpaused; this one is ${a.status}.`, 409);
      if (await keyUsed(t, 'unpaused', o.key)) return { dup: true, status: a.status };
      const was = a.closed_reason || null;
      await t.q("UPDATE trade_accounts SET status='active', closed_reason=NULL WHERE id=$1", [a.id]); a.status = 'active'; a.closed_reason = null;
      await event(t, a, 'unpaused', { reason: clean(o.reason, 300) || null, pausedFor: was }, o.key ? 'unpaused:' + clean(o.key, 200) : null, o.actor);
      const r = await rollIn(t, a, P, O); const j = await judge(t, a, P, O); return Object.assign({ status: a.status, roll: r }, j);
    });
  }
  // Staff: back to active from breached, passed, closed or paused. rebaseDay (default on): today's daily loss base starts again
  // from the current balance/equity. Refused when the account would break a rule or pass again at once (fix the balance or rules first).
  async function reinstate(id, o = {}) {
    return locked(id, async (t, a, P, O) => {
      needProp(a); if (a.status === 'active') return { already: true, status: a.status };
      if (!['breached', 'passed', 'closed', 'paused'].includes(a.status)) bad(`This account cannot be reinstated from ${a.status}.`, 409);
      if (await keyUsed(t, 'reinstated', o.key)) return { dup: true, status: a.status };
      if (P.length && !fresh(P)) bad(haltedIn(P) ? `${labelOf(haltedIn(P))} is halted. Try again when it reopens.` : 'A market this account holds has no live price right now. Try again in a moment.', 409);
      const s = summary(a, P, O, quote, inst); const was = a.status; const rebase = o.rebaseDay !== false;
      const dse = rebase || a.day_start_equity == null ? R.dayStartEquity(a.balance, s.equity) : +a.day_start_equity;
      const k = R.perpsCheck(a.rules || {}, { equity: s.equity, dayStartEquity: dse, open: P.length > 0, status: 'active' });
      if (k.breach) bad(`Reinstating would break a rule again right away (${k.breach.msg}). Adjust the balance or the rules first.`, 409);
      if (k.pass) bad('Reinstating would pass this evaluation again right away. Adjust the balance or the rules first.', 409);
      await t.q("UPDATE trade_accounts SET status='active', closed_reason=NULL, day_start_equity=$2 WHERE id=$1", [a.id, dse]);
      a.status = 'active'; a.closed_reason = null; a.day_start_equity = dse;
      await event(t, a, 'reinstated', { was, reason: clean(o.reason, 300) || null, dayStartEquity: dse, equity: s.equity, balance: r6(+a.balance) }, o.key ? 'reinstated:' + clean(o.key, 200) : null, o.actor);
      // a day that ended while it was stopped is closed now (the new day starts from the same balance/equity rule)
      const roll = await rollIn(t, a, P, O);
      return { status: 'active', was, dayStartEquity: +a.day_start_equity, roll };
    });
  }
  // Staff: replace the rules snapshot (perps only); the account is judged on the new rules at once.
  async function setRules(id, rules, o = {}) {
    const S = perpsRules(rules);
    return locked(id, async (t, a, P, O) => {
      needProp(a); const before = a.rules || {};
      if (await keyUsed(t, 'rules_changed', o.key)) return { dup: true, status: a.status };
      // a trailing max loss keeps its highest balance across a staff change (rules.keepTrail)
      const S1 = R.keepTrail(before, S);
      await t.q('UPDATE trade_accounts SET rules=$2 WHERE id=$1', [a.id, JSON.stringify(S1)]); a.rules = S1;
      await event(t, a, 'rules_changed', { before, after: S1, reason: clean(o.reason, 300) || null }, o.key ? 'rules_changed:' + clean(o.key, 200) : null, o.actor);
      const j = await judge(t, a, P, O); return Object.assign({ status: a.status }, j);
    });
  }
  // Roll the UTC day if due and judge one prop account now (price loop, staff, after a pause ends). -> judge's result + roll + status
  async function enforce(id, o = {}) {
    return locked(id, async (t, a, P, O) => {
      if (!PROP(a)) return { skipped: true, status: a.status };
      const roll = await rollIn(t, a, P, O, o.now || new Date()); const j = await judge(t, a, P, O);
      if (o.quiet && (!roll || roll.init || roll.stale) && !j.breach && !j.pass) txCtx.get(t).quiet = true;
      return Object.assign({ roll, status: a.status }, j);
    });
  }
  // Every prop account whose UTC day is over: roll it (day_closed event) and judge it. Stale prices leave it for the next run.
  let rolling = false;
  // o.ids: limit the roll to these trade accounts (tests use it so they never touch other accounts in the database)
  async function rollDue(now = new Date(), o = {}) {
    if (rolling) return { busy: true }; rolling = true; const out = { seen: 0, rolled: 0, stale: 0, breached: 0 };
    let only = Array.isArray(o.ids) && o.ids.length ? o.ids.map(Number) : null;
    try {
      const sc = await scopeIds(); if (sc) only = only ? only.filter((x) => sc.includes(x)) : sc;
      const ids = await db.all("SELECT id FROM trade_accounts WHERE kind <> 'practice' AND engine = 'fs' AND status IN ('active','paused') AND (day_start_at IS NULL OR day_start_at < $1) AND ($2::bigint[] IS NULL OR id = ANY($2::bigint[])) ORDER BY id LIMIT 1000", [R.utcMidnight(now), only]);
      for (const { id } of ids) {
        out.seen++;
        try { const r = await enforce(id, { now, quiet: true }); if (r.roll && r.roll.rolled) out.rolled++; if ((r.roll && r.roll.stale) || r.stale) out.stale++; if (r.breach) out.breached++; }
        catch (e) { console.error('[trade] day roll T' + id, e.message); }
      }
      ticks.roll = new Date();
    } finally { rolling = false; }
    return out;
  }

  // ---------- start / stop ----------
  const timers = []; let listening = false;
  async function sweep() {
    for (const m of [...byMarket.keys()]) await processMarket(m);
    pruneTaken(); ticks.price = new Date();
    { const old = Date.now() - 10000; for (const [k, v] of trailPushed) if (v < old) trailPushed.delete(k); }
    { const open = new Set(); for (const sl of byMarket.values()) for (const id of sl.orders.keys()) open.add(String(id)); for (const k of [...chaseAt.keys()]) if (!open.has(k)) chaseAt.delete(k); }
    // trailMem: kept a minute after its last write (far longer than any refresh), and only while the order is still in memory
    { const open = new Set(); for (const sl of byMarket.values()) for (const id of sl.orders.keys()) open.add(String(id)); const old = Date.now() - 60000; for (const [k, v] of trailMem) if (v.at < old && !open.has(k)) trailMem.delete(k); }
  }
  async function start() {
    await controls(true);
    await dustSweep().catch((e) => console.error('[trade] dust sweep', e.message));
    const sc = await scopeIds();
    const ids = await db.all("SELECT acct_id FROM (SELECT DISTINCT acct_id FROM trade_positions UNION SELECT DISTINCT acct_id FROM trade_orders WHERE status='open') x WHERE $1::bigint[] IS NULL OR acct_id = ANY($1::bigint[])", [sc]);
    for (const r of ids) await refresh(r.acct_id);
    await PSN.start();
    if (!listening) { listening = true; feed.on('tick', onTick); feed.on('book', onTick); feed.on('ctx', onTick); feed.on('markets', syncWatch); }
    const every = (ms, fn) => { const h = setInterval(() => bg(fn), ms); if (h.unref) h.unref(); timers.push(h); };
    every(5000, sweep); every(60000, () => fundingTick()); setTimeout(() => bg(() => fundingTick()), 20000).unref();
    every(15000, () => rollDue()); setTimeout(() => bg(() => rollDue()), 3000).unref();
    // the board's settings stay current here even when they were changed by another server (no 'change' event reaches us)
    if (!fixedCtrl()) { const h = setInterval(() => { controls(true).catch(() => {}); }, CTRL_MS); if (h.unref) h.unref(); timers.push(h); }
  }
  function stop() { PSN.stop(); ADM().events.removeListener('change', onCtrlChange); ADM().events.removeListener('cfg', onCfgChange); for (const h of timers) clearInterval(h); timers.length = 0; for (const h of pending.values()) clearTimeout(h); pending.clear(); for (const h of chasePush.values()) clearTimeout(h); chasePush.clear(); if (listening) { feed.removeListener('tick', onTick); feed.removeListener('book', onTick); feed.removeListener('ctx', onTick); feed.removeListener('markets', syncWatch); listening = false; } }

  // personal risk controls (server/trade/personal.js), on the engine's own functions: a personal close walks the book like a stop
  const PSN = require('./personal').bind({ db, feed, quote, inst, summary, fresh, take, fill, firmAfter, config, locked, scopeIds, acctLabel: (a) => (a.kind === 'practice' ? 'your Practice account' : a.fs_account || 'T' + a.id) });
  E.personal = PSN;

  return Object.assign(E, { config, ensurePractice, state, history, placeOrder, cancel, cancelAll, closePosition, dustSweep, setLeverage, reset, setPositionTpSl, modifyOrder, equityHistory, processMarket, execResting, checkLiq, liquidate, fundingRun, fundingTick, sweep, start, stop, refresh, levOf, _index: byMarket,
    openProp, byFs, withAccount, withFs, adjust, pauseIn, closeIn, pause, unpause, close, reinstate, setRules, enforce, rollDue, notify, onTx,
    controls, statusNow, marketStatus, lastTick, limits, marketMaxLev, thinOf, _taken: taken });
}

let ENGINE = null;
function get() {
  if (ENGINE) return ENGINE;
  const db = require('../db'); const feed = require('./feed').get();
  ENGINE = create({ db, feed, audit: (actor, action, target, meta) => require('../core').audit(actor, action, target, meta).catch((e) => console.error('[trade] audit', e.message)) });
  // the FundedSky accounts mirror (bridge.mirror via onTx) is on before anything can use this engine
  require('./bridge').attach(ENGINE);
  return ENGINE;
}

module.exports = { create, get, walk, applyFill, summary, closeFrees, mmrOf, feesFor, isTradfi, DEF };
