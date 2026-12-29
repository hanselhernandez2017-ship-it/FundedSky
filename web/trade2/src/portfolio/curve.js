/* The equity curve: equity and balance, the drawdown shaded under the running peak, and the Daily Loss and Max Loss floors of
   accounts with rules. Inline SVG with the theme's CSS variables. Drag or hover to read a point. */

import { on, setText } from '../core/dom.js';
import { usd, pct, tone, dateTimeUtc } from '../core/format.js';

const RANGES = [['1D', 1], ['1W', 7], ['1M', 30], ['All', 0]];
const DAY = 86400000;
const PERIOD = { '1D': 'Today', '1W': 'Past Week', '1M': 'Past Month', All: 'Since Start' };
/* kept for the visit, across re-mounts */
const view = { range: '1W' };

function slice(all, days, now) {
  if (!days) return all;
  const from = days === 1 ? now - (now % DAY) : now - days * DAY;
  const out = all.filter((p) => p[0] >= from);
  return out.length > 1 ? out : all.slice(-2);
}

/* opts.range: Analytics picks the range with its own buttons ('1D' or '1W', then setRange), so none are drawn here */
export function initCurve(el, ctx, opts = {}) {
  const own = opts.range ? { range: opts.range } : view;
  el.innerHTML = '<div class="t2-eqh"><span class="mu" data-k="label">Equity</span><span class="pill" data-k="pill" hidden>Sample History</span></div>'
    + '<b class="fig t2-eqv" data-k="eq"></b><div class="t2-eqc"><span class="fig" data-k="chg"></span><span class="mu" data-k="per"></span></div>'
    + '<div class="pf-read mu fig" data-k="read"></div><div class="t2-plot pf-plot" data-plot></div><div class="pf-leg" data-leg></div>'
    + (opts.range ? '' : '<div class="t2-ranges" role="group" aria-label="Chart range">' + RANGES.map(([k]) => '<button type="button" data-range="' + k + '" aria-pressed="' + (k === own.range) + '">' + k + '</button>').join('') + '</div>');
  const q = (k) => el.querySelector('[data-k="' + k + '"]');
  const plot = el.querySelector('[data-plot]');
  let hist = null;
  let pts = [];
  let geo = null;
  let scrubbing = false;
  /* true when the range reaches back to the account's start: it is then measured from the starting balance */
  let whole = false;

  /* 1 = equity, 2 = balance; a real engine with no equity history has the balance only */
  const main = () => (hist && hist.balanceOnly ? 2 : 1);

  function header(at) {
    const a = ctx.account();
    if (!a) return;
    const k = main();
    const v = at ? at[k] : k === 2 ? a.balance : a.equity;
    const base = own.range === '1D' && k === 1 ? a.dayStartEquity : whole ? a.startBalance : pts.length ? pts[0][k] : v;
    const d = v - base;
    setText(q('label'), k === 2 ? 'Balance' : 'Equity');
    setText(q('eq'), usd(v));
    setText(q('chg'), usd(d, { sign: true }) + '  ' + pct(base ? d / base : 0));
    q('chg').className = 'fig ' + tone(d);
    setText(q('per'), at ? dateTimeUtc(at[0]) + ' UTC' : PERIOD[own.range]);
    setText(q('read'), at && k === 1 ? 'Balance ' + usd(at[2]) + ' \u00b7 Drawdown From Peak ' + usd(geo.peak[pts.indexOf(at)] - at[1]) : '');
  }

  function draw() {
    const a = ctx.account();
    if (!a || !hist) return;
    q('pill').hidden = !hist.sample;
    const days = RANGES.find((r) => r[0] === own.range)[1];
    pts = slice(hist.pts, days, ctx.now());
    const from = ctx.now() - days * DAY;
    whole = !days || (days > 1 && (from <= (a.createdAt || 0) || (hist.pts.length > 0 && hist.pts[0][0] >= from)));
    const leg = el.querySelector('[data-leg]');
    if (pts.length < 2 || (!hist.fills.length && a.tradingDays === 0 && a.equity === a.startBalance)) {
      /* nothing is drawn, so there is nothing to label as sample */
      q('pill').hidden = true;
      plot.innerHTML = '<div class="empty"><b>No History Yet</b>Your equity curve starts with your first trade.</div>';
      leg.innerHTML = '';
      pts = [];
      geo = null;
      header();
      return;
    }
    /* the last point is always the live account */
    pts = pts.slice(0, -1).concat([[pts[pts.length - 1][0], hist.balanceOnly ? null : a.equity, a.balance]]);
    const k = main();
    /* the history's first point can already include the first fill's fee: the line then starts at the starting balance too */
    if (whole && Math.abs(pts[0][2] - a.startBalance) >= 0.005) pts.unshift([pts[0][0] - 1, hist.balanceOnly ? null : a.startBalance, a.startBalance]);
    const W = Math.max(240, plot.clientWidth || 340);
    const H = plot.clientHeight || 180;
    const vals = pts.map((p) => p[k]).concat(pts.map((p) => p[2]));
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    const span = Math.max(hi - lo, a.startBalance * 0.005);
    /* a floor far below the curve would flatten it: it is then named under the chart instead of drawn */
    const floors = !a.rules ? [] : [
      { key: 'daily', label: 'Daily Loss Floor', value: a.rules.dailyLoss ? a.rules.dailyLoss.floor : null, today: true },
      { key: 'max', label: 'Max Loss Floor', value: a.rules.maxLoss ? a.rules.maxLoss.floor : null }
    ].filter((f) => f.value != null).map((f) => ({ ...f, on: lo - f.value <= span * 6 }));
    for (const f of floors) if (f.on) { lo = Math.min(lo, f.value); hi = Math.max(hi, f.value); }
    let peak = -Infinity;
    const peaks = pts.map((p) => (peak = Math.max(peak, p[k])));
    if (hi - lo < 1) { lo -= 1; hi += 1; }
    const x0 = pts[0][0];
    const x1 = pts[pts.length - 1][0];
    const X = (t) => (x1 === x0 ? 0 : (t - x0) / (x1 - x0) * W);
    const Y = (v) => 6 + (1 - (v - lo) / (hi - lo)) * (H - 12);
    const n = (v) => v.toFixed(1);
    const path = (get) => pts.map((p, i) => (i ? 'L' : 'M') + n(X(p[0])) + ' ' + n(Y(get(p, i)))).join('');
    const step = pts.map((p, i) => (i ? 'H' + n(X(p[0])) + 'V' + n(Y(p[2])) : 'M' + n(X(p[0])) + ' ' + n(Y(p[2])))).join('');
    geo = { X, Y, W, H, peak: peaks };
    let dd = 0;
    let ddAt = 1;
    pts.forEach((p, i) => { if (peaks[i] - p[k] > dd) { dd = peaks[i] - p[k]; ddAt = peaks[i]; } });
    const up = pts[pts.length - 1][k] >= pts[0][k] - 0.005;
    const under = path((p, i) => peaks[i]) + pts.slice().reverse().map((p) => 'L' + n(X(p[0])) + ' ' + n(Y(p[k]))).join('') + 'Z';
    const midnight = ctx.now() - (ctx.now() % DAY);
    plot.className = 't2-plot pf-plot ' + (up ? 'up' : 'dn');
    plot.innerHTML = '<svg width="100%" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="img" aria-label="' + (k === 2 ? 'Balance' : 'Equity') + ' from ' + usd(pts[0][k]) + ' to ' + usd(pts[pts.length - 1][k]) + '. Largest drawdown ' + usd(dd) + '.">'
      + [0.25, 0.5, 0.75].map((f) => '<line class="t2-grid" x1="0" x2="' + W + '" y1="' + H * f + '" y2="' + H * f + '"/>').join('')
      + '<path class="pf-dd" d="' + under + '"/>'
      + floors.filter((f) => f.on).map((f) => '<line class="pf-floor ' + f.key + '" x1="' + (f.today ? n(Math.max(0, X(midnight))) : 0) + '" x2="' + W + '" y1="' + n(Y(f.value)) + '" y2="' + n(Y(f.value)) + '"/>').join('')
      + (k === 1 ? '<path class="pf-bal" d="' + step + '"/><path class="t2-line" d="' + path((p) => p[1]) + '"/>' : '<path class="t2-line" d="' + step + '"/>')
      + '<line class="t2-cross" y1="0" y2="' + H + '" hidden/></svg><span class="t2-dot"></span>'
      + '<span class="t2-hi fig">' + usd(hi, { d: 0 }) + '</span><span class="t2-lo fig">' + usd(lo, { d: 0 }) + '</span>';
    leg.innerHTML = (k === 1 ? '<span><i class="eq ' + (up ? 'up' : 'dn') + '"></i>Equity</span>' : '') + '<span><i class="bal' + (k === 2 ? ' eq' : '') + '"></i>Balance</span>'
      + '<span><i class="dd"></i>Drawdown From Peak <b class="fig">' + (dd >= 0.005 ? usd(-dd) + ' (' + pct(-dd / ddAt) + ')' : 'None') + '</b></span>'
      + floors.map((f) => '<span><i class="floor ' + f.key + '"></i>' + f.label + ' <b class="fig">' + usd(f.value, { d: 0 }) + '</b>' + (f.on ? '' : '<em>Below Chart</em>') + '</span>').join('');
    dot(pts[pts.length - 1]);
    header();
  }

  function dot(p) {
    const d = plot.querySelector('.t2-dot');
    if (!d || !geo) return;
    d.style.left = (geo.X(p[0]) / geo.W * 100) + '%';
    d.style.top = geo.Y(p[main()]) + 'px';
  }

  /* drag along the curve to read a value; up and down still scroll the page */
  function scrub(e) {
    if (!geo) return;
    const r = plot.getBoundingClientRect();
    const t = pts[0][0] + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (pts[pts.length - 1][0] - pts[0][0]);
    const p = pts.reduce((b, x) => (Math.abs(x[0] - t) < Math.abs(b[0] - t) ? x : b), pts[0]);
    const line = plot.querySelector('.t2-cross');
    line.removeAttribute('hidden');
    line.setAttribute('x1', geo.X(p[0]));
    line.setAttribute('x2', geo.X(p[0]));
    dot(p);
    header(p);
    scrubbing = true;
  }

  function release() {
    if (!geo || !scrubbing) return;
    scrubbing = false;
    plot.querySelector('.t2-cross').setAttribute('hidden', '');
    dot(pts[pts.length - 1]);
    header();
  }

  const down = (e) => scrub(e);
  const move = (e) => { if (scrubbing || e.pointerType === 'mouse') scrub(e); };
  plot.addEventListener('pointerdown', down);
  plot.addEventListener('pointermove', move);
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => plot.addEventListener(t, release));
  const off = on(el, 'click', '[data-range]', (e, b) => {
    own.range = b.dataset.range;
    el.querySelectorAll('[data-range]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    draw();
  });
  let width = 0;
  const ro = new ResizeObserver(() => { if (plot.clientWidth && plot.clientWidth !== width) { width = plot.clientWidth; draw(); } });
  ro.observe(plot);

  return {
    set(h) { hist = h; if (!scrubbing) draw(); },
    setRange(r) { own.range = r; if (!scrubbing) draw(); },
    destroy() { off(); ro.disconnect(); }
  };
}
