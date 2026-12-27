/* Asset logos. coinIcon(market | base, size?) returns an HTML string: the bundled logo for crypto (cryptocurrency-icons,
   CC0-1.0, owner approved 2026-12-26) or a drawn FundedSky glyph for stocks, indices, commodities and coins the set does
   not have. No company logos. Every area shows asset logos through this one function. size in px (default 20); a caller's
   CSS may override it with --ci. The glyph colours come from core/coins.css, so they only paint inside the page. */
import { esc } from './dom.js';
import { LOGOS } from './coins/logos.js';

const text = (s, size, y) => '<text x="16" y="' + y + '" font-size="' + size + '" text-anchor="middle">' + esc(s) + '</text>';
const metal = (symbol) => text(symbol, 14, 18) + '<path d="M11.5 22h9l2 4h-13z"/>';
const DROP = 'M16 6.5c3.6 4.7 7 8.7 7 12.3a7 7 0 0 1-14 0c0-3.6 3.4-7.6 7-12.3z';
const FLAME = 'M17 5.500c.6 4-1.600 5.600-3.400 7.700-1.700 1.900-3.100 3.800-3.100 6.400a6.800 6.800 0 0 0 13.600.200c0-2.600-1.100-4.700-2.600-6.200-.200 1.700-.900 2.800-2.100 3.400.600-4.300-.400-8.400-2.400-11.500z';

/* base -> [tint class, drawing] */
const stock = (s) => ['stk', text(s, 14, 21)];
const index = (s) => ['idx', text(s, s.length > 2 ? 12.5 : 15, s.length > 2 ? 20.3 : 21.2)];
const GLYPHS = {
  AAPL: stock('AA'), AMZN: stock('AM'), COIN: stock('CO'), META: stock('ME'), MSFT: stock('MS'), NVDA: stock('NV'), TSLA: stock('TS'),
  US30: index('30'), US500: index('500'), XYZ100: index('100'), DE40: index('40'), MEGAPRICE: index('M'),
  GOLD: ['au', metal('Au')], SILVER: ['ag', metal('Ag')], PLATINUM: ['pt', metal('Pt')], COPPER: ['cu', metal('Cu')],
  CL: ['oil', '<path d="' + DROP + '"/>'],
  BRENTOIL: ['oil', '<path d="' + DROP + '"/><text class="cut" x="16" y="23" font-size="11" text-anchor="middle">B</text>'],
  NATGAS: ['gas', '<path d="' + FLAME + '"/>']
};

const own = (o, k) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);

export function coinIcon(m, size = 20) {
  const base = String(typeof m === 'string' ? m.replace(/^[A-Z0-9]+-(?=[A-Z0-9]+-PERP$)|-(?:USD|PERP)$/g, '') : (m && m.base) || '?').toUpperCase();
  let cls = '';
  let svg = own(LOGOS, base);
  if (!svg) {
    const g = own(GLYPHS, base) || ['cry', text(base.slice(0, 2), 14, 21)];
    cls = ' g ci-' + g[0];
    svg = '<svg viewBox="0 0 32 32" focusable="false"><circle cx="16" cy="16" r="16"/>' + g[1] + '</svg>';
  }
  return '<span class="coin-ic' + cls + '" style="width:var(--ci,' + size + 'px);height:var(--ci,' + size + 'px)" data-coin="' + esc(base) + '" aria-hidden="true">' + svg + '</span>';
}
