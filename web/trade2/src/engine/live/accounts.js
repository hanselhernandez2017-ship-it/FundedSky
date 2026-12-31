/* The trader's accounts, positions, orders and history from server/trade/api.js mapped to the ENGINE.md shapes. Pure functions:
   nothing here fetches.

   Server shapes read here:
     list row  GET /api/trade/accounts -> accounts[]: { id, label, kind, status, canTrade, reason, payLock, fsAccount, start, balance,
               equity, upnl, positions, orders, rules: { lines, left, target, dll, maxLoss } | null, createdAt, checksWait }
     state     GET /api/trade/account and the stream's `acct` event: { acct, sum, orders, defaultLev, minNotional, markets }
               acct.rules (engine state(), null for Practice): { start, ddType, dailyLoss|null, maxLoss|null, profitTarget|null }
     caps      on the list row and / or acct (engine='pte' accounts): { orderTypes, tif, marginModes, leverageChange }
   Fields an older server leaves out map to null rather than to a guess; the floors are always the server's, never recomputed here. */

import { pairName } from '../../core/format.js';

const n = (v) => (v == null || v === '' || !Number.isFinite(+v) ? null : +v);
export const ms = (v) => (v == null ? null : typeof v === 'number' ? v : Date.parse(v) || null);
const KIND = { practice: 'practice', eval: 'evaluation', comp: 'evaluation', funded: 'funded' };
const FILL_KIND = { trade: 'order', close: 'order', personal: 'order', tp: 'take-profit', sl: 'stop-loss', liquidation: 'liquidation', breach: 'breach' };
const ORDER_TYPE = { tp: 'take-profit', sl: 'stop-loss' };
const nextUtcMidnight = () => Math.floor(Date.now() / 86400e3) * 86400e3 + 86400e3;

/* A position whose size rounds to 0 at its market's size decimals (8 for a market not known yet) is dust left by partial fills
   before the server kept sizes on the size step (the server clears it at start, and a close clears it): it is not shown or used.
   useMarkets(fn): the market lookup (index.js gives the market data's), so this file still fetches nothing. */
let marketOf = () => null;
export function useMarkets(fn) { marketOf = typeof fn === 'function' ? fn : () => null; }
const shown = (p) => { const m = marketOf(p.market); const d = m && Number.isInteger(m.sizeDecimals) ? m.sizeDecimals : 8; return Math.abs(n(p.sz) || 0) * 10 ** d >= 0.5; };

/* 'T123' <-> '123'. Trade 2 ids are opaque strings; the server takes either form. */
export const toId = (id) => (id == null ? null : 'T' + String(id).replace(/^T/i, ''));
export const serverId = (id) => (id == null ? null : String(id).replace(/^T/i, ''));

/* What an account without `caps` can do: no stop entries, IOC / Post Only or isolated margin, leverage can be changed. */
const CAPS = { orderTypes: ['market', 'limit'], tif: ['gtc'], marginModes: ['cross'] };

/* the capability fields that differ by account; a field the server leaves out (or sends empty) keeps today's value.
   trailingStop, tpLevels, chase: our own engine has them (an account without `caps`); an engine (PTE) account only when its caps say so.
   no* / levelsNeedSl / chaseHolds: where such an account differs from our own engine (all false without `caps`). Every key is always
   set: the capabilities object is changed in place when the account changes. */
export function toCaps(caps) {
  const c = caps || {};
  const list = (k) => (Array.isArray(c[k]) && c[k].length ? c[k].slice() : CAPS[k].slice());
  return { orderTypes: list('orderTypes'), tif: list('tif'), marginModes: list('marginModes'), leverageChange: c.leverageChange !== false, trailingStop: caps ? c.trailingStop === true : true, tpLevels: caps ? c.tpLevels === true : true, chase: caps ? c.chase === true : true,
    noEntryTrail: c.noEntryTrail === true, noTrailActivation: c.noTrailActivation === true, noAfterTp1: c.noAfterTp1 === true, levelsNeedSl: c.levelsNeedSl === true, noChaseTpSl: c.noChaseTpSl === true, chaseHolds: c.chaseHolds === true };
}

/* TP1's options from the server ({ be, trail: { by, value } }) -> { breakEven, trail } */
export function toThen(t) {
  if (!t || typeof t !== 'object') return null;
  const tr = t.trail && (t.trail.by === 'px' || t.trail.by === 'pct') && n(t.trail.value) > 0 ? { by: t.trail.by, value: n(t.trail.value) } : null;
  return t.be || tr ? { breakEven: !!t.be, trail: tr } : null;
}

