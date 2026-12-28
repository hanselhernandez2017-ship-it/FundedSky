/* Recent trades (spec §8.2): price in the taker side's colour, size, time. Prints of $100k or more are tinted; a new row
   fades in (no sliding). Pressing a row sets the ticket's limit price. */

import { on, setText, esc } from '../core/dom.js';
import { price, timeUtc } from '../core/format.js';
import { watchBookPrefs } from './prefs.js';
import { unitOf, unitName, amount, pickPrice, watchStale } from './common.js';
import { menuHtml, bindMenus } from './menu.js';
import { setBookPrefs } from './prefs.js';

const BIG_USD = 100000;

export function mountTrades(el, ctx, opts) {
  const max = opts.variant === 'phone' ? 40 : 50;
  el.classList.add('bk-tr');
  let undo = [];
  let gen = 0;
  const stop = () => { undo.forEach((f) => f()); undo = []; };
  const slot = opts.toolsSlot || null;

  async function build() {
    const my = ++gen;
    stop();
    const m = ctx.market();
    const unit = unitOf(ctx);
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<div class="bk-h"><span>Price</span><span>Size' + (slot || (unit !== 'usd' && m.base.length > 6) ? '' : ' (' + esc(unitName(m, unit)) + ')') + '</span><span>Time (UTC)</span></div><div class="bk-list"></div><div class="bk-stale pill wa" hidden></div>';
    const list = el.querySelector('.bk-list');
    if (slot) slot.innerHTML = menuHtml('unit', 'Size Unit', unitName(m, unit), [['Size Unit', [['coin', m.base, unit === 'coin'], ['usd', 'USD', unit === 'usd']]]]);
    const row = (t, fresh) => '<div class="bk-t ' + t.side + (t.price * t.size >= BIG_USD ? ' big' : '') + (fresh ? ' new' : '') + '" data-price="' + t.price + '"><span class="num ' + (t.side === 'buy' ? 'up' : 'dn') + '" title="' + (t.side === 'buy' ? 'Buy' : 'Sell') + '">' + price(t.price, m) + '</span><span class="num">' + amount(t.size, t.price, m, unit) + '</span><span class="num mu">' + timeUtc(t.time) + '</span></div>';
    const first = await ctx.engine.getTrades({ market: m.id, limit: max });
    if (my !== gen) return;
    list.innerHTML = first.map((t) => row(t, false)).join('') || '<p class="bk-none mu">No Trades Yet</p>';
    undo.push(ctx.engine.subscribe('trades', { market: m.id }, (fresh) => {
      const none = list.querySelector('.bk-none');
      if (none) none.remove();
      list.insertAdjacentHTML('afterbegin', fresh.slice(0, max).map((t) => row(t, true)).join(''));
      while (list.children.length > max) list.lastElementChild.remove();
    }));
    const stale = el.querySelector('.bk-stale');
    undo.push(watchStale(ctx, m.id, (text) => { stale.hidden = !text; setText(stale, text); el.classList.toggle('stale', !!text); }));
  }

  const offs = [
    on(el, 'click', '.bk-t', (e, r) => pickPrice(ctx, Number(r.dataset.price))),
    watchBookPrefs((s, patch) => { if ('unit' in patch) build(); }),
    ctx.store.watch(['market', 'feed'], build),
    slot ? bindMenus(slot, (key, val) => setBookPrefs({ unit: val })) : () => {}
  ];
  build();
  return () => { gen++; stop(); offs.forEach((f) => f()); if (slot) slot.innerHTML = ''; };
}
