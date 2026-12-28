/* Trade from the chart (easy-trading feature 2) and "Set Alert" (the chart half of feature 8).
   - Quick trade block at the chart's top-left, under the legend (desktop and phone landscape; portrait phones have the
     Buy / Sell bar): [Sell | bid] spread [Buy | ask] [size]. A press sends a market order of that size through trade.js
     (ticket/confirm.js decides: One-Click and its safeguards, else the ticket's confirm). The size is the ticket's when it has
     one for this market (store.ticketSize; its TP / SL go along when they are for the same side and still valid at the price),
     else the chart's own, saved per market in prefs.chartSize { [market]: size in base units }. Disabled with the ticket's
     reason when the account or market can't trade; close only leaves the closing side on, as reduce-only.
   - Right-click (mouse) or a still long press (touch, 500 ms, cancelled by moving 8 px) at a price opens a menu: Buy / Sell
     Limit and Stop at that price (only the ones that make sense against the mark), Set Alert, Copy Price. In drawing mode,
     on an order line, a drawing being dragged or the quick block, the press keeps its usual behaviour.
   - If the finger moves after the menu opened (the trader is scrubbing the crosshair), the menu closes. Menu rows only take
     a click that began on them (or the keyboard), so the click a browser may send when a long press lifts can't pick one. */

import { pairName } from '../core/format.js';
import { esc, setText } from '../core/dom.js';
import * as calc from './calc.js';
import { openPop, closePop } from './ui.js';
import { floorStep } from '../core/risk.js';
import { tradeState, chartOrder } from './trade.js';
import { oneClickOn, ticketPreset } from '../ticket/confirm.js';

const LONG_MS = 500;
const SLOP = 8;
const BELL = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 9a5.5 5.5 0 0 1 11 0c0 4.6 1.6 6.2 2.2 6.8a.7.7 0 0 1-.5 1.2H4.8a.7.7 0 0 1-.5-1.2C4.9 15.2 6.5 13.6 6.5 9z"/><path d="M10 20.2a2.3 2.3 0 0 0 4 0"/></svg>';
const COPY = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/></svg>';

/* A round default size worth about $1,000 (1, 2 or 5 times a power of ten), never under the market's step. */
export function defaultSize(m, ref) {
  if (!(ref > 0)) return m.sizeStep;
  const raw = 1000 / ref;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / p >= 5 ? 5 : raw / p >= 2 ? 2 : 1;
  return Math.max(m.sizeStep, floorStep(n * p, m.sizeStep));
}

function parseSize(v) {
  const n = Number(String(v == null ? '' : v).replace(/[,\s]/g, ''));
  return isFinite(n) && n > 0 ? n : null;
}

