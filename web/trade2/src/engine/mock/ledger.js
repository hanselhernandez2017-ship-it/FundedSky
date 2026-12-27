/* Mock accounts and matching: orders, fills at book prices with fees and slippage, one-way positions (one net position per
   market), cross and isolated margin, liquidation, prop-firm rules (Daily Loss from the 00:00 UTC equity, Max Loss from the
   starting balance, Profit Target on closed balance) and funding. This is the behaviour the real engine is expected to have;
   where the real engine differs, the engine team's rules win and ENGINE.md is updated. */

import { ERR, refuse, roundTo } from '../adapter.js';
import { usd } from '../../core/format.js';

const MAX_SLIPPAGE = 0.05;
const WARN_AT = 0.75;

function utcMidnightAfter(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

export function createLedger({ feed, now, emit }) {
  const accounts = new Map();
  let orderSeq = 1000;
  let fillSeq = 5000;
  let fundSeq = 100;

  /* ---------- accounts ---------- */
  /* Max Loss floor: static from the starting balance for evaluations; funded accounts trail the highest closed balance and the
     line stops (locks) at the starting balance, as the live rules do (DECISIONS Dec 22, Terms 4.3). */
  const maxLossType = (acc) => (acc.kind === 'funded' ? 'trailing' : 'static');
  function maxFloor(acc) {
    const lim = acc.rules.maxLoss;
    return maxLossType(acc) === 'trailing' ? Math.min(acc.startBalance, acc.peakBalance - lim) : acc.startBalance - lim;
  }

  function addAccount(a) {
    const acc = {
      id: a.id, label: a.label, kind: a.kind, program: a.program || null, phase: a.phase || null,
      startBalance: a.startBalance, balance: a.balance != null ? a.balance : a.startBalance,
      status: a.status || 'active', statusReason: a.statusReason || '',
      rules: a.kind === 'practice' ? null : { dailyLoss: a.dailyLoss, maxLoss: a.maxLoss, profitTarget: a.kind === 'evaluation' ? a.profitTarget : null },
      dayStartEquity: a.dayStartEquity != null ? a.dayStartEquity : (a.balance != null ? a.balance : a.startBalance),
      warned: false, leverageCap: a.leverageCap || 10, createdAt: a.createdAt || now(), haltedUntil: null,
      dailyLossAction: a.dailyLossAction || 'breach', peakBalance: Math.max(a.startBalance, a.balance != null ? a.balance : a.startBalance), tradingDays: a.tradingDays || 0, minTradingDays: a.minTradingDays || null,
      settings: new Map(), positions: new Map(), orders: new Map(), history: [], fills: [], funding: []
    };
    accounts.set(acc.id, acc);
    return acc;
  }

  function settingsOf(acc, market) {
    if (!acc.settings.has(market)) {
      const m = feed.market(market);
      acc.settings.set(market, { leverage: Math.min(10, m.maxLeverage, acc.leverageCap), marginMode: 'cross' });
    }
    return acc.settings.get(market);
  }

  function values(acc) {
    let upnl = 0;
    let marginUsed = 0;
    let maint = 0;
    for (const p of acc.positions.values()) {
      const m = feed.market(p.market);
      const mark = feed.mark(p.market);
      upnl += p.qty * (mark - p.entry);
      marginUsed += p.marginMode === 'isolated' ? p.isoMargin : Math.abs(p.qty) * mark / p.leverage;
      maint += Math.abs(p.qty) * mark * m.maintenanceRate;
    }
    let orderMargin = 0;
    for (const o of acc.orders.values()) {
      if (o.reduceOnly) continue;
      const ref = o.price || o.triggerPrice || feed.mark(o.market);
      orderMargin += (o.size - o.filled) * ref / settingsOf(acc, o.market).leverage;
    }
    const equity = acc.balance + upnl;
    return { upnl, equity, marginUsed, maint, orderMargin, available: Math.max(0, equity - marginUsed - orderMargin) };
  }

  function liqPrice(acc, p, v) {
    const m = feed.market(p.market);
    const mark = feed.mark(p.market);
    const mmr = m.maintenanceRate;
    const s = Math.abs(p.qty);
    const own = p.qty * (mark - p.entry);
    const ownMaint = s * mark * mmr;
    const other = p.marginMode === 'isolated' ? p.isoMargin : v.equity - own - (v.maint - ownMaint);
    const lp = p.qty > 0 ? (s * p.entry - other) / (s * (1 - mmr)) : (other + s * p.entry) / (s * (1 + mmr));
    return lp > 0 && isFinite(lp) ? roundTo(lp, m.tick) : null;
  }

  function publicPosition(acc, p, v) {
    const m = feed.market(p.market);
    const mark = feed.mark(p.market);
    const s = Math.abs(p.qty);
    const upnl = p.qty * (mark - p.entry);
    const margin = p.marginMode === 'isolated' ? p.isoMargin : s * mark / p.leverage;
    return {
      accountId: acc.id, market: p.market, side: p.qty > 0 ? 'long' : 'short', size: roundTo(s, m.sizeStep),
      entryPrice: roundTo(p.entry, m.tick / 100), markPrice: mark, notional: s * mark, leverage: p.leverage, marginMode: p.marginMode,
      margin, maintenanceMargin: s * mark * m.maintenanceRate, unrealizedPnl: upnl, roe: margin ? upnl / (s * p.entry / p.leverage) : 0,
      liqPrice: liqPrice(acc, p, v), tp: p.tp || null, sl: p.sl || null, fundingPaid: p.fundingPaid, openedAt: p.openedAt
    };
  }

  function publicAccount(acc) {
    const v = values(acc);
    const out = {
      id: acc.id, label: acc.label, kind: acc.kind, program: acc.program, phase: acc.phase,
      startBalance: acc.startBalance, balance: acc.balance, equity: v.equity, unrealizedPnl: v.upnl,
      marginUsed: v.marginUsed, orderMargin: v.orderMargin, maintenanceMargin: v.maint, available: v.available,
      todayPnl: v.equity - acc.dayStartEquity, dayStartEquity: acc.dayStartEquity,
      status: acc.status, statusReason: acc.statusReason, haltedUntil: acc.haltedUntil,
      tradingDays: acc.tradingDays, minTradingDays: acc.minTradingDays,
      canOpen: acc.status === 'active', canClose: ['active', 'close-only', 'payout-review'].includes(acc.status),
      positionsCount: acc.positions.size, ordersCount: acc.orders.size,
      leverageCap: acc.leverageCap, currency: 'USD', createdAt: acc.createdAt, rules: null
    };
    if (acc.rules) {
      const r = acc.rules;
      const dFloor = acc.dayStartEquity - r.dailyLoss;
      const mFloor = maxFloor(acc);
      out.rules = {
        dailyLoss: { limit: r.dailyLoss, used: Math.max(0, acc.dayStartEquity - v.equity), left: Math.max(0, v.equity - dFloor), floor: dFloor, resetsAt: utcMidnightAfter(now()), action: acc.dailyLossAction },
        maxLoss: { limit: r.maxLoss, used: Math.max(0, mFloor + r.maxLoss - v.equity), left: Math.max(0, v.equity - mFloor), floor: mFloor, type: maxLossType(acc) },
        profitTarget: r.profitTarget ? { target: r.profitTarget, progress: acc.balance - acc.startBalance, left: Math.max(0, acc.startBalance + r.profitTarget - acc.balance) } : null
      };
    }
    return out;
  }

  /* ---------- orders ---------- */
  function publicOrder(o) {
    return { ...o };
  }

  function synthTpSl(acc) {
    const out = [];
    for (const p of acc.positions.values()) {
      const side = p.qty > 0 ? 'sell' : 'buy';
      const base = { accountId: acc.id, market: p.market, side, size: Math.abs(p.qty), filled: 0, price: null, tif: 'gtc', reduceOnly: true, wholePosition: true, status: 'open', createdAt: p.tpslAt || p.openedAt, updatedAt: p.tpslAt || p.openedAt };
      if (p.tp) out.push({ ...base, id: 'tp:' + p.market, type: 'take-profit', triggerPrice: p.tp });
      if (p.sl) out.push({ ...base, id: 'sl:' + p.market, type: 'stop-loss', triggerPrice: p.sl });
    }
    return out;
  }

  function archive(acc, o, status, reason) {
    o.status = status;
    o.reason = reason || '';
    o.updatedAt = now();
    acc.orders.delete(o.id);
    acc.history.unshift(publicOrder(o));
    if (acc.history.length > 500) acc.history.length = 500;
    emit({ type: 'order', accountId: acc.id, market: o.market, data: publicOrder(o), time: now() });
  }

  /* Walks the book for a taker order. Returns { qty, avg, notional } (qty may be less than asked). */
  function walk(market, side, qty, limit) {
    const b = feed.rawBook(market);
    const levels = side === 'buy' ? b.asks : b.bids;
    const mid = (b.asks[0][0] + b.bids[0][0]) / 2;
    let rem = qty;
    let notional = 0;
    for (const [p, s] of levels) {
      if (rem <= 0) break;
      if (limit != null && (side === 'buy' ? p > limit : p < limit)) break;
      if (Math.abs(p - mid) / mid > MAX_SLIPPAGE) break;
      const take = Math.min(rem, s);
      notional += take * p;
      rem -= take;
    }
    const got = qty - rem;
    return { qty: got, avg: got > 0 ? notional / got : 0, notional };
  }

  function applyFill(acc, market, side, qty, price, liquidity, orderId, kind) {
    const m = feed.market(market);
    const st = settingsOf(acc, market);
    const fee = qty * price * (liquidity === 'maker' ? m.makerFee : m.takerFee);
    const dir = side === 'buy' ? 1 : -1;
    let p = acc.positions.get(market);
    let realized = 0;
    let closing = null;
    const direction = !p || Math.sign(p.qty) === dir ? (dir > 0 ? 'Open Long' : 'Open Short') : (p.qty > 0 ? 'Close Long' : 'Close Short');
    if (!p) {
      p = { market, qty: dir * qty, entry: price, leverage: st.leverage, marginMode: st.marginMode, isoMargin: qty * price / st.leverage, tp: null, sl: null, fundingPaid: 0, openedAt: now() };
      acc.positions.set(market, p);
    } else if (Math.sign(p.qty) === dir) {
      const s = Math.abs(p.qty);
      p.entry = (s * p.entry + qty * price) / (s + qty);
      p.qty += dir * qty;
      p.isoMargin += qty * price / p.leverage;
    } else {
      const s = Math.abs(p.qty);
      const close = Math.min(qty, s);
      realized = close * (price - p.entry) * Math.sign(p.qty);
      closing = { entryPrice: roundTo(p.entry, m.tick / 100), closedSize: roundTo(close, m.sizeStep), leverage: p.leverage };
      p.isoMargin *= 1 - close / s;
      p.qty += dir * close;
      const rest = roundTo(qty - close, m.sizeStep);
      if (Math.abs(p.qty) < m.sizeStep / 2) {
        acc.positions.delete(market);
        if (rest > 0) acc.positions.set(market, { market, qty: dir * rest, entry: price, leverage: st.leverage, marginMode: st.marginMode, isoMargin: rest * price / st.leverage, tp: null, sl: null, fundingPaid: 0, openedAt: now() });
      }
    }
    acc.balance += realized - fee;
    const fill = { id: 'F' + fillSeq++, orderId, accountId: acc.id, market, side, price: roundTo(price, m.tick / 100), size: roundTo(qty, m.sizeStep), fee, liquidity, realizedPnl: realized, direction, kind: kind || 'order', ...closing, time: now() };
    acc.fills.unshift(fill);
    if (acc.fills.length > 1000) acc.fills.length = 1000;
    emit({ type: 'fill', accountId: acc.id, market, data: fill, time: now() });
    return fill;
  }

  /* Taker execution of qty (already validated). Returns fills (0 or 1, aggregated per execution). */
  function take(acc, o, qty, limit, kind) {
    const w = walk(o.market, o.side, qty, limit);
    if (w.qty <= 0) return [];
    const f = applyFill(acc, o.market, o.side, w.qty, w.avg, 'taker', o.id, kind);
    o.avgFillPrice = o.filled ? (o.avgFillPrice * o.filled + w.avg * w.qty) / (o.filled + w.qty) : w.avg;
    o.filled = roundTo(o.filled + w.qty, feed.market(o.market).sizeStep);
    return [f];
  }

  /* How much of an order reduces the current position, and how much increases exposure. */
  function split(acc, market, side, qty) {
    const p = acc.positions.get(market);
    const dir = side === 'buy' ? 1 : -1;
    if (!p || Math.sign(p.qty) === dir) return { reduce: 0, increase: qty, pos: p };
    const s = Math.abs(p.qty);
    return { reduce: Math.min(qty, s), increase: Math.max(0, qty - s), pos: p };
  }

  function accountGate(acc, reduceOnlyOk) {
    if (acc.status === 'breached' || acc.status === 'passed') return refuse(ERR.ACCOUNT_READ_ONLY, acc.status === 'breached' ? 'This account was breached and is read only.' : 'This account passed and is read only. Your next phase opens from your dashboard.');
    if (acc.status === 'halted') return refuse(ERR.ACCOUNT_HALTED, acc.haltedUntil ? 'Daily Loss limit reached: trading stops until 00:00 UTC.' : 'Trading on this account is paused. ' + (acc.statusReason || ''));
    if ((acc.status === 'close-only' || acc.status === 'payout-review') && !reduceOnlyOk) return refuse(ERR.CLOSE_ONLY, acc.status === 'payout-review' ? 'A payout is being reviewed: you can close positions but not open new ones.' : 'This account is close only: you can close positions but not open new ones.');
    return null;
  }

  function placeOrder(req) {
    const acc = accounts.get(req.accountId);
    if (!acc) return refuse(ERR.UNKNOWN_ACCOUNT, 'Account not found.');
    const m = feed.market(req.market);
    if (!m) return refuse(ERR.UNKNOWN_MARKET, 'Market not found.');
    const type = req.type || 'market';
    if (!['market', 'limit', 'stop-market', 'stop-limit'].includes(type)) return refuse(ERR.NOT_SUPPORTED, 'That order type is not supported.');
    if (req.side !== 'buy' && req.side !== 'sell') return refuse(ERR.BAD_PRICE, 'Choose Buy or Sell.');
    if (m.status === 'halted') return refuse(ERR.MARKET_HALTED, m.name + ' is paused. You can place orders again when it reopens.');
    let qty = roundTo(Number(req.size), m.sizeStep);
    if (!(qty >= m.sizeStep)) return refuse(ERR.MIN_SIZE, 'Enter a size of at least ' + m.sizeStep + ' ' + m.base + '.');
    const mark = feed.mark(m.id);
    const tif = req.tif || 'gtc';
    const price = req.price != null && req.price !== '' ? roundTo(Number(req.price), m.tick) : null;
    const trig = req.triggerPrice != null && req.triggerPrice !== '' ? roundTo(Number(req.triggerPrice), m.tick) : null;
    if ((type === 'limit' || type === 'stop-limit') && !(price > 0)) return refuse(ERR.BAD_PRICE, 'Enter a limit price.');
    if (type.startsWith('stop')) {
      if (!(trig > 0)) return refuse(ERR.BAD_TRIGGER, 'Enter a trigger price.');
      if (req.side === 'buy' ? trig <= mark : trig >= mark) return refuse(ERR.BAD_TRIGGER, 'A ' + (req.side === 'buy' ? 'buy stop must be above' : 'sell stop must be below') + ' the mark price (' + mark + ').');
    }
    const sp = split(acc, m.id, req.side, qty);
    if (req.reduceOnly) {
      if (!sp.pos || sp.reduce === 0) return refuse(ERR.REDUCE_ONLY, 'Reduce Only needs an open position on the other side.');
      qty = roundTo(Math.min(qty, Math.abs(sp.pos.qty)), m.sizeStep);
    }
    const gate = accountGate(acc, req.reduceOnly || (sp.increase === 0 && sp.reduce > 0));
    if (gate) return gate;
    if (m.status === 'close-only' && !(req.reduceOnly || sp.increase === 0)) return refuse(ERR.CLOSE_ONLY, m.name + ' is close only for now.');
    const st = settingsOf(acc, m.id);
    if (req.leverage != null || req.marginMode) {
      const r = setLeverage({ accountId: acc.id, market: m.id, leverage: req.leverage != null ? req.leverage : st.leverage, marginMode: req.marginMode || st.marginMode });
      if (!r.ok) return r;
    }
    const ref = price || trig || mark;
    if (req.tp != null || req.sl != null) {
      const isBuy = req.side === 'buy';
      if (req.tp != null && (isBuy ? req.tp <= ref : req.tp >= ref)) return refuse(ERR.BAD_TPSL, 'Take Profit must be ' + (isBuy ? 'above' : 'below') + ' the entry price.');
      if (req.sl != null && (isBuy ? req.sl >= ref : req.sl <= ref)) return refuse(ERR.BAD_TPSL, 'Stop Loss must be ' + (isBuy ? 'below' : 'above') + ' the entry price.');
    }
    if (!req.reduceOnly && sp.increase > 0 && qty * ref < m.minNotional) return refuse(ERR.MIN_NOTIONAL, 'The order must be worth at least ' + usd(m.minNotional, { d: 0 }) + '.');
    if (sp.increase > 0) {
      const v = values(acc);
      const need = sp.increase * ref / st.leverage + qty * ref * m.takerFee;
      if (need > v.available + 1e-9) return refuse(ERR.INSUFFICIENT_MARGIN, 'Not enough margin: this order needs ' + usd(need) + ' and ' + usd(v.available) + ' is available.');
    }
    const b = feed.rawBook(m.id);
    const crosses = price != null && (req.side === 'buy' ? price >= b.asks[0][0] : price <= b.bids[0][0]);
    if (type === 'limit' && tif === 'post-only' && crosses) return refuse(ERR.POST_ONLY_WOULD_TAKE, 'Post Only: this price would fill at once, so the order was not placed.');

    const o = {
      id: 'O' + orderSeq++, clientId: req.clientId || null, accountId: acc.id, market: m.id, side: req.side, type, size: qty, filled: 0,
      price, triggerPrice: trig, tif, reduceOnly: !!req.reduceOnly, tp: req.tp != null ? roundTo(req.tp, m.tick) : null, sl: req.sl != null ? roundTo(req.sl, m.tick) : null,
      status: 'open', triggered: false, reason: '', avgFillPrice: null, createdAt: now(), updatedAt: now()
    };
    let fills = [];
    if (type === 'market') {
      fills = take(acc, o, qty, null, 'order');
      if (!fills.length) return refuse(ERR.NO_LIQUIDITY, 'There is not enough in the order book to fill this right now.');
      afterFill(acc, o);
      archive(acc, o, o.filled < o.size ? 'partially-filled' : 'filled', o.filled < o.size ? 'The rest was over the 5% price limit and was cancelled.' : '');
      return { ok: true, order: publicOrder(o), fills };
    }
    if (type === 'limit' && crosses) fills = take(acc, o, qty, price, 'order');
    if (fills.length) afterFill(acc, o);
    if (o.filled >= o.size) {
      archive(acc, o, 'filled');
      return { ok: true, order: publicOrder(o), fills };
    }
    if (type === 'limit' && tif === 'ioc') {
      archive(acc, o, o.filled ? 'partially-filled' : 'cancelled', 'Immediate Or Cancel: nothing more to fill at your price.');
      return { ok: true, order: publicOrder(o), fills };
    }
    acc.orders.set(o.id, o);
    emit({ type: 'order', accountId: acc.id, market: m.id, data: publicOrder(o), time: now() });
    return { ok: true, order: publicOrder(o), fills };
  }

  /* After a fill: TP / SL given with the order become the position's TP / SL. */
  function afterFill(acc, o) {
    const p = acc.positions.get(o.market);
    if (!p) return;
    if (o.tp != null) { p.tp = o.tp; p.tpslAt = now(); }
    if (o.sl != null) { p.sl = o.sl; p.tpslAt = now(); }
  }

  function cancelOrder({ accountId, orderId }) {
    const acc = accounts.get(accountId);
    if (!acc) return refuse(ERR.UNKNOWN_ACCOUNT, 'Account not found.');
    if (/^(tp|sl):/.test(orderId)) {
      const [kind, market] = orderId.split(':');
      const p = acc.positions.get(market);
      if (!p || !p[kind]) return refuse(ERR.UNKNOWN_ORDER, 'That order is no longer open.');
      p[kind] = null;
      emit({ type: 'order', accountId, market, data: { id: orderId, status: 'cancelled' }, time: now() });
      return { ok: true };
    }
    const o = acc.orders.get(orderId);
    if (!o) return refuse(ERR.UNKNOWN_ORDER, 'That order is no longer open.');
    archive(acc, o, 'cancelled', 'Cancelled by you.');
    return { ok: true, order: publicOrder(o) };
  }

  function cancelAll({ accountId, market }) {
    const acc = accounts.get(accountId);
    if (!acc) return refuse(ERR.UNKNOWN_ACCOUNT, 'Account not found.');
    let n = 0;
    for (const o of [...acc.orders.values()]) if (!market || o.market === market) { archive(acc, o, 'cancelled', 'Cancelled by you.'); n++; }
    for (const p of acc.positions.values()) if (!market || p.market === market) { if (p.tp || p.sl) n++; p.tp = null; p.sl = null; }
    return { ok: true, cancelled: n };
  }

  function modifyOrder({ accountId, orderId, size, price, triggerPrice }) {
    const acc = accounts.get(accountId);
    if (!acc) return refuse(ERR.UNKNOWN_ACCOUNT, 'Account not found.');
    if (/^(tp|sl):/.test(orderId)) {
      const [kind, market] = orderId.split(':');
      return setPositionTpSl({ accountId, market, [kind]: triggerPrice });
    }
    const o = acc.orders.get(orderId);
    if (!o) return refuse(ERR.UNKNOWN_ORDER, 'That order is no longer open.');
    const req = { accountId, market: o.market, side: o.side, type: o.type, size: size != null ? size : o.size - o.filled, price: price != null ? price : o.price, triggerPrice: triggerPrice != null ? triggerPrice : o.triggerPrice, tif: o.tif, reduceOnly: o.reduceOnly, tp: o.tp, sl: o.sl };
    acc.orders.delete(o.id);
    const r = placeOrder(req);
    if (!r.ok) { acc.orders.set(o.id, o); return r; }
    o.status = 'replaced';
    o.reason = 'Changed: new order ' + r.order.id + '.';
    o.updatedAt = now();
    acc.history.unshift(publicOrder(o));
    return r;
  }

  function closePosition({ accountId, market, size, type = 'market', price }) {
    const acc = accounts.get(accountId);
    if (!acc) return refuse(ERR.UNKNOWN_ACCOUNT, 'Account not found.');
    const p = acc.positions.get(market);
    if (!p) return refuse(ERR.REDUCE_ONLY, 'There is no open position on this market.');
    const s = Math.abs(p.qty);
    return placeOrder({ accountId, market, side: p.qty > 0 ? 'sell' : 'buy', type, size: size ? Math.min(size, s) : s, price, reduceOnly: true });
  }

  function closeAll({ accountId }) {
    const acc = accounts.get(accountId);
    if (!acc) return refuse(ERR.UNKNOWN_ACCOUNT, 'Account not found.');
    const results = [...acc.positions.keys()].map((market) => closePosition({ accountId, market }));
    return { ok: results.every((r) => r.ok), results };
  }

  function getLeverage({ accountId, market }) {
    const acc = accounts.get(accountId);
    if (!acc || !feed.market(market)) return null;
    const st = settingsOf(acc, market);
    return { leverage: st.leverage, marginMode: st.marginMode, max: Math.min(feed.market(market).maxLeverage, acc.leverageCap) };
  }

  function setLeverage({ accountId, market, leverage, marginMode }) {
    const acc = accounts.get(accountId);
    if (!acc) return refuse(ERR.UNKNOWN_ACCOUNT, 'Account not found.');
    const m = feed.market(market);
    if (!m) return refuse(ERR.UNKNOWN_MARKET, 'Market not found.');
    const max = Math.min(m.maxLeverage, acc.leverageCap);
    const lev = Math.round(Number(leverage));
    if (!(lev >= 1)) return refuse(ERR.LEVERAGE_TOO_HIGH, 'Leverage must be at least 1x.');
    if (lev > max) return refuse(ERR.LEVERAGE_TOO_HIGH, 'The most leverage on ' + m.id + ' is ' + max + 'x.');
    const st = settingsOf(acc, market);
    const p = acc.positions.get(market);
    if (marginMode && marginMode !== st.marginMode && p) return refuse(ERR.NOT_SUPPORTED, 'Close your ' + m.id + ' position before switching between Cross and Isolated.');
    if (p && lev < p.leverage) {
      const v = values(acc);
      const extra = Math.abs(p.qty) * feed.mark(market) * (1 / lev - 1 / p.leverage);
      if (extra > v.available) return refuse(ERR.INSUFFICIENT_MARGIN, 'Not enough margin to lower leverage on this position.');
    }
    st.leverage = lev;
    if (marginMode) st.marginMode = marginMode;
    if (p) {
      if (p.marginMode === 'isolated') p.isoMargin = Math.abs(p.qty) * p.entry / lev;
      p.leverage = lev;
    }
    return { ok: true, leverage: lev, marginMode: st.marginMode };
  }

  function setPositionTpSl({ accountId, market, tp, sl }) {
    const acc = accounts.get(accountId);
    if (!acc) return refuse(ERR.UNKNOWN_ACCOUNT, 'Account not found.');
    const p = acc.positions.get(market);
    if (!p) return refuse(ERR.REDUCE_ONLY, 'There is no open position on this market.');
    const g = accountGate(acc, true);
    if (g) return g;
    const m = feed.market(market);
    const mark = feed.mark(market);
    const long = p.qty > 0;
    if (tp != null && tp !== '' && (long ? tp <= mark : tp >= mark)) return refuse(ERR.BAD_TPSL, 'Take Profit must be ' + (long ? 'above' : 'below') + ' the mark price.');
    if (sl != null && sl !== '' && (long ? sl >= mark : sl <= mark)) return refuse(ERR.BAD_TPSL, 'Stop Loss must be ' + (long ? 'below' : 'above') + ' the mark price.');
    if (tp !== undefined) p.tp = tp ? roundTo(tp, m.tick) : null;
    if (sl !== undefined) p.sl = sl ? roundTo(sl, m.tick) : null;
    p.tpslAt = now();
    return { ok: true };
  }

  function resetPractice({ accountId }) {
    const acc = accounts.get(accountId);
    if (!acc) return refuse(ERR.UNKNOWN_ACCOUNT, 'Account not found.');
    if (acc.kind !== 'practice') return refuse(ERR.NOT_SUPPORTED, 'Only a Practice account can be reset here.');
    acc.orders.clear();
    acc.positions.clear();
    /* the history goes with the balance, so the two never disagree */
    acc.history = [];
    acc.fills = [];
    acc.funding = [];
    acc.tradingDays = 0;
    acc.peakBalance = acc.startBalance;
    acc.balance = acc.startBalance;
    acc.dayStartEquity = acc.startBalance;
    acc.status = 'active';
    emit({ type: 'notice', accountId, message: 'Practice account reset to ' + acc.startBalance.toLocaleString('en-US') + ' USD.', time: now() });
    return { ok: true };
  }

  /* ---------- per tick ---------- */
  function closeAllAtMarket(acc, kind) {
    for (const o of [...acc.orders.values()]) archive(acc, o, 'cancelled', kind === 'breach' ? 'Account breached.' : 'Liquidated.');
    for (const p of [...acc.positions.values()]) {
      const o = { id: 'O' + orderSeq++, market: p.market, side: p.qty > 0 ? 'sell' : 'buy', filled: 0, avgFillPrice: null };
      const w = walk(p.market, o.side, Math.abs(p.qty), null);
      const px = w.qty >= Math.abs(p.qty) ? w.avg : feed.mark(p.market);
      applyFill(acc, p.market, o.side, Math.abs(p.qty), px, 'taker', o.id, kind);
    }
  }

  function breach(acc, which, v, floor) {
    closeAllAtMarket(acc, 'breach');
    acc.status = 'breached';
    const when = new Date(now()).toISOString().slice(0, 16).replace('T', ' ');
    acc.statusReason = which + ' reached at ' + when + ' UTC: equity fell to $' + v.equity.toFixed(2) + ' (floor $' + floor.toFixed(2) + ').';
    emit({ type: 'rule', level: 'breach', accountId: acc.id, message: which + ' reached. This account is now breached and read only.', data: { rule: which, equity: v.equity, floor }, time: now() });
  }

  /* Programmes with a soft daily limit: close everything and stop trading until 00:00 UTC (the live default is a breach). */
  function pauseForDay(acc, v, floor) {
    closeAllAtMarket(acc, 'breach');
    acc.status = 'halted';
    acc.haltedUntil = utcMidnightAfter(now());
    acc.statusReason = 'Daily Loss limit reached: equity fell to $' + v.equity.toFixed(2) + ' (floor $' + floor.toFixed(2) + '). Trading stops until 00:00 UTC.';
    emit({ type: 'rule', level: 'pause', accountId: acc.id, message: 'Daily Loss limit reached. Trading stops until 00:00 UTC.', time: now() });
  }

  function step() {
    for (const acc of accounts.values()) {
      if (acc.status === 'breached' || acc.status === 'passed') continue;
      for (const o of [...acc.orders.values()]) {
        if (feed.market(o.market).status === 'halted') continue;
        const mark = feed.mark(o.market);
        const b = feed.rawBook(o.market);
        if (o.type.startsWith('stop') && !o.triggered) {
          const hit = o.side === 'buy' ? mark >= o.triggerPrice : mark <= o.triggerPrice;
          if (!hit) continue;
          o.triggered = true;
          o.updatedAt = now();
          /* a stop limit that is marketable the moment it triggers takes liquidity; what is left waits as maker */
          const marketable = o.type === 'stop-limit' && (o.side === 'buy' ? b.asks[0][0] <= o.price : b.bids[0][0] >= o.price);
          if (o.type === 'stop-market' || marketable) {
            if (o.reduceOnly) {
              const sp = split(acc, o.market, o.side, o.size);
              if (!sp.reduce) { archive(acc, o, 'cancelled', 'Reduce Only: no position left to reduce.'); continue; }
              o.size = sp.reduce;
            }
            const f = take(acc, o, o.size - o.filled, marketable ? o.price : null, 'order');
            if (f.length) afterFill(acc, o);
            if (marketable && o.filled < o.size) {
              if (o.filled) o.status = 'partially-filled';
              emit({ type: 'order', accountId: acc.id, market: o.market, data: publicOrder(o), time: now() });
              continue;
            }
            archive(acc, o, o.filled >= o.size ? 'filled' : o.filled ? 'partially-filled' : 'cancelled', o.filled ? '' : 'Nothing to fill when it triggered.');
            continue;
          }
        }
        if (o.type === 'limit' || (o.type === 'stop-limit' && o.triggered)) {
          const fillable = o.side === 'buy' ? b.asks[0][0] <= o.price : b.bids[0][0] >= o.price;
          if (!fillable) continue;
          const m = feed.market(o.market);
          const best = o.side === 'buy' ? b.asks[0][1] : b.bids[0][1];
          let q = roundTo(Math.min(o.size - o.filled, Math.max(m.sizeStep, best * 0.6)), m.sizeStep);
          if (o.reduceOnly) {
            const sp = split(acc, o.market, o.side, q);
            if (!sp.reduce) { archive(acc, o, 'cancelled', 'Reduce Only: no position left to reduce.'); continue; }
            q = sp.reduce;
          }
          applyFill(acc, o.market, o.side, q, o.price, 'maker', o.id, 'order');
          o.avgFillPrice = o.filled ? (o.avgFillPrice * o.filled + o.price * q) / (o.filled + q) : o.price;
          o.filled = roundTo(o.filled + q, m.sizeStep);
          o.updatedAt = now();
          afterFill(acc, o);
          if (o.filled >= o.size) archive(acc, o, 'filled');
          else { o.status = 'partially-filled'; emit({ type: 'order', accountId: acc.id, market: o.market, data: publicOrder(o), time: now() }); }
        }
      }
      for (const p of [...acc.positions.values()]) {
        if (feed.market(p.market).status === 'halted') continue;
        const mark = feed.mark(p.market);
        const long = p.qty > 0;
        const tpHit = p.tp && (long ? mark >= p.tp : mark <= p.tp);
        const slHit = p.sl && (long ? mark <= p.sl : mark >= p.sl);
        if (!tpHit && !slHit) continue;
        const kind = tpHit ? 'take-profit' : 'stop-loss';
        const o = { id: 'O' + orderSeq++, accountId: acc.id, market: p.market, side: long ? 'sell' : 'buy', type: kind, size: Math.abs(p.qty), filled: 0, price: null, triggerPrice: tpHit ? p.tp : p.sl, tif: 'gtc', reduceOnly: true, status: 'open', triggered: true, avgFillPrice: null, createdAt: p.tpslAt || p.openedAt, updatedAt: now() };
        take(acc, o, o.size, null, kind);
        archive(acc, o, 'filled');
      }
      let v = values(acc);
      if (acc.positions.size && v.equity <= v.maint) {
        const eq = v.equity;
        closeAllAtMarket(acc, 'liquidation');
        emit({ type: 'liquidation', accountId: acc.id, message: 'Positions liquidated: equity $' + eq.toFixed(2) + ' fell below maintenance margin.', time: now() });
        v = values(acc);
      }
      for (const p of [...acc.positions.values()]) {
        if (p.marginMode !== 'isolated') continue;
        const mark = feed.mark(p.market);
        const m = feed.market(p.market);
        if (p.isoMargin + p.qty * (mark - p.entry) <= Math.abs(p.qty) * mark * m.maintenanceRate) {
          const side = p.qty > 0 ? 'sell' : 'buy';
          applyFill(acc, p.market, side, Math.abs(p.qty), mark, 'taker', 'O' + orderSeq++, 'liquidation');
          emit({ type: 'liquidation', accountId: acc.id, market: p.market, message: p.market + ' isolated position liquidated.', time: now() });
        }
      }
      if (!acc.rules) continue;
      v = values(acc);
      const r = acc.rules;
      const dFloor = acc.dayStartEquity - r.dailyLoss;
      if (acc.balance > acc.peakBalance) acc.peakBalance = acc.balance;
      const mFloor = maxFloor(acc);
      if (v.equity <= mFloor) { breach(acc, 'Max Loss', v, mFloor); continue; }
      if (v.equity <= dFloor && acc.status !== 'halted') {
        if (acc.dailyLossAction === 'pause') { pauseForDay(acc, v, dFloor); continue; }
        breach(acc, 'Daily Loss', v, dFloor);
        continue;
      }
      const used = (acc.dayStartEquity - v.equity) / r.dailyLoss;
      if (used >= WARN_AT && !acc.warned) {
        acc.warned = true;
        emit({ type: 'rule', level: 'warn', accountId: acc.id, message: 'Daily Loss ' + Math.round(used * 100) + '% used. $' + (v.equity - dFloor).toFixed(2) + ' left today.', time: now() });
      }
      if (r.profitTarget && acc.status === 'active' && !acc.positions.size && acc.balance >= acc.startBalance + r.profitTarget) {
        for (const o of [...acc.orders.values()]) archive(acc, o, 'cancelled', 'Account passed.');
        acc.status = 'passed';
        acc.statusReason = 'Profit Target reached with a closed balance of $' + acc.balance.toFixed(2) + '.';
        emit({ type: 'rule', level: 'pass', accountId: acc.id, message: 'Profit Target reached. This phase is passed.', time: now() });
      }
    }
  }

  function applyFunding() {
    for (const acc of accounts.values()) {
      if (acc.status === 'breached' || acc.status === 'passed') continue;
      for (const p of acc.positions.values()) {
        const t = feed.ticker(p.market);
        const pay = -p.qty * t.mark * t.funding;
        acc.balance += pay;
        p.fundingPaid += pay;
        const rec = { id: 'U' + fundSeq++, accountId: acc.id, market: p.market, rate: t.funding, positionSize: Math.abs(p.qty), side: p.qty > 0 ? 'long' : 'short', payment: pay, time: now() };
        acc.funding.unshift(rec);
        emit({ type: 'funding', accountId: acc.id, market: p.market, data: rec, time: now() });
      }
    }
  }

  function dayRoll() {
    for (const acc of accounts.values()) {
      if (acc.status === 'halted' && acc.haltedUntil && acc.haltedUntil <= now()) {
        acc.status = 'active';
        acc.haltedUntil = null;
        acc.statusReason = '';
      }
      if (acc.status === 'active' && acc.fills.some((f) => f.time >= now() - 86400e3)) acc.tradingDays++;
      /* the day's start: the higher of balance and equity at 00:00 UTC, as live */
      acc.dayStartEquity = Math.max(acc.balance, values(acc).equity);
      acc.warned = false;
    }
  }

  /* Seeds an open position directly (used by the mock's sample accounts). */
  function seedPosition(accountId, market, side, size, entry, opts = {}) {
    const acc = accounts.get(accountId);
    const st = settingsOf(acc, market);
    if (opts.leverage) st.leverage = opts.leverage;
    if (opts.marginMode) st.marginMode = opts.marginMode;
    const dir = side === 'long' ? 1 : -1;
    acc.positions.set(market, { market, qty: dir * size, entry, leverage: st.leverage, marginMode: st.marginMode, isoMargin: size * entry / st.leverage, tp: opts.tp || null, sl: opts.sl || null, fundingPaid: opts.fundingPaid || 0, openedAt: opts.openedAt || now() });
  }

  /* list: { time, order?, fill? (belongs to the order), funding? }. Ids are given in time order; lists stay newest first. */
  function seedHistory(accountId, list) {
    const acc = accounts.get(accountId);
    for (const x of list.slice().sort((a, b) => a.time - b.time)) {
      let orderId = null;
      if (x.order) {
        orderId = 'O' + orderSeq++;
        acc.history.unshift({ id: orderId, clientId: null, accountId, filled: x.order.size, price: null, triggerPrice: null, tif: 'gtc', reduceOnly: false, tp: null, sl: null, status: 'filled', triggered: false, reason: '', ...x.order });
      }
      if (x.fill) acc.fills.unshift({ id: 'F' + fillSeq++, orderId, accountId, liquidity: 'taker', kind: 'order', realizedPnl: 0, ...x.fill });
      if (x.funding) acc.funding.unshift({ id: 'U' + fundSeq++, accountId, ...x.funding });
    }
  }

  const get = (id) => accounts.get(id);
  return {
    addAccount, seedPosition, seedHistory, step, applyFunding, dayRoll,
    accounts: () => [...accounts.values()].map(publicAccount),
    account: (id) => (accounts.get(id) ? publicAccount(accounts.get(id)) : null),
    positions(id) {
      const acc = get(id);
      if (!acc) return [];
      const v = values(acc);
      return [...acc.positions.values()].map((p) => publicPosition(acc, p, v));
    },
    openOrders: (id) => (get(id) ? [...get(id).orders.values()].map(publicOrder).concat(synthTpSl(get(id))).sort((a, b) => b.createdAt - a.createdAt) : []),
    orderHistory: (id, n = 200) => (get(id) ? get(id).history.slice(0, n) : []),
    fills: (id, n = 200) => (get(id) ? get(id).fills.slice(0, n) : []),
    fundingHistory: (id, n = 200) => (get(id) ? get(id).funding.slice(0, n) : []),
    hasActivity: (id) => !!(get(id) && (get(id).positions.size || get(id).orders.size)),
    raw: (id) => get(id),
    values: (id) => values(get(id)),
    clearHistory(id) {
      const acc = get(id);
      acc.history = [];
      acc.fills = [];
      acc.funding = [];
    },
    setStatus(id, status, reason) {
      const acc = get(id);
      if (!acc) return;
      acc.status = status;
      acc.statusReason = reason || '';
      emit({ type: 'status', accountId: id, message: 'Account status: ' + status, time: now() });
    },
    placeOrder, cancelOrder, cancelAll, modifyOrder, closePosition, closeAll, getLeverage, setLeverage, setPositionTpSl, resetPractice
  };
}
