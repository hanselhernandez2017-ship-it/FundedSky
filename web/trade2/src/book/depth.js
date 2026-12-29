/* Depth chart (spec §8.3): cumulative bids (left) and asks (right) around the mid on a 2D canvas. The book is asked for in
   buckets wide enough to cover the chosen range. Hovering (or dragging a finger sideways) reads price, size and cost. */

import { on, rafThrottle, setText } from '../core/dom.js';
import { price, size, usd, compactUsd } from '../core/format.js';
import { tokens } from '../core/theme.js';
import { roundTo } from '../engine/adapter.js';
import { bookPrefs, setBookPrefs } from './prefs.js';
import { unitOf, watchStale } from './common.js';

const ZOOMS = [0.5, 1, 2, 5];

export function mountDepth(el, ctx, m, bookTick) {
  el.innerHTML = '<div class="bk-zooms" role="group" aria-label="Range around the mid">' + ZOOMS.map((z) => '<button data-zoom="' + z + '">\u00b1' + z + '%</button>').join('') + '</div>'
    + '<div class="bk-read num" data-read></div><div class="bk-canvas"><canvas aria-hidden="true"></canvas><div class="bk-stale pill wa" hidden></div></div>';
  const box = el.querySelector('.bk-canvas');
  const cv = box.querySelector('canvas');
  const g = cv.getContext('2d');
  const read = el.querySelector('[data-read]');
  let zoom = ZOOMS.includes(bookPrefs().zoom) ? bookPrefs().zoom : 1;
  let W = 0;
  let H = 0;
  let data = null;
  let hoverX = null;
  let unsub = () => {};
  let started = false;

  const vol = (v) => (unitOf(ctx) === 'usd' ? compactUsd(v) : size(v, m));

  function draw() {
    if (!data || !W || !H) return;
    const C = tokens();
    const unitUsd = unitOf(ctx) === 'usd';
    const mid = data.mid;
    const lo = mid * (1 - zoom / 100);
    const hi = mid * (1 + zoom / 100);
    const plot = H - 20;
    const x = (p) => (p - lo) / (hi - lo) * W;
    const walk = (levels, inside) => {
      let qty = 0;
      let cost = 0;
      const out = [];
      for (const [p, q] of levels) {
        if (!inside(p)) break;
        qty += q;
        cost += p * q;
        out.push({ p, qty, cost, v: unitUsd ? cost : qty });
      }
      return out;
    };
    const bids = walk(data.bids, (p) => p >= lo);
    const asks = walk(data.asks, (p) => p <= hi);
    const top = Math.max(bids.length ? bids[bids.length - 1].v : 0, asks.length ? asks[asks.length - 1].v : 0) * 1.12 || 1;
    const y = (v) => plot - v / top * (plot - 4);
    g.clearRect(0, 0, W, H);
    g.lineWidth = 1;
    g.strokeStyle = C.ln2;
    g.beginPath();
    for (const f of [0.25, 0.5, 0.75]) { const yy = Math.round(plot * f) + 0.5; g.moveTo(0, yy); g.lineTo(W, yy); }
    g.moveTo(0, plot + 0.5);
    g.lineTo(W, plot + 0.5);
    g.stroke();
    const area = (list, col, edge) => {
      if (!list.length) return;
      const path = new Path2D();
      path.moveTo(x(list[0].p), plot);
      let prevY = plot;
      for (const l of list) { path.lineTo(x(l.p), prevY); prevY = y(l.v); path.lineTo(x(l.p), prevY); }
      path.lineTo(edge, prevY);
      g.strokeStyle = col;
      g.lineWidth = 1.5;
      g.stroke(path);
      path.lineTo(edge, plot);
      path.closePath();
      g.fillStyle = col;
      g.globalAlpha = 0.12;
      g.fill(path);
      g.globalAlpha = 1;
    };
    area(bids, C.ok, 0);
    area(asks, C.no, W);
    g.setLineDash([3, 3]);
    g.strokeStyle = C.mu;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(Math.round(W / 2) + 0.5, 0);
    g.lineTo(Math.round(W / 2) + 0.5, plot);
    g.stroke();
    g.setLineDash([]);
    g.font = '10.5px "Geist Mono", ui-monospace, monospace';
    g.fillStyle = C.mu;
    g.textBaseline = 'bottom';
    g.textAlign = 'left';
    const pad = innerWidth < 768 ? 16 : 12;
    g.fillText(price(lo, m), pad, H - 4);
    g.textAlign = 'center';
    g.fillText(price(mid, m), W / 2, H - 4);
    g.textAlign = 'right';
    g.fillText(price(hi, m), W - pad, H - 4);
    g.textBaseline = 'top';
    /* the curve is cleared from behind the size label so the two never touch */
    const label = vol(top / 2);
    const lw = g.measureText(label).width;
    g.clearRect(W - pad - lw - 4, y(top / 2) + 2, lw + 8, 16);
    g.fillText(label, W - pad, y(top / 2) + 4);

    let text = 'Mid ' + price(mid, m) + ' \u00b7 Hover For Size And Cost';
    if (hoverX != null) {
      const p = lo + hoverX / W * (hi - lo);
      const bid = p < mid;
      const reached = (bid ? bids : asks).filter((l) => (bid ? l.p >= p : l.p <= p));
      const at = reached[reached.length - 1];
      text = price(p, m) + (at ? ' \u00b7 ' + size(at.qty, m) + ' ' + m.base + ' \u00b7 ' + usd(at.cost, { d: 0 }) : ' \u00b7 Inside The Spread');
      g.strokeStyle = C.tx;
      g.globalAlpha = 0.5;
      g.beginPath();
      g.moveTo(Math.round(hoverX) + 0.5, 0);
      g.lineTo(Math.round(hoverX) + 0.5, plot);
      g.stroke();
      g.globalAlpha = 1;
      if (at) { g.fillStyle = bid ? C.ok : C.no; g.beginPath(); g.arc(hoverX, y(at.v), 3.5, 0, Math.PI * 2); g.fill(); }
    }
    setText(read, text);
  }

  const paint = rafThrottle(draw);

  async function sub() {
    unsub();
    el.querySelectorAll('[data-zoom]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.zoom) === zoom)));
    const t = await ctx.engine.getTicker(m.id);
    if (!started) return;
    const want = (t ? t.mark || t.last : 0) * zoom / 100 / 55;
    const group = want > bookTick ? roundTo(Math.ceil(want / bookTick) * bookTick, m.tick) : 0;
    unsub = ctx.engine.subscribe('book', { market: m.id, depth: 60, group }, (b) => { data = b; paint(); });
  }

  const ro = new ResizeObserver((entries) => {
    const r = entries[0].contentRect;
    const dpr = window.devicePixelRatio || 1;
    W = Math.floor(r.width);
    H = Math.floor(r.height);
    cv.width = W * dpr;
    cv.height = H * dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  });
  ro.observe(box);
  const move = (e) => { hoverX = e.offsetX; paint(); };
  const leave = () => { hoverX = null; paint(); };
  cv.addEventListener('pointermove', move);
  cv.addEventListener('pointerdown', move);
  cv.addEventListener('pointerleave', leave);
  const stale = el.querySelector('.bk-stale');
  const offs = [
    on(el, 'click', '[data-zoom]', (e, b) => { zoom = Number(b.dataset.zoom); setBookPrefs({ zoom }); sub(); }),
    ctx.store.watch(['theme', 'themeRev'], () => requestAnimationFrame(draw)),
    watchStale(ctx, m.id, (text) => { stale.hidden = !text; setText(stale, text); })
  ];
  started = true;
  sub();
  return () => { started = false; unsub(); ro.disconnect(); offs.forEach((f) => f()); };
}
