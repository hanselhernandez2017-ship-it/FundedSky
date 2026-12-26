/* AREA: book (spec §8, §10.2). Order book (orderbook.js), recent trades (tape.js), depth chart (depth.js) and the desktop
   column's Order Book | Trades tabs with the Both / Bids / Asks switch. Pressing a level or a trade sets store.ticketPrice
   (the ticket uses it as the limit price). Settings are saved by prefs.js. */

import { on } from '../core/dom.js';
import { mountBook } from './orderbook.js';
import { mountTrades } from './tape.js';
import { bookPrefs, setBookPrefs, watchBookPrefs } from './prefs.js';

function viewIcon(top, bottom) {
  return '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3.5h12M2 6h12" stroke="' + top + '" stroke-width="1.6"/><path d="M2 10h12M2 12.5h12" stroke="' + bottom + '" stroke-width="1.6"/></svg>';
}

const VIEWS = [['both', 'Bids And Asks', viewIcon('var(--no)', 'var(--ok)')], ['bids', 'Bids Only', viewIcon('var(--ok)', 'var(--ok)')], ['asks', 'Asks Only', viewIcon('var(--no)', 'var(--no)')]];

/* Desktop column: Order Book | Trades tabs. */
function mountColumn(el, ctx) {
  el.classList.add('bk-col');
  el.innerHTML = '<div class="bk-tabs"><div role="tablist" aria-label="Book and trades"><button role="tab" data-t="book">Order Book</button><button role="tab" data-t="trades">Trades</button></div>'
    + '<div class="bk-views" role="group" aria-label="Book view">' + VIEWS.map(([k, l, ic]) => '<button data-view="' + k + '" aria-label="' + l + '" title="' + l + '">' + ic + '</button>').join('') + '</div></div><div class="bk-body"></div>';
  const body = el.querySelector('.bk-body');
  const views = el.querySelector('.bk-views');
  let tab = 'book';
  let undo = () => {};
  const paint = () => {
    el.querySelectorAll('[data-t]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.t === tab)));
    el.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === bookPrefs().view)));
    views.hidden = tab !== 'book' || bookPrefs().mode === 'depth';
  };
  const show = (t) => {
    undo();
    tab = t;
    body.innerHTML = '<section></section>';
    undo = ctx.mounts.run(t, body.firstElementChild, ctx, { variant: '' });
    paint();
  };
  show('book');
  const offs = [
    on(el, 'click', '[data-t]', (e, b) => show(b.dataset.t)),
    on(el, 'click', '[data-view]', (e, b) => setBookPrefs({ view: b.dataset.view })),
    watchBookPrefs(paint)
  ];
  return () => { undo(); offs.forEach((f) => f()); };
}

export const MOUNTS = { book: mountBook, trades: mountTrades, 'book-column': mountColumn };
