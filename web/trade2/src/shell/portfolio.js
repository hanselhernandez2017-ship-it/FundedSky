/* Phone Portfolio screen visuals: the account value with an equity curve (1D / 1W / 1M / All), balance tiles, rule gauges and
   daily PnL bars. Drawn as inline SVG with the theme's CSS variables.

   History comes from engine.getEquityHistory({ accountId, range }) -> [[ms, equity], …] when the adapter has it (not yet part
   of the contract). The mock has no history, so in the preview a seeded SAMPLE curve is drawn from the start balance to the
   live equity, and the card says so. A real engine without the method shows no curve at all: nothing is made up there. */

import { on, setText, esc } from '../core/dom.js';
import { usd, pct, tone, dateTime } from '../core/format.js';

const RANGES = [['1D', 1], ['1W', 7], ['1M', 30], ['All', 0]];
const DAY = 86400000;

function seeded(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822519);
    h = Math.imul(h ^ (h >>> 13), 3266489917);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

/* a bridge: a random walk bent so it starts at a and ends exactly at b */
function bridge(rnd, t0, t1, a, b, n, amp) {
  const w = [0];
  for (let i = 1; i <= n; i++) w.push(w[i - 1] + (rnd() - 0.5) * amp);
  return w.map((v, i) => [t0 + (t1 - t0) * i / n, a + (b - a) * i / n + v - w[n] * i / n]);
}

function sample(a, now) {
  const midnight = now - (now % DAY);
  const days = Math.max(a.tradingDays > 0 ? 12 : 0, Math.min(90, a.tradingDays * 3));
  const amp = a.startBalance * 0.0045;
  const today = bridge(seeded(a.id + 'today'), midnight, now, a.dayStartEquity, a.equity, 24, a.positionsCount || a.todayPnl ? amp * 0.14 : 0);
  if (!days) return [[midnight - DAY, a.startBalance]].concat(today);
  /* kept above the max loss floor, so the sample never shows a breach that did not happen */
  const floor = a.rules ? a.rules.maxLoss.floor + amp * 0.5 : 0;
  const past = bridge(seeded(a.id), midnight - days * DAY, midnight, a.startBalance, a.dayStartEquity, days * 4, amp * 1.5).map((p) => [p[0], Math.max(floor, p[1])]);
  past[past.length - 1] = [midnight, a.dayStartEquity];
  return past.slice(0, -1).concat(today);
}

function sliceRange(all, days, now) {
  if (!days) return all;
  const from = days === 1 ? now - (now % DAY) : now - days * DAY;
  const out = all.filter((p) => p[0] >= from);
  return out.length > 1 ? out : all.slice(-2);
}

/* smooth enough and honest: straight segments, scaled to the box */
function curve(pts, W, H) {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x0 = xs[0];
  const x1 = xs[xs.length - 1];
  let lo = Math.min(...ys);
  let hi = Math.max(...ys);
  if (hi - lo < 1) { lo -= 1; hi += 1; }
  const X = (t) => (x1 === x0 ? 0 : (t - x0) / (x1 - x0) * W);
  const Y = (v) => 8 + (1 - (v - lo) / (hi - lo)) * (H - 16);
  const line = pts.map((p, i) => (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1)).join('');
  return { line, area: line + 'L' + W + ' ' + H + 'L0 ' + H + 'Z', X, Y, lo, hi };
}

/* a 3/4 ring: how much of a limit or target is used */
function gauge(label, frac, value, of, toneName, tip) {
  const f = Math.max(0, Math.min(1, frac || 0));
  const C = 2 * Math.PI * 30;
  const arc = C * 0.75;
  return '<div class="t2-g ' + toneName + '" role="img" aria-label="' + esc(label + ': ' + value + ' of ' + of + '. ' + tip) + '"><svg viewBox="0 0 76 76" aria-hidden="true"><circle class="t2-gt" cx="38" cy="38" r="30" stroke-dasharray="' + arc + ' ' + C + '" transform="rotate(135 38 38)"/>'
    + (f > 0.004 ? '<circle class="t2-gv" cx="38" cy="38" r="30" stroke-dasharray="' + (arc * f).toFixed(1) + ' ' + C + '" transform="rotate(135 38 38)"/>' : '')
    + '</svg><b class="num">' + Math.round(f * 100) + '%</b><span>' + label + '</span><small class="num">' + value + ' <i>/ ' + of + '</i></small></div>';
}

const lossTone = (f) => (f >= 0.9 ? 'no' : f >= 0.75 ? 'wa' : '');

