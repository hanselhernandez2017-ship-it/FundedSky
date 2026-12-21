// Journal round trips from FundedSky Trade fills (server/journal_perps.js): pure, no database.
const assert = require('assert');
const { roundTrips, holdLabel } = require('../../server/journal_perps');
const f = (id, side, sz, realized, fee, at, extra = {}) => ({ id, acct_id: 1, fs: 'FS1', market: 'BTC-PERP', side, sz, realized, fee, kind: 'trade', created_at: at, ...extra });
// long opened, added to, closed: one trip, P&L = realized - fees of all its fills
let t = roundTrips([f(1, 'buy', 0.2, 0, 1, '2026-12-19T23:50:00Z'), f(2, 'buy', 0.1, 0, 0.5, '2026-12-20T00:10:00Z'), f(3, 'sell', 0.3, 90, 1.5, '2026-12-20T03:10:00Z', { kind: 'tp' })]);
assert.strictEqual(t.length, 1); assert.strictEqual(t[0].side, 'Long'); assert.strictEqual(t[0].qty, 0.3); assert.strictEqual(t[0].pnl, 87);
assert.strictEqual(t[0].day, '2026-12-20'); assert.strictEqual(t[0].tag, 'Take Profit'); assert.strictEqual(t[0].hold, '3h 20m'); assert.strictEqual(t[0].holdMin, 200); assert.strictEqual(t[0].acct, 'FS1'); assert.strictEqual(t[0].ins, 'BTC');
// a partial close is not a trip yet
assert.strictEqual(roundTrips([f(1, 'sell', 1, 0, 1, '2026-12-21T10:00:00Z'), f(2, 'buy', 0.4, 5, 0.2, '2026-12-21T11:00:00Z')]).length, 0);
// a flip closes one trip and opens the next; weekends are ordinary days
t = roundTrips([f(1, 'buy', 1, 0, 1, '2026-12-19T10:00:00Z'), f(2, 'sell', 1.5, -20, 1, '2026-12-19T12:00:00Z'), f(3, 'buy', 0.5, 8, 0.5, '2026-12-20T09:00:00Z', { kind: 'sl' })]);
assert.strictEqual(t.length, 2); assert.strictEqual(t[0].pnl, -22); assert.strictEqual(t[0].day, '2026-12-19'); assert.strictEqual(t[1].side, 'Short'); assert.strictEqual(t[1].pnl, 7.5); assert.strictEqual(t[1].tag, 'Stop Loss');
// markets and accounts are separate
t = roundTrips([f(1, 'buy', 1, 0, 0, '2026-12-20T01:00:00Z'), f(2, 'buy', 1, 0, 0, '2026-12-20T01:00:00Z', { market: 'ETH-PERP' }), f(3, 'sell', 1, 3, 0, '2026-12-20T02:00:00Z', { market: 'ETH-PERP' })]);
assert.strictEqual(t.length, 1); assert.strictEqual(t[0].ins, 'ETH');
assert.strictEqual(holdLabel(45 * 60000), '45m'); assert.strictEqual(holdLabel(26 * 3600000), '1d 2h');
// xyz markets show the symbol only
t = roundTrips([f(1, 'buy', 1, 0, 0, '2026-12-20T01:00:00Z', { market: 'XYZ-TSLA-PERP' }), f(2, 'sell', 1, 3, 0, '2026-12-20T02:00:00Z', { market: 'XYZ-TSLA-PERP' })]);
assert.strictEqual(t[0].ins, 'TSLA'); assert.strictEqual(require('../../server/journal_perps').marketLabel('XYZ-GOLD-PERP'), 'GOLD'); assert.strictEqual(require('../../server/journal_perps').marketLabel('BTC-PERP'), 'BTC');
console.log('journal_perps ok');
