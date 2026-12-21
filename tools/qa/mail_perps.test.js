#!/usr/bin/env node
// Trader emails after the perps conversion (server/emaildefs.json, server/mail.js).
//
//   node --test tools/qa/mail_perps.test.js
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/mail_perps.test.js   (adds the database checks)
//
// Nothing is sent: render() and text() build the email in memory. The database checks only read accounts and the catalog; their
// sendT calls stop at the older-accounts check (OLD_ONLY) before anything is queued, and go to *.fundedsky.test addresses only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const M = require(path.join(ROOT, 'server', 'mail.js'));
const D = M.DEFS;
const BRAND = { name: 'FundedSky', address: '', support: 'support@fundedsky.com', legal: 'All FundedSky accounts trade in a simulated environment.' };

// The merge values a preview uses without a database: the shared sample, the email's own, then the server's fills
const varsFor = (key, extra) => M.fillVars(key, Object.assign({ url: 'https://fundedsky.com/app' }, D.SAMPLE, (D.SAMPLE_FOR || {})[key] || {}, extra || {}));
const tpl = (key) => Object.assign({ id: key }, D.E[key]);
// The logo's "futures" badge stays until the owner decides (docs/plans/perps-conversion.md); it is not copy
const noLogo = (html) => html.replace(/<span class="e-badge"[^>]*>futures<\/span>/g, '');
const renderAll = (key, extra) => { const e = tpl(key); const v = varsFor(key, extra); return { e, v, html: noLogo(M.render(e, v, BRAND)), text: M.text(e, v), subject: String(e.s).replace(/\{(\w+)\}/g, (m, k) => (v[k] != null ? v[k] : '')) }; };
const plain = (html) => html.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ');

// Words that belong to the futures firm, never in a perps trader email
const FUTURES = [/\bfutures\b/i, /\bcontracts?\b/i, /tradovate/i, /ninjatrader/i, /rithmic/i, /tradingview/i, /\bCME\b/, /\b6(:00)?\s*PM\s*ET\b/i, /drawdown/i, /end-of-day/i, /platform login/i, /choose your platform/i];
// Sold only on older accounts: never in a perps email (OLD_ONLY emails are about exactly these, and are never sent for perps)
const OLD_WORDS = [/activation fee/i, /\breset (this|your|for)\b/i, /\bresets?\b(?! at)/i];
const SENT = Object.keys(D.E).filter((k) => !D.E[k].hide);

test('every template renders with sample values: no unresolved merge value, a subject and a body', () => {
  for (const key of Object.keys(D.E)) {
    const { e, v, html, text, subject } = renderAll(key);
    const used = new Set((JSON.stringify(e).match(/\{(\w+)\}/g) || []).map((x) => x.slice(1, -1)));
    for (const k of used) assert.ok(v[k] != null, `${key}: {${k}} has no sample value`);
    assert.doesNotMatch(html, /\{\w+\}/, `${key}: unresolved merge value in the HTML`);
    assert.doesNotMatch(text, /\{\w+\}/, `${key}: unresolved merge value in the text`);
    assert.doesNotMatch(subject, /\{\w+\}/, `${key}: unresolved merge value in the subject`);
    assert.ok(subject.trim().length > 3, `${key}: empty subject`);
    assert.ok(/<h1/.test(html), `${key}: no headline`);
  }
});

test('no futures words in any email that is sent (subject, preview, HTML and text)', () => {
  for (const key of SENT) {
    const { e, v, html, text, subject } = renderAll(key);
    const pre = String(e.p || '').replace(/\{(\w+)\}/g, (m, k) => (v[k] != null ? v[k] : ''));
    const all = [subject, pre, plain(html), text].join(' \n ');
    for (const re of FUTURES) assert.doesNotMatch(all, re, `${key}: ${re}`);
    if (!M.OLD_ONLY.has(key) && key !== 'pwreset') for (const re of OLD_WORDS) assert.doesNotMatch(all.replace(/\breset (your |a |the )?password\b|\bpassword reset\b|\breset link\b/gi, ''), re, `${key}: ${re}`);
  }
});

test('no login credentials in the account emails: FundedSky Trade instead', () => {
  for (const key of ['ready', 'funded', 'unpaused']) {
    const { e, html, text } = renderAll(key);
    assert.ok(!(e.r || []).some(([k]) => /^(username|password|server|login)$/i.test(k)), `${key} still has a credentials row`);
    assert.equal(e.go, 'trade_url', `${key} button should open FundedSky Trade`);
    assert.match(plain(html), /FundedSky Trade/, key);
    assert.match(text, /Open FundedSky Trade: https?:\/\/trade\./, `${key}: text version button line`);
  }
});

