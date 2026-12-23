#!/usr/bin/env node
// Perps payout quote (server/trade/payquote.js): pure maths, no database. Ported from Perpzy's reviewed cases
// (apps/web/server/test/payouts-quote.test.js and the window / new-day cases in payouts-review-fixes.test.js), with
// FundedSky's payout statuses (requested | approved | paid | failed | denied | cancelled) and settings.
//
//   node --test tools/qa/trade_payquote.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../../server/trade/payquote');
const { computeQuote, DEFAULTS, KV_KEY, normalizeSettings, loadSettings, withRules, toMicro, microText } = P;

const TODAY = '2026-12-20';
const day = (offset) => new Date(Date.parse(TODAY + 'T00:00:00Z') + offset * 86400e3).toISOString().slice(0, 10);
const at = (d, hh = 12) => new Date(d + 'T' + String(hh).padStart(2, '0') + ':00:00Z');

// days: profits per closed day (oldest first), from `start`; today's row starts at the last end.
function history(profits, start = 10000) {
  const rows = [];
  let eq = start;
  profits.forEach((p, i) => { rows.push({ day: day(i - profits.length), start_equity: eq, end_equity: eq + p }); eq += p; });
  rows.push({ day: day(0), start_equity: eq, end_equity: null });
  return { rows, equity: eq };
}
function quote(over = {}) {
  const h = history(over.profits ?? [100, 100, 100]);
  const account = { kind: 'funded', phase: 'active', startBalance: 10000, equity: over.equity ?? h.equity, openPositions: 0, splitPct: over.split ?? 80, feeBack: over.feeBack ?? false, today: TODAY, ...(over.account || {}) };
  // the 7-day gap between payouts (Dec 22 2026) is off here unless a case sets it: these cases are about the other rules
  return computeQuote({ account, days: over.days ?? h.rows, payouts: over.payouts ?? [], settings: Object.assign({ daysBetween: 0 }, over.settings), feeRefundCents: over.feeCents ?? 0, stop: over.stop ?? '' });
}
const codes = (q) => q.reasonsBlocked.map((r) => r.code);
const paid = (n, balanceAfter = 10000, when = day(-30)) => Array.from({ length: n }, () => ({ status: 'paid', gross: 0, requested_at: at(when), balance_after: balanceAfter, quote: { day: when } }));
const big = { startBalance: 100000 };

test('eligible first payout (3 days of +1%)', () => {
  const q = quote();
  assert.deepEqual(codes(q), []);
  assert.equal(q.eligible, true);
  assert.deepEqual([q.profit, q.cap, q.requestable, q.traderUsdc, q.split, q.sharePct, q.seq, q.profitableDays, q.requiredDays, q.feeRefundUsdc], [300, 500, 300, 240, 80, 0.8, 1, 3, 3, 0]);
  assert.deepEqual([q.day, q.equity, q.bestDayShare, q.bestDayLimit, q.payoutMin, q.windowStart, q.newDayRequired, q.daysSinceLastPayout], [TODAY, 10300, 0.3333, 0.4, 50, null, false, null]);
  assert.equal(q.windowDays.length, 4, 'three closed days and today');
});

test('each blocked reason on its own, in the documented order', () => {
  assert.deepEqual(codes(quote({ account: { kind: 'evaluation' } })), ['not_funded']);
  assert.deepEqual(codes(quote({ account: { kind: 'evaluation', phase: 'breached' }, stop: 'x' })), ['not_funded'], 'nothing else is said for an evaluation');
  assert.deepEqual(codes(quote({ account: { phase: 'review' } })), ['account_not_active']);
  const st = quote({ stop: 'Payouts are paused while a payment dispute on your order is reviewed' });
  assert.deepEqual(codes(st), ['payouts_stopped']);
  assert.equal(st.reasonsBlocked[0].message, 'Payouts are paused while a payment dispute on your order is reviewed');
  const op = quote({ account: { openPositions: 2 } });
  assert.deepEqual([codes(op), op.reasonsBlocked[0].count], [['open_positions'], 2]);
  assert.deepEqual(codes(quote({ account: { openPositions: [{}, {}] } })), ['open_positions'], 'a list of positions counts too');
  for (const status of ['requested', 'approved', 'failed']) {
    const q = quote({ payouts: [{ status, gross: 0, requested_at: at(day(0)), balance_after: 10000 }] });
    assert.deepEqual(codes(q), ['pending_payout'], status);
    assert.equal(q.seq, 2, status + ' counts as a payout');
  }
  const f = quote({ payouts: [{ status: 'failed', gross: 0, requested_at: at(day(0)), balance_after: 10000 }] });
  assert.match(f.reasonsBlocked[0].message, /could not be sent/);
  const all = quote({ account: { phase: 'paused', openPositions: 1 }, stop: 'Stopped', profits: [10, 10, 1000], payouts: [] });
  assert.deepEqual(codes(all), ['account_not_active', 'payouts_stopped', 'open_positions', 'profitable_days', 'best_day']);
  const all2 = quote({ profits: [10, 10], payouts: [{ status: 'requested', gross: 0, requested_at: at(day(0)), balance_after: 10020 }], settings: { newDay: true } });
  assert.deepEqual(codes(all2), ['pending_payout', 'new_day_required', 'best_day', 'below_minimum']);
});

