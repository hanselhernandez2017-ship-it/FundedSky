/* AREA: chart (STARTER). TradingView Lightweight Charts 5.3 (Apache-2.0, window.LightweightCharts, vendored in
   web/vendor/lightweight-charts and inlined by the single-file build). Keep the attribution logo on (attributionLogo: true)
   and the footer credit in the shell. main.js waits for document.fonts.ready before mounting, so axes use Geist Mono.

   The starter: candles + volume for store.market at store.tf with spec §5.1 options, live last bar, entry / liquidation /
   TP / SL price lines for the selected account, loading and error states (§5.9), theme switch without rebuilding.
   The chart lane builds §5: toolbar (More timeframes, chart types, indicators, undo), legend with hover, countdown tag,
   drawing rail and tools, draggable order lines (HTML overlay), fill markers, settings, screenshot, fullscreen, panes,
   older bars on scroll (engine.getCandles({ before })), phone long-press crosshair and landscape mode.
   Phone: vertical swipes scroll the page (handleScroll.vertTouchDrag = false); horizontal drag pans; pinch zooms. */

import { on, esc } from '../core/dom.js';
import { tokens } from '../core/theme.js';
import { TIMEFRAMES } from '../engine/adapter.js';

const TF_LABEL = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', '1d': '1D' };

function chartOptions(t) {
  return {
    autoSize: true,
    layout: { background: { type: 'solid', color: t.p1 }, textColor: t.mu, fontFamily: '"Geist Mono", ui-monospace, monospace', fontSize: 11, attributionLogo: true, panes: { separatorColor: t.ln, separatorHoverColor: t.ln2, enableResize: true } },
    grid: { vertLines: { color: t.ln2 }, horzLines: { color: t.ln2 } },
    crosshair: { mode: 0, vertLine: { color: t.mu, style: 2, labelBackgroundColor: t.t2 }, horzLine: { color: t.mu, style: 2, labelBackgroundColor: t.t2 } },
    rightPriceScale: { borderColor: t.ln, scaleMargins: { top: 0.08, bottom: 0.2 } },
    timeScale: { borderColor: t.ln, timeVisible: true, secondsVisible: false, rightOffset: 8, barSpacing: 7, minBarSpacing: 2 },
    handleScroll: { vertTouchDrag: false },
    handleScale: { pinch: true, axisPressedMouseMove: true, mouseWheel: true },
    localization: { locale: 'en-US' }
  };
}

function seriesColors(t) {
  return { upColor: t.ok, downColor: t.no, wickUpColor: t.ok, wickDownColor: t.no, borderVisible: false, priceLineStyle: 1 };
}

