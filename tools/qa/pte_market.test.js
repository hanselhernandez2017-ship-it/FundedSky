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
  const F = await fake.start({ port: 0, delayMs: 0 });
  delete process.env.PTE_BASE;
  client.setCredentials(async () => ({ gatewayUrl: F.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  // every subscription the module takes, counted by channel
  const open = {}; let board = 'open';
  const counting = (opts) => {
    const s = createStream(opts); const real = s.market;
    s.market = (m) => { open[m.channel] = (open[m.channel] || 0) + 1; const off = real(m); return () => { open[m.channel]--; off(); }; };
    return s;
  };
  const M = market.create({ createStream: counting, controls: async () => {}, statusOf: () => board, marketStatus: () => ({ all: false, status: {} }), config: async () => ({ minNotional: 10, takerBps: 4.5, makerBps: 1.5 }), ours: null, lingerMs: 50, checkMs: 50, staleMs: 4000, bookMs: 1500, log: () => {} });
  try {
    const L = await M.markets();
    assert.deepStrictEqual(L.markets.map((r) => r.id).sort(), ['BTC-PERP', 'ETH-PERP', 'SOL-PERP']);
    const btc = L.markets.find((r) => r.id === 'BTC-PERP');
    // the same keys as marketRow in server/trade/api.js
    assert.deepStrictEqual(Object.keys(btc).sort(), 'id label sym name cat szDec maxLev thin mid prev vol funding halted status mark oracle oi openInterest high24 low24 pxDec tick sizeStep minNotional takerFee makerFee mmr hours'.split(' ').sort());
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

    // not connected: a clear refusal and no stream
    client.setCredentials(async () => null);
    const N = market.create({ log: () => {} });
    await assert.rejects(N.ready(), (e) => e.code === 'NOT_CONFIGURED');
    console.log('pte_market: all passed');
  } finally { M.stop(); F.stop(); }
  assert.deepStrictEqual(open, { ticker: 0, book: 0, trades: 0, candles: 0 });
})().catch((e) => { console.error(e); process.exit(1); });
