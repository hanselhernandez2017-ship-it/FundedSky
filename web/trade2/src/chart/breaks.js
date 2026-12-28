/* Session breaks: a dashed vertical line before the first bar of each UTC day (intraday timeframes only). */
export function createBreaks({ chart, getBars, isOn, color }) {
  let series = null;
  let request = () => {};
  const view = {
    zOrder: () => 'bottom',
    renderer: () => ({
      draw(target) {
        const bars = getBars();
        const r = chart.timeScale().getVisibleLogicalRange();
        if (!isOn() || !r || bars.length < 2 || bars[bars.length - 1].time - bars[bars.length - 2].time >= 86400) return;
        target.useMediaCoordinateSpace(({ context: c, mediaSize }) => {
          c.save();
          c.strokeStyle = color();
          c.lineWidth = 1;
          c.setLineDash([3, 4]);
          const from = Math.max(1, Math.floor(r.from));
          const to = Math.min(bars.length - 1, Math.ceil(r.to));
          for (let i = from; i <= to; i++) {
            if (Math.floor(bars[i].time / 86400) === Math.floor(bars[i - 1].time / 86400)) continue;
            const x = chart.timeScale().logicalToCoordinate(i);
            const x0 = chart.timeScale().logicalToCoordinate(i - 1);
            if (x == null || x0 == null) continue;
            const mid = Math.round((x + x0) / 2) + 0.5;
            c.beginPath();
            c.moveTo(mid, 0);
            c.lineTo(mid, mediaSize.height);
            c.stroke();
          }
          c.restore();
        });
      }
    })
  };
  const prim = { attached(p) { request = p.requestUpdate; }, detached() { request = () => {}; }, paneViews: () => [view], updateAllViews() {} };
  return {
    attach(s) {
      if (series) { try { series.detachPrimitive(prim); } catch (e) { /* ignore */ } }
      series = s;
      if (s) s.attachPrimitive(prim);
    },
    refresh: () => request()
  };
}
