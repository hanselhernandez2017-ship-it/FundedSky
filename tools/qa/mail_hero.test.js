#!/usr/bin/env node
// Tests for the hero object each email shows (server/mail.js heroOf, HERO_OF, HERO_ALT; docs/plans/email-art-audit.md).
//
//   node --test tools/qa/mail_hero.test.js
//
// Pure tests: no database, no network, nothing is sent. They check that every email in server/emaildefs.json is given its object on
// purpose (none falls through to the neutral envelope by accident), that the object fits the email's topic, and that every object
// has its image (1200 px wide, under 120 KB) and alt text.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const M = require(path.join(ROOT, 'server', 'mail.js'));
const D = M.DEFS;
const IMG = path.join(ROOT, 'web', 'runtime', 'mail', 'h');
const SAMPLE = Object.assign({}, D.SAMPLE);
const hero = (id, vars) => { const e = Object.assign({ id }, D.E[id] || {}); return M.heroOf(e, M.familyOf(e), Object.assign({}, SAMPLE, (D.SAMPLE_FOR || {})[id] || {}, vars || {})); };
const flowOf = (id) => (D.FLOWS.find((f) => f.lanes.some((l) => l.includes('E:' + id))) || {}).id;
// the families whose object comes from the family itself (each by its own rule in heroOf)
const BY_FAMILY = new Set(['receipts', 'security', 'alerts', 'offers', 'competitions']);

test('every email gets an object on purpose, never the fallback by accident', () => {
  for (const id of Object.keys(D.E)) {
    const fam = M.familyOf(Object.assign({ id }, D.E[id]));
    assert.ok(Object.prototype.hasOwnProperty.call(M.HERO_OF, id) || BY_FAMILY.has(fam), `${id} (${fam}) is not in HERO_OF`);
    // the envelope only where HERO_OF says so (a message from the team: notice, appealdec)
    if (hero(id) === 'envelope') assert.equal(M.HERO_OF[id], 'envelope', `${id} fell through to the envelope`);
  }
});

test('every object has its image and alt text', () => {
  const used = new Set(Object.keys(D.E).map((id) => hero(id)));
  ['envelope', 'newspaper', 'gift', 'medal', 'medal-gold', 'medal-silver', 'medal-bronze'].forEach((k) => used.add(k));
  for (const k of used) {
    const f = path.join(IMG, k + '.jpg');
    assert.ok(fs.existsSync(f), `missing ${k}.jpg`);
    const b = fs.readFileSync(f); assert.ok(b.length < 120000, `${k}.jpg is ${b.length} bytes`);
    // the JPEG's frame header holds the width (SOF0 or SOF2)
    let i = 2; let w = 0; while (i < b.length) { const m = b[i + 1]; const len = b.readUInt16BE(i + 2); if (m === 0xC0 || m === 0xC2) { w = b.readUInt16BE(i + 7); break; } i += 2 + len; }
    assert.equal(w, 1200, `${k}.jpg is ${w} px wide`);
    assert.ok(M.HERO_ALT[k], `no alt text for ${k}`);
  }
});

test('support emails show support art, never a card, a gift or a receipt', () => {
  for (const id of ['ticket', 'reply', 'closed']) assert.equal(hero(id), 'chat', id);
  assert.equal(hero('notice'), 'envelope');
  for (const id of Object.keys(D.E).filter((k) => flowOf(k) === 'support')) assert.ok(!/card|gift|receipt|payslip/.test(hero(id)), id);
});

test('each topic gets its own object', () => {
  const want = { welcome: 'key', unlocked: 'key', kyc: 'idcard', kycmore: 'idcard', kycno: 'idcard', kycok: 'idcard-ok', agreement: 'clipboard', taxform: 'clipboard',
    risesetup: 'clipboard', firstday: 'clipboard', halfway: 'target', target: 'target', winback: 'target', platswitch: 'screen', outage: 'screen', affapplied: 'link', affok: 'link',
    brief: 'newspaper', product: 'newspaper', review: 'magnifier', payhold: 'magnifier', reviewask: 'rating', ready: 'card', reinstated: 'card', funded: 'card-funded',
    holiday: 'calendar', news: 'calendar', maint: 'clock', paycert: 'certificate', certificate: 'certificate', affpaid: 'payslip', paysent: 'payslip' };
  for (const [id, k] of Object.entries(want)) assert.equal(hero(id), k, id);
  // the trader card only for an account: never support, identity, news or a message
  const cardOk = new Set(['ready', 'reinstated', 'firstbuy', 'resetoffer', 'funded']);
  for (const id of Object.keys(D.E)) if (/^card/.test(hero(id))) assert.ok(cardOk.has(id), `${id} shows the trader card`);
});

test('the gift card only on an email with an offer (a code or a percent)', () => {
  for (const id of Object.keys(D.E)) {
    if (hero(id) !== 'gift') continue;
    assert.ok(D.E[id].mk, `${id} is not marketing`);
    assert.match(JSON.stringify(D.E[id]), /\{(pct|code)\}/, `${id} has no offer`);
  }
});

