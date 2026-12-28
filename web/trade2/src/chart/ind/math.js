/* Indicator maths. PURE: no DOM, no chart library, no imports. Input is an array of bars { time (s, UTC), open, high, low,
   close, volume }, oldest first; output is plain number arrays of the same length (null = not enough bars yet). The renderer
   (chart/indicators.js) only draws these, so a move to the TradingView library keeps this file (as custom studies) and the
   tests in tools/qa/chart_indicators.test.js. Definitions follow TradingView's built-ins. */

export function source(bars, s) {
  return bars.map((b) => {
    if (s === 'open') return b.open;
    if (s === 'high') return b.high;
    if (s === 'low') return b.low;
    if (s === 'hl2') return (b.high + b.low) / 2;
    if (s === 'hlc3') return (b.high + b.low + b.close) / 3;
    return b.close;
  });
}

/* Simple moving average; a window with a gap in it has no value. */
export function sma(v, len) {
  const out = new Array(v.length).fill(null);
  let sum = 0;
  let run = 0;
  for (let i = 0; i < v.length; i++) {
    if (v[i] == null) { sum = 0; run = 0; continue; }
    sum += v[i];
    run++;
    if (run > len) sum -= v[i - len];
    if (run >= len) out[i] = sum / len;
  }
  return out;
}

/* Exponential average with weight k, seeded with the simple average of the first len values. */
function expAvg(v, len, k) {
  const out = new Array(v.length).fill(null);
  let e = null;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < v.length; i++) {
    if (v[i] == null) continue;
    if (e == null) {
      sum += v[i];
      n++;
      if (n === len) { e = sum / len; out[i] = e; }
      continue;
    }
    e = v[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}
export const ema = (v, len) => expAvg(v, len, 2 / (len + 1));
/* Wilder's smoothing (RSI, ATR). */
export const rma = (v, len) => expAvg(v, len, 1 / len);

export function highest(v, len) {
  return v.map((x, i) => (i < len - 1 ? null : Math.max(...v.slice(i - len + 1, i + 1))));
}
export function lowest(v, len) {
  return v.map((x, i) => (i < len - 1 ? null : Math.min(...v.slice(i - len + 1, i + 1))));
}

/* Population standard deviation over len values. */
export function stdev(v, len) {
  const mean = sma(v, len);
  return mean.map((m, i) => {
    if (m == null) return null;
    let sq = 0;
    for (let j = i - len + 1; j <= i; j++) sq += (v[j] - m) ** 2;
    return Math.sqrt(sq / len);
  });
}

export function bollinger(v, len, mult) {
  const mid = sma(v, len);
  const sd = stdev(v, len);
  return { mid, up: mid.map((m, i) => (m == null ? null : m + mult * sd[i])), lo: mid.map((m, i) => (m == null ? null : m - mult * sd[i])) };
}

export function rsi(v, len) {
  const g = v.map((x, i) => (i ? Math.max(0, x - v[i - 1]) : null));
  const l = v.map((x, i) => (i ? Math.max(0, v[i - 1] - x) : null));
  const ag = rma(g, len);
  const al = rma(l, len);
  return ag.map((a, i) => (a == null ? null : al[i] === 0 ? 100 : 100 - 100 / (1 + a / al[i])));
}

export function macd(v, fast, slow, signal) {
  const f = ema(v, fast);
  const s = ema(v, slow);
  const line = v.map((x, i) => (f[i] != null && s[i] != null ? f[i] - s[i] : null));
  const sig = ema(line, signal);
  return { line, sig, hist: line.map((x, i) => (x == null || sig[i] == null ? null : x - sig[i])) };
}

/* Slow stochastic: raw %K over len, smoothed by smoothK; %D = average of %K over d. A flat window reads 50. */
export function stochastic(bars, len, smoothK, d) {
  const hi = highest(bars.map((b) => b.high), len);
  const lo = lowest(bars.map((b) => b.low), len);
  const raw = bars.map((b, i) => (hi[i] == null ? null : hi[i] === lo[i] ? 50 : (100 * (b.close - lo[i])) / (hi[i] - lo[i])));
  const k = sma(raw, smoothK);
  return { k, d: sma(k, d) };
}

export function trueRange(bars) {
  return bars.map((b, i) => (i ? Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close)) : b.high - b.low));
}
export const atr = (bars, len) => rma(trueRange(bars), len);

export function obv(bars) {
  let t = 0;
  return bars.map((b, i) => {
    if (i) t += b.close > bars[i - 1].close ? b.volume : b.close < bars[i - 1].close ? -b.volume : 0;
    return t;
  });
}

