/* Positions and orders on the chart (spec §5.7, polish §4.1), the price-scale tags, the last-price tag with the candle
   countdown, the live point and fill markers.
   - Lines are Lightweight Charts price lines with no axis label of their own. Everything else is an HTML layer over the
     canvas (pointer-events none on the layer, auto on the labels), placed by layout(), which the chart's one rAF loop
     calls; it only writes to the DOM when a coordinate or text changed.
   - Labels follow TradingView's "order line": [qty, filled in the line colour] [text in the line colour] [x], all at the
     same x near the middle of the pane. On phones only the position keeps its x (the cards remove the rest).
   - Axis tags: every line has a 20px tag on the price scale; the last price is one 36px two-line tag (price over the
     countdown). Tags never overlap: a tag that would touch a placed one moves to the nearest free spot (the line itself
     stays at the true price). Order: drag ghost, last price, lines, mark.
   - TP, SL, limit and stop lines drag to modify through ctx.engine (setPositionTpSl / modifyOrder), by the distance the
     pointer moves from where it pressed. While dragging, a
     ghost line and label show the new price and the PnL if hit; a price that would trigger or fill at once turns red
     ("Would Trigger Now") and snaps back on release. With Confirm Orders on, release asks Confirm / Cancel (Enter / Esc).
     The buttons only take a click that started on them (a fresh press, or the keyboard), so the click a browser sends
     at the end of a touch drag can never confirm (QA blocker 1). On touch the question is a bar with 44px buttons on the
     half of the chart away from the finger. Changes are optimistic and roll back with the engine's reason on a refusal.
   - Every money and rule check stays in the engine; the invalid zone here only prevents obvious surprises.
   - Trades on the chart ("Show My Trades", prefs.show.trades, on by default): fill arrows at the fill price, a card on hover
     or tap, dashed connectors for closed trades in view; with the position lines, a light P&L band from entry to mark and a
     "Liq." edge pill when the liquidation price is off the visible range. */

