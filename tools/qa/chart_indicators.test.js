// Trade 2 chart maths (web/trade2/src/chart/ind/math.js, chart/calc.js) against published and hand-worked values.
//   node tools/qa/chart_indicators.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

// the browser files are ES modules without imports: drop "export" and collect the names
function load(file) {
  const src = fs.readFileSync(path.join(__dirname, '../../web/trade2/src/chart', file), 'utf8');
  const names = [...src.matchAll(/^export (?:function|const) (\w+)/gm)].map((x) => x[1]);
  return new Function(src.replace(/^export /gm, '') + '\nreturn {' + names.join(',') + '};')();
}
const m = load('ind/math.js');
const calc = load('calc.js');
const reg = (() => {
  const src = fs.readFileSync(path.join(__dirname, '../../web/trade2/src/chart/ind/registry.js'), 'utf8').replace(/^import .*$/m, '').replace(/^export /gm, '');
  return new Function('m', src + '\nreturn { cleanList };')(m);
})();

let pass = 0;
let fail = 0;
const test = (name, fn) => { try { fn(); pass++; console.log('PASS', name); } catch (e) { fail++; console.log('FAIL', name, e.message); } };
const near = (got, want, tol = 0.01, what = '') => {
  assert.ok(got != null && Math.abs(got - want) <= tol, what + ' got ' + got + ' want ' + want);
};
const nearAll = (got, want, tol, what) => want.forEach((w, i) => (w == null ? assert.strictEqual(got[i], null, what + '[' + i + ']') : near(got[i], w, tol, what + '[' + i + ']')));
const bar = (i, high, low, close, volume = 1, open = close) => ({ time: i * 86400, open, high, low, close, volume });

// StockCharts' worked example for the 10-day SMA / EMA
const EMA_IN = [22.2734, 22.194, 22.0847, 22.1741, 22.184, 22.1344, 22.2337, 22.4323, 22.2436, 22.2933, 22.1542, 22.3926, 22.3816, 22.6109, 23.3558, 24.0519, 23.753, 23.8324, 23.9516, 23.6338];
test('SMA and EMA match the published 10-period table', () => {
  near(m.sma(EMA_IN, 10)[9], 22.22);
  near(m.sma(EMA_IN, 10)[10], 22.21);
  const e = m.ema(EMA_IN, 10);
  assert.strictEqual(e[8], null);
  nearAll(e.slice(9), [22.22, 22.21, 22.24, 22.27, 22.33, 22.52, 22.8, 22.97, 23.13, 23.28, 23.34], 0.01, 'ema');
});

// Wilder's RSI, StockCharts' worked example
const RSI_IN = [44.3389, 44.0902, 44.1497, 43.6124, 44.3278, 44.8264, 45.0955, 45.4245, 45.8433, 46.0826, 45.8931, 46.0328, 45.614, 46.282, 46.282, 46.0028, 46.0328, 46.4116, 46.2222, 45.6439];
test('RSI 14 matches the published table', () => {
  const r = m.rsi(RSI_IN, 14);
  assert.strictEqual(r[13], null);
  nearAll(r.slice(14), [70.53, 66.32, 66.55, 69.41, 66.36, 57.97], 0.07, 'rsi');
});

test('Bollinger Bands: population deviation', () => {
  const r = m.bollinger([2, 4, 4, 4, 5, 5, 7, 9], 8, 2);
  near(r.mid[7], 5, 1e-9);
  near(r.up[7], 9, 1e-9);
  near(r.lo[7], 1, 1e-9);
});

test('MACD: fast minus slow, signal average of the line, histogram their difference', () => {
  const v = Array.from({ length: 12 }, (x, i) => i + 1);
  const r = m.macd(v, 3, 6, 3);
  // on a straight line an EMA lags by (len-1)/2: 1 and 2.5, so the line is 1.5 everywhere it exists
  assert.strictEqual(r.line[4], null);
  near(r.line[5], 1.5, 1e-9);
  near(r.line[11], 1.5, 1e-9);
  assert.strictEqual(r.sig[6], null);
  near(r.sig[7], 1.5, 1e-9);
  near(r.hist[11], 0, 1e-9);
});

test('Stochastic %K and %D', () => {
  const bars = [bar(0, 10, 8, 9), bar(1, 11, 9, 10), bar(2, 12, 10, 11), bar(3, 13, 9, 10), bar(4, 14, 11, 14)];
  const r = m.stochastic(bars, 3, 1, 2);
  nearAll(r.k, [null, null, 75, 25, 100], 1e-9, 'k');
  nearAll(r.d, [null, null, null, 50, 62.5], 1e-9, 'd');
  near(m.stochastic([bar(0, 5, 5, 5), bar(1, 5, 5, 5)], 2, 1, 1).k[1], 50, 1e-9, 'flat');
});