/* a server trailing stop (order.trail) -> { by 'px' | 'pct', value, activation, from, best, active } (null when not trailing) */
export function toTrail(t) {
  if (!t || (t.by !== 'px' && t.by !== 'pct') || !(n(t.value) > 0)) return null;
  return { by: t.by, value: n(t.value), activation: n(t.activation), from: n(t.from), best: n(t.best), active: !!t.active };
}

/* Account status (section 1 of the plan): payout lock -> payout-review; paused or waiting rule checks -> close-only;
   closed and a liquidated Practice -> halted (staff or a reset brings it back). An engine account the engine halts or fully pauses
   (stop 'halt' | 'pause': no orders, closes included; cancels only) is halted too, never close-only. */
export function statusOf(a) {
  if (a.stop && a.status !== 'breached' && a.status !== 'passed') return 'halted';
  if (a.status === 'active' && a.payLock) return 'payout-review';
  if (a.status === 'active' && a.checksWait) return 'close-only';
  if (a.status === 'active') return 'active';
  if (a.status === 'paused') return 'close-only';
  if (a.status === 'breached' || a.status === 'passed') return a.status;
  return 'halted';
}

function phaseOf(kind, label) {
  if (kind !== 'eval') return null;
  const m = /Phase (\d)/.exec(label || '');
  return m ? '2-step-' + m[1] : '1-step';
}
function programOf(row) {
  if (row.kind === 'practice') return 'Practice';
  if (row.kind === 'comp') return 'Competition';
  return (row.fsAccount && row.fsAccount.planName) || row.label || null;
}

/* rules from engine state() (acct.rules) when the server sends them, else from the list row's rule lines */
export function rulesOf(kind, start, equity, R, L) {
  if (kind === 'practice') return null;
  const left0 = (v) => (v == null ? null : Math.max(0, v));
  if (R && typeof R === 'object') {
    const d = R.dailyLoss;
    const m = R.maxLoss;
    const t = R.profitTarget;
    return {
      /* stale: today's 00:00 UTC start has not come from the engine yet (server/pte/tradeapi.js rulesOut); left, used and floor are
         null then and the screens say Updating */
      dailyLoss: d ? { limit: n(d.limit), used: n(d.used), left: left0(n(d.left)), floor: n(d.floor), resetsAt: n(d.resetsAt) || nextUtcMidnight(), stale: !!d.stale } : null,
      maxLoss: m ? { limit: n(m.limit), used: n(m.used), left: left0(n(m.left)), floor: n(m.floor), type: m.type === 'trailing' ? 'trailing' : 'static' } : null,
      /* basis 'closed': progress and left on the closed balance (engine accounts: what the engine passes on); line: the target's equity
         level; equityLeft: what is left at today's prices */
      profitTarget: t && n(t.target) != null ? { target: n(t.target), progress: n(t.progress), left: left0(n(t.left)), line: n(t.line), basis: t.basis === 'closed' ? 'closed' : 'equity', equityLeft: left0(n(t.equityLeft)) } : null
    };
  }
  if (!L || !L.lines) return null;
  const lines = L.lines || {};
  const left = L.left || {};
  const dll = n(L.dll) > 0 ? n(L.dll) : null;
  const ml = n(L.maxLoss) > 0 ? n(L.maxLoss) : null;
  const tg = kind === 'eval' && n(L.target) > 0 ? n(L.target) : null;
  const used = (lim, lf) => (lim != null && lf != null ? Math.max(0, lim - lf) : null);
  /* no ddType on an older list row: a floor above start - limit has trailed, so it is trailing; otherwise static */
  const trailed = ml != null && n(lines.max) != null && n(lines.max) > start - ml + 0.005;
  return {
    dailyLoss: dll && n(lines.daily) != null ? { limit: dll, used: used(dll, n(left.daily)), left: left0(n(left.daily)), floor: n(lines.daily), resetsAt: nextUtcMidnight(), action: 'breach' } : null,
    maxLoss: n(lines.max) != null ? { limit: ml, used: used(ml, n(left.max)), left: left0(n(left.max)), floor: n(lines.max), type: L.ddType === 'trailing_lock' || trailed ? 'trailing' : 'static' } : null,
    profitTarget: tg && n(lines.target) != null ? { target: tg, progress: Math.max(0, Math.min(tg, tg - (n(left.target) || 0))), left: left0(n(left.target)) } : null
  };
}

