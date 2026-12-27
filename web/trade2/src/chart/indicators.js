/* Indicators (spec §5.5): Volume, MA, EMA, VWAP, Bollinger Bands (overlays) and RSI, MACD (own panes, at most 3).
   Colours are existing tokens only: MA / EMA rotate --sky, --wa, --t2, then the same dashed (one shared counter).
   The list is plain data ({ id, type, len, src, ... , c, hidden }) kept in the chart prefs; this module turns it into
   series. Any change to the list rebuilds the indicator series (rare); ticks only update each series' last point. */

import * as calc from './calc.js';
import { alpha } from './ui.js';

export const DEFS = {
  vol: { name: 'Volume', short: 'Vol', where: 'Overlay', params: [] },
  ma: { name: 'Moving Average (MA)', short: 'MA', where: 'Overlay', params: [['len', 'Length', 20, 1, 500], ['src', 'Source', 'close']] },
  ema: { name: 'Exponential MA (EMA)', short: 'EMA', where: 'Overlay', params: [['len', 'Length', 21, 1, 500], ['src', 'Source', 'close']] },
  vwap: { name: 'VWAP', short: 'VWAP', where: 'Overlay', params: [] },
  bb: { name: 'Bollinger Bands', short: 'BB', where: 'Overlay', params: [['len', 'Length', 20, 2, 500], ['mult', 'Std Dev', 2, 0.5, 5, 0.5], ['src', 'Source', 'close'], ['basis', 'Show Basis', false]] },
  rsi: { name: 'Relative Strength (RSI)', short: 'RSI', where: 'New Pane', pane: true, params: [['len', 'Length', 14, 2, 200], ['src', 'Source', 'close']] },
  macd: { name: 'MACD', short: 'MACD', where: 'New Pane', pane: true, params: [['fast', 'Fast', 12, 1, 200], ['slow', 'Slow', 26, 2, 300], ['sig', 'Signal', 9, 1, 100], ['src', 'Source', 'close']] }
};
export const ORDER = ['vol', 'ma', 'ema', 'vwap', 'bb', 'rsi', 'macd'];
export const SOURCES = [['close', 'Close'], ['open', 'Open'], ['high', 'High'], ['low', 'Low'], ['hl2', 'HL2'], ['hlc3', 'HLC3']];
export const MAX_PANES = 3;

/* A new instance with default inputs and the next free colour slot. */
export function newIndicator(type, list) {
  const d = DEFS[type];
  const ind = { id: type + Math.random().toString(36).slice(2, 7), type };
  for (const p of d.params) ind[p[0]] = p[2];
  if (type === 'ma' || type === 'ema') {
    const used = new Set(list.filter((x) => x.type === 'ma' || x.type === 'ema').map((x) => x.c));
    let c = 0;
    while (used.has(c)) c++;
    ind.c = c;
    if (type === 'ma' && list.some((x) => x.type === 'ma') && !list.some((x) => x.type === 'ma' && x.len === 50)) ind.len = 50;
  }
  return ind;
}

export function lineColor(ind, t) {
  const rot = [t.sky, t.wa, t.t2];
  return rot[(ind.c || 0) % 3];
}

export function label(ind) {
  const d = DEFS[ind.type];
  if (!d) return ind.type;
  if (ind.type === 'ma' || ind.type === 'ema' || ind.type === 'rsi') return d.short + ' ' + ind.len + (ind.type !== 'rsi' && ind.src !== 'close' ? ' ' + ind.src : ind.type !== 'rsi' ? ' close' : '');
  if (ind.type === 'bb') return 'BB ' + ind.len + ' ' + ind.mult;
  if (ind.type === 'macd') return 'MACD ' + ind.fast + ' ' + ind.slow + ' ' + ind.sig;
  return d.short;
}

