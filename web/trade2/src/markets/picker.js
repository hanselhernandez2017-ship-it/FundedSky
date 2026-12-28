/* Market picker (spec §9): desktop popover (variant 'popover'), the phone Markets screen (variant 'page', whose first tab is
   the watchlist) and the watchlist's Add Markets sheet (opts.add: a row adds or removes the market instead of opening it).
   Rows are ordered when the list is built (open, tab, search, header click), never on a tick, so they don't jump under the
   pointer. Keyboard: the search field keeps focus; up / down move the highlight, Enter opens, Tab reaches the stars. */

import { esc, on, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { price, pct, funding, compactUsd, tone, pairName } from '../core/format.js';
import { score, sortMarkets } from './search.js';
import { paintSpark, REFRESH_MS } from './spark.js';
import { coinIcon } from '../core/coins.js';
import { starBtn, paintStar, toggleFav, STATUS_WORD } from './shared.js';
import { mountWatchlist } from './watchlist.js';

const CATS = [['favs', 'Watchlist'], ['all', 'All'], ['trending', 'Trending'], ['crypto', 'Crypto'], ['stocks', 'Stocks'], ['indices', 'Indices'], ['metals', 'Metals'], ['energy', 'Energy']];
const COLS = [['market', 'Market'], ['last', 'Last Price'], ['chg', '24h Change'], ['vol', '24h Volume'], ['fund', 'Funding (1h)'], ['oi', 'Open Interest']];
const TRENDING_N = 10;

/* Tab and sort are remembered until the page is reloaded. */
const memory = { cat: 'all', key: 'vol', dir: -1, picked: false };
let seq = 0;

export function mountPicker(el, ctx, opts) {
  const page = opts.variant === 'page';
  const add = !!opts.add;
  /* the Add Markets sheet keeps its own tab; the phone screen opens on the watchlist until a tab is chosen */
  if (page && !memory.picked) memory.cat = ctx.store.get().favs.length ? 'favs' : 'all';
  let cat = add ? 'all' : memory.cat;
  const uid = 'mkl' + (++seq);
  el.classList.add('mk-picker', page ? 'page' : add ? 'add' : 'pop');
  let query = '';
  /* while searching, best match first, until a header is pressed */
  let bySort = false;
  let hi = -1;
  let shown = [];
  let tickers = new Map();

  const hbtn = (k, label) => '<button type="button" data-sort="' + k + '">' + label + '<i aria-hidden="true"></i></button>';
  const thead = add
    ? '<div class="mk-th" role="group" aria-label="Sort by"><span></span>' + [['market', 'Market'], ['last', 'Last'], ['chg', '24h %']].map(([k, l]) => hbtn(k, l)).join('') + '</div>'
    : page
    ? '<div class="mk-th" role="group" aria-label="Sort by"><span></span><span class="mk-thm">' + hbtn('market', 'Market') + hbtn('vol', 'Volume') + hbtn('fund', 'Funding') + '</span>' + '<span></span><span class="mk-thr">' + hbtn('last', 'Last') + hbtn('chg', '24h %') + '</span></div>'
    : '<div class="mk-th" role="group" aria-label="Sort by"><span></span>' + COLS.map(([k, l]) => hbtn(k, l) + (k === 'chg' ? '<span class="mk-thc">24h Chart</span>' : '')).join('') + '</div>';

  el.innerHTML = '<div class="mk-top"><div class="mk-shead"><label class="mk-search">' + ICON.search
    + '<input type="search" placeholder="Search Markets" aria-label="Search markets" role="combobox" aria-expanded="true" aria-controls="' + uid + '" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="go">'
    + (page || add ? '' : '<kbd>Esc</kbd>') + '</label>' + (page ? '<a href="#/trade" class="mk-cancel">Cancel</a>' : '') + '</div>'
    + '<div class="mk-cats" role="tablist" aria-label="Categories">' + CATS.filter(([k]) => !add || k !== 'favs').map(([k, l]) => '<button type="button" role="tab" data-cat="' + k + '" aria-selected="' + (k === cat) + '">' + (k === 'favs' ? ICON.staron + ' ' : '') + l + '</button>').join('') + '</div>'
    + thead + '</div>'
    + '<div class="mk-rows" role="grid" id="' + uid + '" aria-label="Markets"></div>'
    + (page ? '<div class="mk-wlslot" hidden></div>' : '');
  const rows = el.querySelector('.mk-rows');
  const input = el.querySelector('input');
  const slot = el.querySelector('.mk-wlslot');
  let undoList = null;
  /* the watchlist tab (phone) is its own component; typing in the search box searches every market */
  const onList = () => page && cat === 'favs' && !query.trim();
  function watchlist() {
    if (!slot) return;
    const show = onList();
    slot.hidden = !show;
    rows.hidden = show;
    el.querySelector('.mk-th').hidden = show;
    if (show && !undoList) undoList = mountWatchlist(slot, ctx, { variant: 'page' });
    if (!show && undoList) { undoList(); undoList = null; slot.innerHTML = ''; }
  }
  setTimeout(() => {
    /* no keyboard over the watchlist, or over the Add Markets sheet on a phone */
    if (!onList() && !(add && ctx.store.get().layout === 'phone')) input.focus({ preventScroll: true });
    const tab = el.querySelector('[data-cat][aria-selected=true]');
    const bar = el.querySelector('.mk-cats');
    if (tab && bar) bar.scrollLeft = Math.max(0, tab.offsetLeft - bar.clientWidth / 2);
  }, 30);

  function inCat(m, cat, favs) {
    if (cat === 'all' || cat === 'trending') return true;
    if (cat === 'favs') return favs.includes(m.id);
    return m.category === cat;
  }

  function list() {
    const s = ctx.store.get();
    const q = query.trim();
    const ranks = new Map();
    const scope = page && cat === 'favs' && q ? 'all' : cat;
    let L = s.markets.filter((m) => inCat(m, scope, s.favs));
    if (q) {
      L = L.filter((m) => { const r = score(q, m); ranks.set(m.id, r); return r > 0; });
    }
    if (cat === 'trending') {
      const move = (m) => Math.abs((tickers.get(m.id) || {}).change24hPct || 0);
      L = L.sort((a, b) => move(b) - move(a)).slice(0, TRENDING_N);
      if (!bySort) return L;
    }
    if (q && !bySort) {
      sortMarkets(L, tickers, 'vol', -1);
      return L.sort((a, b) => ranks.get(b.id) - ranks.get(a.id));
    }
    return sortMarkets(L, tickers, memory.key, memory.dir);
  }

  function paintHead() {
    const relevance = !bySort && (query.trim() !== '' || cat === 'trending');
    for (const b of el.querySelectorAll('[data-sort]')) {
      const active = !relevance && b.dataset.sort === memory.key;
      b.setAttribute('aria-pressed', String(active));
      setText(b.querySelector('i'), active ? (memory.dir < 0 ? '↓' : '↑') : '');
    }
  }

  function emptyHtml() {
    const q = query.trim();
    if (q) {
      const elsewhere = cat !== 'all' && ctx.store.get().markets.some((m) => score(q, m) > 0);
      return '<div class="empty"><b>No Markets Match \u2018' + esc(q) + '\u2019</b>' + (elsewhere ? '<button type="button" class="btn sm" data-all>Search All Markets</button>' : 'Try another symbol or name.') + '</div>';
    }
    if (cat === 'favs') return '<div class="empty"><b>Your Watchlist Is Empty</b>Star a market to add it to your Watchlist.</div>';
    return '<div class="empty"><b>No Markets</b></div>';
  }

  function rowHtml(m, i) {
    const s = ctx.store.get();
    const st = STATUS_WORD[m.status];
    const name = '<span class="mu mk-nm"' + (page ? ' data-k="meta"' : '') + '>' + esc(m.name) + '</span>';
    return '<div class="mk-row" role="row" id="' + uid + '-' + i + '" data-id="' + esc(m.id) + '" aria-current="' + (m.id === s.market) + '"><span role="gridcell">' + starBtn(ctx, m.id) + '</span>'
      + '<span class="mk-n" role="gridcell">' + coinIcon(m, page ? 28 : add ? 24 : 20) + '<span class="mk-nl"><b>' + esc(pairName(m.id)) + '</b><span class="mk-lev">' + m.maxLeverage + '×</span>' + (st ? '<span class="pill wa">' + st + '</span>' : '') + '</span>' + name + '</span>'
      + (page ? '<span class="mk-spk" role="gridcell" data-k="s"></span>' : '')
      + (page ? '<span class="mk-pc" role="gridcell"><span class="num" data-k="p"></span><span class="num" data-k="c"></span></span>' : '<span class="num" role="gridcell" data-k="p"></span><span class="num" role="gridcell"><span data-k="c"></span></span>')
      + (page || add ? '' : '<span class="mk-spk" role="gridcell" data-k="s"></span>')
      + (page || add ? '' : '<span class="num mu" role="gridcell" data-k="v"></span><span class="num" role="gridcell" data-k="f"></span><span class="num mu" role="gridcell" data-k="oi"></span>') + '</div>';
  }

  function setHi(i, scroll) {
    const all = rows.querySelectorAll('.mk-row');
    hi = all.length ? (i + all.length) % all.length : -1;
    all.forEach((r, n) => r.classList.toggle('hi', n === hi));
    if (hi >= 0) {
      input.setAttribute('aria-activedescendant', all[hi].id);
      if (scroll) all[hi].scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }

  function render() {
    watchlist();
    shown = onList() ? [] : list();
    rows.innerHTML = shown.length ? shown.map(rowHtml).join('') : emptyHtml();
    paintHead();
    paint();
    observe();
    const cur = shown.findIndex((m) => m.id === ctx.store.get().market);
    /* phone: no highlight until the keyboard is used or something is typed */
    if (page && !query) { hi = -1; input.removeAttribute('aria-activedescendant'); return; }
    setHi(query ? 0 : Math.max(0, cur), !page);
  }

  function paint() {
    for (const r of rows.querySelectorAll('.mk-row')) {
      const t = tickers.get(r.dataset.id);
      if (!t) continue;
      const m = ctx.market(r.dataset.id);
      setText(r.querySelector('[data-k="p"]'), price(t.last, m));
      const c = r.querySelector('[data-k="c"]');
      setText(c, pct(t.change24hPct));
      c.className = page ? 'num ' + (t.change24hPct >= 0 ? 'up' : 'dn') : tone(t.change24hPct);
      if (page) {
        setText(r.querySelector('[data-k="meta"]'), memory.key === 'fund' ? 'Funding ' + funding(t.funding) : m.name + ' · Vol ' + compactUsd(t.volume24h));
        continue;
      }
      if (add) continue;
      setText(r.querySelector('[data-k="v"]'), compactUsd(t.volume24h));
      const f = r.querySelector('[data-k="f"]');
      setText(f, funding(t.funding));
      f.className = 'num ' + tone(t.funding);
      setText(r.querySelector('[data-k="oi"]'), compactUsd(t.openInterest));
    }
  }

  /* Sparklines only for rows on screen (and 200px around): a list of 130 markets asks for the dozen or so the trader can see,
     in one batched request (spark.js), and more as they scroll into view. */
  const seen = new Set();
  const io = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) { if (!seen.has(e.target)) { seen.add(e.target); spark(e.target); } } else seen.delete(e.target);
      }
    }, { rootMargin: '200px 0px' })
    : null;
  function spark(r) {
    const t = tickers.get(r.dataset.id);
    if (t && r.isConnected) paintSpark(ctx, r.querySelector('[data-k="s"]'), r.dataset.id, t.last, page ? { w: 48, h: 22 } : { w: 64, h: 22 });
  }
  function observe() {
    if (!io) return;
    io.disconnect();
    seen.clear();
    rows.querySelectorAll('.mk-row').forEach((r) => io.observe(r));
  }
  function sparks() {
    if (!io) { rows.querySelectorAll('.mk-row').forEach(spark); return; }
    seen.forEach(spark);
  }

  function pick(id) {
    if (add) { toggleFav(ctx, id); return; }
    if (opts.close) opts.close();
    ctx.router.go('trade', id);
  }

  function selectCat(next) {
    cat = next;
    if (!add) { memory.cat = next; memory.picked = true; }
    bySort = false;
    el.querySelectorAll('[data-cat]').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.cat === cat)));
    render();
  }

  const offs = [
    ctx.engine.subscribe('tickers', {}, (all) => { const first = !tickers.size; tickers = new Map(all.map((t) => [t.market, t])); if (first) render(); else paint(); }),
    ctx.store.watch('feed', () => render()),
    ctx.store.watch('favs', () => {
      if (onList()) return;
      if (cat === 'favs') {
        const at = [...rows.querySelectorAll('[data-star]')].indexOf(document.activeElement);
        render();
        if (at >= 0) { const next = rows.querySelectorAll('[data-star]'); (next[Math.min(at, next.length - 1)] || input).focus(); }
      } else rows.querySelectorAll('[data-star]').forEach((b) => paintStar(ctx, b));
    }),
    on(el, 'input', 'input', () => { query = input.value; bySort = false; render(); }),
    on(el, 'click', '[data-cat]', (e, b) => selectCat(b.dataset.cat)),
    on(el, 'click', '[data-all]', () => { selectCat('all'); input.focus(); }),
    on(el, 'click', '[data-sort]', (e, b) => {
      const k = b.dataset.sort;
      const active = b.getAttribute('aria-pressed') === 'true';
      memory.dir = active ? -memory.dir : k === 'market' ? 1 : -1;
      memory.key = k;
      bySort = true;
      render();
    }),
    on(el, 'click', '.mk-row', (e, r) => { if (!e.target.closest('[data-star]')) pick(r.dataset.id); }),
    on(el, 'click', '[data-star]', (e, b) => toggleFav(ctx, b.dataset.star)),
    on(el, 'pointermove', '.mk-row', (e, r) => { if (e.pointerType === 'mouse') { const i = [...rows.querySelectorAll('.mk-row')].indexOf(r); if (i !== hi) setHi(i, false); } }),
    on(el, 'keydown', 'input', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setHi(hi < 0 ? 0 : hi + (e.key === 'ArrowDown' ? 1 : -1), true); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        if (shown[hi < 0 ? 0 : hi]) pick(shown[hi < 0 ? 0 : hi].id);
        else if (rows.querySelector('[data-all]')) selectCat('all');
      } else if (e.key === 'Escape' && page) {
        e.preventDefault();
        if (input.value) { input.value = ''; query = ''; render(); } else ctx.router.go('trade');
      }
    })
  ];
  render();
  const redraw = setInterval(sparks, REFRESH_MS);
  return () => { clearInterval(redraw); if (io) io.disconnect(); if (undoList) undoList(); offs.forEach((f) => f()); };
}
