/* The indicator catalogue. PURE (no DOM, no chart library): what each indicator is called, its inputs, what it plots and how
   to compute it. chart/indicators.js turns a definition into series; a TradingView custom study could do the same.

   inputs: [key, label, default, min, max, step] | [key, label, default, 'source'] | [key, label, default(bool)] |
           [key, label, default, [[value, label]]]
   plots:  [key, label, colour (theme token), { type: 'line'|'hist'|'dots', width, dash, hide: 'legend' }]
   compute(bars, inputs, aux) -> { key: number|null[] , colors?: { key: (token|null)[] }, shift?: { key: bars } }
     shift moves a plot forward (+) or back (-) in bars; aux = { days, seeds, truncated } comes from the datafeed. */

import * as m from './math.js';

const SRC = ['src', 'Source', 'close', 'source'];
const len = (d, label = 'Length', min = 1, max = 500) => ['len', label, d, min, max, 1];

export const DEFS = {
  vol: {
    name: 'Volume', short: 'Vol', single: true, volume: true,
    inputs: [['ma', 'Show Volume MA', false], ['len', 'MA Length', 20, 1, 500, 1]],
    plots: [['v', 'Volume', 'mu', { type: 'hist' }], ['ma', 'Volume MA', 'wa', { width: 1 }]],
    compute: (b, p) => { const v = b.map((x) => x.volume); return { v, ma: p.ma ? m.sma(v, p.len) : v.map(() => null), colors: { v: b.map((x) => (x.close >= x.open ? 'ok' : 'no')) } }; }
  },
  ma: {
    name: 'Moving Average (SMA)', short: 'SMA', cycle: true,
    inputs: [len(20), SRC],
    plots: [['ma', 'SMA', 'sky']],
    compute: (b, p) => ({ ma: m.sma(m.source(b, p.src), p.len) })
  },
  ema: {
    name: 'Exponential Moving Average (EMA)', short: 'EMA', cycle: true,
    inputs: [len(21), SRC],
    plots: [['ema', 'EMA', 'sky']],
    compute: (b, p) => ({ ema: m.ema(m.source(b, p.src), p.len) })
  },
  vwap: {
    name: 'VWAP', short: 'VWAP',
    inputs: [['anchor', 'Restarts Every', 'session', [['session', 'Day (Session)'], ['week', 'Week'], ['month', 'Month']]]],
    plots: [['vwap', 'VWAP', 't2', { dash: true }]],
    compute: (b, p, aux) => ({ vwap: m.vwap(b, p.anchor, aux.seeds && aux.seeds[p.anchor], aux.truncated) })
  },
  bb: {
    name: 'Bollinger Bands', short: 'BB',
    inputs: [len(20, 'Length', 2), ['mult', 'Std Dev', 2, 0.5, 5, 0.1], SRC, ['basis', 'Show Basis', true]],
    plots: [['up', 'Upper', 'mu', { width: 1 }], ['lo', 'Lower', 'mu', { width: 1 }], ['mid', 'Basis', 'sky', { width: 1 }]],
    fill: ['up', 'lo'],
    compute: (b, p) => { const r = m.bollinger(m.source(b, p.src), p.len, p.mult); return { up: r.up, lo: r.lo, mid: p.basis ? r.mid : r.mid.map(() => null) }; }
  },
  kc: {
    name: 'Keltner Channels', short: 'KC',
    inputs: [len(20, 'Length', 2), ['mult', 'Multiplier', 2, 0.5, 10, 0.1], ['atrLen', 'ATR Length', 10, 1, 200, 1]],
    plots: [['up', 'Upper', 'sky', { width: 1 }], ['lo', 'Lower', 'sky', { width: 1 }], ['mid', 'Basis', 'sky', { width: 1, dash: true }]],
    fill: ['up', 'lo'],
    compute: (b, p) => m.keltner(b, p.len, p.mult, p.atrLen)
  },
  ichi: {
    name: 'Ichimoku Cloud', short: 'Ichimoku',
    inputs: [['conv', 'Conversion', 9, 1, 200, 1], ['base', 'Base', 26, 1, 300, 1], ['spanB', 'Leading Span B', 52, 1, 500, 1], ['disp', 'Displacement', 26, 1, 200, 1]],
    plots: [['tenkan', 'Conversion', 'sky', { width: 1 }], ['kijun', 'Base', 'wa', { width: 1 }], ['spanA', 'Span A', 'ok', { width: 1 }], ['spanB', 'Span B', 'no', { width: 1 }], ['chikou', 'Lagging', 'mu', { width: 1 }]],
    fill: ['spanA', 'spanB'], cloud: true,
    compute: (b, p) => ({ ...m.ichimoku(b, p.conv, p.base, p.spanB), shift: { spanA: p.disp - 1, spanB: p.disp - 1, chikou: -(p.disp - 1) } })
  },
  st: {
    name: 'Supertrend', short: 'Supertrend',
    inputs: [['atrLen', 'ATR Length', 10, 1, 200, 1], ['factor', 'Factor', 3, 0.5, 20, 0.1]],
    plots: [['up', 'Up Trend', 'ok', { width: 2 }], ['dn', 'Down Trend', 'no', { width: 2 }]],
    breaks: true,
    compute: (b, p) => { const r = m.supertrend(b, p.atrLen, p.factor); return { up: r.value.map((v, i) => (r.dir[i] === 1 ? v : null)), dn: r.value.map((v, i) => (r.dir[i] === -1 ? v : null)) }; }
  },
  psar: {
    name: 'Parabolic SAR', short: 'SAR',
    inputs: [['start', 'Start', 0.02, 0.001, 1, 0.001], ['inc', 'Increment', 0.02, 0.001, 1, 0.001], ['max', 'Maximum', 0.2, 0.01, 1, 0.01]],
    plots: [['sar', 'SAR', 'sky', { type: 'dots' }]],
    compute: (b, p) => ({ sar: m.psar(b, p.start, p.inc, p.max).value })
  },
  pivot: {
    name: 'Pivot Points', short: 'Pivots',
    inputs: [['period', 'Period', 'auto', [['auto', 'Auto'], ['day', 'Daily'], ['week', 'Weekly']]], ['outer', 'Show R3 / S3', false]],
    plots: [['p', 'P', 'wa', { width: 1 }], ['r1', 'R1', 'no', { width: 1 }], ['r2', 'R2', 'no', { width: 1, dash: true }], ['r3', 'R3', 'no', { width: 1, dash: true }], ['s1', 'S1', 'ok', { width: 1 }], ['s2', 'S2', 'ok', { width: 1, dash: true }], ['s3', 'S3', 'ok', { width: 1, dash: true }]],
    breaks: true,
    /* the levels never stretch the price scale: the candles set it */
    noScale: true,
    compute: (b, p, aux) => {
      const step = b.length > 1 ? b[b.length - 1].time - b[b.length - 2].time : 60;
      const period = p.period === 'auto' ? (step >= 3600 ? 'week' : 'day') : p.period;
      const r = m.pivots(b, aux.days || [], period);
      if (!p.outer) { r.r3 = r.r3.map(() => null); r.s3 = r.s3.map(() => null); }
      /* no daily levels on a chart whose bars are the period or longer */
      if (step >= (period === 'week' ? 604800 : 86400)) for (const k of ['p', 'r1', 'r2', 'r3', 's1', 's2', 's3']) r[k] = r[k].map(() => null);
      return r;
    }
  },
  rsi: {
    name: 'Relative Strength Index (RSI)', short: 'RSI', pane: true,
    inputs: [len(14, 'Length', 2, 200), SRC, ['hi', 'Overbought', 70, 50, 99, 1], ['low', 'Oversold', 30, 1, 50, 1]],
    plots: [['rsi', 'RSI', 'sky']],
    levels: (p) => [p.hi, p.low], range: [0, 100], digits: 2,
    compute: (b, p) => ({ rsi: m.rsi(m.source(b, p.src), p.len) })
  },
  macd: {
    name: 'MACD', short: 'MACD', pane: true,
    inputs: [['fast', 'Fast', 12, 1, 200, 1], ['slow', 'Slow', 26, 2, 300, 1], ['sig', 'Signal', 9, 1, 100, 1], SRC],
    plots: [['hist', 'Histogram', 'mu', { type: 'hist' }], ['line', 'MACD', 'sky'], ['signal', 'Signal', 'wa']],
    compute: (b, p) => { const r = m.macd(m.source(b, p.src), p.fast, p.slow, p.sig); return { hist: r.hist, line: r.line, signal: r.sig, colors: { hist: r.hist.map((v) => (v == null ? null : v >= 0 ? 'ok' : 'no')) } }; }
  },
  stoch: {
    name: 'Stochastic', short: 'Stoch', pane: true,
    inputs: [len(14, '%K Length', 1, 200), ['smooth', '%K Smoothing', 3, 1, 50, 1], ['d', '%D Smoothing', 3, 1, 50, 1]],
    plots: [['k', '%K', 'sky'], ['d', '%D', 'wa']],
    levels: () => [80, 20], range: [0, 100], digits: 2,
    compute: (b, p) => m.stochastic(b, p.len, p.smooth, p.d)
  },
  atr: {
    name: 'Average True Range (ATR)', short: 'ATR', pane: true,
    inputs: [len(14, 'Length', 1, 200)],
    plots: [['atr', 'ATR', 'sky']],
    compute: (b, p) => ({ atr: m.atr(b, p.len) })
  },
  obv: {
    name: 'On Balance Volume (OBV)', short: 'OBV', pane: true, volumeFmt: true,
    inputs: [],
    plots: [['obv', 'OBV', 'sky']],
    compute: (b) => ({ obv: m.obv(b) })
  }
};