/* Fills between two lines (Bollinger) or two fixed levels (RSI 70 / 30), drawn behind the series. */
class BandFill {
  constructor(get) {
    this.get = get;
    this.color = 'transparent';
    const self = this;
    this.view = { zOrder: () => 'bottom', renderer: () => ({ draw: (target) => self.draw(target) }) };
  }
  attached(p) { this.chart = p.chart; this.series = p.series; this.request = p.requestUpdate; }
  detached() { this.series = null; }
  paneViews() { return [this.view]; }
  updateAllViews() {}
  draw(target) {
    if (!this.series) return;
    const g = this.get();
    if (!g) return;
    target.useMediaCoordinateSpace(({ context: c, mediaSize }) => {
      c.fillStyle = this.color;
      if (g.levels) {
        const a = this.series.priceToCoordinate(g.levels[0]);
        const b = this.series.priceToCoordinate(g.levels[1]);
        if (a == null || b == null) return;
        c.fillRect(0, Math.min(a, b), mediaSize.width, Math.abs(b - a));
        return;
      }
      const ts = this.chart.timeScale();
      const r = ts.getVisibleLogicalRange();
      if (!r) return;
      const from = Math.max(0, Math.floor(r.from) - 1);
      const to = Math.min(g.up.length - 1, Math.ceil(r.to) + 1);
      const top = [];
      const bot = [];
      for (let i = from; i <= to; i++) {
        const u = g.up[i];
        const l = g.lo[i];
        if (!u || u.value == null || l.value == null) continue;
        const x = ts.logicalToCoordinate(i);
        const yu = this.series.priceToCoordinate(u.value);
        const yl = this.series.priceToCoordinate(l.value);
        if (x == null || yu == null || yl == null) continue;
        top.push([x, yu]);
        bot.push([x, yl]);
      }
      if (top.length < 2) return;
      c.beginPath();
      top.forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])));
      for (let i = bot.length - 1; i >= 0; i--) c.lineTo(bot[i][0], bot[i][1]);
      c.closePath();
      c.fill();
    });
  }
}

/* Soft shading under the volume bars so the volume zone reads as its own layer (bottom 18% of the main pane). */
class VolumeShade {
  constructor() {
    this.color = 'transparent';
    const self = this;
    this.view = { zOrder: () => 'bottom', renderer: () => ({ draw: (target) => self.draw(target) }) };
  }
  attached(p) { this.request = p.requestUpdate; }
  paneViews() { return [this.view]; }
  updateAllViews() {}
  draw(target) {
    target.useMediaCoordinateSpace(({ context: c, mediaSize }) => {
      const y0 = mediaSize.height * 0.8;
      const gr = c.createLinearGradient(0, y0, 0, mediaSize.height);
      gr.addColorStop(0, 'rgba(0,0,0,0)');
      gr.addColorStop(1, this.color);
      c.fillStyle = gr;
      c.fillRect(0, y0, mediaSize.width, mediaSize.height - y0);
    });
  }
}

