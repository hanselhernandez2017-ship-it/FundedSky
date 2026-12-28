/* Chart data maths with no DOM: timeframes (the engine's own plus ones built from them), bar aggregation and Heikin Ashi
   (spec §5.2, §5.5). Indicator maths is in ind/math.js. Every function takes plain arrays and returns plain arrays, so it can be checked in node.

   Timeframes: the engine lists the ones it serves in capabilities.timeframes. A timeframe the engine does not serve is built
   here from a base one (3m from 1m, 30m from 15m, 2H from 1H, 8H / 12H from 4H, 3D / 1W / 1M from 1D). If a real engine serves it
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
  '3d': { label: '3D', sec: 259200, base: '1d', word: '3 Days' },
  '1w': { label: '1W', sec: 604800, base: '1d', word: '1 Week' },
  '1M': { label: '1M', sec: 2592000, base: '1d', word: '1 Month' }
};
/* The default favourites row; the trader stars others (prefs.favTfs). */
export const TF_MAIN = ['1m', '5m', '15m', '1h', '4h', '1d'];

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