/* row: the list row (label, kind, createdAt...); st: the account's full state, when known (margin numbers, rules, day start) */
export function toAccount(row, st) {
  const A = st ? st.acct : null;
  const S = st ? st.sum : null;
  const base = row || {};
  const kindRaw = base.kind || (A && A.kind);
  const status = A ? A.status : base.status;
  const payLock = A ? A.payLock : base.payLock;
  const checksWait = A ? A.checksWait : base.checksWait;
  const stop = (A ? A.stop : base.stop) || null;
  const start = n(A ? A.start : base.start) || 0;
  const balance = n(S ? S.balance : base.balance);
  const equity = n(S ? S.equity : base.equity);
  /* the trader's own lock (Risk Settings: personal loss limit, profit lock, max trades, Lock Me Out): close only, never a breach */
  const personal = A && A.personal ? A.personal : null;
  const plock = !!(personal && personal.locked && personal.lock);
  const st0 = statusOf({ status, payLock, checksWait, stop });
  const st2 = st0 === 'active' && plock ? 'close-only' : st0;
  const reason = (A && A.reason) || base.reason || (checksWait && A && A.haltedMarket ? 'Rule checks wait while ' + pairName(A.haltedMarket) + ' is halted, so you can only close or reduce positions.' : null) || (plock && st0 === 'active' ? personal.lock.msg : null);
  const dse = A && n(A.dayStartEquity) != null ? n(A.dayStartEquity) : A && A.rules && A.rules.dailyLoss ? n(A.rules.dailyLoss.base) : null;
  const positions = S ? S.positions.filter(shown).length : n(base.positions) || 0;
  /* the rows the Open Orders table shows (waiting TP / SL sit on their entry order) */
  const orders = st ? toBook(st, null).orders.length : n(base.orders) || 0;
  /* the engine's rules when the state carries them (null: Practice), else the list row's rule lines (an older server) */
  const engineRules = A && A.rules !== undefined ? A.rules : undefined;
  return {
    id: toId(base.id != null ? base.id : A.id),
    label: base.label || (kindRaw === 'practice' ? 'Practice' : 'Account'),
    kind: KIND[kindRaw] || 'evaluation',
    program: programOf({ ...base, kind: kindRaw }),
    phase: phaseOf(kindRaw, base.label),
    startBalance: start,
    balance,
    equity,
    unrealizedPnl: n(S ? S.upnl : base.upnl) || 0,
    marginUsed: S ? n(S.used) : null,
    orderMargin: S ? n(S.reserved) : null,
    maintenanceMargin: S ? n(S.maint) : null,
    available: S ? n(S.free) : null,
    todayPnl: dse != null && equity != null ? equity - dse : null,
    dayStartEquity: dse,
    status: st2,
    statusReason: st2 === 'active' ? '' : reason || '',
    canOpen: status === 'active' && !payLock && !checksWait && !plock,
    canClose: (status === 'active' || status === 'paused') && !stop,
    /* 'halt' | 'pause' while an engine account takes no orders but cancels (server/pte/tradeapi.js state stop), else null */
    stop,
    positionsCount: positions,
    ordersCount: orders,
    leverageCap: A && n(A.leverageCap) != null ? n(A.leverageCap) : null,
    tradingDays: A && n(A.tradingDays) != null ? n(A.tradingDays) : null,
    minTradingDays: A && n(A.minDays) != null ? n(A.minDays) : null,
    currency: 'USD',
    createdAt: ms(base.createdAt),
    rules: engineRules !== undefined ? rulesOf(kindRaw, start, equity, engineRules, null) : rulesOf(kindRaw, start, equity, null, base.rules),
    /* an engine account not open yet: 'opening' or 'setup' (server/pte/tradeapi.js openingState; status is 'halted', so nothing trades) */
    opening: (A && A.opening) || base.opening || null,
    /* extra fields (allowed by ENGINE.md): the linked FundedSky account and the open payout code */
    fsAccount: base.fsAccount || (A && A.fsAccount ? { id: A.fsAccount } : null),
    payLock: payLock || null,
    /* 'pte': the account lives on the trading engine and trades only here (no old platform for it) */
    engine: (base.engine || (A && A.engine)) === 'pte' ? 'pte' : 'fs',
    /* Copy Trading, from the list row: { group, role, on, scale, leaderId, offReason, status } or null */
    copy: base.copy || null,
    /* the server's own status word ('closed', 'liquidated', 'paused'...), for Copy Trading's reasons */
    serverStatus: status,
    /* Risk Settings as the server sends them (engine/live/personal.js has the shape); null until the account's state is read */
    personal
  };
}

