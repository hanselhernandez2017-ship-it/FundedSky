'use strict';
// content.newsWeek: the week runs Monday 00:00 UTC to Sunday 24:00 UTC (no Friday 5 PM ET close).
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://nobody@127.0.0.1:1/none';
const { newsWeek } = require('../../server/content');
const L = [['Mon Dec 14', '8:30 AM', 'CPI', 'High'], ['Fri Dec 18', '8:30 AM', 'Retail', 'High']];
const at = (s) => newsWeek(L, new Date(s));
test('a list is current all week, weekend included', () => {
  for (const t of ['2026-12-14T00:00:00Z', '2026-12-18T21:59:00Z', '2026-12-18T22:30:00Z', '2026-12-19T12:00:00Z', '2026-12-20T23:59:59Z']) assert.equal(at(t).stale, false, t);
});
test('it goes stale at Monday 00:00 UTC', () => {
  assert.equal(at('2026-12-21T00:00:00Z').stale, true);
  assert.equal(at('2026-12-20T23:59:59Z').stale, false);
});
test('week label and empty list', () => {
  assert.equal(at('2026-12-16T00:00:00Z').week, 'Dec 14');
  assert.deepEqual(newsWeek([], new Date()), { week: '', from: '', to: '', stale: true, empty: true });
});
