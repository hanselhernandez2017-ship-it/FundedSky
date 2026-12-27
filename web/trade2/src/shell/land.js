/* Landscape chart on a phone (spec §10.8). No remount: the chart's own panel is fixed over the whole screen with CSS, and this
   adds the left (symbol, price, change) and right (Exit) parts of one header row beside the chart's toolbar, plus compact
   Buy / Sell buttons. It turns on by itself when a phone is turned sideways on the Chart tab, or from the rotate button (store
   key 'landscape', which a chart toolbar may set too). iPhone cannot lock orientation, so in portrait it asks to turn the phone. */

import { h, on, setText, esc } from '../core/dom.js';
import { price, pct } from '../core/format.js';
import { ICON } from '../core/icons.js';

export const HANDHELD_LAND = '(orientation: landscape) and (max-height: 500px) and (pointer: coarse)';

export function initLandscape(root, ctx, openTicket) {
  const mq = matchMedia(HANDHELD_LAND);
  let ui = null;
  let undo = () => {};
  let dismissed = false;

  const wanted = (s) => s.layout === 'phone' && s.screen === 'trade' && s.phoneTab !== 'book' && s.phoneTab !== 'trades' && s.phoneTab !== 'market-info' && (!!s.landscape || (mq.matches && !dismissed));

  function off() {
    undo();
    undo = () => {};
    if (ui) ui.remove();
    ui = null;
    document.documentElement.classList.remove('t2-landon');
    const app = root.querySelector('.t2');
    if (app) app.classList.remove('t2-land', 't2-turn');
  }

  function start() {
    const app = root.querySelector('.t2');
    const m = ctx.market();
    if (!app || !m) return;
    off();
    app.classList.add('t2-land');
    document.documentElement.classList.add('t2-landon');
    ui = h('<div class="t2-landui"><div class="t2-landl"><button class="t2-landm" aria-label="Change market, now ' + esc(m.id) + '"><b>' + esc(m.id) + '</b>' + ICON.chev + '</button><b class="fig" data-k="p"></b><span class="fig t2-chg" data-k="c"></span></div>'
      + '<button class="btn sm t2-landx">Exit</button><div class="t2-turnmsg" role="status">Turn Your Phone For A Wider Chart</div>'
      + '<div class="t2-landact"><button class="t2-buy" data-side="buy">Buy</button><button class="t2-sell" data-side="sell">Sell</button></div></div>');
    app.appendChild(ui);
    const left = ui.querySelector('.t2-landl');
    const ro = new ResizeObserver(() => app.style.setProperty('--landl', left.offsetWidth + 'px'));
    ro.observe(left);
    let last = null;
    const unsub = ctx.engine.subscribe('ticker', { market: m.id }, (t) => {
      const p = left.querySelector('[data-k="p"]');
      const c = left.querySelector('[data-k="c"]');
      setText(p, price(t.last, m));
      if (last != null && t.last !== last) p.className = 'fig ' + (t.last > last ? 'up' : 'dn');
      last = t.last;
      setText(c, pct(t.change24hPct));
      c.className = 'fig t2-chg ' + (t.change24hPct >= 0 ? 'up' : 'dn');
    });
    const offs = [
      on(ui, 'click', '.t2-landx', () => { if (mq.matches) dismissed = true; ctx.store.set({ landscape: false }); sync(); }),
      on(ui, 'click', '.t2-landm', () => ctx.router.go('markets')),
      on(ui, 'click', '[data-side]', (e, b) => openTicket(b.dataset.side))
    ];
    undo = () => { offs.forEach((f) => f()); unsub(); ro.disconnect(); };
    turn();
  }

  function turn() {
    const app = root.querySelector('.t2');
    if (app) app.classList.toggle('t2-turn', !!ui && innerHeight > innerWidth);
  }

  function sync() {
    const want = wanted(ctx.store.get());
    const have = !!ui && root.contains(ui);
    if (want && !have) start();
    else if (!want && ui) off();
    else turn();
  }

  const rotate = () => {
    if (!mq.matches) dismissed = false;
    sync();
  };
  const escKey = (e) => { if (e.key === 'Escape' && ui && !document.documentElement.classList.contains('t2-locked')) ui.querySelector('.t2-landx').click(); };
  mq.addEventListener('change', rotate);
  addEventListener('resize', turn);
  addEventListener('keydown', escKey);
  const offs = [
    ctx.store.watch(['landscape', 'phoneTab'], sync),
    ctx.store.watch('market', () => { if (ui) { off(); sync(); } })
  ];

  return {
    /* call after every render of the shell */
    sync,
    reset: () => { off(); ctx.store.set({ landscape: false }); },
    destroy: () => { off(); offs.forEach((f) => f()); mq.removeEventListener('change', rotate); removeEventListener('resize', turn); removeEventListener('keydown', escKey); }
  };
}