test('profitable days: 0.5% exactly counts, 0.49% does not', () => {
  const two = quote({ profits: [100, 49, 100, 49, 49] });
  assert.deepEqual(codes(two), ['profitable_days']);
  assert.deepEqual([two.reasonsBlocked[0].count, two.reasonsBlocked[0].needed, two.profitableDays], [2, 3, 2]);
  assert.deepEqual(codes(quote({ profits: [50, 50, 50, 10] })), []);
  assert.deepEqual(codes(quote({ profits: [50, 50, 49.999999, 10] })), ['profitable_days'], 'one micro-dollar short');
  // Only the first payout needs them (later ones need one new profitable day, switched off here).
  const later = quote({ profits: [20, 20, 20, 20, 20], payouts: paid(1), settings: { newDay: false } });
  assert.deepEqual([codes(later), later.requiredDays], [[], 0]);
});

test('best day at most 40% of the window profit (exactly 40% passes); today counts with the equity', () => {
  const over = quote({ profits: [100, 100, 600] });
  assert.deepEqual(codes(over), ['best_day']);
  assert.deepEqual([over.reasonsBlocked[0].share, over.reasonsBlocked[0].limit], [0.75, 0.4]);
  assert.match(over.reasonsBlocked[0].message, /since funding\); it can be at most 40%/);
  assert.deepEqual(codes(quote({ profits: [400, 300, 300] })), []);
  assert.deepEqual(codes(quote({ profits: [401, 300, 299] })), ['best_day']);
  const today = quote({ profits: [100, 100, 100], equity: 10700 });
  assert.deepEqual([codes(today), today.bestDayProfit], [['best_day'], 400]);
});

test('caps by payout number (5% for 1-3, 8% from 4); profit above the cap stays', () => {
  const b = { profits: [400, 400, 400, 400, 400] };
  let q = quote(b);
  assert.deepEqual([q.seq, q.profit, q.cap, q.requestable, q.traderUsdc], [1, 2000, 500, 500, 400]);
  q = quote({ ...b, payouts: paid(2), settings: { newDay: false } });
  assert.deepEqual([q.seq, q.cap, q.requestable], [3, 500, 500]);
  q = quote({ ...b, payouts: paid(3), settings: { newDay: false } });
  assert.deepEqual([q.seq, q.cap, q.requestable, q.traderUsdc], [4, 800, 800, 640]);
  q = quote({ ...b, payouts: paid(1), settings: { newDay: false, capFirstN: 1, capPctFirst: 4, capPctLater: 6 } });
  assert.deepEqual([q.seq, q.cap], [2, 600], 'capFirstN / capPctLater settings');
  q = quote({ ...b, settings: { capPctFirst: 4 } });
  assert.equal(q.cap, 400);
  const neg = quote({ profits: [0, 0, 0], equity: 9990, payouts: paid(1), settings: { newDay: false } });
  assert.deepEqual([neg.profit, neg.requestable, neg.traderUsdc], [-10, 0, 0]);
});

test('$50 minimum on the trader share; the fee refund does not count toward it', () => {
  const off = { newDay: false };
  let q = quote({ profits: [20, 20, 20], payouts: paid(1), settings: off });
  assert.deepEqual([codes(q), q.traderUsdc], [['below_minimum'], 48]);
  assert.equal(q.reasonsBlocked[0].message, 'The minimum payout is $50.00 (your share).');
  q = quote({ profits: [20, 20, 20], equity: 10062.5, payouts: paid(1), settings: off });
  assert.deepEqual([codes(q), q.traderUsdc], [[], 50]);
  q = quote({ profits: [20, 20, 20], equity: 10062.499999, payouts: paid(1), settings: off });
  assert.deepEqual(codes(q), ['below_minimum'], 'one micro-dollar under after the split');
  q = quote({ profits: [20, 20, 20], feeBack: true, feeCents: 8900 });
  assert.ok(codes(q).includes('below_minimum'));
  assert.equal(q.feeRefundUsdc, 89);
  q = quote({ profits: [20, 20, 20], payouts: paid(1), settings: { newDay: false, payoutMin: 40 } });
  assert.deepEqual([codes(q), q.payoutMin], [[], 40]);
});