/* createIndicators({ chart, LWC, tokens: () => t, fmtPrice }) */
export function createIndicators({ chart, LWC, tokens, fmtPrice }) {
  let list = [];
  let built = [];
  let bars = [];

  function removeAll() {
    for (const b of built) for (const s of b.series) { try { chart.removeSeries(s); } catch (e) { /* already gone */ } }
    built = [];
    const panes = chart.panes();
    for (let i = panes.length - 1; i >= 1; i--) { try { chart.removePane(i); } catch (e) { /* ignore */ } }
  }

  const lineOpts = (color, extra) => ({ color, lineWidth: 1.5, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, ...extra });

  function build() {
    removeAll();
    const t = tokens();
    let pane = 0;
    for (const ind of list) {
      const b = { ind, series: [], data: null };
      const vis = !ind.hidden;
      if (ind.type === 'vol') {
        const s = chart.addSeries(LWC.HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false, visible: vis }, 0);
        s.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
        b.shade = new VolumeShade();
        b.shade.color = alpha(t.sky, t.bg === '#08080A' ? 0.05 : 0.06);
        s.attachPrimitive(b.shade);
        b.series.push(s);
      } else if (ind.type === 'ma' || ind.type === 'ema' || ind.type === 'vwap') {
        const color = ind.type === 'vwap' ? t.t2 : lineColor(ind, t);
        const dashed = ind.type === 'vwap' || (ind.c || 0) >= 3;
        b.series.push(chart.addSeries(LWC.LineSeries, lineOpts(color, { lineStyle: dashed ? 2 : 0, visible: vis }), 0));
      } else if (ind.type === 'bb') {
        const band = alpha(t.mu, 0.55);
        const up = chart.addSeries(LWC.LineSeries, lineOpts(band, { lineWidth: 1, visible: vis }), 0);
        const lo = chart.addSeries(LWC.LineSeries, lineOpts(band, { lineWidth: 1, visible: vis }), 0);
        const mid = chart.addSeries(LWC.LineSeries, lineOpts(alpha(t.sky, 0.7), { lineWidth: 1, visible: vis && !!ind.basis }), 0);
        b.fill = new BandFill(() => (b.data && !ind.hidden ? { up: b.data.up, lo: b.data.lo } : null));
        b.fill.color = alpha(t.sky, 0.07);
        up.attachPrimitive(b.fill);
        b.series.push(up, lo, mid);
      } else if (ind.type === 'rsi' || ind.type === 'macd') {
        if (pane >= MAX_PANES) continue;
        pane++;
        b.pane = pane;
        if (ind.type === 'rsi') {
          const s = chart.addSeries(LWC.LineSeries, lineOpts(t.skytx, { lastValueVisible: true, visible: vis, priceFormat: { type: 'price', precision: 2, minMove: 0.01 }, autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 }, margins: { above: 6, below: 6 } }) }), pane);
          s.createPriceLine({ price: 70, color: t.mu, lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: '' });
          s.createPriceLine({ price: 30, color: t.mu, lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: '' });
          b.fill = new BandFill(() => (ind.hidden ? null : { levels: [70, 30] }));
          b.fill.color = alpha(t.sky, 0.06);
          s.attachPrimitive(b.fill);
          b.series.push(s);
        } else {
          const hist = chart.addSeries(LWC.HistogramSeries, { lastValueVisible: false, priceLineVisible: false, visible: vis }, pane);
          const line = chart.addSeries(LWC.LineSeries, lineOpts(t.sky, { visible: vis }), pane);
          const sig = chart.addSeries(LWC.LineSeries, lineOpts(t.wa, { visible: vis }), pane);
          b.series.push(hist, line, sig);
        }
      }
      built.push(b);
    }
    const panes = chart.panes();
    if (panes[0]) panes[0].setStretchFactor(1);
    for (let i = 1; i < panes.length; i++) panes[i].setStretchFactor(0.3);
    compute(true);
  }

  function compute(full) {
    const t = tokens();
    const n = bars.length;
    for (const b of built) {
      const ind = b.ind;
      let sets;
      if (ind.type === 'vol') {
        const up = alpha(t.ok, t.bg === '#08080A' ? 0.35 : 0.3);
        const dn = alpha(t.no, t.bg === '#08080A' ? 0.35 : 0.3);
        sets = [bars.map((x) => ({ time: x.time, value: x.volume, color: x.close >= x.open ? up : dn }))];
      } else if (ind.type === 'ma') sets = [calc.sma(bars, ind.len, ind.src)];
      else if (ind.type === 'ema') sets = [calc.ema(bars, ind.len, ind.src)];
      else if (ind.type === 'vwap') sets = [calc.vwap(bars)];
      else if (ind.type === 'bb') {
        const r = calc.bollinger(bars, ind.len, ind.mult, ind.src);
        b.data = r;
        sets = [r.up, r.lo, r.mid];
      } else if (ind.type === 'rsi') sets = [calc.rsi(bars, ind.len, ind.src)];
      else if (ind.type === 'macd') {
        const r = calc.macd(bars, ind.fast, ind.slow, ind.sig, ind.src);
        const up = alpha(t.ok, 0.5);
        const dn = alpha(t.no, 0.5);
        sets = [r.hist.map((p) => (p.value == null ? p : { ...p, color: p.value >= 0 ? up : dn })), r.line, r.sig];
      }
      b.sets = sets;
      sets.forEach((d, i) => {
        const s = b.series[i];
        if (!s) return;
        if (full || !n) s.setData(d);
        else if (d[n - 1] && d[n - 1].value != null) s.update(d[n - 1]);
      });
    }
  }

  return {
    setList(l) { list = l.filter((x) => DEFS[x.type]); build(); },
    setBars(b, full) { bars = b; compute(full); },
    rebuild: build,
    /* Legend values at bar index i: [{ ind, pane, items: [{ text, color }] }] */
    values(i, mkt) {
      const t = tokens();
      return built.map((b) => {
        const ind = b.ind;
        const v = (k) => (b.sets && b.sets[k] && b.sets[k][i] ? b.sets[k][i].value : null);
        const f = (x) => (x == null ? '\u2013' : fmtPrice(x, mkt));
        let items = [];
        if (ind.type === 'vol') items = [];
        else if (ind.type === 'ma' || ind.type === 'ema') items = [{ text: f(v(0)), color: lineColor(ind, t) === t.sky ? t.skytx : lineColor(ind, t) }];
        else if (ind.type === 'vwap') items = [{ text: f(v(0)), color: t.t2 }];
        else if (ind.type === 'bb') items = [{ text: f(v(0)), color: t.mu }, { text: f(v(1)), color: t.mu }];
        else if (ind.type === 'rsi') items = [{ text: v(0) == null ? '\u2013' : v(0).toFixed(2), color: t.skytx }];
        else if (ind.type === 'macd') {
          const h = v(0);
          items = [{ text: f(v(1)), color: t.skytx }, { text: f(v(2)), color: t.wa }, { text: f(h), color: h == null ? t.mu : h >= 0 ? t.ok : t.no }];
        }
        return { ind, pane: b.pane || 0, items };
      });
    },
    paneOf(id) { const b = built.find((x) => x.ind.id === id); return b ? b.pane || 0 : 0; },
    destroy: removeAll
  };
}
