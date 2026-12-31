/* The one formatting module (spec §2.4). Negative numbers use the real minus sign (U+2212), like the rest of FundedSky.
   Prices use the market's priceDecimals (from its tick); sizes its sizeDecimals; USD 2 decimals; percent 2; funding 4.
   Compact money ($1.78B) only for volume and open interest. Every time shown is UTC, as the rules and their
   resets are. Countdowns: clock() "04:23" / "1:04:23" for candles and funding, countdown() "10h 54m" for rule resets. */

const MINUS = '\u2212';

/* The name a market is shown by: live ids are BTC-PERP or XYZ-NVDA-PERP and read BTC-USD / NVDA-USD, like the old platform and
   the preview's ids. Display only: the id itself goes to the engine, the router and the data attributes. */
export const pairName = (id) => String(id == null ? '' : id).replace(/^(?:[A-Z0-9]+-)?([A-Z0-9]+)-PERP$/, '$1-USD');
const nf = new Map();

function fmtFixed(v, d) {
  const key = d;
  if (!nf.has(key)) nf.set(key, new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
  return nf.get(key).format(Math.abs(v));
}

function isZeroAt(v, d) {
  return Math.abs(v) < 0.5 * Math.pow(10, -d);
}

/* 1234.5 -> "1,234.50"; sign: true adds "+" to positives. */
export function num(v, d = 2, sign = false) {
  if (v == null || !isFinite(v)) return '\u2013';
  const s = fmtFixed(v, d);
  if (isZeroAt(v, d)) return s;
  if (v < 0) return MINUS + s;
  return sign ? '+' + s : s;
}

/* Hide P&L Values (prefs.hidePnl, set by boot.js): usd() writes MASK for every amount, so balances, equity, P&L and rule room
   are hidden wherever they are drawn. Figures that belong to an order or the market (order value, fees, book sums) use
   orderUsd(), which is never masked. scrub() masks amounts inside a ready-made message (toasts, system notices). */
export const MASK = '\u2022\u2022\u2022\u2022';
let hidden = false;
export function setHidden(v) { hidden = !!v; }
export const isHidden = () => hidden;
export const scrub = (text) => (hidden ? String(text == null ? '' : text).replace(/[+\-\u2212]?\$\s?\d[\d,]*(\.\d+)?[KMBT]?/g, MASK) : text);
export const orderUsd = (v, o = {}) => usd(v, { ...o, show: true });

/* Money: "$1,234.50", "−$12.00", "+$3.10" with sign. */
export function usd(v, { sign = false, d = 2, show = false } = {}) {
  if (v == null || !isFinite(v)) return '\u2013';
  if (hidden && !show) return MASK;
  const s = '$' + fmtFixed(v, d);
  if (isZeroAt(v, d)) return s;
  if (v < 0) return MINUS + s;
  return sign ? '+' + s : s;
}

/* Fraction to percent: 0.0123 -> "+1.23%". */
export function pct(frac, { sign = true, d = 2 } = {}) {
  if (frac == null || !isFinite(frac)) return '\u2013';
  return num(frac * 100, d, sign) + '%';
}

export function price(v, market) {
  return num(v, market ? market.priceDecimals : 2);
}

export function size(v, market) {
  return num(v, market ? market.sizeDecimals : 4);
}

/* Funding rate per interval, 0.0000125 -> "0.0013%". */
export function funding(rate) {
  if (rate == null || !isFinite(rate)) return '\u2013';
  return num(rate * 100, 4, false) + '%';
}

/* 1.78e9 -> "$1.78B", 8.12e8 -> "$812M", 5.8e7 -> "$58M" (volume and open interest only). */
export function compactUsd(v) {
  if (v == null || !isFinite(v)) return '\u2013';
  const a = Math.abs(v);
  const [div, suf] = a >= 1e12 ? [1e12, 'T'] : a >= 1e9 ? [1e9, 'B'] : a >= 1e6 ? [1e6, 'M'] : a >= 1e3 ? [1e3, 'K'] : [1, ''];
  const x = a / div;
  return (v < 0 ? MINUS : '') + '$' + x.toFixed(div === 1 || x >= 10 ? 0 : 2) + suf;
}

/* ms -> "14:05:09" (UTC). */
export function timeUtc(ms) {
  const d = new Date(ms);
  return [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()].map((x) => String(x).padStart(2, '0')).join(':');
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/* ms -> "Dec 26, 14:05:09" (UTC). */
export function dateTimeUtc(ms) {
  const d = new Date(ms);
  return MON[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + timeUtc(ms);
}

/* ms -> "14:05:09" (local time, for the trades tape). */
export function time(ms) {
  const d = new Date(ms);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((x) => String(x).padStart(2, '0')).join(':');
}

/* ms -> "Dec 26 04:21:40" (local time, for tables; show the UTC time in a title tooltip). */
export function dateTime(ms) {
  const d = new Date(ms);
  return MON[d.getMonth()] + ' ' + String(d.getDate()).padStart(2, '0') + ' ' + time(ms);
}

/* ms -> "10h 54m" / "4m 09s" / "12s" (rule resets, written out). */
export function countdown(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  if (hh) return hh + 'h ' + String(mm).padStart(2, '0') + 'm';
  if (mm) return mm + 'm ' + String(ss).padStart(2, '0') + 's';
  return ss + 's';
}

/* ms -> "04:23" under an hour, "1:04:23" under a day (candle close and funding countdowns). */
export function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? h + ':' + mm + ':' + ss : mm + ':' + ss;
}

/* The whole percent shown for a rule or the Profit Target, rounded DOWN, so no screen shows a target or a limit as
   reached before it is. 0.2465 -> 24. Every screen uses this one. */
export function usedPct(frac) {
  return Math.floor(Math.max(0, frac || 0) * 100 + 1e-6);
}

/* The whole percent shown for loss used, rounded UP so it is never understated: 0.029 -> 3. It reads 100 only once the
   limit is reached. */
export function lossPct(frac) {
  const p = Math.max(0, Math.ceil((frac || 0) * 100 - 1e-6));
  return frac < 1 - 1e-9 ? Math.min(99, p) : p;
}

/* "up" / "dn" / "" class for a signed value. */
export function tone(v) {
  if (!v || !isFinite(v)) return '';
  return v > 0 ? 'up' : 'dn';
}

/* Words for account status and kinds, Title Case for labels. */
/* an engine account not open yet (Account.opening): the dashboard's words (server/pte/live.js OPENING_TEXT) */
export const OPENING_NAME = { opening: 'Opening', setup: 'Setup Problem' };
export const openingName = (a) => (a && a.opening ? OPENING_NAME[a.opening] || 'Opening' : '');
export const STATUS_LABEL = { active: 'Active', halted: 'Halted', paused: 'Paused', 'close-only': 'Close Only', 'payout-review': 'Payout Review', breached: 'Breached', passed: 'Passed' };
export const STATUS_TONE = { active: 'ok', halted: 'wa', paused: 'wa', 'close-only': '', 'payout-review': '', breached: 'no', passed: 'sk' };
export const KIND_LABEL = { practice: 'Practice', evaluation: 'Evaluation', funded: 'Funded' };
export const TYPE_LABEL = { market: 'Market', limit: 'Limit', chase: 'Chase', 'stop-market': 'Stop Market', 'stop-limit': 'Stop Limit', 'take-profit': 'Take Profit', 'stop-loss': 'Stop Loss', liquidation: 'Liquidation' };

/* "Bought 158.294 of 559.247 SKHX at 874.57. The rest was not filled (not enough liquidity within 5%)." The percent is the
   server's (server/trade/engine.js: "...the rest was cancelled (not enough liquidity within 5%...)"). */
export function partlyText(o, m) {
  const head = (o.side === 'buy' ? 'Bought ' : 'Sold ') + size(o.filled, m) + ' of ' + size(o.size, m) + ' ' + (m ? m.base : '')
    + (o.avgFillPrice ? ' at ' + price(o.avgFillPrice, m) : '') + '. ';
  /* a limit whose rest still waits in the book */
  if (o.status === 'partially-filled' || o.status === 'open') return head + 'The rest is still working as a limit order' + (o.price ? ' at ' + price(o.price, m) : '') + '.';
  const why = (/not enough liquidity within [\d.]+%/.exec(o.reason || '') || [])[0] || 'not enough liquidity within 5%';
  return head + 'The rest was not filled (' + why + ').';
}
