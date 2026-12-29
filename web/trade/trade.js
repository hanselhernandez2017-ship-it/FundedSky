/* SkyX: the web trading screen (trade.fundedsky.com). Prices, the account and every order come from our own server
   (/api/trade/*, server/trade/api.js); nothing here talks to Hyperliquid. Signed out, the screen is read only and the ticket
   offers Sign In to Trade and Get an Account. Chart: TradingView Lightweight Charts (Apache-2.0, /static/lwc.js).
   Updates from the stream land in S and are drawn at most 10 times a second (the 100 ms loop at the bottom). */
(function () {
  'use strict';
  var D = document, W = window;
  var $ = function (s, r) { return (r || D).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || D).querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var LS = { get: function (k, d) { try { var v = localStorage.getItem('fs_trade_' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }, set: function (k, v) { try { localStorage.setItem('fs_trade_' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } } };
  var MOB = 860; var IVS = [['1m', '1m'], ['5m', '5m'], ['15m', '15m'], ['30m', '30m'], ['1H', '1h'], ['4H', '4h'], ['1D', '1d']];
  var S = { markets: [], by: {}, cat: 'trending', trending: [], mids: {}, fav: LS.get('fav', []), m: null, iv: LS.get('iv', '15m'), q: null, hi: null, lo: null, book: null, trades: [], me: null, links: {}, acct: null, accts: [], acctId: null, practiceId: null, hist: { orders: null }, btab: 'positions', obtab: 'book', mtab: 'chart', feed: '', live: false, halted: false, haltWhy: '',
    tk: { type: 'market', side: 'buy', sz: '', px: '', unit: 'coin', tpsl: false, tp: '', sl: '', ro: false, busy: false, err: '' }, localLev: LS.get('lev', {}), mst: {}, haltAll: false, sig: '' };
  var dirty = { q: 1, book: 1, trades: 1, acct: 1, list: 1 };

  // ---------- formatting ----------
  function pxDec(px, szDec) { var p = Math.abs(+px); if (!(p > 0)) return Math.max(0, 6 - szDec); var i = Math.floor(Math.log10(p)) + 1; return Math.max(0, Math.min(6 - szDec, 5 - i)); }
  function ins(id) { return S.by[id || S.m] || null; }
  /* the fee pair (basis points) for a market: its own row's takerFee / makerFee (crypto, or stocks, indices and commodities), else the account's */
  function feesOf(m) { var a = S.acct && S.acct.fees ? S.acct.fees : { taker: 4.5, maker: 1.5 }; if (m && m.takerFee != null && m.makerFee != null) return { taker: Math.round(m.takerFee * 1e8) / 1e4, maker: Math.round(m.makerFee * 1e8) / 1e4 }; return a; }
  function fpx(v, id) { if (v == null || !isFinite(v)) return '—'; var m = ins(id); var d = pxDec(v, m ? m.szDec : 2); return (+v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); }
  function rawPx(v) { return fpx(v).replace(/,/g, ''); }
  function fsz(v, id) { if (v == null || !isFinite(v)) return '—'; var m = ins(id); var d = m ? m.szDec : 4; return (+v).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: d }); }
  function fusd(v, sign) { if (v == null || !isFinite(v)) return '—'; var s = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); return (v < 0 && s !== '0.00' ? '−' : sign && v > 0 && s !== '0.00' ? '+' : '') + '$' + s; }
  function fbig(v) { if (!(v > 0)) return '$0'; var u = [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]; for (var i = 0; i < u.length; i++) if (v >= u[i][0]) return '$' + (v / u[i][0]).toFixed(v / u[i][0] >= 100 ? 0 : 1) + u[i][1]; return '$' + Math.round(v); }
  function fpct(v, sign) { if (v == null || !isFinite(v)) return '—'; var t = Math.abs(v * 100).toFixed(2); return (v < 0 && t !== '0.00' ? '−' : sign && v > 0 && t !== '0.00' ? '+' : '') + t + '%'; }
  function chg(id) { var m = S.by[id]; var mid = S.mids[id]; return m && m.prev && mid ? mid / m.prev - 1 : null; }
  function cls(v) { return v > 0 ? 'up' : v < 0 ? 'dn' : ''; }
  function hms(t) { return new Date(t).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }); }
  function when(t) { return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + hms(t); }
  var SV = function (inner, fill) { return '<svg width="20" height="20" viewBox="0 0 24 24" fill="' + (fill || 'none') + '" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>'; };
  var STAR = '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>';
  var ICON = {
    trending: SV('<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>'),
    crypto: SV('<circle cx="12" cy="12" r="9"/><path d="M9.5 8h4a2 2 0 010 4h-4h4.5a2 2 0 010 4h-4.5V8zM11 6.5V8M11 16v1.5"/>'),
    stocks: SV('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
    commodities: SV('<path d="M12 3c3 4 6 7 6 11a6 6 0 01-12 0c0-4 3-7 6-11z"/>'),
    indices: SV('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 15l3-3 3 2 4-5"/>'),
    fav: SV(STAR), starOn: SV(STAR, 'currentColor').replace(/"20"/g, '"16"'), starOff: SV(STAR).replace(/"20"/g, '"16"'),
    chev: SV('<path d="M6 9l6 6 6-6"/>').replace(/"20"/g, '"16"'), search: SV('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>').replace(/"20"/g, '"16"'),
    close: SV('<path d="M6 6l12 12M18 6L6 18"/>').replace(/"20"/g, '"18"'),
    sun: SV('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>').replace(/"20"/g, '"18"'),
    moon: SV('<path d="M20 14.5A8 8 0 119.5 4a6.5 6.5 0 0010.5 10.5z"/>').replace(/"20"/g, '"18"'),
    cross: SV('<path d="M12 3v18M3 12h18"/>').replace(/"20"/g, '"16"'), hline: SV('<path d="M3 12h18"/><circle cx="12" cy="12" r="2"/>').replace(/"20"/g, '"16"'),
    trash: SV('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>').replace(/"20"/g, '"16"')
  };
  var CATS = [['trending', 'Trending'], ['crypto', 'Crypto'], ['stocks', 'Stocks'], ['commodities', 'Commodities'], ['indices', 'Indices'], ['fav', 'Favourites']];
  var CATNAME = { crypto: 'Crypto', stocks: 'Stocks', commodities: 'Commodities', indices: 'Indices' };

  // ---------- API ----------
  var ACCT_RE = /^\/api\/trade\/(account|history|order|cancel|cancel-all|close|leverage|reset|limits)(\?|$)/;
  function api(path, body) {
    if (S.acctId && ACCT_RE.test(path)) { if (body) body = Object.assign({}, body, { acct: S.acctId }); else path += (path.indexOf('?') < 0 ? '?' : '&') + 'acct=' + S.acctId; }
    var o = { credentials: 'same-origin', headers: {} }; if (body) { o.method = 'POST'; o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(body); }
    return fetch(path, o).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) { var e = new Error(j.error || 'Something went wrong. Try again.'); e.status = r.status; throw e; } return j; }); });
  }
  function cid() { var a = new Uint8Array(9); W.crypto.getRandomValues(a); return 'w' + Date.now().toString(36) + Array.prototype.map.call(a, function (x) { return (x % 36).toString(36); }).join(''); }
  function toast(msg, kind) { var t = D.createElement('div'); t.className = 'toast' + (kind ? ' ' + kind : ''); t.textContent = msg; $('#toasts').appendChild(t); setTimeout(function () { t.remove(); }, kind === 'no' ? 7000 : 4000); }

  // ---------- shell ----------
  var root = $('#trade');
  function tabs(list, attr, panel, cls) { return list.map(function (t, i) { return '<button role="tab" id="' + cls + '-' + t[0] + '" data-' + attr + '="' + t[0] + '" aria-selected="' + (i === 0) + '"' + (panel ? ' aria-controls="' + panel + '"' : '') + ' tabindex="' + (i === 0 ? 0 : -1) + '">' + t[1] + '</button>'; }).join(''); }
  function shell() {
    root.innerHTML = '<div class="tr" id="tr">'
      + '<div class="hall" id="hall" role="status" hidden><b>Trading Is Halted on All Markets</b><span>You can cancel orders only.</span></div>'
      + '<header class="top"><a class="logo" id="logo" href="/" aria-label="SkyX"><img class="skx" src="/static/x-word-48.png?v=2" srcset="/static/x-word-48.png?v=2 1x, /static/x-word-72.png?v=2 2x, /static/x-word-96.png?v=2 3x" alt=""></a>'
      + '<button class="mpick" id="mpick" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="mlist"><span id="mp-label">—</span><span class="cat" id="mp-cat"></span><span class="px num" id="mp-px"></span>' + ICON.chev + '</button>'
      + '<div class="tstats" id="tstats">'
      + '<div class="st big"><span>Mid Price</span><b class="num" id="t-mid">—</b></div><div class="st"><span>24h Change</span><b class="num" id="t-chg">—</b></div>'
      + '<div class="st"><span>24h High</span><b class="num" id="t-hi">—</b></div><div class="st"><span>24h Low</span><b class="num" id="t-lo">—</b></div>'
      + '<div class="st x"><span>Mark</span><b class="num" id="t-mark">—</b></div><div class="st x"><span>Funding (1h)</span><b class="num" id="t-fund">—</b></div><div class="st x"><span>24h Volume</span><b class="num" id="t-vol">—</b></div></div>'
      + '<div class="tright"><div class="st health"><span>Account Health</span><b class="health"><span class="hbar" id="a-hbar"><i style="width:0"></i></span><span class="num" id="a-health">—</span></b></div>'
      + '<div class="st"><span>Account Value</span><b class="num" id="a-val">—</b></div><div class="st"><span>Leverage</span><b class="num" id="a-lev">—</b></div><div class="st"><span>Unrealized P&amp;L</span><b class="num" id="a-upnl">—</b></div>'
      + '<button class="ibtn theme-d" id="theme" type="button"></button><span id="acct-slot"></span></div></header>'
      + '<div class="body" id="body" data-mtab="chart">'
      + '<div class="mtabs" role="tablist" aria-label="View">' + tabs([['chart', 'Chart'], ['book', 'Book'], ['trade', 'Trade']], 'mtab', '', 'mt') + '</div>'
      + '<nav class="rail" aria-label="Market categories">' + CATS.map(function (c) { return '<button type="button" data-cat="' + c[0] + '" aria-pressed="false" aria-controls="mlist">' + ICON[c[0]] + '<span>' + c[1] + '</span></button>'; }).join('') + '</nav>'
      + '<div class="mstats" id="mstats"></div>'
      + '<section class="chartp" aria-label="Chart"><div class="ctool" role="toolbar" aria-label="Chart tools">' + IVS.map(function (x) { return '<button type="button" data-iv="' + x[1] + '" aria-pressed="false" aria-label="' + x[0] + ' candles">' + x[0] + '</button>'; }).join('')
      + '<span class="sep"></span><button type="button" data-tool="cross" aria-pressed="true" title="Crosshair" aria-label="Crosshair">' + ICON.cross + '</button><button type="button" data-tool="hline" aria-pressed="false" title="Horizontal Line: click the chart to place one" aria-label="Horizontal Line">' + ICON.hline + '</button><button type="button" data-tool="clear" title="Clear Drawings" aria-label="Clear Drawings">' + ICON.trash + '</button><span class="rt" id="feedst"></span></div>'
      + '<div class="chart" id="chart"><div class="msg" id="chart-msg">Loading chart…</div></div></section>'
      + '<section class="bookp" aria-label="Order book and trades"><div class="tabs" role="tablist" aria-label="Book">' + tabs([['book', 'Order Book'], ['trades', 'Trades']], 'obtab', 'obpanel', 'ob') + '</div><div id="obpanel" role="tabpanel" aria-labelledby="ob-book" style="display:flex;flex-direction:column;flex:1;min-height:0"></div></section>'
      + '<section class="botp" id="botp" aria-label="Your positions and orders"><div id="macct"></div><div class="tabs" role="tablist" aria-label="Account">' + tabs([['positions', 'Positions'], ['orders', 'Open Orders'], ['history', 'Order History']], 'btab', 'btpanel', 'bt') + '<span class="rt" id="bt-acts"></span></div><div class="tblw" id="btpanel" role="tabpanel" aria-labelledby="bt-positions"></div></section>'
      + '<aside class="tick" id="tick" aria-label="Order ticket"></aside>'
      + '<div class="scrim" id="scrim"></div>'
      + '<div class="mlist" id="mlist" role="dialog" aria-label="Markets"><div class="mhead"><h2 id="ml-title">Trending</h2><button class="ibtn" id="ml-close" type="button" aria-label="Close Markets">' + ICON.close + '</button></div>'
      + '<div class="mcats" role="group" aria-label="Categories">' + CATS.map(function (c) { return '<button type="button" data-mcat="' + c[0] + '" aria-pressed="false">' + c[1] + '</button>'; }).join('') + '</div>'
      + '<label class="msearch">' + ICON.search + '<input id="ml-q" type="search" placeholder="Search Markets" autocomplete="off" role="combobox" aria-expanded="true" aria-controls="ml-vp" aria-label="Search markets"></label>'
      + '<div class="mcols"><span></span><button type="button" data-sort="label" style="text-align:left">Market</button><button type="button" data-sort="mid">Last</button><button type="button" data-sort="chg">24h Change</button><button type="button" data-sort="vol">24h Volume</button></div>'
      + '<div class="mvp" id="ml-vp" role="listbox" aria-label="Markets" tabindex="-1"><div id="ml-in" style="position:relative"></div></div></div>'
      + '</div>'
      + '<div class="mbar" id="mbar"><p class="mbn co mbr" id="mbr" role="status" hidden></p><button type="button" class="sub-btn b" data-open="buy">Buy / Long</button><button type="button" class="sub-btn s" data-open="sell">Sell / Short</button></div>'
      + '</div><div class="sheet-bg" id="sheet-bg"></div><div class="toasts" id="toasts" role="status" aria-live="polite"></div>';
  }

  // ---------- theme ----------
  function theme() { return D.documentElement.dataset.theme === 'light' ? 'light' : 'dark'; }
  function setTheme(t) { D.documentElement.dataset.theme = t; try { localStorage.setItem('fs_theme', t); } catch (e) { /* ignore */ } if (W.fsCookie) W.fsCookie('fs_theme', t); themeBtn(); chartTheme(); }
  function themeBtn() { var b = $('#theme'); var l = theme() === 'light'; b.innerHTML = l ? ICON.moon : ICON.sun; b.setAttribute('aria-label', l ? 'Switch to Dark Theme' : 'Switch to Light Theme'); b.title = b.getAttribute('aria-label'); }
  function css(v) { return getComputedStyle(D.documentElement).getPropertyValue(v).trim(); }

  // ---------- chart ----------
  var CH = { chart: null, c: null, v: null, last: null, lines: [], tool: 'cross' };
  function chartOpts() { return { autoSize: true, layout: { background: { type: 'solid', color: css('--p1') }, textColor: css('--mu'), fontFamily: 'Mona Sans, system-ui, sans-serif', fontSize: 11, attributionLogo: true }, grid: { vertLines: { color: css('--ln2') }, horzLines: { color: css('--ln2') } }, rightPriceScale: { borderColor: css('--ln') }, timeScale: { borderColor: css('--ln'), timeVisible: true, secondsVisible: false }, crosshair: { mode: 0 } }; }
  function candleColors() { var up = css('--ok'), dn = css('--no'); return { upColor: up, downColor: dn, borderUpColor: up, borderDownColor: dn, wickUpColor: up, wickDownColor: dn }; }
  function chartTheme() { if (!CH.chart) return; CH.chart.applyOptions(chartOpts()); CH.c.applyOptions(candleColors()); loadCandles(); }
  function chartInit() {
    var L = W.LightweightCharts;
    if (!L) { $('#chart-msg').textContent = 'The chart could not load. Refresh the page to try again.'; return; }
    CH.chart = L.createChart($('#chart'), chartOpts());
    CH.c = CH.chart.addSeries(L.CandlestickSeries, candleColors());
    CH.v = CH.chart.addSeries(L.HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: '', lastValueVisible: false, priceLineVisible: false });
    CH.v.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    CH.chart.subscribeClick(function (p) { if (CH.tool !== 'hline' || !p.point) return; var px = CH.c.coordinateToPrice(p.point.y); if (px == null) return; var k = 'draw:' + S.m; var L2 = LS.get(k, []); L2.push(+px); LS.set(k, L2.slice(-20)); drawLines(); setTool('cross'); });
  }
  function loadCandles() {
    if (!CH.chart || !S.m) return; var m = S.m, iv = S.iv; var msg = $('#chart-msg'); msg.textContent = 'Loading chart…'; msg.hidden = false;
    api('/api/trade/candles?m=' + encodeURIComponent(m) + '&iv=' + iv + '&n=500').then(function (j) {
      if (m !== S.m || iv !== S.iv) return; var up = css('--okbar'), dn = css('--nobar');
      var C = j.candles.map(function (x) { return { time: Math.floor(x.t / 1000), open: x.o, high: x.h, low: x.l, close: x.c }; });
      var V = j.candles.map(function (x) { return { time: Math.floor(x.t / 1000), value: x.v * x.c, color: x.c >= x.o ? up : dn }; });
      var i0 = ins(); var dec = pxDec(C.length ? C[C.length - 1].close : 1, i0 ? i0.szDec : 2);
      CH.c.applyOptions({ priceFormat: { type: 'price', precision: dec, minMove: Math.pow(10, -dec) } });
      CH.c.setData(C); CH.v.setData(V); CH.last = C.length ? Object.assign({}, C[C.length - 1]) : null;
      CH.retry = 0; CH.chart.timeScale().scrollToRealTime(); msg.hidden = !!C.length; if (!C.length) msg.textContent = 'No price history for this market yet.';
      drawLines();
    }).catch(function (e) { if (m !== S.m || iv !== S.iv) return; msg.hidden = false;
      // market data busy (503): try again shortly, a few times
      if (e.status === 503 && (CH.retry = (CH.retry || 0) + 1) <= 4) { msg.textContent = 'Loading chart…'; setTimeout(function () { if (m === S.m && iv === S.iv) loadCandles(); }, 2500 * CH.retry); return; }
      msg.textContent = 'The chart could not load. Try another timeframe or refresh the page.'; });
  }
  var IVSEC = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400 };
  function barFromCandle(b) { if (!CH.c || !CH.last || b.iv !== S.iv) return; var t = Math.floor(b.t / 1000); if (t < CH.last.time) return; CH.last = { time: t, open: b.o, high: b.h, low: b.l, close: b.c }; CH.c.update(CH.last); CH.v.update({ time: t, value: b.v * b.c, color: b.c >= b.o ? css('--okbar') : css('--nobar') }); }
  function barFromMid(px) { if (!CH.c || !CH.last || !(px > 0)) return; var s = IVSEC[S.iv]; var t = Math.floor(Date.now() / 1000 / s) * s; if (t < CH.last.time) return;
    if (t > CH.last.time) CH.last = { time: t, open: CH.last.close, high: Math.max(CH.last.close, px), low: Math.min(CH.last.close, px), close: px };
    else { CH.last.close = px; CH.last.high = Math.max(CH.last.high, px); CH.last.low = Math.min(CH.last.low, px); }
    CH.c.update(CH.last); }
  function drawLines() {
    if (!CH.c) return; CH.lines.forEach(function (l) { CH.c.removePriceLine(l); }); CH.lines = [];
    var add = function (price, color, title, style) { if (!(price > 0)) return; CH.lines.push(CH.c.createPriceLine({ price: +price, color: color, lineWidth: 1, lineStyle: style == null ? 2 : style, axisLabelVisible: true, title: title })); };
    var a = S.acct; if (a) {
      a.sum.positions.filter(nzPos).forEach(function (p) { if (p.market !== S.m) return; add(p.entry, css('--sky'), 'Entry', 0); if (p.liqPx) add(p.liqPx, css('--no'), 'Liq.'); });
      a.orders.forEach(function (o) { if (o.market !== S.m) return; if (o.type === 'limit') add(o.px, css('--mu'), (o.side === 'buy' ? 'Buy ' : 'Sell ') + fsz(o.sz - o.filled)); else add(o.trig, o.type === 'tp' ? css('--ok') : css('--no'), o.type === 'tp' ? (o.leg ? 'TP' + o.leg.no : 'TP') : o.trail ? 'Trailing SL' : 'SL'); });
    }
    LS.get('draw:' + S.m, []).forEach(function (px) { add(px, css('--wa'), '', 1); });
  }
  function setTool(t) { if (t === 'clear') { LS.set('draw:' + S.m, []); drawLines(); t = 'cross'; } CH.tool = t; $$('[data-tool]').forEach(function (b) { if (b.dataset.tool !== 'clear') b.setAttribute('aria-pressed', String(b.dataset.tool === t)); }); $('#chart').style.cursor = t === 'hline' ? 'copy' : ''; }

  // ---------- top bar ----------
  function renderTop() {
    var m = ins(); var q = S.q || {}; if (!m) return;
    var mid = q.mid != null ? q.mid : S.mids[S.m]; var c = m.prev && mid ? mid / m.prev - 1 : null;
    $('#mp-label').textContent = m.label; $('#mp-cat').textContent = CATNAME[m.cat] || ''; $('#mp-px').textContent = fpx(mid);
    $('#t-mid').textContent = fpx(mid); var ce = $('#t-chg'); ce.textContent = fpct(c, true); ce.className = 'num ' + cls(c);
    $('#t-hi').textContent = fpx(S.hi); $('#t-lo').textContent = fpx(S.lo); $('#t-mark').textContent = fpx(q.mark);
    var f = q.funding; var left = 3600 - Math.floor(Date.now() / 1000) % 3600; var cd = String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0');
    $('#t-fund').innerHTML = (f == null ? '—' : '<span class="' + cls(-f) + '">' + (f * 100).toFixed(4) + '%</span>') + ' <span class="mu">' + cd + '</span>';
    $('#t-vol').textContent = fbig(q.dayNtlVlm || m.vol);
    $('#mstats').innerHTML = [['Mid Price', fpx(mid)], ['24h Change', '<span class="' + cls(c) + '">' + fpct(c, true) + '</span>'], ['24h Volume', fbig(q.dayNtlVlm || m.vol)], ['24h High', fpx(S.hi)], ['24h Low', fpx(S.lo)], ['Funding / 1h', f == null ? '—' : (f * 100).toFixed(4) + '%']].map(function (x) { return '<div class="st"><span>' + x[0] + '</span><b class="num">' + x[1] + '</b></div>'; }).join('');
    $('#feedst').textContent = S.haltAll || mst(S.m) === 'halted' ? 'Trading Halted' : mst(S.m) === 'close_only' ? 'Close Only' : S.halted ? 'Prices Paused' : S.live ? (S.feed === 'replay' ? 'Live · Local Replay Feed' : 'Live') : 'Connecting…';
    var ms = mst(S.m); var hb = $('#halt'); var msg = S.haltAll ? '' : ms === 'halted' ? 'Trading Halted: you can cancel orders only.' : ms === 'close_only' ? 'Close Only: you can reduce or close positions in this market.' : S.halted ? 'Trading in ' + m.label + ' is paused: its price feed is not live. Orders wait until it is back.' : '';
    if (msg && !hb) { hb = D.createElement('div'); hb.id = 'halt'; hb.setAttribute('role', 'status'); $('#chart').appendChild(hb); }
    if (hb) { if (msg) { hb.className = 'halt' + (ms === 'halted' ? ' no' : ms === 'close_only' ? ' co' : ''); hb.textContent = msg; } else hb.remove(); }
    var ha = $('#hall'); if (ha) { ha.hidden = !S.haltAll; $('#tr').classList.toggle('hasall', !!S.haltAll); }
    D.title = 'SkyX \u00b7 ' + m.label + (mid != null ? ' ' + fpx(mid) : '');
  }

  // ---------- account (live P&L from current prices; margin figures from the server) ----------
  function markOf(id) { if (id === S.m && S.q && S.q.mark) return S.q.mark; return S.mids[id]; }
  function live() {
    var a = S.acct; if (!a) return null; var s = a.sum; var up = 0;
    var P = s.positions.filter(nzPos).map(function (p) { var mk = markOf(p.market) || p.mark; var u = p.sz * (mk - p.entry); up += u; return Object.assign({}, p, { mark: mk, upnl: u, roe: p.margin ? u / p.margin : 0, value: Math.abs(p.sz) * mk }); });
    var eq = s.balance + up; return { eq: eq, upnl: up, health: eq > 0 ? Math.max(0, Math.min(1, 1 - s.maint / eq)) : 0, lev: eq > 0 ? s.notional / eq : 0, free: eq - s.used - s.reserved, P: P, sum: s };
  }
  function renderAcctTop() {
    var L = live(); var slot = $('#acct-slot'); var hb = $('#a-hbar'); var he = $('#a-health');
    if (!L) { he.textContent = '—'; hb.firstChild.style.width = '0'; ['#a-val', '#a-lev', '#a-upnl'].forEach(function (s) { $(s).textContent = '—'; $(s).className = 'num'; }); }
    else { var h = L.health; he.textContent = Math.round(h * 100) + '%'; hb.firstChild.style.width = Math.round(h * 100) + '%'; hb.className = 'hbar' + (h < 0.25 ? ' bad' : h < 0.6 ? ' warn' : '');
      $('#a-val').textContent = fusd(L.eq); $('#a-lev').textContent = L.lev.toFixed(2) + '×'; var u = $('#a-upnl'); u.textContent = fusd(L.upnl, true); u.className = 'num ' + cls(L.upnl); }
    var who = S.me ? 'in' : 'out';
    if (slot.dataset.who !== who) {
      slot.dataset.who = who;
      slot.innerHTML = S.me ? '<button class="acctbtn" id="acctbtn" type="button" aria-haspopup="menu" aria-expanded="false" aria-label="Account menu"><span class="acl" id="acctlbl">' + esc(acctLabel()) + '</span>' + ICON.chev + '</button>'
        : '<a class="btn pri" href="' + esc(S.links.login || '/login') + '">Sign In</a>';
    }
    var lb = $('#acctlbl'); if (lb) lb.textContent = acctLabel();
    var m = $('#macct'); if (m) m.innerHTML = L ? '<div class="macct"><div class="st"><span>Account Value</span><b class="num">' + fusd(L.eq) + '</b></div><div class="st"><span>Unrealized P&amp;L</span><b class="num ' + cls(L.upnl) + '">' + fusd(L.upnl, true) + '</b></div><div class="st"><span>Account Health</span><b class="num">' + Math.round(L.health * 100) + '%</b></div></div>' : '';
  }

  // ---------- order book and trades ----------
  function renderOB() {
    var p = $('#obpanel'); var m = ins(); var sym = esc(m ? m.sym : '');
    if (S.obtab === 'trades') {
      if (!p.querySelector('.tlist')) p.innerHTML = '<div class="bh"><span>Price</span><span>Size (' + sym + ')</span><span>Time</span></div><div class="tlist" id="tlist"></div>';
      var T = S.trades.slice(-40).reverse();
      $('#tlist').innerHTML = T.length ? T.map(function (t) { return '<div class="br num"><span class="' + (t.side === 'buy' ? 'up' : 'dn') + '">' + fpx(t.px) + '</span><span>' + fsz(t.sz) + '</span><span class="mu">' + hms(t.t) + '</span></div>'; }).join('') : '<div class="empty">No trades yet.</div>';
      return;
    }
    if (!p.querySelector('.bside')) p.innerHTML = '<div class="bh"><span>Price</span><span>Size (' + sym + ')</span><span>Total</span></div><div class="bside asks" id="b-asks"></div><div class="spread" id="b-spread"></div><div class="bside bids" id="b-bids"></div>';
    var b = S.book; if (!b) { $('#b-spread').innerHTML = '<span class="mu">Waiting for the order book…</span>'; $('#b-asks').innerHTML = ''; $('#b-bids').innerHTML = ''; return; }
    var room = Math.max(4, Math.min(20, Math.floor(($('#b-asks').clientHeight || 200) / 21)));
    var A = b.asks.slice(0, room), B = b.bids.slice(0, room); var ca = [], cb = [], s = 0; A.forEach(function (l) { s += l[1]; ca.push(s); }); s = 0; B.forEach(function (l) { s += l[1]; cb.push(s); }); var mx = Math.max(ca[ca.length - 1] || 0, cb[cb.length - 1] || 0) || 1;
    var row = function (l, c, side) { return '<button type="button" class="br num" data-px="' + l[0] + '" aria-label="' + (side === 'a' ? 'Ask ' : 'Bid ') + fpx(l[0]) + ', size ' + fsz(l[1]) + '. Use this price"><i style="width:' + (c / mx * 100).toFixed(1) + '%"></i><span>' + fpx(l[0]) + '</span><span>' + fsz(l[1]) + '</span><span>' + fsz(c) + '</span></button>'; };
    $('#b-asks').innerHTML = A.map(function (l, i) { return row(l, ca[i], 'a'); }).reverse().join('');
    $('#b-bids').innerHTML = B.map(function (l, i) { return row(l, cb[i], 'b'); }).join('');
    var ba = A[0] ? A[0][0] : null, bb = B[0] ? B[0][0] : null; var mid = ba && bb ? (ba + bb) / 2 : null;
    $('#b-spread').innerHTML = '<b class="num">' + fpx(mid) + '</b><span class="mu num">Spread ' + (ba && bb ? fpx(ba - bb) + ' · ' + fpct((ba - bb) / mid) : '—') + '</span>';
  }

  // ---------- positions, orders, history ----------
  var TYPE = { market: 'Market', limit: 'Limit', tp: 'Take Profit', sl: 'Stop Loss' };
  var STATUS = { filled: 'Filled', cancelled: 'Cancelled', rejected: 'Rejected' };
  // the position's earlier TP / SL this order's own replaced (one TP and one SL per position: the newest wins)
  function repTxt(r) { if (!r || !r.length) return ''; var k = []; r.forEach(function (x) { var w = x.type === 'tp' ? 'take profit' : 'stop loss'; if (k.indexOf(w) < 0) k.push(w); }); return '. Your earlier ' + k.join(' and ') + (r.length > 1 ? ' were' : ' was') + ' replaced by this order\'s.'; }
  function trigTxt(o) { return 'Mark ' + ((o.type === 'tp') === (o.side === 'sell') ? '≥ ' : '≤ ') + fpx(o.trig, o.market); }
  /* trailing stops (set in Trade 2; shown here read only): the engine moves the trigger. A leg still waiting for its entry has no trigger yet. */
  function trailDist(o) { return o.trail.by === 'pct' ? (+o.trail.value) + '%' : fpx(o.trail.value, o.market); }
  function typeTxt(o) { return o.trail ? 'Trailing Stop' : o.leg ? 'Take Profit ' + o.leg.no : TYPE[o.type]; }
  /* a position's take profit: its take profit levels (set in Trade 2, read only here), else its whole-position one */
  function tpTxt(p) { var L = S.acct.orders.filter(function (x) { return x.market === p.market && x.status === 'open' && x.type === 'tp' && x.leg; }).sort(function (x, y) { return x.leg.no - y.leg.no; }); if (L.length) return L.map(function (x) { return 'TP' + x.leg.no + ' ' + fpx(x.trig, p.market); }).join(' · '); var o = S.acct.orders.filter(function (x) { return x.market === p.market && x.status === 'open' && x.type === 'tp' && !x.leg; })[0]; return o ? fpx(o.trig, p.market) : '—'; }
  function trigCell(o) { if (!o.trail) return trigTxt(o); return o.status === 'waiting' ? 'Trail ' + trailDist(o) + ' From Fill' : trigTxt(o) + ' · Trail ' + trailDist(o); }
  function th(L) { return '<thead><tr>' + L.map(function (x) { return '<th scope="col">' + x + '</th>'; }).join('') + '</tr></thead>'; }
  function posRows(L) {
    if (!S.me) return '<div class="empty">Sign in to see your positions. <a href="' + esc(S.links.login || '/login') + '">Sign In to Trade</a></div>';
    if (!L || !L.P.length) return '<div class="empty">No open positions.</div>';
    return '<table class="tb">' + th(['Market', 'Size', 'Position Value', 'Entry Price', 'Mark Price', 'Liq. Price', 'Margin', 'Unrealized P&amp;L (ROE)', 'TP / SL', '<span class="sr">Close</span>']) + '<tbody>'
      + L.P.map(function (p) { var m = S.by[p.market]; var o = S.acct.orders.filter(function (x) { return x.market === p.market && x.status === 'open'; }); var tp = o.filter(function (x) { return x.type === 'tp'; })[0], sl = o.filter(function (x) { return x.type === 'sl'; })[0];
        return '<tr data-pm="' + esc(p.market) + '"><td><button class="mk" type="button" data-go="' + esc(p.market) + '">' + esc(m ? m.label : p.market) + '</button><span class="sub">' + (p.sz > 0 ? 'Long' : 'Short') + ' · ' + p.lev + '× Cross</span>' + stBadge(mst(p.market)) + '</td><td class="num ' + (p.sz > 0 ? 'up' : 'dn') + '">' + (p.sz > 0 ? '' : '−') + fsz(Math.abs(p.sz), p.market) + ' ' + esc(m ? m.sym : '') + '</td><td class="num" data-c="val">' + fusd(p.value) + '</td><td class="num">' + fpx(p.entry, p.market) + '</td><td class="num" data-c="mark">' + fpx(p.mark, p.market) + '</td><td class="num">' + (p.liqPx ? fpx(p.liqPx, p.market) : '—') + '</td><td class="num">' + fusd(p.margin) + '</td><td class="num" data-c="pnl"><span class="' + cls(p.upnl) + '">' + fusd(p.upnl, true) + ' (' + fpct(p.roe, true) + ')</span></td><td class="num">' + tpTxt(p) + ' / ' + (sl ? fpx(sl.trig, p.market) + (sl.trail ? ' (Trailing)' : '') : '—') + '</td><td><button class="lk" type="button" data-close="' + esc(p.market) + '"' + (canClose() && mst(p.market) !== 'halted' ? '' : ' disabled') + '>Market Close</button></td></tr>'; }).join('') + '</tbody></table>';
  }
  function tickPositions() { var L = live(); if (!L || S.btab !== 'positions') return; L.P.forEach(function (p) { var r = D.querySelector('tr[data-pm="' + p.market + '"]'); if (!r) return; r.querySelector('[data-c=val]').textContent = fusd(p.value); r.querySelector('[data-c=mark]').textContent = fpx(p.mark, p.market); r.querySelector('[data-c=pnl]').innerHTML = '<span class="' + cls(p.upnl) + '">' + fusd(p.upnl, true) + ' (' + fpct(p.roe, true) + ')</span>'; }); }
  function orderRows() {
    if (!S.me) return '<div class="empty">Sign in to see your orders.</div>';
    var O = S.acct ? S.acct.orders : []; if (!O.length) return '<div class="empty">No open orders.</div>';
    return '<table class="tb">' + th(['Time', 'Market', 'Type', 'Side', 'Size', 'Filled', 'Price / Trigger', 'Reduce Only', '<span class="sr">Cancel</span>']) + '<tbody>'
      + O.map(function (o) { var m = S.by[o.market]; return '<tr><td class="num mu">' + when(o.at) + '</td><td><button class="mk" type="button" data-go="' + esc(o.market) + '">' + esc(m ? m.label : o.market) + '</button></td><td>' + typeTxt(o) + (o.status === 'waiting' ? ' <span class="badge wa">Waits for Entry</span>' : '') + '</td><td class="' + (o.side === 'buy' ? 'up' : 'dn') + '">' + (o.side === 'buy' ? 'Buy' : 'Sell') + '</td><td class="num">' + (o.sz == null ? 'Whole Position' : fsz(o.sz, o.market)) + '</td><td class="num">' + fsz(o.filled, o.market) + '</td><td class="num">' + (o.type === 'limit' ? fpx(o.px, o.market) : trigCell(o)) + '</td><td>' + (o.reduceOnly ? 'Yes' : 'No') + '</td><td><button class="lk no" type="button" data-cancel="' + o.id + '">Cancel</button></td></tr>'; }).join('') + '</tbody></table>';
  }
  function histRows() {
    if (!S.me) return '<div class="empty">Sign in to see your order history.</div>';
    var H = S.hist.orders; if (!H) return '<div class="empty">Loading…</div>'; if (!H.length) return '<div class="empty">No orders yet.</div>';
    return '<table class="tb">' + th(['Time', 'Market', 'Type', 'Side', 'Size', 'Filled', 'Price', 'Avg. Fill', 'Status']) + '<tbody>'
      + H.map(function (o) { var m = S.by[o.market]; return '<tr><td class="num mu">' + when(o.upd || o.at) + '</td><td>' + esc(m ? m.label : o.market) + '</td><td>' + typeTxt(o) + '</td><td class="' + (o.side === 'buy' ? 'up' : 'dn') + '">' + (o.side === 'buy' ? 'Buy' : 'Sell') + '</td><td class="num">' + (o.sz == null ? 'Whole Position' : fsz(o.sz, o.market)) + '</td><td class="num">' + fsz(o.filled, o.market) + '</td><td class="num">' + (o.type === 'limit' ? fpx(o.px, o.market) : o.type === 'market' ? 'Market' : trigTxt(o)) + '</td><td class="num">' + (o.avg ? fpx(o.avg, o.market) : '—') + '</td><td>' + (STATUS[o.status] || esc(o.status)) + (o.reason ? '<span class="sub" style="white-space:normal;max-width:300px;margin-left:auto">' + esc(o.reason) + '</span>' : '') + '</td></tr>'; }).join('') + '</tbody></table>';
  }
  function renderBottom() {
    var a = S.acct; var np = a ? a.sum.positions.filter(nzPos).length : 0, no = a ? a.orders.length : 0;
    $('#bt-positions').textContent = 'Positions' + (np ? ' (' + np + ')' : ''); $('#bt-orders').textContent = 'Open Orders' + (no ? ' (' + no + ')' : '');
    $('#bt-acts').innerHTML = S.btab === 'orders' && no ? '<button class="btn sm" type="button" data-cancelall="1">Cancel All</button>' : '';
    var p = $('#btpanel'); p.setAttribute('aria-labelledby', 'bt-' + S.btab);
    p.innerHTML = S.btab === 'positions' ? posRows(live()) : S.btab === 'orders' ? orderRows() : histRows();
    if (S.btab === 'history' && S.me) loadHist();
  }
  var histT = 0;
  function loadHist() { if (S.hist.loading || Date.now() - histT < 1500) return; histT = Date.now(); S.hist.loading = true; api('/api/trade/history?kind=orders').then(function (j) { S.hist.orders = j.rows; S.hist.loading = false; if (S.btab === 'history') $('#btpanel').innerHTML = histRows(); }).catch(function () { S.hist.loading = false; }); }


  // ---------- trading accounts (picker) ----------
  function curRow() { for (var i = 0; i < S.accts.length; i++) if (+S.accts[i].id === +S.acctId) return S.accts[i]; return null; }
  function isPrac() { var r = curRow(); return !r || r.kind === 'practice'; }
  function acctStatus() { return S.acct && S.acct.acct && S.acct.acct.status || 'active'; }
  // a payout on this account is open (server pay_lock): like paused, only cancels and closing; badge "Payout Review"
  function payLocked() { return !!(S.acct && S.acct.acct && S.acct.acct.payLock && acctStatus() === 'active'); }
  function shownStatus(st, lock) { return st === 'active' && lock ? 'paylock' : st; }
  function canTrade() { return !S.acct || S.acct.acct.canTrade !== false; }
  // the trader's own lock (Risk Settings, Lock Me Out included)
  function ownLock() { var p = S.acct && S.acct.acct.personal; return p && p.locked && p.lock || null; }
  // why an order on this side is refused under that lock or Close Only ('' when it is not): only a side that makes the position smaller passes
  function sideWhy(side) { if (!S.me || !canTrade() || mst(S.m) === 'halted') return ''; var L = ownLock(); if (!L && mst(S.m) !== 'close_only') return ''; var p = posIn(S.m); if (p && (p.sz > 0) !== (side === 'buy')) return ''; return L ? L.msg : 'Close Only: you can reduce or close positions in this market.'; }
  // phone: the buttons are off while the account cannot trade; the reason (a payout review, a pause, a breach) is shown above them
  function mbarSync() { var mb = $('#mbar'); if (!mb) return; var off = !!S.me && (!canTrade() || mst(S.m) === 'halted'); $$('button', mb).forEach(function (b) { var w = sideWhy(b.dataset.open); b.disabled = off || !!w; b.title = w; });
    var r = $('#mbr'); if (!r) return; var why = S.me && S.acct && !canTrade() ? S.acct.acct.reason || '' : ownLock() && (sideWhy('buy') || sideWhy('sell')) || ''; r.hidden = !why; r.textContent = why; }
  function canClose() { return canTrade() || acctStatus() === 'paused' || payLocked(); }
  // market status: the board (Halt All, per-market close_only / halted) from the markets list, boot, the stream and the account
  function mst(id) { return S.haltAll ? 'halted' : S.mst[id] || 'open'; }
  function setSt(id, st) { if (!st || st === 'open') delete S.mst[id]; else S.mst[id] = st; }
  function applyBoard(b) { if (!b) return; S.haltAll = !!b.all; var o = b.status || {}; for (var k in S.mst) if (!o[k]) delete S.mst[k]; for (var j in o) S.mst[j] = o[j]; }
  function applyRows(rows) { rows.forEach(function (m) { setSt(m.id, m.status); }); }
  function stBadge(st) { return st === 'halted' ? ' <span class="badge no">Halted</span>' : st === 'close_only' ? ' <span class="badge wa">Close Only</span>' : ''; }
  function waitList() { var r = curRow(); if (!r || r.kind === 'practice' || !r.checksWait) return ''; var ids = (r.markets || []).filter(function (x) { return x.status === 'halted'; }).map(function (x) { return x.id; }); if (S.haltAll && S.acct && S.acct.sum) ids = S.acct.sum.positions.map(function (p) { return p.market; }); return ids.map(function (id) { return S.by[id] ? S.by[id].label : id; }).join(', '); }
  function refreshBoard() { api('/api/trade/markets').then(function (j) { S.haltAll = !!j.haltAll; applyRows(j.markets); dirty.list = 1; dirty.q = 1; }).catch(function () { /* next time */ }); }
  function acctLabel() { var r = curRow(); return r ? r.label : 'Practice'; }
  var STAT = { active: ['Active', ''], paylock: ['Payout Review', 'wa'], paused: ['Paused', 'wa'], breached: ['Breached', 'no'], passed: ['Passed', ''], closed: ['Closed', 'no'], liquidated: ['Liquidated', 'no'] };
  function statBadge(st) { var x = STAT[st] || [String(st || 'Active'), 'wa']; return '<span class="badge ' + x[1] + '">' + esc(x[0]) + '</span>'; }
  var listT = 0;
  function loadAccts(cb) { if (!S.me) return; api('/api/trade/accounts').then(function (j) { S.accts = j.accounts || []; S.practiceId = j.practice; dirty.acct = 1; if (cb) cb(); }).catch(function () { /* next time */ }); }
  // At most one account-list read every 4 s, and never a dropped one: a change inside the 4 s (a close, a breach, a pass, a new
  // Phase 2) gets one read when the 4 s are up, so the rules card and the account switcher always end on the server's figures.
  var listTimer = 0;
  function listSoon() { if (!S.me) return; var wait = 4000 - (Date.now() - listT); if (wait <= 0) { clearTimeout(listTimer); listTimer = 0; listT = Date.now(); loadAccts(); return; } if (!listTimer) listTimer = setTimeout(function () { listTimer = 0; listT = Date.now(); loadAccts(); }, wait); }
  function saveChoice() { if (!S.me) return; var m = LS.get('acct_by', {}); m[S.me.tid] = S.acctId; LS.set('acct_by', m); LS.set('acct_who', S.me.tid); }
  // Engine (PTE) accounts trade only on the new platform (Trade 2): the server serves it for ?acct=<engine account> whatever the
  // version switch. toT2 opens it, at most once a minute per account, so a missing Trade 2 build cannot loop; false: not opened.
  var T2_GONE = 'This account trades on the new platform, which could not open right now.';
  function isEng(id) { for (var i = 0; i < S.accts.length; i++) if (+S.accts[i].id === +id) return S.accts[i].engine === 'pte'; return false; }
  function toT2(id) {
    var k = 'fs_t2_try', t = 0; try { var v = JSON.parse(sessionStorage.getItem(k) || '{}'); if (+v.id === +id) t = +v.t || 0; } catch (e) { /* ignore */ }
    if (Date.now() - t < 60000) return false;
    try { sessionStorage.setItem(k, JSON.stringify({ id: +id, t: Date.now() })); } catch (e) { return false; }
    location.replace(location.pathname + '?acct=T' + (+id)); return true;
  }
  // the newest active evaluation or funded account that is not on the engine, else Practice
  function nonEngAcct() { var b = null; S.accts.forEach(function (r) { if (r.engine !== 'pte' && r.kind !== 'practice' && r.status === 'active' && (!b || new Date(r.createdAt) > new Date(b.createdAt))) b = r; }); return b ? b.id : S.practiceId; }
  function switchAcct(id) {
    id = +id; if (!S.me || id === +S.acctId) return; var old = S.acctId;
    if (isEng(id)) { S.acctId = id; saveChoice(); if (toT2(id)) return; S.acctId = old; saveChoice(); toast(T2_GONE + ' Try again in a minute.', 'no'); return; } S.acctId = id; saveChoice(); S.acct = null; S.lim = null; S.hist.orders = null; S.tk.err = ''; S.tk.cid = null; S.tk.sz = '';
    renderAcctTop(); renderBottom(); renderTicket(); connect();
    api('/api/trade/account').then(function (a) { if (+id !== +S.acctId) return; S.acct = a; dirty.acct = 1; loadLim(); }).catch(function (e) { if (+id !== +S.acctId) return; if (e.status === 404) { toast('That account is not available any more.', 'no'); S.acctId = old; saveChoice(); loadAccts(function () { switchAcct(S.practiceId); }); } else toast(e.message, 'no'); });
    loadAccts();
  }
  function rulesHtml() {
    var r = curRow(); var R = r && r.rules; if (!R || !R.left) return '';
    var L = live(); var rows = [];
    var st = r.status || acctStatus(); if (st === 'breached' || st === 'closed' || st === 'passed' || st === 'liquidated') { var lb = { breached: 'Account Closed (Breached)', closed: 'Account Closed', passed: 'Account Passed', liquidated: 'Account Closed' }[st]; return '<div class="rules" aria-label="Account rules"><div class="trow"><span>Status</span><b class="num ' + (st === 'passed' ? '' : 'dn') + '">' + lb + '</b></div></div>'; }
    var line = function (k, v, c) { rows.push('<div class="trow"><span>' + k + '</span><b class="num ' + (c || '') + '">' + v + '</b></div>'); };
    if (R.left.target != null) line('Profit Target Left', fusd(R.left.target));
    if (R.left.daily != null) line('Daily Loss Left', fusd(Math.max(0, R.left.daily)), R.left.daily <= 0 ? 'dn' : '');
    if (R.left.max != null) line('Max Loss Left', fusd(Math.max(0, R.left.max)), R.left.max <= 0 ? 'dn' : '');
    return rows.length ? '<div class="rules" aria-label="Account rules">' + rows.join('') + '</div>' : '';
  }

  // ---------- order ticket ----------
  // this account's limits for the market (/api/trade/limits): highest leverage (thin markets and prop classes lower), position limit
  function limNow() { return S.lim && S.lim.market === S.m ? S.lim : null; }
  function capLev() { var m = ins(); if (!m) return 1; var l = limNow(); return l && l.maxLev != null ? Math.max(1, Math.min(m.maxLev, l.maxLev)) : m.maxLev; }
  function loadLim() { var id = S.m, ac = S.acctId; if (!id) return; api('/api/trade/limits?m=' + encodeURIComponent(id)).then(function (j) { if (id !== S.m || ac !== S.acctId) return; S.lim = j; if (!S.tk.busy && !$('#tick').contains(D.activeElement)) renderTicket(); else ticketEst(); }).catch(function () { /* tried again with the ticker */ }); }
  function lev() { var m = ins(); if (!m) return 1; var mx = capLev(); var L = S.acct ? S.acct.acct.lev[S.m] : S.localLev[S.m]; var d = S.acct ? S.acct.defaultLev : 10; return Math.max(1, Math.min(mx, parseInt(L, 10) || Math.min(d, mx))); }
  function refPx() { var t = S.tk; var q = S.q || {}; if (t.type === 'limit' && +t.px > 0) return +t.px; return (t.side === 'buy' ? q.ask : q.bid) || q.mid || S.mids[S.m]; }
  function sizeCoin() { var v = +S.tk.sz; if (!(v > 0)) return 0; return S.tk.unit === 'usd' ? v / (refPx() || 1) : v; }
  function walkBook(sz, side) { var b = S.book; if (!b || !(sz > 0)) return null; var L = side === 'buy' ? b.asks : b.bids; var left = sz, n = 0, f = 0; for (var i = 0; i < L.length && left > 1e-12; i++) { var t = Math.min(left, L[i][1]); n += t * L[i][0]; f += t; left -= t; } return f > 0 ? { avg: n / f, best: L[0][0], short: left > 1e-12 } : null; }
  // a position whose size rounds to 0 at its market's size decimals is dust (left by partial fills before the server kept sizes on
  // the step; the server clears it): not shown and not used
  function nzPos(p) { var i = S.by[p.market]; var d = i && i.szDec != null ? i.szDec : 8; return Math.abs(+p.sz) * Math.pow(10, d) >= 0.5; }
  function posIn(id) { var a = S.acct; if (!a) return null; return a.sum.positions.filter(function (p) { return p.market === id && nzPos(p); })[0] || null; }
  function maxSize() { var L = live(); var px = refPx(); if (!L || !(px > 0)) return 0; var fee = feesOf(ins()).taker / 1e4; var m = Math.max(0, L.free) / (1 / lev() + fee) / px; var p = posIn(S.m); if (p && (p.sz > 0) !== (S.tk.side === 'buy')) m += Math.abs(p.sz); if (S.tk.ro) m = p && (p.sz > 0) !== (S.tk.side === 'buy') ? Math.abs(p.sz) : 0;
    var l = limNow(); if (!S.tk.ro && l && l.oiCap != null) { var same = p ? ((p.sz > 0) === (S.tk.side === 'buy') ? Math.abs(p.sz) : -Math.abs(p.sz)) : 0; m = Math.min(m, Math.max(0, l.oiCap - same)); }
    return m; }
  function renderTicket() {
    var t = S.tk; var m = ins(); var el = $('#tick'); if (!m) return;
    var signed = !!S.me; var off = signed && !canTrade(); var roOnly = off && (acctStatus() === 'paused' || (payLocked() && !!posIn(S.m))); var tst = signed ? mst(S.m) : 'open'; var hal = tst === 'halted'; var co = tst === 'close_only'; var dis = (off && !roOnly) || hal; var lk = signed && !off && !!ownLock(); var no = sideWhy(t.side); if (roOnly || co || lk) { if (!t.roF) { t.roF = 1; t.roPrev = t.ro; } t.ro = true; } else if (t.roF) { t.roF = 0; t.ro = !!t.roPrev; } var buy = t.side === 'buy'; var unit = t.unit === 'usd' ? 'USD' : esc(m.sym);
    el.innerHTML = '<span class="grab" aria-hidden="true"></span><div class="sheet-h"><h2>' + (buy ? 'Buy / Long ' : 'Sell / Short ') + esc(m.label) + '</h2><button class="ibtn" type="button" data-sheet-close aria-label="Close Order Ticket">' + ICON.close + '</button></div>'
      + (S.haltAll ? '<p class="mbn no" role="status">Trading Is Halted on All Markets. You can cancel orders only.</p>' : hal ? '<p class="mbn no" role="status">Trading Halted: you can cancel orders only.</p>' : co ? '<p class="mbn co" role="status">Close Only: you can reduce or close positions in this market.</p>' : '')
      + '<div class="seg" role="radiogroup" aria-label="Order type"><button type="button" role="radio" data-type="market" aria-checked="' + (t.type === 'market') + '">Market</button><button type="button" role="radio" data-type="limit" aria-checked="' + (t.type === 'limit') + '">Limit</button></div>'
      + '<div class="seg side" role="radiogroup" aria-label="Side"><button type="button" role="radio" class="b" data-side="buy" aria-checked="' + buy + '"' + offAttr(sideWhy('buy')) + '>Buy / Long</button><button type="button" role="radio" class="s" data-side="sell" aria-checked="' + !buy + '"' + offAttr(sideWhy('sell')) + '>Sell / Short</button></div>'
      + '<div class="trow"><span>Margin · Leverage</span><button type="button" class="levb" id="levb"' + (off || hal ? ' disabled' : '') + ' aria-haspopup="dialog" aria-expanded="false" aria-label="Leverage ' + lev() + ' times, cross margin. Change leverage">Cross · ' + lev() + '×</button></div>'
      + thinNote()
      + '<div class="trow"><span>Available to Trade</span><b class="num" id="tk-avail">—</b></div><div class="trow"><span>Current Position</span><b class="num" id="tk-pos">—</b></div>'
      + (t.type === 'limit' ? '<div class="fld"><label for="tk-px">Limit Price (USD)</label><div class="inp"><input id="tk-px" inputmode="decimal" autocomplete="off" value="' + esc(t.px) + '"><button type="button" class="u" id="tk-mid">Mid</button></div></div>' : '')
      + '<div class="fld"><label for="tk-sz">Amount (' + unit + ')</label><div class="inp"><input id="tk-sz" inputmode="decimal" autocomplete="off" placeholder="0" value="' + esc(t.sz) + '"><button type="button" class="u" id="tk-unit" aria-label="Switch amount to ' + (t.unit === 'usd' ? esc(m.sym) : 'USD') + '">' + unit + '</button></div></div>'
      + '<input type="range" id="tk-rng" min="0" max="100" step="1" value="0" aria-label="Amount as a percentage of the maximum size"' + (signed && !dis ? '' : ' disabled') + '>'
      + '<div class="pcts" role="group" aria-label="Amount presets">' + [25, 50, 75, 100].map(function (p) { return '<button type="button" data-pct="' + p + '"' + (signed && !dis ? '' : ' disabled') + '>' + (p === 100 ? 'Max' : p + '%') + '</button>'; }).join('') + '</div>'
      + '<label class="chk"><input type="checkbox" id="tk-ro"' + (t.ro ? ' checked' : '') + (roOnly || co || lk ? ' disabled' : '') + '> Reduce Only</label>'
      + '<label class="chk"><input type="checkbox" id="tk-tpsl"' + (t.tpsl ? ' checked' : '') + (t.ro ? ' disabled' : '') + '> Take Profit / Stop Loss</label>'
      + (t.tpsl && !t.ro ? '<div class="tpsl"><div class="fld"><label for="tk-tp">Take Profit</label><div class="inp"><input id="tk-tp" inputmode="decimal" autocomplete="off" placeholder="Price" value="' + esc(t.tp) + '"></div></div><div class="fld"><label for="tk-sl">Stop Loss</label><div class="inp"><input id="tk-sl" inputmode="decimal" autocomplete="off" placeholder="Price" value="' + esc(t.sl) + '"></div></div></div>' : '')
      + (off ? '<p class="note" role="status">' + esc(S.acct.acct.reason || 'This account cannot trade right now.') + '</p>' : '')
      + (signed && !off && S.acct && S.acct.acct.personal && S.acct.acct.personal.locked && S.acct.acct.personal.lock ? '<p class="note" role="status">' + esc(S.acct.acct.personal.lock.msg) + '</p>' : '')
      + '<div class="err" id="tk-err" role="alert">' + esc(t.err) + '</div>'
      + (signed ? '<button type="button" class="sub-btn ' + (buy ? 'b' : 's') + '" id="tk-go"' + (t.busy || dis ? ' disabled' : offAttr(no)) + '>' + (hal ? 'Trading Halted' : off && !roOnly ? (payLocked() ? 'Trading Paused for Payout Review' : 'Trading Unavailable') : no ? (lk ? 'New Trades Locked' : 'Close Only') : t.busy ? 'Placing Order…' : (buy ? 'Buy / Long ' : 'Sell / Short ') + esc(m.sym)) + '</button>'
        : '<div class="signed-out"><p>Watch any market now. Sign in to trade it with a free $50,000 Practice account.</p><a class="btn pri" style="height:48px" href="' + esc(S.links.login || '/login') + '">Sign In to Trade</a><a class="btn" href="' + esc(S.links.checkout || '/') + '">Get an Account</a>' + (S.v2 ? '<a class="btn sm" href="?v=2">Try The New Platform</a>' : '') + '</div>')
      + '<div class="summ"><div class="trow"><span>Order Value</span><b class="num" id="s-val">—</b></div><div class="trow"><span>Margin Required</span><b class="num" id="s-mrg">—</b></div><div class="trow"><span>Max Size</span><b class="num" id="s-max">—</b></div><div class="trow"><span>Max Leverage</span><b class="num" id="s-mlev">—</b></div>' + (limNow() && limNow().oiCap != null ? '<div class="trow"><span>Position Limit</span><b class="num" id="s-plim">—</b></div>' : '') + '<div class="trow"><span>Est. Slippage</span><b class="num" id="s-slip">—</b></div><div class="trow"><span>Est. Fee</span><b class="num" id="s-fee">—</b></div></div>'
      + '<div id="tk-acard">' + acard() + '</div>'
      + '<div class="foot">Simulated trading: no real money and no orders on any exchange. Fills use live public market data, with slippage modelled on the order book: orders that take liquidity fill on the book about ' + ((limNow() && limNow().execDelayMs) || 300) / 1000 + ' s after you place them, and size you took in the last few seconds is not offered to you again. Charts by <a href="https://www.tradingview.com/" rel="noopener">TradingView</a> Lightweight Charts™ (<a href="/static/lwc-LICENSE.txt">Licence</a>).</div>';
    ticketEst(); mbarSync();
  }
  function offAttr(why) { return why ? ' disabled title="' + esc(why) + '"' : ''; }
  function thinNote() { var l = limNow(); if (!l || !l.thin) return ''; return '<p class="note" role="note" id="tk-thin">Thin market: leverage up to ' + l.thinMaxLev + '×' + (l.thinOiPct != null ? ' and a position limit of ' + l.thinOiPct + '% of open interest' : '') + '.</p>'; }
  // The account card (balance, margin, rules) inside the ticket, redrawn on its own while focus is in the ticket (the ticket itself is
  // not redrawn then, so a typed size is kept): after a reset, a close, a breach or a pass it shows the server's figures. Focus on its
  // Reset button is kept.
  function acardSync() { var w = $('#tk-acard'); if (!w) return; var a = D.activeElement; var inCard = w.contains(a); if (inCard && !(a.dataset && a.dataset.reset)) return; w.innerHTML = acard(); if (inCard) { var b = w.querySelector('[data-reset]'); if (b) b.focus(); } }
  function acard() {
    if (!S.acct) return '';
    var a = S.acct; var L = live(); var st = a.acct.status; var liq = st === 'liquidated'; var prac = isPrac();
    return '<div class="acard"><h3><span>' + esc(acctLabel()) + '</span>' + statBadge(shownStatus(st, a.acct.payLock)) + '</h3>'
      + '<div class="trow"><span>Balance</span><b class="num">' + fusd(a.sum.balance) + '</b></div><div class="trow"><span>Account Value</span><b class="num" id="ac-eq">' + fusd(L.eq) + '</b></div><div class="trow"><span>Margin Used</span><b class="num">' + fusd(a.sum.used) + '</b></div><div class="trow"><span>Free Margin</span><b class="num" id="ac-free">' + fusd(L.free) + '</b></div>'
      + rulesHtml()
      + (waitList() ? '<p class="note" role="status">Rule checks wait while ' + esc(waitList()) + (waitList().indexOf(',') >= 0 ? ' are' : ' is') + ' halted. You can only reduce positions.</p>' : '')
      + (a.acct.canTrade === false && a.acct.reason ? '<p class="note" role="status">' + esc(a.acct.reason) + '</p>' : '')
      + (liq && prac ? '<p class="err" style="margin:0">This account was liquidated. Reset it to start again with ' + fusd(a.acct.start) + '.</p>' : '') + (prac ? '<button type="button" class="btn sm' + (liq ? ' pri' : '') + '" data-reset="1">Reset Practice Account</button>' : '') + '</div>';
  }
  function ticketEst() {
    var m = ins(); if (!m || !$('#s-val')) return; var t = S.tk; var sz = sizeCoin(); var px = refPx(); var L = live();
    var p = posIn(S.m); $('#tk-pos').innerHTML = p ? '<span class="' + (p.sz > 0 ? 'up' : 'dn') + '">' + (p.sz > 0 ? 'Long ' : 'Short ') + fsz(Math.abs(p.sz)) + ' ' + esc(m.sym) + '</span>' : 'None';
    $('#tk-avail').textContent = L ? fusd(Math.max(0, L.free)) : '—';
    var val = sz * (px || 0); $('#s-val').textContent = sz ? fusd(val) : '—'; $('#s-mrg').textContent = sz ? (t.ro ? '$0.00 (Reduce Only)' : fusd(val / lev())) : '—';
    $('#s-max').textContent = S.acct ? fsz(maxSize()) + ' ' + m.sym : '—';
    var l = limNow(); $('#s-mlev').textContent = capLev() + '×' + (l && l.thin ? ' (Thin Market)' : '');
    var pl = $('#s-plim'); if (pl && l && l.oiCap != null) { pl.textContent = fsz(l.oiCap) + ' ' + m.sym + (l.oiCapUsd ? ' (≈' + fbig(l.oiCapUsd) + ')' : ''); pl.title = l.oiPct + '% of open interest'; }
    var w = t.type === 'market' ? walkBook(sz, t.side) : null; $('#s-slip').textContent = w ? fpct(Math.abs(w.avg / w.best - 1)) + (w.short ? ' (Thin Book)' : '') : t.type === 'limit' ? 'None (Limit)' : '—';
    var fee = feesOf(m); var bps = t.type === 'market' ? fee.taker : fee.maker;
    $('#s-fee').textContent = sz ? fusd(val * bps / 1e4) + ' (' + (t.type === 'market' ? fee.taker + ' bps' : fee.maker + '–' + fee.taker + ' bps') + ')' : '—';
    var eq = $('#ac-eq'); if (eq && L) { eq.textContent = fusd(L.eq); $('#ac-free').textContent = fusd(L.free); }
  }
  function setPct(p) { var mx = maxSize(); var m = ins(); if (!(mx > 0) || !m) return; var f = Math.pow(10, m.szDec); var c = Math.floor(mx * p / 100 * f) / f; S.tk.sz = c > 0 ? (S.tk.unit === 'usd' ? (c * refPx()).toFixed(2) : String(c)) : ''; S.tk.cid = null; var i = $('#tk-sz'); if (i) i.value = S.tk.sz; var r = $('#tk-rng'); if (r) r.value = p; ticketEst(); }
  function submit() {
    var t = S.tk; var m = ins(); if (t.busy || !m) return;
    if (sideWhy(t.side)) return showErr(sideWhy(t.side));
    var sz = sizeCoin(); if (!(sz > 0)) return showErr('Enter an amount.');
    if (t.type === 'limit' && !(+t.px > 0)) return showErr('Enter a limit price.');
    var body = { cid: t.cid || (t.cid = cid()), market: S.m, side: t.side, type: t.type, sz: +sz.toFixed(m.szDec), reduceOnly: t.ro };
    if (t.type === 'limit') body.px = +t.px; if (t.tpsl && !t.ro) { if (t.tp) body.tp = +t.tp; if (t.sl) body.sl = +t.sl; }
    t.busy = true; t.err = ''; renderTicket();
    // a request that got no answer is sent again with the same id: the server returns the first order, never a second one
    var send = function (tries) { return api('/api/trade/order', body).catch(function (e) { if (!e.status && tries > 0) return new Promise(function (r) { setTimeout(r, 800); }).then(function () { return send(tries - 1); }); throw e; }); };
    send(1).then(function (j) {
      t.busy = false; t.cid = null; t.sz = ''; var o = j.order; var f = j.fills || [];
      var filled = f.reduce(function (s, x) { return s + x.sz; }, 0); var avg = filled ? f.reduce(function (s, x) { return s + x.sz * x.px; }, 0) / filled : null;
      // pending: the trading engine has not confirmed the order (it may or may not run); never shown as placed, the account is read again
      if (j.pending) { toast('Waiting for the trading engine: it has not confirmed this order yet, so it may or may not go through. Check Positions and Open Orders in a moment before trying again.', 'no'); renderTicket(); refreshAcct(); [1500, 4000, 10000].forEach(function (ms) { setTimeout(refreshAcct, ms); }); return; }
      toast(filled ? (o.side === 'buy' ? 'Bought ' : 'Sold ') + fsz(filled) + ' ' + m.sym + ' at ' + fpx(avg) + (o.status === 'cancelled' ? '. ' + o.reason : '') + repTxt(j.replaced) : o.status === 'open' ? 'Limit order placed: ' + (o.side === 'buy' ? 'Buy ' : 'Sell ') + fsz(o.sz) + ' ' + m.sym + ' at ' + fpx(o.px) : 'Order ' + o.status, 'ok');
      renderTicket(); refreshAcct();
    }).catch(function (e) { t.busy = false; t.cid = null; showErr(e.status === 401 ? 'Your sign-in ended. Sign in again to trade.' : e.message); });
  }
  function showErr(msg) { S.tk.err = msg; renderTicket(); }
  function refreshAcct() { if (!S.me) return; var id = S.acctId; api('/api/trade/account').then(function (a) { if (id !== S.acctId) return; S.acct = a; dirty.acct = 1; listSoon(); }).catch(function () { /* the stream brings it */ }); }

  // ---------- popovers and dialogs ----------
  var POP = null;
  function closePop(noFocus) { if (!POP) return; var back = POP.back; POP.el.remove(); POP = null; D.removeEventListener('mousedown', popOut, true); if (back) { back.setAttribute('aria-expanded', 'false'); if (!noFocus && D.contains(back)) back.focus(); } }
  function popOut(e) { if (POP && !POP.el.contains(e.target) && !POP.back.contains(e.target)) closePop(true); }
  function openPop(anchor, html, cls) { closePop(true); var el = D.createElement('div'); el.className = 'pop ' + (cls || ''); el.innerHTML = html; D.body.appendChild(el); var r = anchor.getBoundingClientRect(); var w = el.offsetWidth; el.style.top = Math.max(8, Math.min(innerHeight - el.offsetHeight - 8, r.bottom + 6)) + 'px'; el.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px'; anchor.setAttribute('aria-expanded', 'true'); POP = { el: el, back: anchor }; setTimeout(function () { D.addEventListener('mousedown', popOut, true); var f = el.querySelector('input,button,a'); if (f) f.focus(); }, 0); return el; }
  function levPop(anchor) {
    var m = ins(); var cur = lev(); var mx = capLev(); var chips = [1, 2, 3, 5, 10, 20, 25, 40].filter(function (x) { return x <= mx; }).slice(-4);
    var el = openPop(anchor, '<h4 id="lev-h">Leverage for ' + esc(m.label) + '</h4><div class="trow" style="margin-bottom:8px"><span>Cross margin · up to ' + mx + '×' + (limNow() && limNow().thin ? ' (thin market)' : '') + '</span><b class="num" id="lev-v" style="font-size:18px;color:var(--tx)">' + cur + '×</b></div><input type="range" id="lev-r" min="1" max="' + mx + '" step="1" value="' + cur + '" aria-labelledby="lev-h"><div class="pcts" style="grid-template-columns:repeat(' + chips.length + ',1fr);margin:10px 0 14px">' + chips.map(function (x) { return '<button type="button" data-lv="' + x + '">' + x + '×</button>'; }).join('') + '</div><div class="err" id="lev-err" role="alert"></div><div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="btn sm" data-levx="1">Cancel</button><button type="button" class="btn sm pri" data-levok="1">Confirm</button></div>');
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-labelledby', 'lev-h');
    var r = $('#lev-r', el); r.addEventListener('input', function () { $('#lev-v', el).textContent = r.value + '×'; });
    el.addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; if (b.dataset.lv) { r.value = b.dataset.lv; $('#lev-v', el).textContent = b.dataset.lv + '×'; } if (b.dataset.levx) closePop();
      if (b.dataset.levok) { var L = +r.value; if (!S.me) { S.localLev[S.m] = L; LS.set('lev', S.localLev); closePop(true); renderTicket(); return; }
        b.disabled = true; api('/api/trade/leverage', { market: S.m, lev: L }).then(function () { if (S.acct) S.acct.acct.lev[S.m] = L; closePop(true); renderTicket(); refreshAcct(); toast('Leverage for ' + m.label + ' set to ' + L + '×', 'ok'); }).catch(function (e2) { b.disabled = false; $('#lev-err', el).textContent = e2.message; }); } });
  }
  function acctMenu(anchor) {
    var L = live();
    var el = openPop(anchor, '<div class="meta"><b>' + esc(S.me.first || 'Your Account') + '</b>' + esc(acctLabel()) + ' · ' + (L ? fusd(L.eq) : '—') + '</div>' + (S.accts.length > 1 ? '<div class="grp" id="acct-grp">Trading Account</div>' : '') + S.accts.map(function (r) { return '<button type="button" role="menuitemradio" class="aopt" data-acct="' + r.id + '" aria-checked="' + (+r.id === +S.acctId) + '"><span class="an">' + esc(r.label) + '</span>' + (r.status !== 'active' || r.payLock ? statBadge(shownStatus(r.status, r.payLock)) : '') + '<span class="num mu">' + fusd(r.equity) + '</span></button>'; }).join('') + (isPrac() ? '<button type="button" role="menuitem" data-reset="1">Reset Practice Account</button>' : '') + (S.v2 ? '<a role="menuitem" href="?v=2' + (S.acctId ? '&acct=' + encodeURIComponent(S.acctId) : '') + '">Try The New Platform</a>' : '') + '<a role="menuitem" href="' + esc(S.links.dashboard || '/') + '">Open Dashboard</a><a role="menuitem" href="' + esc(S.links.checkout || '/') + '">Get a Funded Account</a><button type="button" role="menuitem" data-theme-m="1">' + (theme() === 'light' ? 'Dark Theme' : 'Light Theme') + '</button>', 'menu');
    el.setAttribute('role', 'menu');
    el.addEventListener('click', function (e) { var ao = e.target.closest('[data-acct]'); if (ao) { closePop(); switchAcct(ao.dataset.acct); return; } if (e.target.closest('[data-theme-m]')) { closePop(); setTheme(theme() === 'light' ? 'dark' : 'light'); } });
    el.addEventListener('keydown', function (e) { if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return; e.preventDefault(); var I = $$('[role=menuitem]', el); var i = I.indexOf(D.activeElement); I[(i + (e.key === 'ArrowDown' ? 1 : I.length - 1)) % I.length].focus(); });
  }
  function dialog(title, body, okText, okCls, onOk) {
    var bg = D.createElement('div'); bg.className = 'dlg-bg'; var back = D.activeElement;
    bg.innerHTML = '<div class="dlg" role="dialog" aria-modal="true" aria-labelledby="dlg-h" aria-describedby="dlg-p"><h2 id="dlg-h">' + esc(title) + '</h2><p id="dlg-p">' + body + '</p><div class="err" id="dlg-err" role="alert" style="margin-bottom:10px"></div><div class="acts"><button type="button" class="btn" data-x="1">Cancel</button><button type="button" class="btn ' + (okCls || 'pri') + '" data-ok="1">' + esc(okText) + '</button></div></div>';
    D.body.appendChild(bg);
    var key = function (e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } if (e.key === 'Tab') { var f = $$('button', bg); var i = f.indexOf(D.activeElement); if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); } } };
    var close = function () { bg.remove(); D.removeEventListener('keydown', key, true); if (back && back.focus && D.contains(back)) back.focus(); };
    D.addEventListener('keydown', key, true); $('[data-x]', bg).focus();
    bg.addEventListener('click', function (e) { if (e.target === bg || e.target.closest('[data-x]')) return close(); var ok = e.target.closest('[data-ok]'); if (ok) { ok.disabled = true; Promise.resolve().then(onOk).then(close).catch(function (er) { ok.disabled = false; $('#dlg-err', bg).textContent = er.message; }); } });
  }
  function resetDlg() { closePop(true); if (!isPrac()) return; dialog('Reset Practice Account?', 'Every open order is cancelled and every position is removed. Your balance goes back to ' + fusd(S.acct ? S.acct.acct.start : 50000) + '.', 'Reset Account', 'dangerous', function () { return api('/api/trade/reset', { confirm: 'RESET' }).then(function (a) { S.acct = a; S.hist.orders = null; dirty.acct = 1; toast('Practice account reset to ' + fusd(a.sum.balance), 'ok'); }); }); }

  // ---------- market list (virtualized: only the rows in view are in the page) ----------
  var ML = { open: false, rows: [], act: 0, sort: LS.get('sort', { k: 'vol', d: -1 }), q: '' };
  var RH = 44;
  function listRows() {
    var q = ML.q.trim().toLowerCase(); var A;
    if (q) A = S.markets.filter(function (m) { return (m.label + ' ' + m.name + ' ' + m.id).toLowerCase().indexOf(q) >= 0; });
    else if (S.cat === 'trending') A = S.trending.map(function (id) { return S.by[id]; }).filter(Boolean);
    else if (S.cat === 'fav') A = S.markets.filter(function (m) { return S.fav.indexOf(m.id) >= 0; });
    else A = S.markets.filter(function (m) { return m.cat === S.cat; });
    var k = ML.sort.k, d = ML.sort.d; var val = function (m) { return k === 'label' ? m.label : k === 'mid' ? S.mids[m.id] || 0 : k === 'chg' ? chg(m.id) || 0 : m.vol || 0; };
    return A.slice().sort(function (a, b) { var va = val(a), vb = val(b); return (va > vb ? 1 : va < vb ? -1 : 0) * d; });
  }
  function renderList(keepAct) {
    if (!ML.open) return; ML.rows = listRows(); if (!keepAct) ML.act = Math.max(0, ML.rows.findIndex(function (m) { return m.id === S.m; }));
    $('#ml-in').style.height = Math.max(ML.rows.length * RH, 1) + 'px';
    $('#ml-title').textContent = ML.q ? 'Search Results' : (CATS.filter(function (c) { return c[0] === S.cat; })[0] || [0, 'Markets'])[1];
    $$('.mcols [data-sort]').forEach(function (b) { b.setAttribute('aria-sort', b.dataset.sort === ML.sort.k ? (ML.sort.d > 0 ? 'ascending' : 'descending') : 'none'); });
    drawRows();
  }
  function drawRows() {
    var vp = $('#ml-vp'), inn = $('#ml-in'); var inp = $('#ml-q');
    if (!ML.rows.length) { inn.innerHTML = '<div class="empty">' + (S.cat === 'fav' && !ML.q ? 'No favourites yet. Press the star next to a market to add it here.' : 'No markets match.') + '</div>'; inp.removeAttribute('aria-activedescendant'); return; }
    var top = vp.scrollTop, h = vp.clientHeight || 600; var a = Math.max(0, Math.floor(top / RH) - 4), b = Math.min(ML.rows.length, Math.ceil((top + h) / RH) + 4); var out = '';
    for (var i = a; i < b; i++) { var m = ML.rows[i]; var c = chg(m.id); var f = S.fav.indexOf(m.id) >= 0;
      out += '<div class="mrow' + (i === ML.act ? ' act' : '') + (m.id === S.m ? ' cur' : '') + '" role="option" id="mo-' + i + '" aria-selected="' + (i === ML.act) + '" aria-label="' + esc(m.label + ', ' + m.name) + '" data-pick="' + esc(m.id) + '" style="top:' + (i * RH) + 'px"><button type="button" class="star" data-fav="' + esc(m.id) + '" aria-pressed="' + f + '" aria-label="Favourite ' + esc(m.label) + '" tabindex="-1">' + (f ? ICON.starOn : ICON.starOff) + '</button><span class="nm"><b>' + esc(m.label) + stBadge(mst(m.id)) + '</b><span>' + esc(m.name) + ' · ' + m.maxLev + '×</span></span><span class="num">' + fpx(S.mids[m.id], m.id) + '</span><span class="num ' + cls(c) + '">' + fpct(c, true) + '</span><span class="num mu">' + fbig(m.vol) + '</span></div>'; }
    inn.innerHTML = out; if (ML.rows[ML.act]) inp.setAttribute('aria-activedescendant', 'mo-' + ML.act);
  }
  function openList(cat, focus) {
    if (cat) S.cat = cat; ML.open = true; ML.q = ''; $('#mlist').classList.add('on'); $('#scrim').classList.add('on'); $('#ml-q').value = '';
    $$('.rail [data-cat]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.cat === S.cat)); }); $$('[data-mcat]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.mcat === S.cat)); });
    $('#mpick').setAttribute('aria-expanded', 'true'); var vp = $('#ml-vp'); vp.scrollTop = 0; renderList(); if (ML.act * RH > vp.clientHeight - RH) { vp.scrollTop = ML.act * RH - 2 * RH; drawRows(); }
    if (focus !== false) setTimeout(function () { $('#ml-q').focus(); }, 30);
  }
  function closeList(back) { if (!ML.open) return; ML.open = false; $('#mlist').classList.remove('on'); $('#scrim').classList.remove('on'); $$('.rail [data-cat]').forEach(function (b) { b.setAttribute('aria-pressed', 'false'); }); $('#mpick').setAttribute('aria-expanded', 'false'); if (back !== false) $('#mpick').focus(); }
  function listKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeList(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); ML.act = Math.max(0, Math.min(ML.rows.length - 1, ML.act + (e.key === 'ArrowDown' ? 1 : -1))); var vp = $('#ml-vp'); var y = ML.act * RH; if (y < vp.scrollTop) vp.scrollTop = y; else if (y + RH > vp.scrollTop + vp.clientHeight) vp.scrollTop = y + RH - vp.clientHeight; drawRows(); }
    if (e.key === 'Enter') { e.preventDefault(); var m = ML.rows[ML.act]; if (m) { closeList(); pick(m.id); } }
    // Alt+F: add or remove the highlighted market from favourites
    if ((e.key === 'f' || e.key === 'F') && e.altKey) { var m2 = ML.rows[ML.act]; if (m2) { e.preventDefault(); toggleFav(m2.id); } }
  }
  function toggleFav(id) { var i = S.fav.indexOf(id); if (i >= 0) S.fav.splice(i, 1); else S.fav.push(id); LS.set('fav', S.fav); renderList(true); toast((i >= 0 ? 'Removed from' : 'Added to') + ' favourites: ' + (S.by[id] || {}).label); }

  // ---------- market switching and the stream ----------
  var tickerT = null;
  function pathFor(id) { return (/^\/trade(\/|$)/.test(location.pathname) ? '/trade/' : '/') + id; }
  function pick(id, first) {
    if (!S.by[id]) id = S.by['BTC-PERP'] ? 'BTC-PERP' : S.trending[0]; if (!id) return;
    if (id === S.m && !first) return; S.m = id; LS.set('m', id);
    try { history.replaceState(null, '', pathFor(id)); } catch (e) { /* ignore */ }
    S.q = null; S.book = null; S.lim = null; S.trades = []; S.hi = S.lo = null; S.tickN = 0; CH.retry = 0; S.tk.px = ''; S.tk.sz = ''; S.tk.err = ''; S.tk.cid = null; S.halted = false;
    $('#obpanel').innerHTML = ''; dirty.q = dirty.book = dirty.trades = 1; renderTicket(); renderTop(); loadCandles(); connect(); ticker(); drawLines();
  }
  // 24h high and low come from the server's cache once our stream watches the market, so an empty answer is asked again soon
  function ticker() { clearTimeout(tickerT); var id = S.m; var next = 60000; loadLim(); api('/api/trade/ticker?m=' + encodeURIComponent(id)).then(function (j) { if (id !== S.m) return; S.hi = j.high; S.lo = j.low; if (!S.q) S.q = j.q; if (j.q) { S.halted = !!j.q.halted; S.haltWhy = j.q.haltWhy; } dirty.q = 1; if (j.high == null && (S.tickN = (S.tickN || 0) + 1) <= 10) { clearTimeout(tickerT); tickerT = setTimeout(ticker, 3000); } else if (j.high != null) S.tickN = 0; }).catch(function () { /* tried again below */ }); tickerT = setTimeout(ticker, next); }
  var ES = null; var lastMsg = 0;
  function connect() {
    if (ES) ES.close(); S.live = false; dirty.q = 1;
    var es = ES = new EventSource('/api/trade/stream?m=' + encodeURIComponent(S.m) + '&iv=' + S.iv + (S.acctId ? '&acct=' + S.acctId : ''));
    var on = function (n, f) { es.addEventListener(n, function (e) { if (es !== ES) return; lastMsg = Date.now(); var d; try { d = JSON.parse(e.data); } catch (x) { return; } f(d); }); };
    // the market this stream carries, from hello: quote, book, trades and candles for any other market (or before hello) are ignored
    var want = S.m; var mine = function (d) { return es.m === want && want === S.m && !(d && d.id && d.id !== want) && !(d && d.m && d.m !== want); };
    on('hello', function (d) { es.m = d.market || null; S.live = true; S.feed = d.feed; dirty.q = 1; if (es.m !== want) { S.live = false; $('#chart-msg').textContent = 'Prices for this market are not available on this account.'; $('#chart-msg').hidden = false; toast('Prices for ' + ((S.by[want] || {}).label || want) + ' are not available on this account. Pick another market.', 'no'); } });
    on('q', function (d) { if (!mine(d)) return; S.q = d; if (d.status) setSt(S.m, d.status); S.halted = !!d.halted; S.haltWhy = d.haltWhy; if (d.mid) { S.mids[S.m] = d.mid; barFromMid(d.mid); } dirty.q = 1; });
    on('book', function (d) { if (!mine(d)) return; S.book = d; dirty.book = 1; });
    on('trades', function (d) { if (!mine()) return; S.trades = S.trades.concat(d).slice(-80); dirty.trades = 1; });
    on('candle', function (d) { if (!mine()) return; barFromCandle(d); });
    on('mids', function (d) { for (var k in d) S.mids[k] = d[k]; dirty.list = 1; });
    on('status', function (d) { if (d.id === S.m) { S.halted = d.halted; S.haltWhy = d.why; if (d.status) setSt(S.m, d.status); dirty.q = 1; refreshBoard(); } });
    on('acct', function (d) { if (S.acctId && d.acct && d.acct.id != null && +d.acct.id !== +S.acctId) return; S.acct = d; applyBoard(d.markets); dirty.acct = 1; listSoon(); });
    on('signedout', function () { S.me = null; S.acct = null; dirty.acct = 1; renderTicket(); });
    es.onerror = function () { if (es === ES) { S.live = false; dirty.q = 1; } };
  }

  // ---------- events ----------
  function tabKeys(list, attr, cb) { list.addEventListener('keydown', function (e) { if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return; var T = $$('[role=tab]', list); var i = T.indexOf(D.activeElement); if (i < 0) return; var n = T[(i + (e.key === 'ArrowRight' ? 1 : T.length - 1)) % T.length]; n.focus(); cb(n.dataset[attr]); }); }
  function selTab(list, attr, v) { $$('[role=tab]', list).forEach(function (b) { var on = b.dataset[attr] === v; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; }); }
  function setBtab(v) { S.btab = v; selTab($('#botp .tabs'), 'btab', v); renderBottom(); }
  function setObtab(v) { S.obtab = v; selTab($('.bookp .tabs'), 'obtab', v); $('#obpanel').innerHTML = ''; $('#obpanel').setAttribute('aria-labelledby', 'ob-' + v); renderOB(); }
  function setMtab(v) { S.mtab = v; $('#body').dataset.mtab = v; selTab($('.mtabs'), 'mtab', v); if (v === 'book') { $('#obpanel').innerHTML = ''; renderOB(); } if (v === 'trade') renderBottom(); }
  var sheetBack = null;
  function openSheet(side) { if (side) S.tk.side = side; sheetBack = D.activeElement; renderTicket(); var t = $('#tick'); t.classList.add('sheet'); $('#sheet-bg').classList.add('on'); t.setAttribute('role', 'dialog'); t.setAttribute('aria-modal', 'true'); setTimeout(function () { var f = $('#tk-sz') || $('#tick button'); if (f) f.focus(); }, 30); }
  function closeSheet() { var t = $('#tick'); if (!t.classList.contains('sheet')) return; t.classList.remove('sheet'); $('#sheet-bg').classList.remove('on'); t.removeAttribute('role'); t.removeAttribute('aria-modal'); if (sheetBack && D.contains(sheetBack)) sheetBack.focus(); }
  function bind() {
    $('#theme').addEventListener('click', function () { setTheme(theme() === 'light' ? 'dark' : 'light'); });
    $('#mpick').addEventListener('click', function () { if (ML.open) closeList(); else openList(null); });
    $('.rail').addEventListener('click', function (e) { var b = e.target.closest('[data-cat]'); if (!b) return; if (ML.open && S.cat === b.dataset.cat) closeList(false); else openList(b.dataset.cat); });
    $('.mcats').addEventListener('click', function (e) { var b = e.target.closest('[data-mcat]'); if (!b) return; S.cat = b.dataset.mcat; ML.q = ''; $('#ml-q').value = ''; $$('[data-mcat]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); $('#ml-vp').scrollTop = 0; renderList(); });
    $('#ml-close').addEventListener('click', function () { closeList(); }); $('#scrim').addEventListener('click', function () { closeList(false); });
    $('#ml-q').addEventListener('input', function (e) { ML.q = e.target.value; $('#ml-vp').scrollTop = 0; renderList(); ML.act = 0; drawRows(); });
    $('#ml-q').addEventListener('keydown', listKey);
    var raf = 0; $('#ml-vp').addEventListener('scroll', function () { if (!raf) raf = requestAnimationFrame(function () { raf = 0; drawRows(); }); });
    $('#ml-in').addEventListener('click', function (e) { var f = e.target.closest('[data-fav]'); if (f) { e.stopPropagation(); toggleFav(f.dataset.fav); return; } var r = e.target.closest('[data-pick]'); if (r) { closeList(); pick(r.dataset.pick); } });
    $('.mcols').addEventListener('click', function (e) { var b = e.target.closest('[data-sort]'); if (!b) return; var k = b.dataset.sort; ML.sort = { k: k, d: ML.sort.k === k ? -ML.sort.d : k === 'label' ? 1 : -1 }; LS.set('sort', ML.sort); renderList(true); });
    $('.ctool').addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; if (b.dataset.iv) { S.iv = b.dataset.iv; LS.set('iv', S.iv); ivBtns(); loadCandles(); connect(); } if (b.dataset.tool) setTool(b.dataset.tool); });
    tabKeys($('.bookp .tabs'), 'obtab', setObtab); $('.bookp .tabs').addEventListener('click', function (e) { var b = e.target.closest('[data-obtab]'); if (b) setObtab(b.dataset.obtab); });
    tabKeys($('#botp .tabs'), 'btab', setBtab); $('#botp .tabs').addEventListener('click', function (e) { var b = e.target.closest('[data-btab]'); if (b) setBtab(b.dataset.btab); var c = e.target.closest('[data-cancelall]'); if (c) { c.disabled = true; api('/api/trade/cancel-all', {}).then(function (j) { toast('Cancelled ' + j.cancelled + ' order' + (j.cancelled === 1 ? '' : 's'), 'ok'); refreshAcct(); }).catch(function (er) { toast(er.message, 'no'); c.disabled = false; }); } });
    tabKeys($('.mtabs'), 'mtab', setMtab); $('.mtabs').addEventListener('click', function (e) { var b = e.target.closest('[data-mtab]'); if (b) setMtab(b.dataset.mtab); });
    $('#obpanel').addEventListener('click', function (e) { var b = e.target.closest('[data-px]'); if (!b) return; S.tk.type = 'limit'; S.tk.px = rawPx(+b.dataset.px); S.tk.cid = null; renderTicket(); if (innerWidth <= MOB) openSheet(); else { var i = $('#tk-px'); if (i) i.focus(); } });
    $('#btpanel').addEventListener('click', function (e) {
      var g = e.target.closest('[data-go]'); if (g) { pick(g.dataset.go); if (innerWidth <= MOB) setMtab('chart'); return; }
      var c = e.target.closest('[data-close]'); if (c) { c.disabled = true; var mk = c.dataset.close; api('/api/trade/close', { market: mk, cid: cid() }).then(function (j) { var f = j.fills || []; toast(f.length ? 'Closed ' + (S.by[mk] || {}).label + ' at ' + fpx(f[0].px, mk) : j.order ? 'Close order: ' + j.order.status : 'Closed ' + (S.by[mk] || {}).label, 'ok'); refreshAcct(); }).catch(function (er) { c.disabled = false; toast(er.message, 'no'); }); return; }
      var x = e.target.closest('[data-cancel]'); if (x) { x.disabled = true; api('/api/trade/cancel', { id: +x.dataset.cancel }).then(function () { toast('Order cancelled', 'ok'); refreshAcct(); }).catch(function (er) { x.disabled = false; toast(er.message, 'no'); }); }
    });
    var tk = $('#tick');
    tk.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.dataset.type) { S.tk.type = b.dataset.type; if (S.tk.type === 'limit' && !S.tk.px && S.q && S.q.mid) S.tk.px = rawPx(S.q.mid); S.tk.cid = null; renderTicket(); $('[data-type="' + S.tk.type + '"]').focus(); }
      else if (b.dataset.side) { S.tk.side = b.dataset.side; S.tk.cid = null; renderTicket(); $('[data-side="' + S.tk.side + '"]').focus(); }
      else if (b.dataset.pct) setPct(+b.dataset.pct);
      else if (b.id === 'tk-unit') { var c = sizeCoin(); S.tk.unit = S.tk.unit === 'usd' ? 'coin' : 'usd'; S.tk.sz = c ? (S.tk.unit === 'usd' ? (c * refPx()).toFixed(2) : String(+c.toFixed(ins().szDec))) : ''; renderTicket(); $('#tk-unit').focus(); }
      else if (b.id === 'tk-mid') { if (S.q && S.q.mid) { S.tk.px = rawPx(S.q.mid); $('#tk-px').value = S.tk.px; ticketEst(); } }
      else if (b.id === 'levb') levPop(b);
      else if (b.id === 'tk-go') submit();
      else if (b.dataset.reset) resetDlg();
      else if (b.hasAttribute('data-sheet-close')) closeSheet();
    });
    tk.addEventListener('input', function (e) { var id = e.target.id; var t = S.tk;
      if (id === 'tk-sz') { t.sz = e.target.value.replace(/[^\d.]/g, ''); t.cid = null; var mx = maxSize(); var r = $('#tk-rng'); if (r && mx > 0) r.value = Math.min(100, Math.round(sizeCoin() / mx * 100)); ticketEst(); }
      else if (id === 'tk-px') { t.px = e.target.value.replace(/[^\d.]/g, ''); t.cid = null; ticketEst(); }
      else if (id === 'tk-tp') t.tp = e.target.value.replace(/[^\d.]/g, ''); else if (id === 'tk-sl') t.sl = e.target.value.replace(/[^\d.]/g, '');
      else if (id === 'tk-rng') setPct(+e.target.value); });
    tk.addEventListener('change', function (e) { if (e.target.id === 'tk-ro') { S.tk.ro = e.target.checked; if (S.tk.ro) S.tk.tpsl = false; S.tk.cid = null; renderTicket(); $('#tk-ro').focus(); } if (e.target.id === 'tk-tpsl') { S.tk.tpsl = e.target.checked; renderTicket(); $('#tk-tpsl').focus(); } });
    tk.addEventListener('keydown', function (e) { if (e.key === 'Enter' && /^tk-(sz|px|tp|sl)$/.test(e.target.id) && S.me) { e.preventDefault(); submit(); } });
    $('#mbar').addEventListener('click', function (e) { var b = e.target.closest('[data-open]'); if (b) openSheet(b.dataset.open); });
    $('#sheet-bg').addEventListener('click', closeSheet);
    D.addEventListener('click', function (e) { var a = e.target.closest('#acctbtn'); if (a) { if (POP && POP.back === a) closePop(); else acctMenu(a); return; } if (e.target.closest('.pop [data-reset]')) resetDlg(); });
    D.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { if (POP) { closePop(); return; } if (ML.open) { closeList(); return; } closeSheet(); }
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test((D.activeElement || {}).tagName || '') && !D.querySelector('.dlg-bg')) { e.preventDefault(); openList(null); } });
    D.addEventListener('visibilitychange', function () { if (D.visibilityState === 'visible' && S.m && (!ES || ES.readyState === 2 || Date.now() - lastMsg > 20000)) connect(); });
    var rz; W.addEventListener('resize', function () { clearTimeout(rz); rz = setTimeout(function () { if (innerWidth > MOB) closeSheet(); dirty.book = 1; }, 150); });
  }
  function ivBtns() { $$('[data-iv]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.iv === S.iv)); }); }

  // ---------- start ----------
  function bootQ() { var q = new URLSearchParams(location.search).get('acct'); var by = LS.get('acct_by', {}); var v = q || by[LS.get('acct_who', '')]; return v ? '?acct=' + encodeURIComponent(v) : ''; }
  function start() {
    shell(); themeBtn(); ivBtns(); bind(); chartInit();
    Promise.all([api('/api/trade/boot' + bootQ()), api('/api/trade/markets')]).then(function (r) {
      var b = r[0], mk = r[1]; S.me = b.me && b.me.canTrade ? b.me : null; S.links = b.links || {}; S.acct = b.account || null; S.feed = b.feed; S.v2 = b.v2 === true; S.accts = b.accounts || []; S.practiceId = b.practice || null; S.acctId = S.acct && S.acct.acct ? S.acct.acct.id : null;
      // an engine account cannot trade here (its prices, book and orders are the engine's): open it on the new platform, or, when that
      // could not open, the newest other account (the remembered choice is kept, so the next visit tries the new platform again)
      var eng = !!(S.me && S.acct && S.acct.acct && S.acct.acct.engine === 'pte'); if (eng && toT2(S.acctId)) return;
      if (eng) { S.acctId = nonEngAcct(); S.acct = null; setTimeout(refreshAcct, 0); toast(T2_GONE + ' Another of your accounts is open here instead.', 'no'); } else if (S.me) saveChoice();
      if (S.me) { if (b.acctNotFound && String(LS.get('acct_who', '')) === String(S.me.tid)) toast('That account was not found, so Practice is open instead.', 'no'); }
      if (S.links.home) $('#logo').href = S.links.home;
      S.haltAll = !!mk.haltAll; applyBoard(b.markets); applyRows(mk.markets); S.markets = mk.markets; S.trending = mk.trending; mk.markets.forEach(function (m) { S.by[m.id] = m; if (m.mid != null) S.mids[m.id] = m.mid; });
      var want = (location.pathname.match(/\/([A-Z0-9]+(?:-[A-Z0-9]+){1,2})\/?$/) || [])[1] || new URLSearchParams(location.search).get('m') || LS.get('m', '') || 'BTC-PERP';
      pick(want, true); renderAcctTop(); renderBottom(); dirty.acct = 1;
      if (b.me && !b.me.canTrade) toast('Your account cannot trade right now. Contact support.', 'no');
      setInterval(function () { api('/api/trade/markets').then(function (j) { j.markets.forEach(function (m) { var o = S.by[m.id]; if (o) { o.prev = m.prev; o.vol = m.vol; o.halted = m.halted; o.takerFee = m.takerFee; o.makerFee = m.makerFee; } }); S.haltAll = !!j.haltAll; applyRows(j.markets); S.trending = j.trending; dirty.list = 1; }).catch(function () { /* next time */ }); }, 5000);
    }).catch(function () { $('#chart-msg').textContent = 'Markets could not load. Refresh the page to try again.'; toast('Markets could not load. Refresh the page to try again.', 'no'); });
    // the draw loop: at most 10 frames a second, nothing while the tab is hidden
    var n = 0;
    setInterval(function () {
      n++; if (D.visibilityState === 'hidden' || !S.m) return;
      var sg = [S.haltAll, mst(S.m), S.halted, waitList(), S.acctId].join('|'); if (sg !== S.sig) { var first = !S.sig; S.sig = sg; dirty.q = dirty.acct = dirty.list = 1; var mb = $('#mbar'); mbarSync(); if (!first) { listT = 0; listSoon(); } }
      if (dirty.q) { dirty.q = 0; renderTop(); ticketEst(); }
      if (dirty.book && S.obtab === 'book') { dirty.book = 0; renderOB(); }
      if (dirty.trades && S.obtab === 'trades') { dirty.trades = 0; renderOB(); }
      if (dirty.acct) { dirty.acct = 0; mbarSync(); renderAcctTop(); renderBottom(); drawLines(); if (!S.tk.busy && !$('#tick').contains(D.activeElement)) renderTicket(); else { ticketEst(); acardSync(); } }
      if (n % 5 === 0) { renderAcctTop(); tickPositions(); }
      if (n % 10 === 0 && dirty.list) { dirty.list = 0; if (ML.open) drawRows(); }
    }, 100);
  }
  start();
})();
