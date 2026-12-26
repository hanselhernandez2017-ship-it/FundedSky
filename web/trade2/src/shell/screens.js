/* The phone screens' own parts: the compact price in the sticky header once the price block has scrolled away (spec §10.2-2),
   the desktop top bar's account figures, and the Account screen's ticket settings (spec §6.2, §10.7). */

import { on, setText } from '../core/dom.js';
import { price, pct, usd, tone } from '../core/format.js';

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
      if (last != null && t.last !== last) p.className = 'num ' + (t.last > last ? 'up' : 'dn');
      last = t.last;
      setText(c, pct(t.change24hPct));
      c.className = 'num ' + (t.change24hPct >= 0 ? 'up' : 'dn');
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
  const off = ctx.store.watch('market', watch);
  return () => { unsub(); off(); removeEventListener('scroll', scroll); };
}

/* desktop top bar: today's PnL and what is available, next to the account switcher */
export function initSummary(root, ctx) {
  const el = root.querySelector('[data-sum]');
  if (!el) return () => {};
  el.innerHTML = '<span><span>Today\u2019s PnL</span><b class="num" data-k="today"></b></span><span><span>Available</span><b class="num" data-k="avail"></b></span>';
  const paint = () => {
    const a = ctx.account();
    el.hidden = !a;
    if (!a) return;
    const t = el.querySelector('[data-k="today"]');
    setText(t, usd(a.todayPnl, { sign: true }));
    t.className = 'num ' + tone(a.todayPnl);
    setText(el.querySelector('[data-k="avail"]'), usd(a.available));
  };
  paint();
  return ctx.store.watch(['accounts', 'accountId'], paint);
}

const SWITCHES = [['confirmOrders', 'Confirm Orders', 'Check every order before it is sent'], ['orderLines', 'Show Order Lines On Chart', 'Positions, orders, TP and SL'], ['flash', 'Flash Prices', 'A short tint when the price moves']];

export function settingsHtml(prefs) {
  const p = prefs || {};
  return '<section class="t2-card t2-set" aria-label="Trading settings"><h2>Trading Settings</h2>'
    + SWITCHES.map(([k, l, d]) => '<button class="t2-sw" role="switch" aria-checked="' + (p[k] !== false) + '" data-pref="' + k + '"><span><b>' + l + '</b><span class="mu">' + d + '</span></span><i aria-hidden="true"></i></button>').join('')
    + '<div class="t2-prow"><span>Default Size Unit</span><div class="t2-seg" role="group" aria-label="Default size unit"><button data-unit="coin" aria-pressed="' + (p.sizeUnit !== 'usd') + '">Coin</button><button data-unit="usd" aria-pressed="' + (p.sizeUnit === 'usd') + '">USD</button></div></div></section>';
}

export function initSettings(root, ctx) {
  const set = (patch) => ctx.store.set({ prefs: { ...ctx.store.get().prefs, ...patch } });
  const offs = [
    on(root, 'click', '[data-pref]', (e, b) => {
      const v = b.getAttribute('aria-checked') !== 'true';
      b.setAttribute('aria-checked', String(v));
      set({ [b.dataset.pref]: v });
    }),
    on(root, 'click', '[data-unit]', (e, b) => {
      set({ sizeUnit: b.dataset.unit });
      root.querySelectorAll('[data-unit]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    })
  ];
  return () => offs.forEach((f) => f());
}