/* Dialog order: price overlays first, then the panes. */
export const ORDER = ['vol', 'ma', 'ema', 'vwap', 'bb', 'kc', 'ichi', 'st', 'psar', 'pivot', 'rsi', 'macd', 'stoch', 'atr', 'obv'];
export const SOURCES = [['close', 'Close'], ['open', 'Open'], ['high', 'High'], ['low', 'Low'], ['hl2', 'HL2'], ['hlc3', 'HLC3']];
export const MAX_PANES = 4;
export const MAX_INDICATORS = 12;
const CYCLE = ['sky', 'wa', 't2'];

/* A new instance with default inputs. Moving averages take the next free colour (and a second SMA starts at 50). */
export function newIndicator(type, list) {
  const d = DEFS[type];
  const ind = { id: type + Math.random().toString(36).slice(2, 7), type };
  for (const p of d.inputs) ind[p[0]] = p[2];
  if (d.cycle) {
    const used = new Set(list.filter((x) => DEFS[x.type] && DEFS[x.type].cycle).map((x) => x.c));
    let c = 0;
    while (used.has(c)) c++;
    ind.c = c;
    if (type === 'ma' && list.some((x) => x.type === 'ma') && !list.some((x) => x.type === 'ma' && x.len === 50)) ind.len = 50;
  }
  return ind;
}

