/* Asset logos. coinIcon(market | base, size?) returns an HTML string: the bundled logo for crypto (cryptocurrency-icons,
   CC0-1.0, owner approved 2026-12-26) or a drawn FundedSky glyph for stocks, indices and commodities, falling back to a
   lettered circle. Every area shows asset logos through this one function. size in px (default 20). */
import { esc } from './dom.js';

export function coinIcon(m, size = 20) {
  const base = typeof m === 'string' ? m.replace(/-USD$/, '') : (m && m.base) || '?';
  return '<span class="coin-ic" style="--ci:' + size + 'px" aria-hidden="true">' + esc(base.slice(0, 1)) + '</span>';
}