test('Fee Back only on the first payout; 90% split', () => {
  assert.equal(quote({ feeBack: true, feeCents: 8900 }).feeRefundUsdc, 89);
  assert.equal(quote({ feeBack: true, feeCents: 8900, payouts: paid(1), settings: { newDay: false } }).feeRefundUsdc, 0);
  assert.equal(quote({ feeBack: false, feeCents: 8900 }).feeRefundUsdc, 0);
  assert.equal(quote({ feeBack: true, feeCents: 8900, payouts: [{ status: 'denied', gross: 300, requested_at: at(day(-1)), balance_after: 10000 }] }).feeRefundUsdc, 89, 'a denied payout was never paid');
  assert.equal(quote({ feeBack: true, feeCents: 8900, payouts: [{ status: 'failed', gross: 300, requested_at: at(day(-1)), balance_after: 10000 }] }).feeRefundUsdc, 0, 'a failed first payout still owns the refund');
  const s = quote({ split: 90 });
  assert.deepEqual([s.split, s.sharePct, s.traderUsdc], [90, 0.9, 270]);
});

test('window: a paid payout that took all the profit starts a new window, from the balance right after it', () => {
  // Day -2: +200 before a $300 payout that left the balance at 10000 (the day row start was lowered by 300), +150 after it.
  const days = [
    { day: day(-4), start_equity: 10000, end_equity: 10050 },
    { day: day(-3), start_equity: 10050, end_equity: 10100 },
    { day: day(-2), start_equity: 9800, end_equity: 10150 },
    { day: day(-1), start_equity: 10150, end_equity: 10250 },
    { day: day(0), start_equity: 10250, end_equity: null },
  ];
  const payouts = [{ status: 'paid', gross: 300, requested_at: at(day(-2)), balance_after: 10000, quote: { day: day(-2) } }];
  const q = quote({ days, equity: 10250, payouts });
  assert.deepEqual([q.profit, q.windowProfit, q.windowStart, q.bestDayProfit, q.bestDayShare, q.daysSinceLastPayout, q.newDayRequired], [250, 250, day(-2), 150, 0.6, 2, true]);
  assert.deepEqual(codes(q), ['best_day'], 'the days before the payout are not in the window');
  assert.match(q.reasonsBlocked[0].message, new RegExp('since ' + day(-2)));
  assert.deepEqual(q.windowDays.map((d) => d.day), [day(-2), day(-1), day(0)]);
  // FundedSky: only paid closes a window. Requested, approved and failed (money still held, may come back) do not.
  for (const status of ['requested', 'approved', 'failed']) assert.equal(quote({ days, equity: 10250, payouts: [{ ...payouts[0], status }] }).windowStart, null, status);
  // A paid row without balance_after (old row) cannot close a window.
  assert.equal(quote({ days, equity: 10250, payouts: [{ ...payouts[0], balance_after: null }] }).windowStart, null);
  // Without quote.day, the UTC day of requested_at is the payout day.
  assert.equal(quote({ days, equity: 10250, payouts: [{ ...payouts[0], quote: null }] }).windowStart, day(-2));
});

test('window: every paid payout closes it (Dec 22 2026), also one that left profit behind; carried profit is not window profit', () => {
  const days = [
    { day: day(-4), start_equity: 10000, end_equity: 10100 },
    { day: day(-3), start_equity: 10100, end_equity: 10200 },
    { day: day(-2), start_equity: 10200, end_equity: 10300 },
    { day: day(-1), start_equity: 10250, end_equity: 10250 },
    { day: day(0), start_equity: 10250, end_equity: null },
  ];
  const payouts = [{ status: 'paid', gross: 50, requested_at: at(day(-1)), balance_after: 10250, quote: { day: day(-1) } }];
  const q = quote({ days, equity: 10350, payouts });
  // the window starts on day -1 from the balance right after the payout (10250): only today's +100 is in it, so it is the best day
  assert.deepEqual([q.profit, q.windowProfit, q.windowStart, q.bestDayProfit, q.bestDayShare, q.daysSinceLastPayout], [350, 100, day(-1), 100, 1, 1]);
  assert.deepEqual(codes(q), ['best_day']);
  // requested / approved (not paid) still keep the window open, with the held gross counted in it
  const ap = quote({ days, equity: 10350, payouts: [{ ...payouts[0], status: 'approved' }] });
  assert.deepEqual([ap.windowStart, ap.windowProfit], [null, 400]);
});

test('window: the cent rounding of balance_after right after a paid payout is no profit (no false 100% best day)', () => {
  // balances carry micro-dollars; payouts.balance_after keeps cents: 10494.671998 is stored as 10494.67 (and 10494.675002 as 10494.68)
  for (const [eqAfter, stored] of [[10494.671998, 10494.67], [10494.675002, 10494.68], [10494.67, 10494.67]]) {
    const days = [
      { day: day(-3), start_equity: 10000, end_equity: 10300 },
      { day: day(-2), start_equity: 10300, end_equity: 10600 },
      { day: day(-1), start_equity: 10600, end_equity: eqAfter },
      { day: day(0), start_equity: eqAfter, end_equity: null },
    ];
    const payouts = [{ status: 'paid', gross: 105.33, requested_at: at(day(-1)), balance_after: stored, quote: { day: day(-1) } }];
    const q = quote({ days, equity: eqAfter, payouts, settings: { newDay: false } });
    assert.equal(q.windowProfit, 0, eqAfter + ': no window profit');
    assert.equal(q.bestDayShare, null, eqAfter + ': no best-day share to judge');
    assert.ok(!codes(q).includes('best_day'), eqAfter + ': ' + codes(q).join(','));
  }
  // a real cent or more after the payout is judged as before
  const days = [{ day: day(-1), start_equity: 10600, end_equity: 10494.671998 }, { day: day(0), start_equity: 10494.671998, end_equity: null }];
  const q = quote({ days, equity: 10544.671998, payouts: [{ status: 'paid', gross: 105.33, requested_at: at(day(-1)), balance_after: 10494.67, quote: { day: day(-1) } }], settings: { newDay: false } });
  assert.ok(q.windowProfit > 49.99 && q.windowProfit < 50.01, String(q.windowProfit)); assert.deepEqual(codes(q).filter((c) => c === 'best_day'), ['best_day'], 'all of it today: best day 100%');
});

