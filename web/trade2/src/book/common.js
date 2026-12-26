/* Shared by the book, the tape and the depth chart. */

import { num, size, compactUsd } from '../core/format.js';
import { bookPrefs } from './prefs.js';

export function unitOf(ctx) {
  return bookPrefs().unit || (ctx.store.get().prefs.sizeUnit === 'usd' ? 'usd' : 'coin');
}

/* A size in the chosen unit: coin with the market's size decimals, or whole dollars (compact from $10M). */
export function amount(qty, px, market, unit) {
  if (unit !== 'usd') return size(qty, market);
  const v = qty * px;
  return v >= 1e7 ? compactUsd(v).slice(1) : num(v, v < 100 ? 2 : 0);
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
    fn(halted ? 'Market Paused' : state === 'reconnecting' ? 'Reconnecting' : state === 'paused' || state === 'down' ? 'Prices Paused' : '');
  };
  const offT = ctx.engine.subscribe('ticker', { market }, (t) => {
    const h = t.status === 'halted';
    if (h !== halted) { halted = h; run(); }
  });
  const offS = ctx.store.watch('conn', run);
  run();
  return () => { offT(); offS(); };
}
