// Analytics page maths (server/analytics.js): pure, no database.
const assert = require('assert');
const A = require('../../server/analytics');
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} != ${b}`);

// Sharpe: mean / sample standard deviation x sqrt(365); needs 5 days and some spread
const R = [0.01, -0.005, 0.02, 0, -0.01];
const m = 0.003; const sd = Math.sqrt(R.reduce((s, v) => s + (v - m) ** 2, 0) / 4);
near(A.sharpe(R), (m / sd) * Math.sqrt(365));
assert.strictEqual(A.sharpe([0.01, 0.02, 0.03, 0.04]), null);
assert.strictEqual(A.sharpe([0, 0, 0, 0, 0]), null);

// Sortino: downside deviation over all days; null without a losing day
near(A.sortino(R), (m / Math.sqrt((0.005 ** 2 + 0.01 ** 2) / 5)) * Math.sqrt(365));
assert.strictEqual(A.sortino([0.01, 0.02, 0, 0.01, 0.01]), null);

// drawdown from compounded returns, and Calmar
const dd = A.drawdowns([0.1, -0.1, -0.1, 0.5]);
near(dd[0], 0); near(dd[1], -0.1); near(dd[2], -0.19); near(dd[3], 0);
near(A.maxDrawdown([0.1, -0.1, -0.1, 0.5]), 0.19);
assert.strictEqual(A.maxDrawdown([]), 0);
near(A.calmar(R), (m * 365) / 0.01);
assert.strictEqual(A.calmar([0.01, 0.01, 0.01, 0.01, 0.01]), null);

// profit factor
near(A.profitFactor([30, -10, 20, -15, 0]), 2);
assert.strictEqual(A.profitFactor([5, 6]), null);
assert.strictEqual(A.profitFactor([-5]), 0);

// streaks: break-even ends a run
assert.deepStrictEqual(A.streaks([1, 1, 1, -1, -1, 0, 1, -1, -1, -1]), { current: -3, longestWin: 3, longestLoss: 3, average: 2.25 });
assert.deepStrictEqual(A.streaks([]), { current: 0, longestWin: 0, longestLoss: 0, average: null });
assert.strictEqual(A.streaks([-1, 1, 1]).current, 2);

// durations: each bucket starts at its lower bound; break-even is not profitable
const D = A.durations([{ holdMs: 59999, pnl: 1 }, { holdMs: 60000, pnl: -1 }, { holdMs: 3600000, pnl: 0 }, { holdMs: 86400000, pnl: 2 }]);
assert.deepStrictEqual(D.map((d) => [d.label, d.win, d.loss]), [['<1m', 1, 0], ['1–5m', 0, 1], ['5–15m', 0, 0], ['15m–1h', 0, 0], ['1–4h', 0, 1], ['4–24h', 0, 0], ['>24h', 1, 0]]);

// days: quiet days count, funding comes from trade_days, today's end is the live equity
const fill = (at, realized, fee, bal) => ({ market: 'BTC-PERP', side: 'buy', px: 100, sz: 1, realized, fee, created_at: at, balance_after: bal, slip_bps: null });
const fills = [fill('2026-12-01T23:59:00Z', 0, 1, 999), fill('2026-12-03T00:00:00Z', 101, 1, 1099)];
const rows = [{ day: '2026-12-01', start_equity: 1000, end_equity: 999, funding: 0, trades: 1 }, { day: '2026-12-03', start_equity: 999, end_equity: null, funding: -2, trades: 1 }];
const days = A.dayList({ fills, rows, start: 1000, today: '2026-12-03', end: '2026-12-03', liveEq: 1100 });
assert.deepStrictEqual(days.map((d) => [d.day, d.net, d.start, d.end]), [['2026-12-01', -1, 1000, 999], ['2026-12-02', 0, 999, 999], ['2026-12-03', 98, 999, 1100]]);
near(days[2].ret, 98 / 999);
assert.deepStrictEqual(A.dayList({ fills: [], rows: [], start: 1000, today: '2026-12-03', end: '2026-12-03', liveEq: 1000 }), []);

// loss lines: daily from each day's start; a trailing line follows closed balances and stops at today's level
const S = { mode: 'perps', ddType: require('../../server/rules').TRAIL, start: 1000, maxLoss: 100, dll: 50, trail: { high: 1099, lock: 1000 } };
A.addLines(days, fills, S, 999);
assert.deepStrictEqual(days.map((d) => [d.dllLine, d.maxLine]), [[950, 900], [949, 900], [949, 999]]);

// a range: net = gross - fees + funding, the market table and the slippage that is only there when recorded
const trips = [{ day: '2026-12-03', ins: 'BTC', side: 'Long', pnl: 99, holdMs: 1000 }];
const v = A.rangeView({ from: '2026-12-02', trips, fills, days });
assert.deepStrictEqual([v.gross, v.fees, v.funding, v.net, v.trades, v.activeDays, v.slippage], [101, 1, -2, 98, 1, 1, null]);
assert.deepStrictEqual(v.markets, [{ market: 'BTC', trades: 1, pnl: 100, fees: 1, volume: 100 }]);
assert.strictEqual(v.sharpe, null);
// the ratios need 5 days with a trade, however many quiet calendar days there are around them
const dayRow = (i, n) => ({ day: `2026-12-${String(i + 1).padStart(2, '0')}`, gross: 0, fees: 0, funding: 0, net: 0, volume: 0, start: 1000, end: 1000, fills: n, traded: n > 0, ret: n ? (i % 2 ? -0.01 : 0.02) : 0 });
const ratios = (n) => A.rangeView({ from: null, trips: [], fills: [], days: Array.from({ length: 20 }, (_, i) => dayRow(i, i < n ? 1 : 0)) });
assert.deepStrictEqual([ratios(4).sharpe, ratios(4).sortino, ratios(4).calmar], [null, null, null]);
assert.ok([ratios(5).sharpe, ratios(5).sortino, ratios(5).calmar].every(Number.isFinite));
assert.strictEqual(A.tradeStats([]).winRate, null);

// CSV cells that a spreadsheet would run as a formula are quoted; negative numbers are left alone
assert.strictEqual(A.toCsv(['a', 'b', 'c'], [['=1+1', -3.5, 'x,y']]), 'a,b,c\r\n\'=1+1,-3.5,"x,y"\r\n');

// a trading day is a trade_days row with a fill, as the rules count it: not the fill's own date (a postponed roll keeps the old day)
const late = A.dayList({ fills: [fill('2026-12-04T00:00:05Z', 5, 1, 1004)], rows: [{ day: '2026-12-03', start_equity: 1000, funding: 0, trades: 1 }], start: 1000, today: '2026-12-04', end: '2026-12-04', liveEq: null });
assert.deepStrictEqual(late.map((d) => [d.day, d.traded]), [['2026-12-03', true], ['2026-12-04', false]]);
const lv = A.rangeView({ from: null, trips: [], fills: [], days: late });
assert.deepStrictEqual([lv.activeDays, lv.lastDays.map((d) => d.day), lv.dow.reduce((n, d) => n + d.days, 0)], [1, ['2026-12-03'], 1]);

// engine stats: realized is gross profit less gross loss (either sign); a missing figure means none of them
const stats = { fills: 7, closedTrades: 3, grossProfit: '120.5', grossLoss: '-20.5', fees: '4', funding: '-1', tradingDays: 2 };
assert.deepStrictEqual(A.parseStats(stats), { realized: 100, fees: 4, funding: -1, closedTrades: 3, fills: 7 });
assert.strictEqual(A.parseStats(Object.assign({}, stats, { grossLoss: '20.5' })).realized, 100);
assert.strictEqual(A.parseStats(Object.assign({}, stats, { fees: undefined })), null);
assert.strictEqual(A.parseStats(null), null);
const ws = A.withStats({ net: 1, gross: 2, trades: 2 }, A.parseStats(stats));
assert.deepStrictEqual([ws.source, ws.gross, ws.fees, ws.funding, ws.net, ws.feesOfGross, ws.avgFee, ws.closedTrades, ws.fills, ws.trades], ['engine', 100, 4, -1, 95, 4, 1.33, 3, 7, 2]);
assert.deepStrictEqual(A.withStats({ net: 1 }, null), { net: 1, source: 'history' });
console.log('analytics ok');
