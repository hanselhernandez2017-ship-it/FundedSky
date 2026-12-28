/* Price-scale tick labels and horizontal grid lines, drawn by us so the tags on the scale can hide the tick labels they
   would half-cover (TradingView behaviour; polish §4.1 "tags must not overlap"). Lightweight Charts gives no way to hide
   one tick label, so on the main pane its own tick text is transparent and its horizontal grid is off; this one series
   primitive draws both instead:
   - grid lines (pane view, zOrder bottom: under the candles), 1px --ln2;
   - tick labels (price axis views with a clear background, Mona 11px --mu), hidden within 7px of a tag.
   Only in the normal price scale. Log and Percent scales use the library's own ticks (index.js scaleMode()). */

const CLEAR = 'rgba(0,0,0,0)';
const STEPS = [1, 2, 2.5, 5, 10];

/* Nice tick step for `range` price units over `px` pixels with at least `gap` pixels between ticks. */
export function tickStep(range, px, gap) {
  if (!(range > 0) || !(px > 0)) return 0;
  const raw = (range * gap) / px;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of STEPS) if (m * mag >= raw) return m * mag;
  return 10 * mag;
}

/* createScale({ chart, tokens, fmtPrice, isPhone, tagBoxes }) -> { attach(series), setOn(v), refresh() } */
export function createScale(o) {
  let series = null;
  let on = true;
  let lines = true;
  let requestUpdate = () => {};
  let ticks = [];
  let views = [];

  const grid = {
    zOrder: () => 'bottom',
    renderer: () => ({
      draw(target) {
        if (!on || !lines || !ticks.length) return;
        target.useBitmapCoordinateSpace(({ context: c, bitmapSize, verticalPixelRatio: vr }) => {
          c.fillStyle = o.tokens().ln2;
          const lw = Math.max(1, Math.floor(vr));
          for (const t of ticks) c.fillRect(0, Math.round(t.y * vr) - Math.floor(lw / 2), bitmapSize.width, lw);
        });
      }
    })
  };

  function view(t) {
    return { coordinate: () => t.y, text: () => t.text, textColor: () => o.tokens().mu, backColor: () => CLEAR, visible: () => t.vis, tickVisible: () => false };
  }

  function compute() {
    ticks = [];
    views = [];
    if (!on || !series) return;
    const p0 = o.chart.panes()[0];
    const ph = p0 ? p0.getHeight() : 0;
    const hi = series.coordinateToPrice(0);
    const lo = series.coordinateToPrice(ph);
    if (hi == null || lo == null || !(ph > 0)) return;
    const step = tickStep(hi - lo, ph, o.isPhone() ? 44 : 40);
    if (!step) return;
    const boxes = o.tagBoxes();
    const n0 = Math.ceil(lo / step);
    const n1 = Math.floor(hi / step);
    if (n1 - n0 > 60) return;
    for (let n = n0; n <= n1; n++) {
      const price = n * step;
      const y = series.priceToCoordinate(price);
      if (y == null) continue;
      const vis = y > 6 && y < ph - 6 && !boxes.some((b) => y + 7 > b.top && y - 7 < b.bottom);
      ticks.push({ price, y, text: o.fmtPrice(price), vis });
    }
    views = ticks.map(view);
  }

  const prim = {
    attached(p) { requestUpdate = p.requestUpdate; },
    detached() { requestUpdate = () => {}; },
    paneViews: () => [grid],
    priceAxisViews: () => views,
    updateAllViews: compute
  };

  return {
    attach(s) {
      if (series) { try { series.detachPrimitive(prim); } catch (e) { /* ignore */ } }
      series = s;
      if (s) s.attachPrimitive(prim);
    },
    setOn(v) { on = !!v; compute(); requestUpdate(); },
    setGrid(v) { lines = !!v; requestUpdate(); },
    refresh() { requestUpdate(); }
  };
}
