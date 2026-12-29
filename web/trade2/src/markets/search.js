/* Market search and sorting (spec §9). score() ranks a market against what was typed: symbol first, then name, then letters
   in order ("gld" finds GOLD, "etherum" finds Ethereum). 0 means no match. */

import { pairName } from '../core/format.js';
const squash = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

/* Letters of q in order inside text, starting at position from. Returns the number of skipped letters, or -1. */
function gaps(q, text, from) {
  let at = from;
  let skipped = 0;
  for (let i = 1; i < q.length; i++) {
    const n = text.indexOf(q[i], at + 1);
    if (n < 0) return -1;
    skipped += n - at - 1;
    at = n;
  }
  return skipped;
}

export function score(query, m) {
  const q = squash(query);
  if (!q) return 1;
  const sym = squash(m.base);
  const full = squash(m.id);
  const name = squash(m.name);
  const words = String(m.name).toLowerCase().split(/\s+/);
  if (sym === q || full === q || squash(pairName(m.id)) === q) return 1000;
  if (sym.startsWith(q)) return 900 - sym.length;
  if (full.startsWith(q)) return 880;
  if (name.startsWith(q)) return 800;
  if (words.some((w) => squash(w).startsWith(q))) return 780;
  if (sym.includes(q)) return 700;
  if (q.length >= 2 && name.includes(q)) return 600;
  if (q.length < 3) return 0;
  const gs = sym[0] === q[0] ? gaps(q, sym, 0) : -1;
  if (gs >= 0 && gs <= 2) return 400 - gs;
  const gn = name[0] === q[0] ? gaps(q, name, 0) : -1;
  if (gn >= 0 && gn <= 1) return 300 - gn;
  return 0;
}

/* Sortable columns: key -> value from (market, ticker). */
export const SORT = {
  market: (m) => m.base,
  last: (m, t) => t.last,
  chg: (m, t) => t.change24hPct,
  vol: (m, t) => t.volume24h,
  fund: (m, t) => t.funding,
  oi: (m, t) => t.openInterest,
  cap: (m, t) => t.cap
};

export function sortMarkets(list, tickers, key, dir) {
  const val = (m) => SORT[key](m, tickers.get(m.id) || {});
  return list.sort((a, b) => {
    const x = val(a);
    const y = val(b);
    if (typeof x === 'string') return x.localeCompare(y) * dir;
    return ((x || 0) - (y || 0)) * dir;
  });
}