test('FundedSky Trade merge values: passed through, or safe defaults', () => {
  const d = M.fillVars('ready', {});
  assert.match(d.trade_url, /^https?:\/\/trade\./); assert.equal(d.trade_cta, 'Open FundedSky Trade'); assert.equal(d.trade_acct, '');
  const g = M.fillVars('ready', { trade_url: 'https://trade.fundedsky.com/?acct=T77', trade_cta: 'Trade T77', trade_acct: 'T77' });
  assert.equal(g.trade_url, 'https://trade.fundedsky.com/?acct=T77'); assert.equal(g.trade_cta, 'Trade T77'); assert.equal(g.trade_acct, 'T77');
  // a bad address never becomes the button: the default is used
  assert.match(M.fillVars('ready', { trade_url: 'javascript:alert(1)' }).trade_url, /^https?:\/\/trade\./);
  assert.match(M.fillVars('ready', { trade_url: null, trade_cta: '' }).trade_cta, /^Open FundedSky Trade$/);
  // the button links to trade_url, not the dashboard
  const e = tpl('ready'); const html = M.render(e, M.fillVars('ready', Object.assign({}, D.SAMPLE, { url: 'https://fundedsky.com/app', trade_url: 'https://trade.fundedsky.com/?acct=T9' })), BRAND);
  assert.match(html, /href="https:\/\/trade\.fundedsky\.com\/\?acct=T9"[^>]*>Open FundedSky Trade</);
  // the Trading Account row only when the send has one
  assert.doesNotMatch(M.render(e, M.fillVars('ready', Object.assign({}, D.SAMPLE, { trade_acct: '' })), BRAND), />Trading Account</);
});

test('payout emails: the Fee Back refund is paid on top, and left out when there is none', () => {
  for (const key of ['eligible', 'payreq', 'payok', 'paysent', 'payfail', 'payretry']) {
    const on = renderAll(key, { amount: '$1,840.00', fee_refund: 399 });
    assert.equal(on.v.fee_refund, '$399.00', key);
    assert.match(plain(on.html), /Fee Back Refund \$399\.00/, key);
    assert.match(on.text, /paid on top of your first payout/, key);
    if (key !== 'eligible') assert.match(plain(on.html), /Total to You \$2,239\.00/, key);
    const off = renderAll(key, { amount: '$1,840.00', fee_refund: '' });
    assert.doesNotMatch(plain(off.html), /Fee Back|Total to You/, `${key} without a refund`);
    assert.equal(M.fillVars(key, { amount: '$500', fee_refund: '$0' }).refund_line, '', key);
  }
});

test('breach emails name the rule and its numbers: daily loss from the 00:00 UTC start equity, or max loss', () => {
  const d = renderAll('breach', { rule: 'Daily Loss Limit', day_start: '$49,600', equity: '$48,095', floor: '$48,100', rule_line: '' });
  assert.match(plain(d.html), /measured from your equity at 00:00 UTC \(\$49,600\)/);
  assert.match(plain(d.html), /Breach Level \$48,100/); assert.match(plain(d.html), /Equity at Breach \$48,095/);
  assert.doesNotMatch(plain(d.html), /Reset/);
  const m = renderAll('fbreach', { rule: 'Max Loss', day_start: '', rule_line: '' });
  assert.match(plain(m.html), /Max loss is set from your starting balance and never moves/);
  assert.equal(M.fillVars('breach', { rule: 'Account rule' }).rule_line, '');
  assert.match(M.fillVars('breach', { rule: 'Loss', rule_kind: 'daily' }).rule_line, /00:00 UTC/);
});

test('engine outbox events each have a template, in a family, with an object', () => {
  const EVENTS = { opened: ['ready', 'funded'], day_closed: ['dayclose'], breached: ['breach', 'fbreach'], passed: ['passed'], paused: ['paused'], unpaused: ['unpaused'],
    reinstated: ['reinstated'], closed: ['acctclosed'], rules_changed: ['ruleschg'] };
  for (const [ev, keys] of Object.entries(EVENTS)) for (const k of keys) {
    assert.ok(D.E[k], `${ev}: no template ${k}`); assert.ok(!D.E[k].hide, `${ev}: ${k} is hidden`);
    assert.ok(M.FAMILY_OF[k], `${k} has no family`); assert.ok(M.heroOf(tpl(k), M.familyOf(tpl(k)), varsFor(k)), `${k} has no object`);
    assert.ok(D.FLOWS.some((f) => f.lanes.some((l) => l.includes('E:' + k))), `${k} is on no flow of the board`);
  }
  // account notices a trader must get go out whatever their switches say; the daily summary is optional and off until turned on
  for (const k of ['paused', 'unpaused', 'ruleschg', 'breach', 'fbreach', 'acctclosed', 'reinstated']) assert.equal(D.E[k].req, 1, k);
  assert.equal(D.E.dayclose.off, 1); assert.ok(!D.E.dayclose.req);
  assert.equal(M.tplOf({ tpl: {}, state: {} }, 'dayclose').on, false, 'daily summary off by default');
  assert.equal(M.tplOf({ tpl: {}, state: { on: { dayclose: true } } }, 'dayclose').on, true, 'turned on from the board');
  assert.equal(M.tplOf({ tpl: {}, state: {} }, 'paycert').on, true, 'paycert keeps sending as before');
  assert.equal(M.tplOf({ tpl: {}, state: { on: { halfway: false } } }, 'halfway').on, false);
});

