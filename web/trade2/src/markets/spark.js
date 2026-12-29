/* The 24h range bar, shared by the market header and info panel. There are no small graphs: market lists show numbers only and
   the account views have none (owner, Dec 28 2026). */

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