import { pairName } from '../core/format.js';
import { esc, setText } from '../core/dom.js';
import * as calc from './calc.js';
import { CI } from './ui.js';
import { shownLiq } from '../core/risk.js';
import { levelCancelled } from '../core/level-text.js';
import { pendingToast } from '../ticket/confirm.js';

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
  const volTag = document.createElement('div');
  volTag.className = 'ch-tag ch-volt';
  volTag.hidden = true;
  layer.appendChild(volTag);
  const livePt = document.createElement('i');
  livePt.className = 'ch-lpt';
  livePt.hidden = true;
  layer.appendChild(livePt);
  const tip = document.createElement('div');
  tip.className = 'ch-tip';
  tip.hidden = true;
  box.appendChild(tip);
  /* Trades on the chart: the open position's P&L band and the closed-trade connectors sit under the lines (first in the
     layer); the edge pill points at a liquidation price that is off the visible price range. */
  const band = document.createElement('div');
  band.className = 'ch-band';
  band.hidden = true;
  layer.insertBefore(band, layer.firstChild);
  const segSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  segSvg.setAttribute('class', 'ch-segs');
  segSvg.setAttribute('aria-hidden', 'true');
  layer.insertBefore(segSvg, band.nextSibling);
  const edge = document.createElement('div');
  edge.className = 'ch-edge';
  edge.hidden = true;
  layer.appendChild(edge);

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
  let shown = [];
  let trips = [];
  let rangeKey = '';
  let segKey = '';
  let tipPinned = null;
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
    const ro = !!o.readOnly || !!READ_ONLY[acc.status];
    const out = [];
    const pos = (payload.positions || []).find((p) => p.market === m.id);
    if (pos) {
      const dir = pos.side === 'long' ? 1 : -1;
      const sideCol = pos.side === 'long' ? t.ok : t.no;
      const sideWord = pos.side === 'long' ? 'Long' : 'Short';
      out.push({ key: 'pos', price: pos.entryPrice, color: sideCol, style: 0, drag: false, close: !ro, pos, text: sideWord + ' ' + ctx.fmt.size(pos.size, m), pnl: pos.unrealizedPnl, short: sideWord, q: ctx.fmt.size(pos.size, m) });
      const pnlAt = (px) => (px - pos.entryPrice) * pos.size * dir;
      if (pos.tp) out.push({ key: 'tp', kind: 'tp', price: pos.tp, color: t.ok, style: 2, drag: !ro, close: !ro, pos, text: 'TP', pnl: pnlAt(pos.tp), pnlAt, short: 'TP', q: 'TP' });
      /* a trailing stop: the engine moves the line, so it is not dragged (it can still be removed) */
      if (pos.sl) { const tr = !!pos.slTrail; out.push({ key: 'sl', kind: 'sl', price: pos.sl, color: t.no, style: 2, drag: !ro && !tr, close: !ro, pos, text: tr ? 'Trailing SL' : 'SL', pnl: pnlAt(pos.sl), pnlAt, short: tr ? 'Trail' : 'SL', q: tr ? 'Trailing SL' : 'SL', qs: tr ? 'Trail' : 'SL' }); }
      /* a liquidation price on the winning side of the position (an engine glitch) is not drawn */
      const refPx = ticker && ticker.mark ? ticker.mark : pos.markPrice || pos.entryPrice;
      if (shownLiq(pos.liqPrice, refPx) && (pos.side === 'long' ? pos.liqPrice < refPx : pos.liqPrice > refPx)) out.push({ key: 'liq', price: pos.liqPrice, color: t.wa, style: 1, drag: false, close: false, text: 'Liq. ' + fp(pos.liqPrice), short: 'Liq.', q: 'Liq.' });
      const dl = acc.rules && acc.rules.dailyLoss;
      if (dl && dl.floor != null && pos.size > 0 && ticker) {
        const room = acc.equity - dl.floor;
        const px = ticker.mark - (room / pos.size) * dir;
        if (px > 0 && room > 0) out.push({ key: 'floor', price: px, color: t.wa, style: 3, drag: false, close: false, text: 'Daily Loss Floor', short: 'Floor', q: 'Daily Loss Floor', qs: 'Floor' });
      }
    }
    for (const od of payload.orders || []) {
      /* a take profit level (TP1-3, its own order): drag moves its trigger, x cancels it; the PnL is for its own size */
      if (od.market === m.id && od.leg && od.type === 'take-profit' && od.status !== 'waiting' && pos) {
        const left = (od.size || 0) - (od.filled || 0);
        const lp = (px) => (pos.side === 'long' ? 1 : -1) * (px - pos.entryPrice) * left;
        const nm = 'TP' + od.leg.no;
        out.push({ key: 'o:' + od.id, kind: 'tpl', order: od, price: od.triggerPrice, color: t.ok, style: 2, drag: !ro && !od.triggered, close: !ro && !o.readOnly, pos, text: nm, pnl: lp(od.triggerPrice), pnlAt: lp, short: nm, q: nm + ' ' + ctx.fmt.size(left, m), qs: nm });
        continue;
      }
      if (od.market !== m.id || /^(tp|sl):/.test(od.id) || od.type === 'take-profit' || od.type === 'stop-loss') continue;
      const stop = od.type === 'stop-market' || od.type === 'stop-limit';
      const left = od.size - (od.filled || 0);
      const side = od.side === 'buy' ? 'Buy' : 'Sell';
      const price = stop ? od.triggerPrice : od.price;
      const text = stop ? 'Stop ' + side + ' ' + ctx.fmt.size(left, m) + ' @ Mark ' + (od.side === 'buy' ? '\u2265 ' : '\u2264 ') + fp(od.triggerPrice) : side + ' Limit ' + ctx.fmt.size(left, m);
      out.push({ key: 'o:' + od.id, kind: stop ? 'stop' : 'limit', order: od, price, color: orderColor(), style: 2, drag: !ro && !od.chase && !od.noEdit, close: !o.readOnly && !od.noCancel, text, short: stop ? 'Stop' : side, q: ctx.fmt.size(left, m), tl: side + (stop ? ' Stop' : ' Limit'), ts: stop ? side + ' Stop' : side });
    }
    return out;
  }

  /* [qty | text | x]: TP / SL show their PnL if hit, the position its live PnL (coloured by sign), orders their side. */
  function labelHtml(d) {
    const ph = phone();
    if (d.kind === 'alert') {
      const x = '<button class="ch-olx" data-x aria-label="Delete Alert At ' + esc(fp(d.price)) + '" title="Delete Alert">' + CI.close + '</button>';
      return '<span class="ch-olq ch-olbell" aria-hidden="true">' + BELL + '</span>' + (ph ? '' : '<span class="ch-olt">' + esc(d.short) + '</span>') + x;
    }
    const pnl = d.pnl != null ? '<b data-pnl' + (d.key === 'pos' ? ' class="' + (d.pnl >= 0 ? 'up' : 'dn') + '"' : '') + '>' + esc(ctx.fmt.usd(d.pnl, { sign: true })) + '</b>' : '';
    let tx = '';
    if (d.key === 'pos') tx = ph ? pnl : esc(d.short) + ' \u00b7 ' + pnl;
    else if (d.kind === 'tp' || d.kind === 'sl' || d.kind === 'tpl') tx = pnl;
    else if (d.order) tx = esc(ph ? d.ts : d.tl);
    const x = (!ph || d.key === 'pos') && d.close ? '<button class="ch-olx" data-x aria-label="' + (d.key === 'pos' ? 'Close Position At Market' : d.kind === 'tp' || d.kind === 'tpl' ? 'Remove Take Profit' : d.kind === 'sl' ? 'Remove Stop Loss' : 'Cancel Order') + '" title="' + (d.key === 'pos' ? 'Close At Market' : d.kind === 'tp' || d.kind === 'sl' || d.kind === 'tpl' ? 'Remove' : 'Cancel') + '">' + CI.close + '</button>' : '';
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
        el.innerHTML = '<div class="ch-ol-strip"></div><i class="ch-ol-tie" aria-hidden="true" hidden></i><div class="ch-ol-lab" tabindex="-1"></div>';
        layer.appendChild(el);
        const tag = document.createElement('div');
        tag.className = 'ch-tag';
        tag.hidden = true;
        layer.appendChild(tag);
        if (d.kind === 'alert') { el.classList.add('alert'); tag.classList.add('alert'); }
        L = { el, tag, tie: el.querySelector('.ch-ol-tie'), lab: el.querySelector('.ch-ol-lab'), strip: el.querySelector('.ch-ol-strip'), pl: null, html: '', y: null, w: 0, d };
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
    let liqOff = null;
    for (const L of lines.values()) {
      const y = series.priceToCoordinate(L.d.price);
      if (y == null || y < -2 || y > ph + 2) {
        if (!L.el.hidden) L.el.hidden = true;
        if (!L.tag.hidden) L.tag.hidden = true;
        if (L.d.key === 'liq' && y != null) liqOff = { d: L.d, up: y < 0 };
        continue;
      }
      vis.push({ L, y: Math.round(y) });
      tags.push({ el: L.tag, y: Math.round(y), h: TAG_H, pri: L.d.kind === 'alert' ? 2.6 : L.d.key === 'floor' ? 2.4 : 2 });
    }
    const rows = !o.legendRows ? [] : o.legendRows();
    const base = Math.round(pw * (phone() ? 0.36 : 0.42));
    placeLabels(vis, rows, base, pw, ph);
    if (drag && drag.ghostEl && drag.ghostEl.firstChild) {
      const y = series.priceToCoordinate(drag.price);
      if (y != null) {
        const yy = Math.round(y);
        drag.ghostEl.style.transform = 'translate3d(0,' + yy + 'px,0)';
        const gw = drag.ghostEl.firstChild.offsetWidth;
        const g = findSpot(gw, Math.min(Math.max(yy, 12), ph - 12), base, pw, ph, rows.map(rectOf), []);
        drag.ghostEl.firstChild.style.transform = 'translate3d(' + g.x + 'px,' + (g.y - yy) + 'px,0)';
        if (drag.tag) tags.push({ el: drag.tag, y: yy, h: TAG_H, pri: 0 });
      }
      drag.ghostEl.style.width = pw + 'px';
    }
    lastTagLayout(ph, tags);
    volLayout(ph, tags);
    markLayout(ph, tags);
    livePoint(pw, ph);
    placeTags(tags, ph, pw, psw);
    bandLayout(pw, ph);
    segLayout(pw, ph);
    edgeLayout(liqOff, pw, ph);
  }

  /* ---------- label placement ----------
     A label stays on its own line when that spot is free. Otherwise it takes the nearest free spot (up, down or along the
     line) with at least 4px to the legend rows, the quick trade block, the floating pills and every other label. The
     position goes first, then liquidation, TP / SL, orders, the floor and alerts, so the important ones move least. */
  const LAB_GAP = 4;
  const rectOf = (r) => ({ x0: r.left || 0, x1: r.right, y0: r.top, y1: r.bottom });
  const rank = (d) => (d.key === 'pos' ? 0 : d.key === 'liq' ? 1 : d.kind === 'tp' || d.kind === 'sl' || d.kind === 'tpl' ? 2 : d.order ? 3 : d.key === 'floor' ? 4 : 5);

  function findSpot(w, want, base, pw, ph, blocks, marks, order, last) {
    const maxX = Math.max(8, pw - w - 8);
    const cx = (x) => Math.round(Math.max(8, Math.min(x, maxX)));
    const cy = (y) => Math.round(Math.max(12, Math.min(y, ph - 12)));
    const bx = cx(base);
    const xs = [bx, 8, maxX];
    const ys = [cy(want)];
    for (const b of blocks.concat(marks)) {
      xs.push(cx(Math.ceil(b.x1) + LAB_GAP), cx(Math.floor(b.x0) - w - LAB_GAP));
      ys.push(cy(Math.ceil(b.y1) + LAB_GAP + 10), cy(Math.floor(b.y0) - LAB_GAP - 10));
    }
    const over = (b, x, y, g) => Math.max(0, Math.min(x + w + g, b.x1) - Math.max(x - g, b.x0)) * Math.max(0, Math.min(y + 10 + g, b.y1) - Math.max(y - 10 - g, b.y0));
    let best = null;
    let cost = Infinity;
    for (const y of ys) {
      for (const x of xs) {
        const dist = Math.abs(y - want) + 0.2 * Math.abs(x - bx);
        if (dist >= cost) continue;
        let c = dist;
        /* stay where it was unless somewhere else is clearly better, so labels don't hop as prices tick */
        if (last && (Math.abs(x - last.x) > 1 || Math.abs(y - want - last.dy) > 1)) c += 8;
        for (const b of blocks) { const a = over(b, x, y, LAB_GAP); if (a > 0) c += 10000 + a; }
        if (marks.some((m) => over(m, x, y, 2) > 0)) c += 40;
        /* a label that would cross another line's label reads as belonging to the wrong line */
        if (order) for (const q of order) if ((want < q.want && y > q.y) || (want > q.want && y < q.y)) c += 30;
        if (c < cost) { cost = c; best = { x, y }; }
      }
    }
    return best;
  }

  let labKey = '';
  let labRects = [];
  function placeLabels(vis, rows, base, pw, ph) {
    const marks = markerBoxes(pw).map((k) => ({ x0: k.x - 8, x1: k.x + 8, y0: k.y0, y1: k.y1 }));
    const blocks = rows.map(rectOf);
    for (const v of vis) {
      if (v.L.el.hidden) v.L.el.hidden = false;
      if (!v.L.w) v.L.w = v.L.lab.offsetWidth;
    }
    vis.sort((a, b) => rank(a.L.d) - rank(b.L.d) || a.y - b.y);
    const key = JSON.stringify([pw, ph, base, blocks, marks.map((m) => [Math.round(m.x0), Math.round(m.y0)]), vis.map((v) => [v.L.d.key, v.y, v.L.w])]);
    if (key === labKey && vis.every((v) => v.L.y != null)) return;
    labKey = key;
    labRects = [];
    const placedAt = [];
    for (const v of vis) {
      const L = v.L;
      const w = L.w || 120;
      const s = findSpot(w, v.y, base, pw, ph, blocks.concat(labRects), marks, placedAt, L.at);
      L.at = { x: s.x, dy: s.y - v.y };
      placedAt.push({ want: v.y, y: s.y });
      labRects.push({ x0: s.x, x1: s.x + w, y0: s.y - 10, y1: s.y + 10 });
      L.y = v.y + ':' + s.y + ':' + s.x + ':' + pw;
      L.el.style.top = v.y + 'px';
      tieLayout(L.tie, s.x, s.y - v.y);
      L.lab.style.transform = 'translate3d(' + s.x + 'px,' + (s.y - v.y) + 'px,0)';
      L.el.style.width = pw + 'px';
    }
  }

  function tieLayout(tie, x, dy) {
    tie.hidden = Math.abs(dy) <= 6;
    if (tie.hidden) return;
    tie.classList.toggle('down', dy > 0);
    tie.classList.toggle('up', dy < 0);
    tie.style.left = (x - 6) + 'px';
    tie.style.top = Math.min(0, dy) + 'px';
    tie.style.height = Math.abs(dy) + 'px';
  }

  /* ---------- trades on the chart: time to x, P&L band, closed-trade connectors, liquidation edge pill ---------- */
  /* x of a time (ms) on the main pane: the bar that holds it, or an estimate by bar width before / after the loaded bars. */
  function xAt(ms) {
    const bars = o.getBars();
    const n = bars.length;
    if (!n) return null;
    const tf = o.getTf();
    const sec = (calc.TFS[tf] || calc.TFS['15m']).sec;
    const ts = calc.bucket(Math.floor(ms / 1000), tf);
    let lg;
    if (ts < bars[0].time) lg = (ts - bars[0].time) / sec;
    else if (ts > bars[n - 1].time) lg = n - 1 + (ts - bars[n - 1].time) / sec;
    else {
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (bars[mid].time <= ts) lo = mid; else hi = mid - 1;
      }
      lg = lo;
    }
    const x = chart.timeScale().logicalToCoordinate(lg);
    return x == null ? null : x;
  }

  /* Screen boxes of the fill markers in view: buys draw below their price, sells above. */
  function markerBoxes(pw) {
    const out = [];
    if (!shown.length || !o.show().trades) return out;
    for (const g of shown) {
      const x = xAt(g.time * 1000);
      const y = series.priceToCoordinate(g.price);
      if (x == null || y == null || x < -12 || x > pw + 12) continue;
      out.push(g.side === 'buy' ? { x, y0: y, y1: y + 22 } : { x, y0: y - 22, y1: y });
    }
    return out;
  }

  function curPos() {
    if (!payload || !ctx.store.get().session.signedIn) return null;
    return (payload.positions || []).find((p) => p.market === mkt().id) || null;
  }

  /* A very light band between the entry and the mark, from the bar the position opened in to the right edge: green in
     profit, red in loss. Follows "Show Positions & Orders"; hidden while a drawing tool is active (CSS). */
  function bandLayout(pw, ph) {
    const pos = o.show().orders ? curPos() : null;
    const cur = ticker && ticker.mark ? ticker.mark : o.lastValue();
    const y1 = pos && cur != null ? series.priceToCoordinate(pos.entryPrice) : null;
    const y2 = y1 != null ? series.priceToCoordinate(cur) : null;
    if (y1 == null || y2 == null) { if (!band.hidden) band.hidden = true; return; }
    const top = Math.max(0, Math.round(Math.min(y1, y2)));
    const bot = Math.min(ph, Math.round(Math.max(y1, y2)));
    const xo = pos.openedAt ? xAt(pos.openedAt) : 0;
    const x0 = Math.max(0, Math.min(pw, Math.round(xo == null ? 0 : xo)));
    if (bot - top < 1 || pw - x0 < 1) { if (!band.hidden) band.hidden = true; return; }
    const up = (cur - pos.entryPrice) * (pos.side === 'long' ? 1 : -1) >= 0;
    if (band.hidden) band.hidden = false;
    const key = x0 + ':' + top + ':' + bot + ':' + pw + ':' + up;
    if (band._k === key) return;
    band._k = key;
    band.classList.toggle('dn', !up);
    band.style.transform = 'translate3d(' + x0 + 'px,' + top + 'px,0)';
    band.style.width = (pw - x0) + 'px';
    band.style.height = (bot - top) + 'px';
  }

  /* Closed trades in view: a thin dashed line from the average entry to the exit, green for a gain, red for a loss. */
  function segLayout(pw, ph) {
    const t = tok();
    let key = pw + ':' + ph;
    const parts = [];
    if (o.show().trades && trips.length) {
      for (const tr of trips) {
        const x0 = xAt(tr.t0);
        const x1 = xAt(tr.t1);
        const y0 = series.priceToCoordinate(tr.p0);
        const y1 = series.priceToCoordinate(tr.p1);
        if (x0 == null || x1 == null || y0 == null || y1 == null) continue;
        if (Math.max(x0, x1) < 0 || Math.min(x0, x1) > pw || Math.max(y0, y1) < 0 || Math.min(y0, y1) > ph) continue;
        const c = tr.pnl >= 0 ? t.ok : t.no;
        const a = [x0, y0, x1, y1].map((v) => Math.round(v * 2) / 2);
        key += '|' + a.join(',') + c;
        parts.push('<line x1="' + a[0] + '" y1="' + a[1] + '" x2="' + a[2] + '" y2="' + a[3] + '" stroke="' + c + '"/><circle cx="' + a[0] + '" cy="' + a[1] + '" r="2" fill="' + c + '"/><circle cx="' + a[2] + '" cy="' + a[3] + '" r="2" fill="' + c + '"/>');
      }
    }
    if (key === segKey) return;
    segKey = key;
    segSvg.setAttribute('width', String(pw));
    segSvg.setAttribute('height', String(ph));
    segSvg.innerHTML = parts.join('');
  }

  /* Liquidation price above or below the visible range: a pill at that edge with the price and its distance from the mark. */
  function edgeLayout(off, pw, ph) {
    if (!off || !ticker || !ticker.mark) { if (!edge.hidden) edge.hidden = true; return; }
    const dist = Math.abs(off.d.price - ticker.mark) / ticker.mark;
    const txt = (off.up ? '\u2191 ' : '\u2193 ') + 'Liq. ' + fp(off.d.price) + ' \u00b7 ' + ctx.fmt.pct(dist, { sign: false, d: 1 }) + ' Away';
    if (edge.hidden) edge.hidden = false;
    setText(edge, txt);
    edge.title = 'Liquidation Price ' + fp(off.d.price) + ', ' + ctx.fmt.pct(dist, { sign: false, d: 1 }) + ' from the mark price';
    const w = edge.offsetWidth || 160;
    const x = Math.max(8, pw - w - 8);
    let y = off.up ? 8 : ph - 30;
    /* step past any legend row, quick trade block, floating pill or order label it would cover */
    const blocks = (o.legendRows ? o.legendRows().map(rectOf) : []).concat(labRects);
    const hit = (top) => blocks.find((r) => r.x1 + 4 > x && r.x0 - 4 < x + w && top < r.y1 + 4 && top + 22 > r.y0 - 4);
    let b = null;
    let n = 0;
    while ((b = hit(y)) && n++ < 20) y = Math.round(off.up ? b.y1 + 4 : b.y0 - 26);
    const key = x + ':' + y;
    if (edge._k === key) return;
    edge._k = key;
    edge.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
  }

  /* Price-scale tags keep the order of their lines and sit at least 2px apart. Each group of touching tags is centred on
     where its members want to be (the dragged one and the last price weigh most, so they barely move). When a small pane
     can't hold them all, the least important are left out (mark first, then alerts); their lines and labels stay. */
  const TAG_GAP = 2;
  function placeTags(tags, ph, pw, psw) {
    const list = tags.slice().sort((a, b) => a.y - b.y || a.pri - b.pri);
    const height = () => list.reduce((n, g) => n + g.h + TAG_GAP, -TAG_GAP);
    while (list.length > 1 && height() > ph) {
      let worst = 0;
      for (let i = 1; i < list.length; i++) if (list[i].pri > list[worst].pri) worst = i;
      list[worst].el.hidden = true;
      list.splice(worst, 1);
    }
    const groups = [];
    let cum = 0;
    for (const g of list) {
      const weight = g.pri === 0 ? 1000 : g.pri === 1 ? 100 : 1;
      let cur = { sum: (g.y - (g.off != null ? g.off : g.h / 2) - cum) * weight, weight, n: 1 };
      while (groups.length && groups[groups.length - 1].sum / groups[groups.length - 1].weight >= cur.sum / cur.weight) {
        const p = groups.pop();
        cur = { sum: cur.sum + p.sum, weight: cur.weight + p.weight, n: cur.n + p.n };
      }
      groups.push(cur);
      cum += g.h + TAG_GAP;
    }
    const room = Math.max(0, ph - height());
    const shift = [];
    for (const c of groups) for (let i = 0; i < c.n; i++) shift.push(Math.max(0, Math.min(room, c.sum / c.weight)));
    const placed = [];
    let bk = '';
    cum = 0;
    list.forEach((g, i) => {
      const top = Math.round(shift[i] + cum);
      cum += g.h + TAG_GAP;
      placed.push({ top, bottom: top + g.h });
      bk += top + ',' + g.h + ';';
      if (g.el.hidden) g.el.hidden = false;
      const key = top + ':' + pw + ':' + psw;
      if (g.el._k === key) return;
      g.el._k = key;
      g.el.style.transform = 'translate3d(' + pw + 'px,' + top + 'px,0)';
      g.el.style.width = psw + 'px';
    });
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
    setText(lastTag.firstChild, o.axisText ? o.axisText(v) : fp(v));
    setText(lastTag.lastChild, cd);
    lastTag.title = cd ? 'Candle Closes In ' + cd : '';
    tags.push({ el: lastTag, y: Math.round(y), h: sh.countdown ? 36 : TAG_H, off: TAG_H / 2, pri: 1 });
  }

  /* the Volume label on the price scale, level with the last volume bar's top */
  function volLayout(ph, tags) {
    const v = o.volume ? o.volume() : null;
    const y = v ? v.series.priceToCoordinate(v.value) : null;
    if (y == null || y < 0 || y > ph) { if (!volTag.hidden) volTag.hidden = true; return; }
    if (volTag._c !== v.color) { volTag._c = v.color; volTag.style.setProperty('--c', v.color); }
    setText(volTag, v.text);
    volTag.title = 'Volume';
    tags.push({ el: volTag, y: Math.round(y), h: TAG_H, pri: 2.8 });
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
    if (d.kind === 'tpl' && mark != null) {
      const long = d.pos.side === 'long';
      if (long ? px <= mark : px >= mark) return 'Take Profit must be ' + (long ? 'above' : 'below') + ' the mark price (' + fp(mark) + ').';
      return null;
    }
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
    else if (d.order) s += ' \u00b7 ' + ctx.fmt.orderUsd(px * (d.order.size - (d.order.filled || 0)));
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
    /* How far from its line the press landed (a label shifted to avoid another one can sit well away from it). The line
       moves by the distance dragged; it never jumps to the pointer. */
    const at = series.priceToCoordinate(d.price);
    const grab = at == null ? 0 : e.clientY - r.top - at;
    drag = { key: d.key, d, id: e.pointerId, target, price: d.price, orig: d.price, y0: e.clientY, grab, r, ghostEl, tag, moved: false, book: null, pl: null, touch: e.pointerType === 'touch' };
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
    const raw = series.coordinateToPrice(clientY - drag.grab - drag.r.top);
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
    /* moving an order or a TP / SL line always asks (One-Click is for new orders only) */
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
    ctx.toast({ title: 'Alert Deleted', body: pairName(a.market) + ' ' + fp(a.value), tone: '', action: { label: 'Undo', onClick: () => { const now = ctx.store.get().alerts || []; if (!now.some((x) => x.id === a.id)) ctx.store.set({ alerts: now.concat(a) }); } } });
  }

  async function apply(d, px) {
    const s = ctx.store.get();
    const m = mkt();
    override.set(d.key, px);
    sync();
    layout();
    let r;
    const word = d.kind === 'tp' ? 'Take Profit' : d.kind === 'tpl' ? 'Take Profit ' + d.order.leg.no : d.kind === 'sl' ? 'Stop Loss' : d.kind === 'stop' ? 'Stop Order' : 'Limit Order';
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
      ctx.toast({ title: word + ' Moved To ' + fp(px), body: pairName(m.id), tone: 'sk' });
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
        body: '<p class="num">' + esc((p.side === 'long' ? 'Long ' : 'Short ') + ctx.fmt.size(p.size, m) + ' ' + m.base + ' on ' + pairName(m.id)) + '</p><p>Closes at market. Est. PnL <b class="num ' + (p.unrealizedPnl >= 0 ? 'up' : 'dn') + '">' + esc(ctx.fmt.usd(p.unrealizedPnl, { sign: true })) + '</b></p>',
        yes: 'Close At Market',
        tone: 'no',
        onYes: async () => {
          let r;
          try { r = await ctx.engine.closePosition({ accountId: s.accountId, market: m.id }); } catch (e) { r = { ok: false, message: 'No connection. Check your positions before trying again.' }; }
          if (!r || !r.ok) ctx.toast({ title: 'Not Closed', body: (r && r.message) || '', tone: 'no' });
          else if (r.pending) pendingToast(ctx);
        }
      });
      return;
    }
    let r;
    try {
      if (d.kind === 'tp' || d.kind === 'sl') r = await ctx.engine.setPositionTpSl({ accountId: s.accountId, market: m.id, [d.kind]: null });
      else r = await ctx.engine.cancelOrder({ accountId: s.accountId, orderId: d.order.id });
    } catch (e) {
      r = { ok: false, message: 'No connection. Check your positions and open orders before trying again.' };
    }
    if (r && r.ok && d.kind === 'tpl') ctx.toast(levelCancelled(d.order, ctx.fmt.size(d.order.size - (d.order.filled || 0), m), m.base, 'Removed'));
    else if (r && r.ok) ctx.toast({ title: d.kind === 'tp' ? 'Take Profit Removed' : d.kind === 'sl' ? 'Stop Loss Removed' : 'Order Cancelled', body: d.kind === 'tp' || d.kind === 'sl' ? pairName(m.id) : d.text, tone: '' });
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

  /* ---------- fill markers ("Show My Trades") ----------
     One arrow per bar and side at the fill price (several fills in one bar of the same side become one arrow with the
     count, at their average price): buys point up from below the price, sells down from above. Only bars near the visible
     range get markers; rangeChanged() rebuilds them when the view moves by 20 bars or more. Hover (mouse) or tap (touch)
     shows a card with side, size, price, time, fee and the realized PnL of a closing fill. */
  const KIND = { 'take-profit': 'Take Profit', 'stop-loss': 'Stop Loss', liquidation: 'Liquidation', breach: 'Closed On Breach' };

  function visWindow(n) {
    const r = chart.timeScale().getVisibleLogicalRange();
    if (!r) return [0, n - 1];
    /* the range can lie wholly past the last bar (the Ichimoku cloud, or a chart scrolled into the future) */
    const from = Math.max(0, Math.min(n - 1, Math.floor(r.from / 20) * 20 - 20));
    return [from, Math.max(from, Math.min(n - 1, Math.ceil(r.to / 20) * 20 + 20))];
  }

  /* Round trips from the fills, oldest first: entry = average open price, exit = each reducing fill. A closing fill with
     no opening fill before it in the loaded history is skipped (its entry is unknown). */
  function buildTrips(list, m) {
    const out = [];
    const eps = m.sizeStep / 2;
    let q = 0;
    let entry = 0;
    let t0 = 0;
    let known = false;
    for (const f of list) {
      const d = f.side === 'buy' ? 1 : -1;
      if (!known && /^Close/.test(f.direction || '')) continue;
      known = true;
      if (Math.abs(q) < eps || Math.sign(q) === d) {
        if (Math.abs(q) < eps) { q = 0; t0 = f.time; entry = f.price; } else entry = (Math.abs(q) * entry + f.size * f.price) / (Math.abs(q) + f.size);
        q += d * f.size;
        continue;
      }
      const close = Math.min(f.size, Math.abs(q));
      const pnl = f.realizedPnl ? f.realizedPnl : close * (f.price - entry) * Math.sign(q);
      out.push({ t0, p0: entry, t1: f.time, p1: f.price, pnl });
      q += d * close;
      const rest = f.size - close;
      if (Math.abs(q) < eps) {
        q = 0;
        if (rest > eps) { q = d * rest; entry = f.price; t0 = f.time; }
      }
    }
    return out;
  }

  function buildMarkers() {
    if (!series) return;
    const s = ctx.store.get();
    const t = tok();
    const m = mkt();
    const tf = o.getTf();
    const bars = o.getBars();
    const n = bars.length;
    fillGroups = new Map();
    shown = [];
    trips = [];
    const on = s.session.signedIn && o.show().trades && n;
    const list = [];
    if (on) {
      const mine = fills.filter((f) => f.market === m.id).sort((a, b) => a.time - b.time);
      const first = bars[0].time;
      trips = buildTrips(mine, m).filter((tr) => Math.floor(tr.t1 / 1000) >= first);
      const [from, to] = visWindow(n);
      rangeKey = from + ':' + to;
      const tFrom = bars[from].time;
      const tTo = to >= n - 1 ? Infinity : bars[to].time;
      for (const f of mine) {
        const ts = calc.bucket(Math.floor(f.time / 1000), tf);
        if (ts < tFrom || ts > tTo) continue;
        const k = ts + ':' + f.side;
        if (!fillGroups.has(k)) fillGroups.set(k, { id: k, time: ts, side: f.side, fills: [], price: 0 });
        fillGroups.get(k).fills.push(f);
      }
      for (const [k, g] of fillGroups) {
        const size = g.fills.reduce((a, f) => a + f.size, 0);
        g.size = size;
        g.price = g.fills.reduce((a, f) => a + f.price * f.size, 0) / (size || 1);
        const buy = g.side === 'buy';
        list.push({ id: k, time: g.time, position: buy ? 'atPriceBottom' : 'atPriceTop', price: g.price, shape: buy ? 'arrowUp' : 'arrowDown', color: buy ? t.ok : t.no, text: g.fills.length > 1 ? String(g.fills.length) : '', size: 2 });
        shown.push(g);
      }
      list.sort((a, b) => a.time - b.time);
    } else rangeKey = '';
    segKey = '';
    if (tipPinned && !fillGroups.has(tipPinned)) hideTip();
    if (!markersApi) markersApi = window.LightweightCharts.createSeriesMarkers(series, list);
    else markersApi.setMarkers(list);
  }

  function rangeChanged() {
    const n = o.getBars().length;
    if (!n || !o.show().trades) return;
    const [from, to] = visWindow(n);
    if (from + ':' + to !== rangeKey) buildMarkers();
  }

  async function loadFills() {
    const s = ctx.store.get();
    if (!s.session.signedIn || !s.accountId) { fills = []; buildMarkers(); return; }
    const acc = s.accountId;
    let got;
    try { got = await ctx.engine.getFills(acc, { limit: 300 }); } catch (e) { got = null; }
    if (ctx.store.get().accountId !== acc) return;
    if (got) fills = got;
    buildMarkers();
  }

  /* A fill from the events channel shows at once; loadFills() follows to stay in step with the engine. */
  function addFill(f) {
    const s = ctx.store.get();
    if (!f || !f.id || f.accountId !== s.accountId || fills.some((x) => x.id === f.id)) return;
    fills = [f].concat(fills);
    buildMarkers();
  }

  /* The marker group nearest (x, y) within tol px. The arrow sits about 10px below (buy) or above (sell) its price. */
  function groupAt(x, y, tol) {
    let best = null;
    let bd = tol;
    for (const g of shown) {
      const gx = xAt(g.time * 1000);
      const py = series.priceToCoordinate(g.price);
      if (gx == null || py == null) continue;
      const gy = py + (g.side === 'buy' ? 10 : -10);
      const dd = Math.hypot(gx - x, gy - y);
      if (dd <= bd) { bd = dd; best = g; }
    }
    return best;
  }

  function tipHtml(g) {
    const m = mkt();
    const buy = g.side === 'buy';
    const fee = g.fills.reduce((a, f) => a + (f.fee || 0), 0);
    const pnl = g.fills.reduce((a, f) => a + (f.realizedPnl || 0), 0);
    const closing = g.fills.some((f) => /^Close/.test(f.direction || '') || f.realizedPnl);
    const many = g.fills.length > 1;
    const f0 = g.fills[0];
    const tA = Math.min.apply(null, g.fills.map((f) => f.time));
    const tB = Math.max.apply(null, g.fills.map((f) => f.time));
    const sub = many ? g.fills.length + ' Fills' : [f0.direction, KIND[f0.kind]].filter(Boolean).join(' \u00b7 ');
    return '<b class="' + (buy ? 'up' : 'dn') + '">' + (buy ? 'Buy ' : 'Sell ') + esc(ctx.fmt.size(g.size, m)) + ' ' + esc(m.base) + '</b>'
      + (sub ? '<em>' + esc(sub) + '</em>' : '')
      + '<span>' + (many ? 'Avg. Price' : 'Price') + '</span><i class="num">' + esc(fp(g.price)) + '</i>'
      + '<span>Time</span><i class="num">' + esc(ctx.fmt.dateTimeUtc(tA)) + (many && tB - tA >= 1000 ? ' \u2013 ' + esc(ctx.fmt.timeUtc(tB)) : '') + ' UTC</i>'
      + '<span>Fee</span><i class="num">' + esc(ctx.fmt.orderUsd(fee)) + '</i>'
      + (closing ? '<span>Realized PnL</span><i class="num ' + (pnl >= 0 ? 'up' : 'dn') + '">' + esc(ctx.fmt.usd(pnl, { sign: true })) + '</i>' : '');
  }

  function showTip(g, x, y, card) {
    const html = tipHtml(g);
    if (tip._h !== html) { tip.innerHTML = html; tip._h = html; }
    tip.classList.toggle('card', !!card);
    tip.hidden = false;
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const bw = chart.timeScale().width() || box.clientWidth;
    const p0 = chart.panes()[0];
    const bh = (p0 ? p0.getHeight() : 0) || box.clientHeight;
    let tx = x + 14;
    if (tx + w > bw - 8) tx = x - w - 14;
    let ty = g.side === 'buy' ? y + 8 : y - h - 8;
    if (ty < 4) ty = y + 18;
    if (ty + h > bh - 4) ty = y - h - 18;
    tip.style.transform = 'translate3d(' + Math.round(Math.max(4, Math.min(bw - w - 4, tx))) + 'px,' + Math.round(Math.max(4, Math.min(bh - h - 4, ty))) + 'px,0)';
  }

  function hideTip() {
    tipPinned = null;
    if (!tip.hidden) tip.hidden = true;
  }

  function hover(param) {
    if (tipPinned) return;
    const pt = param && param.point;
    const id = param && param.hoveredObjectId;
    let g = id != null ? fillGroups.get(id) : null;
    if (!g && pt) g = groupAt(pt.x, pt.y, 12);
    if (!g || !pt) { if (!tip.hidden) tip.hidden = true; return; }
    const gx = xAt(g.time * 1000);
    const py = series.priceToCoordinate(g.price);
    showTip(g, gx == null ? pt.x : gx, py == null ? pt.y : py, false);
  }

  /* Touch: a tap on (or within 22px of) a marker pins its card; any other tap closes it. Returns true when it hit one. */
  function tapAt(x, y) {
    const g = o.show().trades ? groupAt(x, y, 22) : null;
    if (!g) { hideTip(); return false; }
    tipPinned = g.id;
    showTip(g, xAt(g.time * 1000), series.priceToCoordinate(g.price), true);
    return true;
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
    addFill,
    buildMarkers,
    rangeChanged() { if (tipPinned) hideTip(); rangeChanged(); },
    hover,
    tapAt,
    hideTip,
    dragging: () => !!drag || !!confirmState,
    tagBoxes: () => boxes,
    escape() { if (drag || confirmState) { cancelDrag(); return true; } return false; },
    themeChanged() { clearLines(); lastTag._c = ''; livePt._c = ''; tip._h = ''; sync(); buildMarkers(); },
    reset() { payload = null; clearLines(); fills = []; hideTip(); buildMarkers(); },
    destroy() {
      if (drag) cleanupDrag();
      clearLines();
      if (markersApi) { try { markersApi.detach(); } catch (e) { /* ignore */ } }
      layer.remove();
      tip.remove();
    }
  };
}
