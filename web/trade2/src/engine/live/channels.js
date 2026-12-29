/* Market data: the status, tickers, ticker, candles, book and trades channels and their getters.

   The one stream follows ONE market: the chart's (the newest candles subscription), else the newest ticker, book or trades
   subscription. Anything subscribed for another market (a close dialog, say) is polled over REST. */
import { get, query } from './http.js';
import { toMarket, marketStatusOf, statusReasonOf } from './markets.js';
import { TF_SEC } from '../adapter.js';
import { setLogo } from '../../core/coins.js';

const LIST_MS = 5000;
const SIDE_MS = 2500;
const HOUR = 3600e3;
const BOOK_DEPTH = 20;
const num = (v) => (v == null || !Number.isFinite(+v) ? null : +v);

export const toCandle = (b) => ({ time: Math.floor(b.t / 1000), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v });
export const toTrade = (market) => (x) => ({ id: x.tid || market + ':' + x.t + ':' + x.px + ':' + x.sz, market, price: x.px, size: x.sz, side: x.side, time: x.t });

/* The smallest gap between neighbouring levels: the increment the book is quoted in. */
function bookTickOf(sides, fallback) {
  let step = Infinity;
  for (const L of sides) for (let i = 1; i < L.length; i++) {
    const d = Math.abs(L[i][0] - L[i - 1][0]);
    if (d > 0 && d < step) step = d;
  }
  return step === Infinity ? fallback : Number(step.toPrecision(6));
}
/* Sums levels into buckets of size g: bids round down, asks round up. */
function group(levels, g, isBid) {
  const d = Math.max(0, Math.ceil(-Math.log10(g) - 1e-9));
  const out = [];
  for (const [px, sz] of levels) {
    const k = Number(((isBid ? Math.floor(px / g + 1e-9) : Math.ceil(px / g - 1e-9)) * g).toFixed(d));
    const last = out[out.length - 1];
    if (last && last[0] === k) last[1] = Number((last[1] + sz).toFixed(8));
    else out.push([k, sz]);
  }
  return out;
}

