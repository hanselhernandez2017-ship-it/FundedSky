/* Shared by the book, the tape and the depth chart. */

import { num, size } from '../core/format.js';
import { bookPrefs } from './prefs.js';

export function unitOf(ctx) {
  return bookPrefs().unit || (ctx.store.get().prefs.sizeUnit === 'usd' ? 'usd' : 'coin');
}

/* A size in the chosen unit, one style per column: coin with the market's size decimals, or whole dollars. */
export function amount(qty, px, market, unit) {
  return unit !== 'usd' ? size(qty, market) : num(qty * px, 0);
}

export function unitName(market, unit) {
  return unit === 'usd' ? 'USD' : market.base;
}

/* Sets the ticket's limit price. Cleared first so pressing the same price twice still counts. */
export function pickPrice(ctx, price) {
  if (!(price > 0)) return;
  if (ctx.store.get().ticketPrice === price) ctx.store.set({ ticketPrice: null });
  ctx.store.set({ ticketPrice: price });
}

export function reducedMotion() {
  return matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/* Calls fn(text) with the reason prices are not moving ('' when they are). Returns a cleanup. */
export function watchStale(ctx, market, fn) {
  let halted = false;
  const run = () => {
    const c = ctx.store.get().conn;
    const state = c ? c.state : 'live';
    const a = ctx.store.get().session.signedIn ? ctx.account() : null;
    fn(halted ? (a && a.stop === 'halt' ? 'Trading Halted' : 'Market Paused') : state === 'reconnecting' ? 'Reconnecting' : state === 'paused' || state === 'down' ? 'Prices Paused' : '');
  };
  const offT = ctx.engine.subscribe('ticker', { market }, (t) => {
    const h = t.status === 'halted';
    if (h !== halted) { halted = h; run(); }
  });
  const offS = ctx.store.watch(['conn', 'accounts', 'accountId'], run);
  run();
  return () => { offT(); offS(); };
}
