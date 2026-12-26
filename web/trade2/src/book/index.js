/* AREA: book (STARTER). Order book and recent trades. Pressing a book level sets store.ticketPrice (the ticket uses it as the
   limit price). The book lane adds: price grouping (engine.getBook / subscribe 'book' take { group }), size in coin or USD,
   view switch (both / bids / asks), buy-sell imbalance bar, depth chart, flashing on change, rows fitted to the panel height,
   my-order dots, phone side-by-side layout (spec §8, §10.2-5). Book and tape are aria-hidden (too noisy for screen readers). */

import { on, rafThrottle, setText } from '../core/dom.js';
import { price, size, time } from '../core/format.js';

function rowsHtml(n, side) {
  let s = '';
  for (let i = 0; i < n; i++) s += '<div class="bk-r ' + side + '" data-side="' + side + '"><i></i><span class="num" data-p></span><span class="num" data-s></span><span class="num" data-t></span></div>';
  return s;
}

function mountBook(el, ctx, opts) {
  const phone = opts.variant === 'phone';
  el.classList.add('bk');
  let unsub = () => {};
  let N = 0;
  /* the same number of levels on both sides, fitted to the panel height (header 26px, spread row 30px) */
  const fit = () => {
    const row = parseFloat(getComputedStyle(el).getPropertyValue('--row-bk')) || 20;
    return Math.max(5, Math.min(phone ? 9 : 30, Math.floor(((el.clientHeight || (phone ? 336 : 440)) - 58) / 2 / row)));
  };
  function build() {
    N = fit();
    const m = ctx.market();
    unsub();
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<div class="bk-h"><span>Price</span><span>Size (' + m.base + ')</span><span>Total (' + m.base + ')</span></div>'
      + '<div class="bk-asks">' + rowsHtml(N, 'ask') + '</div>'
      + '<div class="bk-mid"><b class="num" data-mid></b><span class="mu num" data-spr></span></div>'
      + '<div class="bk-bids">' + rowsHtml(N, 'bid') + '</div>';
    const asks = [...el.querySelectorAll('.bk-asks .bk-r')].reverse();
    const bids = [...el.querySelectorAll('.bk-bids .bk-r')];
    const paint = rafThrottle((b) => {
      const A = b.asks.slice(0, N);
      const B = b.bids.slice(0, N);
      let ca = 0;
      let cb = 0;
      const cumA = A.map((x) => (ca += x[1]));
      const cumB = B.map((x) => (cb += x[1]));
      const max = Math.max(ca, cb) || 1;
      const fill = (rows, L, cum) => rows.forEach((r, i) => {
        const lv = L[i];
        r.dataset.price = lv ? lv[0] : '';
        setText(r.children[1], lv ? price(lv[0], m) : '');
        setText(r.children[2], lv ? size(lv[1], m) : '');
        setText(r.children[3], lv ? size(cum[i], m) : '');
        r.children[0].style.width = lv ? (cum[i] / max * 100).toFixed(1) + '%' : '0';
      });
      fill(asks, A, cumA);
      fill(bids, B, cumB);
      setText(el.querySelector('[data-mid]'), price(b.mid, m));
      setText(el.querySelector('[data-spr]'), 'Spread ' + price(b.spread, m) + ' (' + (b.spread / b.mid * 100).toFixed(3) + '%)');
    });
    unsub = ctx.engine.subscribe('book', { market: m.id, depth: N }, paint);
  }
  build();
  let rt = null;
  const ro = new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => { if (fit() !== N) build(); }, 120); });
  ro.observe(el);
  const offs = [
    ctx.store.watch('market', build),
    on(el, 'click', '.bk-r', (e, r) => { if (r.dataset.price) ctx.store.set({ ticketPrice: Number(r.dataset.price) }); })
  ];
  return () => { unsub(); ro.disconnect(); clearTimeout(rt); offs.forEach((f) => f()); };
}

function mountTrades(el, ctx) {
  el.classList.add('bk-tr');
  let unsub = () => {};
  async function build() {
    const m = ctx.market();
    unsub();
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<div class="bk-h"><span>Price</span><span>Size (' + m.base + ')</span><span>Time</span></div><div class="bk-list"></div>';
    const list = el.querySelector('.bk-list');
    const row = (t) => '<div class="bk-t"><span class="num ' + (t.side === 'buy' ? 'up' : 'dn') + '">' + price(t.price, m) + '</span><span class="num">' + size(t.size, m) + '</span><span class="num mu">' + time(t.time) + '</span></div>';
    const first = await ctx.engine.getTrades({ market: m.id, limit: 40 });
    list.innerHTML = first.map(row).join('');
    unsub = ctx.engine.subscribe('trades', { market: m.id }, (fresh) => {
      list.insertAdjacentHTML('afterbegin', fresh.map(row).join(''));
      while (list.children.length > 60) list.lastElementChild.remove();
    });
  }
  build();
  const off = ctx.store.watch('market', build);
  return () => { unsub(); off(); };
}

/* Desktop column: Order Book | Trades tabs. */
function mountColumn(el, ctx) {
  el.classList.add('bk-col');
  el.innerHTML = '<div class="bk-tabs" role="tablist" aria-label="Book and trades"><button role="tab" data-t="book" aria-selected="true">Order Book</button><button role="tab" data-t="trades" aria-selected="false">Trades</button></div><div class="bk-body"></div>';
  const body = el.querySelector('.bk-body');
  let undo = () => {};
  const show = (t) => {
    undo();
    el.querySelectorAll('[data-t]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.t === t)));
    body.innerHTML = '<section></section>';
    undo = ctx.mounts.run(t, body.firstElementChild, ctx, { variant: '' });
  };
  show('book');
  const off = on(el, 'click', '[data-t]', (e, b) => show(b.dataset.t));
  return () => { undo(); off(); };
}

export const MOUNTS = { book: mountBook, trades: mountTrades, 'book-column': mountColumn };