test('True range and ATR use the previous close, Wilder smoothing', () => {
  const bars = [bar(0, 10, 8, 9), bar(1, 12, 11, 11.5), bar(2, 12, 9, 10), bar(3, 11, 10, 10.5)];
  nearAll(m.trueRange(bars), [2, 3, 3, 1], 1e-9, 'tr');
  nearAll(m.atr(bars, 3), [null, null, 8 / 3, (8 / 3 * 2 + 1) / 3], 1e-9, 'atr');
});

test('OBV matches the published table', () => {
  const closes = [10, 10.15, 10.17, 10.13, 10.11, 10.15, 10.2, 10.2, 10.22, 10.21];
  const vols = [25200, 30000, 25600, 32000, 23000, 40000, 36000, 20500, 23000, 27500];
  nearAll(m.obv(closes.map((c, i) => bar(i, c, c, c, vols[i]))), [0, 30000, 55600, 23600, 600, 40600, 76600, 76600, 99600, 72100], 0, 'obv');
});

test('VWAP weights by volume and restarts each day, week or month', () => {
  const at = (t, p, v) => ({ time: t, open: p, high: p, low: p, close: p, volume: v });
  const bars = [at(0, 10, 1), at(3600, 20, 3), at(86400, 30, 2), at(90000, 60, 1)];
  nearAll(m.vwap(bars, 'session'), [10, 17.5, 30, 40], 1e-9, 'session');
  near(m.vwap(bars, 'week')[3], (10 + 60 + 60 + 60) / 7, 1e-9, 'week');
});
test('VWAP: a half-loaded first session is blank unless its earlier part is seeded', () => {
  const at = (t, p, v) => ({ time: t, open: p, high: p, low: p, close: p, volume: v });
  const bars = [at(3600, 20, 1), at(86400, 30, 1)];
  nearAll(m.vwap(bars, 'session', null, true), [null, 30], 1e-9, 'blank');
  nearAll(m.vwap(bars, 'session', { start: 0, pv: 30, v: 3 }, true), [(30 + 20) / 4, 30], 1e-9, 'seeded');
});
test('Anchored VWAP starts at its bar', () => {
  const bars = [bar(0, 10, 10, 10), bar(1, 20, 20, 20), bar(2, 40, 40, 40, 3)];
  nearAll(m.anchoredVwap(bars, 86400), [null, 20, 35], 1e-9, 'avwap');
});

test('Ichimoku midpoints', () => {
  const bars = Array.from({ length: 60 }, (x, i) => bar(i, i + 2, i, i + 1));
  const r = m.ichimoku(bars, 9, 26, 52);
  near(r.tenkan[59], (61 + 51) / 2, 1e-9);
  near(r.kijun[59], (61 + 34) / 2, 1e-9);
  near(r.spanA[59], ((61 + 51) / 2 + (61 + 34) / 2) / 2, 1e-9);
  near(r.spanB[59], (61 + 8) / 2, 1e-9);
  assert.strictEqual(r.spanB[50], null);
});

test('Supertrend trails under a rise and flips above a fall', () => {
  const up = Array.from({ length: 30 }, (x, i) => bar(i, 100 + i * 2 + 1, 100 + i * 2 - 1, 100 + i * 2));
  const down = Array.from({ length: 30 }, (x, i) => bar(30 + i, 158 - i * 4 + 1, 158 - i * 4 - 1, 158 - i * 4));
  const r = m.supertrend(up.concat(down), 10, 3);
  assert.strictEqual(r.dir[29], 1);
  assert.ok(r.value[29] < up[29].close);
  near(r.value[29], 158 - 3 * 3, 0.05, 'band');
  assert.strictEqual(r.dir[59], -1);
  assert.ok(r.value[59] > down[29].close);
});

test('Parabolic SAR: first values of a rise, and the flip to the extreme point', () => {
  const bars = [bar(0, 10, 9, 9.5), bar(1, 11, 10, 10.5), bar(2, 12, 11, 11.5), bar(3, 13, 12, 12.5), bar(4, 9, 8, 8.5)];
  const r = m.psar(bars);
  // starts at the first low (9); bar 2: 9 + 0.02*(11-9) = 9.04, held under the two lows before it (9); bar 3: 9 + 0.04*(12-9)
  near(r.value[1], 9, 1e-9);
  near(r.value[2], 9, 1e-9);
  near(r.value[3], 9.12, 1e-9);
  assert.strictEqual(r.dir[4], -1);
  near(r.value[4], 13, 1e-9, 'flip');
});

test('Pivot points from the previous day and week', () => {
  const l = m.pivotLevels(110, 90, 105);
  near(l.p, 101.6667, 1e-3); near(l.r1, 113.3333, 1e-3); near(l.s1, 93.3333, 1e-3);
  near(l.r2, 121.6667, 1e-3); near(l.s2, 81.6667, 1e-3); near(l.r3, 133.3333, 1e-3); near(l.s3, 73.3333, 1e-3);
  const days = [bar(10, 110, 90, 105), bar(11, 200, 150, 160)];
  const chart = [{ time: 10 * 86400 + 60 }, { time: 11 * 86400 + 60 }];
  const r = m.pivots(chart, days, 'day');
  assert.strictEqual(r.p[0], null);
  near(r.p[1], 101.6667, 1e-3);
  // day 4 is a Monday: the week before holds days 0-3
  const w = m.pivots([{ time: 4 * 86400 }], [bar(0, 110, 90, 95), bar(3, 108, 92, 105), bar(4, 300, 200, 250)], 'week');
  near(w.p[0], 101.6667, 1e-3);
});