test('campaigns: an offer shows the gift, news only shows the newspaper', () => {
  const c = { id: 'campaign', mk: 1, ld: 1, e: 'News', h: 'Hello' };
  assert.equal(M.heroOf(c, M.familyOf(c), { pct: '' }), 'newspaper');
  assert.equal(M.heroOf(c, M.familyOf(c), { pct: '20%' }), 'gift');
  assert.equal(M.heroOf(Object.assign({ ob: ['A', '', ''] }, c), 'offers', { pct: '' }), 'gift');
});

test('an email the code does not know falls back to the envelope; staff-written messages have no object', () => {
  assert.equal(M.heroOf({ id: 'custom1' }, M.familyOf({ id: 'custom1' }), {}), 'envelope');
  assert.equal(M.heroOf({ id: 'custom2', mk: 1, h: 'News' }, M.familyOf({ id: 'custom2', mk: 1 }), {}), 'newspaper');
  assert.equal(M.heroOf({ id: 'custom3', mk: 1, h: '{pct} Off' }, M.familyOf({ id: 'custom3', mk: 1 }), {}), 'gift');
  assert.equal(M.heroOf({ id: '', left: 1 }, 'updates', {}), '');
  // keys such as constructor never pick up an inherited value
  assert.equal(M.heroOf({ id: 'constructor' }, 'updates', {}), 'envelope');
});

test('gold medal only for 1st place', () => {
  assert.equal(hero('compwin', { place: '1' }), 'medal-gold');
  assert.equal(hero('compwin', { place: '2nd' }), 'medal-silver');
  assert.equal(hero('compwin', { place: '3' }), 'medal-bronze');
  assert.equal(hero('compwin', { place: '4' }), 'medal');
  assert.equal(hero('compend'), 'medal');
});

test('the rendered email uses the object and its alt text', () => {
  const e = Object.assign({ id: 'closed' }, D.E.closed);
  const html = M.render(e, Object.assign({}, SAMPLE, { url: 'http://x' }), { support: 'support@fundedsky.com', legal: '' });
  assert.match(html, /\/static\/mail\/h\/chat\.jpg"/);
  assert.match(html, /alt="Two chat bubbles, one from the FundedSky team"/);
  assert.doesNotMatch(html, /mail\/h\/card/);
});

test('a merge value glued to a word keeps its case in the heading ("2 More Days", not "2 More DayS")', () => {
  const e = Object.assign({ id: 'target' }, D.E.target);
  const html = M.render(e, Object.assign({}, SAMPLE, { days: '2', days_s: 's', url: 'http://x' }), { support: 'support@fundedsky.com', legal: '' });
  assert.match(html, /2 More Days\./);
  assert.doesNotMatch(html, /DayS/);
});

// Sale campaigns: each occasion its own picture (owner, Dec 3: "all the promotion emails have the same graphics")
test('a campaign shows the picture for its occasion, and every picture has its image and alt text', () => {
  const CA = require('../../server/campaigns');
  const c = (name, promo, art) => ({ name, subject: '', promo, body: art ? { headline: '', art } : { headline: '' } });
  const cases = [['Holiday Sale 2026 Launch (HOLIDAY30)', 'ornament'], ['New Year Sale 2027 Last Day (NYE30)', 'champagne'], ['MLK Day Sale 2027 Launch (MLK30)', 'dove'],
    ["Valentine's Day Sale 2027 Launch (VDAY30)", 'heart'], ["Presidents' Day Sale 2027 Launch (PRES30)", 'rosette'], ["St. Patrick's Day Sale 2027 Launch (STPAT30)", 'clover'],
    ['Memorial Day Sale 2027 Launch', 'flag'], ['Juneteenth Sale 2027 Launch', 'juneteenth'], ['Independence Day Sale 2027 Launch (JULY4TH30)', 'fireworks'],
    ['Summer Sale 2027 Launch', 'beachball'], ['Back to School Sale 2027 Launch (BTS30)', 'apple'], ['Labor Day Sale 2027 Launch', 'hardhat'], ['Columbus Day Sale 2027 Launch', 'compass'],
    ['Halloween Sale 2027 Last Day', 'pumpkin'], ['Veterans Day Sale 2027 Launch', 'flagfold'], ['Black Friday 2027 Early Access Teaser', 'bag'], ['Cyber Monday 2027 Last Chance', 'laptop'],
    ['March 2027 Sale Launch', 'mar'], ['March 2027 Sale Last 48 Hours', 'mar48'], ['December 2026 Sale Last 48 Hours', 'dec48'],
    ['Spring Flash Sale', 'tag'], ['Spring Flash Sale Last 48 Hours', 'stopwatch'], ['Memorial Day Holiday Sale', 'flag'], ['Labor Day Sale: Last of Summer', 'hardhat']];
  for (const [name, want] of cases) assert.equal(CA.artOf(c(name, 'X')), want, name);
  assert.equal(CA.artOf(c('Product News', null)), 'newspaper');
  assert.equal(CA.artOf(c('Halloween Sale 2027 Launch', 'X', 'gift')), 'gift', 'the picture picked on the campaign wins');
  for (const k of Object.keys(CA.ARTS).filter(Boolean)) {
    assert.ok(M.HERO_ALT[k], `no alt text for ${k}`);
    assert.ok(fs.existsSync(path.join(IMG, k + '.jpg')), `missing ${k}.jpg`);
    const e = CA.design(c('Spring Sale', 'X', k));
    assert.equal(M.heroOf(e, 'offers', { pct: '25%' }), k);
  }
});
