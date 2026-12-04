#!/usr/bin/env node
// Unit checks for the dispute-pause rule of the inactivity check (automations.disputePaused). No database, no network.
//   node --test tools/qa/money_close.test.js
// The full flows (closing a dispute, the clawback, Pay All Due, inactivity while paused) are in tools/qa/night/13_disputes.js,
// which runs against a lane server.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
if (!/^postgres:\/\/[^@]+@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL || '')) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const AU = require('../../server/automations');

test('an account paused for an open dispute is skipped by the inactivity rule', () => {
  assert.equal(AU.disputePaused({ sim: { paused: true, pausedFor: 'CB-ABC' } }), true);
});
test('accounts that can trade are not skipped', () => {
  assert.equal(AU.disputePaused({ sim: {} }), false);
  assert.equal(AU.disputePaused({ sim: null }), false);
  assert.equal(AU.disputePaused({}), false);
  // Risk resumed trading while the dispute is still open: the trader can trade, so the clock runs
  assert.equal(AU.disputePaused({ sim: { pausedFor: 'CB-ABC' } }), false);
  // a staff pause is not a dispute pause (out of scope here)
  assert.equal(AU.disputePaused({ sim: { paused: true } }), false);
});
test('lastActive counts reinstated_at, so closing a dispute restarts the clock', () => {
  const old = new Date(Date.now() - 40 * 864e5).toISOString(); const now = new Date().toISOString();
  assert.equal(AU.lastActive({ created_at: old, last_trade_at: old, reinstated_at: now }).toISOString(), now);
});