test("window: reviewer's $100K example (+16K, -20K, +10K is blocked at 53%); leftover draw needs a new day", () => {
  const before = [
    { day: day(-7), start_equity: 100000, end_equity: 116000 },
    { day: day(-6), start_equity: 116000, end_equity: 124000 },
    { day: day(-5), start_equity: 124000, end_equity: 132000 },
    { day: day(-4), start_equity: 132000, end_equity: 140000 },
  ];
  const first = quote({ account: big, days: [...before, { day: day(0), start_equity: 140000, end_equity: null }], equity: 140000 });
  assert.deepEqual([codes(first), first.requestable, first.bestDayShare], [[], 5000, 0.4]);
  // Payout 1 takes $5K on day -4 (35K carried over), then -20K (15K left), then one +10K day today.
  const paid1 = [{ status: 'paid', gross: 5000, requested_at: at(day(-4), 18), balance_after: 135000, quote: { day: day(-4) } }];
  const after = [
    ...before.slice(0, 3),
    { day: day(-4), start_equity: 127000, end_equity: 135000 },
    { day: day(-3), start_equity: 135000, end_equity: 115000 },
    { day: day(-2), start_equity: 115000, end_equity: 115000 },
    { day: day(0), start_equity: 115000, end_equity: null },
  ];
  const q = quote({ account: big, days: after, equity: 125000, payouts: paid1 });
  // Dec 22 2026: the paid payout closed the window (base 135,000): the window is at -10,000, so the best-day rule has nothing to
  // judge, and the carried-over profit can be requested under the other rules (here the new +10K day)
  assert.deepEqual([q.profit, q.windowProfit, q.windowStart, q.bestDayShare, q.seq, q.cap], [25000, -10000, day(-4), null, 2, 5000]);
  assert.deepEqual(codes(q), []);
  // the same history with the payout only requested (window still open from funding): 16K of 30K is 53%, blocked
  const rq = quote({ account: big, days: after, equity: 125000, payouts: [{ ...paid1[0], status: 'requested' }] });
  assert.deepEqual([rq.windowProfit, rq.bestDayProfit, rq.bestDayShare, rq.bestDayLimit], [30000, 16000, 0.5333, 0.4]);
  const bd = rq.reasonsBlocked.find((r) => r.code === 'best_day');
  assert.equal(bd.limit, 0.4);
  assert.match(bd.message, /53\.3% of the profit made in this payout window \(since funding\)/);
  // Approved instead of paid: still no window close, same answer plus the open payout.
  assert.deepEqual(codes(quote({ account: big, days: after, equity: 125000, payouts: [{ ...paid1[0], status: 'approved' }] })), ['pending_payout', 'best_day']);

  // Leftover draw: +5K x 4, payout 1 takes $5K on day -4 (15K carried over), no new day since.
  const small = [
    { day: day(-7), start_equity: 100000, end_equity: 105000 },
    { day: day(-6), start_equity: 105000, end_equity: 110000 },
    { day: day(-5), start_equity: 110000, end_equity: 115000 },
    { day: day(-4), start_equity: 110000, end_equity: 115000 },
    { day: day(-3), start_equity: 115000, end_equity: 115000 },
    { day: day(0), start_equity: 115000, end_equity: null },
  ];
  const p1 = [{ ...paid1[0], balance_after: 115000 }];
  const draw = quote({ account: big, days: small, equity: 115000, payouts: p1 });
  assert.deepEqual([draw.daysSinceLastPayout, draw.newDayRequired, draw.windowProfit, draw.bestDayShare], [0, true, 0, null]);
  assert.deepEqual(codes(draw), ['new_day_required']);
  const offDraw = quote({ account: big, days: small, equity: 115000, payouts: p1, settings: { newDay: false } });
  assert.deepEqual([codes(offDraw), offDraw.newDayRequired, offDraw.requestable], [[], false, 5000]);
  // One new profitable day (>= 0.5% = $500) lifts it; $499 does not.
  const withDay = (p) => quote({ account: big, days: [...small.slice(0, 5), { day: day(-1), start_equity: 115000, end_equity: 115000 + p }, { day: day(0), start_equity: 115000 + p, end_equity: null }], equity: 115000 + p, payouts: p1 });
  // (the closed window holds only that new day, so it is 100% of the window's profit: the best-day rule then waits for more days)
  assert.deepEqual([codes(withDay(499)), withDay(499).daysSinceLastPayout], [['new_day_required', 'best_day'], 0]);
  assert.deepEqual([codes(withDay(500)), withDay(500).daysSinceLastPayout], [['best_day'], 1]);
  // Profit made on the payout's own day before the request does not count as a new day.
  const sameDay = quote({ account: big, days: [...small.slice(0, 3), { day: day(0), start_equity: 110000, end_equity: null }], equity: 115000, payouts: [{ ...p1[0], requested_at: at(day(0)), quote: { day: day(0) } }] });
  assert.deepEqual([sameDay.daysSinceLastPayout, codes(sameDay)], [0, ['new_day_required']]);
  // An old row without balance_after: its own day is left out entirely (never counted from the day's start).
  const noAfter = quote({ account: big, days: [...small.slice(0, 3), { day: day(0), start_equity: 110000, end_equity: null }], equity: 115000, payouts: [{ ...p1[0], balance_after: null, requested_at: at(day(0)), quote: { day: day(0) } }] });
  assert.equal(noAfter.daysSinceLastPayout, 0);
});

