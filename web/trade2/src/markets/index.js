/* AREA: markets (STARTER). Market header strip (desktop), sticky market bar + price block (phone), Info tab (phone) and the
   market picker (desktop popover, phone full screen). Spec §3.3, §9, §10.2. The markets lane adds: sortable headers, fuzzy
   search, keyboard (/ and Ctrl+K, arrows, Enter), stat tooltips, the collapsing phone price block, Trending / New.
   Selecting a market: ctx.router.go('trade', id). Favourites: store key 'favs' (saved). Star is --sky, never gold. */

import { esc, on, h, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { price, pct, num, funding, clock, compactUsd, tone } from '../core/format.js';
import { mountSlots } from '../core/mounts.js';

const CATS = [['favs', 'Favourites'], ['all', 'All'], ['crypto', 'Crypto'], ['stocks', 'Stocks'], ['commodities', 'Commodities'], ['indices', 'Indices']];
const inCat = (m, cat, favs) => cat === 'all' || (cat === 'favs' ? favs.includes(m.id) : cat === 'commodities' ? m.category === 'metals' || m.category === 'energy' : m.category === cat);

function glyph(m) {
  return '<span class="mk-ic" aria-hidden="true">' + esc(m.base.slice(0, 1)) + '</span>';
}

function starBtn(ctx, id) {
  const on1 = ctx.store.get().favs.includes(id);
  return '<button class="mk-star" data-star="' + esc(id) + '" aria-pressed="' + on1 + '" aria-label="' + (on1 ? 'Remove from' : 'Add to') + ' Favourites">' + (on1 ? ICON.staron : ICON.star) + '</button>';
}

function toggleFav(ctx, id) {
  const f = ctx.store.get().favs;
  ctx.store.set({ favs: f.includes(id) ? f.filter((x) => x !== id) : f.concat(id) });
}

/* Shared live price painter: colour by last tick, ↑/↓ arrow, one flash per 250ms at most (none with reduced motion). */
function pricePainter(el) {
  let last = null;
  let lastFlash = 0;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  return (m, t) => {
    const p = el.querySelector('[data-k="last"]');
    const a = el.querySelector('[data-k="arrow"]');
    if (!p) return;
    setText(p, price(t.last, m));
    if (last != null && t.last !== last) {
      const up = t.last > last;
      p.classList.toggle('up', up);
      p.classList.toggle('dn', !up);
      setText(a, up ? '↑' : '↓');
      if (a) a.className = up ? 'up' : 'dn';
      if (!reduce && performance.now() - lastFlash > 250) {
        lastFlash = performance.now();
        p.classList.remove('fl-up', 'fl-dn');
        void p.offsetWidth;
        p.classList.add(up ? 'fl-up' : 'fl-dn');
      }
    }
    last = t.last;
  };
}

/* ---------- desktop header strip / phone sticky bar ---------- */
function mountHeader(el, ctx, opts) {
  const phone = opts.variant === 'phone';
  el.classList.add(phone ? 'mk-bar' : 'mk-hd');
  let unsub = () => {};
  let pop = null;
  let popUndo = () => {};
  let paintPrice = null;

  function closePop() {
    if (!pop) return;
    popUndo();
    pop.remove();
    pop = null;
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', escKey, true);
    const b = el.querySelector('.mk-pick');
    if (b) b.setAttribute('aria-expanded', 'false');
  }
  const outside = (e) => { if (pop && !pop.contains(e.target) && !el.querySelector('.mk-pick').contains(e.target)) closePop(); };
  const escKey = (e) => { if (e.key === 'Escape' && pop) { e.stopPropagation(); closePop(); el.querySelector('.mk-pick').focus(); } };

  function build() {
    const m = ctx.market();
    unsub();
    closePop();
    if (phone) {
      el.innerHTML = '<button class="mk-pick" aria-label="Change market, now ' + esc(m.id) + '"><b class="mk-sym">' + esc(m.id) + '</b><span class="mk-lev">' + m.maxLeverage + '×</span>' + ICON.chev + '</button>' + starBtn(ctx, m.id);
      return;
    }
    el.innerHTML = '<div class="mk-left"><button class="mk-pick" aria-haspopup="dialog" aria-expanded="false" aria-label="Change market, now ' + esc(m.id) + '">' + glyph(m) + '<b class="mk-sym">' + esc(m.id) + '</b><span class="mk-lev">' + m.maxLeverage + '×</span>' + ICON.chev + '</button>' + starBtn(ctx, m.id) + '</div>'
      + '<div class="mk-px"><b class="num" data-k="last"></b><span data-k="arrow"></span></div>'
      + '<div class="mk-stats">'
      + '<span title="The price used for PnL, liquidation and TP / SL triggers"><span>Mark</span><b class="num" data-k="mark"></b></span>'
      + '<span title="The reference index price"><span>Oracle</span><b class="num" data-k="index"></b></span>'
      + '<span><span>24h Change</span><b class="num" data-k="chg"></b></span>'
      + '<span><span>24h Volume</span><b class="num" data-k="vol"></b></span>'
      + '<span><span>Open Interest</span><b class="num" data-k="oi"></b></span>'
      + '<span title="Paid or received every hour on open positions"><span>Funding / Countdown</span><b class="num"><span data-k="fund"></span> <span class="mu" data-k="cd"></span></b></span>'
      + '<span data-k="stwrap" hidden><span>Status</span><b data-k="st"></b></span></div>';
    paintPrice = pricePainter(el);
    unsub = ctx.engine.subscribe('ticker', { market: m.id }, (t) => paint(m, t));
  }

  function paint(m, t) {
    const q = (k) => el.querySelector('[data-k="' + k + '"]');
    paintPrice(m, t);
    setText(q('mark'), price(t.mark, m));
    setText(q('index'), price(t.index, m));
    const c = q('chg');
    setText(c, num(t.change24h, m.priceDecimals, true) + ' / ' + pct(t.change24hPct));
    c.className = 'num ' + tone(t.change24h);
    setText(q('vol'), compactUsd(t.volume24h));
    setText(q('oi'), compactUsd(t.openInterest));
    const f = q('fund');
    setText(f, funding(t.funding));
    f.className = tone(t.funding);
    setText(q('cd'), clock(t.nextFundingAt - ctx.now()));
    q('stwrap').hidden = t.status === 'open';
    setText(q('st'), t.status === 'halted' ? 'Halted' : 'Close Only');
    q('st').className = 'wa';
  }

  build();
  const offs = [
    ctx.store.watch('market', build),
    ctx.store.watch('favs', () => { const s = el.querySelector('.mk-left [data-star], .mk-bar > [data-star]') || el.querySelector('[data-star]'); if (s) s.outerHTML = starBtn(ctx, ctx.store.get().market); }),
    on(el, 'click', '[data-star]', (e, b) => toggleFav(ctx, b.dataset.star)),
    on(el, 'click', '.mk-pick', () => {
      if (phone) { ctx.router.go('markets'); return; }
      if (pop) { closePop(); return; }
      pop = h('<div class="mk-pop" role="dialog" aria-label="Choose a market"><section data-mount="market-picker" data-variant="popover"></section></div>');
      el.appendChild(pop);
      el.querySelector('.mk-pick').setAttribute('aria-expanded', 'true');
      popUndo = mountSlots(pop, ctx);
      document.addEventListener('pointerdown', outside, true);
      document.addEventListener('keydown', escKey, true);
    })
  ];
  return () => { unsub(); closePop(); offs.forEach((f) => f()); };
}

/* ---------- phone price block ---------- */
function mountPrice(el, ctx) {
  el.classList.add('mk-pb');
  let unsub = () => {};
  function build() {
    const m = ctx.market();
    unsub();
    el.innerHTML = '<div class="mk-pbl"><div><b class="num mk-big" data-k="last"></b><span data-k="arrow"></span></div><div class="mk-pbs"><span class="mk-chg num" data-k="chg"></span><span class="mu">Mark <span class="num" data-k="mark"></span></span></div></div>'
      + '<dl class="mk-mini"><dt>24h High</dt><dd class="num" data-k="hi"></dd><dt>24h Low</dt><dd class="num" data-k="lo"></dd><dt>24h Vol</dt><dd class="num" data-k="vol"></dd><dt>Funding</dt><dd class="num" data-k="fund"></dd></dl>';
    const pp = pricePainter(el);
    unsub = ctx.engine.subscribe('ticker', { market: m.id }, (t) => {
      const q = (k) => el.querySelector('[data-k="' + k + '"]');
      pp(m, t);
      const c = q('chg');
      setText(c, pct(t.change24hPct));
      c.className = 'mk-chg num ' + (t.change24hPct >= 0 ? 'up' : 'dn');
      setText(q('mark'), price(t.mark, m));
      setText(q('hi'), price(t.high24h, m));
      setText(q('lo'), price(t.low24h, m));
      setText(q('vol'), compactUsd(t.volume24h));
      setText(q('fund'), funding(t.funding));
    });
  }
  build();
  const off = ctx.store.watch('market', build);
  return () => { unsub(); off(); };
}

/* ---------- phone Info tab (P1 starter) ---------- */
function mountInfo(el, ctx) {
  el.classList.add('mk-info');
  let unsub = () => {};
  function build() {
    const m = ctx.market();
    unsub();
    el.innerHTML = '<dl>' + [['Market', esc(m.name)], ['Max Leverage', m.maxLeverage + '×'], ['Tick Size', String(m.tick)], ['Min Order', '$' + m.minNotional], ['Fees (Maker / Taker)', (m.makerFee * 100).toFixed(4) + '% / ' + (m.takerFee * 100).toFixed(4) + '%'], ['Funding Rate (1h)', '<span data-k="fund"></span>'], ['Next Funding', '<span data-k="cd"></span>'], ['Open Interest', '<span data-k="oi"></span>'], ['24h Volume', '<span data-k="vol"></span>'], ['Hours', m.hours === '24/7' ? 'Open 24/7' : esc(m.hours)]].map(([k, v]) => '<dt>' + k + '</dt><dd class="num">' + v + '</dd>').join('') + '</dl>'
      + '<p class="mu">Mark is the price used for PnL, liquidation and TP / SL triggers. Oracle is the reference index it follows.</p>';
    unsub = ctx.engine.subscribe('ticker', { market: m.id }, (t) => {
      setText(el.querySelector('[data-k="fund"]'), funding(t.funding));
      setText(el.querySelector('[data-k="cd"]'), clock(t.nextFundingAt - ctx.now()));
      setText(el.querySelector('[data-k="oi"]'), compactUsd(t.openInterest));
      setText(el.querySelector('[data-k="vol"]'), compactUsd(t.volume24h));
    });
  }
  build();
  const off = ctx.store.watch('market', build);
  return () => { unsub(); off(); };
}

/* ---------- picker ---------- */
function mountPicker(el, ctx, opts) {
  const page = opts.variant === 'page';
  el.classList.add('mk-picker', page ? 'page' : 'pop');
  let cat = 'all';
  let query = '';
  let tickers = new Map();
  el.innerHTML = '<div class="mk-shead"><label class="mk-search">' + ICON.search + '<input type="search" placeholder="Search Markets" aria-label="Search markets" autocomplete="off" spellcheck="false" enterkeyhint="search"></label>' + (page ? '<a href="#/trade" class="mk-cancel">Cancel</a>' : '') + '</div>'
    + '<div class="mk-cats" role="tablist" aria-label="Categories">' + CATS.map(([k, l]) => '<button role="tab" data-cat="' + k + '" aria-selected="' + (k === cat) + '">' + (k === 'favs' ? ICON.staron + ' ' : '') + l + '</button>').join('') + '</div>'
    + (page ? '<div class="mk-th"><span></span><span>Market / Volume</span><span>Last Price</span><span>24h Change</span></div>' : '<div class="mk-th"><span></span><span>Market</span><span>Last Price</span><span>24h Change</span><span>24h Volume</span><span>Funding (1h)</span><span>Open Interest</span></div>')
    + '<div class="mk-rows" role="listbox" aria-label="Markets"></div>';
  const rows = el.querySelector('.mk-rows');
  const input = el.querySelector('input');
  setTimeout(() => input.focus({ preventScroll: true }), 50);

  function list() {
    const s = ctx.store.get();
    const ql = query.trim().toLowerCase();
    const L = s.markets.filter((m) => inCat(m, cat, s.favs) && (!ql || m.id.toLowerCase().includes(ql) || m.name.toLowerCase().includes(ql)));
    return L.sort((a, b) => ((tickers.get(b.id) || {}).volume24h || 0) - ((tickers.get(a.id) || {}).volume24h || 0));
  }

  function render() {
    const s = ctx.store.get();
    const L = list();
    rows.innerHTML = L.length ? L.map((m) => '<div class="mk-row" role="option" tabindex="0" aria-selected="' + (m.id === s.market) + '" data-id="' + esc(m.id) + '">' + starBtn(ctx, m.id)
      + '<span class="mk-n"><span class="mk-nl"><b>' + esc(m.id) + '</b><span class="mk-lev">' + m.maxLeverage + '×</span></span><span class="mu mk-nm">' + esc(m.name) + (page ? ' · Vol <span data-k="v"></span>' : '') + '</span></span>'
      + '<span class="num" data-k="p"></span><span class="num' + (page ? ' mk-cp' : '') + '" data-k="c"></span>'
      + (page ? '' : '<span class="num mu" data-k="v"></span><span class="num" data-k="f"></span><span class="num mu" data-k="oi"></span>') + '</div>').join('')
      : '<div class="empty"><b>' + (query ? 'No Markets Match \u2018' + esc(query) + '\u2019' : 'No Favourites Yet') + '</b>' + (query ? 'Try another name or category.' : 'Star a market to keep it here.') + '</div>';
    paint();
  }

  function paint() {
    for (const r of rows.children) {
      const t = tickers.get(r.dataset.id);
      if (!t) continue;
      const m = ctx.market(r.dataset.id);
      setText(r.querySelector('[data-k="p"]'), price(t.last, m));
      const c = r.querySelector('[data-k="c"]');
      setText(c, pct(t.change24hPct));
      c.className = 'num ' + (page ? 'mk-cp ' + (t.change24hPct >= 0 ? 'up' : 'dn') : tone(t.change24hPct));
      setText(r.querySelector('[data-k="v"]'), compactUsd(t.volume24h));
      const f = r.querySelector('[data-k="f"]');
      if (f) { setText(f, funding(t.funding)); setText(r.querySelector('[data-k="oi"]'), compactUsd(t.openInterest)); }
    }
  }

  const pick = (id) => ctx.router.go('trade', id);
  const offs = [
    ctx.engine.subscribe('tickers', {}, (all) => { const first = !tickers.size; tickers = new Map(all.map((t) => [t.market, t])); if (first) render(); else paint(); }),
    on(el, 'input', 'input', () => { query = input.value; render(); }),
    on(el, 'click', '[data-cat]', (e, b) => { cat = b.dataset.cat; el.querySelectorAll('[data-cat]').forEach((x) => x.setAttribute('aria-selected', String(x === b))); render(); }),
    on(el, 'click', '[data-star]', (e, b) => { e.stopPropagation(); toggleFav(ctx, b.dataset.star); render(); }),
    on(el, 'click', '.mk-row', (e, r) => pick(r.dataset.id)),
    on(el, 'keydown', '.mk-row', (e, r) => { if (e.key === 'Enter') { e.preventDefault(); pick(r.dataset.id); } }),
    on(el, 'keydown', 'input', (e) => { if (e.key === 'Enter') { const f = rows.querySelector('.mk-row'); if (f) pick(f.dataset.id); } if (e.key === 'ArrowDown') { e.preventDefault(); const f = rows.querySelector('.mk-row'); if (f) f.focus(); } })
  ];
  render();
  return () => offs.forEach((f) => f());
}

export const MOUNTS = { 'market-header': mountHeader, 'market-price': mountPrice, 'market-info': mountInfo, 'market-picker': mountPicker };