const sizeOf = (o) => n(o.sz);
function orderStatus(o) {
  if (o.status === 'open' || o.status === 'waiting') return n(o.filled) > 0 ? 'partially-filled' : 'open';
  return o.status;
}

/* one server order row -> Order. id: the id the UI uses (the tp:/sl: ids for the position's own TP / SL) */
export function toOrder(o, accountId, extra = {}) {
  const isTpSl = o.type === 'tp' || o.type === 'sl';
  return {
    id: String(o.id),
    clientId: o.cid || null,
    accountId,
    market: o.market,
    side: o.side,
    type: ORDER_TYPE[o.type] || o.type,
    size: sizeOf(o),
    filled: n(o.filled) || 0,
    price: n(o.px),
    triggerPrice: isTpSl || o.type === 'stop-market' || o.type === 'stop-limit' ? n(o.trig) : null,
    tif: o.tif || 'gtc',
    reduceOnly: !!o.reduceOnly,
    /* a TP / SL with no size of its own closes the whole position */
    ...(isTpSl && o.sz == null ? { wholePosition: true } : {}),
    tp: null,
    sl: null,
    triggered: (isTpSl && n(o.filled) > 0) || (o.type === 'stop-limit' && !!o.triggered),
    /* a stop loss whose trigger the engine moves (trailing stop); triggerPrice is where it is now */
    trail: o.type === 'sl' ? toTrail(o.trail) : null,
    /* a take profit level of an entry order: { no (1-3), pct (share of the entry) }; then: TP1's break-even / trailing after it fills */
    leg: o.type === 'tp' && o.leg && n(o.leg.no) ? { no: n(o.leg.no), pct: n(o.leg.pct) } : null,
    then: o.type === 'tp' && o.leg && o.then ? toThen(o.then) : null,
    /* a chase order (our engine: a limit the engine moves to the best bid / ask): { maxPct, ttlSec, from (first price), until (ms), moves } */
    chase: o.chase && typeof o.chase === 'object' ? { maxPct: n(o.chase.maxPct), ttlSec: n(o.chase.ttlSec), from: n(o.chase.from), until: n(o.chase.until), moves: n(o.chase.moves) || 0 } : null,
    status: orderStatus(o),
    reason: o.reason || '',
    avgFillPrice: n(o.avg),
    leverage: n(o.lev),
    createdAt: ms(o.at),
    updatedAt: ms(o.upd) || ms(o.at),
    ...extra
  };
}

/* the state's open orders and positions:
   - a TP / SL still waiting for its entry order is shown on that order (Order.tp / sl), not as a row of its own;
   - the newest open whole-position TP and SL of each market are the position's (ids tp:<market> / sl:<market>, Position.tp / sl);
   - any other open TP / SL row (an older one in the same market) keeps its own id, so it can still be cancelled or moved. */
