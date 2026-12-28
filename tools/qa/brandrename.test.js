// server/brandrename.js: the name is replaced once, as a name only, and the stored platform key is left alone.
const test = require('node:test');
const assert = require('node:assert');
const { renamed } = require('../../server/brandrename');
const { platformName } = require('../../server/util');

test('renamed replaces the name and nothing longer', () => {
  assert.equal(renamed('Open FundedSky Trade. FundedSky Trade\'s rules.'), 'Open FundedSky X. FundedSky X\'s rules.');
  assert.equal(renamed('A FundedSky Trader on fundedsky-trade'), 'A FundedSky Trader on fundedsky-trade');
  assert.equal(renamed('{"x":"one\\nFundedSky Trade checks"}'), '{"x":"one\\nFundedSky X checks"}');
});
test('platformName shows the stored key as FundedSky X', () => {
  assert.equal(platformName('FundedSky Trade'), 'FundedSky X');
  assert.equal(platformName('Tradovate'), 'Tradovate');
});
