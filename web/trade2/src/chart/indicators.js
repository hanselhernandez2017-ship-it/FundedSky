/* Draws the indicators of chart/ind/registry.js on Lightweight Charts: overlays on the price pane, the rest in their own
   panes (at most MAX_PANES). The list is plain data ({ id, type, inputs..., colors, c, hidden }) kept in the chart prefs.
   Any change to the list rebuilds the series (rare). Ticks update only each series' last point, except for plots shifted in
   time (Ichimoku), which are set again. The maths is not here (chart/ind/math.js). */

import { DEFS, MAX_PANES, plotColor } from './ind/registry.js';
import { alpha } from './ui.js';

const TOKENS = { sky: 'sky', wa: 'wa', t2: 't2', no: 'no', ok: 'ok', mu: 'mu' };

/* Fills between two lines or two fixed levels, drawn behind the series. For a cloud the colour follows which line is on top. */
class BandFill {
  constructor(get) {
    this.get = get;
    const self = this;
    this.view = { zOrder: () => 'bottom', renderer: () => ({ draw: (target) => self.draw(target) }) };
  }
  attached(p) { this.chart = p.chart; this.series = p.series; }
  detached() { this.series = null; }
  paneViews() { return [this.view]; }
  updateAllViews() {}
  draw(target) {
    if (!this.series) return;
    const g = this.get();
    if (!g) return;
    target.useMediaCoordinateSpace(({ context: c, mediaSize }) => {
      if (g.levels) {
        const a = this.series.priceToCoordinate(g.levels[0]);
        const b = this.series.priceToCoordinate(g.levels[1]);
        if (a == null || b == null) return;
        c.fillStyle = g.color;
        c.fillRect(0, Math.min(a, b), mediaSize.width, Math.abs(b - a));
        return;
      }
      const ts = this.chart.timeScale();
      const r = ts.getVisibleLogicalRange();
      if (!r) return;
      const from = Math.max(0, Math.floor(r.from) - 1);
      const to = Math.min(g.up.length - 1, Math.ceil(r.to) + 1);
      let top = [];
      let bot = [];
      let side = 0;
      const flush = () => {
        if (top.length > 1) {
          c.fillStyle = side < 0 ? g.color2 : g.color;
          c.beginPath();
          top.forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])));
          for (let i = bot.length - 1; i >= 0; i--) c.lineTo(bot[i][0], bot[i][1]);
          c.closePath();
          c.fill();
        }
        top = [];
        bot = [];
      };
      for (let i = from; i <= to; i++) {
        const u = g.up[i];
        const l = g.lo[i];
        if (u == null || l == null) { flush(); continue; }
        const x = ts.logicalToCoordinate(i);
        const yu = this.series.priceToCoordinate(u);
        const yl = this.series.priceToCoordinate(l);
        if (x == null || yu == null || yl == null) continue;
        const s = g.color2 && u < l ? -1 : 1;
        if (side && s !== side) { top.push([x, yu]); bot.push([x, yl]); flush(); }
        side = s;
        top.push([x, yu]);
        bot.push([x, yl]);
      }
      flush();
    });
  }
}