test('Keltner: EMA basis, ATR bands', () => {
  const bars = Array.from({ length: 30 }, (x, i) => bar(i, 12, 8, 10));
  const r = m.keltner(bars, 20, 2, 10);
  near(r.mid[29], 10, 1e-9); near(r.up[29], 18, 1e-9); near(r.lo[29], 2, 1e-9);
});

test('A window longer than the data gives no values, and no data is safe', () => {
  assert.ok(m.sma([1, 2], 5).every((x) => x === null));
  assert.ok(m.rsi([1, 2], 14).every((x) => x === null));
  assert.deepStrictEqual(m.ema([], 9), []);
  assert.deepStrictEqual(m.psar([]).value, []);
  assert.deepStrictEqual(m.supertrend([], 10, 3).value, []);
});

test('Timeframes: every one buckets, aggregates and ends where the next begins', () => {
  const want = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d', '3d', '1w', '1M'];
  assert.deepStrictEqual(Object.keys(calc.TFS), want);
  const served = ['1m', '5m', '15m', '1h', '4h', '1d'];
  for (const tf of want) {
    const src = calc.sourceOf(tf, served);
    assert.ok(served.includes(src.tf), tf + ' built from a served timeframe');
    const t = calc.bucket(1798468200, tf);
    assert.strictEqual(calc.bucket(t, tf), t, tf);
    assert.strictEqual(calc.bucket(calc.barEnd(t, tf), tf), calc.barEnd(t, tf), tf);
  }
  const base = [0, 1, 2, 3].map((i) => bar(i, 10 + i, 5 - i, 7 + i, 2));
  const d3 = calc.aggregate(base, '3d', false);
  assert.strictEqual(d3.length, 2);
  assert.deepStrictEqual(d3[0], { time: 0, open: 7, high: 12, low: 3, close: 9, volume: 6 });
});

// the extra charts of a layout: live bars from mids, history read only after a bar closes
(async () => {
  const src = fs.readFileSync(path.join(__dirname, '../../web/trade2/src/chart/live.js'), 'utf8').replace(/^import .*$/m, '').replace(/^export /gm, '');
  const createLiveBar = new Function('bucket', src + '\nreturn createLiveBar;')(calc.bucket);
  const got = [];
  let reads = 0;
  let clock = 0;
  const live = createLiveBar({ tf: '1m', onBar: (b) => got.push(b), delay: () => 0, now: () => clock, fetch: async () => { reads++; return [{ time: 0, open: 10, high: 15, low: 9, close: 12, volume: 7 }]; } });
  live.price(11, 30);
  live.seed({ time: 0, open: 10, high: 11, low: 10, close: 11, volume: 5 });
  live.price(12, 40);
  live.price(12, 41);
  const same = got.length;
  live.price(12, 61);
  const flat = got.length;
  live.price(13, 62);
  await new Promise((r) => setTimeout(r, 20));
  live.stop();
  test('Layout charts: mids move the last bar, a new bar needs a price change, and one history read follows a close', () => {
    assert.strictEqual(same, 1);
    assert.strictEqual(flat, 1);
    assert.deepStrictEqual(got[1], { time: 60, open: 13, high: 13, low: 13, close: 13, volume: 0 });
    assert.strictEqual(reads, 1);
    assert.strictEqual(got[2].history[0].volume, 7);
  });
  finish();
})();

test('Saved indicators from the old list keep their settings; bad colours and ids are dropped', () => {
  const old = [{ id: 'vol', type: 'vol' }, { id: 'ma1', type: 'ma', len: 50, src: 'hl2', c: 1 }, { id: 'ema1', type: 'ema', len: 9, src: 'close', c: 2 }, { id: 'vw', type: 'vwap' },
    { id: 'b', type: 'bb', len: 30, mult: 2.5, src: 'open', basis: false }, { id: 'r', type: 'rsi', len: 7, src: 'close' }, { id: 'm', type: 'macd', fast: 5, slow: 35, sig: 5, src: 'close', hidden: true }];
  const got = reg.cleanList(old);
  assert.strictEqual(got.length, old.length);
  old.forEach((x, i) => { for (const k of Object.keys(x)) assert.strictEqual(got[i][k], x[k], x.type + '.' + k); });
  const [bad] = reg.cleanList([{ id: 'a"><img src=x>', type: 'ma', colors: { ma: 'red" onload="x', x: '#AbC123' } }]);
  assert.strictEqual(bad.id, 'aimgsrcx');
  assert.deepStrictEqual(bad.colors, { x: '#AbC123' });
});

function finish() {
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
}
