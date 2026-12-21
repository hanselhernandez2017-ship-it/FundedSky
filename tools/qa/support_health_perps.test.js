#!/usr/bin/env node
// Support, Users account view and Health boards after the perps conversion: no futures platform items, perps items present.
//   node --test tools/qa/support_health_perps.test.js   (static: reads the board files only)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '../../web/admin/pages', f), 'utf8');
const FUT = /Tradovate|Rithmic|NinjaTrader|TradingView|Resend Platform Login|Switch Platform|Give a Free Reset|Reset Account|CME|6:00 PM ET|Simulated Trade Feed/;

test('boards parse', () => { for (const f of ['support.js', 'users.js', 'health.js']) new Function(read(f)); });
test('no futures platform items', () => {
  for (const f of ['support.js', 'users.js', 'health.js']) assert.doesNotMatch(read(f), FUT, f);
  assert.doesNotMatch(read('users.js'), /k: 'reset'|k: 'extend'/);
});
test('users account view shows the FundedSky Trade card', () => {
  const s = read('users.js');
  for (const t of ['FundedSky Trade Account', 'Trade Account ID', 'Day Start Equity', 'Leverage Caps', 'Open in Trading Platform Board', "'T' +"]) assert.ok(s.includes(t), t);
});
test('support macros are perps answers', () => {
  const s = read('support.js');
  for (const t of ['00:00 UTC', '80%', '90%', '3 profitable days', '0.5%', '5% of your starting balance', '40%', '$50', 'Fee Back']) assert.ok(s.includes(t), t);
});
test('health has FundedSky Trade checks', () => {
  const s = read('health.js');
  for (const t of ['Price Feed (Hyperliquid)', 'Engine Loop', 'Trade Events Outbox', 'Day Roll', 'Not Reported Yet']) assert.ok(s.includes(t), t);
});
