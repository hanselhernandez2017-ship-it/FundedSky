/* Pure ticket sums (spec §6). They mirror the engine's own checks (mock/ledger.js) so the button and the preview agree with
   what the engine will answer. The engine stays the judge: anything it refuses is shown as it says it. */

import { roundTo } from '../engine/adapter.js';

export function floorStep(v, step) {
  if (!(v > 0) || !isFinite(v)) return 0;
  return roundTo(Math.floor(v / step + 1e-7) * step, step);
}

/* What the trader typed -> a number. "5,000" is five thousand; "0,5" (a decimal-comma keyboard) is a half. */
export function parseNum(s) {
  let t = String(s == null ? '' : s).replace(/[\s$]/g, '');
  if (!t) return null;
  if (t.indexOf('.') >= 0) t = t.replace(/,/g, '');
  else if (/^\d*,\d*$/.test(t) && (t.startsWith('0,') || t.startsWith(',') || t.split(',')[1].length !== 3)) t = t.replace(',', '.');
  else t = t.replace(/,/g, '');
  const n = Number(t);
  return isFinite(n) ? n : null;
}

/* "92462.5" -> "92,462.5": the digits stay as typed, only the whole part is grouped (a decimal comma becomes a point). */
export function grouped(s) {
  const n = parseNum(s);
  if (n == null) return String(s == null ? '' : s);
  let t = String(s).replace(/[\s$]/g, '');
  if (t.indexOf('.') < 0 && /^\d*,\d*$/.test(t) && (t.startsWith('0,') || t.startsWith(',') || t.split(',')[1].length !== 3)) t = t.replace(',', '.');
  else t = t.replace(/,/g, '');
  const dot = t.indexOf('.');
  const whole = dot < 0 ? t : t.slice(0, dot);
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (dot < 0 ? '' : t.slice(dot));
}

/* Walks one side of the book: average price for qty, and whether the shown depth covers it. */
export function walkBook(levels, qty) {
  let rem = qty;
  let notional = 0;
  for (const [p, s] of levels || []) {
    if (rem <= 0) break;
    const take = Math.min(rem, s);
    notional += take * p;
    rem -= take;
  }
  const got = qty - rem;
  return { avg: got > 0 ? notional / got : 0, full: rem <= qty * 1e-9 };
}

/* Max At Market: the most a market order fills now, by the engine's own rule (server/trade/engine.js maxAtMarket): the book's
   levels within `slip` (0.05 = 5%) of the middle price, after the size this trader took from that side in the last few seconds
   (`taken`), rounded down to the size step. The server checks the same on its own book and refuses a bigger opening order. */
export function depthAt(levels, mid, side, slip, taken, step) {
  if (!(mid > 0) || !(slip > 0)) return 0;
  const buy = side === 'buy';
  const bound = mid * (1 + (buy ? 1 : -1) * slip);
  let gone = taken > 0 ? taken : 0;
  let got = 0;
  for (const [p, s] of levels || []) {
    if (buy ? p > bound + 1e-12 : p < bound - 1e-12) break;
    let q = s;
    if (gone > 0) { const g = Math.min(gone, q); gone -= g; q -= g; }
    got += q;
  }
  return floorStep(got, step);
}

/* How much of the order reduces the open position and how much adds exposure. */
export function split(pos, side, qty) {
  const opposite = !!pos && (pos.side === 'long') !== (side === 'buy');
  if (!opposite) return { opposite: false, reduce: 0, increase: qty };
  return { opposite: true, reduce: Math.min(qty, pos.size), increase: Math.max(0, qty - pos.size) };
}

/* Largest size the available margin allows on this side. Closing the opposite position needs no margin. */
export function maxOpen({ available, lev, ref, fee, pos, side, step }) {
  if (!(ref > 0) || !lev) return 0;
  const held = pos && (pos.side === 'long') !== (side === 'buy') ? pos.size : 0;
  const q = (available + held * ref / lev) / (ref * (1 / lev + fee));
  return floorStep(Math.max(held, q), step);
}

/* Estimated liquidation price of the position this order would leave, the same formula as the engine. null = none. */
export function estLiq({ market, account, pos, side, qty, fill, lev, mode, feeRate }) {
  if (!account || !(qty > 0) || !(fill > 0)) return null;
  const dir = side === 'buy' ? 1 : -1;
  const held = pos ? (pos.side === 'long' ? pos.size : -pos.size) : 0;
  const marginMode = pos ? pos.marginMode : mode;
  let size;
  let entry;
  let long;
  let realized = 0;
  let iso;
  if (!held || Math.sign(held) === dir) {
    size = Math.abs(held) + qty;
    entry = (Math.abs(held) * (pos ? pos.entryPrice : 0) + qty * fill) / size;
    long = dir > 0;
    iso = (pos ? pos.margin : 0) + qty * fill / lev;
  } else {
    const close = Math.min(qty, Math.abs(held));
    realized = close * (fill - pos.entryPrice) * Math.sign(held);
    size = roundTo(Math.abs(Math.abs(held) - qty), market.sizeStep);
    if (!(size > 0)) return null;
    const flip = qty > Math.abs(held);
    entry = flip ? fill : pos.entryPrice;
    long = flip ? dir > 0 : held > 0;
    iso = flip ? size * fill / lev : pos.margin * size / Math.abs(held);
  }
  const mmr = market.maintenanceRate;
  const others = account.maintenanceMargin - (pos ? pos.maintenanceMargin : 0);
  const other = marginMode === 'isolated' ? iso : account.equity - (pos ? pos.unrealizedPnl : 0) - others - qty * fill * feeRate + realized;
  const lp = long ? (size * entry - other) / (size * (1 - mmr)) : (other + size * entry) / (size * (1 + mmr));
  return lp > 0 && isFinite(lp) ? roundTo(lp, market.tick) : null;
}

/* TP / SL: the second field is a magnitude in ROI % (on margin), Change % (of price) or PnL $.
   kind 'tp' gains, 'sl' loses; long flips the direction. */
export function pctToPrice({ unit, v, kind, long, ref, lev, qty }) {
  if (v == null || !(ref > 0)) return null;
  let move;
  if (unit === 'roi') move = ref * v / 100 / (lev || 1);
  else if (unit === 'chg') move = ref * v / 100;
  else { if (!(qty > 0)) return null; move = v / qty; }
  const up = (kind === 'tp') === long;
  return ref + (up ? move : -move);
}

/* The signed result at a TP / SL price: positive = a gain for this side. */
export function priceToPct({ unit, price, long, ref, lev, qty }) {
  if (!(price > 0) || !(ref > 0)) return null;
  const move = (price - ref) * (long ? 1 : -1);
  if (unit === 'roi') return move / ref * 100 * (lev || 1);
  if (unit === 'chg') return move / ref * 100;
  return qty > 0 ? move * qty : null;
}
