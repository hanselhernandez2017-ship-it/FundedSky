/* Sizing helpers shared by the ticket, the chart and the tables. Pure functions: no DOM, no engine calls.
   Account rules come from the engine (ENGINE.md, Account.rules). Practice accounts have rules: null.
   Costs follow the Risk review (/tmp/team/trade2/easy/risk-review.md): loss per unit at a stop counts the move to the stop,
   the stop's expected slippage, taker fees on entry and exit and 8 hours of funding the side pays.
   Never describe these figures as a guarantee: stops trigger on mark and fill from the book, so a gap can go past any buffer,
   and the loss room is for the current UTC day only. */

const MAJORS = ['BTC', 'ETH'];
const DEFAULT_FEE = 0.00045;
const OPENING = ['limit', 'stop-market', 'stop-limit'];

/* Round a size down to the market's step. */
export function floorStep(size, step) {
  if (!(size > 0) || !isFinite(size)) return 0;
  if (!(step > 0)) return size;
  const dec = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));
  return Number((Math.floor(size / step + 1e-9) * step).toFixed(Math.min(dec, 12)));
}

/* 1 for a buy / long, -1 for a sell / short. Without a side, a stop below the entry means a buy. */
function dirOf(side, entry, stop) {
  if (side === 'buy' || side === 'long') return 1;
  if (side === 'sell' || side === 'short') return -1;
  return entry >= stop ? 1 : -1;
}

/* Expected slippage when a stop fills, as a fraction of price: the spread, at least 0.05% on BTC and ETH and 0.15% elsewhere.
   market: a Market object or a market id; book (optional): the current Book. Judgement values, not measured. */
export function stopSlip(market, book) {
  const id = market && typeof market === 'object' ? market.base || market.id : String(market || '');
  const base = String(id).split('-')[0].toUpperCase();
  const floor = MAJORS.includes(base) ? 0.0005 : 0.0015;
  const spread = book && book.mid > 0 && book.spread > 0 ? book.spread / book.mid : 0;
  return Math.max(spread, floor);
}

/* Loss per unit of size if price goes from entry to stop, with slippage, fees and 8 hours of funding (fundingPerHour > 0 means
   longs pay). null when the stop is missing or on the wrong side for this side. */
export function unitLoss({ side, entry, stop, fee = 0, slip = 0, funding = 0 }) {
  if (!(entry > 0) || !(stop > 0)) return null;
  const dir = dirOf(side, entry, stop);
  if (!(dir * (entry - stop) > 0)) return null;
  const x = stop * (1 - dir * slip);
  const u = dir * (entry - x) + fee * (entry + x) + Math.max(0, dir * (funding || 0)) * 8 * entry;
  return u > 0 ? u : null;
}

/* Size that loses about riskUsd if price goes from entry to stop. fee, slip and funding are optional (0 when left out); with a
   side, a stop on the wrong side returns null. null when it can't be worked out. */
export function sizeForRisk({ riskUsd, entry, stop, step, side, fee = 0, slip = 0, funding = 0 }) {
  if (!(riskUsd > 0)) return null;
  const u = unitLoss({ side, entry, stop, fee, slip, funding });
  if (u == null) return null;
  return floorStep(riskUsd / u, step);
}

/* Dollars the trader can still lose today before the nearer of Daily Loss and Max Loss. null for practice accounts. */
export function lossRoom(account) {
  const r = account && account.rules;
  if (!r) return null;
  const left = [r.dailyLoss && r.dailyLoss.left, r.maxLoss && r.maxLoss.left].filter((v) => typeof v === 'number');
  return left.length ? Math.max(0, Math.min(...left)) : null;
}

/* Share of each loss limit still left: the smaller of Daily and Max (1 = untouched). null for practice accounts. */
export function roomShare(account) {
  const r = account && account.rules;
  if (!r) return null;
  const parts = [r.dailyLoss, r.maxLoss].filter((x) => x && x.limit > 0 && typeof x.left === 'number').map((x) => Math.max(0, x.left) / x.limit);
  return parts.length ? Math.min(...parts) : null;
}

