const assert = require('assert');
const { roundTrips, perpsDetect } = require(require('path').join(__dirname, '..', '..', 'server', 'riskscan.js'));
const t0 = Date.parse('2026-12-01T10:00:00Z');
const F = (acct, market, side, sz, s, realized) => ({ acct_id: acct, market, side, sz, created_at: new Date(t0 + s * 1000).toISOString(), realized: realized || 0 });
// 31 positions via Reverse: open 1, then 30 reverse fills of 2, then close 1
const fl = [F(1, 'BTC-PERP', 'buy', 1, 0)];
for (let i = 1; i <= 30; i++) fl.push(F(1, 'BTC-PERP', i % 2 ? 'sell' : 'buy', 2, i * 10, 5));
fl.push(F(1, 'BTC-PERP', 'sell', 1, 310, 5));
let t = roundTrips(fl);
assert.strictEqual(t.length, 31, 'flip chain trips ' + t.length);
t.forEach((x, i) => { assert.strictEqual(x.sec, 10); assert.strictEqual(x.realized, 5); assert.strictEqual(x.open, t0 + i * 10000); assert.strictEqual(x.fills, i === 0 ? 2 : 2); });
// latency fires on the flip chain (default th 30s, 75%, 20 trips)
const hits = perpsDetect({ fills: fl, positions: [], funding: [], th: {}, on: { lev: false, oi: false, funding: false } });
assert.ok(hits.some((h) => h.type === 'latency' && /31 round trips/.test(h.sum)), JSON.stringify(hits));
// normal chains unchanged: scale in, scale out, partial closes
t = roundTrips([F(1, 'BTC-PERP', 'buy', 1, 0), F(1, 'BTC-PERP', 'buy', 1, 10), F(1, 'BTC-PERP', 'sell', 2, 20, 5), F(1, 'ETH-PERP', 'sell', 1, 21)]);
assert.deepStrictEqual(t.map((x) => [x.market, x.sec, x.realized, x.fills]), [['BTC-PERP', 20, 5, 3]]);
t = roundTrips([F(1, 'BTC-PERP', 'sell', 3, 0), F(1, 'BTC-PERP', 'buy', 1, 5, 1), F(1, 'BTC-PERP', 'buy', 2, 9, 2), F(1, 'BTC-PERP', 'buy', 1, 100), F(1, 'BTC-PERP', 'sell', 1, 160, -3)]);
assert.deepStrictEqual(t.map((x) => [x.open - t0, x.sec, x.realized, x.fills]), [[0, 9, 3, 3], [100000, 60, -3, 2]]);
// over-close in a partial: long 2, sell 1, sell 3 -> trip 1 ends at s=20, short 2 opens at s=20, closed at 50
t = roundTrips([F(2, 'SOL-PERP', 'buy', 2, 0), F(2, 'SOL-PERP', 'sell', 1, 10, 1), F(2, 'SOL-PERP', 'sell', 3, 20, 1), F(2, 'SOL-PERP', 'buy', 2, 50, 4)]);
assert.deepStrictEqual(t.map((x) => [x.open - t0, x.close - t0, x.realized, x.fills]), [[0, 20000, 2, 3], [20000, 50000, 4, 2]]);
// open trip with no close is not counted; float residue still closes
assert.strictEqual(roundTrips([F(1, 'BTC-PERP', 'buy', 0.1, 0), F(1, 'BTC-PERP', 'buy', 0.2, 1)]).length, 0);
assert.strictEqual(roundTrips([F(1, 'BTC-PERP', 'buy', 0.1, 0), F(1, 'BTC-PERP', 'buy', 0.2, 1), F(1, 'BTC-PERP', 'sell', 0.3, 2)]).length, 1);
// flip leaves open position: closing part counted, open remainder not
assert.strictEqual(roundTrips([F(1, 'BTC-PERP', 'buy', 1, 0), F(1, 'BTC-PERP', 'sell', 2, 5, 1)]).length, 1);
console.log('ok: flip chain 31 trips, latency fires, normal chains unchanged');
