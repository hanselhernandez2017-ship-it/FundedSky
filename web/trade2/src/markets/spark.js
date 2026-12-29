/* Small SVG and bar graphics shared by markets/ and accounts/: the equity graph and the 24h range bar. SVG takes its colours from
   CSS variables, so a theme switch needs no redraw. Market lists show numbers only (no price sparklines). */

export const REFRESH_MS = 15000;

/* values -> "x,y x,y ..." inside w x h with 1.5px of breathing room. */
function points(values, w, h, lo, hi) {
  const span = hi - lo || 1;
  const step = values.length > 1 ? w / (values.length - 1) : 0;
  return values.map((v, i) => (i * step).toFixed(1) + ',' + (h - 1.5 - (v - lo) / span * (h - 3)).toFixed(1)).join(' ');
}

/* A line with a soft fill under it. opts: { w, h, tone: 'up'|'dn', guides: [{ value, cls }] } (guides are dashed lines). */
export function sparkSvg(values, { w = 64, h = 22, tone = 'up', guides = [] } = {}) {
  if (!values || values.length < 2) return '';
  const all = values.concat(guides.map((g) => g.value));
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const flat = hi === lo;
  const pts = points(values, w, h, flat ? lo - 1 : lo, flat ? hi + 1 : hi);
  const lines = guides.map((g) => { const y = (h - 1.5 - (g.value - lo) / (hi - lo || 1) * (h - 3)).toFixed(1); return '<line class="' + g.cls + '" x1="0" y1="' + y + '" x2="' + w + '" y2="' + y + '"/>'; }).join('');
  return '<svg class="spk ' + tone + '" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" aria-hidden="true">' + lines
    + '<polygon points="0,' + h + ' ' + pts + ' ' + w + ',' + h + '"/><polyline points="' + pts + '"/></svg>';
}

/* 24h low to high with a marker at the current price. */
export const RANGE_HTML = '<span class="mk-range" aria-hidden="true"><i></i><em></em></span>';

export function paintRange(el, t) {
  if (!el) return;
  const span = t.high24h - t.low24h;
  const at = span > 0 ? Math.max(0, Math.min(1, (t.last - t.low24h) / span)) : 0.5;
  const x = (at * 100).toFixed(1) + '%';
  el.firstElementChild.style.width = x;
  el.lastElementChild.style.left = x;
}