export function createQuick(o) {
  const { ctx, el, box, legend, chart } = o;
  const qt = document.createElement('div');
  qt.className = 'ch-qt';
  qt.setAttribute('role', 'group');
  qt.setAttribute('aria-label', 'Quick Trade');
  qt.innerHTML = '<div class="ch-qtr">'
    + '<button type="button" class="ch-qb sell" data-qt="sell"><span class="ch-qbl">Sell</span><span class="ch-qbp" data-bid>\u2013</span></button>'
    + '<span class="ch-qsp" data-spr title="Spread">\u2013</span>'
    + '<button type="button" class="ch-qb buy" data-qt="buy"><span class="ch-qbl">Buy</span><span class="ch-qbp" data-ask>\u2013</span></button>'
    + '<label class="ch-qsz" title="Chart Order Size (Used When The Ticket Has No Size)"><input type="text" inputmode="decimal" autocomplete="off" spellcheck="false" data-qsz><span data-unit></span></label>'
    + '</div><span class="ch-qoc" data-oc hidden>One-Click On</span><button type="button" class="ch-qwhy" data-why hidden></button>';
  box.appendChild(qt);
  const bidEl = qt.querySelector('[data-bid]');
  const askEl = qt.querySelector('[data-ask]');
  const sprEl = qt.querySelector('[data-spr]');
  const sizeIn = qt.querySelector('[data-qsz]');
  const unitEl = qt.querySelector('[data-unit]');
  const whyEl = qt.querySelector('[data-why]');
  const sellB = qt.querySelector('[data-qt="sell"]');
  const buyB = qt.querySelector('[data-qt="buy"]');

  let book = null;
  let ticker = null;
  let payload = null;
  let unsubs = [];
  let topKey = '';
  let menu = null;
  const mkt = () => o.getMarket();

  /* ---------- data ---------- */
  function watch() {
    unsubs.forEach((f) => f());
    book = null;
    ticker = null;
    payload = null;
    const m = mkt();
    const s = ctx.store.get();
    unsubs = [
      ctx.engine.subscribe('book', { market: m.id, depth: 1, group: 0 }, (b) => { book = b; paintPrices(); }),
      ctx.engine.subscribe('ticker', { market: m.id }, (t) => { const st0 = ticker && ticker.status; ticker = t; if (!book || st0 !== t.status) paint(); })
    ];
    if (s.session.signedIn && s.accountId) unsubs.push(ctx.engine.subscribe('account', { accountId: s.accountId }, (p) => { payload = p; paint(); }));
    setText(unitEl, m.base);
    sizeIn.setAttribute('aria-label', 'Size in ' + m.base);
    writeSize(true);
    paint();
  }
  const bid = () => (book && book.bids[0] ? book.bids[0][0] : null);
  const ask = () => (book && book.asks[0] ? book.asks[0][0] : null);
  const pos = () => (payload && payload.positions ? payload.positions.find((p) => p.market === mkt().id) : null) || null;
  const account = () => (payload && payload.account) || ctx.account();

  /* ---------- size ---------- */
  const preset = (side) => ticketPreset(ctx, mkt().id, side || 'buy');
  function savedSize() {
    const m = mkt();
    const t = preset();
    if (t) return t.size;
    const map = (ctx.store.get().prefs || {}).chartSize || {};
    const v = Number(map[m.id]);
    if (v > 0) return v;
    return defaultSize(m, (ticker && ticker.mark) || ask() || bid());
  }
  function size() {
    const m = mkt();
    if (document.activeElement === sizeIn && !sizeIn.readOnly) {
      const typed = parseSize(sizeIn.value);
      return typed != null ? floorStep(typed, m.sizeStep) : 0;
    }
    return floorStep(savedSize(), m.sizeStep);
  }
  function writeSize(force) {
    const fromTicket = !!preset();
    if (sizeIn.readOnly !== fromTicket) {
      sizeIn.readOnly = fromTicket;
      qt.classList.toggle('fromtk', fromTicket);
      sizeIn.parentNode.title = fromTicket ? 'Size From The Ticket' : 'Chart Order Size (Used When The Ticket Has No Size)';
    }
    if (!force && document.activeElement === sizeIn && !fromTicket) return;
    const v = savedSize();
    const t = ctx.fmt.size(v, mkt());
    if (sizeIn.value !== t) sizeIn.value = t;
    fitSize();
  }
  /* the box is as wide as the number in it, so a long size is never cut */
  function fitSize() {
    sizeIn.style.width = Math.max(6, Math.min(12, sizeIn.value.length + 1)) + 'ch';
  }
  function commitSize() {
    if (sizeIn.readOnly) return;
    const m = mkt();
    const n = parseSize(sizeIn.value);
    const v = n != null ? floorStep(n, m.sizeStep) : 0;
    if (v > 0) {
      const p = ctx.store.get().prefs || {};
      ctx.store.set({ prefs: { ...p, chartSize: { ...(p.chartSize || {}), [m.id]: v } } });
    }
    writeSize(true);
    paint();
  }

  /* ---------- paint ---------- */
  function paintPrices() {
    const m = mkt();
    const b = bid();
    const a = ask();
    setText(bidEl, b != null ? ctx.fmt.price(b, m) : '\u2013');
    setText(askEl, a != null ? ctx.fmt.price(a, m) : '\u2013');
    setText(sprEl, a != null && b != null ? ctx.fmt.price(Math.max(0, a - b), m) : '\u2013');
    if (!qt.dataset.ready && a != null && b != null) { qt.dataset.ready = '1'; writeSize(false); paint(); }
  }
  function state() {
    return tradeState(ctx, ticker, pos(), bid() != null && ask() != null);
  }
  function paint() {
    const m = mkt();
    const st = state();
    const n = size();
    const okSize = n > 0;
    for (const [b, side] of [[sellB, 'sell'], [buyB, 'buy']]) {
      const blocked = st.block === 'all' || st.block === side;
      b.disabled = blocked || !okSize;
      const px = side === 'buy' ? ask() : bid();
      const ro = st.closeOnly && !blocked;
      b.title = blocked ? st.why || st.text : !okSize ? 'Enter A Size' : (side === 'buy' ? 'Buy ' : 'Sell ') + ctx.fmt.size(n, m) + ' ' + m.base + ' At Market' + (ro ? ' (Reduce Only)' : '');
      b.setAttribute('aria-label', (side === 'buy' ? 'Buy ' : 'Sell ') + ctx.fmt.size(n, m) + ' ' + m.base + ' at market' + (px != null ? ', ' + (side === 'buy' ? 'ask ' : 'bid ') + ctx.fmt.price(px, m) : '') + (blocked ? '. ' + (st.why || st.text) : ''));
    }
    const why = st.block && st.text !== 'Loading\u2026' ? st.text : '';
    whyEl.hidden = !why;
    setText(whyEl, why);
    whyEl.title = st.why || '';
    whyEl.disabled = st.act !== 'signin';
    const oc = oneClickOn(ctx) && !st.block;
    qt.classList.toggle('oc', oc);
    qt.querySelector('[data-oc]').hidden = !oc;
    sizeIn.toggleAttribute('aria-invalid', !okSize);
  }

  /* Visible on desktop and in phone landscape, when the chart setting is on. Placed under the legend (rAF loop). */
  function visible() {
    return o.show() && o.mode() !== 'portrait';
  }
  function layout() {
    const v = visible();
    if (qt.hidden === v) qt.hidden = !v;
    if (!v) return;
    const top = legend.offsetTop + legend.offsetHeight + 4;
    const narrow = box.clientWidth < 560;
    const k = top + ':' + narrow;
    if (k !== topKey) { topKey = k; qt.style.top = top + 'px'; qt.classList.toggle('narrow', narrow); }
  }
  function rect() {
    if (qt.hidden) return null;
    const r = qt.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    return { top: r.top - b.top, bottom: r.bottom - b.top, left: r.left - b.left, right: r.right - b.left };
  }

  /* ---------- orders ---------- */
  function info(ref) {
    return { m: mkt(), account: account(), pos: pos(), ref, mark: ticker ? ticker.mark : null };
  }
  function base(side, n, st) {
    const s = ctx.store.get();
    const p = pos();
    const ro = !!st.closeOnly && !!p;
    return { accountId: s.accountId, market: mkt().id, side, size: ro ? Math.min(n, p.size) : n, reduceOnly: ro };
  }
  /* The ticket's TP / SL go with its size when they are for this side and still on the right side of the entry; otherwise the
     order goes without them and always asks first, saying so (a size worked out for a stop protects nothing without it). */
  function withTicket(req, entry) {
    const t = preset(req.side);
    if (!t || req.reduceOnly) return {};
    const long = req.side === 'buy';
    const okTp = t.tp != null && (long ? t.tp > entry : t.tp < entry);
    const okSl = t.sl != null && (long ? t.sl < entry : t.sl > entry);
    if (okTp) req.tp = t.tp;
    if (okSl) { if (t.trail) { req.trail = t.trail; req.trailStart = t.sl; } else req.sl = t.sl; }
    /* the ticket's take profit levels, when all of them are still on the profit side of this entry */
    const okLv = !!t.levels && t.levels.tps.every((x) => (long ? x.price > entry : x.price < entry));
    if (okLv) Object.assign(req, t.levels);
    if (t.dropped) return { forceConfirm: true, note: 'The ticket\u2019s TP / SL are set for ' + (long ? 'Sell' : 'Buy') + ' orders, so this order has none.' };
    if ((t.tp != null && !okTp) || (t.sl != null && !okSl) || (t.levels && !okLv)) return { forceConfirm: true, note: 'The ticket\u2019s TP / SL don\u2019t fit this price, so this order has none.' };
    return {};
  }
  function quick(side) {
    const st = state();
    if (st.act === 'signin') { ctx.signIn(); return; }
    if (st.block === 'all' || st.block === side) return;
    const n = size();
    if (!(n > 0)) return;
    if (document.activeElement === sizeIn) commitSize();
    const ref = side === 'buy' ? ask() : bid();
    const req = { ...base(side, n, st), type: 'market' };
    const extra = withTicket(req, ref);
    if (extra.note) { delete req.tp; delete req.sl; delete req.trail; delete req.trailStart; delete req.tps; delete req.beAfterTp1; delete req.trailAfterTp1; }
    chartOrder(ctx, req, { ...info(ref), ...extra });
  }
  function atPrice(kind, side, px) {
    const st = state();
    if (st.act === 'signin') { ctx.signIn(); return; }
    if (st.block === 'all' || st.block === side) return;
    const n = size();
    if (!(n > 0)) return;
    const req = { ...base(side, n, st), type: kind === 'limit' ? 'limit' : 'stop-market' };
    if (kind === 'limit') { req.price = px; req.tif = 'gtc'; } else req.triggerPrice = px;
    const extra = withTicket(req, px);
    if (extra.note) { delete req.tp; delete req.sl; delete req.trail; delete req.trailStart; delete req.tps; delete req.beAfterTp1; delete req.trailAfterTp1; }
    chartOrder(ctx, req, { ...info(px), ...extra });
  }

  /* ---------- alerts ---------- */
  function addAlert(px) {
    const m = mkt();
    const mark = ticker ? ticker.mark : null;
    const kind = mark != null && px < mark ? 'below' : 'above';
    const a = { id: 'al-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), market: m.id, kind, value: px, createdAt: ctx.now() };
    ctx.store.set({ alerts: [...(ctx.store.get().alerts || []), a] });
    ctx.toast({ title: 'Alert Created', body: pairName(m.id) + (kind === 'above' ? ' at or above ' : ' at or below ') + ctx.fmt.price(px, m), tone: 'sk', action: { label: 'Undo', onClick: () => ctx.store.set({ alerts: (ctx.store.get().alerts || []).filter((x) => x.id !== a.id) }) } });
  }
  function copyPrice(px) {
    const text = ctx.fmt.price(px, mkt()).replace(/,/g, '');
    const done = () => ctx.toast({ title: 'Price Copied', body: text, tone: '' });
    const fallback = () => {
      const t = document.createElement('textarea');
      t.value = text;
      t.setAttribute('readonly', '');
      t.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(t);
      t.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      t.remove();
      if (ok) done(); else ctx.toast({ title: 'Copy Not Allowed', body: text, tone: 'wa' });
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback);
      else fallback();
    } catch (e) { fallback(); }
  }

  /* ---------- the price menu ---------- */
  function priceAt(clientX, clientY) {
    const series = o.getSeries();
    if (!series) return null;
    const r = box.getBoundingClientRect();
    const y = clientY - r.top;
    const x = clientX - r.left;
    const p0 = chart.panes()[0];
    const ph = p0 ? p0.getHeight() : box.clientHeight;
    if (y < 0 || y > ph || x < 0) return null;
    const raw = series.coordinateToPrice(y);
    if (raw == null || !(raw > 0)) return null;
    return calc.roundTick(raw, mkt().tick);
  }
  function menuHtml(px) {
    const m = mkt();
    const st = state();
    const mark = ticker ? ticker.mark : null;
    const b = bid();
    const a = ask();
    const n = size();
    const sz = ctx.fmt.size(n, m) + ' ' + m.base;
    const P = ctx.fmt.price(px, m);
    const rows = [];
    if (mark != null) {
      if (px < mark && (a == null || px < a)) rows.push(['limit', 'buy', 'Buy Limit']);
      if (px > mark && (b == null || px > b)) rows.push(['limit', 'sell', 'Sell Limit']);
      if (px > mark) rows.push(['stop', 'buy', 'Buy Stop Market']);
      if (px < mark) rows.push(['stop', 'sell', 'Sell Stop Market']);
    }
    let orders = '';
    if (st.act === 'signin') orders = '<button class="ch-mi" role="menuitem" data-c="signin"><span>Sign In To Trade</span></button>';
    else {
      orders = rows.map(([k, side, name]) => {
        const blocked = st.block === 'all' || st.block === side || !(n > 0);
        const ro = st.closeOnly && !blocked;
        const tip = blocked ? (!(n > 0) ? 'Enter a size first.' : st.why || st.text) : '';
        return '<button class="ch-mi" role="menuitem" data-c="' + k + '" data-side="' + side + '"' + (blocked ? ' disabled aria-disabled="true"' : '') + (tip ? ' title="' + esc(tip) + '"' : '') + '><i class="ch-cdot ' + (side === 'buy' ? 'up' : 'dn') + '" aria-hidden="true"></i><span>' + name + ' @ ' + esc(P) + '</span><kbd>' + esc(ro ? 'Reduce Only' : sz) + '</kbd></button>';
      }).join('');
      if (st.block && st.text && rows.length) orders = '<p class="ch-ctxw">' + esc(st.text) + '</p>' + orders;
    }
    return '<div class="ch-menu ch-ctx" role="menu" aria-label="' + esc('Actions at ' + P) + '">'
      + orders + (orders ? '<span class="ch-ctxd" role="separator"></span>' : '')
      + '<button class="ch-mi" role="menuitem" data-c="alert">' + BELL + '<span>Create Alert @ ' + esc(P) + '</span></button>'
      + '<button class="ch-mi" role="menuitem" data-c="copy">' + COPY + '<span>Copy Price</span></button></div>';
  }
  function openMenu(clientX, clientY, touch) {
    const px = priceAt(clientX, clientY);
    if (px == null) return false;
    const fake = { getBoundingClientRect: () => ({ left: clientX, right: clientX, top: clientY, bottom: clientY, width: 0, height: 0 }), contains: () => false };
    /* inside the chart in fullscreen and landscape (the chart covers the screen); otherwise on the page, so the phone's tab
       bar and header (their own layers) can't cover a menu that opens above the finger */
    const root = document.fullscreenElement === el || el.classList.contains('ch-max') || el.classList.contains('ch-land') ? el : document.body;
    const p = openPop(root, fake, menuHtml(px), { cls: 'menu ctx' + (touch ? ' touch' : ''), label: 'Chart Actions', onClose: () => { if (menu && menu.p === p) menu = null; } });
    const w = p.el.offsetWidth;
    const h = p.el.offsetHeight;
    let left;
    let top;
    if (touch) {
      /* above the finger when there is room, so the finger doesn't cover it */
      left = Math.max(8, Math.min(clientX - w / 2, innerWidth - w - 8));
      top = clientY - h - 28 >= 8 ? clientY - h - 28 : Math.min(clientY + 28, innerHeight - h - 8);
    } else {
      left = clientX + 2 + w > innerWidth - 8 ? Math.max(8, clientX - w - 2) : clientX + 2;
      top = clientY + 2 + h > innerHeight - 8 ? Math.max(8, clientY - h - 2) : clientY + 2;
    }
    p.el.style.left = Math.round(left) + 'px';
    p.el.style.top = Math.max(8, Math.round(top)) + 'px';
    /* focus the menu itself (arrows move into the rows) rather than ringing the first row after a mouse or touch press */
    p.el.tabIndex = -1;
    p.el.focus({ preventScroll: true });
    menu = { p, px, touch };
    let armed = null;
    p.el.addEventListener('pointerdown', (e) => { armed = e.target.closest('[data-c]'); });
    p.el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-c]');
      if (!b || b.disabled) return;
      if (e.detail !== 0 && armed !== b) return;
      closePop();
      const c = b.dataset.c;
      if (c === 'signin') ctx.signIn();
      else if (c === 'alert') addAlert(px);
      else if (c === 'copy') copyPrice(px);
      else atPrice(c, b.dataset.side, px);
    });
    p.el.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const list = [...p.el.querySelectorAll('[data-c]:not([disabled])')];
      const i = list.indexOf(document.activeElement);
      const nx = i < 0 ? list[e.key === 'ArrowDown' ? 0 : list.length - 1] : list[(i + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length];
      if (nx) nx.focus();
    });
    return true;
  }

  /* A press that belongs to something else keeps its own behaviour. */
  function ours(e) {
    if (o.drawingMode() || o.overlayBusy()) return false;
    return !(e.target.closest && e.target.closest('.ch-qt,.ch-ol-lab,.ch-ol-strip,.ch-dbar,.ch-tin,.ch-cbar,.ch-legend .ch-lr,.ch-pleg,.ch-state:not([hidden]) button,a,input'));
  }

  let lastType = 'mouse';
  let press = null;
  function onDown(e) {
    lastType = e.pointerType || 'mouse';
    if (press && e.pointerId !== press.id) { clearPress(); return; }
    if (e.pointerType !== 'touch' || !e.isPrimary || !ours(e)) return;
    const p = { id: e.pointerId, x: e.clientX, y: e.clientY, opened: false, timer: 0 };
    p.timer = setTimeout(() => {
      if (press !== p || o.drawingMode() || o.overlayBusy()) return;
      p.opened = openMenu(p.x, p.y, true);
    }, LONG_MS);
    press = p;
  }
  function onMove(e) {
    if (!press || e.pointerId !== press.id) return;
    const d = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    if (!press.opened && d > SLOP) clearPress();
    else if (press.opened && d > SLOP + 4) { closePop(); clearPress(); }
  }
  function onEnd(e) {
    if (!press || e.pointerId !== press.id) return;
    clearTimeout(press.timer);
    press = null;
  }
  function clearPress() {
    if (press) clearTimeout(press.timer);
    press = null;
  }
  function onContext(e) {
    if (lastType === 'touch' || press) { e.preventDefault(); return; }
    if (!ours(e)) return;
    if (openMenu(e.clientX, e.clientY, false)) e.preventDefault();
  }

  /* ---------- events ---------- */
  const stop = (e) => e.stopPropagation();
  qt.addEventListener('pointerdown', stop);
  qt.addEventListener('pointerup', stop);
  qt.addEventListener('click', (e) => {
    const b = e.target.closest('[data-qt]');
    if (b && !b.disabled) { quick(b.dataset.qt); return; }
    if (e.target.closest('[data-why]') && state().act === 'signin') ctx.signIn();
  });
  sizeIn.addEventListener('input', () => { fitSize(); paint(); });
  sizeIn.addEventListener('change', commitSize);
  sizeIn.addEventListener('blur', commitSize);
  sizeIn.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); sizeIn.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); writeSize(true); sizeIn.blur(); }
  });
  box.addEventListener('pointerdown', onDown);
  box.addEventListener('pointermove', onMove);
  box.addEventListener('pointerup', onEnd);
  box.addEventListener('pointercancel', onEnd);
  box.addEventListener('contextmenu', onContext);

  const offs = [
    ctx.store.watch(['accountId', 'session'], watch),
    ctx.store.watch(['conn', 'prefs', 'accounts', 'ticketSize'], () => { writeSize(false); paint(); })
  ];
  watch();

  return {
    layout,
    rect,
    marketChanged() { qt.dataset.ready = ''; closePop(); watch(); },
    menuOpen: () => !!menu,
    destroy() {
      clearPress();
      unsubs.forEach((f) => f());
      offs.forEach((f) => f());
      box.removeEventListener('pointerdown', onDown);
      box.removeEventListener('pointermove', onMove);
      box.removeEventListener('pointerup', onEnd);
      box.removeEventListener('pointercancel', onEnd);
      box.removeEventListener('contextmenu', onContext);
      qt.remove();
    }
  };
}