export function initPortfolio(root, ctx) {
  const el = root.querySelector('[data-portfolio]');
  if (!el) return () => {};
  let range = '1W';
  let data = [];
  let view = [];
  let geo = null;
  let key = '';
  let dead = false;
  const sampled = !ctx.engine.getEquityHistory && !!ctx.engine.debug;
  const hasCurve = sampled || !!ctx.engine.getEquityHistory;

  el.innerHTML = '<section class="t2-card t2-eq"><div class="t2-eqh"><span class="mu">Account Value</span>' + (sampled ? '<span class="pill">Sample History</span>' : '') + '</div><b class="num t2-eqv" data-k="eq"></b><div class="t2-eqc"><span class="num" data-k="chg"></span><span class="mu" data-k="per"></span></div>'
    + (hasCurve ? '<div class="t2-plot" data-plot></div><div class="t2-ranges" role="group" aria-label="Chart range">' + RANGES.map(([k]) => '<button data-range="' + k + '" aria-pressed="' + (k === range) + '">' + k + '</button>').join('') + '</div>' : '') + '</section>'
    + '<div class="t2-tiles" data-tiles></div><section class="t2-card t2-gauges" data-gauges></section><section class="t2-card t2-days" data-days></section>';
  const q = (k) => el.querySelector('[data-k="' + k + '"]');
  const plot = el.querySelector('[data-plot]');

  function header(at) {
    const a = ctx.account();
    if (!a) return;
    const first = view.length ? view[0][1] : a.dayStartEquity;
    const v = at ? at[1] : a.equity;
    const base = view.length ? first : a.equity - a.todayPnl;
    const d = v - base;
    setText(q('eq'), usd(v));
    setText(q('chg'), usd(d, { sign: true }) + '  ' + pct(base ? d / base : 0));
    q('chg').className = 'num ' + tone(d);
    setText(q('per'), at ? dateTime(at[0]) : !view.length || range === '1D' ? 'Today' : range === 'All' ? 'Since Start' : 'Past ' + (range === '1W' ? 'Week' : 'Month'));
  }

  function draw() {
    if (!plot) return;
    const a = ctx.account();
    view = sliceRange(data, RANGES.find((r) => r[0] === range)[1], ctx.now());
    if (view.length < 2 || (a.tradingDays === 0 && a.equity === a.startBalance)) {
      plot.innerHTML = '<div class="empty"><b>No History Yet</b>Your equity curve starts with your first trade.</div>';
      geo = null;
      header();
      return;
    }
    const W = Math.max(240, plot.clientWidth || 340);
    const H = 150;
    const g = curve(view, W, H);
    geo = { ...g, W, H };
    const up = view[view.length - 1][1] >= view[0][1];
    plot.className = 't2-plot ' + (up ? 'up' : 'dn');
    plot.innerHTML = '<svg width="100%" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="img" aria-label="Equity from ' + usd(view[0][1]) + ' to ' + usd(view[view.length - 1][1]) + '">'
      + '<defs><linearGradient id="t2eqg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".28"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>'
      + [0.25, 0.5, 0.75].map((f) => '<line class="t2-grid" x1="0" x2="' + W + '" y1="' + H * f + '" y2="' + H * f + '"/>').join('')
      + '<line class="t2-base" x1="0" x2="' + W + '" y1="' + g.Y(view[0][1]) + '" y2="' + g.Y(view[0][1]) + '"/>'
      + '<path d="' + g.area + '" fill="url(#t2eqg)"/><path class="t2-line" d="' + g.line + '"/><line class="t2-cross" y1="0" y2="' + H + '" hidden/></svg>'
      + '<span class="t2-dot"></span><span class="t2-hi num">' + usd(g.hi, { d: 0 }) + '</span><span class="t2-lo num">' + usd(g.lo, { d: 0 }) + '</span>';
    dot(view[view.length - 1]);
    header();
  }

  function dot(p) {
    const d = plot.querySelector('.t2-dot');
    if (!d || !geo) return;
    d.style.left = (geo.X(p[0]) / geo.W * 100) + '%';
    d.style.top = geo.Y(p[1]) + 'px';
  }

  /* drag along the curve to read a value; up and down still scroll the page */
  function scrub(e) {
    if (!geo) return;
    const r = plot.getBoundingClientRect();
    const t = view[0][0] + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (view[view.length - 1][0] - view[0][0]);
    const p = view.reduce((b, x) => (Math.abs(x[0] - t) < Math.abs(b[0] - t) ? x : b), view[0]);
    const line = plot.querySelector('.t2-cross');
    line.removeAttribute('hidden');
    line.setAttribute('x1', geo.X(p[0]));
    line.setAttribute('x2', geo.X(p[0]));
    dot(p);
    header(p);
    scrubbing = true;
  }
  let scrubbing = false;
  function release() {
    if (!geo || !scrubbing) return;
    scrubbing = false;
    plot.querySelector('.t2-cross').setAttribute('hidden', '');
    dot(view[view.length - 1]);
    header();
  }

  function cards() {
    const a = ctx.account();
    const r = a.rules;
    const used = a.equity > 0 ? Math.min(1, (a.marginUsed + a.orderMargin) / a.equity) : 0;
    el.querySelector('[data-tiles]').innerHTML = '<div><span>Balance</span><b class="num">' + usd(a.balance) + '</b></div><div><span>Available</span><b class="num">' + usd(a.available) + '</b></div>'
      + '<div><span>Today\u2019s PnL</span><b class="num ' + tone(a.todayPnl) + '">' + usd(a.todayPnl, { sign: true }) + '</b></div>'
      + '<div><span>Margin Usage</span><b class="num">' + pct(used, { sign: false, d: 1 }) + '</b><i class="t2-meter"><i style="width:' + (used * 100).toFixed(1) + '%"></i></i></div>';
    const g = el.querySelector('[data-gauges]');
    g.hidden = !r;
    if (r) {
      const d = r.dailyLoss.used / r.dailyLoss.limit;
      const m = r.maxLoss.used / r.maxLoss.limit;
      const k = (n) => usd(n, { d: 0 });
      g.innerHTML = '<h2>Rules</h2><div class="t2-gs">' + gauge('Daily Loss', d, k(r.dailyLoss.used), k(r.dailyLoss.limit), lossTone(d), 'Equity floor ' + usd(r.dailyLoss.floor))
        + gauge('Max Loss', m, k(r.maxLoss.used), k(r.maxLoss.limit), lossTone(m), 'Equity floor ' + usd(r.maxLoss.floor))
        + (r.profitTarget ? gauge('Target', r.profitTarget.progress / r.profitTarget.target, k(Math.max(0, r.profitTarget.progress)), k(r.profitTarget.target), 'sk', 'Profit target') : '') + '</div>';
    }
    const box = el.querySelector('[data-days]');
    const byDay = new Map();
    for (const [t, v] of data) byDay.set(Math.floor(t / DAY), v);
    const vals = [...byDay.values()];
    const days = vals.slice(1).map((v, i) => v - vals[i]).slice(-14);
    box.hidden = days.length < 2 || !days.some((v) => Math.abs(v) >= 1);
    if (!box.hidden) {
      const max = Math.max(...days.map(Math.abs));
      box.innerHTML = '<h2>Daily PnL <span class="mu">Last ' + days.length + ' Days</span></h2><div class="t2-bars" role="img" aria-label="' + days.filter((v) => v > 0).length + ' winning days out of ' + days.length + '">'
        + days.map((v) => '<i class="' + (v >= 0 ? 'up' : 'dn') + '" style="--h:' + Math.max(3, Math.abs(v) / max * 100).toFixed(0) + '%" title="' + usd(v, { sign: true }) + '"><b></b></i>').join('') + '</div>'
        + '<div class="t2-barsum"><span>Best <b class="num up">' + usd(Math.max(0, ...days), { sign: true, d: 0 }) + '</b></span><span>Worst <b class="num dn">' + usd(Math.min(0, ...days), { sign: true, d: 0 }) + '</b></span></div>';
    }
  }

  async function load() {
    const a = ctx.account();
    el.hidden = !a;
    if (!a) return;
    const id = a.id;
    let next = [];
    if (sampled) next = sample(a, ctx.now());
    else if (hasCurve) { try { next = await ctx.engine.getEquityHistory({ accountId: id, range: 'All' }); } catch (e) { next = []; } }
    if (dead || ctx.store.get().accountId !== id) return;
    data = next;
    draw();
    cards();
    header();
  }

  /* live updates: figures follow every change; the curve is redrawn when the value has moved by a few dollars */
  function tick() {
    const a = ctx.account();
    if (!a) return;
    const k = a.id + ':' + a.status + ':' + Math.round(a.equity / 5) + ':' + Math.round(a.marginUsed);
    if (k === key || scrubbing) return;
    key = k;
    load();
  }

  tick();
  const offs = [
    ctx.store.watch(['accounts', 'accountId'], tick),
    on(el, 'click', '[data-range]', (e, b) => {
      range = b.dataset.range;
      el.querySelectorAll('[data-range]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      draw();
    })
  ];
  if (plot) {
    plot.addEventListener('pointerdown', scrub);
    plot.addEventListener('pointermove', (e) => { if (scrubbing || e.pointerType === 'mouse') scrub(e); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => plot.addEventListener(t, release));
  }
  return () => { dead = true; offs.forEach((f) => f()); };
}
