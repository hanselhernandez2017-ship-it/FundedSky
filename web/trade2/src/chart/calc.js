/* Chart maths with no DOM: timeframes (the engine's own plus ones built from them), bar aggregation, Heikin Ashi and the
   indicators (spec §5.2, §5.5). Every function takes plain arrays and returns plain arrays, so it can be checked in node.

   Timeframes: the engine lists the ones it serves in capabilities.timeframes. A timeframe the engine does not serve is built
   here from a base one (3m from 1m, 30m from 15m, 2H from 1H, 8H / 12H from 4H, 1W / 1M from 1D). If a real engine serves it
   directly, the chart asks for it directly. */

export const TFS = {
  '1m': { label: '1m', sec: 60, base: '1m', word: '1 Minute' },
  '3m': { label: '3m', sec: 180, base: '1m', word: '3 Minutes' },
  '5m': { label: '5m', sec: 300, base: '5m', word: '5 Minutes' },
  '15m': { label: '15m', sec: 900, base: '15m', word: '15 Minutes' },
  '30m': { label: '30m', sec: 1800, base: '15m', word: '30 Minutes' },
  '1h': { label: '1H', sec: 3600, base: '1h', word: '1 Hour' },
  '2h': { label: '2H', sec: 7200, base: '1h', word: '2 Hours' },
  '4h': { label: '4H', sec: 14400, base: '4h', word: '4 Hours' },
  '8h': { label: '8H', sec: 28800, base: '4h', word: '8 Hours' },
  '12h': { label: '12H', sec: 43200, base: '4h', word: '12 Hours' },
  '1d': { label: '1D', sec: 86400, base: '1d', word: '1 Day' },
  '1w': { label: '1W', sec: 604800, base: '1d', word: '1 Week' },
  '1M': { label: '1M', sec: 2592000, base: '1d', word: '1 Month' }
};
export const TF_MAIN = ['1m', '5m', '15m', '1h', '4h', '1d'];
export const TF_MORE = ['3m', '30m', '2h', '8h', '12h', '1w', '1M'];
export const TF_PHONE = ['15m', '1h', '4h', '1d'];

/* What to ask the engine for: { tf, ratio } (ratio = base bars per bar, for how many to load). */
export function sourceOf(tf, served) {
  const d = TFS[tf] || TFS['15m'];
  if (served && served.includes(tf)) return { tf, ratio: 1, direct: true };
  return { tf: d.base, ratio: Math.max(1, Math.round(d.sec / TFS[d.base].sec)), direct: d.base === tf };
}

const MONDAY = 4 * 86400;

