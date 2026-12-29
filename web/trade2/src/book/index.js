/* AREA: book (spec §8, §10.2). Order book (orderbook.js), recent trades (tape.js), depth chart (depth.js), positioning
   (positioning.js) and the desktop column's Book | Trades | Depth | Info tabs. Both / Bids / Asks is in the grouping chip's menu (menu.js). Pressing a level or a trade sets store.ticketPrice
   (the ticket uses it as the limit price). Settings are saved by prefs.js. */

import { on } from '../core/dom.js';
import { mountBook } from './orderbook.js';
import { mountTrades } from './tape.js';
import { mountPositioning } from './positioning.js';
import { bookPrefs, setBookPrefs } from './prefs.js';

const TABS = [['book', 'Book'], ['trades', 'Trades'], ['depth', 'Depth'], ['info', 'Info']];

/* Desktop column: Book | Trades | Depth | Info tabs, with the open tab's grouping and unit chips at the right of the bar. */
function mountColumn(el, ctx) {
  el.classList.add('bk-col');
  el.innerHTML = '<div class="bk-tabs"><div role="tablist" aria-label="Book and trades">' + TABS.map(([k, l]) => '<button role="tab" data-t="' + k + '">' + l + '</button>').join('') + '</div>'
    + '<div class="bk-tools"></div></div><div class="bk-body"></div>';
  const body = el.querySelector('.bk-body');
  const slot = el.querySelector('.bk-tools');
  let undo = () => {};
  const show = (tab) => {
    undo();
    slot.innerHTML = '';
    el.querySelectorAll('[data-t]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.t === tab)));
    if (tab === 'book' || tab === 'depth') setBookPrefs({ mode: tab });
    body.innerHTML = '<section></section>';
    undo = ctx.mounts.run(tab === 'trades' ? 'trades' : tab === 'info' ? 'positioning' : 'book', body.firstElementChild, ctx, { variant: '', mode: tab, toolsSlot: slot });
  };
  show(bookPrefs().mode === 'depth' ? 'depth' : 'book');
  const off = on(el, 'click', '[data-t]', (e, b) => show(b.dataset.t));
  return () => { undo(); off(); };
}

export const MOUNTS = { book: mountBook, trades: mountTrades, positioning: mountPositioning, 'book-column': mountColumn };
