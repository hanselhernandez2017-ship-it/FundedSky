#!/usr/bin/env node
// The notification bell's categories (server/notifcat.js): which notices each switch in SkyX Trading Settings leaves out, and
// that required account notices are never left out. Pure logic, no server or database:
//
//   node --test tools/qa/trade2_bell_categories.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const N = require('../../server/notifcat');

const cat = (title, go = 'account?acct=FS-50K-ABC') => N.category({ title, go });

test('each category', () => {
  for (const t of ['Take profit replaced on BTC-USD', 'Stop loss moved on BTC-USD', 'Waiting Orders Cancelled']) assert.equal(cat(t, 'accounts'), 'trading', t);
  for (const t of ['Copy Trading Paused', 'Copying Resumed', 'Account Stopped Copying']) assert.equal(cat(t, 'accounts'), null, t);
  for (const t of ['FS-50K-ABC is at 80% of today\'s loss limit', 'Daily loss limit reached on FS-50K-ABC', 'FS-50K-ABC is below its max loss floor', 'Position size rule broken on FS-50K-ABC', 'Trade on FS-50K-ABC to keep it open', 'Personal Daily Loss Limit Reached']) assert.equal(cat(t), 'risk', t);
  for (const t of ['Your account FS-50K-ABC is ready', 'FS-50K-ABC has been reset', 'Rules updated on FS-50K-ABC']) assert.equal(cat(t), 'challenge', t);
  assert.equal(cat('Winter Cup has started', 'competitions'), 'challenge');
  assert.equal(cat('Winter Cup was cancelled', 'competitions'), 'challenge');
  for (const t of ['You passed FS-50K-ABC!', 'You passed Phase 1 of FS-50K-ABC', 'You won a $50K account in Winter Cup', 'Your certificate is ready', 'Gold badge unlocked']) assert.equal(cat(t), 'milestones', t);
  for (const t of ['You\'re funded: FS-50K-ABC', 'Sign your funded agreement for FS-50K-ABC', 'Pay the activation fee for FS-50K-ABC']) assert.equal(cat(t), 'funded', t);
});

test('required account notices have no category, so no switch hides them', () => {
  const all = N.IDS;
  const must = [['Payout PO-1 requested', 'payouts'], ['Payout PO-1 could not be sent', 'payouts'], ['New payout method added', 'settings?tab=pay'], ['Two-step login locked for 15 minutes', 'settings?tab=security'], ['Identity verified', 'settings?tab=identity'],
    ['Support replied: loss limit', 'support?tkt=1'], ['We are checking your payment for FS-1', 'billing'], ['Refund for FS-1', 'billing'], ['FS-50K-ABC breached', 'account?acct=FS-50K-ABC'], ['FS-50K-ABC closed', 'account?acct=FS-50K-ABC'], ['FS-50K-ABC closed for inactivity', 'account?acct=FS-50K-ABC'],
    ['Trading paused on FS-50K-ABC', 'payouts'], ['New trades paused on FS-50K-ABC', 'account?acct=FS-50K-ABC'], ['Balance adjusted on FS-50K-ABC: +$5.00', 'account?acct=FS-50K-ABC'], ['Your account is unlocked', 'dashboard'], ['Accounts closed after a chargeback', 'accounts'], ['Scheduled maintenance tonight', 'dashboard']];
  for (const [title, go] of must) assert.equal(N.visible([{ title, go }], all).length, 1, title);
});

test('the saved choice is cleaned, and only the chosen categories are filtered', () => {
  assert.deepEqual(N.offList(['risk', 'nope', 'risk', 'trading']), ['trading', 'risk']);
  assert.deepEqual(N.offList('risk'), []);
  assert.deepEqual(N.offList(undefined), []);
  const list = [{ title: 'Orders cancelled on BTC-USD', go: 'accounts' }, { title: 'You\'re funded: FS-1', go: 'account' }, { title: 'Payout PO-1 sent', go: 'payouts' }];
  assert.deepEqual(N.visible(list, ['trading']).map((n) => n.title), ['You\'re funded: FS-1', 'Payout PO-1 sent']);
  assert.equal(N.visible(list, []).length, 3);
});

test('Copy Trading notices are never filtered, whatever is switched off', () => {
  const C = require('../../server/notifcat.js');
  const all = ['trading', 'risk', 'challenge', 'milestones', 'funded'];
  for (const title of ['Copy Trading Stopped', 'Copy Trading: Copied Position Not Closed', 'Copy Trading: Copied Orders Not Cancelled', 'Account Stopped Copying', 'Copying Unlocked', 'Copying Switched Back On', 'Copying Resumed', 'Copy Trading: Copies Cancelled']) {
    const list = [{ title, go: 'trade' }];
    assert.equal(C.visible(list, all).length, 1, title);
  }
});
