/* Drawing tools (spec §5.6): trend line, ray, horizontal line, Fib retracement, rectangle, text and measure.
   - One series primitive draws every drawing on the main pane (so they move with scroll and zoom for free) and gives
     horizontal lines their axis label. hitTest() sets the hover cursor.
   - Model: { id, type, points: [{ time, price }], style: { color: 'sky'|'wa'|'t2'|'no', width: 1|2, dash }, locked, text }.
     Colours are token names, so a drawing follows the theme. Saved per market by the caller (fs.t2.draw.<market>).
   - Points are stored as time + price; on screen they go through a logical index (calc.timeToLogical), so a point to the
     right of the last bar (the future) keeps its place, and drawings survive timeframe changes.
   - Pointer rules: our listeners run in the capture phase on the chart box. When we take a gesture (a tool is active, or
     the press is on a drawing) we stop it reaching the chart (no pan) and, on touch, cancel touchstart so the page does
     not scroll either. Anything else falls through to the chart, so panning, zooming and page scrolling stay normal. */

import * as calc from './calc.js';
import { CI, alpha } from './ui.js';

export const TOOLS = [
  ['cursor', 'Cursor', 'cursor', ''],
  ['trend', 'Trend Line', 'trend', 'Alt+T'],
  ['ray', 'Ray', 'ray', ''],
  ['hline', 'Horizontal Line', 'hline', 'Alt+H'],
  ['fib', 'Fib Retracement', 'fib', 'Alt+F'],
  ['rect', 'Rectangle', 'rect', 'Alt+Shift+R'],
  ['text', 'Text', 'text', ''],
  ['measure', 'Measure', 'measure', 'Shift+Click']
];
const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const SWATCH = ['sky', 'wa', 't2', 'no'];
const FONT = '12px "Mona Sans", system-ui, sans-serif';

const uid = () => 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

function segDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/* createDrawings({ chart, box, getSeries, getBars, getStep, getMarket, tokens, fmtPrice, snap, save, toast }) */
export function createDrawings(o) {
  const { chart, box } = o;
  let list = [];
  let tool = 'cursor';
  let sel = null;
  let pending = null;
  let measure = null;
  let gesture = null;
  let hidden = false;
  let lockAll = false;
  let magnet = false;
  let editor = null;
  let series = null;
  let requestUpdate = () => {};
  const touchish = () => matchMedia('(pointer: coarse)').matches;

  const tok = () => o.tokens();
  const colorOf = (d) => tok()[(d.style && d.style.color) || 'sky'] || tok().sky;
  /* Tags with white text and text drawings use --skytx instead of --sky in light (contrast 6:1, not 3.9:1). */
  const tagOf = (d) => (((d.style && d.style.color) || 'sky') === 'sky' ? tok().skytx : colorOf(d));

  /* ---------- coordinates ---------- */
  function toXY(p) {
    const bars = o.getBars();
    const l = calc.timeToLogical(bars, p.time, o.getStep());
    if (l == null || !series) return null;
    const x = chart.timeScale().logicalToCoordinate(l);
    const y = series.priceToCoordinate(p.price);
    return x == null || y == null ? null : { x, y };
  }
  function fromXY(x, y) {
    const bars = o.getBars();
    if (!series || !bars.length) return null;
    const l = chart.timeScale().coordinateToLogical(x);
    let price = series.coordinateToPrice(y);
    if (l == null || price == null) return null;
    let time = calc.logicalToTime(bars, l, o.getStep());
    if (magnet) {
      const i = Math.max(0, Math.min(bars.length - 1, Math.round(l)));
      const b = bars[i];
      if (b) {
        let best = null;
        for (const v of [b.open, b.high, b.low, b.close]) {
          const yy = series.priceToCoordinate(v);
          if (yy != null && Math.abs(yy - y) < 24 && (best == null || Math.abs(yy - y) < Math.abs(series.priceToCoordinate(best) - y))) best = v;
        }
        if (best != null) { price = best; time = b.time; }
      }
    }
    const m = o.getMarket();
    return { time, price: m ? calc.roundTick(price, m.tick) : price };
  }
  function paneSize() {
    const p = chart.panes()[0];
    const w = chart.timeScale().width();
    return { w, h: p ? p.getHeight() : box.clientHeight };
  }

  /* ---------- rendering ---------- */
  function drawOne(c, d, size, isSel, ghost) {
    const pts = d.points.map(toXY);
    if (pts.some((p) => !p)) return;
    const col = d.type === 'measure' ? tok().sky : colorOf(d);
    const w = (d.style && d.style.width) || 1;
    c.strokeStyle = col;
    c.fillStyle = col;
    c.lineWidth = w;
    c.setLineDash(d.style && d.style.dash ? [6, 4] : []);
    c.globalAlpha = ghost ? 0.8 : 1;
    const [a, b] = pts;
    if (d.type === 'trend' && b) { line(c, a.x, a.y, b.x, b.y); }
    else if (d.type === 'ray' && b) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const k = Math.abs(dx) < 1e-6 ? 0 : (dx > 0 ? size.w - a.x : -a.x) / dx;
      const len = Math.abs(dx) < 1e-6 ? (dy > 0 ? size.h : -size.h) : 0;
      line(c, a.x, a.y, Math.abs(dx) < 1e-6 ? a.x : a.x + dx * k, Math.abs(dx) < 1e-6 ? a.y + len : a.y + dy * k);
    } else if (d.type === 'hline') { line(c, 0, a.y, size.w, a.y); }
    else if (d.type === 'rect' && b) {
      c.globalAlpha = (ghost ? 0.8 : 1) * 0.12;
      c.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      c.globalAlpha = ghost ? 0.8 : 1;
      c.strokeRect(Math.min(a.x, b.x) + 0.5, Math.min(a.y, b.y) + 0.5, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    } else if (d.type === 'fib' && b) drawFib(c, d, a, b, size);
    else if (d.type === 'text') {
      c.fillStyle = tagOf(d);
      c.font = (w > 1 ? '600 ' : '') + FONT;
      c.textBaseline = 'middle';
      c.fillText(d.text || 'Text', a.x, a.y);
    } else if (d.type === 'measure' && b) drawMeasure(c, d, a, b);
    c.setLineDash([]);
    c.globalAlpha = 1;
    if (isSel && !d.locked) pts.forEach((p) => handle(c, p));
    if (isSel && d.locked) pts.forEach((p) => { c.fillStyle = tok().mu; c.fillRect(p.x - 2, p.y - 2, 4, 4); });
  }
  function line(c, x1, y1, x2, y2) {
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(x2, y2);
    c.stroke();
  }
  function handle(c, p) {
    const r = touchish() ? 6 : 4.5;
    c.setLineDash([]);
    c.beginPath();
    c.arc(p.x, p.y, r, 0, Math.PI * 2);
    c.fillStyle = tok().sf || tok().p1;
    c.fill();
    c.lineWidth = 1.5;
    c.strokeStyle = tok().sky;
    c.stroke();
  }
  function fibLevels(d) {
    const p0 = d.points[0].price;
    const p1 = d.points[1].price;
    return FIB.map((lv) => ({ lv, price: p1 + (p0 - p1) * lv }));
  }
  function drawFib(c, d, a, b, size) {
    const t = tok();
    const x1 = Math.min(a.x, b.x);
    const x2 = Math.max(Math.max(a.x, b.x), x1 + 40);
    const lv = fibLevels(d).map((l) => ({ ...l, y: series.priceToCoordinate(l.price) }));
    c.setLineDash([]);
    for (let i = 0; i < lv.length - 1; i++) {
      if (lv[i].y == null || lv[i + 1].y == null) continue;
      c.fillStyle = alpha(t.sky, 0.04);
      c.fillRect(x1, Math.min(lv[i].y, lv[i + 1].y), x2 - x1, Math.abs(lv[i + 1].y - lv[i].y));
    }
    c.font = '10.5px "Geist Mono", ui-monospace, monospace';
    c.textBaseline = 'bottom';
    for (const l of lv) {
      if (l.y == null) continue;
      const key = l.lv === 0.5 || l.lv === 0.618;
      c.strokeStyle = key ? t.sky : t.mu;
      c.lineWidth = 1;
      line(c, x1, l.y, x2, l.y);
      c.fillStyle = key ? t.skytx : t.mu;
      c.fillText(String(l.lv) + ' (' + o.fmtPrice(l.price) + ')', x1 + 4, l.y - 2);
    }
    c.strokeStyle = alpha(t.mu, 0.5);
    c.setLineDash([3, 3]);
    line(c, a.x, a.y, b.x, b.y);
    c.setLineDash([]);
  }
  function measureText(d) {
    const m = o.getMarket();
    const p0 = d.points[0].price;
    const p1 = d.points[1].price;
    const diff = p1 - p0;
    const bars = o.getBars();
    const st = o.getStep();
    const l0 = calc.timeToLogical(bars, d.points[0].time, st);
    const l1 = calc.timeToLogical(bars, d.points[1].time, st);
    const n = Math.round(Math.abs(l1 - l0));
    const sgn = diff > 0 ? '+' : diff < 0 ? '\u2212' : '';
    const pct = p0 ? (diff / p0) * 100 : 0;
    return sgn + o.fmtPrice(Math.abs(diff), m) + ' (' + sgn + Math.abs(pct).toFixed(2) + '%) \u00b7 ' + n + ' bars \u00b7 ' + calc.span(d.points[1].time - d.points[0].time);
  }
  function drawMeasure(c, d, a, b) {
    const t = tok();
    const up = d.points[1].price >= d.points[0].price;
    const col = up ? t.sky : t.no;
    const tag = up ? t.skytx : t.no;
    c.fillStyle = alpha(col, 0.12);
    c.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    c.strokeStyle = col;
    c.lineWidth = 1;
    c.setLineDash([]);
    line(c, a.x, (a.y + b.y) / 2, b.x, (a.y + b.y) / 2);
    line(c, (a.x + b.x) / 2, a.y, (a.x + b.x) / 2, b.y);
    const txt = measureText(d);
    c.font = '11px "Geist Mono", ui-monospace, monospace';
    const tw = c.measureText(txt).width + 14;
    const cx = (a.x + b.x) / 2;
    const ty = up ? Math.min(a.y, b.y) - 26 : Math.max(a.y, b.y) + 6;
    c.fillStyle = tag;
    roundRect(c, cx - tw / 2, ty, tw, 20, 4);
    c.fill();
    c.fillStyle = t.bg === '#08080A' ? '#08080A' : '#FFFFFF';
    c.textBaseline = 'middle';
    c.textAlign = 'center';
    c.fillText(txt, cx, ty + 10.5);
    c.textAlign = 'left';
  }
  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  const view = {
    zOrder: () => 'top',
    renderer: () => ({
      draw(target) {
        target.useMediaCoordinateSpace(({ context: c }) => {
          const size = paneSize();
          c.save();
          c.beginPath();
          c.rect(0, 0, size.w, size.h);
          c.clip();
          if (!hidden) for (const d of list) drawOne(c, d, size, d.id === sel, false);
          if (pending) drawOne(c, pending, size, false, true);
          if (measure) drawOne(c, measure, size, false, false);
          c.restore();
        });
      }
    })
  };
  const prim = {
    attached(p) { requestUpdate = p.requestUpdate; },
    detached() { requestUpdate = () => {}; },
    paneViews: () => [view],
    updateAllViews() {},
    priceAxisViews() {
      if (hidden) return [];
      return list.filter((d) => d.type === 'hline').map((d) => {
        const col = tagOf(d);
        return {
          coordinate: () => (series ? series.priceToCoordinate(d.points[0].price) : -100),
          text: () => o.fmtPrice(d.points[0].price),
          textColor: () => (tok().bg === '#08080A' ? '#08080A' : '#FFFFFF'),
          backColor: () => col,
          visible: () => true,
          tickVisible: () => true
        };
      });
    },
    hitTest(x, y) {
      if (tool !== 'cursor') return null;
      const h = hit(x, y);
      return h ? { cursorStyle: h.handle != null ? 'grab' : 'move', externalId: h.d.id, zOrder: 'top' } : null;
    }
  };

  /* ---------- hit testing ---------- */
  function hit(x, y) {
    if (hidden) return null;
    const tol = touchish() ? 14 : 6;
    const size = paneSize();
    for (let k = list.length - 1; k >= 0; k--) {
      const d = list[k];
      const pts = d.points.map(toXY);
      if (pts.some((p) => !p)) continue;
      if (d.id === sel) {
        const hr = touchish() ? 22 : 8;
        const hi = pts.findIndex((p) => Math.hypot(p.x - x, p.y - y) <= hr);
        if (hi >= 0) return { d, handle: hi };
      }
      const [a, b] = pts;
      let on = false;
      if (d.type === 'trend') on = segDist(x, y, a.x, a.y, b.x, b.y) <= tol;
      else if (d.type === 'ray') {
        const dx = b.x - a.x;
        const k2 = Math.abs(dx) < 1e-6 ? 1 : (dx > 0 ? size.w - a.x : -a.x) / dx;
        on = segDist(x, y, a.x, a.y, a.x + dx * k2, a.y + (b.y - a.y) * k2) <= tol;
      } else if (d.type === 'hline') on = Math.abs(y - a.y) <= tol;
      else if (d.type === 'rect') {
        const x1 = Math.min(a.x, b.x);
        const x2 = Math.max(a.x, b.x);
        const y1 = Math.min(a.y, b.y);
        const y2 = Math.max(a.y, b.y);
        on = x >= x1 - tol && x <= x2 + tol && y >= y1 - tol && y <= y2 + tol;
      } else if (d.type === 'fib') {
        const x1 = Math.min(a.x, b.x);
        const x2 = Math.max(Math.max(a.x, b.x), x1 + 40);
        if (x >= x1 - tol && x <= x2 + tol) on = fibLevels(d).some((l) => { const yy = series.priceToCoordinate(l.price); return yy != null && Math.abs(yy - y) <= tol; });
      } else if (d.type === 'text') {
        const w = Math.max(30, (d.text || 'Text').length * 7);
        on = x >= a.x - 4 && x <= a.x + w && Math.abs(y - a.y) <= 10;
      }
      if (on) return { d, handle: null };
    }
    return null;
  }

  /* ---------- changes ---------- */
  function commit(fn, what) {
    o.snap(what);
    fn();
    o.save(list);
    requestUpdate();
    layout();
  }
  function select(id) {
    sel = id;
    requestUpdate();
    renderBar();
  }

  /* ---------- floating mini toolbar for the selected drawing ---------- */
  const bar = document.createElement('div');
  bar.className = 'ch-dbar';
  bar.hidden = true;
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Drawing');
  box.appendChild(bar);
  function renderBar() {
    const d = list.find((x) => x.id === sel);
    if (!d) { bar.hidden = true; return; }
    const st = d.style || {};
    bar.innerHTML = SWATCH.map((s) => '<button class="ch-sw" data-dsw="' + s + '" aria-label="Colour ' + s + '" aria-pressed="' + ((st.color || 'sky') === s) + '" style="--c:var(--' + (s === 'sky' ? 'sky' : s) + ')"><i></i></button>').join('')
      + '<span class="ch-dsep"></span><button data-dw aria-label="Line Width" title="Line Width">' + (st.width === 2 ? '2px' : '1px') + '</button>'
      + '<button data-ddash aria-label="Solid Or Dashed" title="Solid Or Dashed" aria-pressed="' + !!st.dash + '"><svg width="18" height="10" viewBox="0 0 18 10" aria-hidden="true"><path d="M1 5h16" stroke="currentColor" stroke-width="1.8" stroke-dasharray="' + (st.dash ? '4 3' : '0') + '"/></svg></button>'
      + (d.type === 'text' ? '<button data-dedit aria-label="Edit Text" title="Edit Text">' + CI.pencil + '</button>' : '')
      + '<button data-dlock aria-label="' + (d.locked ? 'Unlock' : 'Lock') + '" title="' + (d.locked ? 'Unlock' : 'Lock') + '" aria-pressed="' + !!d.locked + '">' + (d.locked ? CI.lock : CI.unlock) + '</button>'
      + '<button data-ddel class="ch-ddel" aria-label="Delete Drawing" title="Delete (Del)">' + CI.trash + '</button>';
    bar.hidden = false;
    layout();
  }
  bar.addEventListener('pointerdown', (e) => e.stopPropagation());
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    const d = list.find((x) => x.id === sel);
    if (!b || !d) return;
    if (b.dataset.dsw) commit(() => { d.style = { ...(d.style || {}), color: b.dataset.dsw }; }, 'colour');
    else if ('dw' in b.dataset) commit(() => { d.style = { ...(d.style || {}), width: (d.style && d.style.width) === 2 ? 1 : 2 }; }, 'width');
    else if ('ddash' in b.dataset) commit(() => { d.style = { ...(d.style || {}), dash: !(d.style && d.style.dash) }; }, 'dash');
    else if ('dlock' in b.dataset) commit(() => { d.locked = !d.locked; }, 'lock');
    else if ('dedit' in b.dataset) { editText(d); return; }
    else if ('ddel' in b.dataset) { removeSelected(); if (o.focusRoot) o.focusRoot(); return; }
    renderBar();
    if (o.focusRoot) o.focusRoot();
  });

  /* Positions the mini toolbar; called from the chart's overlay loop. */
  function layout() {
    if (bar.hidden) return;
    const d = list.find((x) => x.id === sel);
    const pts = d ? d.points.map(toXY).filter(Boolean) : [];
    const size = paneSize();
    if (!pts.length) { bar.style.visibility = 'hidden'; return; }
    bar.style.visibility = '';
    const bw = bar.offsetWidth || 220;
    const top = Math.min(...pts.map((p) => p.y));
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const x = Math.max(4, Math.min(size.w - bw - 4, cx - bw / 2));
    const y = top - 44 < 4 ? Math.min(size.h - 40, Math.max(...pts.map((p) => p.y)) + 14) : top - 44;
    bar.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
  }

  /* ---------- text editor ---------- */
  function editText(d, isNew) {
    closeEditor();
    const p = toXY(d.points[0]);
    if (!p) return;
    const inp = document.createElement('input');
    inp.className = 'ch-tin';
    inp.value = d.text || '';
    inp.placeholder = 'Text';
    inp.maxLength = 80;
    inp.setAttribute('aria-label', 'Drawing Text');
    inp.style.transform = 'translate3d(' + Math.round(p.x - 6) + 'px,' + Math.round(p.y - 16) + 'px,0)';
    box.appendChild(inp);
    const before = d.text;
    editor = { inp, d };
    const done = (ok) => {
      if (!editor || editor.inp !== inp) return;
      editor = null;
      inp.remove();
      const v = inp.value.trim();
      if (ok && v) {
        if (isNew) commit(() => { d.text = v; list.push(d); }, 'add text');
        else if (v !== before) commit(() => { d.text = v; }, 'edit text');
        select(d.id);
      } else requestUpdate();
      if (o.focusRoot) o.focusRoot();
    };
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); done(true); }
      if (e.key === 'Escape') { e.preventDefault(); done(false); }
    });
    inp.addEventListener('blur', () => done(true));
    inp.addEventListener('pointerdown', (e) => e.stopPropagation());
    setTimeout(() => inp.focus(), 0);
  }
  function closeEditor() {
    if (editor) { const e = editor; editor = null; e.inp.remove(); }
  }

  /* ---------- pointer handling ---------- */
  function local(e) {
    const r = box.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function inPane(p) {
    const s = paneSize();
    return p.x >= 0 && p.x <= s.w && p.y >= 0 && p.y <= s.h;
  }
  function take(e) {
    e.stopPropagation();
    if (e.pointerType === 'mouse') e.preventDefault();
    try { box.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
    chart.applyOptions({ handleScroll: false, handleScale: false });
  }
  function release() {
    o.restoreHandles();
  }
  function snapAngle(a, p) {
    const pa = toXY(a);
    if (!pa) return p;
    const pb = { x: p.x, y: p.y };
    const ang = Math.atan2(pb.y - pa.y, pb.x - pa.x);
    const st = Math.PI / 4;
    const r = Math.round(ang / st) * st;
    const len = Math.hypot(pb.x - pa.x, pb.y - pa.y);
    return { x: pa.x + Math.cos(r) * len, y: pa.y + Math.sin(r) * len };
  }

  function onDown(e) {
    if (e.button && e.button !== 0) return;
    if (e.target.closest && e.target.closest('.ch-dbar,.ch-tin,.ch-ol,.ch-legend button,.ch-pop')) return;
    const p = local(e);
    if (!inPane(p)) return;
    if (measure && !gesture && tool !== 'measure') { measure = null; requestUpdate(); }
    const shiftMeasure = e.shiftKey && tool === 'cursor' && e.pointerType === 'mouse';
    const t = shiftMeasure ? 'measure' : tool;
    if (t !== 'cursor') {
      const pt = fromXY(p.x, p.y);
      if (!pt) return;
      take(e);
      if (t === 'hline' || t === 'text') {
        const d = { id: uid(), type: t, points: [pt], style: { color: 'sky', width: 1, dash: false }, locked: false };
        gesture = { kind: 'single', id: e.pointerId };
        if (t === 'hline') { commit(() => list.push(d), 'add line'); select(d.id); }
        else editText(d, true);
        setTool('cursor');
        return;
      }
      if (pending && pending.awaiting) {
        pending.points[1] = pt;
        gesture = { kind: 'create2', id: e.pointerId, x0: p.x, y0: p.y };
        return;
      }
      pending = { id: uid(), type: t, points: [pt, { ...pt }], style: { color: 'sky', width: 1, dash: false }, locked: false };
      if (t === 'measure') { measure = pending; pending = null; }
      gesture = { kind: 'create', id: e.pointerId, x0: p.x, y0: p.y, measure: t === 'measure' };
      requestUpdate();
      return;
    }
    const h = hit(p.x, p.y);
    if (!h) {
      if (sel) select(null);
      return;
    }
    take(e);
    if (sel !== h.d.id) select(h.d.id);
    if (h.d.locked || lockAll) { gesture = { kind: 'noop', id: e.pointerId }; return; }
    const bars = o.getBars();
    const st = o.getStep();
    gesture = {
      kind: h.handle != null ? 'handle' : 'move', id: e.pointerId, idx: h.handle, d: h.d, x0: p.x, y0: p.y, moved: false,
      orig: h.d.points.map((q) => ({ ...q, l: calc.timeToLogical(bars, q.time, st) })),
      l0: chart.timeScale().coordinateToLogical(p.x), p0: series.coordinateToPrice(p.y)
    };
  }
  function onMove(e) {
    const p = local(e);
    if (!gesture) {
      if (pending && pending.awaiting) {
        const q = e.shiftKey ? snapAngle(pending.points[0], p) : p;
        const pt = fromXY(q.x, q.y);
        if (pt) { pending.points[1] = pt; requestUpdate(); }
      }
      return;
    }
    if (e.pointerId !== gesture.id) return;
    e.stopPropagation();
    if (gesture.kind === 'create' || gesture.kind === 'create2') {
      const target = gesture.measure ? measure : pending;
      if (!target) return;
      const q = e.shiftKey && !gesture.measure ? snapAngle(target.points[0], p) : p;
      const pt = fromXY(q.x, q.y);
      if (pt) target.points[1] = pt;
      requestUpdate();
    } else if (gesture.kind === 'handle' || gesture.kind === 'move') {
      if (!gesture.moved) {
        if (Math.hypot(p.x - gesture.x0, p.y - gesture.y0) < 3) return;
        gesture.moved = true;
        o.snap('move drawing');
      }
      const d = gesture.d;
      if (gesture.kind === 'handle') {
        const q = e.shiftKey && d.points.length > 1 ? snapAngle(d.points[1 - gesture.idx], p) : p;
        const pt = fromXY(q.x, q.y);
        if (pt) d.points[gesture.idx] = pt;
      } else {
        const l = chart.timeScale().coordinateToLogical(p.x);
        const pr = series.coordinateToPrice(p.y);
        if (l == null || pr == null || gesture.l0 == null) return;
        const dl = l - gesture.l0;
        const dp = pr - gesture.p0;
        const bars = o.getBars();
        const st = o.getStep();
        const m = o.getMarket();
        d.points = gesture.orig.map((q) => ({ time: calc.logicalToTime(bars, q.l + dl, st), price: m ? calc.roundTick(q.price + dp, m.tick) : q.price + dp }));
      }
      requestUpdate();
      layout();
    }
  }
  function onUp(e) {
    if (!gesture || e.pointerId !== gesture.id) return;
    e.stopPropagation();
    const g = gesture;
    gesture = null;
    try { box.releasePointerCapture(e.pointerId); } catch (x) { /* ignore */ }
    const p = local(e);
    if (g.kind === 'create') {
      const far = Math.hypot(p.x - g.x0, p.y - g.y0) > 5;
      if (g.measure) {
        if (!far) measure = null;
        if (tool === 'measure') setTool('cursor');
      } else if (far) finishPending();
      else if (pending) pending.awaiting = true;
    } else if (g.kind === 'create2') finishPending();
    else if ((g.kind === 'move' || g.kind === 'handle') && g.moved) { o.save(list); }
    requestUpdate();
    release();
  }
  function finishPending() {
    if (!pending) return;
    const d = pending;
    pending = null;
    delete d.awaiting;
    const a = toXY(d.points[0]);
    const b = toXY(d.points[1]);
    if (a && b && Math.hypot(a.x - b.x, a.y - b.y) < 3) { requestUpdate(); setTool('cursor'); return; }
    commit(() => list.push(d), 'add ' + d.type);
    select(d.id);
    setTool('cursor');
  }
  function onCancel(e) {
    if (!gesture || e.pointerId !== gesture.id) return;
    gesture = null;
    release();
  }
  /* Touch: a gesture we took must not scroll the page or reach the chart. */
  function onTouch(e) {
    if (gesture || (tool !== 'cursor' && e.type === 'touchstart' && e.touches.length === 1)) {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
    }
  }
  function onMouseDown(e) {
    if (gesture) e.stopPropagation();
  }

  box.addEventListener('pointerdown', onDown, true);
  box.addEventListener('pointermove', onMove, true);
  box.addEventListener('pointerup', onUp, true);
  box.addEventListener('pointercancel', onCancel, true);
  box.addEventListener('touchstart', onTouch, { capture: true, passive: false });
  box.addEventListener('touchmove', onTouch, { capture: true, passive: false });
  box.addEventListener('mousedown', onMouseDown, true);

  function setTool(t) {
    if (pending && t !== tool) { pending = null; requestUpdate(); }
    tool = t;
    // a selected drawing's toolbar would swallow the next placement click
    if (t !== 'cursor' && sel) select(null);
    box.dataset.tool = t;
    if (o.onTool) o.onTool(t);
  }
  function removeSelected() {
    const d = list.find((x) => x.id === sel);
    if (!d) return false;
    commit(() => { list = list.filter((x) => x.id !== d.id); }, 'delete');
    select(null);
    return true;
  }

  return {
    attach(s) {
      if (series) { try { series.detachPrimitive(prim); } catch (e) { /* ignore */ } }
      series = s;
      if (s) s.attachPrimitive(prim);
    },
    setList(l, keepSel) { list = l.map((d) => ({ ...d, points: d.points.map((p) => ({ ...p })) })); if (!keepSel || !list.some((d) => d.id === sel)) sel = null; pending = null; requestUpdate(); renderBar(); },
    list: () => list,
    tool: () => tool,
    setTool,
    selected: () => sel,
    select,
    removeSelected,
    removeAll() { if (!list.length) return; commit(() => { list = []; }, 'remove all'); select(null); },
    nudge(dx, dy) {
      const d = list.find((x) => x.id === sel);
      if (!d || d.locked) return false;
      const m = o.getMarket();
      const st = o.getStep();
      commit(() => { d.points = d.points.map((p) => ({ time: p.time + dx * st, price: m ? calc.roundTick(p.price + dy * m.tick * 10, m.tick) : p.price })); }, 'nudge');
      return true;
    },
    escape() {
      if (editor) { closeEditor(); requestUpdate(); return true; }
      if (pending || gesture) { pending = null; gesture = null; release(); requestUpdate(); setTool('cursor'); return true; }
      if (measure) { measure = null; requestUpdate(); return true; }
      if (tool !== 'cursor') { setTool('cursor'); if (sel) select(null); return true; }
      if (sel) { select(null); return true; }
      return false;
    },
    flags: () => ({ hidden, lockAll, magnet }),
    setFlag(k, v) {
      if (k === 'hidden') hidden = v;
      if (k === 'lockAll') lockAll = v;
      if (k === 'magnet') magnet = v;
      if (hidden && sel) select(null);
      requestUpdate();
    },
    busy: () => !!gesture,
    layout,
    refresh: () => { requestUpdate(); layout(); },
    destroy() {
      closeEditor();
      box.removeEventListener('pointerdown', onDown, true);
      box.removeEventListener('pointermove', onMove, true);
      box.removeEventListener('pointerup', onUp, true);
      box.removeEventListener('pointercancel', onCancel, true);
      box.removeEventListener('touchstart', onTouch, { capture: true });
      box.removeEventListener('touchmove', onTouch, { capture: true });
      box.removeEventListener('mousedown', onMouseDown, true);
      bar.remove();
      if (series) { try { series.detachPrimitive(prim); } catch (e) { /* ignore */ } }
    }
  };
}
