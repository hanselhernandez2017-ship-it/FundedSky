/* AREA: chart (spec §5, §10.2 chart tab, §10.8 landscape; Direction A "Hairline Terminal", polish §4). TradingView
   Lightweight Charts 5.3 (Apache-2.0, window.LightweightCharts, vendored in web/vendor/lightweight-charts and inlined by
   the single-file build). The attribution logo stays on (attributionLogo: true).
   The live product will run the TradingView Advanced Charts / Trading Platform library instead (owner, Dec 26; see
   web/trade2/TRADINGVIEW.md). Until then this chart LOOKS like it: a 40px top toolbar, a 44px left drawing bar with tool
   groups, a one-line legend, tags on the price scale, and no indicators until the trader adds them.

   Files: index.js (this: mount, toolbar, legend, states, keyboard, screenshot, fullscreen, landscape), calc.js (timeframes,
   aggregation, Heikin Ashi, indicator maths), indicators.js (series and panes), drawings.js (drawing tools, one series
   primitive), overlay.js (order / position lines, alert lines and their drag, countdown, fill markers), ui.js (icons, prefs,
   popover), quick.js (on-chart Buy / Sell, the right-click / long-press price menu), trade.js (one-click, confirm, sending).

   Touch rules (iPhone Safari first): the chart box has touch-action: pan-y, so a vertical swipe always scrolls the page
   natively and never fights the chart; a horizontal drag pans the chart; pinch zooms; a long press (Lightweight Charts'
   own tracking mode, ends when the finger lifts) shows the crosshair and the legend follows the finger; double tap resets
   the view. In fullscreen and landscape the page cannot scroll, so the chart takes every direction (touch-action: none).
   Landscape (spec §10.8) belongs to the shell (shell/land.js): it fixes this panel over the screen, adds the symbol, Exit and
   Buy / Sell, and pads our toolbar (the slot's first child). The chart's rotate button only sets store.landscape, and the
   chart follows the shell's .t2-land class to change its toolbar and touch rules. Timeframe digits + Enter are the shell's.
   "Show Order Lines" is the shared store setting prefs.orderLines (shell Account tab and the chart settings both change it).
   Order-line labels and drawing gestures cancel their own touches, so dragging them never scrolls the page. */

import { pairName } from '../core/format.js';
import { coinIcon } from '../core/coins.js';
import { on, esc, setText } from '../core/dom.js';
import { themeColors } from '../core/theme.js';
import { inFrame } from '../core/env.js';
import * as calc from './calc.js';
import { CI, loadPrefs, savePrefs, loadDrawings, saveDrawings, setOwner, openPop, closePop, menuRows, alpha, DEFAULT_PREFS, ownColor } from './ui.js';
import { createIndicators } from './indicators.js';
import { DEFS, ORDER, SOURCES, MAX_PANES, MAX_INDICATORS, newIndicator, cleanList, isHex, plotColor, label as indLabel } from './ind/registry.js';
import { createAux } from './feed.js';
import { createBreaks } from './breaks.js';
import { mountArea } from './multi.js';
import { createDrawings, TOOLS } from './drawings.js';
import { createOverlay } from './overlay.js';
import { createScale } from './scale.js';
import { createQuick } from './quick.js';
import { RANGES, footHtml, clockText, crossTime, tickLabel, daily, gotoHtml, dateSec, tfFor, zoneName } from './foot.js';

const TYPES = [['candles', 'Candles', CI.candles], ['bars', 'Bars', CI.bars], ['line', 'Line', CI.line], ['area', 'Area', CI.area], ['ha', 'Heikin Ashi', CI.ha]];
const pad = (n) => String(n).padStart(2, '0');
const SANS = '"Mona Sans", system-ui, -apple-system, "Segoe UI", sans-serif';
/* Drawing bar groups, TradingView style: [group, tools]. Groups with several tools show a corner triangle and a flyout. */
const GROUPS = [['cursor', ['cursor']], ['lines', ['trend', 'ray', 'arrow', 'hline', 'channel']], ['fib', ['fib', 'fibext']], ['shapes', ['rect', 'brush']], ['text', ['text']], ['position', ['long', 'short']], ['measure', ['measure', 'prange', 'avwap']]];
const GROUP_NAME = { lines: 'Line Tools', cursor: 'Cursors', fib: 'Fibonacci Tools', shapes: 'Shape Tools', position: 'Position Tools', measure: 'Measure Tools' };

function isDark(t) {
  return t.bg === '#08080A';
}

/* "5", "60", "1D": the interval as the legend writes it */
function tfCode(tf) {
  const d = calc.TFS[tf];
  return d.sec < 86400 ? String(d.sec / 60) : d.label;
}

function timeOptions(tf, zone, fmtPrice) {
  return {
    timeScale: { tickMarkFormatter: (time, type) => tickLabel(time, type, tf, zone) },
    localization: { locale: 'en-US', priceFormatter: fmtPrice, percentageFormatter: (v) => (v > 0 ? '+' : v < 0 ? '\u2212' : '') + Math.abs(v).toFixed(2) + '%', timeFormatter: (time) => crossTime(time, tf, zone) }
  };
}

function chartOptions(t, tf, fmtPrice, zone) {
  const x = timeOptions(tf, zone, fmtPrice);
  return {
    autoSize: true,
    layout: { background: { type: 'solid', color: t.sf }, textColor: alpha(t.t2, 0.86), fontFamily: SANS, fontSize: 12, attributionLogo: true, panes: { separatorColor: t.ln2, separatorHoverColor: alpha(t.sky, 0.25), enableResize: true } },
    grid: { vertLines: { color: t.ln2 }, horzLines: { color: t.ln2 } },
    crosshair: { mode: 0, vertLine: { color: alpha(t.mu, 0.6), width: 1, style: 2, labelBackgroundColor: isDark(t) ? t.ln : t.t2 }, horzLine: { color: alpha(t.mu, 0.6), width: 1, style: 2, labelBackgroundColor: isDark(t) ? t.ln : t.t2 } },
    rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.1 }, entireTextOnly: true, minimumWidth: 72 },
    timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 8, barSpacing: 7, minBarSpacing: 0.5, ...x.timeScale },
    trackingMode: { exitMode: 0 },
    localization: x.localization
  };
}

function mainOptions(type, t, m) {
  const pf = { type: 'price', precision: m.priceDecimals, minMove: m.tick };
  const common = { priceFormat: pf, priceLineStyle: 1, lastValueVisible: false };
  if (type === 'line') return { ...common, color: t.skytx, lineWidth: 2, priceLineColor: t.skytx, crosshairMarkerRadius: 4, crosshairMarkerBorderColor: t.sf };
  if (type === 'area') return { ...common, lineColor: t.skytx, topColor: alpha(t.sky, isDark(t) ? 0.28 : 0.18), bottomColor: alpha(t.sky, 0), lineWidth: 2, priceLineColor: t.skytx, crosshairMarkerRadius: 4, crosshairMarkerBorderColor: t.sf };
  if (type === 'bars') return { ...common, upColor: t.ok, downColor: t.no, thinBars: false };
  return { ...common, upColor: t.ok, downColor: t.no, wickUpColor: t.ok, wickDownColor: t.no, borderVisible: false };
}

/* opts.multi (multi.js): { layout(), setLayout(n), sync(), setSync(v) } for the main chart of a multi-chart layout.
   opts.cell: an extra chart: { id, pickMarket(anchor), promote() }. It has no order buttons and its order lines are read
   only; its ctx reads its own market and timeframe. opts.bus: crosshair sync between charts. */
