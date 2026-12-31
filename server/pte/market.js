'use strict';
// Paper Trading Engine (PTE) market data for Trade 2: markets, ticker, quote, book, trades and candles for PTE instruments, in the
// same shapes server/trade/api.js and feed.js give today, so server/pte/tradeapi.js can answer /api/trade/* and the SSE stream.
// Ids are ours (BTC-PERP); the engine's ids (BTCUSDT-PERP) never leave this file except as instrument(id).pteId.
//
// Exports (the shared instance; create(deps) makes another, for tests):
//   await ready()                     load the instrument list and start the shared ticker subscriptions (every async call does this)
//   has(id) · instrument(id)          sync, after ready(): { id, pteId, sym, label, name, cat, szDec, tick, step, minQty, maxLev, status }
//                                     id may be an old id of the market (AAPL-PERP for XYZ-AAPL-PERP, instruments.canon); the
//                                     instrument always carries the current id
//   ourId(pteId)                      sync: our id for an engine instrument id (the loaded list first, else instruments.fromPte), or null
//                                     each market row also carries logo (/api/trade/logo/<id>?v=...) when the engine's instrument has a
//                                     usable logo (server/pte/logos.js, which this file fills on every list read)
//   await markets()                   { cats, markets: [marketRow], trending, feed: 'pte', haltAll }        (GET /api/trade/markets)
//   await ticker(id, prio)            { market: marketRow, q, high, low, nextFunding }                     (GET /api/trade/ticker)
//   quote(id)                         sync quote ({ mid, mark, oracle, funding, bid, ask, halted, haltWhy, status, ... }) or null;
//                                     status is the stricter of our control board and the engine's own restriction on the market
//                                     (server/pte/restrict.js: close-only -> close_only, halt -> halted with haltWhy 'halted by the trading engine')
//   mids()                            sync { id: mid } for the stream's 'mids' event
//   await book(id)                    { market, book: { bids, asks, t } | null }; synced=false gives EMPTY sides (hide the levels)
//   await trades(id)                  { market, trades: [{ coin, side, px, sz, t, tid }] } oldest first
//   await candles(id, iv, n, before)  { market, iv, candles: [{ coin, iv, t, o, h, l, c, v }] } (+ before)
//   watch(id, { iv, onQuote, onBook, onTrades, onCandle, onStatus }) -> off()
//                                     live fan-out for one viewer; one engine subscription per market however many watch.
//                                     onStatus gets { id, halted, why, status }; call check(id) after a control board change.
//   await inventory()                 Back Office diagnostics: what the engine listed, what mapped, and why each other one did not
//   await probe(id, iv)               one raw read of ticker, book, trades and candles with the exact params sent here
//   streamStats()                     ticker stream liveness and REST refills, for Back Office › Trading Engine › Request Rate
//   stop()
// Candles: a refused query (400/422) is retried once in the spec's from/to form; an engine failure becomes our 502
// { code: 'candles_unavailable' } and is remembered for 30 s per market and interval; at most 4 candle reads run at once, each under
// the client's request-rate bucket ('market' priority for the chart, 'bulk' for sparklines); bars are reused for TTL[iv].
// An unknown market id rejects with util.bad 404; an engine that is not connected rejects with the client's HttpError.

const HL = require('../trade/hl');
const INS = require('../trade/instruments');
const PI = require('./instruments');
const CLS = require('./classes');
const ids = require('./ids');
const { bad, HttpError } = require('../util');

const BARS = 500;
// How long a market's bars are reused without the live candle subscription keeping them current: higher timeframes change slowly,
// and a re-read costs one engine request per market (the chart's own market is kept current by the stream anyway)
const TTL = { '1m': 20000, '5m': 60000, '15m': 120000, '30m': 180000, '1h': 300000, '4h': 900000, '1d': 900000 };
const DEPTH = 20;
const num = (v) => (v == null || v === '' || !Number.isFinite(+v) ? null : +v);
const decimals = (s) => { const t = String(s == null ? '' : s); const i = t.indexOf('.'); return i < 0 ? 0 : t.slice(i + 1).replace(/0+$/, '').length; };

function engine() { return require('../trade/engine').get(); }
function defaults() {
  return {
    client: require('./client'),
    createStream: require('./ws').createStream,
    stream: null,
    overrides: null,
    controls: () => engine().controls(),
    statusOf: (id) => engine().statusNow(id),
    marketStatus: () => engine().marketStatus(),
    // the engine's own restriction on a market ('open' | 'close_only' | 'halted'; server/pte/restrict.js); null in tests: none
    engineStatus: (pteId) => require('./restrict').statusOf(pteId),
    restrictEvents: () => require('./restrict').events,
    config: () => engine().config(),
    // our own lower ceiling for a market we also price ourselves (thin markets), shown next to the engine's own maximum
    ours: (id) => { const F = require('../trade/feed').get(); const i = F.instrument(id); return i ? { maxLev: engine().marketMaxLev(i), thin: !!engine().thinOf(i) } : null; },
    // market logos from the instrument list (server/pte/logos.js; shared with server/trade/api.js)
    logos: require('./logos'),
    // the shared offered-markets list (server/trade/offered.js); null in tests that make their own instance
    offered: require('../trade/offered'),
    listMs: 60000, tickerMs: 10000, fillWaitMs: 3000, staleMs: 20000, bookMs: 10000, bookPollMs: 900, bookPollMax: 4, lingerMs: 30000, checkMs: 1000, failMs: 30000, candleConcurrency: 4,
    log: (s) => console.error(s)
  };
}