/* Start of the period a time belongs to: a UTC day, a week from Monday, or a calendar month. */
export function periodStart(t, period) {
  if (period === 'month') { const d = new Date(t * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000; }
  if (period === 'week') return Math.floor((t - 345600) / 604800) * 604800 + 345600;
  return Math.floor(t / 86400) * 86400;
}

/* VWAP of hlc3, restarting each period. seed { start, pv, v } carries the part of the first period that is older than the
   loaded bars. With partialNull, a first period that began before the data (and has no seed) has no value: a number built
   from half a session would be wrong. */
export function vwap(bars, period = 'session', seed = null, partialNull = false) {
  let key = null;
  let pv = 0;
  let vv = 0;
  let first = true;
  let skip = false;
  return bars.map((b) => {
    const k = periodStart(b.time, period);
    if (k !== key) {
      if (key !== null) first = false;
      key = k;
      pv = 0;
      vv = 0;
      skip = false;
      if (first) {
        if (seed && seed.start === k) { pv = seed.pv; vv = seed.v; } else if (partialNull && b.time > k) skip = true;
      }
    }
    const tp = (b.high + b.low + b.close) / 3;
    pv += tp * (b.volume || 0);
    vv += b.volume || 0;
    if (skip) return null;
    return vv > 0 ? pv / vv : tp;
  });
}

/* VWAP anchored at a time: null before it. */
export function anchoredVwap(bars, from) {
  let pv = 0;
  let vv = 0;
  return bars.map((b) => {
    if (b.time < from) return null;
    const tp = (b.high + b.low + b.close) / 3;
    pv += tp * (b.volume || 0);
    vv += b.volume || 0;
    return vv > 0 ? pv / vv : tp;
  });
}

/* Ichimoku lines at the bar they are computed on; the renderer shifts the cloud forward and the lagging span back. */
export function ichimoku(bars, conv = 9, base = 26, spanB = 52) {
  const hs = bars.map((b) => b.high);
  const ls = bars.map((b) => b.low);
  const mid = (n) => { const h = highest(hs, n); const l = lowest(ls, n); return h.map((x, i) => (x == null ? null : (x + l[i]) / 2)); };
  const tenkan = mid(conv);
  const kijun = mid(base);
  return { tenkan, kijun, spanA: tenkan.map((x, i) => (x == null || kijun[i] == null ? null : (x + kijun[i]) / 2)), spanB: mid(spanB), chikou: bars.map((b) => b.close) };
}

/* TradingView ta.supertrend. dir: 1 up trend (line under price), -1 down trend. */
export function supertrend(bars, len = 10, factor = 3) {
  const a = atr(bars, len);
  const value = new Array(bars.length).fill(null);
  const dir = new Array(bars.length).fill(null);
  let up = null;
  let lo = null;
  for (let i = 0; i < bars.length; i++) {
    if (a[i] == null) continue;
    const m = (bars[i].high + bars[i].low) / 2;
    let u = m + factor * a[i];
    let l = m - factor * a[i];
    let d;
    if (up == null) d = -1;
    else {
      const pc = bars[i - 1].close;
      if (!(u < up || pc > up)) u = up;
      if (!(l > lo || pc < lo)) l = lo;
      d = dir[i - 1] === -1 ? (bars[i].close > u ? 1 : -1) : bars[i].close < l ? -1 : 1;
    }
    up = u;
    lo = l;
    dir[i] = d;
    value[i] = d === 1 ? l : u;
  }
  return { value, dir };
}

/* Parabolic SAR (Wilder, as TradingView ta.sar): acceleration start, step and cap. */
export function psar(bars, start = 0.02, step = 0.02, max = 0.2) {
  const n = bars.length;
  const out = new Array(n).fill(null);
  const trend = new Array(n).fill(null);
  if (n < 2) return { value: out, dir: trend };
  let up = bars[1].close >= bars[0].close;
  let sar = up ? bars[0].low : bars[0].high;
  let ep = up ? bars[1].high : bars[1].low;
  let af = start;
  for (let i = 1; i < n; i++) {
    const b = bars[i];
    if (i > 1) sar += af * (ep - sar);
    let flipped = false;
    if (up && b.low < sar) { up = false; flipped = true; sar = Math.max(ep, b.high); ep = b.low; af = start; } else if (!up && b.high > sar) { up = true; flipped = true; sar = Math.min(ep, b.low); ep = b.high; af = start; }
    if (!flipped && i > 1) {
      if (up && b.high > ep) { ep = b.high; af = Math.min(max, af + step); }
      if (!up && b.low < ep) { ep = b.low; af = Math.min(max, af + step); }
    }
    /* the stop never enters the previous two bars' range */
    if (!flipped) {
      const p1 = bars[i - 1];
      const p2 = bars[Math.max(0, i - 2)];
      sar = up ? Math.min(sar, p1.low, p2.low) : Math.max(sar, p1.high, p2.high);
    }
    out[i] = sar;
    trend[i] = up ? 1 : -1;
  }
  return { value: out, dir: trend };
}

/* Classic floor pivots from the previous period's high, low and close. */
export function pivotLevels(h, l, c) {
  const p = (h + l + c) / 3;
  return { p, r1: 2 * p - l, s1: 2 * p - h, r2: p + (h - l), s2: p - (h - l), r3: h + 2 * (p - l), s3: l - 2 * (h - p) };
}

/* Pivot levels per bar. days: daily bars (oldest first) that reach back one period before the first chart bar. */
export function pivots(bars, days, period = 'day') {
  const agg = new Map();
  for (const d of days) {
    const k = periodStart(d.time, period);
    const a = agg.get(k);
    if (!a) agg.set(k, { high: d.high, low: d.low, close: d.close });
    else { a.high = Math.max(a.high, d.high); a.low = Math.min(a.low, d.low); a.close = d.close; }
  }
  const keys = [...agg.keys()].sort((a, b) => a - b);
  const prev = new Map();
  for (let i = 1; i < keys.length; i++) prev.set(keys[i], pivotLevels(agg.get(keys[i - 1]).high, agg.get(keys[i - 1]).low, agg.get(keys[i - 1]).close));
  const out = { p: [], r1: [], s1: [], r2: [], s2: [], r3: [], s3: [], period: [] };
  for (const b of bars) {
    const k = periodStart(b.time, period);
    const v = prev.get(k);
    out.period.push(k);
    for (const n of ['p', 'r1', 's1', 'r2', 's2', 'r3', 's3']) out[n].push(v ? v[n] : null);
  }
  return out;
}

export function keltner(bars, len = 20, mult = 2, atrLen = 10) {
  const mid = ema(bars.map((b) => b.close), len);
  const a = atr(bars, atrLen);
  const band = (k) => mid.map((m, i) => (m == null || a[i] == null ? null : m + k * a[i]));
  return { mid, up: band(mult), lo: band(-mult) };
}