test('Title Case headlines and buttons', () => {
  const tc = (s) => String(s).replace(/(^|[\s(\-])([a-z])(\w*)/g, (m, p, a, b) => (/^(a|an|and|of|the|to|in|on|for|or|at|by|with|from|is|as|up|it)$/.test(a + b) ? m : p + a.toUpperCase() + b));
  for (const key of SENT) {
    const e = D.E[key]; const v = varsFor(key); const f = (t) => String(t || '').replace(/\{(\w+)\}/g, (m, k) => (k === 'first_name' ? 'Jane' : v[k] != null ? v[k] : ''));
    for (const fld of ['cta', 'e']) if (e[fld]) assert.equal(f(e[fld]), tc(f(e[fld])), `${key}.${fld}: ${f(e[fld])}`);
  }
  for (const key of ['ready', 'funded', 'dayclose', 'paused', 'unpaused', 'ruleschg', 'breach', 'fbreach', 'ddwarn', 'dailywarn', 'outage', 'holiday', 'brief']) {
    const e = D.E[key]; for (const fld of ['h', 'a', 'n']) assert.equal(String(e[fld]).replace(/\{\w+\}/g, 'X'), tc(String(e[fld]).replace(/\{\w+\}/g, 'X')), `${key}.${fld}`);
    for (const [k] of e.r || []) assert.equal(k.replace(/\(UTC\)/, ''), tc(k.replace(/\(UTC\)/, '')), `${key} row ${k}`);
  }
});

test('announcements: no platform change, and the outage email has no platform field', () => {
  assert.ok(!M.ANNOUNCE.platswitch); assert.equal(M.ANNOUNCE.outage.plat, null);
  assert.equal(D.E.platswitch.hide, 1); assert.equal(D.E.news.hide, 1);
  assert.ok(!M.boardDefs().E.platswitch && !M.boardDefs().E.news);
});

// ---- with the lane's database: reset and activation fee emails never go for a perps account ----
const DB = process.env.DATABASE_URL;
test('reset and activation fee emails: older accounts only', { skip: !DB && 'set DATABASE_URL to run' }, async () => {
  const db = require(path.join(ROOT, 'server', 'db'));
  // an account id that does not exist, and no account: nothing is sent (reported as perps)
  for (const key of M.OLD_ONLY) {
    const r1 = {}; assert.equal(await M.sendT(key, 'nobody@demo.fundedsky.test', { account: 'FS-NOPE-0' }, { report: r1 }), undefined); assert.equal(r1.status, 'off'); assert.equal(r1.reason, 'perps');
    const r2 = {}; await M.sendT(key, 'nobody@demo.fundedsky.test', {}, { report: r2 }); assert.equal(r2.reason, 'perps');
  }
  // an account on a perps plan (catalog rules) is refused before anything is queued
  const cat = await require(path.join(ROOT, 'server', 'core')).catalog(); const R = require(path.join(ROOT, 'server', 'rules'));
  const accts = await db.all('SELECT a.*, EXISTS (SELECT 1 FROM trade_accounts t WHERE t.fs_account = a.id) AS traded FROM accounts a ORDER BY a.created_at DESC LIMIT 400');
  const perps = accts.find((a) => a.traded || R.isPerps(cat, a));
  if (perps) { const before = (await db.one('SELECT count(*)::int n FROM outbox')).n; const r = {}; await M.sendT('resetoffer', 'nobody@demo.fundedsky.test', { account: perps.id }, { report: r });
    assert.equal(r.reason, 'perps'); assert.equal((await db.one('SELECT count(*)::int n FROM outbox')).n, before); }
  const old = accts.find((a) => !a.traded && !R.isPerps(cat, a));
  if (old) { const C = await M.cfg(); assert.ok(M.tplOf(C, 'resetoffer')); }
  // the previews (the board's sample values from the live settings) render clean too
  for (const key of ['ready', 'funded', 'passed', 'agreement', 'agreeremind', 'firstbuy', 'firstday', 'dayclose', 'breach', 'payreq']) {
    const v = Object.assign(await M.sample(key, null), { url: 'https://fundedsky.com/app', unsub: '#', prefs: '#' });
    const html = noLogo(M.render(tpl(key), v, BRAND)); const t = plain(html);
    assert.doesNotMatch(html, /\{\w+\}/, key);
    for (const re of FUTURES) assert.doesNotMatch(t, re, `${key} preview: ${re}`);
    assert.doesNotMatch(t, /activation fee/i, `${key} preview`);
  }
  await db.end().catch(() => {});
});
