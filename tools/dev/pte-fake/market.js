'use strict';
// Fake PTE market data (dev only): book, ticker, trades and candles around the state's mark price.
//
// Needs from state.js:
//   state.instruments        array or Map of {instrumentId (or id), tickSize?}
//   state.mark(id)           current mark price (number or decimal string)
//   state.feedState?(id)     optional, default 'LIVE'; anything else makes the book synced:false
//   state.auth(token)        only for the REST routes
//
// Use: const market = createMarket(state);
//      if (market.handle(req, res, url)) return;   // GET /v1/instruments/{id}/book|ticker|trades|candles
const INTERVALS = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '30m': 1800e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 };
const DEPTHS = [5, 10, 20, 50];

// deterministic 0..1 from a string
function noise(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

function createMarket(state) {
  const live = new Map();
  let tradeId = 0;
  const find = (id) => [...(state.instruments.values ? state.instruments.values() : state.instruments)].find((i) => (i.instrumentId || i.id) === id);
  const feed = (id) => (state.feedState ? state.feedState(id) : 'LIVE');
  const tickOf = (id) => Number((find(id) || {}).tickSize) || 0.01;
  const dp = (t) => (String(t).split('.')[1] || '').length;
  const px = (id, v) => { const t = tickOf(id); return (Math.round(v / t) * t).toFixed(dp(t)); };
  const q = (v) => v.toFixed(3);

  // candles seen since start, kept per 1m bucket so charts follow /_fake/mark
  function record(id) {
    const p = Number(state.mark(id));
    const t = Math.floor(Date.now() / 60e3) * 60e3;
    if (!live.has(id)) live.set(id, { start: p, bars: new Map() });
    const e = live.get(id);
    const b = e.bars.get(t);
    if (!b) e.bars.set(t, { o: p, h: p, l: p, c: p });
    else { b.h = Math.max(b.h, p); b.l = Math.min(b.l, p); b.c = p; }
    return e;
  }

  function bar(id, openTime, ms, source) {
    const e = record(id);
    const inside = [...e.bars].filter(([t]) => t >= openTime && t < openTime + ms).map((x) => x[1]);
    let o, h, l, c;
    if (inside.length) {
      o = inside[0].o; c = inside[inside.length - 1].c;
      h = Math.max(...inside.map((b) => b.h)); l = Math.min(...inside.map((b) => b.l));
    } else {
      const at = (t) => e.start * (1 + (noise(id + t) - 0.5) * 0.004);
      o = at(openTime); c = at(openTime + ms);
      h = Math.max(o, c) * 1.0005; l = Math.min(o, c) * 0.9995;
    }
    const volume = source === 'mark' ? 0 : 5 + noise(id + 'v' + openTime) * 50;
    return { openTime, open: px(id, o), high: px(id, h), low: px(id, l), close: px(id, c), volume: q(volume), trades: source === 'mark' ? 0 : Math.ceil(volume * 3) };
  }

  // state.oi[id] (/_fake/oi): { usd, status }; none set: MISSING, as the engine says before a first reading
  function oiOf(id) {
    const x = (state.oi || {})[id] || { status: 'MISSING' }; const live = x.status === 'LIVE';
    return { openInterestUsd: live ? String(x.usd) : null, openInterestVenue: live ? 'HYPERLIQUID' : null, openInterestTsUs: live ? Date.now() * 1000 : null, openInterestStatus: x.status || 'MISSING' };
  }

  const m = {
    check(sub) {
      if (!find(sub.instrumentId)) return 'unknown instrument';
      if (sub.channel === 'candle') return INTERVALS[sub.interval] && (sub.source === 'last' || sub.source === 'mark') ? null : 'bad interval or source';
      if (!['book', 'ticker', 'trades'].includes(sub.channel)) return 'unknown channel';
      return sub.channel === 'book' && !DEPTHS.includes(sub.depth) ? 'bad depth' : null;
    },
    book(id, depth = 20) {
      const synced = feed(id) === 'LIVE';
      const p = Number(state.mark(id)), t = tickOf(id);
      const side = (dir) => (synced ? Array.from({ length: depth }, (_, i) => [px(id, p + dir * t * (i + 1)), q(0.2 + noise(id + dir + i + Math.floor(Date.now() / 1000)) * 3)]) : []);
      return { instrumentId: id, depth, synced, bids: side(-1), asks: side(1), ts: Date.now() };
    },
    ticker(id) {
      const p = Number(state.mark(id)), t = tickOf(id), e = record(id);
      const open = e.start * (1 + (noise(id + 'd') - 0.5) * 0.04);
      const seen = [...e.bars.values()];
      return {
        instrumentId: id, last: px(id, p), mark: px(id, p), index: px(id, p), fundingRate: '0.0000125',
        nextFundingTime: (Math.floor(Date.now() / 3600e3) + 1) * 3600e3,
        bid: px(id, p - t), bidQty: '1.500', ask: px(id, p + t), askQty: '1.500', feedState: feed(id), ts: Date.now(),
        open24h: px(id, open), high24h: px(id, Math.max(open, ...seen.map((b) => b.h))), low24h: px(id, Math.min(open, ...seen.map((b) => b.l))),
        volume24h: q(1000 + noise(id + 'vol') * 9000), change24h: (p / open - 1).toFixed(6),
        ...oiOf(id),
      };
    },
    // newest first, as the REST route returns them
    trades(id, limit = 50) {
      const p = Number(state.mark(id)), t = tickOf(id), now = Date.now();
      return Array.from({ length: Math.min(limit, 200) }, (_, i) => {
        const buy = Math.random() > 0.5;
        return { id: String(now * 1000 + (tradeId++ % 1000)), price: px(id, p + (buy ? t : -t)), qty: q(0.001 + Math.random()), side: buy ? 'BUY' : 'SELL', ts: now - i * 200 };
      });
    },
    // from inclusive, to exclusive, chronological
    candles(id, { source = 'last', interval = '1m', from, to, limit = 500 } = {}) {
      const ms = INTERVALS[interval];
      const end = to != null ? Math.ceil(to / ms) * ms : Math.floor(Date.now() / ms) * ms + ms;
      const begin = from != null ? Math.floor(from / ms) * ms : end - Math.min(limit, 1500) * ms;
      const out = [];
      for (let t = Math.max(begin, end - 1500 * ms); t < end && t <= Date.now(); t += ms) out.push(bar(id, t, ms, source));
      return out.slice(-limit);
    },
    handle(req, res, url) {
      const r = /^\/v1\/instruments\/([^/]+)\/(book|ticker|trades|candles)$/.exec(url.pathname);
      if (!r || req.method !== 'GET') return false;
      const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); return true; };
      const fail = (status, code, message) => send(status, { error: { code, message } });
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '');
      if (!bearer || !state.auth(bearer[1])) return fail(401, 'UNAUTHORIZED', 'invalid or expired token');
      const id = decodeURIComponent(r[1]), what = r[2], g = (k) => url.searchParams.get(k);
      if (!find(id)) return fail(404, 'NOT_FOUND', 'unknown instrument');
      const num = (k, d) => (g(k) == null ? d : Number(g(k)));
      if (what === 'ticker') return send(200, m.ticker(id));
      if (what === 'book') {
        const depth = num('depth', 20);
        return DEPTHS.includes(depth) ? send(200, m.book(id, depth)) : fail(400, 'BAD_REQUEST', 'bad depth');
      }
      const limit = num('limit', what === 'trades' ? 50 : 500);
      if (!(limit >= 1)) return fail(400, 'BAD_REQUEST', 'bad limit');
      if (what === 'trades') return send(200, m.trades(id, limit));
      state.candleReads = (state.candleReads || 0) + 1;
      if (state.candleStatus) return fail(state.candleStatus, state.candleStatus >= 500 ? 'INTERNAL' : 'BAD_REQUEST', 'candles failing (fake control)');
      const extra = (state.candleRefuse || []).find((k) => g(k) != null);
      if (extra) return fail(400, 'BAD_REQUEST', 'unsupported query parameter: ' + extra);
      const o = { source: g('source') || 'last', interval: g('interval') || '1m', from: num('from'), to: num('to'), limit };
      if (m.check({ channel: 'candle', instrumentId: id, ...o })) return fail(400, 'BAD_REQUEST', 'bad interval or source');
      return send(200, m.candles(id, o));
    },
  };
  return m;
}

module.exports = { createMarket };
