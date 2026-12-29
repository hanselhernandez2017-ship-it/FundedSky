/* News tab: headlines from GET /api/trade/news (server/trade/news.js). A row is a link to the publisher's page, opened in a new
   tab. Source chips filter. Times are the trader's own. */

import { esc, on } from '../core/dom.js';
import { poll, skeleton, empty, failed, hhmm, shortDay, dayKey } from './load.js';

/* kept for the length of the visit */
const view = { source: '', sources: [] };

export function newsView(el, ctx) {
  let job = null;
  el.innerHTML = '<div class="fd-chips" role="group" aria-label="News source"></div><div class="fd-list"></div>';
  const chips = el.querySelector('.fd-chips');
  const list = el.querySelector('.fd-list');

  function paintChips() {
    const had = chips.contains(document.activeElement);
    const html = [{ id: '', name: 'All' }].concat(view.sources).map((s) => '<button type="button" class="tb-chip" data-src="' + esc(s.id) + '" aria-pressed="' + (s.id === view.source) + '">' + esc(s.name) + '</button>').join('');
    if (chips.innerHTML === html) return;
    chips.innerHTML = html;
    if (had) { const b = chips.querySelector('[aria-pressed="true"]'); if (b) b.focus({ preventScroll: true }); }
  }

  function done(data) {
    if (!data) { list.innerHTML = failed('News'); return; }
    view.sources = data.sources || view.sources;
    paintChips();
    const today = dayKey(ctx.now());
    /* only https addresses are ever made into links */
    const rows = (data.items || []).filter((x) => /^https:\/\//.test(x.url));
    const html = rows.length ? '<ul class="fd-news">' + rows.map((x) => '<li><a href="' + esc(x.url) + '" target="_blank" rel="noopener noreferrer"><time datetime="' + new Date(x.time).toISOString() + '"><span>' + (dayKey(x.time) === today ? 'Today' : shortDay(x.time)) + '</span><span class="num">' + hhmm(x.time) + '</span></time><span class="fd-head">' + esc(x.title) + '</span><span class="fd-src">' + esc(x.sourceName) + '</span></a></li>').join('') + '</ul>'
      : empty('No Headlines Yet', view.source ? 'Nothing from this source right now. Try All.' : 'New headlines show here as they are published.');
    if (list.innerHTML !== html) list.innerHTML = html;
  }

  function start() {
    if (job) job.stop();
    list.innerHTML = skeleton;
    job = poll('/api/trade/news' + (view.source ? '?source=' + encodeURIComponent(view.source) : ''), done);
  }

  const offs = [
    on(el, 'click', '[data-src]', (e, b) => { view.source = b.dataset.src; paintChips(); start(); }),
    on(el, 'click', '[data-fd="retry"]', start)
  ];
  paintChips();
  start();
  return () => { job.stop(); offs.forEach((f) => f()); };
}
