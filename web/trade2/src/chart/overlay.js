/* Positions and orders on the chart (spec §5.7, polish §4.1), the price-scale tags, the last-price tag with the candle
   countdown, the live point and fill markers.
   - Lines are Lightweight Charts price lines with no axis label of their own. Everything else is an HTML layer over the
     canvas (pointer-events none on the layer, auto on the labels), placed by layout(), which the chart's one rAF loop
     calls; it only writes to the DOM when a coordinate or text changed.
   - Labels follow TradingView's "order line": [qty, filled in the line colour] [text in the line colour] [x], all at the
     same x near the middle of the pane. Phone labels have no x (the cards close things).
   - Axis tags: every line has a 20px tag on the price scale; the last price is one 36px two-line tag (price over the
     countdown). Tags never overlap: a tag that would touch a placed one moves to the nearest free spot (the line itself
     stays at the true price). Order: drag ghost, last price, lines, mark.
   - TP, SL, limit and stop lines drag to modify through ctx.engine (setPositionTpSl / modifyOrder). While dragging, a
     ghost line and label show the new price and the PnL if hit; a price that would trigger or fill at once turns red
     ("Would Trigger Now") and snaps back on release. With Confirm Orders on, release asks Confirm / Cancel (Enter / Esc).
     The buttons only take a click that started on them (a fresh press, or the keyboard), so the click a browser sends
     at the end of a touch drag can never confirm (QA blocker 1). On touch the question is a bar with 44px buttons on the
     half of the chart away from the finger. Changes are optimistic and roll back with the engine's reason on a refusal.
   - Every money and rule check stays in the engine; the invalid zone here only prevents obvious surprises. */

import { esc, setText } from '../core/dom.js';
import * as calc from './calc.js';
import { CI } from './ui.js';

const READ_ONLY = { breached: 1, passed: 1, halted: 1 };
const BELL = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 9a5.5 5.5 0 0 1 11 0c0 4.6 1.6 6.2 2.2 6.8a.7.7 0 0 1-.5 1.2H4.8a.7.7 0 0 1-.5-1.2C4.9 15.2 6.5 13.6 6.5 9z"/><path d="M10 20.2a2.3 2.3 0 0 0 4 0"/></svg>';