/* a saved colour is only ever what a colour input writes: it goes into style attributes */
export const isHex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);

/* Saved instances from older versions lack newer inputs: fill them, and drop unknown types. */
export function cleanList(list) {
  return (list || []).filter((x) => x && DEFS[x.type]).map((x) => {
    const out = { ...x };
    for (const p of DEFS[x.type].inputs) if (out[p[0]] === undefined) out[p[0]] = p[2];
    if (x.type === 'vwap' && !out.anchor) out.anchor = 'session';
    out.id = String(out.id || x.type).replace(/[^\w-]/g, '');
    if (out.colors) out.colors = Object.fromEntries(Object.entries(out.colors).filter((c) => isHex(c[1])));
    return out;
  });
}

/* The colour of one plot: the trader's own (hex), else the moving-average cycle, else the plot's token. -> token or hex */
export function plotColor(ind, plot) {
  const own = ind.colors && ind.colors[plot[0]];
  if (own) return own;
  if (DEFS[ind.type].cycle) return CYCLE[(ind.c || 0) % 3];
  return plot[2];
}

export function label(ind) {
  const d = DEFS[ind.type];
  if (!d) return ind.type;
  const s = d.short;
  if (ind.type === 'ma' || ind.type === 'ema') return s + ' ' + ind.len + ' ' + ind.src;
  if (ind.type === 'rsi' || ind.type === 'atr') return s + ' ' + ind.len;
  if (ind.type === 'bb') return s + ' ' + ind.len + ' ' + ind.mult;
  if (ind.type === 'kc') return s + ' ' + ind.len + ' ' + ind.mult + ' ' + ind.atrLen;
  if (ind.type === 'macd') return s + ' ' + ind.fast + ' ' + ind.slow + ' ' + ind.sig;
  if (ind.type === 'stoch') return s + ' ' + ind.len + ' ' + ind.smooth + ' ' + ind.d;
  if (ind.type === 'st') return s + ' ' + ind.atrLen + ' ' + ind.factor;
  if (ind.type === 'psar') return s + ' ' + ind.start + ' ' + ind.max;
  if (ind.type === 'ichi') return s + ' ' + ind.conv + ' ' + ind.base + ' ' + ind.spanB;
  if (ind.type === 'vwap') return ind.anchor === 'session' ? s : s + ' ' + ind.anchor;
  if (ind.type === 'pivot') return s + (ind.period === 'auto' ? '' : ' ' + (ind.period === 'day' ? 'daily' : 'weekly'));
  return s;
}