test('new day after a payout ($10K, $600 profit, $500 paid, $100 carried): blocked while on, allowed when off', () => {
  // The hold lowered today's start by $500 (10600 -> 10100); the payout was requested today.
  const days = [
    { day: day(-3), start_equity: 10000, end_equity: 10200 },
    { day: day(-2), start_equity: 10200, end_equity: 10400 },
    { day: day(-1), start_equity: 10400, end_equity: 10600 },
    { day: day(0), start_equity: 10100, end_equity: null },
  ];
  const payouts = [{ status: 'paid', gross: 500, requested_at: at(day(0), 9), balance_after: 10100, quote: { day: day(0) } }];
  const on = quote({ days, equity: 10100, payouts });
  assert.deepEqual([on.seq, on.profit, on.windowProfit, on.windowStart, on.newDayRequired, on.daysSinceLastPayout], [2, 100, 0, day(0), true, 0]);
  assert.deepEqual(codes(on), ['new_day_required']);
  const off = quote({ days, equity: 10100, payouts, settings: { newDay: false } });
  assert.deepEqual([off.eligible, off.newDayRequired, off.requestable, off.windowProfit, off.bestDayLimit, off.daysSinceLastPayout], [true, false, 100, 0, 0.4, 0]);
});

test('FundedSky statuses: failed blocks; approved/failed do not close a window; denied/cancelled ignored; unknown throws', () => {
  for (const status of ['denied', 'cancelled']) {
    const q = quote({ payouts: [{ status, gross: 300, requested_at: at(day(-1)), balance_after: 10000 }] });
    assert.deepEqual([codes(q), q.seq, q.windowProfit, q.newDayRequired, q.daysSinceLastPayout], [[], 1, 300, false, null], status);
  }
  const f = quote({ payouts: [{ status: 'failed', gross: 300, requested_at: at(day(-1)), balance_after: 10000 }] });
  assert.deepEqual([codes(f).includes('pending_payout'), f.seq, f.windowStart, f.windowProfit], [true, 2, null, 600]);
  assert.throws(() => quote({ payouts: [{ status: 'sent', gross: 1, requested_at: at(day(-1)) }] }), /unknown payout status/);
  assert.throws(() => quote({ payouts: [{ status: 'paid', gross: 1, requested_at: 'not a date' }] }), /requested_at/);
});

test('days: today built from the last end; an open last row is the current day; none at all; Date days; bad rows throw', () => {
  const rows = history([100, 100, 100]).rows.slice(0, 3);
  const q = quote({ days: rows, equity: 10400 });
  assert.deepEqual([q.windowDays.at(-1), q.bestDayProfit], [{ day: TODAY, profit: 100 }, 100]);
  const stale = rows.slice(0, 2).concat({ ...rows[2], end_equity: null });
  const s = quote({ days: stale, equity: 10400 });
  assert.deepEqual([s.windowDays.length, s.windowDays.at(-1), s.day], [3, { day: day(-1), profit: 200 }, TODAY]);
  const none = quote({ days: [], equity: 10200 });
  assert.deepEqual(none.windowDays, [{ day: TODAY, profit: 200 }]);
  const dated = quote({ days: rows.map((r) => ({ ...r, day: new Date(r.day + 'T00:00:00Z') })) });
  assert.equal(dated.profitableDays, 3);
  const skipped = quote({ days: [{ ...rows[0], end_equity: null }, rows[1], rows[2]] });
  assert.equal(skipped.profitableDays, 2, 'an old row with no end is left out');
  assert.throws(() => quote({ days: [...rows, { day: day(1), start_equity: 1, end_equity: null }] }), /after account.today/);
  assert.throws(() => quote({ days: [rows[0], rows[0]] }), /two day rows/);
  assert.throws(() => quote({ days: [{ day: '2026-02-30', start_equity: 1, end_equity: 1 }] }), /bad day/);
  assert.throws(() => quote({ days: [{ day: day(-1), start_equity: 'abc', end_equity: 1 }] }), /decimal/);
});