/* The biggest size whose loss at this stop stays inside buffer x today's loss room, after what the other positions and
   resting opening orders could lose at their own stops. Returns
     { size, reason, why, room, budget, unit, other }
   size: a number (0 when there is no room) or null; reason: null | 'practice' | 'no-stop' | 'wrong-side' | 'other-no-stop' |
   'order-no-stop' | 'no-room' | 'below-min'; why: one plain sentence for the trader.
   Args: account, side ('buy'|'sell'), entry (expected fill), stop, step, market (Market: fee, minNotional, id), positions and
   orders (the account's, from the engine), buffer (0.9), fee, slip, funding (per hour), maxSize (margin / open-interest cap),
   book (for the spread). */
export function ruleSafeInfo({ account, side, entry, stop, step, market = null, positions = [], orders = [], buffer = 0.9, fee, slip, funding = 0, maxSize = null, book = null }) {
  const out = { size: null, reason: null, why: '', room: null, budget: null, unit: null, other: 0 };
  const room = lossRoom(account);
  if (room == null) return { ...out, reason: 'practice', why: 'Practice accounts have no loss limits.' };
  out.room = room;
  if (!(stop > 0) || !(entry > 0)) return { ...out, reason: 'no-stop', why: 'Set a stop loss to see Max Safe Size.' };
  const dir = dirOf(side, entry, stop);
  if (!(dir * (entry - stop) > 0)) return { ...out, reason: 'wrong-side', why: 'The stop loss is on the wrong side of the entry price.' };
  const mid = market ? market.id : null;
  const f = fee != null ? fee : market && market.takerFee != null ? market.takerFee : DEFAULT_FEE;
  const sl = slip != null ? slip : stopSlip(market, book);
  const x = stop * (1 - dir * sl);
  let other = 0;
  let opp = 0;
  for (const p of positions || []) {
    const dp = p.side === 'long' ? 1 : -1;
    if (mid && p.market === mid) {
      /* adding: the new stop replaces the position's stop, so the held size is measured at the new stop */
      if (dp === dir) other += Math.max(0, dir * (p.markPrice - x)) * p.size + p.size * x * f;
      else opp = p.size;
      continue;
    }
    if (p.sl == null) return { ...out, reason: 'other-no-stop', why: 'Your ' + p.market + ' position has no stop loss, so Max Safe Size can\u2019t be worked out.' };
    const sp = stopSlip(p.market);
    other += Math.max(0, dp * (p.markPrice - p.sl)) * p.size + p.size * p.sl * (f + sp);
  }
  for (const o of orders || []) {
    if (o.reduceOnly || !OPENING.includes(o.type) || !(o.status === 'open' || o.status === 'partially-filled')) continue;
    const rem = Math.max(0, o.size - (o.filled || 0));
    if (!rem) continue;
    if (o.sl == null) return { ...out, reason: 'order-no-stop', why: 'Your open ' + o.market + ' order has no stop loss, so Max Safe Size can\u2019t be worked out.' };
    const px = o.price || o.triggerPrice;
    other += rem * (Math.abs(px - o.sl) + f * (px + o.sl) + stopSlip(o.market) * o.sl);
  }
  const u = unitLoss({ side: dir > 0 ? 'buy' : 'sell', entry, stop, fee: f, slip: sl, funding });
  const budget = buffer * room - other;
  Object.assign(out, { budget, unit: u, other });
  /* an opposite position closes first: that part costs only its fee; the flipped part is sized against the budget */
  const closeFee = opp * entry * f;
  if (budget - closeFee <= 0 && !opp) return { ...out, size: 0, reason: 'no-room', why: 'No room left at this stop: your open positions and orders already use it.' };
  let size = opp + floorStep(Math.max(0, budget - closeFee) / u, step);
  size = floorStep(size, step);
  if (maxSize != null && maxSize >= 0) size = Math.min(size, maxSize);
  if (!opp && market && market.minNotional && size * entry < market.minNotional) return { ...out, size: 0, reason: 'below-min', why: 'At this stop the safe size is below the minimum order.' };
  return { ...out, size };
}

/* Just the size from ruleSafeInfo: a number, 0 when there is no room, or null when it can't be worked out. Same arguments;
   side is optional (inferred from the stop) so older callers keep working. */
export function ruleSafeSize(args) {
  return ruleSafeInfo(args).size;
}
