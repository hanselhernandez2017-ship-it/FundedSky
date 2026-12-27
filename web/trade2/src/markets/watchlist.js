/* Watchlist: the starred markets (store key 'favs', saved, in the trader's own order).
     variant ''      desktop column at the far left of the trade screen; collapses to a rail (panes.wl = 'c')
     variant 'page'  the Watchlist tab of the phone Markets screen: same rows, large targets, drag by the grip
   Click a row to switch market. Drag to reorder (mouse: the row; touch: the grip; keyboard: Alt+Up / Down on a row). */

import { esc, on, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { price, pct, pairName } from '../core/format.js';
import { paintSpark, REFRESH_MS } from './spark.js';
import { glyph, starBtn, toggleFav, STATUS_WORD } from './shared.js';

export function mountWatchlist(el, ctx, opts) {
  const page = opts.variant === 'page';
  el.classList.add('mk-wl');
  if (page) el.classList.add('page');
  let tickers = new Map();
  const lasts = new Map();
  const flashed = new Map();
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let drag = null;
  let dragged = false;
  let list = null;

  const collapsed = () => !page && (ctx.store.get().panes || {}).wl === 'c';
  const markets = () => ctx.store.get().favs.map((id) => ctx.market(id)).filter(Boolean);

  function rowHtml(m) {
    const cur = m.id === ctx.store.get().market;
    const st = STATUS_WORD[m.status];
    return '<div class="mk-wr" role="listitem" data-id="' + esc(m.id) + '">'
      + '<span class="mk-wic">' + glyph(m) + starBtn(ctx, m.id) + '</span>'
      + '<button type="button" class="mk-wgo"' + (cur ? ' aria-current="true"' : '') + ' title="' + esc(pairName(m.id) + ' \u00b7 ' + m.name + (st ? ' \u00b7 ' + st : '') + (page ? '' : ' (drag to reorder)')) + '">'
      + '<span class="mk-wn"><b>' + esc(m.base) + '</b><small' + (st ? ' class="wa"' : '') + '>' + esc(st || m.name) + '</small></span>'
      + '<span class="mk-spk" data-k="s"></span>'
      + '<span class="mk-wp"><span class="num" data-k="p"></span><span class="num" data-k="c"></span></span></button>'
      + '<button type="button" class="mk-wgrip" aria-label="Move ' + esc(pairName(m.id)) + ', use the arrow keys">' + ICON.grip + '</button></div>';
  }

  function render() {
    endDrag(false);
    if (collapsed()) {
      list = null;
      el.classList.add('col');
      el.innerHTML = '<button type="button" class="mk-wopen" data-wl="open" aria-expanded="false" aria-label="Show watchlist" title="Show Watchlist">' + ICON.chevr + '<span>Watchlist</span></button>';
      return;
    }
    el.classList.remove('col');
    const rows = markets();
    const add = '<button type="button" class="mk-wadd" data-wl="add" aria-haspopup="dialog"><span aria-hidden="true">+</span> Add Markets</button>';
    el.innerHTML = (page ? '' : '<div class="mk-wh"><h2>Watchlist</h2><button type="button" class="mk-wcol" data-wl="close" aria-expanded="true" aria-label="Collapse watchlist" title="Collapse Watchlist">' + ICON.chevl + '</button></div>')
      + (rows.length ? '<div class="mk-wll" role="list" aria-label="Watchlist">' + rows.map(rowHtml).join('') + '</div>' : '<div class="empty"><b>Your Watchlist Is Empty</b>Star a market to add it to your Watchlist.</div>')
      + add;
    list = el.querySelector('.mk-wll');
    lasts.clear();
    paint();
    sparks();
  }

  function paint() {
    if (!list) return;
    const flash = !reduce && (ctx.store.get().prefs || {}).flash !== false;
    for (const r of list.children) {
      const t = tickers.get(r.dataset.id);
      if (!t) continue;
      const m = ctx.market(r.dataset.id);
      const p = r.querySelector('[data-k="p"]');
      setText(p, price(t.last, m));
      const before = lasts.get(m.id);
      if (flash && before != null && t.last !== before && performance.now() - (flashed.get(m.id) || 0) > 250) {
        flashed.set(m.id, performance.now());
        p.classList.remove('fl-up', 'fl-dn');
        void p.offsetWidth;
        p.classList.add(t.last > before ? 'fl-up' : 'fl-dn');
      }
      lasts.set(m.id, t.last);
      const c = r.querySelector('[data-k="c"]');
      setText(c, pct(t.change24hPct));
      c.className = 'num ' + (t.change24hPct >= 0 ? 'up' : 'dn');
    }
  }

  function sparks() {
    if (!list) return;
    for (const r of list.children) {
      const t = tickers.get(r.dataset.id);
      if (t) paintSpark(ctx, r.querySelector('[data-k="s"]'), r.dataset.id, t.last, page ? { w: 48, h: 22 } : { w: 32, h: 18 });
    }
  }

  function markCurrent() {
    if (!list) return;
    const id = ctx.store.get().market;
    for (const r of list.children) {
      const b = r.querySelector('.mk-wgo');
      if (r.dataset.id === id) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    }
  }

  /* the new order of the shown rows; ids without a row here (unknown markets) stay at the end */
  function save() {
    const ids = [...list.children].map((r) => r.dataset.id);
    const favs = ctx.store.get().favs;
    const next = ids.concat(favs.filter((x) => !ids.includes(x)));
    if (next.join() !== favs.join()) ctx.store.set({ favs: next });
  }

  /* Rows are reordered live. The dragged row itself never leaves the DOM (its neighbours move past it), so a touch keeps it. */
  function move(e) {
    if (!drag || e.pointerId !== drag.pid) return;
    if (!drag.on) {
      if (Math.abs(e.clientY - drag.y) < 6) return;
      drag.on = true;
      drag.row.classList.add('drag');
    }
    e.preventDefault();
    const mid = (n) => { const b = n.getBoundingClientRect(); return b.top + b.height / 2; };
    const row = drag.row;
    while (row.previousElementSibling && e.clientY < mid(row.previousElementSibling)) list.insertBefore(row.previousElementSibling, row.nextElementSibling);
    while (row.nextElementSibling && e.clientY > mid(row.nextElementSibling)) list.insertBefore(row.nextElementSibling, row);
    if (page) {
      if (e.clientY > innerHeight - 56) scrollBy(0, 12);
      else if (e.clientY < 180) scrollBy(0, -12);
    } else {
      const b = list.getBoundingClientRect();
      if (e.clientY > b.bottom - 20) list.scrollTop += 8;
      else if (e.clientY < b.top + 20) list.scrollTop -= 8;
    }
  }

  function endDrag(keep) {
    if (!drag) return;
    const d = drag;
    drag = null;
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', cancel);
    removeEventListener('keydown', esc1, true);
    if (!d.on) return;
    d.row.classList.remove('drag');
    dragged = true;
    setTimeout(() => { dragged = false; }, 50);
    if (keep) save(); else d.start.forEach((r) => list && list.appendChild(r));
  }
  function up(e) { if (drag && e.pointerId === drag.pid) endDrag(true); }
  function cancel(e) { if (drag && e.pointerId === drag.pid) endDrag(false); }
  function esc1(e) { if (e.key === 'Escape' && drag && drag.on) { e.preventDefault(); e.stopPropagation(); endDrag(false); } }

  function down(e) {
    const row = e.target.closest('.mk-wr');
    if (!row || e.button || e.target.closest('[data-star]')) return;
    if (!e.target.closest('.mk-wgrip') && (page || e.pointerType !== 'mouse')) return;
    endDrag(false);
    drag = { row, pid: e.pointerId, y: e.clientY, on: false, start: [...list.children] };
    addEventListener('pointermove', move, { passive: false });
    addEventListener('pointerup', up);
    addEventListener('pointercancel', cancel);
    addEventListener('keydown', esc1, true);
  }

  function keyMove(e, b) {
    const grip = b.classList.contains('mk-wgrip');
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || (!grip && !e.altKey)) return;
    e.preventDefault();
    const row = b.closest('.mk-wr');
    const other = e.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
    if (!other) return;
    const id = row.dataset.id;
    list.insertBefore(other, e.key === 'ArrowUp' ? row.nextElementSibling : row);
    save();
    const again = el.querySelector('.mk-wr[data-id="' + CSS.escape(id) + '"] .' + (grip ? 'mk-wgrip' : 'mk-wgo'));
    if (again) again.focus();
  }

  el.addEventListener('pointerdown', down);
  const offs = [
    ctx.engine.subscribe('tickers', {}, (all) => { const first = !tickers.size; tickers = new Map(all.map((t) => [t.market, t])); paint(); if (first) sparks(); }),
    ctx.store.watch('favs', () => {
      if (collapsed()) return;
      const stars = () => [...el.querySelectorAll('[data-star]')];
      const at = stars().indexOf(document.activeElement);
      render();
      if (at >= 0) { const next = stars(); (next[Math.min(at, next.length - 1)] || el.querySelector('.mk-wadd')).focus(); }
    }),
    ctx.store.watch('market', markCurrent),
    ctx.store.watch('feed', render),
    ctx.store.watch('panes', (s, prev) => { if (!page && ((s.panes || {}).wl || '') !== ((prev.panes || {}).wl || '')) render(); }),
    on(el, 'click', '.mk-wgo', (e, b) => { if (!dragged) ctx.router.go('trade', b.closest('.mk-wr').dataset.id); }),
    on(el, 'click', '[data-star]', (e, b) => toggleFav(ctx, b.dataset.star)),
    on(el, 'keydown', '.mk-wgo, .mk-wgrip', keyMove),
    on(el, 'click', '[data-wl]', (e, b) => {
      const act = b.dataset.wl;
      if (act === 'add') { ctx.sheet({ title: 'Add Markets', mount: 'market-picker', opts: { add: true } }); return; }
      ctx.store.set({ panes: { ...(ctx.store.get().panes || {}), wl: act === 'close' ? 'c' : '' } });
      window.dispatchEvent(new Event('t2:resize'));
      const f = el.querySelector(act === 'close' ? '.mk-wopen' : '.mk-wcol');
      if (f) f.focus({ preventScroll: true });
    })
  ];
  render();
  const redraw = setInterval(sparks, REFRESH_MS);
  return () => { clearInterval(redraw); endDrag(false); el.removeEventListener('pointerdown', down); offs.forEach((f) => f()); el.classList.remove('mk-wl', 'page', 'col'); };
}