function mountChart(el, ctx, opts) {
  const phone = opts.variant === 'phone';
  const LWC = window.LightweightCharts;
  el.classList.add('ch');
  el.innerHTML = '<div class="ch-bar" role="toolbar" aria-label="Timeframe">' + TIMEFRAMES.map((tf) => '<button data-tf="' + tf + '" aria-pressed="false">' + TF_LABEL[tf] + '</button>').join('') + '<span class="ch-sp"></span><span class="ch-leg mu num" data-leg></span></div><div class="ch-box"><div class="ch-state" hidden></div></div>';
  const box = el.querySelector('.ch-box');
  const state = el.querySelector('.ch-state');
  if (!LWC) {
    state.hidden = false;
    state.innerHTML = '<b>Chart Library Not Loaded</b>';
    return () => {};
  }
  let t = tokens(ctx.store.get().theme);
  const chart = LWC.createChart(box, chartOptions(t));
  const candles = chart.addSeries(LWC.CandlestickSeries, seriesColors(t));
  const volume = chart.addSeries(LWC.HistogramSeries, { priceScaleId: '', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
  volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
  let unsub = () => {};
  let lines = [];
  let gen = 0;
  let lastBars = [];
  let posKey = '';

  const volBar = (b) => ({ time: b.time, value: b.volume, color: b.close >= b.open ? t.okbar : t.nobar });

  function showState(html) {
    state.hidden = !html;
    state.innerHTML = html || '';
  }

  async function load() {
    const s = ctx.store.get();
    const m = ctx.market();
    const my = ++gen;
    unsub();
    el.querySelectorAll('[data-tf]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tf === s.tf)));
    candles.applyOptions({ priceFormat: { type: 'price', precision: m.priceDecimals, minMove: m.tick } });
    chart.applyOptions({ localization: { locale: 'en-US', priceFormatter: (v) => ctx.fmt.price(v, m) } });
    box.classList.add('dim');
    showState('<span class="ch-spin" aria-hidden="true"></span><span>Loading ' + esc(m.id) + ' · ' + TF_LABEL[s.tf] + '</span>');
    let bars;
    try {
      bars = await ctx.engine.getCandles({ market: m.id, tf: s.tf, limit: 500 });
    } catch (e) {
      if (my !== gen) return;
      box.classList.remove('dim');
      showState('<b>Chart Data Unavailable</b><span>We Couldn\u2019t Load Candles For ' + esc(m.id) + '.</span><button class="btn sm" data-retry>Retry</button>');
      return;
    }
    if (my !== gen) return;
    box.classList.remove('dim');
    showState('');
    lastBars = bars;
    candles.setData(bars);
    volume.setData(bars.map(volBar));
    const n = bars.length;
    chart.timeScale().setVisibleLogicalRange({ from: n - (phone ? 70 : 150), to: n + 8 });
    legend(bars[n - 1], m);
    unsub = ctx.engine.subscribe('candles', { market: m.id, tf: s.tf }, (b) => {
      candles.update(b);
      volume.update(volBar(b));
      legend(b, m);
    });
    posKey = '~';
  }

  function legend(b, m) {
    const leg = el.querySelector('[data-leg]');
    if (!leg || !b || phone) return;
    const f = (v) => ctx.fmt.price(v, m);
    leg.textContent = 'O ' + f(b.open) + '  H ' + f(b.high) + '  L ' + f(b.low) + '  C ' + f(b.close);
    leg.className = 'ch-leg num ' + (b.close >= b.open ? 'up' : 'dn');
  }

  /* Entry / liquidation / TP / SL lines for the selected account's position on this market. The chart lane replaces these
     with the draggable HTML overlay of spec §5.7. */
  function drawLines(pos) {
    const key = pos ? [pos.entryPrice, pos.liqPrice, pos.side, pos.tp, pos.sl, ctx.store.get().theme].join(':') : '';
    if (key === posKey) return;
    posKey = key;
    lines.forEach((l) => candles.removePriceLine(l));
    lines = [];
    if (!pos) return;
    const side = pos.side === 'long' ? t.ok : t.no;
    lines.push(candles.createPriceLine({ price: pos.entryPrice, color: side, lineWidth: 1, lineStyle: 0, axisLabelVisible: true, title: pos.side === 'long' ? 'Long' : 'Short' }));
    if (pos.liqPrice) lines.push(candles.createPriceLine({ price: pos.liqPrice, color: t.wa, lineWidth: 1, lineStyle: 1, axisLabelVisible: true, title: 'Liq.' }));
    if (pos.tp) lines.push(candles.createPriceLine({ price: pos.tp, color: t.ok, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'TP' }));
    if (pos.sl) lines.push(candles.createPriceLine({ price: pos.sl, color: t.no, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'SL' }));
  }
  let unsubAcc = () => {};
  function watchAccount() {
    unsubAcc();
    drawLines(null);
    const id = ctx.store.get().accountId;
    if (!id || !ctx.store.get().session.signedIn) return;
    unsubAcc = ctx.engine.subscribe('account', { accountId: id }, (p) => {
      drawLines(p.positions.find((x) => x.market === ctx.store.get().market) || null);
    });
  }

  load();
  watchAccount();
  const offs = [
    on(el, 'click', '[data-tf]', (e, b) => ctx.store.set({ tf: b.dataset.tf })),
    on(el, 'click', '[data-retry]', () => { if (ctx.engine.debug && ctx.engine.debug.faults) ctx.engine.debug.faults.candleFail = false; load(); }),
    ctx.store.watch(['market', 'tf', 'chartReload'], load),
    ctx.store.watch(['accountId', 'session'], watchAccount),
    ctx.store.watch('theme', (s) => {
      t = tokens(s.theme);
      chart.applyOptions(chartOptions(t));
      candles.applyOptions(seriesColors(t));
      volume.setData(lastBars.map(volBar));
      posKey = '~';
    })
  ];
  return () => {
    gen++;
    unsub();
    unsubAcc();
    offs.forEach((f) => f());
    chart.remove();
  };
}

export const MOUNTS = { chart: mountChart };