export function createMarketData(stream) {
  const subs = { status: new Set(), tickers: new Set(), ticker: new Set(), candles: new Set(), book: new Set(), trades: new Set() };
  /* per market: the Market, the raw numbers behind its ticker, and its last raw book */
  const markets = new Map();
  const state = new Map();
  const books = new Map();
  let order = [];
  let haltAll = false;
  let listAt = 0;
  let loading = null;
  let listTimer = null;
  let sideTimer = null;
  /* the engine account (server id) whose markets these are; null: our own feed. gen drops answers asked of an earlier one */
  let src = null;
  let gen = 0;

  function safe(cb, v) {
    try { cb(v); } catch (e) { console.error(e); }
  }
  const stateOf = (id) => state.get(id) || {};
  const patch = (id, p) => state.set(id, Object.assign(stateOf(id), p));

  function status() {
    const c = stream.conn();
    const paused = haltAll && c.state === 'live';
    return { state: paused ? 'paused' : c.state, since: c.since, reason: paused ? 'Trading is paused on every market.' : c.reason, simulated: false };
  }
  let sent = '';
  /* on change only */
  const pushStatus = () => {
    const s = status();
    const key = s.state + s.since + s.reason;
    if (key === sent) return;
    sent = key;
    for (const x of subs.status) safe(x.cb, s);
  };

  function ticker(id) {
    if (!markets.has(id)) return null;
    const s = stateOf(id);
    const mid = num(s.mid);
    const prev = num(s.prev);
    const mark = num(s.mark) || mid;
    const change = mid != null && prev ? mid - prev : 0;
    const st = marketStatusOf(s.status, s.halted);
    return {
      market: id, last: mid, mark, index: num(s.oracle) || mid,
      open24h: prev, change24h: change, change24hPct: prev ? change / prev : 0,
      high24h: s.high != null ? s.high : null, low24h: s.low != null ? s.low : null,
      volume24h: num(s.vol) || 0, openInterest: s.oi != null && mark ? s.oi * mark : null,
      funding: num(s.funding) || 0, nextFundingAt: Math.ceil((Date.now() + 1) / HOUR) * HOUR,
      status: st, statusReason: statusReasonOf(st), ts: Date.now()
    };
  }
  const allTickers = () => order.map(ticker);

  function takeQuote(id, q) {
    if (!q) return;
    const p = { mark: q.mark, oracle: q.oracle, funding: q.funding, oi: q.oi, halted: !!q.halted, status: q.status };
    if (q.mid != null) p.mid = q.mid;
    if (q.prevDayPx) p.prev = q.prevDayPx;
    if (q.dayNtlVlm != null) p.vol = q.dayNtlVlm;
    /* keep the 24h range around the newest price between /ticker reads */
    const s = stateOf(id);
    if (q.mid != null && s.high != null) p.high = Math.max(s.high, q.mid);
    if (q.mid != null && s.low != null) p.low = Math.min(s.low, q.mid);
    patch(id, p);
  }
  function setStatus(id, st, halted) {
    patch(id, { status: st, halted });
    const m = markets.get(id);
    if (!m) return;
    m.status = marketStatusOf(st, halted);
    m.statusReason = statusReasonOf(m.status);
  }

  function loadList(force) {
    if (loading) return loading;
    if (!force && Date.now() - listAt < LIST_MS - 500) return Promise.resolve();
    const g = gen;
    loading = get('/api/trade/markets' + query({ acct: src })).then((r) => {
      if (g !== gen) return;
      listAt = Date.now();
      haltAll = !!r.haltAll;
      order = r.markets.map((x) => x.id);
      for (const row of r.markets) {
        const next = toMarket(row);
        const have = markets.get(row.id);
        /* the same object is kept so a holder sees status changes; decimals stay as first shown */
        if (have) Object.assign(have, { status: next.status, statusReason: next.statusReason, maxLeverage: next.maxLeverage, takerFee: next.takerFee, makerFee: next.makerFee, logo: next.logo });
        else markets.set(row.id, next);
        setLogo(row.id, next.logo);
        const p = { prev: row.prev, vol: row.vol, funding: row.funding, halted: row.halted, status: row.status };
        if (row.mid != null) p.mid = row.mid;
        patch(row.id, p);
      }
      pushStatus();
    }).finally(() => { if (g === gen) loading = null; });
    return loading;
  }
  const ensureList = () => (markets.size ? Promise.resolve() : loadList(true));

  async function loadTicker(id) {
    await ensureList();
    if (!markets.has(id)) return null;
    const g = gen;
    const r = await get('/api/trade/ticker' + query({ m: id, acct: src }));
    if (g !== gen) return ticker(id);
    takeQuote(id, r.q);
    patch(id, { high: r.high, low: r.low });
    return ticker(id);
  }

  function bookOut(id, depth = BOOK_DEPTH, g = 0) {
    const b = books.get(id);
    const m = markets.get(id);
    if (!m) return null;
    const bids = b ? b.bids.map((x) => [x[0], x[1]]) : [];
    const asks = b ? b.asks.map((x) => [x[0], x[1]]) : [];
    const two = bids.length && asks.length;
    const bookTick = Math.max(m.tick, bookTickOf([bids, asks], m.tick));
    const by = g && g > bookTick ? g : 0;
    return {
      market: id,
      bids: (by ? group(bids, by, true) : bids).slice(0, depth),
      asks: (by ? group(asks, by, false) : asks).slice(0, depth),
      mid: two ? (bids[0][0] + asks[0][0]) / 2 : num(stateOf(id).mid),
      spread: two ? Number((asks[0][0] - bids[0][0]).toPrecision(6)) : 0,
      bookTick, ts: b ? b.t : Date.now()
    };
  }
  /* REST reads the server's memory only, so it can have no book for a market nothing is watching: the old one then stays */
  async function loadBook(id) {
    await ensureList();
    if (!markets.has(id)) return false;
    const g = gen;
    const r = await get('/api/trade/book' + query({ m: id, acct: src }));
    if (g !== gen) return false;
    if (r.book) books.set(id, r.book);
    return !!r.book;
  }

  const pushTickers = () => {
    /* nothing while the list is being read again (setSource) */
    if (!subs.tickers.size || !order.length) return;
    const all = allTickers();
    for (const s of subs.tickers) safe(s.cb, all);
  };
  const pushTicker = (id) => { if (markets.has(id)) for (const s of subs.ticker) if (s.params.market === id) safe(s.cb, ticker(id)); };
  const pushBook = (id) => { for (const s of subs.book) if (s.params.market === id) safe(s.cb, bookOut(id, s.params.depth, s.params.group)); };

  stream.on('conn', pushStatus);
  stream.on('mids', (mids) => {
    for (const [id, mid] of Object.entries(mids)) if (markets.has(id)) patch(id, { mid });
    pushTickers();
    for (const s of subs.ticker) if (markets.has(s.params.market)) safe(s.cb, ticker(s.params.market));
  });
  stream.on('q', (q, id) => {
    id = id || q.id;
    if (!markets.has(id)) return;
    takeQuote(id, q);
    pushTicker(id);
  });
  stream.on('status', (d) => {
    setStatus(d.id, d.status, d.halted);
    pushTicker(d.id);
    pushTickers();
  });
  stream.on('book', (b, id) => {
    if (!markets.has(id)) return;
    books.set(id, b);
    pushBook(id);
  });
  stream.on('trades', (list, id) => {
    const fresh = list.map(toTrade(id)).reverse();
    for (const s of subs.trades) if (s.params.market === id) safe(s.cb, fresh);
  });
  stream.on('candle', (bar, id, iv) => {
    for (const s of subs.candles) if (s.params.market === id && s.params.tf === iv && bar.iv === iv) safe(s.cb, toCandle(bar));
  });

  /* which market the stream follows (see the top of the file) */
  function refocus() {
    const newest = (set) => [...set].pop();
    const chart = newest(subs.candles);
    if (chart) return stream.focus({ market: chart.params.market, iv: chart.params.tf });
    const other = [...subs.ticker, ...subs.book, ...subs.trades].sort((a, b) => b.n - a.n)[0];
    if (other) stream.focus({ market: other.params.market });
  }

  async function pollSide() {
    const f = stream.focused();
    const away = (set) => [...new Set([...set].map((s) => s.params.market).filter((m) => m !== f.market))];
    const quiet = (e) => console.warn('[live]', e.message);
    for (const id of away(subs.ticker)) await loadTicker(id).then(() => pushTicker(id), quiet);
    for (const id of away(subs.book)) await loadBook(id).then(() => pushBook(id), quiet);
    for (const s of subs.candles) {
      const p = s.params;
      if (p.market === f.market && p.tf === f.iv) continue;
      await getCandles({ market: p.market, tf: p.tf, limit: 1 }).then((L) => { if (L.length && subs.candles.has(s)) safe(s.cb, L[L.length - 1]); }, quiet);
    }
  }

  let seq = 0;
  function subscribe(channel, params, cb) {
    const set = subs[channel];
    if (!set) throw new Error('Unknown channel ' + channel);
    if (channel === 'candles' && !TF_SEC[params.tf]) throw new Error('Unknown timeframe ' + params.tf);
    const s = { params: params || {}, cb, n: ++seq };
    set.add(s);
    if (s.params.market) refocus();
    const alive = () => set.has(s);
    const send = (v) => { if (alive() && v != null) safe(cb, v); };
    const fail = (e) => console.warn('[live]', channel, e.message);
    const id = s.params.market;
    Promise.resolve().then(() => {
      if (!alive()) return null;
      if (channel === 'status') return send(status());
      if (channel === 'tickers') return ensureList().then(() => send(allTickers()));
      if (channel === 'ticker') return loadTicker(id).then(send);
      if (channel === 'book') return (books.has(id) ? ensureList() : loadBook(id)).then(() => send(bookOut(id, s.params.depth, s.params.group)));
      return null;
    }).catch(fail);
    return () => {
      set.delete(s);
      if (s.params.market) refocus();
    };
  }

  async function getCandles({ market, tf, limit = 500, before = null }) {
    await ensureList();
    if (!markets.has(market) || !TF_SEC[tf]) return [];
    /* no paging on the server yet: `before` can only cut the newest 500 bars */
    const n = before != null ? 500 : limit;
    const r = await get('/api/trade/candles' + query({ m: market, iv: tf, n, acct: src }));
    let L = r.candles.map(toCandle);
    if (before != null) L = L.filter((b) => b.time < before);
    return L.slice(-limit);
  }

  /* Sparkline history for many markets in one request (markets/spark.js): { sparks: { id: [open, close...] }, pending, failed } */
  async function getSparks(ids) {
    await ensureList();
    const want = ids.filter((id) => markets.has(id));
    if (!want.length) return { sparks: {}, pending: [], failed: ids };
    return get('/api/trade/sparks' + query({ m: want.join(','), acct: src }));
  }

  /* Another account's engine (or back to our own feed): everything held is dropped and the list is read again. Resolves true
     when the source changed; the caller then reads the markets again and rebuilds what shows them. */
  async function setSource(acct) {
    const next = acct || null;
    if (next === src) return false;
    src = next;
    gen++;
    markets.clear();
    state.clear();
    books.clear();
    order = [];
    haltAll = false;
    listAt = 0;
    loading = null;
    /* not started yet: start() reads the list */
    if (!listTimer) return true;
    const quiet = (e) => console.warn('[live]', e.message);
    await loadList(true).catch(quiet);
    pushTickers();
    for (const s of subs.ticker) loadTicker(s.params.market).then(() => pushTicker(s.params.market), quiet);
    return true;
  }

  return {
    subscribe,
    setSource,
    /* for caches of chart history (markets/spark.js) */
    feedKey: () => src || '',
    getStatus: async () => status(),
    async start() {
      if (listTimer) return;
      stream.open();
      listTimer = setInterval(() => loadList().then(pushTickers).catch((e) => console.warn('[live]', e.message)), LIST_MS);
      let busy = false;
      sideTimer = setInterval(() => {
        if (busy) return;
        busy = true;
        pollSide().finally(() => { busy = false; });
      }, SIDE_MS);
      await loadList(true).catch((e) => console.warn('[live]', e.message));
    },
    stop() {
      clearInterval(listTimer);
      clearInterval(sideTimer);
      listTimer = sideTimer = null;
      stream.close();
    },
    market: (id) => markets.get(id) || null,
    /* optional (not in METHODS): one market the list leaves out, for a position or order an account still has in it (a market
       SkyX no longer offers, Dec 28 2026: the server still prices it until everyone is flat). Read from /api/trade/ticker and kept
       with the others for prices and closing, but never in the list order (lists, search, pickers). null when the server has
       no such market. */
    async getMarket(id) {
      await ensureList();
      if (markets.has(id)) return { ...markets.get(id) };
      const g = gen;
      const r = await get('/api/trade/ticker' + query({ m: id, acct: src })).catch(() => null);
      if (g !== gen || !r || !r.market || r.market.id !== id) return null;
      if (!markets.has(id)) markets.set(id, { ...toMarket(r.market), listed: false });
      takeQuote(id, r.q);
      return { ...markets.get(id) };
    },
    async getMarkets() {
      await loadList(!markets.size);
      return order.map((id) => ({ ...markets.get(id) }));
    },
    async getTickers() {
      await loadList(!markets.size);
      return allTickers();
    },
    getTicker: loadTicker,
    getCandles,
    getSparks,
    async getBook({ market, depth = BOOK_DEPTH, group: g = 0 }) {
      await ensureList();
      if (!markets.has(market)) return null;
      if (!books.has(market) || stream.focused().market !== market) await loadBook(market);
      return bookOut(market, depth, g);
    },
    async getTrades({ market, limit = 50 }) {
      await ensureList();
      if (!markets.has(market)) return [];
      const r = await get('/api/trade/trades' + query({ m: market, acct: src }));
      return r.trades.map(toTrade(market)).reverse().slice(0, limit);
    }
  };
}