test('settings: defaults, validation, only explicit false turns newDay off, loadSettings, withRules', async () => {
  assert.deepEqual(DEFAULTS, { payoutMin: 50, bestDayPct: 0.4, newDay: true, firstDays: 3, profDayPct: 0.5, capPctFirst: 5, capPctLater: 8, capFirstN: 3, daysBetween: 7, monthCap: 20000 });
  assert.equal(KV_KEY, 'store.payouts.perps');
  assert.deepEqual(normalizeSettings(undefined), { ...DEFAULTS });
  assert.deepEqual(normalizeSettings('x'), { ...DEFAULTS });
  const n = normalizeSettings({ payoutMin: '75', bestDayPct: 1.5, firstDays: 2.5, profDayPct: -1, capPctFirst: 0, capPctLater: true, capFirstN: 4, extra: 1 });
  assert.deepEqual(n, { ...DEFAULTS, payoutMin: 75, capFirstN: 4 });
  for (const v of [undefined, null, 0, 'false', 'off', true]) assert.equal(normalizeSettings({ newDay: v }).newDay, true, String(v));
  assert.equal(normalizeSettings({ newDay: false }).newDay, false);
  const seen = [];
  assert.deepEqual(await loadSettings(async (k) => { seen.push(k); return { newDay: false, bestDayPct: 0.5 }; }), { ...DEFAULTS, newDay: false, bestDayPct: 0.5 });
  assert.deepEqual(seen, [KV_KEY]);
  assert.deepEqual(await loadSettings(() => null), { ...DEFAULTS });
  await assert.rejects(loadSettings(async () => { throw new Error('db down'); }), /db down/);
  await assert.rejects(loadSettings(null), /kvGet/);
  // Rule snapshot wins over kv, key by key; invalid rule values leave the kv value.
  const kv = { newDay: false, bestDayPct: 0.5, payoutMin: 100 };
  assert.deepEqual(withRules(kv, { bestDayPct: 0.3, newDay: true, payoutMin: 'x', split: 90 }), { ...DEFAULTS, bestDayPct: 0.3, newDay: true, payoutMin: 100 });
  assert.deepEqual(withRules(kv, { funded: { capPctFirst: 4, capFirstN: 2 } }), { ...DEFAULTS, newDay: false, bestDayPct: 0.5, payoutMin: 100, capPctFirst: 4, capFirstN: 2 });
  assert.deepEqual(withRules({ newDay: true }, { newDay: false }).newDay, false);
  assert.deepEqual(withRules(kv, null), { ...DEFAULTS, ...kv });
  assert.deepEqual(withRules(kv, { newDay: 'no' }).newDay, false, 'a non-boolean rule value leaves the kv value');
  // The best-day limit moves with the setting.
  const loose = quote({ profits: [100, 100, 150], settings: { bestDayPct: 0.5 } });
  assert.deepEqual([codes(loose), loose.bestDayLimit], [[], 0.5]);
  const strict = quote({ profits: [100, 100, 150], settings: { bestDayPct: 0.3 } });
  assert.deepEqual(codes(strict), ['best_day']);
  assert.match(strict.reasonsBlocked[0].message, /at most 30%/);
  // Profitable-day size and count.
  assert.deepEqual(codes(quote({ profits: [100, 100, 100], settings: { profDayPct: 1.01 } })), ['profitable_days']);
  assert.deepEqual(codes(quote({ profits: [100, 100, 100, 100], settings: { firstDays: 4 } })), []);
  assert.equal(quote({ settings: { firstDays: 4 } }).requiredDays, 4);
});

test('rounding: micro-USD integers, cut toward zero, never rounded up', () => {
  assert.equal(toMicro('123.456789'), 123456789n);
  assert.equal(toMicro('123.4567899'), 123456789n);
  assert.equal(toMicro(' 10300.00000000 '), 10300000000n);
  assert.equal(toMicro('-0.5'), -500000n);
  assert.equal(toMicro(0.1 + 0.2), 300000n);
  assert.equal(toMicro(5n), 5000000n);
  assert.equal(toMicro(10062.5), 10062500000n);
  assert.equal(microText(123450000n), '123.450000');
  assert.equal(microText(-5n), '-0.000005');
  assert.equal(microText(0n), '0.000000');
  // 333.333333 requestable x 80% = 266.6666664 -> 266.666666.
  const q = quote({ account: { startBalance: 10000 }, profits: [111.111111, 111.111111, 111.111111], equity: 10333.333333 });
  assert.equal(q.units.trader, 266666666n);
  assert.equal(q.traderUsdc, 266.666666);
  // Cap of an odd balance: 5% of 12345.678901 = 617.28394505 -> 617.283945.
  const odd = quote({ account: { startBalance: '12345.678901' }, days: [], equity: 20000 });
  assert.equal(odd.units.cap, 617283945n);
  // Best-day share half up to 4 places: 2/3 -> 0.6667, 1/8 -> 0.125.
  assert.equal(quote({ days: [{ day: day(-1), start_equity: 10000, end_equity: 10100 }, { day: day(0), start_equity: 10100, end_equity: null }], equity: 10150 }).bestDayShare, 0.6667);
});

