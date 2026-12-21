#!/usr/bin/env node
// Competitions run on the UTC day: start 00:00 UTC on the start date, end 00:00 UTC after the end date.
//   node --test tools/qa/comps_utc.test.js   (pure: no database, nothing leaves the machine)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://postgres@localhost:5433/fs';
const comps = require('../../server/comps');
const c = { startAt: '2026-12-21', endAt: '2026-12-22' };
const at = (s) => new Date(s);
test('todayUTC is the UTC calendar date', () => {
  assert.equal(comps.todayUTC(at('2026-12-20T23:59:59Z')), '2026-12-20');
  assert.equal(comps.todayUTC(at('2026-12-21T00:00:00Z')), '2026-12-21');
  assert.equal(comps.todayUTC(at('2026-12-21T04:59:00Z')), '2026-12-21');
});
test('start boundary: not started at 23:59 UTC the day before, started at 00:00 UTC', () => {
  assert.equal(comps.clockOf(c, at('2026-12-20T23:59:00Z')).toStart, 1);
  const k = comps.clockOf(c, at('2026-12-21T00:00:00Z')); assert.equal(k.toStart, 0); assert.equal(k.day, 1);
});
test('end boundary: last day runs to 00:00 UTC after the end date', () => {
  const k = comps.clockOf(c, at('2026-12-22T23:59:00Z')); assert.equal(k.day, 2); assert.ok(k.left >= 1 && k.hours <= 1);
  const e = comps.clockOf(c, at('2026-12-23T00:00:00Z')); assert.equal(e.left, 0); assert.equal(e.hours, 0);
  assert.match(k.starts, /12:00 AM UTC/); assert.match(k.ends, /11:59 PM UTC/);
});
test('ET offset no longer matters', () => {
  const k = comps.clockOf(c, at('2026-12-21T01:00:00Z')); assert.equal(k.day, 1); assert.equal(k.toStart, 0);
});
test.after(() => setTimeout(() => process.exit(0), 50).unref());
test('planFor picks an active perps plan on FundedSky Trade, never the retired Prime/Tradovate', () => {
  const T = ['FundedSky Trade']; const old = ['Tradovate', 'NinjaTrader'];
  const sz = (...a) => a.map((size) => ({ size }));
  const cat = { plans: [{ id: 'sprint', kind: 'evaluation', active: true, platforms: T, sizes: sz(25000, 50000) }, { id: 'classic', kind: 'evaluation', active: true, platforms: T, sizes: sz(25000, 50000, 100000) },
    { id: 'prime', kind: 'evaluation', active: false, platforms: old, sizes: sz(50000) }, { id: 'instant', kind: 'funded', active: false, platforms: old, sizes: sz(50000) }] };
  assert.deepEqual(comps.planFor(cat, 50000), { plan: 'classic', size: 50000, platform: 'FundedSky Trade' });
  assert.equal(comps.planFor(cat, 50000, 'sprint').plan, 'sprint');
  // a size the plan does not sell is refused, never moved to the nearest size or another plan (owner, Dec 21 2026)
  assert.throws(() => comps.planFor(cat, 100000, 'sprint'), /no \$100K Starter account/);
  assert.throws(() => comps.planFor(cat, 90000), /no \$90K Classic account/);
  assert.throws(() => comps.planFor(cat, 50000, 'prime'), /Prime plan is not on sale/);
});