export function createOverlay(o) {
  const { ctx, chart, box } = o;
  const layer = document.createElement('div');
  layer.className = 'ch-ol-layer';
  box.appendChild(layer);
  const lastTag = document.createElement('div');
  lastTag.className = 'ch-tag ch-last';
  lastTag.hidden = true;
  lastTag.innerHTML = '<span class="ch-lp"></span><span class="ch-cd"></span>';
  layer.appendChild(lastTag);
  const markTag = document.createElement('div');
  markTag.className = 'ch-tag ch-mark';
  markTag.hidden = true;
  layer.appendChild(markTag);
  const livePt = document.createElement('i');
  livePt.className = 'ch-lpt';
  livePt.hidden = true;
  layer.appendChild(livePt);
  const tip = document.createElement('div');
  tip.className = 'ch-tip';
  tip.hidden = true;
  box.appendChild(tip);

  let series = null;
  let payload = null;
  let ticker = null;
  const lines = new Map();
  const override = new Map();
  let drag = null;
  let confirmState = null;
  let markersApi = null;
  let fills = [];
  let fillGroups = new Map();
  const TAG_H = 20;
  let boxes = [];
  let boxKey = '';

  const tok = () => o.tokens();
  const mkt = () => o.getMarket();
  const fp = (v) => ctx.fmt.price(v, mkt());
  const phone = () => o.isPhone();
  const lightTheme = () => tok().bg !== '#08080A';
  const orderColor = () => (lightTheme() ? tok().skytx : tok().sky);

  /* ---------- line definitions from the account payload ---------- */
  function defs() {
    return orderDefs().concat(alertDefs());
  }

  /* Price alerts for this market (store 'alerts', the markets lane fires them): a dashed hairline with a bell label, drag to
     move (no confirm, it is only an alert), x to delete. Shown signed in or out, and whatever the account's state. Fired
     alerts (firedAt set) and P&L alerts are not drawn. */
  function alertDefs() {
    const m = mkt();
    const t = tok();
    const list = ctx.store.get().alerts || [];
    return list.filter((a) => a && a.market === m.id && !a.firedAt && (a.kind === 'above' || a.kind === 'below') && a.value > 0).map((a) => ({
      key: 'a:' + a.id, kind: 'alert', alert: a, price: a.value, color: t.mu, style: 2, drag: true, close: true,
      text: 'Alert ' + (a.kind === 'above' ? 'Above ' : 'Below ') + fp(a.value), short: a.kind === 'above' ? 'Above' : 'Below', q: ''
    }));
  }

  function orderDefs() {
    const s = ctx.store.get();
    if (!payload || !payload.account || !s.session.signedIn || !o.show().orders) return [];
    const m = mkt();
    const t = tok();
    const acc = payload.account;
    const ro = !!READ_ONLY[acc.status];
    const out = [];
    const pos = (payload.positions || []).find((p) => p.market === m.id);
    if (pos) {
      const dir = pos.side === 'long' ? 1 : -1;
      const sideCol = pos.side === 'long' ? t.ok : t.no;
      const sideWord = pos.side === 'long' ? 'Long' : 'Short';
      out.push({ key: 'pos', price: pos.entryPrice, color: sideCol, style: 0, drag: false, close: !ro, pos, text: sideWord + ' ' + ctx.fmt.size(pos.size, m), pnl: pos.unrealizedPnl, short: sideWord, q: ctx.fmt.size(pos.size, m) });
      const pnlAt = (px) => (px - pos.entryPrice) * pos.size * dir;
      if (pos.tp) out.push({ key: 'tp', kind: 'tp', price: pos.tp, color: t.ok, style: 2, drag: !ro, close: !ro, pos, text: 'TP', pnl: pnlAt(pos.tp), pnlAt, short: 'TP', q: 'TP' });
      if (pos.sl) out.push({ key: 'sl', kind: 'sl', price: pos.sl, color: t.no, style: 2, drag: !ro, close: !ro, pos, text: 'SL', pnl: pnlAt(pos.sl), pnlAt, short: 'SL', q: 'SL' });
      if (pos.liqPrice) out.push({ key: 'liq', price: pos.liqPrice, color: t.wa, style: 1, drag: false, close: false, text: 'Liq. ' + fp(pos.liqPrice), short: 'Liq.', q: 'Liq.' });
      const dl = acc.rules && acc.rules.dailyLoss;
      if (dl && dl.floor != null && pos.size > 0 && ticker) {
        const room = acc.equity - dl.floor;
        const px = ticker.mark - (room / pos.size) * dir;
        if (px > 0 && room > 0) out.push({ key: 'floor', price: px, color: t.wa, style: 3, drag: false, close: false, text: 'Daily Loss Floor', short: 'Floor', q: 'Daily Loss Floor', qs: 'Floor' });
      }
    }
    for (const od of payload.orders || []) {
      if (od.market !== m.id || /^(tp|sl):/.test(od.id) || od.type === 'take-profit' || od.type === 'stop-loss') continue;
      const stop = od.type === 'stop-market' || od.type === 'stop-limit';
      const left = od.size - (od.filled || 0);
      const side = od.side === 'buy' ? 'Buy' : 'Sell';
      const price = stop ? od.triggerPrice : od.price;
      const text = stop ? 'Stop ' + side + ' ' + ctx.fmt.size(left, m) + ' @ Mark ' + (od.side === 'buy' ? '\u2265 ' : '\u2264 ') + fp(od.triggerPrice) : side + ' Limit ' + ctx.fmt.size(left, m);
      out.push({ key: 'o:' + od.id, kind: stop ? 'stop' : 'limit', order: od, price, color: orderColor(), style: 2, drag: !ro, close: true, text, short: stop ? 'Stop' : side, q: ctx.fmt.size(left, m), tl: side + (stop ? ' Stop' : ' Limit'), ts: stop ? side + ' Stop' : side });
    }
    return out;
  }

  /* [qty | text | x]: TP / SL show their PnL if hit, the position its live PnL (coloured by sign), orders their side. */
  function labelHtml(d) {
    const ph = phone();
    if (d.kind === 'alert') {
      const x = '<button class="ch-olx" data-x aria-label="Remove Alert At ' + esc(fp(d.price)) + '" title="Remove Alert">' + CI.close + '</button>';
      return '<span class="ch-olq ch-olbell" aria-hidden="true">' + BELL + '</span>' + (ph ? '' : '<span class="ch-olt">' + esc(d.short) + '</span>') + x;
    }
    const pnl = d.pnl != null ? '<b data-pnl' + (d.key === 'pos' ? ' class="' + (d.pnl >= 0 ? 'up' : 'dn') + '"' : '') + '>' + esc(ctx.fmt.usd(d.pnl, { sign: true })) + '</b>' : '';
    let tx = '';
    if (d.key === 'pos') tx = ph ? pnl : esc(d.short) + ' \u00b7 ' + pnl;
    else if (d.kind === 'tp' || d.kind === 'sl') tx = pnl;
    else if (d.order) tx = esc(ph ? d.ts : d.tl);
    const x = !ph && d.close ? '<button class="ch-olx" data-x aria-label="' + (d.key === 'pos' ? 'Close Position At Market' : d.kind === 'tp' ? 'Remove Take Profit' : d.kind === 'sl' ? 'Remove Stop Loss' : 'Cancel Order') + '" title="' + (d.key === 'pos' ? 'Close At Market' : d.kind === 'tp' || d.kind === 'sl' ? 'Remove' : 'Cancel') + '">' + CI.close + '</button>' : '';
    return '<span class="ch-olq">' + esc(ph && d.qs ? d.qs : d.q) + '</span>' + (tx ? '<span class="ch-olt">' + tx + '</span>' : '') + x;
  }

  function sync() {
    if (!series) return;
    const list = defs();
    const seen = new Set();
    for (const d of list) {
      if (override.has(d.key)) d.price = override.get(d.key);
      seen.add(d.key);
      let L = lines.get(d.key);
      if (!L) {
        const el = document.createElement('div');
        el.className = 'ch-ol';
        el.dataset.k = d.key;
        el.innerHTML = '<div class="ch-ol-strip"></div><div class="ch-ol-lab" tabindex="-1"></div>';
        layer.appendChild(el);
        const tag = document.createElement('div');
        tag.className = 'ch-tag';
        tag.hidden = true;
        layer.appendChild(tag);
        if (d.kind === 'alert') { el.classList.add('alert'); tag.classList.add('alert'); }
        L = { el, tag, lab: el.querySelector('.ch-ol-lab'), strip: el.querySelector('.ch-ol-strip'), pl: null, html: '', y: null, w: 0, d };
        lines.set(d.key, L);
      }
      L.d = d;
      const opts = { price: d.price, color: d.color, lineWidth: 1, lineStyle: d.style, axisLabelVisible: false, title: '' };
      if (!L.pl) L.pl = series.createPriceLine(opts);
      else if (L.price !== d.price || L.color !== d.color) L.pl.applyOptions(opts);
      L.price = d.price;
      L.color = d.color;
      const html = labelHtml(d);
      if (html !== L.html) {
        L.lab.innerHTML = html;
        L.html = html;
        L.w = L.lab.offsetWidth;
        L.y = null;
      }
      L.el.style.setProperty('--c', d.color);
      L.tag.style.setProperty('--c', d.color);
      setText(L.tag, fp(d.price));
      L.el.classList.toggle('drag', !!d.drag);
      L.el.classList.toggle('compact', phone());
      if (d.drag) L.lab.setAttribute('aria-label', d.text + ': drag to change the price');
      if (d.order && d.kind === 'stop') L.lab.title = d.text;
    }
    for (const [k, L] of lines) {
      if (seen.has(k)) continue;
      if (drag && drag.key === k) cancelDrag();
      if (L.pl) { try { series.removePriceLine(L.pl); } catch (e) { /* ignore */ } }
      L.el.remove();
      L.tag.remove();
      lines.delete(k);
      override.delete(k);
    }
  }

  function clearLines() {
    for (const L of lines.values()) {
      if (L.pl && series) { try { series.removePriceLine(L.pl); } catch (e) { /* ignore */ } }
      L.el.remove();
      L.tag.remove();
    }
    lines.clear();
  }

  /* ---------- layout (rAF loop) ---------- */
  function layout() {
    if (!series) return;
    const ts = chart.timeScale();
    const pw = ts.width();
    const p0 = chart.panes()[0];
    const ph = p0 ? p0.getHeight() : box.clientHeight;
    const psw = chart.priceScale('right').width();
    const tags = [];
    const vis = [];
    for (const L of lines.values()) {
      const y = series.priceToCoordinate(L.d.price);
      if (y == null || y < -2 || y > ph + 2) {
        if (!L.el.hidden) L.el.hidden = true;
        if (!L.tag.hidden) L.tag.hidden = true;
        continue;
      }
      vis.push({ L, y: Math.round(y) });
      tags.push({ el: L.tag, y: Math.round(y), h: TAG_H, pri: 2 });
    }
    vis.sort((a, b) => a.y - b.y);
    let prev = -1e9;
    const rows = !o.legendRows ? [] : o.legendRows();
    const base = Math.round(pw * (phone() ? 0.36 : 0.42));
    for (const v of vis) {
      const ly = Math.max(Math.min(Math.max(v.y, 11), ph - 11), prev + 22);
      prev = ly;
      const L = v.L;
      if (L.el.hidden) L.el.hidden = false;
      const w = L.w || 120;
      let lx = Math.max(8, Math.min(base, pw - w - 8));
      for (const r of rows) if (ly + 10 > r.top && ly - 10 < r.bottom && lx < r.right + 8) lx = Math.max(8, Math.min(r.right + 8, pw - w - 8));
      const key = v.y + ':' + ly + ':' + lx + ':' + pw;
      if (L.y === key) continue;
      L.y = key;
      L.el.style.transform = 'translate3d(0,' + v.y + 'px,0)';
      L.lab.style.transform = 'translate3d(' + lx + 'px,' + (ly - v.y) + 'px,0)';
      L.el.style.width = pw + 'px';
    }
    if (drag && drag.ghostEl && drag.ghostEl.firstChild) {
      const y = series.priceToCoordinate(drag.price);
      if (y != null) {
        const yy = Math.round(y);
        drag.ghostEl.style.transform = 'translate3d(0,' + yy + 'px,0)';
        const gw = drag.ghostEl.firstChild.offsetWidth;
        const gx = Math.max(8, Math.min(base, pw - gw - 8));
        drag.ghostEl.firstChild.style.transform = 'translate3d(' + gx + 'px,' + (Math.min(Math.max(yy, 11), ph - 11) - yy) + 'px,0)';
        if (drag.tag) tags.push({ el: drag.tag, y: yy, h: TAG_H, pri: 0 });
      }
      drag.ghostEl.style.width = pw + 'px';
    }
    lastTagLayout(ph, tags);
    markLayout(ph, tags);
    livePoint(pw, ph);
    placeTags(tags, ph, pw, psw);
  }

  /* Nearest free spot for a tag of height h wanting top `want` among the tags already placed (1px apart). */
  function freeTop(want, h, placed, ph) {
    const hit = (top) => placed.find((p) => top < p.bottom + 1 && top + h + 1 > p.top);
    if (!hit(want)) return want;
    let dn = want;
    let up = want;
    let p;
    let n = 0;
    while ((p = hit(dn)) && n++ < 30) dn = p.bottom + 1;
    n = 0;
    while ((p = hit(up)) && n++ < 30) up = p.top - h - 1;
    const dnOk = dn + h <= ph;
    const upOk = up >= 0;
    if (dnOk && (!upOk || dn - want <= want - up)) return dn;
    return upOk ? up : dn;
  }

  function placeTags(tags, ph, pw, psw) {
    tags.sort((a, b) => a.pri - b.pri || a.y - b.y);
    const placed = [];
    let bk = '';
    for (const g of tags) {
      const top = freeTop(g.y - (g.off != null ? g.off : g.h / 2), g.h, placed, ph);
      placed.push({ top, bottom: top + g.h });
      bk += Math.round(top) + ',' + g.h + ';';
      if (g.el.hidden) g.el.hidden = false;
      const key = Math.round(top) + ':' + pw + ':' + psw;
      if (g.el._k === key) continue;
      g.el._k = key;
      g.el.style.transform = 'translate3d(' + pw + 'px,' + Math.round(top) + 'px,0)';
      g.el.style.width = psw + 'px';
    }
    boxes = placed;
    if (bk !== boxKey) {
      boxKey = bk;
      if (o.onTags) o.onTags();
    }
  }

  function countdown() {
    const bars = o.getBars();
    const b = bars[bars.length - 1];
    if (!b) return '';
    const ms = Math.max(0, calc.barEnd(b.time, o.getTf()) * 1000 - ctx.now());
    return ms >= 86400000 ? Math.floor(ms / 86400000) + 'd ' + String(Math.floor((ms % 86400000) / 3600000)).padStart(2, '0') + 'h' : ctx.fmt.clock(ms);
  }

  /* The last-price tag replaces the library's own (lastValueVisible is off on the main series): price over countdown. */
  function lastTagLayout(ph, tags) {
    const bars = o.getBars();
    const v = o.lastValue();
    const y = bars.length && v != null ? series.priceToCoordinate(v) : null;
    if (y == null || y < 0 || y > ph) { if (!lastTag.hidden) lastTag.hidden = true; return; }
    const sh = o.show();
    const cd = sh.countdown ? countdown() : '';
    const col = o.lastColor();
    if (lastTag._c !== col) { lastTag._c = col; lastTag.style.setProperty('--c', col); }
    lastTag.classList.toggle('nocd', !sh.countdown);
    setText(lastTag.firstChild, fp(v));
    setText(lastTag.lastChild, cd);
    lastTag.title = cd ? 'Candle Closes In ' + cd : '';
    tags.push({ el: lastTag, y: Math.round(y), h: sh.countdown ? 36 : TAG_H, off: TAG_H / 2, pri: 1 });
  }

  function markLayout(ph, tags) {
    const on = o.show().mark && ticker && ticker.mark;
    const y = on ? series.priceToCoordinate(ticker.mark) : null;
    if (y == null || y < 0 || y > ph) { if (!markTag.hidden) markTag.hidden = true; return; }
    setText(markTag, fp(ticker.mark));
    markTag.title = 'Mark Price';
    tags.push({ el: markTag, y: Math.round(y), h: TAG_H, pri: 3 });
  }

  /* A small dot on the last close (polish §4.1 "live point"): 2.6px in the candle colour with a 7px ring at 16%. */
  function livePoint(pw, ph) {
    const bars = o.getBars();
    const v = o.lastValue();
    const x = bars.length ? chart.timeScale().logicalToCoordinate(bars.length - 1) : null;
    const y = v != null ? series.priceToCoordinate(v) : null;
    if (x == null || y == null || x < 0 || x > pw || y < 0 || y > ph) { if (!livePt.hidden) livePt.hidden = true; return; }
    if (livePt.hidden) livePt.hidden = false;
    const col = o.lastColor();
    if (livePt._c !== col) { livePt._c = col; livePt.style.setProperty('--c', col); }
    const key = Math.round(x) + ':' + Math.round(y);
    if (livePt._k === key) return;
    livePt._k = key;
    livePt.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
  }

  /* ---------- dragging ---------- */
  async function bestPrices() {
    try {
      const bk = await ctx.engine.getBook({ market: mkt().id, depth: 1 });
      return { bid: bk && bk.bids[0] ? bk.bids[0][0] : null, ask: bk && bk.asks[0] ? bk.asks[0][0] : null };
    } catch (e) { return { bid: null, ask: null }; }
  }

  function problem(d, px) {
    const mark = ticker ? ticker.mark : null;
    if (d.kind === 'alert') return null;
    if (d.kind === 'tp' || d.kind === 'sl') {
      if (mark == null) return null;
      const long = d.pos.side === 'long';
      if (d.kind === 'tp' && (long ? px <= mark : px >= mark)) return 'Take Profit must be ' + (long ? 'above' : 'below') + ' the mark price (' + fp(mark) + ').';
      if (d.kind === 'sl' && (long ? px >= mark : px <= mark)) return 'Stop Loss must be ' + (long ? 'below' : 'above') + ' the mark price (' + fp(mark) + ').';
      return null;
    }
    const od = d.order;
    if (d.kind === 'limit' && drag && drag.book) {
      const { bid, ask } = drag.book;
      if (od.side === 'buy' && ask != null && px >= ask) return 'A buy limit at or above the best ask (' + fp(ask) + ') would fill now.';
      if (od.side === 'sell' && bid != null && px <= bid) return 'A sell limit at or below the best bid (' + fp(bid) + ') would fill now.';
    }
    if (d.kind === 'stop' && mark != null) {
      if (od.side === 'buy' && px <= mark) return 'A buy stop must be above the mark price (' + fp(mark) + ').';
      if (od.side === 'sell' && px >= mark) return 'A sell stop must be below the mark price (' + fp(mark) + ').';
    }
    return null;
  }

  function ghostText(d, px, bad) {
    if (d.kind === 'alert') {
      const mark = ticker ? ticker.mark : null;
      return 'Alert \u2192 ' + fp(px) + (mark != null ? ' \u00b7 ' + (px < mark ? 'Below' : 'Above') + ' Mark' : '');
    }
    const name = d.kind === 'tp' ? 'TP' : d.kind === 'sl' ? 'SL' : d.text.replace(/ @ Mark.*$/, '');
    let s = name + ' \u2192 ' + fp(px);
    if (bad) return s + ' \u00b7 ' + (d.kind === 'limit' ? 'Would Fill Now' : 'Would Trigger Now');
    if (d.pnlAt) s += ' \u00b7 ' + ctx.fmt.usd(d.pnlAt(px), { sign: true });
    else if (d.order) s += ' \u00b7 ' + ctx.fmt.usd(px * (d.order.size - (d.order.filled || 0)));
    return s + (phone() ? '' : ' \u00b7 Release To Confirm');
  }

  function startDrag(e, L, target) {
    const d = L.d;
    if (!d.drag || drag || confirmState) return;
    e.preventDefault();
    e.stopPropagation();
    try { target.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
    chart.applyOptions({ handleScroll: false, handleScale: false });
    const ghostEl = document.createElement('div');
    ghostEl.className = 'ch-ol ghost';
    ghostEl.innerHTML = '<div class="ch-ol-lab" role="status"></div>';
    layer.appendChild(ghostEl);
    const tag = document.createElement('div');
    tag.className = 'ch-tag';
    layer.appendChild(tag);
    const r = box.getBoundingClientRect();
    drag = { key: d.key, d, id: e.pointerId, target, price: d.price, orig: d.price, y0: e.clientY, r, ghostEl, tag, moved: false, book: null, pl: null, touch: e.pointerType === 'touch' };
    bestPrices().then((b) => { if (drag) { drag.book = b; moveTo(drag.lastY != null ? drag.lastY : e.clientY); } });
    L.el.classList.add('dragging');
    const move = (ev) => { if (drag && ev.pointerId === drag.id) { ev.preventDefault(); drag.lastY = ev.clientY; schedule(); } };
    const up = (ev) => { if (drag && ev.pointerId === drag.id) endDrag(); };
    const cancel = (ev) => { if (drag && ev.pointerId === drag.id) cancelDrag(); };
    let raf = 0;
    function schedule() {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; if (drag) moveTo(drag.lastY); });
    }
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', cancel);
    drag.off = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', cancel);
      if (raf) cancelAnimationFrame(raf);
    };
    moveTo(e.clientY);
  }

  function moveTo(clientY) {
    if (!drag || !series) return;
    const m = mkt();
    if (Math.abs(clientY - drag.y0) >= 3) drag.moved = true;
    const raw = series.coordinateToPrice(clientY - drag.r.top);
    if (raw == null) return;
    const px = drag.moved ? calc.roundTick(raw, m.tick) : drag.orig;
    drag.price = px;
    const bad = drag.moved ? problem(drag.d, px) : null;
    drag.bad = bad;
    const t = tok();
    const col = bad ? t.no : drag.d.kind === 'alert' ? t.mu : lightTheme() ? t.skytx : t.sky;
    const opts = { price: px, color: col, lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: '' };
    if (!drag.pl) drag.pl = series.createPriceLine(opts); else drag.pl.applyOptions(opts);
    drag.ghostEl.classList.toggle('bad', !!bad);
    drag.ghostEl.style.setProperty('--c', col);
    drag.tag.style.setProperty('--c', col);
    setText(drag.tag, fp(px));
    setText(drag.ghostEl.firstChild, ghostText(drag.d, px, bad));
    layout();
  }

  function cleanupDrag() {
    if (!drag) return;
    drag.off();
    if (drag.pl && series) { try { series.removePriceLine(drag.pl); } catch (e) { /* ignore */ } }
    drag.ghostEl.remove();
    drag.tag.remove();
    if (drag.bar) drag.bar.remove();
    const L = lines.get(drag.key);
    if (L) L.el.classList.remove('dragging');
    drag = null;
    o.restoreHandles();
  }

  function cancelDrag() {
    if (confirmState) { confirmState.done(false); return; }
    cleanupDrag();
  }

  function snapBack() {
    const g = drag;
    const y = series.priceToCoordinate(g.orig);
    if (y != null && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      g.ghostEl.style.transition = 'transform .2s ease-out';
      g.ghostEl.style.transform = 'translate3d(0,' + Math.round(y) + 'px,0)';
      if (g.pl) g.pl.applyOptions({ price: g.orig });
      const ghost = g.ghostEl;
      g.ghostEl = document.createElement('div');
      setTimeout(() => ghost.remove(), 220);
    }
    cleanupDrag();
  }

  function endDrag() {
    const g = drag;
    if (!g.moved || g.price === g.orig) { cleanupDrag(); return; }
    if (g.bad) {
      ctx.toast({ title: 'Not Moved', body: g.bad, tone: 'wa' });
      snapBack();
      return;
    }
    g.off();
    if (g.d.kind === 'alert') { moveAlert(g.d.alert, g.price); cleanupDrag(); return; }
    const prefs = ctx.store.get().prefs || {};
    if (prefs.confirmOrders === false) { apply(g.d, g.price); cleanupDrag(); return; }
    const words = esc(ghostText(g.d, g.price, null).replace(' \u00b7 Release To Confirm', ''));
    let host;
    if (g.touch || phone()) {
      /* Touch: a bar on the half of the pane away from the finger, so nothing appears under it on release. */
      const p0 = chart.panes()[0];
      const ph = p0 ? p0.getHeight() : box.clientHeight;
      const low = (g.lastY != null ? g.lastY : g.y0) - g.r.top > ph / 2;
      host = document.createElement('div');
      host.className = 'ch-cbar ' + (low ? 'at-top' : 'at-bottom');
      host.setAttribute('role', 'alertdialog');
      host.setAttribute('aria-label', 'Confirm The New Price');
      host.style.setProperty('--c', g.ghostEl.style.getPropertyValue('--c'));
      host.innerHTML = '<span class="ch-cbt">' + words + '</span><button class="ch-chip" data-no>Cancel</button><button class="ch-chip ok" data-ok>Confirm</button>';
      layer.appendChild(host);
      g.bar = host;
      setText(g.ghostEl.firstChild, ghostText(g.d, g.price, null).replace(' \u00b7 Release To Confirm', ''));
    } else {
      host = g.ghostEl.firstChild;
      host.innerHTML = words + '<button class="ch-chip ok" data-ok>Confirm</button><button class="ch-chip" data-no>Cancel</button>';
      g.ghostEl.classList.add('ask');
    }
    const okB = host.querySelector('[data-ok]');
    const noB = host.querySelector('[data-no]');
    const key = (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); finish(true); }
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(false); }
    };
    function finish(ok) {
      document.removeEventListener('keydown', key, true);
      confirmState = null;
      if (ok) apply(g.d, g.price);
      cleanupDrag();
    }
    /* A click counts only if it began on this button (pointerdown after the question appeared) or came from the keyboard
       (detail 0). The click a browser fires when the drag's finger lifts did not start here, so it is ignored. */
    let armed = null;
    const press = (ev) => { ev.stopPropagation(); armed = ev.currentTarget; };
    const take = (ok) => (ev) => {
      ev.stopPropagation();
      if (ev.detail !== 0 && armed !== ev.currentTarget) return;
      finish(ok);
    };
    okB.addEventListener('pointerdown', press);
    noB.addEventListener('pointerdown', press);
    okB.addEventListener('click', take(true));
    noB.addEventListener('click', take(false));
    document.addEventListener('keydown', key, true);
    confirmState = { done: finish };
    if (!g.touch) okB.focus({ preventScroll: true });
  }

  /* Alerts move at once; the side (above / below) follows the new price against the mark. */
  function moveAlert(a, px) {
    const mark = ticker ? ticker.mark : null;
    const kind = mark != null ? (px < mark ? 'below' : 'above') : a.kind;
    ctx.store.set({ alerts: (ctx.store.get().alerts || []).map((x) => (x.id === a.id ? { ...x, value: px, kind } : x)) });
  }

  function removeAlert(a) {
    const before = ctx.store.get().alerts || [];
    ctx.store.set({ alerts: before.filter((x) => x.id !== a.id) });
    ctx.toast({ title: 'Alert Removed', body: a.market + ' ' + fp(a.value), tone: '', action: { label: 'Undo', onClick: () => { const now = ctx.store.get().alerts || []; if (!now.some((x) => x.id === a.id)) ctx.store.set({ alerts: now.concat(a) }); } } });
  }

  async function apply(d, px) {
    const s = ctx.store.get();
    const m = mkt();
    override.set(d.key, px);
    sync();
    layout();
    let r;
    const word = d.kind === 'tp' ? 'Take Profit' : d.kind === 'sl' ? 'Stop Loss' : d.kind === 'stop' ? 'Stop Order' : 'Limit Order';
    try {
      if (d.kind === 'tp' || d.kind === 'sl') r = await ctx.engine.setPositionTpSl({ accountId: s.accountId, market: m.id, [d.kind]: px });
      else if (d.kind === 'limit') r = await ctx.engine.modifyOrder({ accountId: s.accountId, orderId: d.order.id, price: px });
      else {
        const req = { accountId: s.accountId, orderId: d.order.id, triggerPrice: px };
        if (d.order.type === 'stop-limit' && d.order.price) req.price = calc.roundTick(d.order.price + (px - d.order.triggerPrice), m.tick);
        r = await ctx.engine.modifyOrder(req);
      }
    } catch (e) {
      r = { ok: false, message: 'No connection. Try again in a moment.' };
    }
    if (r && r.ok) {
      ctx.toast({ title: word + ' Moved To ' + fp(px), body: m.id, tone: 'sk' });
      setTimeout(() => { override.delete(d.key); sync(); }, 400);
    } else {
      override.delete(d.key);
      sync();
      ctx.toast({ title: word + ' Not Moved', body: (r && r.message) || 'The engine refused the change.', tone: 'no' });
    }
  }

  async function onClose(L) {
    const d = L.d;
    if (d.kind === 'alert') { removeAlert(d.alert); return; }
    const s = ctx.store.get();
    const m = mkt();
    if (d.key === 'pos') {
      const p = d.pos;
      ctx.confirm({
        title: 'Close Position?',
        body: '<p class="num">' + esc((p.side === 'long' ? 'Long ' : 'Short ') + ctx.fmt.size(p.size, m) + ' ' + m.base + ' on ' + m.id) + '</p><p>Closes at market. Est. PnL <b class="num ' + (p.unrealizedPnl >= 0 ? 'up' : 'dn') + '">' + esc(ctx.fmt.usd(p.unrealizedPnl, { sign: true })) + '</b></p>',
        yes: 'Close At Market',
        tone: 'no',
        onYes: async () => {
          const r = await ctx.engine.closePosition({ accountId: s.accountId, market: m.id });
          if (!r.ok) ctx.toast({ title: 'Not Closed', body: r.message, tone: 'no' });
        }
      });
      return;
    }
    let r;
    if (d.kind === 'tp' || d.kind === 'sl') r = await ctx.engine.setPositionTpSl({ accountId: s.accountId, market: m.id, [d.kind]: null });
    else r = await ctx.engine.cancelOrder({ accountId: s.accountId, orderId: d.order.id });
    if (r && r.ok) ctx.toast({ title: d.kind === 'tp' ? 'Take Profit Removed' : d.kind === 'sl' ? 'Stop Loss Removed' : 'Order Cancelled', body: d.kind === 'tp' || d.kind === 'sl' ? m.id : d.text, tone: '' });
    else ctx.toast({ title: 'Not Changed', body: (r && r.message) || '', tone: 'no' });
  }

  layer.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.ch-ol');
    if (!el || el.classList.contains('ghost')) return;
    if (e.target.closest('[data-x]')) { e.stopPropagation(); return; }
    const L = lines.get(el.dataset.k);
    if (!L) return;
    if (!L.d.drag) { e.stopPropagation(); return; }
    startDrag(e, L, e.target.closest('.ch-ol-lab,.ch-ol-strip') || el);
  });
  layer.addEventListener('click', (e) => {
    const b = e.target.closest('[data-x]');
    if (!b) return;
    const L = lines.get(b.closest('.ch-ol').dataset.k);
    if (L) onClose(L);
  });

  /* ---------- fill markers ---------- */
  function buildMarkers() {
    if (!series) return;
    const s = ctx.store.get();
    const t = tok();
    const m = mkt();
    const tf = o.getTf();
    const bars = o.getBars();
    fillGroups = new Map();
    const on = s.session.signedIn && o.show().execs && bars.length;
    const list = [];
    if (on) {
      const first = bars[0].time;
      for (const f of fills) {
        if (f.market !== m.id) continue;
        const ts = calc.bucket(Math.floor(f.time / 1000), tf);
        if (ts < first) continue;
        const k = ts + ':' + f.side;
        if (!fillGroups.has(k)) fillGroups.set(k, { time: ts, side: f.side, fills: [] });
        fillGroups.get(k).fills.push(f);
      }
      for (const [k, g] of fillGroups) {
        const buy = g.side === 'buy';
        list.push({ id: k, time: g.time, position: buy ? 'belowBar' : 'aboveBar', shape: buy ? 'arrowUp' : 'arrowDown', color: buy ? t.ok : t.no, text: (buy ? 'B' : 'S') + (g.fills.length > 1 ? ' \u00d7' + g.fills.length : ''), size: 1 });
      }
      list.sort((a, b) => a.time - b.time);
    }
    if (!markersApi) markersApi = window.LightweightCharts.createSeriesMarkers(series, list);
    else markersApi.setMarkers(list);
  }

  async function loadFills() {
    const s = ctx.store.get();
    if (!s.session.signedIn || !s.accountId) { fills = []; buildMarkers(); return; }
    try { fills = await ctx.engine.getFills(s.accountId, { limit: 200 }); } catch (e) { fills = []; }
    buildMarkers();
  }

  function hover(param) {
    const id = param && param.hoveredObjectId;
    const g = id != null ? fillGroups.get(id) : null;
    if (!g || !param.point) { if (!tip.hidden) tip.hidden = true; return; }
    const m = mkt();
    const size = g.fills.reduce((a, f) => a + f.size, 0);
    const avg = g.fills.reduce((a, f) => a + f.price * f.size, 0) / (size || 1);
    const fee = g.fills.reduce((a, f) => a + (f.fee || 0), 0);
    const pnl = g.fills.reduce((a, f) => a + (f.realizedPnl || 0), 0);
    const buy = g.side === 'buy';
    tip.innerHTML = '<b class="' + (buy ? 'up' : 'dn') + '">' + (buy ? 'Buy ' : 'Sell ') + esc(ctx.fmt.size(size, m)) + ' ' + esc(m.base) + (g.fills.length > 1 ? ' \u00b7 ' + g.fills.length + ' Fills' : '') + '</b>'
      + '<span>Price</span><i class="num">' + esc(fp(avg)) + '</i><span>Fee</span><i class="num">' + esc(ctx.fmt.usd(fee)) + '</i>'
      + (pnl ? '<span>Realized PnL</span><i class="num ' + (pnl >= 0 ? 'up' : 'dn') + '">' + esc(ctx.fmt.usd(pnl, { sign: true })) + '</i>' : '');
    tip.hidden = false;
    const w = tip.offsetWidth;
    const x = Math.min(box.clientWidth - w - 8, param.point.x + 14);
    tip.style.transform = 'translate3d(' + Math.max(4, x) + 'px,' + Math.max(4, param.point.y - 30) + 'px,0)';
  }

  return {
    attach(s) {
      clearLines();
      if (markersApi) { try { markersApi.detach(); } catch (e) { /* ignore */ } markersApi = null; }
      series = s;
      sync();
      buildMarkers();
    },
    setPayload(p) { payload = p; sync(); },
    setTicker(tk) { ticker = tk; },
    sync,
    layout,
    loadFills,
    buildMarkers,
    hover,
    dragging: () => !!drag || !!confirmState,
    tagBoxes: () => boxes,
    escape() { if (drag || confirmState) { cancelDrag(); return true; } return false; },
    themeChanged() { clearLines(); lastTag._c = ''; livePt._c = ''; sync(); buildMarkers(); },
    reset() { payload = null; clearLines(); fills = []; buildMarkers(); },
    destroy() {
      if (drag) cleanupDrag();
      clearLines();
      if (markersApi) { try { markersApi.detach(); } catch (e) { /* ignore */ } }
      layer.remove();
      tip.remove();
    }
  };
}
