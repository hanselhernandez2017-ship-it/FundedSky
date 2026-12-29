'use strict';
// PTE market data against the fake engine: node tools/qa/pte_market.test.js
const assert = require('assert');
const client = require('../../server/pte/client');
const { createStream } = require('../../server/pte/ws');
const market = require('../../server/pte/market');
const fake = require('../dev/pte-fake/server');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what) => { for (let i = 0; i < 200; i++) { if (fn()) return; await sleep(20); } throw new Error('timed out: ' + what); };

(async () => {
  const F = await fake.start({ port: 0, delayMs: 0, bases: ['BTC', 'ETH', 'SOL'] });
  delete process.env.PTE_BASE;
  client.setCredentials(async () => ({ gatewayUrl: F.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  // every subscription the module takes, counted by channel
  const open = {}; let board = 'open';
  const counting = (opts) => {
    const s = createStream(opts); const real = s.market;
    s.market = (m) => { open[m.channel] = (open[m.channel] || 0) + 1; const off = real(m); return () => { open[m.channel]--; off(); }; };
    return s;
  };
  const M = market.create({ createStream: counting, offered: null, controls: async () => {}, statusOf: () => board, marketStatus: () => ({ all: false, status: {} }), config: async () => ({ minNotional: 10, takerBps: 4.5, makerBps: 1.5 }), ours: null, lingerMs: 50, checkMs: 50, staleMs: 4000, bookMs: 1500, log: () => {} });
  try {
    const L = await M.markets();
    assert.deepStrictEqual(L.markets.map((r) => r.id).sort(), ['BTC-PERP', 'ETH-PERP', 'SOL-PERP']);
    const btc = L.markets.find((r) => r.id === 'BTC-PERP');
    // the same keys as marketRow in server/trade/api.js
    // plus logo: our /api/trade/logo route when the engine's instrument has a usable logo (the fake's have one; server/pte/logos.js)
    assert.deepStrictEqual(Object.keys(btc).sort(), 'id label sym name cat szDec maxLev thin mid prev vol funding halted status mark oracle oi openInterest high24 low24 pxDec tick sizeStep minNotional takerFee makerFee mmr hours logo'.split(' ').sort());
    assert.match(btc.logo, /^\/api\/trade\/logo\/BTC-PERP\?v=[0-9a-f]{12}$/);
    assert.strictEqual(btc.tick, 0.1); assert.strictEqual(btc.sizeStep, 0.001); assert.strictEqual(btc.szDec, 3);
    assert.strictEqual(btc.maxLev, 20); assert.strictEqual(btc.halted, false); assert.ok(btc.mid > 0 && btc.vol > 0);
    assert.strictEqual(open.ticker, 3);

    const T = await M.ticker('BTC-PERP');
    assert.ok(T.high >= T.low && T.nextFunding > Date.now() && T.q.bid < T.q.ask);
    await assert.rejects(M.ticker('DOGE-PERP'), (e) => e.status === 404);

    const B = await M.book('BTC-PERP');
    assert.strictEqual(B.book.bids.length, 20); assert.ok(typeof B.book.bids[0][0] === 'number' && B.book.bids[0][0] < B.book.asks[0][0]);
    const R = await M.trades('BTC-PERP');
    assert.ok(R.trades.length && ['buy', 'sell'].includes(R.trades[0].side)); assert.ok(R.trades[0].t <= R.trades[R.trades.length - 1].t);

    const before = F.state.apiRequests;
    const [C, C2] = await Promise.all([M.candles('BTC-PERP', '1m', 500), M.candles('BTC-PERP', '1m', 50)]);
    assert.strictEqual(C.candles.length, 500); assert.strictEqual(C2.candles.length, 50);
    assert.strictEqual(F.state.apiRequests, before + 1, 'one REST read for both, then cached');
    assert.deepStrictEqual(Object.keys(C.candles[0]).sort(), ['c', 'coin', 'h', 'iv', 'l', 'o', 't', 'v']);
    const P = await M.candles('BTC-PERP', '1m', 10, C.candles[100].t);
    assert.ok(P.candles.length === 10 && P.candles[9].t < C.candles[100].t && P.before === C.candles[100].t);

    // two viewers, one engine subscription per channel
    const seen = [{ q: 0, book: null, trades: 0, candle: 0, status: [] }, { q: 0, book: null, trades: 0, candle: 0, status: [] }];
    const offs = seen.map((s) => M.watch('BTC-PERP', { iv: '1m', onQuote: () => s.q++, onBook: (b) => { s.book = b; }, onTrades: () => s.trades++, onCandle: () => s.candle++, onStatus: (x) => s.status.push(x) }));
    await until(() => seen.every((s) => s.q > 1 && s.book && s.trades && s.candle), 'live frames');
    assert.deepStrictEqual(open, { ticker: 3, book: 1, trades: 1, candles: 1 });

    F.state.instruments[0].feed = 'STALE';
    await until(() => seen[0].status.some((x) => x.halted && x.why === 'stale'), 'halted');
    await until(() => seen[0].book.bids.length === 0 && seen[0].book.asks.length === 0, 'book hidden when not synced');
    assert.strictEqual(M.quote('BTC-PERP').halted, true);
    assert.deepStrictEqual((await M.book('BTC-PERP')).book.bids, []);
    F.state.instruments[0].feed = 'LIVE';
    await until(() => seen[0].status.some((x) => !x.halted) && seen[0].book.bids.length, 'resumed');

    board = 'halted'; M.check('BTC-PERP');
    assert.strictEqual(seen[1].status[seen[1].status.length - 1].why, 'halted by FundedSky'); board = 'open';
    assert.ok(M.mids()['ETH-PERP'] > 0);

    offs[0](); await sleep(120); assert.strictEqual(open.book, 1, 'the second viewer keeps it');
    offs[1](); await sleep(120); assert.deepStrictEqual(open, { ticker: 3, book: 0, trades: 0, candles: 0 });

    // other engine shapes, the reason each instrument is left out, and the diagnostics probe
    const add = (x) => { const p = 10; F.state.instruments.push(Object.assign({ tickSize: '0.01', stepSize: '0.1', minQty: '0.1', maxLeverage: 20, price: p, open: p, high: p, low: p, depth: null, feed: 'LIVE', status: 'TRADING' }, x)); };
    add({ instrumentId: 'DOGE-USDT-PERP', base: 'DOGE', kind: 'PERPETUAL', listStatus: 'ACTIVE' });
    add({ instrumentId: 'AVAX_USDT_PERP', base: 'AVAX', kind: 'perp', listStatus: 'open' });
    add({ instrumentId: 'LINKUSDT', base: 'LINK', kind: 'LINEAR_PERPETUAL' });
    add({ instrumentId: 'ETHUSDC-PERP', base: 'ETH', quote: 'USDC' });
    add({ instrumentId: 'ESZ6', base: 'ES', quote: 'USD', kind: 'FUTURE' });
    add({ instrumentId: 'OLDUSDT-PERP', base: 'OLD', listStatus: 'DELISTED' });
    const D = market.create({ createStream, offered: null, controls: async () => {}, statusOf: () => 'open', marketStatus: () => ({ all: false, status: {} }), config: async () => ({}), ours: null, log: (x) => logs.push(x), failMs: 3000 });
    const logs = [];
    try {
      const inv = await D.inventory();
      assert.strictEqual(inv.error, null); assert.strictEqual(inv.engineCount, 9);
      assert.deepStrictEqual(inv.mapped.map((x) => x.id).sort(), ['AVAX-PERP', 'BTC-PERP', 'DOGE-PERP', 'ETH-PERP', 'LINK-PERP', 'SOL-PERP']);
      assert.strictEqual(inv.mappedCount, 6); assert.strictEqual(D.instrument('DOGE-PERP').status, 'TRADING'); assert.strictEqual(D.instrument('AVAX-PERP').status, 'TRADING');
      const why = Object.fromEntries(inv.unmapped.map((x) => [x.pteId, x.reason]));
      assert.deepStrictEqual(Object.keys(why).sort(), ['ESZ6', 'ETHUSDC-PERP', 'OLDUSDT-PERP']);
      assert.match(why['ETHUSDC-PERP'], /duplicate/); assert.match(why.ESZ6, /FUTURE/); assert.strictEqual(why['OLDUSDT-PERP'], 'status DELISTED');
      assert.ok(inv.kinds.PERPETUAL_LINEAR >= 3 && inv.kinds.FUTURE === 1 && inv.quotes.USDC === 1 && inv.statuses.DELISTED === 1);
      assert.strictEqual(inv.sample.length, 3); assert.strictEqual(inv.sample[0].instrumentId, 'BTCUSDT-PERP'); assert.strictEqual(inv.sample[0].maintenanceMarginTiers, '[1 items]');
      const pr = await D.probe('DOGE-PERP', '1h');
      assert.ok(pr.ticker.ok && pr.ticker.mid > 0 && pr.book.ok && pr.book.rows > 0 && pr.trades.ok && pr.candles.ok && pr.candles.usable > 0, JSON.stringify(pr));
      assert.deepStrictEqual(pr.candles.query, { source: 'last', interval: '1h', limit: 500 });
      assert.ok((await D.candles('AVAX-PERP', '1h', 50)).candles.length === 50, 'an underscore id reads candles');

      // the engine refuses our candle params: one log line, the spec's from/to form is tried and works
      await fetch(F.url + '/_fake/candles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refuse: ['source', 'limit'] }) });
      const pr2 = await D.probe('SOL-PERP', '4h');
      assert.ok(!pr2.candles.ok && pr2.candles.status === 400 && /unsupported query parameter/.test(pr2.candles.detail) && pr2.candlesAlt.ok && pr2.candlesAlt.usable > 0, JSON.stringify(pr2.candles));
      const C4 = await Promise.all(['BTC-PERP', 'ETH-PERP', 'SOL-PERP'].map((id) => D.candles(id, '4h', 100)));
      assert.ok(C4.every((c) => c.candles.length === 100));
      assert.strictEqual(logs.filter((x) => /refused candle params/.test(x)).length, 1, 'one log line, not one per market: ' + logs.join(' | '));

      // the engine fails candles: a 502 with a code, remembered so 40 sparklines do not each hit the engine
      await fetch(F.url + '/_fake/candles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 500 }) });
      const ids6 = ['BTC-PERP', 'ETH-PERP', 'SOL-PERP', 'DOGE-PERP', 'AVAX-PERP', 'LINK-PERP'];
      const burst = await Promise.allSettled([].concat(...Array.from({ length: 7 }, () => ids6)).map((id) => D.candles(id, '15m', 50)));
      assert.ok(burst.every((r) => r.status === 'rejected' && r.reason.status === 502 && r.reason.apiCode === 'candles_unavailable' && r.reason.engineCode === 'INTERNAL'), JSON.stringify(burst[0]));
      const reads = F.state.candleReads; assert.ok(reads <= ids6.length * 3, '42 requests, at most one read (with its retries) per market: ' + reads);
      await assert.rejects(D.candles('BTC-PERP', '15m', 50), (e) => e.status === 502);
      assert.strictEqual(F.state.candleReads, reads, 'a failure is cached');
      await fetch(F.url + '/_fake/candles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      await sleep(3100);
      assert.strictEqual((await D.candles('BTC-PERP', '15m', 50)).candles.length, 50, 'after the cache time it reads again');
    } finally { D.stop(); }

    // not connected: a clear refusal and no stream
    client.setCredentials(async () => null);
    const N = market.create({ log: () => {} , offered: null });
    await assert.rejects(N.ready(), (e) => e.code === 'NOT_CONFIGURED');
    console.log('pte_market: all passed');
  } finally { M.stop(); F.stop(); }
  assert.deepStrictEqual(open, { ticker: 0, book: 0, trades: 0, candles: 0 });
})().catch((e) => { console.error(e); process.exit(1); });