function mountChart(el, ctx, opts) {
  const LWC = window.LightweightCharts;
  const phoneVariant = opts.variant === 'phone';
  const cell = opts.cell || null;
  const cellId = cell ? cell.id : '';
  el.classList.add('ch');
  el.tabIndex = -1;
  if (opts.variant === 'phone') el.dataset.tour = 'chart';
  if (!LWC) {
    el.innerHTML = '<div class="ch-state"><b>Chart Library Not Loaded</b></div>';
    return () => {};
  }
  const served = (ctx.engine.capabilities && ctx.engine.capabilities.timeframes) || calc.TF_MAIN;
  setOwner(ctx.store.get().session);
  let prefs = loadPrefs(cellId);
  let t = themeColors();
  const st = { mode: phoneVariant ? 'phone' : 'desktop', land: false, max: false, strip: false, fit: 0, group: {} };
  /* the preview link opens in a sandboxed frame that blocks downloads, so the camera button hides there */
  const framed = inFrame;
  let tf = calc.TFS[ctx.store.get().tf] ? ctx.store.get().tf : '15m';
  let base = [];
  let bars = [];
  let ha = [];
  let gen = 0;
  let loading = false;
  let olderBusy = false;
  let noOlder = false;
  let unsubCandles = () => {};
  let unsubAcc = () => {};
  let unsubTicker = () => {};
  let unsubEvents = () => {};
  let ticker = null;
  let lastTickAt = Date.now();
  let markLine = null;
  let wm = null;
  let hoverIdx = null;
  let pkey = '';
  const undo = [];
  const redo = [];

  el.innerHTML = '<div class="ch-bar" role="toolbar" aria-label="Chart tools"></div>'
    + '<div class="ch-body"><div class="ch-rail" role="toolbar" aria-label="Drawing tools" aria-orientation="vertical"></div>'
    + '<div class="ch-box"><div class="ch-legend" aria-live="off"></div><div class="ch-plegs"></div>'
    + '<div class="ch-strip" role="toolbar" aria-label="Drawing tools" hidden></div>'
    + '<div class="ch-paused" hidden></div><div class="ch-state" hidden></div></div></div><div class="ch-foot" role="toolbar" aria-label="Range And Scale">' + footHtml() + '</div>';
  const barEl = el.querySelector('.ch-bar');
  const rail = el.querySelector('.ch-rail');
  const box = el.querySelector('.ch-box');
  const legend = el.querySelector('.ch-legend');
  const plegs = el.querySelector('.ch-plegs');
  const strip = el.querySelector('.ch-strip');
  const stateEl = el.querySelector('.ch-state');
  const pausedEl = el.querySelector('.ch-paused');
  const foot = el.querySelector('.ch-foot');
  const clockEl = foot.querySelector('.ch-clock');

  const mkt = () => ctx.market();
  const fmtPrice = (v) => ctx.fmt.price(v, mkt());
  const chart = LWC.createChart(box, chartOptions(t, tf, fmtPrice, prefs.tz));
  let main = null;

  const scrollOpts = () => ({ mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: st.land || st.max });
  const scaleOpts = () => ({ pinch: true, axisPressedMouseMove: true, mouseWheel: true, axisDoubleClickReset: true });
  const restoreHandles = () => chart.applyOptions({ handleScroll: scrollOpts(), handleScale: scaleOpts() });
  restoreHandles();

  /* the indicator list for this market: its own when the trader asked for one, else the shared one */
  const indList = () => cleanList(prefs.own[mkt().id] || prefs.ind);
  function storeInd(list) {
    if (prefs.own[mkt().id]) prefs.own = { ...prefs.own, [mkt().id]: list };
    else prefs.ind = list;
    persist();
  }
  const candleColors = () => ({ up: isHex(prefs.colors.up) ? prefs.colors.up : t.ok, down: isHex(prefs.colors.down) ? prefs.colors.down : t.no });
  const aux = createAux({ engine: ctx.engine, onReady: () => { if (alive) { indicators.setBars(bars, true); paintLegendSoon(); } } });
  let alive = true;
  /* time of a logical index past the last bar (the Ichimoku cloud) */
  function timeAt(i) {
    let x = bars[bars.length - 1].time;
    for (let k = bars.length; k <= i; k++) x = calc.barEnd(x, tf);
    return x;
  }
  const indicators = createIndicators({ chart, LWC, tokens: () => { const c = candleColors(); return { ...t, ok: c.up, no: c.down }; }, fmtPrice: (v, m) => ctx.fmt.price(v, m || mkt()), timeAt, feed: () => aux.getAux(mkt().id, base, bars, indList()) });
  const breaks = createBreaks({ chart, getBars: () => bars, isOn: () => !!prefs.show.breaks, color: () => t.ln });
  const step = () => (calc.TFS[tf] || calc.TFS['15m']).sec;
  const drawings = createDrawings({
    chart, box, flags: { magnet: !!prefs.magnet }, onFlags: (f) => { prefs.magnet = f.magnet; persist(); },
    getBars: () => bars, getStep: step, getMarket: mkt, tokens: () => t, fmtPrice,
    snap: () => snap(), save: (list) => { saveDrawings(mkt().id, list); if (opts.bus) opts.bus.saved(syncApi, mkt().id); },
    restoreHandles, onTool: () => paintTools(), focusRoot: () => el.focus({ preventScroll: true })
  });
  const scale = createScale({ chart, tokens: () => t, fmtPrice, isPhone: () => st.mode === 'phone' && !st.land, tagBoxes: () => overlay.tagBoxes() });
  const overlay = createOverlay({
    ctx, chart, box, onTags: () => scale.refresh(),
    getMarket: mkt, getBars: () => bars, getTf: () => tf, tokens: () => t, isPhone: () => st.mode === 'phone' || st.land, readOnly: !!cell,
    legendRows: () => legendRows(),
    volume: () => { const v = indicators.volume(); if (!v) return null; const c = candleColors(); return { ...v, color: v.up ? c.up : c.down, text: compactVol(v.value) }; },
    axisText: (v) => axisText(v),
    show: () => ({ ...prefs.show, orders: (ctx.store.get().prefs || {}).orderLines !== false, trades: tradesOn() }), restoreHandles, glow: () => true,
    lastValue: () => { const b = bars[bars.length - 1]; return b ? b.close : null; },
    lastColor: () => { const b = bars[bars.length - 1]; if (!b || prefs.type === 'line' || prefs.type === 'area') return t.skytx; const hb = prefs.type === 'ha' ? ha[ha.length - 1] : b; const c = candleColors(); return hb && hb.close >= hb.open ? c.up : c.down; }
  });
  /* extra charts of a layout send no orders: no buttons, no price menu */
  const quick = cell ? { layout() {}, rect: () => null, marketChanged() {}, destroy() {} } : createQuick({
    ctx, el, box, legend, chart, getMarket: mkt, getSeries: () => main,
    show: () => prefs.show.qt !== false && box.clientWidth >= 380,
    mode: () => (st.mode === 'phone' && !st.land ? 'portrait' : 'wide'),
    drawingMode: () => drawings.tool() !== 'cursor' || drawings.busy(),
    overlayBusy: () => overlay.dragging()
  });

  /* ---------- prefs and undo ---------- */
  function persist() { savePrefs(prefs, cellId); }
  function stateNow() { return { ind: JSON.stringify([prefs.ind, prefs.own]), draw: JSON.stringify(drawings.list()) }; }
  function snap() {
    undo.push(stateNow());
    if (undo.length > 50) undo.shift();
    redo.length = 0;
    paintUndo();
  }
  function applyInd() {
    /* a shifted plot (the Ichimoku cloud) lengthens the time scale: keep the bars the trader is looking at */
    const range = chart.timeScale().getVisibleLogicalRange();
    indicators.setList(indList());
    indicators.setBars(bars, true);
    if (range && bars.length) chart.timeScale().setVisibleLogicalRange(range);
    scaleMode();
    buildLegend();
  }
  function restore(s) {
    [prefs.ind, prefs.own] = JSON.parse(s.ind);
    persist();
    const d = JSON.parse(s.draw);
    drawings.setList(d, true);
    saveDrawings(mkt().id, d);
    applyInd();
  }
  function doUndo() { if (!undo.length) return; redo.push(stateNow()); restore(undo.pop()); paintUndo(); }
  function doRedo() { if (!redo.length) return; undo.push(stateNow()); restore(redo.pop()); paintUndo(); }
  function paintUndo() {
    const u = barEl.querySelector('[data-act="undo"]');
    const r = barEl.querySelector('[data-act="redo"]');
    if (u) u.disabled = !undo.length;
    if (r) r.disabled = !redo.length;
  }

  /* ---------- toolbar (polish §4.1): 40px, timeframes | type | Indicators | undo redo ... settings, fullscreen, camera ----------
     When the bar is too narrow (1024-1279 desktops, landscape behind the rotate prompt, 320 phones), fitBar() steps through
     levels instead of scrolling: 1 Indicators shows only its icon, 2 the timeframe chips fold into one "15m" menu chip,
     3 undo and redo hide (Ctrl+Z still works). */
  const favTfs = () => (Array.isArray(prefs.favTfs) ? prefs.favTfs : []).filter((k) => calc.TFS[k]);
  /* with no starred timeframes the bar shows only the current one, which opens the list */
  function tfBar() {
    if (!favTfs().length) return tfMenuChip(' solo');
    return '<span class="ch-tfs">' + tfChips() + '</span>' + ib('more-tf', CI.chev, 'More Timeframes', ' data-more aria-haspopup="menu"') + tfMenuChip();
  }
  /* the favourites row, in time order; a timeframe that is not a favourite shows next to them while it is selected */
  function tfChips() {
    const fav = favTfs();
    return Object.keys(calc.TFS).filter((k) => fav.includes(k) || k === tf).map((k) => '<button class="ch-tf" data-tf="' + k + '" aria-pressed="' + (k === tf) + '" title="' + calc.TFS[k].word + '">' + calc.TFS[k].label + '</button>').join('');
  }
  function ib(act, icon, label, extra = '') {
    return '<button class="ch-ib" data-act="' + act + '" aria-label="' + label + '" title="' + label + '"' + extra + '>' + icon + '</button>';
  }
  function typeIcon() { return (TYPES.find((x) => x[0] === prefs.type) || TYPES[0])[2]; }
  function tfMenuChip(cls = '') {
    return '<button class="ch-tfdd' + cls + '" data-act="tf-menu" aria-haspopup="menu" aria-label="Timeframe: ' + calc.TFS[tf].word + '" title="Timeframe">' + calc.TFS[tf].label + CI.chev + '</button>';
  }
  function indBtn() {
    return '<button class="ch-tbtn" data-act="ind" aria-label="Indicators" title="Indicators (/)" aria-haspopup="dialog">' + CI.fx + '<span>Indicators</span></button>';
  }
  function renderBar() {
    let html;
    if (cell) {
      const m = mkt();
      html = '<button class="ch-mkt" data-act="cell-mkt" aria-haspopup="dialog" aria-label="Change market, now ' + esc(pairName(m.id)) + '" title="Change Market">' + coinIcon(m, 16) + '<b>' + esc(pairName(m.id)) + '</b>' + CI.chev + '</button>'
        + tfMenuChip() + ib('type', typeIcon(), 'Chart Type', ' aria-haspopup="menu"') + indBtn() + '<span class="ch-sp"></span>'
        + ib('promote', CI.openin, 'Trade This Market (Open In Main Chart)') + ib('settings', CI.gear, 'Chart Settings', ' aria-haspopup="dialog"');
    } else if (st.mode === 'phone' && !st.land) {
      html = tfMenuChip() + ib('type', typeIcon(), 'Chart Type', ' aria-haspopup="menu"') + indBtn() + '<span class="ch-sp"></span>'
        + ib('strip', CI.pencil, 'Drawing Tools', ' aria-pressed="' + st.strip + '"') + ib('land', CI.rotate, 'Landscape Chart');
    } else if (st.land) {
      html = tfBar()
        + '<span class="ch-div"></span>' + ib('type', typeIcon(), 'Chart Type', ' aria-haspopup="menu"') + '<span class="ch-div"></span>' + indBtn()
        + '<span class="ch-sp"></span>' + ib('strip', CI.pencil, 'Drawing Tools', ' aria-pressed="' + st.strip + '"');
    } else {
      html = tfBar()
        + '<span class="ch-div"></span>' + ib('type', typeIcon(), 'Chart Type', ' aria-haspopup="menu"')
        + '<span class="ch-div"></span>' + indBtn() + (opts.multi ? ib('layout', CI.layout, 'Chart Layout', ' aria-haspopup="menu"') : '')
        + '<span class="ch-div ch-ur"></span>' + ib('undo', CI.undo, 'Undo (Ctrl+Z)', ' data-ur') + ib('redo', CI.redo, 'Redo (Ctrl+Shift+Z)', ' data-ur')
        + '<span class="ch-sp"></span>' + ib('settings', CI.gear, 'Chart Settings', ' aria-haspopup="dialog"') + ib('full', st.max ? CI.unfull : CI.full, st.max ? 'Exit Fullscreen (Esc)' : 'Fullscreen')
        + (framed ? '' : ib('shot', CI.cam, 'Save Chart Image'));
    }
    barEl.innerHTML = html;
    paintUndo();
    fitBar();
  }
  function fitBar() {
    for (let lv = 0; lv <= 3; lv++) {
      barEl.dataset.fit = String(lv);
      if (barEl.scrollWidth <= barEl.clientWidth) break;
    }
  }
  const barObs = window.ResizeObserver ? new ResizeObserver(() => { fitBar(); fitLegend(); }) : null;
  if (barObs) barObs.observe(barEl);
  function liveWord(c) {
    const s = c ? c.state : 'connecting';
    return s === 'live' ? 'Live' : s === 'reconnecting' ? 'Reconnecting' : s === 'paused' ? 'Paused' : s === 'down' ? 'Offline' : 'Connecting';
  }

  /* Drawing bar (desktop, 44px) and the phone strip. The bar shows one button per group (the group's last-used tool);
     groups with several tools have a corner triangle and a flyout opener on their right edge. */
  function toolIcon(k) {
    if (k === 'cursor') return prefs.cursor === 'dot' ? CI.dot : prefs.cursor === 'arrow' ? CI.cursor : CI.cross;
    const x = TOOLS.find((q) => q[0] === k);
    return CI[x[2]];
  }
  function toolName(k) {
    const x = TOOLS.find((q) => q[0] === k);
    return x[1] + (x[3] ? ' (' + x[3] + ')' : '');
  }
  function renderRail() {
    const f = drawings.flags();
    const tool = drawings.tool();
    const rb = (k, extra = '') => '<button class="ch-rb" data-tool="' + k + '" aria-pressed="' + (tool === k) + '" aria-label="' + TOOLS.find((q) => q[0] === k)[1] + '" title="' + toolName(k) + '"' + extra + '>' + toolIcon(k) + '</button>';
    const groups = GROUPS.map(([g, list]) => {
      const k = list.includes(st.group[g]) ? st.group[g] : list[0];
      const multi = list.length > 1 || g === 'cursor';
      return '<div class="ch-rg' + (multi ? ' multi' : '') + '" data-group="' + g + '">' + rb(k) + (multi ? '<button class="ch-rfly" data-fly="' + g + '" aria-haspopup="menu" aria-label="More ' + (GROUP_NAME[g] || 'Tools') + '" title="More ' + (GROUP_NAME[g] || 'Tools') + '"></button>' : '') + '</div>';
    }).join('');
    const flags = '<span class="ch-rdiv"></span>'
      + '<button class="ch-rb" data-flag="magnet" aria-pressed="' + f.magnet + '" aria-label="Magnet" title="Magnet: Snap To Candle Prices">' + CI.magnet + '</button>'
      + '<button class="ch-rb" data-flag="lockAll" aria-pressed="' + f.lockAll + '" aria-label="Lock Drawings" title="Lock Drawings">' + (f.lockAll ? CI.lock : CI.unlock) + '</button>'
      + '<button class="ch-rb" data-flag="hidden" aria-pressed="' + f.hidden + '" aria-label="Hide Drawings" title="Hide Drawings">' + (f.hidden ? CI.eyeoff : CI.eye) + '</button>'
      + '<button class="ch-rb" data-act="draw-clear" aria-label="Remove All Drawings" title="Remove All Drawings">' + CI.trash + '</button>';
    rail.innerHTML = groups + flags;
    strip.innerHTML = TOOLS.map((x) => rb(x[0])).join('') + flags + '<button class="ch-rb" data-act="strip" aria-label="Close Drawing Tools" title="Close">' + CI.close + '</button>';
  }
  function paintTools() {
    const tool = drawings.tool();
    for (const [g, list] of GROUPS) {
      if (list.includes(tool) && st.group[g] !== tool) { st.group[g] = tool; renderRail(); break; }
    }
    el.querySelectorAll('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
    box.classList.toggle('drawing', tool !== 'cursor');
  }
  function flyMenu(anchor, g) {
    if (g === 'cursor') { cursorMenu(anchor); return; }
    const list = GROUPS.find((x) => x[0] === g)[1];
    const items = list.map((k) => { const x = TOOLS.find((q) => q[0] === k); return [k, x[1], CI[x[2]], x[3]]; });
    const p = openPop(el, anchor, '<div class="ch-menu" role="menu" aria-label="' + (GROUP_NAME[g] || 'Tools') + '">' + menuRows(items, drawings.tool()) + '</div>', { cls: 'menu', side: 'right', label: GROUP_NAME[g] || 'Tools' });
    p.el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (!b) return;
      closePop();
      st.group[g] = b.dataset.v;
      drawings.setTool(b.dataset.v);
      renderRail();
      paintTools();
    });
  }

  /* ---------- legend (polish §4.1): "BTC-USD · 15m" + live dot + O H L C and change; phone shows O and C.
     Indicator rows only when the trader added indicators. A text halo in the surface colour keeps candles from cutting
     through it; its right edge stops before the price scale (--psw, set by the rAF loop). ---------- */
  function buildLegend() {
    const m = mkt();
    const ph = st.mode === 'phone' && !st.land;
    const vals = indicators.values(0, m, compactVol);
    const main0 = vals.filter((v) => v.pane === 0).sort((a, b) => (b.ind.type === 'vol') - (a.ind.type === 'vol'));
    const name = (v) => (v.ind.type === 'vol' ? 'Volume' : indLabel(v.ind));
    const row = (v) => '<div class="ch-lr' + (v.ind.hidden ? ' off' : '') + '" data-ind="' + esc(v.ind.id) + '"><span class="ch-ln">' + esc(name(v)) + '</span><span class="ch-lv" data-v></span>'
      + (ph ? '' : '<span class="ch-lc"><button data-li="eye" aria-label="' + (v.ind.hidden ? 'Show ' : 'Hide ') + esc(name(v)) + '" title="' + (v.ind.hidden ? 'Show' : 'Hide') + '">' + (v.ind.hidden ? CI.eyeoff : CI.eye) + '</button><button data-li="gear" aria-label="Settings For ' + esc(name(v)) + '" title="Settings">' + CI.gear + '</button><button data-li="x" aria-label="Remove ' + esc(name(v)) + '" title="Remove">' + CI.close + '</button></span>') + '</div>';
    const more = main0.length > 4 && !legend.dataset.open ? main0.length - 3 : 0;
    const shownRows = more ? main0.slice(0, 3) : main0;
    const conn = ctx.store.get().conn;
    const fold = !!prefs.fold;
    legend.innerHTML = '<div class="ch-l1"><span class="ch-lsym">' + esc(pairName(m.id)) + ' \u00b7 ' + tfCode(tf) + '<span class="ch-venue"> \u00b7 SkyX</span></span>'
      + '<i class="ch-ldot" data-live data-state="' + esc(conn ? conn.state : 'connecting') + '" title="' + liveWord(conn) + '"></i><span data-ohlc></span></div>'
      + (main0.length && !fold ? '<div class="ch-lrows' + (ph ? ' inline' : '') + '">' + shownRows.map(row).join('') + (more ? '<button class="ch-lmore" data-li="more">\u25be ' + more + ' More</button>' : '') + '</div>' : '')
      + (main0.length ? '<button class="ch-fold" data-li="fold" aria-expanded="' + !fold + '" aria-label="' + (fold ? 'Show' : 'Hide') + ' Indicator Legend" title="' + (fold ? 'Show' : 'Hide') + ' Indicator Legend">' + CI.fold + '</button>' : '');
    pkey = '';
    plegs.innerHTML = vals.filter((v) => v.pane > 0).map((v) => '<div class="ch-pleg" data-pane="' + v.pane + '">' + row(v) + '</div>').join('');
    rowsCache = null;
    paintLegend();
    fitPanes();
  }
  function paintLegend() {
    const m = mkt();
    const n = bars.length;
    const i = hoverIdx != null && hoverIdx >= 0 && hoverIdx < n ? hoverIdx : n - 1;
    const b = prefs.type === 'ha' ? ha[i] : bars[i];
    const ohlc = legend.querySelector('[data-ohlc]');
    const ph = st.mode === 'phone' && !st.land;
    if (ohlc) {
      if (!b || loading && !n) ohlc.innerHTML = ph ? 'O <i>\u2026</i> C <i>\u2026</i>' : 'O <i>\u2026</i> H <i>\u2026</i> L <i>\u2026</i> C <i>\u2026</i>';
      else {
        const prev = i > 0 ? (prefs.type === 'ha' ? ha[i - 1] : bars[i - 1]) : null;
        const ref = prev ? prev.close : b.open;
        const ch = b.close - ref;
        const pct = ref ? ch / ref : 0;
        const cls = b.close >= b.open ? 'up' : 'dn';
        const f = (v) => ctx.fmt.price(v, m);
        const v = (k, x) => '<span class="ch-k">' + k + '</span><i class="' + cls + '">' + f(x) + '</i>';
        const html = ph ? '<span class="ch-o">' + v('O', b.open) + '</span>' + v('C', b.close)
          : '<span class="ch-o">' + v('O', b.open) + '</span><span class="ch-hl">' + v('H', b.high) + v('L', b.low) + '</span>' + v('C', b.close) + '<i class="' + cls + ' ch-chg">' + (ch >= 0 ? '+' : '\u2212') + f(Math.abs(ch)) + ' (' + ctx.fmt.pct(pct) + ')</i>';
        if (ohlc.innerHTML !== html) {
          ohlc.innerHTML = html;
          fitLegend();
        }
      }
    }
    const vals = indicators.values(i, m, compactVol);
    for (const x of vals) {
      el.querySelectorAll('[data-ind="' + x.ind.id + '"] [data-v]').forEach((y) => {
        const html = x.items.map((it) => '<i style="color:' + it.color + '">' + esc(it.text) + '</i>').join(' ');
        if (y.innerHTML !== html) y.innerHTML = html;
      });
    }
  }
  /* Phone: room for the sub-panes comes from a taller chart, and the candles start under the legend rows. */
  let fitted = false;
  function fitPanes() {
    const ph = st.mode === 'phone' && !st.land;
    const subs = ph ? Math.min(MAX_PANES, indList().filter((x) => DEFS[x.type].pane).length) : 0;
    const panel = el.closest('.t2-ppanel');
    if (panel) panel.style.setProperty('--ch-subs', String(subs));
    requestAnimationFrame(() => {
      if (st.mode !== 'phone' || st.land) { fitted = false; return; }
      const h = chart.panes()[0] && chart.panes()[0].getHeight();
      if (!h) return;
      const many = indList().some((x) => x.type !== 'vol' && !DEFS[x.type].pane);
      if (!many && !fitted) return;
      fitted = many;
      const top = many ? Math.max(0.1, Math.min(0.35, (legend.offsetTop + legend.offsetHeight + 8) / h)) : 0.1;
      chart.priceScale('right').applyOptions({ scaleMargins: { top, bottom: 0.1 } });
    });
  }
  /* Narrow charts (320 phones, 1024 desktops): before the line would be cut, drop High / Low and the change (t1), then
     Open (t2), so Close never hides under the price scale. Runs when values change and on resize. */
  function fitLegend() {
    const l1 = legend.firstChild;
    if (!l1 || !l1.classList) return;
    l1.classList.remove('t0', 't1', 't2');
    if (l1.scrollWidth > l1.clientWidth + 1) l1.classList.add('t0');
    if (l1.scrollWidth > l1.clientWidth + 1) l1.classList.add('t1');
    if (l1.scrollWidth > l1.clientWidth + 1) l1.classList.add('t2');
  }
  /* Boxes order labels must stay clear of (relative to the chart box): legend rows, the quick trade block, the paused pill
     and, in landscape, the shell's floating meter and Buy / Sell. Cached for 300ms. */
  let rowsCache = null;
  let rowsAt = 0;
  function legendRows() {
    const now = performance.now();
    if (rowsCache && now - rowsAt < 300) return rowsCache;
    const top = box.getBoundingClientRect();
    const rel = (r, right) => ({ top: r.top - top.top, bottom: r.bottom - top.top, left: r.left - top.left, right: right - top.left });
    const land = el.classList.contains('ch-land') ? [...document.querySelectorAll('.t2-landact>*')] : [];
    rowsCache = [...legend.querySelectorAll('.ch-l1,.ch-lr,.ch-lmore,.ch-fold'), ...(pausedEl.hidden ? [] : [pausedEl]), ...land].map((x) => {
      const r = x.getBoundingClientRect();
      /* the first line is a full-width block: it ends where its text ends */
      const end = x.classList.contains('ch-l1') && x.lastElementChild ? Math.min(r.right, x.lastElementChild.getBoundingClientRect().right) : r.right;
      return r.width && r.height ? rel(r, end) : null;
    }).filter(Boolean);
    const q = quick.rect();
    if (q) rowsCache.push(q);
    rowsAt = now;
    return rowsCache;
  }
  function compactVol(v) {
    if (v == null) return '\u2013';
    const a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (a >= 1e4) return (v / 1e3).toFixed(2) + 'K';
    return v.toFixed(2);
  }
  let legendRaf = 0;
  function paintLegendSoon() { if (!legendRaf) legendRaf = requestAnimationFrame(() => { legendRaf = 0; paintLegend(); }); }

  /* ---------- main series ---------- */
  function mainData() {
    if (prefs.type === 'line' || prefs.type === 'area') return bars.map((b) => ({ time: b.time, value: b.close }));
    if (prefs.type === 'ha') return ha;
    return bars;
  }
  function seriesOptions() {
    const c = candleColors();
    return { ...mainOptions(prefs.type, { ...t, ok: c.up, no: c.down }, mkt()), priceLineVisible: prefs.show.price !== false };
  }
  function makeMain() {
    if (main) { drawings.attach(null); chart.removeSeries(main); }
    const def = prefs.type === 'line' ? LWC.LineSeries : prefs.type === 'area' ? LWC.AreaSeries : prefs.type === 'bars' ? LWC.BarSeries : LWC.CandlestickSeries;
    main = chart.addSeries(def, seriesOptions(), 0);
    main.priceScale().applyOptions({ mode: prefs.scale === 'log' ? 1 : prefs.scale === 'pct' ? 2 : 0 });
    paintFoot();
    if (bars.length) main.setData(mainData());
    markLine = null;
    breaks.attach(main);
    drawings.attach(main);
    overlay.attach(main);
    scale.attach(main);
    scaleMode();
    paintMark();
    makeWatermark();
  }
  function makeWatermark() {
    if (wm) { try { wm.detach(); } catch (e) { /* ignore */ } wm = null; }
    if (!prefs.show.watermark || !LWC.createTextWatermark) return;
    const pane = chart.panes()[0];
    if (!pane) return;
    const ph = st.mode === 'phone' && !st.land;
    const c = alpha(t.tx, isDark(t) ? 0.045 : 0.06);
    wm = LWC.createTextWatermark(pane, { horzAlign: 'center', vertAlign: 'center', lines: [
      { text: pairName(mkt().id), color: c, fontSize: ph ? 34 : 56, fontStyle: '650', fontFamily: '"Mona Sans", system-ui, sans-serif' },
      { text: calc.TFS[tf].label, color: c, fontSize: ph ? 11 : 14, fontFamily: '"Mona Sans", system-ui, sans-serif' }
    ] });
  }
  /* Normal scale: our own tick labels and grid (scale.js) so tags can hide the labels under them. Log / Percent: the
     library's own. */
  function scaleMode() {
    if (!main) return;
    const own = prefs.scale === 'auto';
    chart.applyOptions({ grid: { vertLines: { visible: prefs.grid.v }, horzLines: { visible: !own && prefs.grid.h } } });
    scale.setGrid(prefs.grid.h);
    main.priceScale().applyOptions({ textColor: own ? 'rgba(0,0,0,0)' : alpha(t.t2, 0.86) });
    chart.panes().slice(1).forEach((p) => { try { p.priceScale('right').applyOptions({ textColor: alpha(t.t2, 0.86) }); } catch (e) { /* pane without a right scale */ } });
    scale.setOn(own);
  }
  function haStep(prev, b) {
    const c = (b.open + b.high + b.low + b.close) / 4;
    const o = prev ? (prev.open + prev.close) / 2 : (b.open + b.close) / 2;
    return { time: b.time, open: o, high: Math.max(b.high, o, c), low: Math.min(b.low, o, c), close: c, volume: b.volume };
  }
  function paintMark() {
    if (!main) return;
    if (!prefs.show.mark || !ticker) {
      if (markLine) { main.removePriceLine(markLine); markLine = null; }
      return;
    }
    const o = { price: ticker.mark, color: t.mu, lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: '' };
    if (!markLine) markLine = main.createPriceLine(o); else markLine.applyOptions({ price: ticker.mark });
  }

  /* ---------- data ---------- */
  function showState(html, cls = '') {
    stateEl.hidden = !html;
    stateEl.className = 'ch-state ' + cls;
    stateEl.innerHTML = html || '';
  }
  function skeleton(m) {
    let c = '';
    for (let i = 0; i < 28; i++) {
      const h = 18 + Math.round(Math.abs(Math.sin(i * 1.7) * 46) + (i % 5) * 6);
      const y = 30 + Math.round(Math.abs(Math.cos(i * 0.9) * 30));
      c += '<i style="height:' + h + 'px;margin-top:' + y + 'px"></i>';
    }
    return '<div class="ch-skel" aria-hidden="true">' + c + '</div><div class="ch-sk-msg"><span class="ch-brand"><img class="skx" src="/static/x-word-48.png?v=2" srcset="/static/x-word-48.png?v=2 1x, /static/x-word-72.png?v=2 2x, /static/x-word-96.png?v=2 3x" alt="SkyX"></span><span class="ch-sk-row"><span class="ch-spin" aria-hidden="true"></span><span>Loading ' + esc(pairName(m.id)) + ' \u00b7 ' + calc.TFS[tf].label + '</span></span></div>';
  }
  /* Default view by bar width, not a fixed count: about 6px per bar on a phone, 7px on desktop and in landscape. */
  function visibleBars() {
    const w = box.clientWidth || (st.mode === 'phone' ? 320 : 720);
    const sp = st.mode === 'phone' && !st.land ? 6 : 7;
    return Math.max(40, Math.min(220, Math.round((w - 64) / sp)));
  }

  async function load() {
    const m = mkt();
    const my = ++gen;
    tf = calc.TFS[ctx.store.get().tf] ? ctx.store.get().tf : '15m';
    unsubCandles();
    unsubCandles = () => {};
    loading = true;
    noOlder = false;
    applyTime();
    if (main) main.applyOptions(seriesOptions());
    renderBar();
    const hadBars = bars.length > 0;
    box.classList.toggle('dim', hadBars);
    if (hadBars) showState('<span class="ch-chipload"><span class="ch-spin" aria-hidden="true"></span>Loading ' + esc(pairName(m.id)) + ' \u00b7 ' + calc.TFS[tf].label + '</span>', 'soft');
    else showState(skeleton(m), 'skel');
    buildLegend();
    const src = calc.sourceOf(tf, served);
    let got;
    /* a busy or briefly unavailable feed (a 5xx or no connection: the server's market-data budget frees up within the minute) is
       asked again 1.5 s, 4 s and 8 s later while the loading state stays up; a refusal (4xx, e.code set) shows the error at once */
    for (let tries = 0; ; tries++) {
      try {
        got = await ctx.engine.getCandles({ market: m.id, tf: src.tf, limit: Math.min(1500, 500 * src.ratio) });
        break;
      } catch (e) {
        if (my !== gen) return;
        if (tries < 3 && !e.code) {
          await new Promise((r) => setTimeout(r, [1500, 4000, 8000][tries]));
          if (my !== gen) return;
          continue;
        }
        got = null;
        break;
      }
    }
    if (!got) {
      if (my !== gen) return;
      loading = false;
      box.classList.remove('dim');
      showState('<b>Chart Data Unavailable</b><span>We Couldn\u2019t Load Candles For ' + esc(pairName(m.id)) + '.</span><button class="btn sm" data-act="retry">Retry</button>', 'err');
      return;
    }
    if (my !== gen) return;
    loading = false;
    base = got.slice();
    build(src);
    main.setData(mainData());
    indicators.setBars(bars, true);
    makeWatermark();
    const n = bars.length;
    const k = visibleBars();
    chart.timeScale().applyOptions({ rightOffset: 8 });
    chart.timeScale().setVisibleLogicalRange({ from: n - k, to: n + 8 });
    main.priceScale().applyOptions({ autoScale: true });
    if (wanted && wanted.tf === tf) showRange();
    showState('');
    box.classList.remove('dim');
    box.classList.add('fadein');
    setTimeout(() => box.classList.remove('fadein'), 320);
    if (!n) showState('<b>No Candles Yet</b><span>' + esc(pairName(m.id)) + ' has no trading history on this timeframe.</span>', 'err');
    hoverIdx = null;
    paintLegend();
    drawings.refresh();
    overlay.sync();
    overlay.buildMarkers();
    lastTickAt = Date.now();
    unsubCandles = ctx.engine.subscribe('candles', { market: m.id, tf: src.tf }, (b) => {
      if (my !== gen) return;
      lastTickAt = Date.now();
      /* closed bars read again (an extra chart of a layout): merge them and redraw, keeping the view */
      if (b.history) {
        for (const x of b.history) calc.mergeBase(base, x);
        redraw(src);
        return;
      }
      calc.mergeBase(base, b);
      const r = calc.refreshTail(bars, base, tf, src.direct);
      const last = bars[bars.length - 1];
      if (prefs.type === 'ha') {
        const prev = r.added ? ha[ha.length - 1] : ha[ha.length - 2];
        const hb = haStep(prev, last);
        if (r.added) ha.push(hb); else ha[ha.length - 1] = hb;
        main.update(hb);
      } else if (prefs.type === 'line' || prefs.type === 'area') main.update({ time: last.time, value: last.close });
      else {
        main.update(last);
        if (r.added) ha.push(haStep(ha[ha.length - 1], last)); else ha[ha.length - 1] = haStep(ha[ha.length - 2], last);
      }
      indicators.setBars(bars, false);
      if (r.added) overlay.buildMarkers();
      if (hoverIdx == null) paintLegendSoon();
    });
  }

  function build(src) {
    bars = calc.aggregate(base, tf, src.direct);
    /* built from a cut-off history, the first bar can be only part of its period */
    if (!src.direct && base.length >= 450 && bars.length > 2 && base[0].time > calc.bucket(base[0].time, tf)) bars.shift();
    ha = calc.heikinAshi(bars);
  }
  function redraw(src) {
    build(src);
    main.setData(mainData());
    indicators.setBars(bars, true);
    overlay.buildMarkers();
    drawings.refresh();
    if (hoverIdx == null) paintLegendSoon();
  }

  let olderRun = null;
  function loadOlder() {
    if (olderBusy) return olderRun;
    if (noOlder || loading || !base.length) return null;
    olderRun = readOlder();
    return olderRun;
  }
  async function readOlder() {
    olderBusy = true;
    const my = gen;
    const m = mkt();
    const src = calc.sourceOf(tf, served);
    let older = [];
    try { older = await ctx.engine.getCandles({ market: m.id, tf: src.tf, limit: Math.min(1500, 300 * src.ratio), before: base[0].time }); } catch (e) { older = []; }
    olderBusy = false;
    if (my !== gen) return;
    if (!older.length) { noOlder = true; return; }
    const range = chart.timeScale().getVisibleLogicalRange();
    const n0 = bars.length;
    base = older.concat(base);
    build(src);
    const added = bars.length - n0;
    main.setData(mainData());
    indicators.setBars(bars, true);
    if (range) chart.timeScale().setVisibleLogicalRange({ from: range.from + added, to: range.to + added });
    overlay.buildMarkers();
    drawings.refresh();
  }

  function watchAccount() {
    unsubAcc();
    unsubEvents();
    unsubAcc = () => {};
    unsubEvents = () => {};
    overlay.reset();
    const s = ctx.store.get();
    if (!s.accountId || !s.session.signedIn) return;
    unsubAcc = ctx.engine.subscribe('account', { accountId: s.accountId }, (p) => overlay.setPayload(p));
    let q = null;
    unsubEvents = ctx.engine.subscribe('events', { accountId: s.accountId }, (ev) => {
      if (ev.type !== 'fill' && ev.type !== 'liquidation') return;
      if (ev.type === 'fill') overlay.addFill(ev.data);
      clearTimeout(q);
      q = setTimeout(() => overlay.loadFills(), 250);
    });
    overlay.loadFills();
  }

  function watchTicker() {
    unsubTicker();
    ticker = null;
    unsubTicker = ctx.engine.subscribe('ticker', { market: mkt().id }, (tk) => {
      ticker = tk;
      overlay.setTicker(tk);
      paintMark();
    });
  }

  function marketChanged() {
    undo.length = 0;
    redo.length = 0;
    paintUndo();
    closePop();
    bars = [];
    base = [];
    ha = [];
    if (main) main.setData([]);
    indicators.setList(indList());
    indicators.setBars([], true);
    drawings.setList(loadDrawings(mkt().id, mkt().aka));
    watchTicker();
    watchAccount();
    quick.marketChanged();
    load();
  }

  /* ---------- feed state ---------- */
  function paintConn() {
    const c = ctx.store.get().conn;
    const live = legend.querySelector('[data-live]');
    if (live) {
      live.dataset.state = c ? c.state : 'connecting';
      live.title = liveWord(c);
    }
    const bad = c && (c.state === 'reconnecting' || c.state === 'paused' || c.state === 'down');
    pausedEl.hidden = !bad;
    if (bad) {
      const ago = Math.max(0, Math.round((Date.now() - lastTickAt) / 1000));
      setText(pausedEl, (c.state === 'reconnecting' ? 'Reconnecting' : 'Prices Paused') + ' \u00b7 Last Update ' + (ago < 60 ? ago + 's' : Math.floor(ago / 60) + 'm') + ' Ago');
    }
  }
  const secTimer = setInterval(() => { paintConn(); paintClock(); }, 1000);

  /* ---------- menus ---------- */
  function setTf(k) {
    if (!calc.TFS[k]) return;
    closePop();
    if (k === ctx.store.get().tf) return;
    ctx.store.set({ tf: k });
  }
  function tfRows() {
    const fav = favTfs();
    return Object.keys(calc.TFS).map((k) => '<div class="ch-tfr"><button class="ch-mi" role="menuitemradio" data-v="' + k + '" aria-checked="' + (k === tf) + '"><span>' + calc.TFS[k].word + '</span><kbd>' + calc.TFS[k].label + '</kbd></button><button class="ch-star" data-star="' + k + '" aria-pressed="' + fav.includes(k) + '" aria-label="Favourite ' + calc.TFS[k].word + '" title="Show In Toolbar">' + CI.star + '</button></div>').join('');
  }
  function moreTf(anchor) {
    const p = openPop(el, anchor, '<div class="ch-menu ch-tfm" role="menu" aria-label="Timeframes">' + tfRows() + '</div>', { label: 'Timeframes', cls: 'menu tfm' });
    p.el.addEventListener('click', (e) => {
      const s = e.target.closest('[data-star]');
      if (s) {
        const k = s.dataset.star;
        const fav = favTfs();
        prefs.favTfs = fav.includes(k) ? fav.filter((x) => x !== k) : fav.concat(k);
        persist();
        s.setAttribute('aria-pressed', String(prefs.favTfs.includes(k)));
        renderBar();
        return;
      }
      const b = e.target.closest('[data-v]');
      if (b) setTf(b.dataset.v);
    });
  }
  function typeMenu(anchor) {
    const p = openPop(el, anchor, '<div class="ch-menu" role="menu" aria-label="Chart Type">' + menuRows(TYPES, prefs.type) + '</div>', { label: 'Chart Type', cls: 'menu' });
    p.el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (!b) return;
      closePop();
      setType(b.dataset.v);
    });
  }
  function setType(v) {
    if (v === prefs.type || !TYPES.some((x) => x[0] === v)) return;
    prefs.type = v;
    persist();
    makeMain();
    renderBar();
    paintLegend();
  }

  function setInd(list, withSnap = true) {
    if (withSnap) snap();
    storeInd(list);
    applyInd();
  }
  /* Adds another instance (Volume has one). Returns true when something was added. */
  function addInd(type) {
    const list = indList();
    const d = DEFS[type];
    if (d.single && list.some((x) => x.type === type)) { setInd(list.filter((x) => x.type !== type)); return false; }
    if (list.length >= MAX_INDICATORS) { ctx.toast({ title: 'At Most ' + MAX_INDICATORS + ' Indicators', body: 'Remove one to add another.', tone: 'wa' }); return false; }
    if (d.pane && list.filter((x) => DEFS[x.type].pane).length >= MAX_PANES) {
      ctx.toast({ title: 'At Most ' + MAX_PANES + ' Indicator Panes', body: 'Remove one of the lower indicators to add another.', tone: 'wa' });
      return false;
    }
    setInd(list.concat(d.single ? { ...newIndicator(type, list), id: type } : newIndicator(type, list)));
    return true;
  }
  function indRows(filter) {
    const list = indList();
    return ORDER.filter((k) => !filter || DEFS[k].name.toLowerCase().includes(filter) || DEFS[k].short.toLowerCase().includes(filter)).map((k) => {
      const n = list.filter((x) => x.type === k).length;
      return '<button class="ch-irow" data-type="' + k + '"><span>' + esc(DEFS[k].name) + '</span><em>' + (DEFS[k].pane ? 'New Pane' : 'Overlay') + '</em>' + (n ? '<b class="pill sk">' + (n > 1 ? n + ' On' : 'On') + '</b>' : '<b class="ch-add" aria-hidden="true">+</b>') + '</button>';
    }).join('') || '<p class="ch-none">No Indicators Match</p>';
  }
  /* a token or a hex colour as #RRGGBB, for the colour inputs */
  function hexOf(c) {
    if (c[0] === '#') return c;
    const v = c === 'sky' ? t.skytx : t[c];
    return /^#[0-9a-f]{6}$/i.test(v || '') ? v : '#7CC4FF';
  }
  function settingsForm(ind) {
    const d = DEFS[ind.type];
    const inputs = d.inputs.map(([k, name, def, min, max, stp]) => {
      const choices = min === 'source' ? SOURCES : Array.isArray(min) ? min : null;
      if (choices) return '<label class="ch-f"><span>' + name + '</span><select data-p="' + k + '">' + choices.map((c) => '<option value="' + c[0] + '"' + (ind[k] === c[0] ? ' selected' : '') + '>' + c[1] + '</option>').join('') + '</select></label>';
      if (typeof def === 'boolean') return '<label class="ch-f chk"><input type="checkbox" data-p="' + k + '"' + (ind[k] ? ' checked' : '') + '><span>' + name + '</span></label>';
      return '<label class="ch-f"><span>' + name + '</span><input type="number" inputmode="decimal" data-p="' + k + '" value="' + esc(ind[k]) + '" min="' + min + '" max="' + max + '" step="' + stp + '"></label>';
    }).join('');
    const colours = d.plots.filter((p) => !(d.volume && p[0] === 'v') && p[0] !== 'hist').map((p) => '<label class="ch-f"><span>' + esc(p[1]) + ' Colour</span><input type="color" data-c="' + p[0] + '" value="' + hexOf(plotColor(ind, p)) + '"></label>').join('');
    return inputs + colours + '<button type="button" class="btn sm ch-reset" data-defaults>Defaults</button>';
  }
  function bindSettings(root, ind, redraw) {
    let snapped = false;
    const change = (patch) => {
      if (!snapped) { snap(); snapped = true; }
      Object.assign(ind, patch);
      setInd(indList().map((q) => (q.id === ind.id ? { ...q, ...patch } : q)), false);
    };
    const apply = (e) => {
      const x = e.target;
      if (x.dataset.c) { change({ colors: { ...(ind.colors || {}), [x.dataset.c]: x.value } }); return; }
      const k = x.dataset.p;
      if (!k) return;
      const p = DEFS[ind.type].inputs.find((q) => q[0] === k);
      let v;
      if (x.type === 'checkbox') v = x.checked;
      else if (x.tagName === 'SELECT') v = x.value;
      else {
        v = Number(x.value);
        if (x.value === '' || !isFinite(v) || v < p[3] || v > p[4]) { x.setAttribute('aria-invalid', 'true'); return; }
        x.removeAttribute('aria-invalid');
        if (p[5] === 1) v = Math.round(v);
      }
      if (ind[k] !== v) change({ [k]: v });
    };
    root.addEventListener('input', apply);
    root.addEventListener('change', apply);
    root.addEventListener('click', (e) => {
      if (!e.target.closest('[data-defaults]')) return;
      const patch = { colors: {} };
      for (const p of DEFS[ind.type].inputs) patch[p[0]] = p[2];
      change(patch);
      redraw();
    });
  }
  function gearPop(anchor, id) {
    const ind = indList().find((x) => x.id === id);
    if (!ind) return;
    const live = { ...ind };
    const p = openPop(el, anchor, '<div class="ch-set"></div>', { label: DEFS[ind.type].name + ' Settings', cls: 'set' });
    const draw = () => { p.el.firstChild.innerHTML = '<h3>' + esc(DEFS[ind.type].name) + '</h3>' + settingsForm(live); };
    draw();
    bindSettings(p.el.firstChild, live, draw);
  }
  /* The Indicators dialog: search and add on one side, what is on the chart (inputs, colours, remove) on the other. */
  function indBody(body, withChartSettings) {
    let filter = '';
    let open = null;
    body.innerHTML = '<div class="ch-dlg"><div class="ch-dlgl"><label class="ch-search">' + CI.search + '<input type="search" placeholder="Search Indicators" aria-label="Search Indicators"' + (withChartSettings ? '' : ' autofocus') + '></label><div class="ch-ilist" role="list"></div></div><div class="ch-dlgr"></div></div>';
    const listEl = body.querySelector('.ch-ilist');
    const right = body.querySelector('.ch-dlgr');
    const inp = body.querySelector('.ch-search input');
    const drawList = () => { listEl.innerHTML = indRows(filter); };
    const drawOn = () => {
      const list = indList();
      right.innerHTML = '<h3 class="ch-ih">On Chart</h3>' + (list.length ? '' : '<p class="ch-none">No Indicators Yet</p>')
        + list.map((x) => '<div class="ch-ion" data-id="' + esc(x.id) + '"><div class="ch-ionr"><span class="ch-sw2" style="background:' + esc(hexOf(plotColor(x, DEFS[x.type].plots[0]))) + '"></span><b>' + esc(indLabel(x)) + '</b><button class="ch-ib" data-li="eye" aria-label="' + (x.hidden ? 'Show ' : 'Hide ') + esc(indLabel(x)) + '" title="' + (x.hidden ? 'Show' : 'Hide') + '">' + (x.hidden ? CI.eyeoff : CI.eye) + '</button><button class="ch-ib" data-li="gear" aria-expanded="' + (open === x.id) + '" aria-label="Settings For ' + esc(indLabel(x)) + '" title="Settings">' + CI.gear + '</button><button class="ch-ib" data-li="x" aria-label="Remove ' + esc(indLabel(x)) + '" title="Remove">' + CI.trash + '</button></div>' + (open === x.id ? '<div class="ch-ionf"></div>' : '') + '</div>').join('')
        + '<label class="ch-ck ch-own"><input type="checkbox" data-own' + (prefs.own[mkt().id] ? ' checked' : '') + '><span>Separate Setup For ' + esc(pairName(mkt().id)) + '</span></label>'
        + (withChartSettings ? '<h3 class="ch-ih">Chart Settings</h3>' + settingsHtml() : '');
      const f = right.querySelector('.ch-ionf');
      const ind = f && list.find((x) => x.id === open);
      if (ind) {
        const live = { ...ind };
        const form = document.createElement('div');
        form.innerHTML = settingsForm(live);
        f.appendChild(form);
        bindSettings(form, live, drawOn);
      }
    };
    const redraw = () => { drawList(); drawOn(); };
    redraw();
    inp.addEventListener('input', () => { filter = inp.value.trim().toLowerCase(); drawList(); });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const b = listEl.querySelector('[data-type]'); if (b) b.click(); } });
    if (withChartSettings) bindSettingsPanel(right, drawOn);
    return on(body, 'click', 'button,input', (e, b) => {
      if (b.dataset.type) { addInd(b.dataset.type); redraw(); return; }
      if (b.dataset.own !== undefined) {
        const m = mkt().id;
        snap();
        const own = { ...prefs.own };
        if (b.checked) own[m] = indList(); else delete own[m];
        prefs.own = own;
        persist();
        applyInd();
        redraw();
        return;
      }
      const row = b.closest('[data-id]');
      if (row && b.dataset.li) {
        const id = row.dataset.id;
        if (b.dataset.li === 'gear') open = open === id ? null : id;
        else legendAction(b.dataset.li, id);
        redraw();
      }
    });
  }
  function indDialog(anchor) {
    /* a sheet lives on the page, so it could not be seen over a natively fullscreen chart */
    if (document.fullscreenElement === el || st.max || st.land) {
      const p = openPop(el, anchor, '<div class="ch-popdlg"></div>', { label: 'Indicators', cls: 'dlg' });
      indBody(p.el.firstChild, false);
      return;
    }
    const ph = st.mode === 'phone' && !st.land;
    ctx.sheet({ title: 'Indicators', wide: true, mount: (body) => indBody(body, ph) });
  }

  function settingsHtml() {
    const s = prefs.show;
    const vol = indList().some((x) => x.type === 'vol');
    const c = candleColors();
    const seg = (name, attr, cur, items) => '<div class="ch-seg2" role="group" aria-label="' + name + '"><span>' + name + '</span>' + items.map(([k, n]) => '<button data-' + attr + '="' + k + '" aria-pressed="' + (cur === k) + '">' + n + '</button>').join('') + '</div>';
    const lines = (ctx.store.get().prefs || {}).orderLines !== false;
    const ck = (k, on2, name) => '<label class="ch-ck"><input type="checkbox" data-set="' + k + '"' + (on2 ? ' checked' : '') + '><span>' + name + '</span></label>';
    return '<div class="ch-sets">' + ck('orders', lines, 'Show Positions & Orders') + ck('trades', tradesOn(), 'Show My Trades') + ck('vol', vol, 'Show Volume') + ck('countdown', s.countdown, 'Show Countdown') + ck('mark', s.mark, 'Show Mark Price Line') + ck('watermark', s.watermark, 'Show Symbol Watermark') + (cell ? '' : ck('qt', s.qt !== false, 'Show Buy / Sell Buttons'))
      + ck('price', s.price !== false, 'Show Last Price Line') + ck('breaks', s.breaks, 'Show Session Breaks') + ck('gridv', prefs.grid.v, 'Show Vertical Grid') + ck('gridh', prefs.grid.h, 'Show Horizontal Grid')
      + seg('Scale', 'scale', prefs.scale, [['auto', 'Regular'], ['log', 'Log'], ['pct', 'Percent']])
      + seg('Crosshair', 'cross', prefs.crosshair, [['free', 'Free'], ['magnet', 'Magnet']])
      + '<label class="ch-f"><span>Up Candle Colour</span><input type="color" data-candle="up" value="' + hexOf(c.up) + '"></label><label class="ch-f"><span>Down Candle Colour</span><input type="color" data-candle="down" value="' + hexOf(c.down) + '"></label>'
      + '<button type="button" class="btn sm ch-reset" data-set="colors">Theme Colours</button>'
      + '<button class="btn sm ch-reset" data-set="reset">Reset Chart</button></div>';
  }
  function repaintColors() {
    main.applyOptions(seriesOptions());
    indicators.rebuild();
    buildLegend();
  }
  function bindSettingsPanel(root, redraw) {
    root.addEventListener('input', (e) => {
      const k = e.target.dataset.candle;
      if (!k) return;
      prefs.colors = { ...prefs.colors, [k]: ownColor(k, e.target.value) };
      persist();
      repaintColors();
    });
    on(root, 'click', 'button,input', (e, b) => {
      if (b.closest('.ch-sets') && settingsClick(b)) redraw();
    });
  }
  /* Buy / Sell markers (chart "Show My Trades" and Trading Settings); unset keeps what this chart had saved */
  const tradesOn = () => { const v = (ctx.store.get().prefs || {}).tradeMarkers; return v == null ? prefs.show.trades !== false : v; };
  function settingsClick(b) {
    if (b.dataset.cross) { prefs.crosshair = b.dataset.cross; persist(); applyCursor(); return true; }
    if (b.dataset.scale) { setScale(b.dataset.scale); return true; }
    const k = b.dataset.set;
    if (!k) return false;
    if (k === 'reset') { resetChart(); return true; }
    if (k === 'vol') { addInd('vol'); return true; }
    if (k === 'colors') { prefs.colors = { up: '', down: '' }; persist(); repaintColors(); return true; }
    if (k === 'gridv' || k === 'gridh') { prefs.grid = { ...prefs.grid, [k === 'gridv' ? 'v' : 'h']: b.checked }; persist(); scaleMode(); return true; }
    if (k === 'orders') { ctx.store.set({ prefs: { ...(ctx.store.get().prefs || {}), orderLines: b.checked } }); return true; }
    if (k === 'trades') { ctx.store.set({ prefs: { ...(ctx.store.get().prefs || {}), tradeMarkers: b.checked } }); return true; }
    prefs.show = { ...prefs.show, [k]: b.checked };
    persist();
    if (k === 'mark') paintMark();
    if (k === 'watermark') makeWatermark();
    if (k === 'price') main.applyOptions({ priceLineVisible: b.checked });
    if (k === 'breaks') breaks.refresh();
    return true;
  }
  function settingsPop(anchor) {
    const p = openPop(el, anchor, '<div class="ch-set"></div>', { label: 'Chart Settings', cls: 'set', align: 'right' });
    const root = p.el.firstChild;
    const draw = () => { const top = p.el.scrollTop; root.innerHTML = '<h3>Chart Settings</h3>' + settingsHtml(); p.el.scrollTop = top; };
    draw();
    bindSettingsPanel(root, draw);
    on(root, 'click', '[data-set="reset"]', () => closePop());
  }
  function resetView() {
    const n = bars.length;
    chart.timeScale().setVisibleLogicalRange({ from: n - visibleBars(), to: n + 8 });
    chart.priceScale('right').applyOptions({ autoScale: true });
    chart.panes().forEach((p, i) => p.setStretchFactor(i ? 0.3 : 1));
  }
  function resetChart() {
    snap();
    prefs.ind = DEFAULT_PREFS.ind.map((x) => ({ ...x }));
    prefs.own = {};
    prefs.tz = 'local';
    prefs.fold = false;
    prefs.scale = 'auto';
    prefs.show = { ...DEFAULT_PREFS.show };
    prefs.colors = { up: '', down: '' };
    prefs.grid = { v: true, h: true };
    prefs.crosshair = 'free';
    persist();
    // the shared Show Positions & Orders setting is part of this menu, so it resets too
    ctx.store.set({ prefs: { ...(ctx.store.get().prefs || {}), orderLines: true } });
    indicators.setList(indList());
    applyTime();
    applyCursor();
    if (prefs.type !== 'candles') { prefs.type = 'candles'; persist(); makeMain(); } else { main.applyOptions(seriesOptions()); main.priceScale().applyOptions({ mode: 0 }); scaleMode(); paintMark(); makeWatermark(); }
    indicators.setBars(bars, true);
    overlay.sync();
    overlay.buildMarkers();
    buildLegend();
    renderBar();
    resetView();
    ctx.toast({ title: 'Chart Reset', body: 'Undo brings your indicators back.', tone: '' });
  }

  function legendAction(act, id) {
    const list = indList();
    if (!list.some((x) => x.id === id)) return;
    if (act === 'eye') setInd(list.map((x) => (x.id === id ? { ...x, hidden: !x.hidden } : x)));
    if (act === 'x') setInd(list.filter((x) => x.id !== id));
  }

  /* ---------- bottom bar: ranges, clock, scale toggles (foot.js) ---------- */
  function applyTime() { chart.applyOptions(timeOptions(tf, prefs.tz, fmtPrice)); paintClock(); }
  function paintClock() { setText(clockEl.firstChild, clockText(ctx.now(), prefs.tz)); setText(clockEl.lastChild, zoneName(ctx.now(), prefs.tz)); clockEl.setAttribute('aria-label', 'Time Zone: ' + zoneName(ctx.now(), prefs.tz)); }
  let autoOn = null;
  function paintFoot() {
    autoOn = !!chart.priceScale('right').options().autoScale;
    const on2 = { pct: prefs.scale === 'pct', log: prefs.scale === 'log', auto: autoOn };
    foot.querySelectorAll('[data-sc]').forEach((b) => b.setAttribute('aria-pressed', String(on2[b.dataset.sc])));
  }
  function setScale(v) {
    prefs.scale = v;
    persist();
    main.priceScale().applyOptions({ mode: v === 'log' ? 1 : v === 'pct' ? 2 : 0 });
    scaleMode();
    paintFoot();
  }
  /* what the price scale says for a price: in the percent scale, the change from the first bar on screen */
  function axisText(v) {
    if (prefs.scale !== 'pct') return fmtPrice(v);
    const r = chart.timeScale().getVisibleLogicalRange();
    const first = r && bars[Math.max(0, Math.min(bars.length - 1, Math.ceil(r.from)))];
    if (!first) return fmtPrice(v);
    const p = (v / first.close - 1) * 100;
    return (p > 0 ? '+' : p < 0 ? '\u2212' : '') + Math.abs(p).toFixed(2) + '%';
  }
  const STEPS = ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'];
  /* A range asked for: { from, to (null = now), tf }. It is shown once the bars of its interval are here. */
  let wanted = null;
  function goRange(from, to, k) {
    wanted = { from, to, tf: k };
    if (k !== ctx.store.get().tf) setTf(k);
    else if (!loading) showRange();
  }
  async function showRange() {
    const w = wanted;
    const my = gen;
    wanted = null;
    /* older history, a page at a time, until the range is covered (bounded, to spare the market-data budget) */
    for (let i = 0; i < 6 && base.length && base[0].time > w.from && !noOlder; i++) {
      await loadOlder();
      if (my !== gen || !alive) return;
    }
    const n = bars.length;
    if (!n) return;
    /* The feed keeps only so many bars of each interval: when this one cannot reach back to the start, take the next coarser */
    const i = STEPS.indexOf(w.tf);
    if (base[0].time > w.from + step() && base.length >= 450 && i >= 0 && i < STEPS.length - 1) {
      wanted = { ...w, tf: STEPS[i + 1] };
      setTf(wanted.tf);
      return;
    }
    if (w.to != null && bars[0].time > w.to) {
      ctx.toast({ title: 'No Candles For Those Dates', body: 'History on this interval starts later. Pick a longer interval or later dates.', tone: 'wa' });
      resetView();
      return;
    }
    let a = bars.findIndex((b) => b.time >= w.from);
    let z = n - 1;
    if (w.to != null) while (z > 0 && bars[z].time > w.to) z--;
    a = a < 0 ? n - 1 : Math.min(a, z);
    chart.timeScale().setVisibleLogicalRange({ from: a - 0.5, to: z + (w.to == null ? Math.max(2, (z - a) * 0.04) : 0.5) });
    chart.priceScale('right').applyOptions({ autoScale: true });
  }
  function pickRange(k) {
    const r = RANGES.find((x) => x[0] === k);
    goRange(Math.floor(ctx.now() / 1000) - r[1], null, r[2]);
  }
  function gotoPop(anchor) {
    if (!bars.length) return;
    const r = chart.timeScale().getVisibleLogicalRange();
    /* the first and last candle on screen: a range that was asked for ends half a bar past its last one, so rounding would add a
       day to "To" every time the form is opened. Daily and longer bars are UTC days */
    const at = (i) => bars[Math.max(0, Math.min(bars.length - 1, i))].time;
    const p = openPop(el, anchor, gotoHtml(at(r ? Math.ceil(r.from) : 0), at(r ? Math.floor(r.to - 0.25) : bars.length - 1), daily(tf) ? 'utc' : prefs.tz), { label: 'Go To Date Range', cls: 'set goto' });
    const form = p.el.querySelector('form');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const read = (zone) => [dateSec(form.elements.from.value, zone, false), dateSec(form.elements.to.value, zone, true)];
      let [from, to] = read(prefs.tz);
      if (from != null && to != null && daily(tfFor(Math.max(0, to - from)))) [from, to] = read('utc');
      const err = form.querySelector('.ch-goerr');
      const now = ctx.now() / 1000;
      if (from == null || to == null || from > to || from > now) {
        err.textContent = from > now ? 'The Start Date Is In The Future.' : 'Pick A Start Date On Or Before The End Date.';
        err.hidden = false;
        return;
      }
      closePop();
      goRange(from, to >= now ? null : to, tfFor(Math.min(to, now) - from));
    });
  }
  function zoneMenu(anchor) {
    const local = zoneName(ctx.now(), 'local');
    const p = openPop(el, anchor, '<div class="ch-menu" role="menu" aria-label="Time Zone">' + menuRows([['local', 'My Time (' + local + ')'], ['utc', 'UTC']], prefs.tz) + '</div>', { label: 'Time Zone', cls: 'menu' });
    p.el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (!b) return;
      closePop();
      prefs.tz = b.dataset.v;
      persist();
      applyTime();
    });
  }
  function onFoot(e, b) {
    if (b.dataset.range) { pickRange(b.dataset.range); return; }
    if (b.dataset.sc === 'auto') { const ps = chart.priceScale('right'); ps.applyOptions({ autoScale: !ps.options().autoScale }); paintFoot(); return; }
    if (b.dataset.sc) { setScale(prefs.scale === b.dataset.sc ? 'auto' : b.dataset.sc); return; }
    if (b.dataset.act === 'goto') gotoPop(b);
    else if (b.dataset.act === 'tz') zoneMenu(b);
  }

  /* ---------- screenshot, fullscreen, landscape ---------- */
  function screenshot() {
    let c;
    try { c = chart.takeScreenshot(true); } catch (e) { ctx.toast({ title: 'Screenshot Failed', body: 'The chart could not be captured.', tone: 'no' }); return; }
    const m = mkt();
    const d = new Date(ctx.now());
    const stamp = 'SkyX by FundedSky \u00b7 ' + pairName(m.id) + ' \u00b7 ' + calc.TFS[tf].label + ' \u00b7 Simulated \u00b7 ' + d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ' UTC';
    const g = c.getContext('2d');
    const k = c.width / Math.max(1, box.clientWidth);
    const tsH = chart.timeScale().height();
    g.font = Math.round(11 * k) + 'px "Mona Sans", system-ui, sans-serif';
    g.fillStyle = t.fa;
    g.textBaseline = 'bottom';
    g.fillText(stamp, 10 * k, c.height - (tsH + 8) * k);
    /* the legend and the last-price label are HTML over the canvas: draw them into the image too */
    g.textBaseline = 'top';
    g.font = '500 ' + Math.round(12 * k) + 'px "Mona Sans", system-ui, sans-serif';
    let y = 8 * k;
    for (const line of legend.querySelectorAll('.ch-l1,.ch-lr')) {
      let x = 12 * k;
      const walk = (node) => {
        if (node.nodeType === 3) {
          if (!node.textContent.trim()) return;
          g.fillStyle = getComputedStyle(node.parentElement).color;
          g.fillText(node.textContent, x, y);
          x += g.measureText(node.textContent).width + 5 * k;
        } else if (node.nodeType === 1 && node.tagName !== 'BUTTON' && !node.classList.contains('ch-lc') && getComputedStyle(node).display !== 'none') node.childNodes.forEach(walk);
      };
      walk(line);
      y += 20 * k;
    }
    const last = bars[bars.length - 1];
    const ly = last && main ? main.priceToCoordinate(last.close) : null;
    if (ly != null) {
      const x = chart.timeScale().width() * k;
      g.fillStyle = last.close >= last.open ? candleColors().up : candleColors().down;
      g.fillRect(x, (ly - 10) * k, c.width - x, 20 * k);
      g.fillStyle = isDark(t) ? '#08080A' : '#FFFFFF';
      g.textBaseline = 'middle';
      g.fillText(axisText(last.close), x + 8 * k, ly * k);
    }
    const name = 'SkyX_' + pairName(m.id) + '_' + calc.TFS[tf].label + '_' + d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()) + '_' + pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + '.png';
    c.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      try {
        if (navigator.clipboard && window.ClipboardItem) navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]).catch(() => {});
      } catch (e) { /* clipboard not allowed */ }
      ctx.toast({ title: 'Chart Image Saved', body: name, tone: 'ok' });
    }, 'image/png');
  }

  const canNativeFull = () => !!(document.fullscreenEnabled && el.requestFullscreen);
  function toggleFull() {
    if (document.fullscreenElement === el) { document.exitFullscreen(); return; }
    if (st.max) { setMax(false); return; }
    if (canNativeFull()) el.requestFullscreen().catch(() => setMax(true));
    else setMax(true);
  }
  function setMax(v) {
    st.max = v;
    el.classList.toggle('ch-max', v);
    document.documentElement.classList.toggle('ch-lock', v);
    restoreHandles();
    renderBar();
    overlay.sync();
  }
  function onFs() {
    const v = document.fullscreenElement === el;
    st.max = v;
    el.classList.toggle('ch-fs', v);
    restoreHandles();
    renderBar();
  }
  document.addEventListener('fullscreenchange', onFs);

  /* Landscape is the shell's (shell/land.js adds .t2-land to the app); the chart follows that class. */
  function syncLand() {
    const v = !!el.closest('.t2-land');
    if (v === st.land) return;
    st.land = v;
    el.classList.toggle('ch-land', v);
    if (v) closePop();
    restoreHandles();
    renderBar();
    buildLegend();
    overlay.sync();
    makeWatermark();
    /* landscape: the floating Buy / Sell sit low on the pane, so the candles keep clear of them */
    chart.priceScale('right').applyOptions({ scaleMargins: { top: 0.1, bottom: v ? 0.24 : 0.1 } });
    /* the pane just changed width: start again from the default bar width for the new shape */
    requestAnimationFrame(() => { if (bars.length) chart.timeScale().setVisibleLogicalRange({ from: bars.length - visibleBars(), to: bars.length + 8 }); });
  }
  const app = el.closest('.t2');
  const landObs = app && window.MutationObserver ? new MutationObserver(syncLand) : null;
  if (landObs) landObs.observe(app, { attributes: true, attributeFilter: ['class'] });

  /* ---------- events ---------- */
  function onBarClick(e, b) {
    const a = b.dataset.act;
    if (b.dataset.tf) { setTf(b.dataset.tf); return; }
    if (a === 'more-tf' || a === 'tf-menu') moreTf(b);
    else if (a === 'type') typeMenu(b);
    else if (a === 'ind') indDialog(b);
    else if (a === 'layout') layoutMenu(b);
    else if (a === 'cell-mkt') cell.pickMarket(b);
    else if (a === 'promote') cell.promote();
    else if (a === 'undo') doUndo();
    else if (a === 'redo') doRedo();
    else if (a === 'shot') screenshot();
    else if (a === 'settings') settingsPop(b);
    else if (a === 'full') toggleFull();
    else if (a === 'strip') { st.strip = !st.strip; strip.hidden = !st.strip; if (!st.strip) drawings.setTool('cursor'); renderBar(); }
    else if (a === 'land') { if (ctx.store.get().phoneTab !== 'chart') ctx.store.set({ phoneTab: 'chart' }); ctx.store.set({ landscape: true }); }
  }
  function layoutMenu(anchor) {
    const multi = opts.multi;
    const p = openPop(el, anchor, '<div class="ch-menu" role="menu" aria-label="Chart Layout">' + menuRows([['1', 'One Chart'], ['2', 'Two Charts'], ['4', 'Four Charts']], String(multi.layout()))
      + '<span class="ch-ctxd" role="separator"></span><label class="ch-ck ch-mck"><input type="checkbox"' + (multi.sync() ? ' checked' : '') + '><span>Sync Crosshair</span></label></div>', { cls: 'menu', label: 'Chart Layout' });
    p.el.addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) { closePop(); multi.setLayout(Number(b.dataset.v)); } });
    p.el.addEventListener('change', (e) => { if (e.target.type === 'checkbox') multi.setSync(e.target.checked); });
  }
  function cursorMenu(anchor) {
    const p = openPop(el, anchor, '<div class="ch-menu" role="menu" aria-label="Cursor">' + menuRows([['cross', 'Cross', CI.cross], ['dot', 'Dot', CI.dot], ['arrow', 'Arrow', CI.cursor]], prefs.cursor || 'cross') + '</div>', { cls: 'menu', label: 'Cursor', side: st.mode === 'phone' ? '' : 'right' });
    p.el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (!b) return;
      prefs.cursor = b.dataset.v;
      persist();
      applyCursor();
      renderRail();
      paintTools();
      closePop();
    });
  }
  function applyCursor() {
    const c = prefs.cursor || 'cross';
    chart.applyOptions({ crosshair: { mode: c === 'arrow' ? 2 : prefs.crosshair === 'magnet' ? 3 : 0, vertLine: { visible: c === 'cross', labelVisible: true }, horzLine: { visible: c === 'cross', labelVisible: true } } });
    box.dataset.cursor = c;
  }
  function onRailClick(e, b) {
    if (b.dataset.fly) { flyMenu(b.closest('.ch-rg') || b, b.dataset.fly); return; }
    if (b.dataset.tool) {
      const k = b.dataset.tool;
      if (k === 'cursor' && drawings.tool() === 'cursor' && st.mode !== 'phone') { cursorMenu(b); return; }
      drawings.setTool(drawings.tool() === k ? 'cursor' : k);
      return;
    }
    if (b.dataset.flag) {
      const f = drawings.flags();
      drawings.setFlag(b.dataset.flag, !f[b.dataset.flag]);
      renderRail();
      paintTools();
      return;
    }
    if (b.dataset.act === 'strip') { st.strip = false; strip.hidden = true; drawings.setTool('cursor'); renderBar(); return; }
    if (b.dataset.act === 'draw-clear') {
      if (!drawings.list().length) { ctx.toast({ title: 'No Drawings', body: 'There is nothing to remove on ' + pairName(mkt().id) + '.' }); return; }
      ctx.confirm({ title: 'Remove All Drawings?', body: '<p>Removes every drawing on ' + esc(pairName(mkt().id)) + '. Undo brings them back.</p>', yes: 'Remove All', tone: 'no', onYes: () => drawings.removeAll() });
    }
  }

  function onKey(e) {
    if (e.target.closest('input,select,textarea,.ch-pop')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape') {
      if (overlay.escape() || drawings.escape()) { e.preventDefault(); return; }
      if (st.max && !document.fullscreenElement) { setMax(false); e.preventDefault(); }
      return;
    }
    if (mod && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return; }
    if (mod && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); doRedo(); return; }
    if (e.altKey && !mod) {
      const c = e.code;
      const tool = cell ? null : c === 'KeyT' ? 'trend' : c === 'KeyH' ? 'hline' : c === 'KeyF' ? 'fib' : c === 'KeyR' && e.shiftKey ? 'rect' : null;
      if (tool) { e.preventDefault(); drawings.setTool(tool); return; }
      if (c === 'KeyR') { e.preventDefault(); resetView(); return; }
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && drawings.removeSelected()) { e.preventDefault(); return; }
    if (e.key === '/' && !mod) { e.preventDefault(); const b = barEl.querySelector('[data-act="ind"]'); if (b) indDialog(b); return; }
    if (e.key.indexOf('Arrow') === 0) {
      const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
      const dy = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
      if (drawings.selected() && drawings.nudge(dx, dy)) { e.preventDefault(); return; }
      const ts = chart.timeScale();
      if (mod && dy) { e.preventDefault(); const bs = ts.options().barSpacing; ts.applyOptions({ barSpacing: Math.max(2, Math.min(50, bs * (dy > 0 ? 1.25 : 0.8))) }); return; }
      if (dx) { e.preventDefault(); ts.scrollToPosition(ts.scrollPosition() - dx, false); }
      return;
    }
  }

  /* Double tap resets the view on touch (spec §5.8). Taps only: a drag or a long press does not count. */
  let lastTap = null;
  let tapStart = null;
  function onTapDown(e) { if (e.pointerType === 'touch' && e.isPrimary) tapStart = { x: e.clientX, y: e.clientY, t: performance.now() }; }
  function onTapUp(e) {
    if (e.pointerType !== 'touch' || !tapStart || drawings.busy() || overlay.dragging()) return;
    const quick = performance.now() - tapStart.t < 250 && Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y) < 10;
    tapStart = null;
    if (!quick) { lastTap = null; return; }
    /* a tap on one of my trade markers opens its card instead of counting toward a double tap */
    const br = box.getBoundingClientRect();
    if (drawings.tool() === 'cursor' && overlay.tapAt(e.clientX - br.left, e.clientY - br.top)) { lastTap = null; return; }
    const now = performance.now();
    if (lastTap && now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30 && drawings.tool() === 'cursor') { lastTap = null; resetView(); return; }
    lastTap = { x: e.clientX, y: e.clientY, t: now };
  }
  box.addEventListener('pointerdown', onTapDown);
  box.addEventListener('pointerup', onTapUp);

  /* Legend buttons (eye / gear / x) and the "More" toggle. */
  function onLegend(e, b) {
    e.stopPropagation();
    const act = b.dataset.li;
    if (act === 'more') { legend.dataset.open = '1'; buildLegend(); return; }
    if (act === 'fold') { prefs.fold = !prefs.fold; persist(); buildLegend(); const f = legend.querySelector('.ch-fold'); if (f) f.focus({ preventScroll: true }); return; }
    const id = b.closest('[data-ind]').dataset.ind;
    if (act === 'gear') { gearPop(b, id); return; }
    legendAction(act, id);
  }

  /* ---------- the overlay loop (spec §5.7.7): one rAF while mounted; only DOM writes when values change ---------- */
  let raf = 0;
  let scaleKey = '';
  function frame() {
    raf = requestAnimationFrame(frame);
    if (document.hidden || !main) return;
    const psw = chart.priceScale('right').width();
    const tsh = chart.timeScale().height();
    const sk = psw + ':' + tsh;
    if (sk !== scaleKey) {
      scaleKey = sk;
      box.style.setProperty('--psw', psw + 'px');
      box.style.setProperty('--tsh', tsh + 'px');
      rowsCache = null;
    }
    if (autoOn !== !!chart.priceScale('right').options().autoScale) paintFoot();
    quick.layout();
    overlay.layout();
    drawings.layout();
    const panes = chart.panes();
    if (panes.length > 1) {
      const top = box.getBoundingClientRect().top;
      const ys = panes.map((p) => { const h = p.getHTMLElement(); return h ? Math.round(h.getBoundingClientRect().top - top) : 0; });
      const k = ys.join(',');
      if (k !== pkey) {
        pkey = k;
        plegs.querySelectorAll('[data-pane]').forEach((x) => { x.style.transform = 'translate3d(0,' + (ys[+x.dataset.pane] || 0) + 'px,0)'; });
      }
    }
  }

  /* ---------- wire up ---------- */
  renderRail();
  renderBar();
  applyCursor();
  indicators.setList(indList());
  makeMain();
  drawings.setList(loadDrawings(mkt().id, mkt().aka));
  const syncApi = {
    market: () => mkt().id,
    reloadDrawings: (list) => drawings.setList(list, true),
    show(at) {
      if (!at || !main || !bars.length) { chart.clearCrosshairPosition(); return; }
      const i = Math.max(0, Math.min(bars.length - 1, Math.floor(calc.timeToLogical(bars, calc.bucket(at.time, tf), step()))));
      chart.setCrosshairPosition(at.market === mkt().id && at.price != null ? at.price : bars[i].close, bars[i].time, main);
      if (hoverIdx !== i) { hoverIdx = i; paintLegendSoon(); }
    }
  };
  chart.subscribeCrosshairMove((param) => {
    const l = param && param.logical != null && param.point ? Math.round(param.logical) : null;
    const nv = l != null && l >= 0 && l < bars.length ? l : null;
    if (nv !== hoverIdx) { hoverIdx = nv; paintLegendSoon(); }
    overlay.hover(param);
    /* only the chart under the pointer tells the others (a crosshair set by code has no source event) */
    if (opts.bus && param && param.sourceEvent) opts.bus.move(syncApi, param.point && nv != null ? { time: bars[nv].time, price: main.coordinateToPrice(param.point.y), market: mkt().id } : null);
    else if (opts.bus && (!param || !param.point)) opts.bus.leave(syncApi);
  });
  if (opts.bus) opts.bus.add(syncApi);
  chart.timeScale().subscribeVisibleLogicalRangeChange((r) => { if (r && r.from < 20) loadOlder(); overlay.rangeChanged(); });
  watchTicker();
  watchAccount();
  load();
  syncLand();
  raf = requestAnimationFrame(frame);
  /* Mona Sans comes from Google Fonts; the canvas keeps the fallback until it is asked to draw again. */
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { try { chart.applyOptions({ layout: { fontFamily: SANS } }); } catch (e) { /* chart already removed */ } }).catch(() => {});

  const offs = [
    on(barEl, 'click', 'button', onBarClick),
    on(foot, 'click', 'button', onFoot),
    on(el, 'click', '.ch-rail button, .ch-strip button', onRailClick),
    on(el, 'click', '[data-li]', onLegend),
    on(el, 'click', '[data-act="retry"]', () => { if (ctx.engine.debug && ctx.engine.debug.faults) ctx.engine.debug.faults.candleFail = false; load(); }),
    ctx.store.watch(['tf', 'chartReload'], load),
    ctx.store.watch('market', marketChanged),
    ctx.store.watch(['accountId', 'session'], () => { watchAccount(); overlay.sync(); }),
    ctx.store.watch('session', (s) => {
      setOwner(s.session);
      prefs = loadPrefs(cellId);
      applyTime();
      drawings.setList(loadDrawings(mkt().id, mkt().aka));
      makeMain();
      applyInd();
      renderBar();
    }),
    ctx.store.watch('conn', () => paintConn()),
    ctx.store.watch('prefs', (s, was) => {
      if ((s.prefs || {}).tradeMarkers !== (was.prefs || {}).tradeMarkers) { overlay.hideTip(); overlay.buildMarkers(); }
      overlay.sync();
    }),
    ctx.store.watch('alerts', () => overlay.sync()),
    ctx.store.watch(['landscape', 'layout', 'phoneTab'], () => requestAnimationFrame(syncLand)),
    ctx.store.watch(['theme', 'themeRev'], () => {
      t = themeColors();
      chart.applyOptions(chartOptions(t, tf, fmtPrice, prefs.tz));
      applyCursor();
      main.applyOptions(seriesOptions());
      scaleMode();
      indicators.rebuild();
      indicators.setBars(bars, true);
      overlay.themeChanged();
      drawings.refresh();
      markLine = null;
      paintMark();
      makeWatermark();
      buildLegend();
      repaint();
    })
  ];
  /* The library draws on the next animation frame and asks for no other until that one arrives. Safari can restore a page from
     Back, or wake a hidden one, without ever delivering it: the canvas then keeps its old colours whatever options it is given.
     A forced resize drops the waiting frame and draws at once; resize only works with autoSize off. */
  function repaint() {
    const w = box.clientWidth;
    const h = box.clientHeight;
    if (!alive || !w || !h) return;
    chart.applyOptions({ autoSize: false });
    chart.resize(w, h - 2, true);
    chart.resize(w, h, true);
    chart.applyOptions({ autoSize: true });
  }
  /* our own frame loops can have lost their frame the same way */
  function onShow(e) {
    if (!e.persisted) return;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(frame);
    cancelAnimationFrame(legendRaf);
    legendRaf = 0;
    paintLegendSoon();
    repaint();
  }
  function onWake() { if (!document.hidden) repaint(); }
  window.addEventListener('pageshow', onShow);
  document.addEventListener('visibilitychange', onWake);
  el.addEventListener('keydown', onKey);
  el.addEventListener('pointerdown', (e) => { if (!e.target.closest('input,select,textarea,button,.ch-pop')) el.focus({ preventScroll: true }); });

  return () => {
    alive = false;
    if (opts.bus) opts.bus.remove(syncApi);
    gen++;
    cancelAnimationFrame(raf);
    clearInterval(secTimer);
    closePop();
    if (landObs) landObs.disconnect();
    unsubCandles();
    unsubAcc();
    unsubTicker();
    unsubEvents();
    offs.forEach((f) => f());
    if (barObs) barObs.disconnect();
    el.removeEventListener('keydown', onKey);
    document.removeEventListener('fullscreenchange', onFs);
    window.removeEventListener('pageshow', onShow);
    document.removeEventListener('visibilitychange', onWake);
    box.removeEventListener('pointerdown', onTapDown);
    box.removeEventListener('pointerup', onTapUp);
    document.documentElement.classList.remove('ch-lock');
    if (document.fullscreenElement === el) document.exitFullscreen().catch(() => {});
    quick.destroy();
    overlay.destroy();
    drawings.destroy();
    if (wm) { try { wm.detach(); } catch (e) { /* ignore */ } }
    chart.remove();
    el.classList.remove('ch', 'ch-land', 'ch-max', 'ch-fs');
    delete el.dataset.tour;
  };
}

export const MOUNTS = { chart: (el, ctx, opts) => mountArea(mountChart, el, ctx, opts) };