/* Start (seconds) of the bar that contains time t. Weeks start Monday 00:00 UTC; months on the 1st. */
export function bucket(t, tf) {
  if (tf === '1M') {
    const d = new Date(t * 1000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
  }
  if (tf === '1w') return Math.floor((t - MONDAY) / 604800) * 604800 + MONDAY;
  const s = (TFS[tf] || TFS['15m']).sec;
  return Math.floor(t / s) * s;
}

/* End (seconds) of the bar that starts at t. */
export function barEnd(t, tf) {
  if (tf === '1M') {
    const d = new Date(t * 1000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000;
  }
  return t + (TFS[tf] || TFS['15m']).sec;
}

/* Base bars (oldest first) to bars of tf. */
export function aggregate(base, tf, direct) {
  if (direct) return base.map((b) => ({ ...b }));
  const out = [];
  let cur = null;
  for (const b of base) {
    const t = bucket(b.time, tf);
    if (!cur || cur.time !== t) {
      cur = { time: t, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume };
      out.push(cur);
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume;
    }
  }
  return out;
}

/* Applies one changed base bar to the base array (in place). Returns true when it was a new bar. */
export function mergeBase(base, b) {
  const last = base[base.length - 1];
  if (last && last.time === b.time) { base[base.length - 1] = { ...b }; return false; }
  if (!last || b.time > last.time) { base.push({ ...b }); return true; }
  const i = base.findIndex((x) => x.time === b.time);
  if (i >= 0) base[i] = { ...b };
  return false;
}

/* Rebuilds only the last aggregated bar from the base tail (cheap on every tick). Returns { bars, added }. */
export function refreshTail(bars, base, tf, direct) {
  const lastBase = base[base.length - 1];
  if (!lastBase) return { bars, added: false };
  if (direct) {
    const last = bars[bars.length - 1];
    if (last && last.time === lastBase.time) { bars[bars.length - 1] = { ...lastBase }; return { bars, added: false }; }
    bars.push({ ...lastBase });
    return { bars, added: true };
  }
  const t = bucket(lastBase.time, tf);
  let i = base.length - 1;
  while (i > 0 && bucket(base[i - 1].time, tf) === t) i--;
  const agg = aggregate(base.slice(i), tf, false)[0];
  const last = bars[bars.length - 1];
  if (last && last.time === t) { bars[bars.length - 1] = agg; return { bars, added: false }; }
  bars.push(agg);
  return { bars, added: true };
}

/* Heikin Ashi (spec §5.2): c=(o+h+l+c)/4, o=(prevO+prevC)/2, h=max(h,o,c), l=min(l,o,c). */
export function heikinAshi(bars) {
  const out = [];
  let po = null;
  let pc = null;
  for (const b of bars) {
    const c = (b.open + b.high + b.low + b.close) / 4;
    const o = po == null ? (b.open + b.close) / 2 : (po + pc) / 2;
    out.push({ time: b.time, open: o, high: Math.max(b.high, o, c), low: Math.min(b.low, o, c), close: c, volume: b.volume });
    po = o;
    pc = c;
  }
  return out;
}

export function src(b, s) {
  if (s === 'open') return b.open;
  if (s === 'high') return b.high;
  if (s === 'low') return b.low;
  if (s === 'hl2') return (b.high + b.low) / 2;
  if (s === 'hlc3') return (b.high + b.low + b.close) / 3;
  return b.close;
}

/* Each indicator returns arrays of { time, value } (value missing = whitespace until enough bars). */
export function sma(bars, len, s = 'close') {
  const out = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += src(bars[i], s);
    if (i >= len) sum -= src(bars[i - len], s);
    out.push(i >= len - 1 ? { time: bars[i].time, value: sum / len } : { time: bars[i].time });
  }
  return out;
}

function emaValues(vals, len) {
  const k = 2 / (len + 1);
  const out = new Array(vals.length).fill(null);
  let e = null;
  let sum = 0;
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i];
    if (v == null) continue;
    if (e == null) {
      sum += v;
      const n = i + 1 - vals.findIndex((x) => x != null);
      if (n === len) { e = sum / len; out[i] = e; }
      continue;
    }
    e = v * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

export function ema(bars, len, s = 'close') {
  const v = emaValues(bars.map((b) => src(b, s)), len);
  return bars.map((b, i) => (v[i] == null ? { time: b.time } : { time: b.time, value: v[i] }));
}

/* VWAP that restarts at 00:00 UTC each day (typical price hlc3, volume weighted). */
export function vwap(bars) {
  let day = null;
  let pv = 0;
  let vv = 0;
  return bars.map((b) => {
    const d = Math.floor(b.time / 86400);
    if (d !== day) { day = d; pv = 0; vv = 0; }
    const tp = (b.high + b.low + b.close) / 3;
    pv += tp * (b.volume || 0);
    vv += b.volume || 0;
    return vv > 0 ? { time: b.time, value: pv / vv } : { time: b.time, value: tp };
  });
}

export function bollinger(bars, len = 20, mult = 2, s = 'close') {
  const mid = [];
  const up = [];
  const lo = [];
  for (let i = 0; i < bars.length; i++) {
    const t = bars[i].time;
    if (i < len - 1) { mid.push({ time: t }); up.push({ time: t }); lo.push({ time: t }); continue; }
    let sum = 0;
    for (let j = i - len + 1; j <= i; j++) sum += src(bars[j], s);
    const m = sum / len;
    let sq = 0;
    for (let j = i - len + 1; j <= i; j++) sq += (src(bars[j], s) - m) ** 2;
    const sd = Math.sqrt(sq / len);
    mid.push({ time: t, value: m });
    up.push({ time: t, value: m + mult * sd });
    lo.push({ time: t, value: m - mult * sd });
  }
  return { mid, up, lo };
}

/* RSI with Wilder smoothing. */
export function rsi(bars, len = 14, s = 'close') {
  const out = [];
  let ag = 0;
  let al = 0;
  for (let i = 0; i < bars.length; i++) {
    const t = bars[i].time;
    if (i === 0) { out.push({ time: t }); continue; }
    const ch = src(bars[i], s) - src(bars[i - 1], s);
    const g = Math.max(0, ch);
    const l = Math.max(0, -ch);
    if (i <= len) {
      ag += g / len;
      al += l / len;
      out.push(i === len ? { time: t, value: al === 0 ? 100 : 100 - 100 / (1 + ag / al) } : { time: t });
      continue;
    }
    ag = (ag * (len - 1) + g) / len;
    al = (al * (len - 1) + l) / len;
    out.push({ time: t, value: al === 0 ? 100 : 100 - 100 / (1 + ag / al) });
  }
  return out;
}

export function macd(bars, fast = 12, slow = 26, signal = 9, s = 'close') {
  const v = bars.map((b) => src(b, s));
  const f = emaValues(v, fast);
  const sl = emaValues(v, slow);
  const m = v.map((x, i) => (f[i] != null && sl[i] != null ? f[i] - sl[i] : null));
  const sg = emaValues(m, signal);
  const line = [];
  const sig = [];
  const hist = [];
  bars.forEach((b, i) => {
    line.push(m[i] == null ? { time: b.time } : { time: b.time, value: m[i] });
    sig.push(sg[i] == null ? { time: b.time } : { time: b.time, value: sg[i] });
    hist.push(m[i] == null || sg[i] == null ? { time: b.time } : { time: b.time, value: m[i] - sg[i] });
  });
  return { line, sig, hist };
}

/* Time <-> logical index for drawings, so points beyond the last bar (the future) still have a place.
   bars: oldest first; step: seconds per bar for extrapolation. */
export function timeToLogical(bars, t, step) {
  const n = bars.length;
  if (!n) return null;
  if (t >= bars[n - 1].time) return n - 1 + (t - bars[n - 1].time) / step;
  if (t <= bars[0].time) return (t - bars[0].time) / step;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time <= t) lo = mid; else hi = mid;
  }
  const a = bars[lo].time;
  const b = bars[hi].time;
  return lo + (b > a ? (t - a) / (b - a) : 0);
}

export function logicalToTime(bars, l, step) {
  const n = bars.length;
  if (!n) return null;
  if (l >= n - 1) return Math.round(bars[n - 1].time + (l - (n - 1)) * step);
  if (l <= 0) return Math.round(bars[0].time + l * step);
  const i = Math.floor(l);
  const f = l - i;
  return Math.round(bars[i].time + f * (bars[i + 1].time - bars[i].time));
}

/* "4h 30m" / "18 bars" helpers for the measure tool. */
export function span(sec) {
  const s = Math.abs(Math.round(sec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return d + 'd' + (h ? ' ' + h + 'h' : '');
  if (h) return h + 'h' + (m ? ' ' + m + 'm' : '');
  return m + 'm';
}

export function roundTick(v, tick) {
  const d = Math.max(0, -Math.floor(Math.log10(tick) + 1e-9));
  return Number((Math.round(v / tick) * tick).toFixed(d));
}