test('JSON: plain numbers, exact units kept off the wire', () => {
  const q = quote();
  assert.deepEqual(Object.keys(q), ['eligible', 'reasonsBlocked', 'day', 'equity', 'profit', 'cap', 'requestable', 'split', 'sharePct', 'traderUsdc', 'feeRefundUsdc', 'seq', 'profitableDays', 'requiredDays', 'bestDayProfit', 'bestDayShare', 'bestDayLimit', 'windowStart', 'windowProfit', 'windowDays', 'newDayRequired', 'daysSinceLastPayout', 'payoutMin',
    'daysBetween', 'lastPayoutDay', 'nextPayoutDay', 'gapDays', 'monthCap', 'monthPaid', 'monthLeft', 'nextMonth', 'maxLine', 'limitBy']);
  const s = JSON.stringify(q);
  assert.ok(!s.includes('units'));
  assert.deepEqual(JSON.parse(s), { ...q });
  assert.equal(Object.getOwnPropertyDescriptor(q, 'units').enumerable, false);
  assert.deepEqual([q.units.profit, q.units.requestable, q.units.trader, q.units.threshold, q.units.min], [300000000n, 300000000n, 240000000n, 50000000n, 50000000n]);
  assert.ok(Object.isFrozen(q.units));
  for (const v of Object.values(q)) assert.notEqual(typeof v, 'bigint');
});

test('bad input throws', () => {
  const ok = { kind: 'funded', phase: 'active', startBalance: 10000, equity: 10300, splitPct: 80, today: TODAY };
  const bad = (over, extra = {}) => assert.throws(() => computeQuote({ account: { ...ok, ...over }, ...extra }), /payquote:/, JSON.stringify(over));
  assert.throws(() => computeQuote(), /account is required/);
  assert.throws(() => computeQuote({ account: null }), /account is required/);
  bad({ kind: undefined }); bad({ phase: 1 });
  bad({ today: '2026-13-01' }); bad({ today: undefined }); bad({ today: 20261220 });
  bad({ startBalance: 0 }); bad({ startBalance: -1 }); bad({ startBalance: 'ten' }); bad({ startBalance: NaN }); bad({ startBalance: null });
  bad({ equity: undefined }); bad({ equity: Infinity }); bad({ equity: '1e5' });
  bad({ splitPct: 0 }); bad({ splitPct: 101 }); bad({ splitPct: 80.5 }); bad({ splitPct: '80' }); bad({ splitPct: 0.8 });
  bad({ openPositions: -1 }); bad({ openPositions: 1.5 });
  bad({ feeBack: 'yes' });
  bad({}, { days: {} }); bad({}, { payouts: 'x' }); bad({}, { days: [null] }); bad({}, { payouts: [1] });
  bad({}, { feeRefundCents: -1 }); bad({}, { feeRefundCents: 1.5 }); bad({}, { feeRefundCents: '8900' }); bad({}, { feeRefundCents: -1n });
  bad({}, { stop: 5 });
  bad({}, { payouts: [{ status: 'paid', gross: 'lots', requested_at: at(day(-1)) }] });
  bad({}, { payouts: [{ status: 'paid', gross: 1, requested_at: at(day(-1)), quote: { day: 'yesterday' } }] });
  assert.throws(() => toMicro({}), /payquote:/);
  assert.throws(() => microText(5), /payquote:/);
  assert.doesNotThrow(() => computeQuote({ account: ok, feeRefundCents: 8900n, stop: null }));
});

test('quoteFor is a settable hook, null until the bridge sets it', () => {
  assert.ok(Object.prototype.hasOwnProperty.call(P, 'quoteFor'));
  assert.equal(P.quoteFor, null);
  const f = () => ({ eligible: false });
  P.quoteFor = f;
  assert.equal(require('../../server/trade/payquote').quoteFor, f);
  P.quoteFor = null;
});