function create(deps) {
  const o = Object.assign(defaults(), deps || {});
  let list = new Map(); // our id -> instrument
  let byPid = new Map(); // engine id -> our id
  let listAt = 0; let loading = null; let lastLoad = null;
  let stream = null; let own = false; let url = ''; let timer = null; let generation = 0;
  const M = new Map(); // our id -> live data
  const bars = new Map(); // id|iv -> { bars, at, live, p }
  const candleSubs = new Map(); // id|iv -> { n, off, linger }

  const as = () => ({ role: 'platform', subject: ids.PLATFORM });
  // an engine restriction set or lifted: watchers of each market hear its new status (check() sends only a real change)
  let rsEv = null; const onRestrict = () => { for (const id of M.keys()) check(id); };
  try { rsEv = o.restrictEvents ? o.restrictEvents() : null; if (rsEv) rsEv.on('change', onRestrict); } catch (e) { rsEv = null; }
  // prio: the client's request-rate priority ('market' for what a viewer waits on, 'bulk' for background reads)
  const get = async (path, query, prio) => (await o.client.call('GET', path, { as: as(), query, prio: prio || 'market' })).data;
  const ipath = (ins, what) => '/v1/instruments/' + encodeURIComponent(ins.pteId) + '/' + what;
  const data = (id) => { let d = M.get(id); if (!d) M.set(id, d = { tk: null, tkAt: 0, tkTry: 0, tkP: null, tkOff: null, book: null, bookTry: 0, bookP: null, prints: [], printsAt: 0, watchers: new Set(), subs: {}, state: '' }); return d; };

  // ---------- instruments ----------
  function toIns(x, id) {
    const p = PI.parseOurs(id); const cat = INS.catOf(p.dex.toLowerCase(), p.sym); if (!cat) return null;
    const tiers = Array.isArray(x.maintenanceMarginTiers) ? x.maintenanceMarginTiers : [];
    // the market table's name (server/pte/classes.js: SPX-PERP is SPX6900, never the S&P 500); a coin it does not know keeps its symbol
    // when the symbol is also a stock, index or commodity of ours
    const name = CLS.nameOf(id) || (!p.dex && INS.catOf('xyz', p.sym) ? p.sym : INS.NAMES[p.sym] || p.sym);
    return { id, pteId: x.instrumentId, coin: p.sym, dex: p.dex.toLowerCase(), sym: p.sym, label: p.sym + '-USD', name, cat,
      szDec: decimals(x.stepSize), pxDec: decimals(x.tickSize), tick: num(x.tickSize), step: num(x.stepSize), minQty: num(x.minQty),
      maxLev: Math.max(1, Math.min(Math.floor(num(x.maxLeverage) || 1), INS.levCeiling())), mmr: tiers.length ? num(tiers[0].rate) : null,
      status: PI.statusOf(x.status), markPrice: num(x.markPrice) };
  }
  async function load() {
    const gen = generation;
    const rows = await get('/v1/instruments');
    if (gen !== generation) return;
    if (!Array.isArray(rows)) throw new Error('PTE market: the instrument list is not a list');
    const map = PI.map(rows, o.overrides); const next = new Map(); const rev = new Map(); const skipped = map.skipped.slice(); const pairs = [];
    for (const x of rows) {
      const id = x && map.fromPte[x.instrumentId]; if (!id) continue;
      if (PI.statusOf(x.status) === 'DELISTED') { skipped.push({ pteId: String(x.instrumentId), reason: 'status DELISTED' }); continue; }
      const ins = toIns(x, id); if (!ins) { skipped.push({ pteId: String(x.instrumentId), reason: 'no market class for ' + id + ' (catOf null)' }); continue; }
      next.set(id, ins); rev.set(ins.pteId, id); pairs.push([id, x]);
    }
    lastLoad = { at: Date.now(), rows, skipped, unclassed: rows.filter((x) => x && map.fromPte[x.instrumentId] && PI.explain(x, o.overrides).unclassed).map((x) => String(x.instrumentId).slice(0, 64)) };
    o.logos.setList(pairs);
    // the engine's list is the market list for every account (server/trade/offered.js; also kept for when the engine is unreachable)
    if (o.offered) { try { o.offered.fromEngine([...next.keys()]); } catch (e) { o.log('[pte] offered list: ' + e.message); } }
    for (const [id, d] of M) if (d.tkOff && (!next.has(id) || next.get(id).pteId !== list.get(id).pteId)) { d.tkOff(); d.tkOff = null; }
    list = next; byPid = rev; listAt = Date.now();
    await openStream(gen);
    if (gen !== generation || !stream) return;
    for (const ins of list.values()) { const d = data(ins.id); if (!d.tkOff) d.tkOff = stream.market({ channel: 'ticker', instrumentId: ins.pteId }); }
  }
  async function ready() {
    if (listAt && Date.now() - listAt < o.listMs) return;
    if (!loading) loading = load().finally(() => { loading = null; });
    // a list we already have is good enough while the engine does not answer
    try { await loading; } catch (e) { if (!list.size) throw e; listAt = Date.now() - o.listMs + 5000; o.log('[pte] instrument list: ' + e.message); }
  }
  // the id the list holds for id: itself, or the current id of an old one (AAPL-PERP -> XYZ-AAPL-PERP)
  const keyOf = (id) => (typeof id !== 'string' ? null : list.has(id) ? id : list.has(PI.canon(id)) ? PI.canon(id) : null);
  const has = (id) => !!keyOf(id);
  const instrument = (id) => list.get(keyOf(id)) || null;
  const ourId = (pteId) => (pteId == null || pteId === '' ? null : byPid.get(String(pteId)) || PI.fromPte(String(pteId)) || null);
  async function need(id) { await ready(); const ins = instrument(id); if (!ins) bad('That market is not available.', 404); return ins; }

  // ---------- the engine stream ----------
  async function openStream(gen) {
    if (o.stream) { if (!stream) { stream = o.stream; stream.on('market', onFrame); stream.on('resync', onResync); } }
    else {
      const u = await o.client.wsUrl();
      if (gen !== generation) return;
      // a new gateway in the settings: every subscription moves to it
      if (stream && u !== url) closeStream();
      if (!stream) {
        url = u; own = true;
        stream = o.createStream({ url: u, getToken: ({ force } = {}) => (o.client.tokenInfo ? o.client.tokenInfo(as(), force) : o.client.token(as(), force)), log: () => {}, pool: 'platform' });
        stream.on('market', onFrame); stream.on('resync', onResync);
        stream.on('warn', (w) => o.log('[pte] market stream: ' + w.code + ' ' + w.message));
        stream.on('state', (x) => { streamState = { state: String((x && x.state) || ''), at: Date.now(), reason: String((x && x.reason) || '') }; });
        stream.start();
      }
    }
    if (!timer) { timer = setInterval(tick, o.checkMs); if (timer.unref) timer.unref(); }
  }
  function closeStream() {
    for (const d of M.values()) { if (d.tkOff) { d.tkOff(); d.tkOff = null; } for (const k of Object.keys(d.subs)) release(d, k, true); }
    for (const [k, s] of candleSubs) { if (s.linger) clearTimeout(s.linger); if (s.off) s.off(); s.off = null; if (!s.n) candleSubs.delete(k); }
    if (stream) { if (own) stream.stop(); else { stream.off('market', onFrame); stream.off('resync', onResync); } }
    stream = null; own = false; url = '';
  }
  // ticker frames received (Back Office: is the ticker stream live?) and the stream connection's state
  const tkFrames = []; let streamState = { state: 'none', at: 0, reason: '' };
  // The guide does not give the server frame shapes, so this reads { op | channel, instrumentId?, data? } tolerantly
  function onFrame(f) {
    const kind = String(f.channel || f.op || f.type || '').toLowerCase();
    let x = f.data != null ? f.data : f.book || f.ticker || f.candle || f.trades || f;
    const pid = f.instrumentId || (x && x.instrumentId) || (Array.isArray(x) && x[0] && x[0].instrumentId);
    const id = byPid.get(pid); if (!id || !x) return;
    if (kind.startsWith('ticker')) { takeTicker(id, x); tkFrames.push(Date.now()); if (tkFrames.length > 20000) tkFrames.splice(0, 10000); }
    else if (kind.startsWith('book') || kind.startsWith('orderbook') || kind.startsWith('depth')) takeBook(id, x, 'ws');
    else if (kind.startsWith('trade')) takeTrades(id, Array.isArray(x) ? x : [x]);
    else if (kind.startsWith('candle')) { if ((f.source || x.source || 'last') === 'last') takeBar(id, f.interval || x.interval, x); }
  }
  // market channels have no replay: throw away what may have a hole in it and read REST again for watched markets
  function onResync(r) {
    if (r && r.markets && !r.markets.length) return;
    for (const e of bars.values()) { e.at = 0; e.live = 0; }
    for (const [id, d] of M) {
      d.printsAt = 0; d.tkTry = 0; d.bookTry = 0; d.prints = [];
      if (d.watchers.size) { fetchTicker(id); fetchBook(id); }
    }
  }

  // ---------- ticker and quote ----------
  // the engine's time of a ticker (ts in ms, or tsUs), null when it has none
  const tkTime = (t) => (t && num(t.ts) ? num(t.ts) : t && num(t.tsUs) ? Math.floor(num(t.tsUs) / 1000) : null);
  // an answer older than the one held (a slow REST read landing after a newer stream frame or read) is ignored
  function takeTicker(id, t) {
    const d = data(id); const at = tkTime(t); const held = tkTime(d.tk);
    if (at != null && held != null && at < held) return;
    d.tk = t; d.tkAt = Date.now();
    check(id);
    const q = quote(id); for (const w of d.watchers) call(w.onQuote, q);
  }
  // One read per market at a time, joined by later callers of the same or a lower priority. A caller of a higher priority (an
  // order's pre-trade check, 'account') never joins a lower one in flight (the background refill, 'bulk', which can wait seconds in
  // the client's queue): it sends its own read at its own priority, and whichever answers updates the ticker.
  const rankOf = (p) => { const R = { trade: 0, account: 1, market: 2, bulk: 3 }; return R[p] != null ? R[p] : R.market; };
  function fetchTicker(id, prio) {
    const ins = list.get(id); const d = data(id); if (!ins) return Promise.resolve();
    const rank = rankOf(prio);
    if (d.tkP && d.tkRank <= rank) return d.tkP;
    if (!d.tkP && Date.now() - d.tkTry < o.tickerMs / 2) return Promise.resolve();
    d.tkTry = Date.now();
    const p = get(ipath(ins, 'ticker'), undefined, prio).then((t) => { if (t) takeTicker(id, t); }, (e) => o.log('[pte] ticker ' + ins.pteId + ': ' + e.code)).finally(() => { if (d.tkP === p) { d.tkP = null; d.tkRank = null; } });
    d.tkP = p; d.tkRank = rank;
    return p;
  }
  const midOf = (t) => { const b = num(t.bid); const a = num(t.ask); return b > 0 && a > 0 ? (a + b) / 2 : num(t.last) || num(t.mark); };
  function why(ins, d) {
    const t = d.tk;
    if (ins.status !== 'TRADING') return ins.status.toLowerCase();
    if (!t) return 'no price';
    if (t.feedState && t.feedState !== 'LIVE') return String(t.feedState).toLowerCase();
    if (Date.now() - d.tkAt > o.staleMs) return 'stale';
    return midOf(t) > 0 && num(t.mark) > 0 ? '' : 'no price';
  }
  function quote(id0) {
    const ins = instrument(id0); if (!ins) return null; const id = ins.id;
    const d = data(id); const t = d.tk || {}; const w = why(ins, d); const bst = o.statusOf(id); const mid = midOf(t); const mark = num(t.mark) || mid;
    // the stricter of our control board and the engine's own restriction on this market (server/pte/restrict.js)
    let est = 'open'; try { est = o.engineStatus ? o.engineStatus(ins.pteId) : 'open'; } catch (e) { est = 'open'; }
    const SR = { open: 0, close_only: 1, halted: 2 }; const st = (SR[est] || 0) > (SR[bst] || 0) ? est : bst;
    const vol = num(t.volume24h); const board = st === 'halted' && !w; const byEngine = board && bst !== 'halted';
    // open interest (Platform API v1): openInterestUsd is already dollars and counts only while openInterestStatus is LIVE and our
    // copy of the ticker is fresh ("0" is a real reading). oi is the same figure in contracts at the mark, the unit of our caps.
    const usdOi = t.openInterestStatus === 'LIVE' && Date.now() - d.tkAt <= o.staleMs ? num(t.openInterestUsd) : null;
    const oiLive = usdOi != null && usdOi >= 0 && mark > 0;
    return { id, mid, mark, oracle: num(t.index) || mark, funding: num(t.fundingRate) || 0, prevDayPx: num(t.open24h), dayNtlVlm: vol && mark ? vol * mark : 0, dayUsd: vol != null && mark > 0 ? vol * mark : null, oi: oiLive ? usdOi / mark : null, oiUsd: oiLive ? usdOi : null, oiLive,
      bid: num(t.bid) || mid, ask: num(t.ask) || mid, halted: !!w || st === 'halted', haltWhy: w || (byEngine ? 'halted by the trading engine' : board ? 'halted by FundedSky' : ''), midAt: d.tkAt, status: st };
  }
  function mids() { const out = {}; for (const [id, d] of M) { if (!list.has(id) || !d.tk) continue; const m = midOf(d.tk); if (m != null) out[id] = m; } return out; }
  // tells watchers when the halted state or the board status of a market changed
  function check(id0) {
    const id = keyOf(id0) || id0; const d = M.get(id); if (!d || !d.watchers.size) return;
    const q = quote(id); if (!q) return;
    const key = q.halted + '|' + q.haltWhy + '|' + q.status; if (key === d.state) return; d.state = key;
    for (const w of d.watchers) call(w.onStatus, { id, halted: q.halted, why: q.haltWhy, status: q.status });
  }
  const call = (fn, v) => { if (typeof fn !== 'function') return; try { fn(v); } catch (e) { o.log('[pte] market listener: ' + e.message); } };

  // the old ids of a market (Trade 2 moves stars, alerts, drawings and links saved under them: boot.js adoptAliases)
  const aka = (id) => PI.aliases(id).slice(1).filter((x) => !list.has(x));
  // Fees: the row shows the engine's one maker / taker pair (trade.cfg's crypto pair) for every market; for a signed-in engine
  // account tradeapi.js levRow replaces fees and leverage with that account's own per-market terms (GET .../trading-terms).
  function marketRow(ins, c) {
    const q = quote(ins.id); const t = data(ins.id).tk || {}; const C = c || {};
    let mine = null; try { mine = o.ours ? o.ours(ins.id) : null; } catch (e) { mine = null; }
    const maxLev = mine && mine.maxLev > 0 ? Math.min(ins.maxLev, mine.maxLev) : ins.maxLev;
    return { id: ins.id, label: ins.label, sym: ins.sym, name: ins.name, cat: ins.cat, szDec: ins.szDec, maxLev, thin: !!(mine && mine.thin), mid: q.mid, prev: q.prevDayPx, vol: Math.round(q.dayNtlVlm), funding: q.funding, halted: q.halted, status: q.status,
      mark: q.mark, oracle: q.oracle, oi: q.oi, openInterest: q.oiLive ? Math.round(q.oiUsd) : null, high24: num(t.high24h), low24: num(t.low24h),
      pxDec: ins.pxDec, tick: ins.tick, sizeStep: ins.step, minNotional: C.minNotional != null ? C.minNotional : 10, takerFee: (C.takerBps != null ? C.takerBps : 4.5) / 1e4, makerFee: (C.makerBps != null ? C.makerBps : 1.5) / 1e4,
      mmr: ins.mmr != null ? ins.mmr : 1 / (2 * ins.maxLev), hours: INS.hoursOf(ins), ...(o.logos.url(ins.id) ? { logo: o.logos.url(ins.id) } : {}), ...(aka(ins.id).length ? { aka: aka(ins.id) } : {}) };
  }
  // REST only for tickers the stream has not kept fresh (the ticker stream down, or frames we could not read), at the client's
  // lowest priority so it never delays trading or the chart. The engine has no bulk ticker endpoint (OpenAPI: one ticker per
  // instrument). One refill at a time; the list answers from what it has after at most fillWaitMs and the refill carries on.
  let filling = null; let fillAt = 0; let fillCount = 0;
  function fill() {
    if (filling) return filling;
    if (Date.now() - fillAt < o.tickerMs) return Promise.resolve();
    const want = [...list.keys()].filter((id) => Date.now() - data(id).tkAt > o.tickerMs);
    if (!want.length) return Promise.resolve();
    fillAt = Date.now(); fillCount += want.length;
    let i = 0; const run = async () => { while (i < want.length) await fetchTicker(want[i++], 'bulk'); };
    filling = Promise.all(Array.from({ length: Math.min(4, want.length) }, run)).finally(() => { filling = null; fillAt = Date.now(); });
    return filling;
  }
  async function markets() {
    await ready(); await o.controls();
    const f = fill(); await Promise.race([f, new Promise((r) => { const t = setTimeout(r, o.fillWaitMs); if (t.unref) t.unref(); })]);
    const c = await o.config();
    const rows = [...list.values()].map((i) => marketRow(i, c));
    return { cats: INS.CATS.map((k) => ({ id: k, name: INS.CAT_NAME[k] })), markets: rows, trending: rows.slice().sort((a, b) => b.vol - a.vol).slice(0, 12).map((r) => r.id), feed: 'pte', haltAll: !!o.marketStatus().all };
  }
  // prio: the client priority of a REST read when the ticker is older than 2 s ('market' for the screen, 'account' for an order's check)
  async function ticker(id0, prio) {
    const ins = await need(id0); const id = ins.id; await o.controls(); if (Date.now() - data(id).tkAt > 2000) await fetchTicker(id, prio || 'market');
    const row = marketRow(ins, await o.config()); const t = data(id).tk || {};
    const next = num(t.nextFundingTime) || Math.ceil(Date.now() / 3600e3) * 3600e3;
    return { market: row, q: quote(id), high: row.high24, low: row.low24, nextFunding: next };
  }

  // ---------- book ----------
  const levels = (L) => (Array.isArray(L) ? L : []).map((x) => (Array.isArray(x) ? [num(x[0]), num(x[1])] : [num(x.price), num(x.qty)])).filter((x) => x[0] > 0 && x[1] > 0).slice(0, DEPTH);
  // src: 'ws' (a stream frame) or 'rest' (a read); counted per market for the minute's log line and Back Office (streamStats)
  function takeBook(id, b, src = 'rest') {
    const d = data(id); const ok = b.synced !== false;
    d.book = { bids: ok ? levels(b.bids) : [], asks: ok ? levels(b.asks) : [], t: Date.now(), src };
    const c = bkOf(id); c[src === 'ws' ? 'ws' : 'rest']++; c[src === 'ws' ? 'wsAt' : 'restAt'] = d.book.t;
    for (const w of d.watchers) call(w.onBook, d.book);
  }
  const BK = new Map(); let bkFrom = Date.now(); let bkLast = []; let bkAt = 0;
  const bkOf = (id) => { let c = BK.get(id); if (!c) BK.set(id, c = { ws: 0, rest: 0, wsAt: 0, restAt: 0 }); return c; };
  // books per second per watched market since bkFrom; reset starts the next minute
  function bookRows(reset) {
    const now = Date.now(); const secs = Math.max(1, (now - bkFrom) / 1000); const rows = [];
    for (const [id, d] of M) { if (!d.watchers.size) continue; const c = bkOf(id); rows.push({ id, viewers: [...d.watchers].filter((w) => typeof w.onBook === 'function').length, ws: +(c.ws / secs).toFixed(2), rest: +(c.rest / secs).toFixed(2), src: d.book ? d.book.src || null : null, bookAgeMs: d.book ? now - d.book.t : null, wsAgeMs: c.wsAt ? now - c.wsAt : null }); }
    rows.sort((a, b) => b.viewers - a.viewers || (a.id < b.id ? -1 : 1));
    if (reset) { for (const c of BK.values()) { c.ws = 0; c.rest = 0; } bkFrom = now; }
    return { secs, rows };
  }
  function bookReport() {
    const { secs, rows } = bookRows(true); bkLast = rows; bkAt = Date.now(); if (!rows.length) return null;
    const line = `[pte] order books, last ${Math.round(secs)} s: ` + rows.slice(0, 12).map((r) => `${r.id} ${(r.ws + r.rest).toFixed(1)}/s (ws ${r.ws}, rest ${r.rest}; ${r.viewers} viewing)`).join('; ') + (rows.length > 12 ? `; and ${rows.length - 12} more` : '');
    (o.info || ((m) => console.log(m)))(line); return line;
  }
  function fetchBook(id) {
    const ins = list.get(id); const d = data(id); if (!ins) return Promise.resolve();
    if (d.bookP) return d.bookP;
    if (Date.now() - d.bookTry < 1000) return Promise.resolve();
    d.bookTry = Date.now();
    d.bookP = get(ipath(ins, 'book'), { depth: DEPTH }).then((b) => { if (b) takeBook(id, b); }, (e) => o.log('[pte] book ' + ins.pteId + ': ' + e.code)).finally(() => { d.bookP = null; });
    return d.bookP;
  }
  const freshBook = (d) => !!d.book && Date.now() - d.book.t < o.bookMs;
  async function book(id0) {
    const id = (await need(id0)).id; const d = data(id);
    if (!freshBook(d)) await fetchBook(id);
    return { market: id, book: freshBook(d) ? d.book : null };
  }

  // ---------- trades ----------
  const toPrint = (ins, x) => ({ coin: ins.coin, side: String(x.side).toUpperCase() === 'BUY' ? 'buy' : 'sell', px: num(x.price), sz: num(x.qty), t: num(x.ts) || Date.now(), tid: x.id != null ? String(x.id) : '' });
  // adds prints to the buffer (oldest first, no repeats, at most 60) and returns the new ones
  function addPrints(id, arr) {
    const ins = list.get(id); const d = data(id); if (!ins) return [];
    const seen = new Set(d.prints.map((p) => p.tid).filter(Boolean));
    const fresh = arr.map((x) => toPrint(ins, x)).filter((p) => p.px > 0 && p.sz > 0 && !(p.tid && seen.has(p.tid))).sort((a, b) => a.t - b.t);
    if (fresh.length) d.prints = d.prints.concat(fresh).sort((a, b) => a.t - b.t).slice(-60);
    return fresh;
  }
  function takeTrades(id, arr) {
    const fresh = addPrints(id, arr);
    if (fresh.length) for (const w of data(id).watchers) call(w.onTrades, fresh);
  }
  async function trades(id0) {
    const ins = await need(id0); const id = ins.id; const d = data(id);
    // the buffer is complete only while the trades subscription is on; otherwise one REST read, cached 30 s
    if (!d.printsAt || (!d.subs.trades && Date.now() - d.printsAt > 30000)) {
      const rows = await get(ipath(ins, 'trades'), { limit: 50 }); addPrints(id, Array.isArray(rows) ? rows : []); d.printsAt = Date.now();
    }
    return { market: id, trades: d.prints.slice(-50) };
  }

  // ---------- candles ----------
  const toBar = (ins, iv, x) => { const b = { coin: ins.coin, iv, t: num(x.openTime), o: num(x.open), h: num(x.high), l: num(x.low), c: num(x.close), v: num(x.volume) || 0 }; return b.t != null && b.o > 0 && b.h > 0 && b.l > 0 && b.c > 0 ? b : null; };
  function takeBar(id, iv, x) {
    const ins = list.get(id); if (!ins || !HL.IV_MS[iv]) return;
    const b = toBar(ins, iv, x); if (!b) return;
    const e = bars.get(id + '|' + iv);
    if (e && e.bars && e.bars.length) {
      const L = e.bars; const last = L[L.length - 1];
      if (b.t === last.t) L[L.length - 1] = b;
      else if (b.t > last.t) { L.push(b); if (L.length > BARS) L.shift(); }
      else if (L.length > 1 && b.t === L[L.length - 2].t) L[L.length - 2] = b;
      if (b.t >= last.t) e.live = Date.now();
    }
    for (const w of data(id).watchers) if (w.iv === iv) call(w.onCandle, b);
  }
  // The query we send (OpenAPI: source last|mark, interval 1m..1d, limit 1..1500). When the engine refuses it (400/422), the
  // spec's other form is tried once: no source (its default is last) and a from/to window in Unix ms instead of limit.
  const candleQuery = (iv) => ({ source: 'last', interval: iv, limit: BARS });
  const candleQueryAlt = (iv) => { const ms = HL.IV_MS[iv]; const to = Math.floor(Date.now() / ms) * ms + ms; return { interval: iv, from: to - BARS * ms, to }; };
  const refused = (e) => !!e && (e.status === 400 || e.status === 422);
  const said = new Set(); // engine refusals already logged (one line each, not one per market)
  const fails = new Map(); // id|iv -> { at, err }: a failed read is not repeated for FAIL_MS (40 sparklines, one engine call each)
  // candle reads at once (the engine allows 20 requests a second per subject, shared with tickers)
  let candleRunning = 0; const candleQueue = [];
  const slot = () => new Promise((res) => { if (candleRunning < o.candleConcurrency) { candleRunning++; res(); } else candleQueue.push(res); });
  const free = () => { const n = candleQueue.shift(); if (n) n(); else candleRunning--; };
  async function readCandles(ins, iv, prio) {
    await slot();
    try {
      try { return await get(ipath(ins, 'candles'), candleQuery(iv), prio); } catch (e) {
        if (!refused(e)) throw e;
        const line = 'candles ' + e.status + ' ' + (e.code || '') + ' ' + String(e.detail || '').slice(0, 160);
        if (!said.has(line) && said.size < 50) { said.add(line); o.log('[pte] engine refused candle params ' + JSON.stringify(candleQuery(iv)) + ' for ' + ins.pteId + ': ' + line + '; trying from/to'); }
        return await get(ipath(ins, 'candles'), candleQueryAlt(iv), prio);
      }
    } finally { free(); }
  }
  // An engine failure as our own 502 with a code (the trade API sends { error, code: 'candles_unavailable' }), not a bare 503
  function candleFail(err) {
    const HE = o.client.HttpError; if (!err || !(typeof HE === 'function' ? err instanceof HE : err.name === 'HttpError')) return err;
    const out = new HttpError(502, 'The chart for this market is not available from the trading engine right now.');
    out.apiCode = 'candles_unavailable'; out.engineCode = err.code; return out;
  }
  // always the last 500 bars per market and interval; callers slice. Same freshness rule as feed.candles.
  async function history(ins, iv, prio) {
    const k = ins.id + '|' + iv; const now = Date.now(); const ttl = TTL[iv] || 120000;
    let e = bars.get(k);
    if (e && e.bars && (now - e.at < ttl || now - e.live < 15000)) return e.bars;
    if (e && e.p) return e.p;
    const f = fails.get(k); if (f && now - f.at < o.failMs) { if (e && e.bars) return e.bars; throw f.err; }
    if (!e) { if (bars.size > 2000) bars.clear(); bars.set(k, e = { bars: null, at: 0, live: 0, p: null }); }
    e.p = readCandles(ins, iv, prio).then((rows) => {
      e.bars = (Array.isArray(rows) ? rows : []).map((x) => toBar(ins, iv, x)).filter(Boolean).sort((a, b) => a.t - b.t).slice(-BARS); e.at = Date.now(); fails.delete(k); return e.bars;
    }, (err) => { const out = candleFail(err); if (out !== err) { if (fails.size > 2000) fails.clear(); fails.set(k, { at: Date.now(), err: out }); } throw out; }).finally(() => { e.p = null; });
    try { return await e.p; } catch (err) { if (e.bars) return e.bars; bars.delete(k); throw err; }
  }
  async function candles(id0, iv, n = BARS, before, prio) {
    const ins = await need(id0); const id = ins.id; if (!HL.IV_MS[iv]) bad('Choose a timeframe.');
    const all = await history(ins, iv, prio); const cut = before === undefined || before === null ? all : all.filter((b) => b.t < before);
    const out = { market: id, iv, candles: cut.slice(-Math.max(1, Math.min(BARS, n || BARS))) };
    if (before !== undefined && before !== null) out.before = before;
    return out;
  }

  // ---------- watching ----------
  function retain(d, channel, ins) {
    let s = d.subs[channel];
    if (!s) s = d.subs[channel] = { n: 0, off: stream.market({ channel, instrumentId: ins.pteId, depth: DEPTH }), linger: null };
    if (s.linger) { clearTimeout(s.linger); s.linger = null; }
    s.n++;
  }
  function release(d, channel, now) {
    const s = d.subs[channel]; if (!s) return;
    if (!now && --s.n > 0) return;
    if (s.linger) clearTimeout(s.linger);
    const end = () => { s.off(); if (d.subs[channel] === s) delete d.subs[channel]; if (channel === 'trades') d.printsAt = 0; };
    if (now) return end();
    s.linger = setTimeout(end, o.lingerMs); if (s.linger.unref) s.linger.unref();
  }
  function retainCandles(id, ins, iv) {
    const k = id + '|' + iv; let s = candleSubs.get(k);
    if (!s) candleSubs.set(k, s = { n: 0, off: null, linger: null });
    if (s.linger) { clearTimeout(s.linger); s.linger = null; }
    if (!s.off) s.off = stream.market({ channel: 'candles', instrumentId: ins.pteId, source: 'last', interval: iv });
    s.n++;
  }
  function releaseCandles(id, iv) {
    const k = id + '|' + iv; const s = candleSubs.get(k); if (!s || !s.n || --s.n > 0) return;
    s.linger = setTimeout(() => { if (s.off) s.off(); candleSubs.delete(k); }, o.lingerMs); if (s.linger.unref) s.linger.unref();
  }
  function watch(id0, handlers) {
    const w = Object.assign({}, handlers); if (w.iv && !HL.IV_MS[w.iv]) w.iv = '';
    let gone = false; let on = false; let d = null; let id = id0;
    ready().then(() => {
      const ins = instrument(id0); if (gone || !ins || !stream) return; id = ins.id;
      d = data(id); on = true;
      retain(d, 'book', ins); retain(d, 'trades', ins); if (w.iv) retainCandles(id, ins, w.iv);
      d.watchers.add(w);
      // what is already known goes to this viewer at once
      if (d.tk) call(w.onQuote, quote(id)); else fetchTicker(id);
      if (freshBook(d)) call(w.onBook, d.book); else fetchBook(id);
      const q = quote(id); d.state = q.halted + '|' + q.haltWhy + '|' + q.status;
      if (q.halted || q.status !== 'open') call(w.onStatus, { id, halted: q.halted, why: q.haltWhy, status: q.status });
    }).catch((e) => o.log('[pte] watch ' + id + ': ' + e.message));
    return () => {
      if (gone) return; gone = true; if (!on) return;
      d.watchers.delete(w); release(d, 'book'); release(d, 'trades'); if (w.iv) releaseCandles(id, w.iv);
    };
  }
  // once a second: a quiet watched market is read over REST before it counts as stale, and an old book is emptied; a book a viewer
  // shows (a watcher with onBook) that the stream has not refreshed for bookPollMs is read over REST (fetchBook: at most once a second
  // per market, at most bookPollMax markets a second, so the engine's 20 requests a second are never used up by books)
  let tickN = 0;
  function tick() {
    if (++tickN % Math.max(1, Math.round(60000 / o.checkMs)) === 0) { try { bookReport(); } catch (e) { /* next minute */ } }
    let polls = 0;
    for (const [id, d] of M) {
      if (!d.watchers.size) continue;
      if (Date.now() - d.tkAt > o.staleMs / 2) fetchTicker(id);
      if (polls < o.bookPollMax && d.book && freshBook(d) && Date.now() - d.book.t >= o.bookPollMs && !d.bookP && [...d.watchers].some((w) => typeof w.onBook === 'function')) { polls++; fetchBook(id); }
      if (d.book && !freshBook(d)) fetchBook(id).then(() => {
        if (d.book && !freshBook(d) && (d.book.bids.length || d.book.asks.length)) { d.book = { bids: [], asks: [], t: d.book.t }; for (const w of d.watchers) call(w.onBook, d.book); }
      });
      check(id);
    }
  }

  // ---------- request-rate panel (Back Office › Trading Engine) ----------
  // live: a ticker frame arrived in the last 15 s; fresh: markets whose ticker is under tickerMs old (stream or REST refill)
  function streamStats() {
    const now = Date.now(); while (tkFrames.length && now - tkFrames[0] > 60000) tkFrames.shift();
    const last = tkFrames.length ? tkFrames[tkFrames.length - 1] : 0;
    let fresh = 0; for (const id of list.keys()) if (now - data(id).tkAt <= o.tickerMs) fresh++;
    return { markets: list.size, fresh, tickerFrames60: tkFrames.length, lastTickerFrameAt: last || null, live: !!last && now - last < 15000,
      stream: o.stream ? 'shared' : streamState.state, streamAt: streamState.at || null, restRefills: fillCount, refilling: !!filling,
      books: { at: bkAt || null, last: bkLast, now: bookRows(false).rows, pollMs: o.bookPollMs } };
  }

  // ---------- diagnostics (Back Office › Trading Engine › Run Diagnostics) ----------
  // What the engine listed and what became a market of ours, with the reason for each instrument that did not. Public market data
  // only: no key, token or header is read here.
  const count = (rows, f) => { const out = {}; for (const x of rows) { const k = String(f(x) == null ? '(none)' : f(x)).slice(0, 40) || '(empty)'; out[k] = (out[k] || 0) + 1; } return out; };
  // logo fields show the host only: the address could carry a signed query. A path on the engine shows the engine's host
  // (eh: client.engineHost(), host[:port] of the configured base), never the path.
  const LOGO_KEYS = new Set(require('./logos').FIELDS);
  const hostOnly = (v, eh) => { const s = typeof v === 'string' ? v : v && typeof v === 'object' && typeof v.url === 'string' ? v.url : ''; if (/^data:/i.test(s)) return '(data address, ' + s.length + ' chars)'; if (/^\/(?!\/)/.test(s)) return '(relative path, resolved against engine base ' + (eh || 'not configured') + '/...)'; try { const u = new URL(s); return '(' + u.protocol + '//' + u.hostname + '/...)'; } catch (e) { return s ? '(' + s.length + ' chars)' : v; } };
  const fieldsOf = (x, eh) => { if (!x || typeof x !== 'object') return { value: String(x).slice(0, 80) }; const out = {}; for (const [k, v] of Object.entries(x).slice(0, 30)) out[k.slice(0, 40)] = LOGO_KEYS.has(k) && v != null && v !== '' ? hostOnly(v, eh) : v == null || typeof v !== 'object' ? (typeof v === 'string' ? v.slice(0, 80) : v) : Array.isArray(v) ? '[' + v.length + ' items]' : '{' + Object.keys(v).slice(0, 8).join(', ') + '}'; return out; };
  async function inventory() {
    // a fresh read of the list, so the page shows what the engine says now
    listAt = 0; let error = null;
    try { await ready(); } catch (e) { error = e; }
    const L = lastLoad; const rows = L ? L.rows.filter((x) => x && typeof x === 'object') : [];
    const eh = o.client.engineHost ? await o.client.engineHost() : '';
    return {
      error: error ? { status: error.status, code: error.code, message: error.message, detail: error.detail ? String(error.detail).slice(0, 200) : undefined } : null,
      listedAt: L ? L.at : null, engineCount: L ? L.rows.length : 0,
      kinds: count(rows, (x) => x.kind), quotes: count(rows, (x) => x.quote), statuses: count(rows, (x) => x.status),
      sample: rows.slice(0, 3).map((x) => fieldsOf(x, eh)),
      // the first instrument's field names and which logo field was found on how many instruments (server/pte/logos.js describe)
      instrumentKeys: Object.assign(require('./logos').describe(rows), { engineBase: eh || null, served: o.logos.stats() }),
      mappedCount: list.size, mapped: [...list.values()].slice(0, 200).map((i) => ({ id: i.id, pteId: i.pteId, status: i.status })),
      unmapped: L ? L.skipped.slice(0, 500) : [],
      // engine instruments whose base is not in the market table (server/pte/classes.js): shown as crypto until reviewed
      unclassed: L && L.unclassed ? L.unclassed.slice(0, 200) : []
    };
  }
  // One raw read of each REST market endpoint for a market of ours, with exactly the params this file sends
  async function probe(id, iv = '1h') {
    await ready(); const ins = instrument(id); if (!ins) return { id, error: 'not a market of ours' }; id = ins.id;
    const one = async (what, query, rowsOf) => {
      const t0 = Date.now();
      try { const d = await get(ipath(ins, what), query); return Object.assign({ ok: true, ms: Date.now() - t0, query: query || null }, rowsOf(d)); } catch (e) {
        return { ok: false, ms: Date.now() - t0, query: query || null, status: e.status || 0, code: e.code || 'ERROR', message: e.message, detail: e.detail ? String(e.detail).slice(0, 300) : undefined };
      }
    };
    const t = await one('ticker', null, (d) => ({ rows: d ? 1 : 0, keys: d && typeof d === 'object' ? Object.keys(d).slice(0, 30) : [], mid: d ? midOf(d) : null, mark: d ? num(d.mark) : null, feedState: d && d.feedState != null ? String(d.feedState).slice(0, 30) : null }));
    const b = await one('book', { depth: DEPTH }, (d) => ({ rows: d ? levels(d.bids).length + levels(d.asks).length : 0, synced: d ? d.synced !== false : null }));
    const r = await one('trades', { limit: 50 }, (d) => ({ rows: Array.isArray(d) ? d.length : 0, list: Array.isArray(d) }));
    const c = await one('candles', candleQuery(iv), (d) => ({ rows: Array.isArray(d) ? d.length : 0, usable: Array.isArray(d) ? d.map((x) => toBar(ins, iv, x)).filter(Boolean).length : 0, list: Array.isArray(d), first: Array.isArray(d) && d.length ? fieldsOf(d[0]) : null }));
    const out = { id, pteId: ins.pteId, status: ins.status, ticker: t, book: b, trades: r, candles: c };
    if (!c.ok && refused(c)) out.candlesAlt = await one('candles', candleQueryAlt(iv), (d) => ({ rows: Array.isArray(d) ? d.length : 0, usable: Array.isArray(d) ? d.map((x) => toBar(ins, iv, x)).filter(Boolean).length : 0 }));
    return out;
  }

  function stop() {
    generation++;
    if (rsEv) { rsEv.removeListener('change', onRestrict); rsEv = null; }
    clearInterval(timer); timer = null;
    closeStream();
    for (const d of M.values()) d.watchers.clear();
    o.logos.setList([]);
    M.clear(); bars.clear(); fails.clear(); candleSubs.clear(); list = new Map(); byPid = new Map(); listAt = 0; loading = null; lastLoad = null;
  }

  return { ready, has, instrument, ourId, markets, ticker, quote, mids, book, trades, candles, watch, check, stop, inventory, probe, streamStats, bookReport };
}

module.exports = Object.assign(create(), { create });
