/* Bits shared by the header and the picker: coin glyph and the favourite star (store key 'favs', saved). Star is --sky. */

import { esc } from '../core/dom.js';
import { coinIcon } from '../core/coins.js';
import { ICON } from '../core/icons.js';

export function glyph(m) {
  return '<span class="mk-ic" aria-hidden="true">' + coinIcon(m, 32) + '</span>';
}

export function starLabel(isOn, id) {
  return (isOn ? 'Remove ' + id + ' From' : 'Add ' + id + ' To') + ' Watchlist';
}

export function starBtn(ctx, id) {
  const isOn = ctx.store.get().favs.includes(id);
  return '<button class="mk-star" data-star="' + esc(id) + '" aria-pressed="' + isOn + '" aria-label="' + esc(starLabel(isOn, id)) + '">' + (isOn ? ICON.staron : ICON.star) + '</button>';
}

/* Updates a star in place, so keyboard focus stays on it. */
export function paintStar(ctx, btn) {
  const id = btn.dataset.star;
  const isOn = ctx.store.get().favs.includes(id);
  if (btn.getAttribute('aria-pressed') === String(isOn)) return;
  btn.setAttribute('aria-pressed', String(isOn));
  btn.setAttribute('aria-label', starLabel(isOn, id));
  btn.innerHTML = isOn ? ICON.staron : ICON.star;
}

export function toggleFav(ctx, id) {
  const f = ctx.store.get().favs;
  ctx.store.set({ favs: f.includes(id) ? f.filter((x) => x !== id) : f.concat(id) });
}

/* The most leverage the account on screen may use on a market: the leverage drawer's number (getLeverage), so the header never
   shows the exchange's own maximum above the account's cap. Signed out, or a market the account cannot trade: the market's. */
export async function accountMaxLev(ctx, m) {
  const s = ctx.store.get();
  if (!s.session.signedIn || !s.accountId) return m.maxLeverage;
  try {
    const l = await ctx.engine.getLeverage({ accountId: s.accountId, market: m.id });
    return l && l.max > 0 ? l.max : m.maxLeverage;
  } catch (e) { return m.maxLeverage; }
}

export const STATUS_WORD = { halted: 'Halted', 'close-only': 'Close Only' };

export const CATEGORY_WORD = { crypto: 'Crypto', stocks: 'Stocks', indices: 'Indices', metals: 'Metals', energy: 'Energy' };

export const TIPS = {
  mark: 'Mark price: used for unrealized PnL, liquidation and TP / SL triggers.',
  index: 'Oracle price: the reference index the mark price follows.',
  chg: 'Price change over the last 24 hours.',
  vol: 'Value traded in this market over the last 24 hours, in USD.',
  oi: 'Total value of open positions in this market, in USD.',
  fund: 'Funding is paid or received every hour on open positions. When the rate is positive, longs pay shorts. When it is negative, shorts pay longs.'
};