// ---- Dec 22 2026 (owner): 7 days between payouts on an account, $20,000 per trader per UTC month, and never down to the max loss line
test('payout gap: 7 UTC days after the last counted request on the account; denied and cancelled do not count', () => {
  const pay = (d, status = 'paid', after = 10300) => [{ status, gross: 100, requested_at: at(d), balance_after: after, quote: { day: d } }];
  const h = history([100, 100, 100, 100, 100, 100, 100, 100, 100]);
  const q6 = computeQuote({ account: { kind: 'funded', phase: 'active', startBalance: 10000, equity: h.equity, openPositions: 0, splitPct: 80, today: TODAY }, days: h.rows, payouts: pay(day(-6)), settings: {} });
  assert.deepEqual(codes(q6), ['payout_gap']);
  assert.match(q6.reasonsBlocked[0].message, new RegExp(`at least 7 days apart.*requested on ${day(-6)}.*from ${day(1)}`));
  assert.deepEqual([q6.gapDays, q6.nextPayoutDay, q6.daysBetween, q6.lastPayoutDay], [6, day(1), 7, day(-6)]);
  const q7 = computeQuote({ account: { kind: 'funded', phase: 'active', startBalance: 10000, equity: h.equity, openPositions: 0, splitPct: 80, today: TODAY }, days: h.rows, payouts: pay(day(-7)), settings: {} });
  assert.ok(!codes(q7).includes('payout_gap'), 'exactly 7 days passes');
  for (const st of ['denied', 'cancelled']) {
    const q = computeQuote({ account: { kind: 'funded', phase: 'active', startBalance: 10000, equity: h.equity, openPositions: 0, splitPct: 80, today: TODAY }, days: h.rows, payouts: pay(day(-1), st), settings: {} });
    assert.ok(!codes(q).includes('payout_gap'), st + ' does not start the wait');
  }
  // approved (not paid yet) counts, and still blocks as an open payout
  const qa = computeQuote({ account: { kind: 'funded', phase: 'active', startBalance: 10000, equity: h.equity, openPositions: 0, splitPct: 80, today: TODAY }, days: h.rows, payouts: pay(day(-2), 'approved'), settings: {} });
  assert.deepEqual(codes(qa), ['pending_payout', 'payout_gap']);
  // 0 switches it off
  assert.ok(!codes(computeQuote({ account: { kind: 'funded', phase: 'active', startBalance: 10000, equity: h.equity, openPositions: 0, splitPct: 80, today: TODAY }, days: h.rows, payouts: pay(day(-1)), settings: { daysBetween: 0, newDay: false } })).includes('payout_gap'));
});

test('monthly limit: the trader share is cut to what is left of $20,000; blocked under the minimum; Fee Back does not count', () => {
  const big5 = { startBalance: 100000 };
  const h = history([2000, 2000, 2000], 100000);
  const base = (monthPaid, over = {}) => computeQuote({ account: Object.assign({ kind: 'funded', phase: 'active', startBalance: 100000, equity: h.equity, openPositions: 0, splitPct: 80, today: TODAY, monthPaid, feeBack: true }, over), days: h.rows, payouts: [], settings: {}, feeRefundCents: 49900 });
  void big5;
  const free = base(0);
  assert.deepEqual([codes(free), free.requestable, free.traderUsdc, free.monthLeft, free.limitBy], [[], 5000, 4000, 20000, 'cap']);
  const part = base(17000);
  assert.deepEqual([codes(part), part.traderUsdc, part.requestable, part.monthLeft, part.limitBy, part.feeRefundUsdc], [[], 3000, 3750, 3000, 'month', 499]);
  const full = base(19960);
  assert.deepEqual(codes(full), ['monthly_cap']);
  assert.match(full.reasonsBlocked[0].message, /limit of \$20,000\.00 requested per calendar month \(UTC, all your accounts\).*from 2027-01-01/);
  assert.equal(full.nextMonth, '2027-01-01');
  const over = base(25000); assert.deepEqual([codes(over), over.traderUsdc, over.monthLeft], [['monthly_cap'], 0, 0]);
  assert.deepEqual(codes(computeQuote({ account: { kind: 'funded', phase: 'active', startBalance: 100000, equity: h.equity, openPositions: 0, splitPct: 80, today: TODAY, monthPaid: 25000 }, days: h.rows, payouts: [], settings: { monthCap: 0 } })), [], '0 = no limit');
  assert.throws(() => base(-1), /monthPaid/);
});

test('max loss line: a payout leaves the balance at least $1 above it (a trailing line locked at the start)', () => {
  const h = history([100, 100, 100]);
  const acct = (maxLine) => ({ kind: 'funded', phase: 'active', startBalance: 10000, equity: h.equity, openPositions: 0, splitPct: 80, today: TODAY, maxLine });
  const locked = computeQuote({ account: acct(10000), days: h.rows, payouts: [], settings: {} });
  assert.deepEqual([codes(locked), locked.requestable, locked.traderUsdc, locked.limitBy, locked.maxLine], [[], 299, 239.2, 'line', 10000]);
  const below = computeQuote({ account: acct(9500), days: h.rows, payouts: [], settings: {} });
  assert.deepEqual([below.requestable, below.limitBy], [300, null], 'a line under the starting balance never limits a payout of profit');
  const tight = computeQuote({ account: acct(10299.5), days: h.rows, payouts: [], settings: {} });
  assert.deepEqual([codes(tight), tight.requestable], [['max_loss_line'], 0]);
  assert.match(tight.reasonsBlocked[0].message, /max loss line of \$10,299\.50/);
});