/* createIndicators({ chart, LWC, tokens: () => t, fmtPrice, timeAt(i), feed: () => aux }) */
export function createIndicators({ chart, LWC, tokens, fmtPrice, timeAt, feed }) {
  let list = [];
  let built = [];
  let bars = [];
  let skipped = 0;

  function removeAll() {
    for (const b of built) for (const s of Object.values(b.series)) { try { chart.removeSeries(s); } catch (e) { /* already gone */ } }
    built = [];
    const panes = chart.panes();
    for (let i = panes.length - 1; i >= 1; i--) { try { chart.removePane(i); } catch (e) { /* ignore */ } }
  }

  const colour = (ind, plot) => {
    const c = plotColor(ind, plot);
    const t = tokens();
    if (!TOKENS[c]) return c;
    return c === 'sky' ? t.skytx : t[c];
  };
  const dark = () => tokens().bg === '#08080A';

  function build() {
    removeAll();
    const t = tokens();
    let pane = 0;
    skipped = 0;
    for (const ind of list) {
      const def = DEFS[ind.type];
      const b = { ind, def, series: {}, out: null, pane: 0 };
      const vis = !ind.hidden;
      if (def.pane) {
        if (pane >= MAX_PANES) { skipped++; continue; }
        b.pane = ++pane;
      }
      for (const plot of def.plots) {
        const [key, , , o = {}] = plot;
        const color = colour(ind, plot);
        let s;
        const base = { lastValueVisible: false, priceLineVisible: false, visible: vis };
        const fmt = def.digits != null ? { priceFormat: { type: 'price', precision: def.digits, minMove: 0.01 } } : def.volumeFmt ? { priceFormat: { type: 'volume' } } : {};
        if (def.noScale) fmt.autoscaleInfoProvider = () => null;
        if (def.range) fmt.autoscaleInfoProvider = () => ({ priceRange: { minValue: def.range[0], maxValue: def.range[1] }, margins: { above: 6, below: 6 } });
        if (def.volume) {
          const extra = key === 'v' ? {} : { lineWidth: 1, color, crosshairMarkerVisible: false };
          s = chart.addSeries(key === 'v' ? LWC.HistogramSeries : LWC.LineSeries, { ...base, ...extra, priceScaleId: 'vol', priceFormat: { type: 'volume' } }, 0);
          s.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
        } else if (o.type === 'hist') s = chart.addSeries(LWC.HistogramSeries, { ...base, ...fmt }, b.pane);
        else if (o.type === 'dots') s = chart.addSeries(LWC.LineSeries, { ...base, color, lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 1.6, crosshairMarkerVisible: false }, b.pane);
        else s = chart.addSeries(LWC.LineSeries, { ...base, ...fmt, color, lineWidth: o.width || 1.5, lineStyle: o.dash ? 2 : 0, lastValueVisible: !!def.pane && key === def.plots[0][0], crosshairMarkerVisible: false }, b.pane);
        b.series[key] = s;
      }
      const first = b.series[def.plots[0][0]];
      if (def.levels) {
        const lv = def.levels(ind);
        lv.forEach((price) => first.createPriceLine({ price, color: t.mu, lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: '' }));
        first.attachPrimitive(new BandFill(() => (ind.hidden ? null : { levels: lv, color: alpha(t.sky, 0.06) })));
      }
      if (def.fill) {
        const [a, z] = def.fill;
        b.series[a].attachPrimitive(new BandFill(() => (b.out && !ind.hidden ? { up: b.out[a], lo: b.out[z], color: def.cloud ? alpha(t.ok, 0.1) : alpha(t.sky, 0.06), color2: def.cloud ? alpha(t.no, 0.1) : null } : null)));
      }
      built.push(b);
    }
    const panes = chart.panes();
    if (panes[0]) panes[0].setStretchFactor(1);
    for (let i = 1; i < panes.length; i++) panes[i].setStretchFactor(0.3);
    compute(true);
  }

  /* Places a plot's values at their bars (shift moves them forward or back). */
  function shifted(v, by) {
    if (!by) return v;
    if (by > 0) return new Array(by).fill(null).concat(v);
    return v.slice(-by);
  }

  function point(b, plot, v, colors, i) {
    const time = i < bars.length ? bars[i].time : timeAt(i);
    const x = v[i];
    if (x == null) return { time };
    const p = { time, value: x };
    if (colors && colors[i]) p.color = alpha(tokens()[colors[i]], b.def.volume ? (dark() ? 0.45 : 0.4) : 0.55);
    else if (b.def.breaks && (i === 0 || v[i - 1] == null || (b.out.period && b.out.period[i] !== b.out.period[i - 1]))) p.color = 'rgba(0,0,0,0)';
    return p;
  }

  /* full: set every point; else update the last one. */
  function compute(full) {
    const n = bars.length;
    const aux = feed();
    for (const b of built) {
      const out = n ? b.def.compute(bars, b.ind, aux) : {};
      const shift = out.shift || {};
      b.out = { period: out.period, colors: out.colors };
      for (const plot of b.def.plots) {
        const key = plot[0];
        const v = shifted(out[key] || [], shift[key]);
        b.out[key] = v;
        const s = b.series[key];
        const colors = out.colors && out.colors[key];
        const m = shift[key] ? v.length : n;
        if (full || !n || shift[key]) {
          const data = [];
          for (let i = 0; i < m; i++) data.push(point(b, plot, v, colors, i));
          s.setData(data);
        } else if (v[n - 1] != null) s.update(point(b, plot, v, colors, n - 1));
      }
    }
  }

  return {
    setList(l) { list = l.filter((x) => DEFS[x.type]); build(); },
    setBars(x, full) { bars = x; compute(full); },
    rebuild: build,
    skipped: () => skipped,
    /* Legend values at bar index i: [{ ind, pane, items: [{ text, color }] }] */
    values(i, mkt, compact) {
      return built.map((b) => {
        const items = [];
        for (const plot of b.def.plots) {
          const key = plot[0];
          const x = b.out && b.out[key] ? b.out[key][i] : null;
          if (x == null) continue;
          let text;
          if (b.def.volume || b.def.volumeFmt) text = compact(x);
          else if (b.def.digits != null) text = x.toFixed(b.def.digits);
          else text = fmtPrice(x, mkt);
          let color = colour(b.ind, plot);
          if (key === 'v') color = tokens()[(b.out.colors && b.out.colors.v[i]) || 't2'];
          if (key === 'hist') color = x >= 0 ? tokens().ok : tokens().no;
          items.push({ text, color });
        }
        return { ind: b.ind, pane: b.pane, items: items.length ? items : [{ text: '\u2013', color: tokens().mu }] };
      });
    },
    /* the shown Volume series and its last value, for its label on the price scale */
    volume() {
      const b = built.find((x) => x.def.volume && !x.ind.hidden);
      const n = bars.length;
      if (!b || !n || !b.series.v) return null;
      return { series: b.series.v, value: bars[n - 1].volume, up: bars[n - 1].close >= bars[n - 1].open };
    },
    destroy: removeAll
  };
}
