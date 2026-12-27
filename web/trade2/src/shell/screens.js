/* The phone screens' own parts: the compact price in the sticky header once the price block has scrolled away (spec §10.2-2),
   and the Trading Settings of the Account sheet and screen (spec §6.2, §10.7). */

import { setText } from '../core/dom.js';
import { price, pct } from '../core/format.js';
import { tradingHtml, initTrading } from './settings.js';

export function initMiniPrice(root, ctx) {
  const head = root.querySelector('.t2-phd');
  const block = root.querySelector('.t2-pprice');
  if (!head || !block) return () => {};
  const p = head.querySelector('[data-mini="p"]');
  const c = head.querySelector('[data-mini="c"]');
  let unsub = () => {};
  const watch = () => {
    unsub();
    const m = ctx.market();
    let last = null;
    unsub = ctx.engine.subscribe('ticker', { market: m.id }, (t) => {
      setText(p, price(t.last, m));
      if (last != null && t.last !== last) p.className = 'fig ' + (t.last > last ? 'up' : 'dn');
      last = t.last;
      setText(c, pct(t.change24hPct));
      c.className = 'fig ' + (t.change24hPct >= 0 ? 'up' : 'dn');
    });
  };
  watch();
  let queued = false;
  const check = () => {
    queued = false;
    head.classList.toggle('min', block.getBoundingClientRect().bottom <= head.offsetHeight + 4);
  };
  const scroll = () => { if (!queued) { queued = true; requestAnimationFrame(check); } };
  addEventListener('scroll', scroll, { passive: true });
  const off = ctx.store.watch(['market', 'feed'], watch);
  return () => { unsub(); off(); removeEventListener('scroll', scroll); };
}

/* the Account sheet and screen show the same Trading Settings as the sheet from the ⋯ menu (settings.js) */
export function settingsHtml(ctx) {
  return tradingHtml(ctx, ctx.store.get().layout);
}

export function initSettings(root, ctx) {
  return initTrading(root, ctx);
}
