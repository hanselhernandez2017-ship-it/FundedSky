'use strict';
// An order's pre-trade ticker read never waits behind the background refill (server/pte/market.js fetchTicker / ticker(id, prio),
// called with 'account' by server/pte/tradeapi.js checks()). Against the fake engine, with the ticker stream down (a dead stream)
// and the client queue simulated by holding 'bulk' ticker reads for 3 s:  node --test tools/qa/pte_ticker_prio.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const client = require('../../server/pte/client');
const market = require('../../server/pte/market');
const fake = require('../dev/pte-fake/server');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EventEmitter = require('events');
// a ticker stream that never delivers a frame (the stream is down)
const deadStream = () => Object.assign(new EventEmitter(), { market: () => () => {}, start() {}, stop() {} });

test('ticker(id, account) does not join an in-flight bulk read; same or lower priority still joins', async (t) => {
  const F = await fake.start({ port: 0, delayMs: 0, bases: ['BTC', 'ETH', 'SOL'] });
  delete process.env.PTE_BASE;
  client.setCredentials(async () => ({ gatewayUrl: F.url, apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  const calls = [];
  const slow = Object.assign({}, client, {
    // a bulk ticker answer is held 3 s and comes back stamped a minute old with a price of 1 (a slow, stale read)
    call: async (m, p, o) => {
      const tk = /\/ticker$/.test(p); if (tk) calls.push(o.prio); if (tk && o.prio === 'bulk') await sleep(3000);
      const r = await client.call(m, p, o);
      return tk && o.prio === 'bulk' && r && r.data ? Object.assign({}, r, { data: Object.assign({}, r.data, { ts: Date.now() - 60000, bid: '1', ask: '1', last: '1', mark: '1' }) }) : r;
    }
  });
  const M = market.create({ client: slow, offered: null, createStream: deadStream, controls: async () => {}, statusOf: () => 'open', marketStatus: () => ({ all: false, status: {} }), config: async () => ({ minNotional: 10 }), ours: null, tickerMs: 10, fillWaitMs: 50, log: () => {} });
  t.after(async () => { M.stop && M.stop(); await F.stop(); });
  // the market list starts the background refill ('bulk', held 3 s) and answers after fillWaitMs
  await M.markets();
  assert.ok(calls.includes('bulk'), 'a bulk refill is in flight');
  // an order's check: its own read at 'account' priority, answered at once
  calls.length = 0; let t0 = Date.now();
  const T = await M.ticker('BTC-PERP', 'account');
  assert.ok(Date.now() - t0 < 1500, 'account read did not wait for the bulk one: ' + (Date.now() - t0) + ' ms');
  assert.ok(calls.includes('account')); assert.ok(T.q.mid > 0);
  // a second bulk read while nothing is in flight for ETH, then a bulk caller joins it (one call), a market caller does not
  await sleep(20);
  const D = M.markets(); await sleep(60);
  calls.length = 0; t0 = Date.now();
  await M.ticker('ETH-PERP');
  assert.ok(Date.now() - t0 < 1500, 'market read did not wait for the bulk one either');
  assert.deepEqual(calls.filter((x) => x === 'market').length, 1);
  await D;
  // the first refill's bulk reads (held 3 s from the start) land now
  await sleep(3500);
  // the stale bulk answers landed after the fresh reads and were ignored (takeTicker keeps the newer ticker)
  assert.ok(M.quote('BTC-PERP').mid > 1000, 'BTC kept the fresh price: ' + M.quote('BTC-PERP').mid);
  assert.ok(M.quote('ETH-PERP').mid > 100, 'ETH kept the fresh price: ' + M.quote('ETH-PERP').mid);
});