export function toBook(st, accountId) {
  const S = st.sum;
  const SP = S.positions.filter(shown);
  const pos = new Map(SP.map((p) => [p.market, p]));
  const open = st.orders.filter((o) => o.status === 'open' || o.status === 'waiting');
  const byId = new Map(open.map((o) => [String(o.id), o]));
  const own = new Map();
  const rows = [];
  const kids = [];
  for (const o of open) {
    if (o.type !== 'tp' && o.type !== 'sl') {
      rows.push(o);
      continue;
    }
    if (o.status === 'waiting' && o.parent && byId.has(String(o.parent))) {
      kids.push(o);
      continue;
    }
    const k = o.type + ':' + o.market;
    /* orders come newest first, so the first one seen is the position's */
    if (!own.has(k) && o.sz == null && pos.has(o.market)) own.set(k, o);
    else rows.push(o);
  }
  /* an engine account cannot drop one bracket leg before the entry fills: a waiting TP / SL has no Cancel */
  const engine = !!(st.acct && st.acct.engine === 'pte');
  /* nor can it change a chase order, a stop limit that has triggered, a take profit level, or the stop loss that levels share */
  const levelled = new Set(engine ? open.filter((o) => o.type === 'tp' && o.leg && o.status === 'open').map((o) => o.market) : []);
  const orders = rows.map((o) => toOrder(o, accountId, engine && o.status === 'waiting' && (o.type === 'tp' || o.type === 'sl') ? { noCancel: true }
    : engine && (o.chase || (o.type === 'stop-limit' && o.triggered) || (o.type === 'tp' && o.leg && o.status === 'open')) ? { noEdit: true } : {}));
  const idx = new Map(orders.map((o) => [o.id, o]));
  for (const k of kids) {
    const parent = idx.get(String(k.parent));
    if (parent && k.type === 'tp' && k.leg) {
      /* take profit levels waiting for their entry: Order.tps [{ no, price, pct }], TP1's options on Order.then */
      (parent.tps = parent.tps || []).push({ no: n(k.leg.no), price: n(k.trig), pct: n(k.leg.pct) });
      parent.tps.sort((x, y) => x.no - y.no);
      if (k.then) parent.then = toThen(k.then);
    } else if (parent) {
      parent[k.type] = n(k.trig);
      /* a trailing stop waiting for its entry: its distance (the trigger is measured from the first fill) */
      if (k.type === 'sl' && toTrail(k.trail)) parent.slTrail = toTrail(k.trail);
    }
  }
  const tpsl = [];
  for (const [k, o] of own) {
    const p = pos.get(o.market);
    tpsl.push(toOrder(o, accountId, { id: k, size: Math.abs(n(p.sz)), wholePosition: true, serverId: String(o.id), ...(o.type === 'sl' && levelled.has(o.market) ? { noEdit: true } : {}) }));
  }
  /* each position's open take profit levels (from any entry order), nearest first: { id, no, price, size, filled } */
  const lv = new Map();
  for (const o of open) {
    if (o.type !== 'tp' || !o.leg || o.status !== 'open') continue;
    if (!lv.has(o.market)) lv.set(o.market, []);
    lv.get(o.market).push({ id: String(o.id), no: n(o.leg.no), price: n(o.trig), size: n(o.sz), filled: n(o.filled) || 0 });
  }
  const positions = SP.map((p) => {
    const tp = own.get('tp:' + p.market);
    const sl = own.get('sl:' + p.market);
    const notional = n(p.notional) || 0;
    return {
      accountId, market: p.market, side: n(p.sz) > 0 ? 'long' : 'short', size: Math.abs(n(p.sz)),
      entryPrice: n(p.entry), markPrice: n(p.mark), notional, leverage: n(p.lev), marginMode: 'cross', margin: n(p.margin),
      maintenanceMargin: n(p.maint) != null ? n(p.maint) : null, maintenanceRate: n(p.mmr), unrealizedPnl: n(p.upnl) || 0, roe: n(p.roe) || 0,
      liqPrice: n(p.liqPx), tp: tp ? n(tp.trig) : null, sl: sl ? n(sl.trig) : null, slTrail: sl ? toTrail(sl.trail) : null, tps: (lv.get(p.market) || []).sort((x, y) => (n(p.sz) > 0 ? x.price - y.price : y.price - x.price)), fundingPaid: n(p.funding) || 0, realizedPnl: n(p.realized) || 0,
      openedAt: ms(p.openedAt), status: p.status || 'open'
    };
  });
  return { positions, orders: tpsl.concat(orders) };
}

export function toFill(f, accountId) {
  const out = {
    id: String(f.id), orderId: f.order != null ? String(f.order) : null, accountId, market: f.market, side: f.side,
    price: n(f.px), size: n(f.sz), fee: n(f.fee) || 0, liquidity: f.liquidity === 'maker' ? 'maker' : 'taker', realizedPnl: n(f.realized) || 0,
    direction: f.direction || (n(f.realized) ? (f.side === 'buy' ? 'Close Short' : 'Close Long') : (f.side === 'buy' ? 'Open Long' : 'Open Short')),
    kind: FILL_KIND[f.kind] || 'order', time: ms(f.at)
  };
  if (n(f.entryPrice) != null) out.entryPrice = n(f.entryPrice);
  if (n(f.closedSize) != null) out.closedSize = n(f.closedSize);
  if (n(f.leverage) != null && out.entryPrice != null) out.leverage = n(f.leverage);
  return out;
}

export function toFunding(f, accountId) {
  const sz = n(f.sz) || 0;
  return {
    id: String(f.id), accountId, market: f.market, rate: n(f.rate) || 0, positionSize: Math.abs(sz), side: sz > 0 ? 'long' : 'short',
    payment: n(f.amount) || 0, time: ms(f.hour)
  };
}
