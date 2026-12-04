#!/usr/bin/env node
// Tests for the Discord content plugin (server/dc_content.js, lane dc-content). Discord is a local stand-in (DISCORD_API_BASE);
// nothing here reaches real Discord.
//
//   node --test tools/qa/dc_content.test.js                                                          unit tests only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dc_content.test.js   also the recap SQL and blog posts
//
// Covers: the weekday window and High-first calendar, the 15-minute warnings (CPI, FOMC, NFP in any case, High impact), stale and
// empty news (nothing posted, one nudge a day to the mod log), bells (open, close, early close, holiday), holiday notices the business
// day before, the recap SQL (mock and test traders left out, zero lines dropped, nothing when all zero), no blog backlog, and the
// daily tip rotation. Every post is claimed once.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

const sent = [];
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { const m = /^\/api\/v10\/channels\/(\d+)\/messages/.exec(req.url) || /^\/channels\/(\d+)\/messages/.exec(req.url); if (m) { try { sent.push({ ch: m[1], body: JSON.parse(b) }); } catch (e) { sent.push({ ch: m[1], body: {} }); } } res.setHeader('content-type', 'application/json'); res.end('{"id":"1"}'); });
});
let DC, P, T, CT; const dbm = require('../../server/db');
test.before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); process.env.DISCORD_API_BASE = 'http://127.0.0.1:' + srv.address().port;
  DC = require('../../server/discord'); P = require('../../server/dc_content'); T = P._t; CT = require('../../server/content');
  require('../../server/integrations').seen = async () => {};
  const H = require('../../server/hooks'); const keepStored = H.stored; H.stored = async (k) => (k === 'discord' ? { botToken: 'unit-test-token' } : keepStored(k));
});
test.after(() => { srv.close(); setTimeout(() => process.exit(0), 50).unref(); });

const CH = { calendar: '300000000000000001', market: '300000000000000002', recap: '300000000000000003', blog_tips: '300000000000000004', mod_log: '300000000000000005' };
const C = { botToken: 'unit-test-token', guildId: '111111111111111111', ch_calendar: CH.calendar, ch_market: CH.market, ch_recap: CH.recap, ch_blog_tips: CH.blog_tips, ch_mod_log: CH.mod_log };
const mem = () => { const S = new Set(); DC.D.claim = async (k) => (S.has(k) ? false : (S.add(k), true)); DC.D.release = async (k) => S.delete(k); return S; };
// ET wall clock to a Date (December and early March 2031 before the 9th are EST, UTC-5; summer is EDT, UTC-4)
const et = (day, hm, off = 5) => new Date(`${day}T${hm}:00-0${off}:00`);
const at = (day, hm, off) => DC.etParts(et(day, hm, off));
const to = (ch) => sent.filter((s) => s.ch === ch);
const reset = () => { sent.length = 0; return mem(); };
const withNews = async (list, fn) => { const keep = CT.all; CT.all = async () => ({ news: list, courses: [], lessons: {} }); try { return await fn(); } finally { CT.all = keep; } };
const withDb = async (stubs, fn) => { const keep = {}; Object.keys(stubs).forEach((k) => { keep[k] = dbm[k]; }); Object.assign(dbm, stubs); try { return await fn(); } finally { Object.assign(dbm, keep); } };

// Week of Mon Nov 30 to Fri Dec 4, 2026 (Dec 1 is a Tuesday)
const WEEK = [['Mon Nov 30', '8:30 AM', 'Chicago PMI', 'Low'], ['Tue Dec 1', '10:00 AM', 'JOLTS', 'Medium'], ['Tue Dec 1', '8:30 AM', 'Core CPI m/m', 'Medium'], ['Tue Dec 1', 'All Day', 'Fed Speakers', 'Low'], ['Tue Dec 1', '2:00 PM', 'Bank Report', 'High'], ['Tue Dec 1', '9:00 AM', 'Fomc Member Speaks', 'Low'], ['Fri Dec 4', '8:30 AM', 'Nonfarm Payrolls (NFP)', 'High']];

test('etInstant and time24', () => {
  assert.equal(T.etInstant('2026-12-01', '08:30').toISOString(), '2026-12-01T13:30:00.000Z');
  assert.equal(T.etInstant('2026-07-01', '09:30').toISOString(), '2026-07-01T13:30:00.000Z');
  assert.equal(T.time24('12:15 PM'), '12:15'); assert.equal(T.time24('12:00 AM'), '00:00'); assert.equal(T.time24('All Day'), '');
});

test('calendar: weekday window, High first, once, nothing on weekends or before 7:30', async () => {
  const S = reset(); await withNews(WEEK, async () => {
    assert.equal(await T.calendarPosts(C, at('2026-12-01', '07:29')), 0); assert.equal(sent.length, 0);
    assert.equal(await T.calendarPosts(C, at('2026-12-01', '07:30')), 1);
    const d = to(CH.calendar)[0].body.embeds[0]; assert.equal(d.title, 'Economic Calendar'); assert.equal(d.color, 0x7CC4FF);
    const lines = d.description.split('\n').filter((l) => /\*\*/.test(l)); assert.equal(lines.length, 5);
    assert.match(lines[0], /Bank Report.*High/); assert.match(lines[1], /Core CPI/); assert.match(lines[1], /<t:1796131800:t>/);
    assert.match(lines[lines.length - 1], /^All Day/); assert.doesNotMatch(d.description, /Chicago PMI|Payrolls/);
    assert.equal(await T.calendarPosts(C, at('2026-12-01', '09:00')), 0, 'catch-up window does not repeat'); assert.equal(to(CH.calendar).length, 1);
    reset(); assert.equal(await T.calendarPosts(C, at('2026-12-01', '13:00')), 0, 'after the window nothing');
    assert.equal(await T.calendarPosts(C, at('2026-12-05', '08:00')), 0, 'Saturday');
  }); assert.ok(S);
});

test('calendar: warnings 15 minutes before CPI, FOMC, NFP (any case) and High impact', async () => {
  reset(); await withNews(WEEK, async () => {
    await T.calendarPosts(C, at('2026-12-01', '07:30')); sent.length = 0;
    assert.equal(await T.calendarPosts(C, at('2026-12-01', '08:14')), 0);
    await T.calendarPosts(C, at('2026-12-01', '08:15')); let w = to(CH.calendar).filter((s) => s.body.embeds[0].title === 'News Coming Up'); assert.equal(w.length, 1); assert.match(w[0].body.embeds[0].description, /Core CPI/);
    await T.calendarPosts(C, at('2026-12-01', '08:25')); assert.equal(to(CH.calendar).filter((s) => s.body.embeds[0].title === 'News Coming Up').length, 1, 'once');
    await T.calendarPosts(C, at('2026-12-01', '08:30')); assert.equal(to(CH.calendar).filter((s) => s.body.embeds[0].title === 'News Coming Up').length, 1, 'not after the start');
    sent.length = 0; await T.calendarPosts(C, at('2026-12-01', '08:44')); assert.equal(sent.length, 0, 'FOMC member speaks at 9:00 is not 8:44 yet');
    await T.calendarPosts(C, at('2026-12-01', '08:50')); assert.match(sent.pop().body.embeds[0].description, /Fomc Member Speaks/);
    await T.calendarPosts(C, at('2026-12-01', '13:50')); assert.match(sent.pop().body.embeds[0].description, /Bank Report/, 'High impact');
    await T.calendarPosts(C, at('2026-12-04', '08:20')); assert.match(sent.filter((s) => /Payrolls/.test(JSON.stringify(s.body))).pop().body.embeds[0].description, /NFP/);
  });
});

test('calendar: a stale or empty week posts nothing and nudges the mod log once a day', async () => {
  reset(); await withNews(WEEK, async () => {
    const later = at('2026-12-08', '07:30'); assert.equal(await T.calendarPosts(C, later), 1);
    assert.equal(to(CH.calendar).length, 0); assert.equal(to(CH.mod_log).length, 1); assert.match(to(CH.mod_log)[0].body.embeds[0].title, /Update/);
    await T.calendarPosts(C, at('2026-12-08', '09:00')); assert.equal(to(CH.mod_log).length, 1, 'one nudge a day');
    await T.calendarPosts(C, at('2026-12-09', '07:31')); assert.equal(to(CH.mod_log).length, 2, 'next day nudges again');
    assert.equal(to(CH.calendar).length, 0);
  });
  reset(); await withNews([], async () => { await T.calendarPosts(C, at('2026-12-01', '07:30')); assert.equal(to(CH.calendar).length, 0); assert.equal(to(CH.mod_log).length, 1); assert.match(to(CH.mod_log)[0].body.embeds[0].description, /empty/); });
  reset(); await withNews(WEEK, async () => { await T.calendarPosts({ botToken: 'x', guildId: C.guildId, ch_calendar: CH.calendar }, at('2026-12-08', '07:30')); assert.equal(sent.length, 0, 'no mod log set: quiet'); });
});

test('unset channels are skipped quietly', async () => {
  reset(); await withNews(WEEK, async () => { assert.equal(await T.calendarPosts({ botToken: 'x', guildId: C.guildId }, at('2026-12-01', '09:30')), 0); assert.equal(sent.length, 0); });
});

test('bells: open and close on trading days, early close, none on holidays', async () => {
  reset(); assert.equal(await T.bellPosts(C, at('2026-12-01', '09:29')), 0);
  assert.equal(await T.bellPosts(C, at('2026-12-01', '09:30')), 1); assert.equal(to(CH.market)[0].body.embeds[0].title, 'Market Open');
  assert.equal(await T.bellPosts(C, at('2026-12-01', '09:45')), 0, 'once');
  assert.equal(await T.bellPosts(C, at('2026-12-01', '15:59')), 0); assert.equal(await T.bellPosts(C, at('2026-12-01', '16:00')), 1); assert.equal(to(CH.market)[1].body.embeds[0].title, 'Market Close');
  reset(); assert.equal(await T.bellPosts(C, at('2026-12-24', '09:30')), 1);
  assert.equal(await T.bellPosts(C, at('2026-12-24', '16:00')), 0, 'no 4 PM bell on a short day');
  assert.equal(await T.bellPosts(C, at('2026-12-24', '13:15')), 1); assert.equal(to(CH.market)[1].body.embeds[0].title, 'Early Close');
  reset(); assert.equal(await T.bellPosts(C, at('2026-12-25', '09:30')), 0); assert.equal(await T.bellPosts(C, at('2026-12-25', '16:00')), 0);
  assert.equal(await T.bellPosts(C, at('2026-12-05', '09:30')), 0, 'Saturday'); assert.equal(sent.length, 0);
});

test('holiday and short-day notices at 5 PM the business day before', async () => {
  reset(); assert.equal(await T.bellPosts(C, at('2026-12-23', '16:59')), 0);
  assert.equal(await T.bellPosts(C, at('2026-12-23', '17:00')), 1); assert.equal(to(CH.market)[0].body.embeds[0].title, 'Early Close Tomorrow');
  assert.equal(await T.bellPosts(C, at('2026-12-23', '18:00')), 0, 'once');
  assert.equal(await T.bellPosts(C, at('2026-12-24', '17:00')), 1); assert.equal(to(CH.market)[1].body.embeds[0].title, 'Market Holiday Tomorrow');
  assert.equal(await T.bellPosts(C, at('2026-12-22', '17:00')), 0, 'a normal day ahead: no notice');
  reset(); assert.equal(await T.bellPosts(C, at('2026-12-25', '17:00')), 0, 'not sent from a holiday');
  // Friday before a Monday holiday (Presidents' Day 2027-02-15)
  assert.equal(await T.bellPosts(C, at('2027-02-12', '17:00')), 1); assert.match(JSON.stringify(to(CH.market)[0].body), /Presidents/);
});

test('recap lines drop zeros', () => {
  const m = (n) => '$' + n; assert.deepEqual(T.recapLines({ payouts: 0, paid: 0, funded: 0, passed: 0 }, m), []);
  const l = T.recapLines({ payouts: 3, paid: 1500, funded: 0, passed: 1 }, m); assert.equal(l.length, 2); assert.match(l[0], /3 payouts, \$1500/); assert.match(l[1], /Evaluations Passed:\*\* 1/);
  assert.match(T.recapLines({ payouts: 1, paid: 5, funded: 1, passed: 0 }, m)[0], /1 payout,/);
});

test('recap is Friday from 5:15 PM only and claims once (stubbed totals)', async () => {
  reset(); const keep = dbm.one; let calls = 0;
  await withDb({ one: async (sql) => { calls++; return /payouts/.test(sql) ? { n: 2, total: 800 } : { n: 0 }; } }, async () => {
    assert.equal(await T.recapPost(C, at('2026-12-04', '17:14')), 0); assert.equal(await T.recapPost(C, at('2026-12-03', '17:30')), 0, 'Thursday');
    assert.equal(await T.recapPost(C, at('2026-12-04', '17:15')), 1); const d = to(CH.recap)[0].body.embeds[0]; assert.equal(d.title, 'Weekly Recap'); assert.match(d.description, /2 payouts/); assert.doesNotMatch(d.description, /Accounts Funded|Evaluations Passed/);
    assert.equal(await T.recapPost(C, at('2026-12-04', '18:00')), 0, 'once');
  });
  reset(); await withDb({ one: async () => ({ n: 0, total: 0 }) }, async () => { assert.equal(await T.recapPost(C, at('2026-12-04', '17:20')), 0); assert.equal(sent.length, 0, 'all zero posts nothing'); });
  assert.equal(dbm.one, keep);
});

test('tip rotation: steps one per weekday, wraps, skips weekends', () => {
  const ix = (d, n) => T.tipIndex(d, n);
  const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07']; const v = days.map((d) => ix(d, 100));
  for (let i = 1; i < v.length; i++) assert.equal(v[i], (v[i - 1] + 1) % 100);
  assert.equal(ix('2026-12-01', 3), (ix('2026-12-01', 3) + 3) % 3); assert.equal(new Set([ix('2026-12-01', 3), ix('2026-12-02', 3), ix('2026-12-03', 3)]).size, 3);
  assert.equal(ix('2026-12-04', 3), ix('2026-12-01', 3), 'wraps after 3');
  assert.equal(ix('2026-12-01', 0), 0);
});

test('daily tip: weekdays from 8 AM, published lessons only, once a day, never writes new text', async () => {
  reset(); const keep = CT.all; const keepOne = dbm.one; dbm.one = async () => ({ v: {} });
  CT.all = async () => ({ courses: [{ id: 'c1', n: 'Course', d: 'About the course.', l: 3, status: 'Published' }, { id: 'c2', n: 'Draft Course', l: 1, status: 'Draft' }], lessons: { c1: [{ t: 'First Lesson', x: '## Heading\n\nStay inside the daily loss limit. More text follows here.' }, { t: 'Hidden Lesson', x: 'Hidden.', draft: true }, { t: 'Third Lesson', x: 'Plan before you trade.' }], c2: [{ t: 'Nope', x: 'Nope.' }] }, news: [] });
  try {
    const L = await T.lessonList(); assert.deepEqual(L.map((x) => x.title), ['First Lesson', 'Third Lesson'].filter((t) => L.some((x) => x.title === t))); assert.ok(!L.some((x) => /Hidden|Nope/.test(x.title)));
    assert.equal(L[0].line, 'Stay inside the daily loss limit.');
    assert.equal(await T.tipPost(C, at('2026-12-01', '07:59')), 0); assert.equal(await T.tipPost(C, at('2026-12-05', '08:00')), 0, 'Saturday');
    assert.equal(await T.tipPost(C, at('2026-12-01', '08:00')), 1); const d = to(CH.blog_tips)[0].body.embeds[0]; assert.match(d.title, /^Daily Tip: /); assert.equal(d.color, 0x7CC4FF); assert.match(d.url, /education/);
    assert.equal(await T.tipPost(C, at('2026-12-01', '09:00')), 0, 'once');
    assert.equal(await T.tipPost(C, at('2026-12-02', '08:00')), 1); assert.notEqual(to(CH.blog_tips)[0].body.embeds[0].title, to(CH.blog_tips)[1].body.embeds[0].title);
  } finally { CT.all = keep; dbm.one = keepOne; }
});

// ---- tests that need the lane database ----
const dbTest = DB_OK ? test : test.skip;
const TAG = 'dcc' + Date.now().toString(36);
async function mkUser(kind, extra) { return dbm.one("INSERT INTO users(tid, email, pass_hash, settings) VALUES($1,$2,'x',$3) RETURNING id", [TAG + kind + (extra || ''), `${TAG}${kind}${extra || ''}@${kind === 'test' ? 'x.fundedsky.test' : 'example.com'}`, JSON.stringify(kind === 'mock' ? { mock: 'true' } : {})]); }
async function mkAcct(u, id, kind, col, when, parent) { await dbm.q(`INSERT INTO accounts(id, user_id, plan, size, kind, phase, start_bal, balance, peak_eod, floor, parent_id, ${col}) VALUES($1,$2,'prime',50000,$3,'active',50000,50000,50000,48000,$4,$5)`, [TAG + id, u, kind, parent || null, when]); }
const cleanup = async () => { await dbm.q('DELETE FROM payouts WHERE code LIKE $1', [TAG + '%']); await dbm.q('DELETE FROM accounts WHERE id LIKE $1', [TAG + '%']); await dbm.q('DELETE FROM users WHERE tid LIKE $1', [TAG + '%']); await dbm.q('DELETE FROM blog_posts WHERE slug LIKE $1', [TAG + '%']); };

dbTest('recap SQL: real traders only, this ET week only, paid payouts only', async () => {
  try {
    const ban = await mkUser('real', 'ban'); await dbm.q("UPDATE users SET status='banned' WHERE id=$1", [ban.id]); await mkAcct(ban.id, 'a' + ban.id, 'funded', 'funded_at', null, null);
    const real = await mkUser('real'), mock = await mkUser('mock'), tst = await mkUser('test');
    // Window: Fri 2031-02-28 5:15 PM ET (22:15Z) to Fri 2031-03-07 5:15 PM ET
    const inW = '2031-03-04T15:00:00Z', before = '2031-02-28T22:14:00Z', mondayStart = '2031-02-28T22:15:00Z';
    const pay = async (u, code, st, ts, amt) => dbm.q("INSERT INTO payouts(code, account_id, user_id, number, gross, split, amount, status, paid_at) VALUES($1,$2,$3,1,$4,90,$4,$5,$6)", [TAG + code, TAG + 'a' + u, u, amt, st, ts]);
    for (const u of [real.id, mock.id, tst.id]) await mkAcct(u.id || u, 'a' + u, 'funded', 'funded_at', null, null);
    await pay(real.id, 'p1', 'paid', inW, 1000); await pay(real.id, 'p2', 'paid', mondayStart, 500.5); await pay(real.id, 'p3', 'paid', before, 9000); await pay(real.id, 'p4', 'approved', inW, 7000);
    await pay(ban.id, 'p7', 'paid', '2031-03-01T15:00:00Z', 200); await pay(mock.id, 'p5', 'paid', inW, 4000); await pay(tst.id, 'p6', 'paid', inW, 4000);
    await mkAcct(real.id, 'f1', 'funded', 'funded_at', inW, TAG + 'e1'); await mkAcct(mock.id, 'f2', 'funded', 'funded_at', inW, TAG + 'e2'); await mkAcct(real.id, 'f3', 'funded', 'funded_at', before, TAG + 'e3');
    await mkAcct(real.id, 'e1', 'evaluation', 'passed_at', inW); await mkAcct(tst.id, 'e2', 'evaluation', 'passed_at', inW); await mkAcct(real.id, 'e3', 'evaluation', 'passed_at', '2031-03-08T20:00:00Z');
    const t = await T.recapTotals('2031-02-28T22:15:00Z', '2031-03-07T22:30:00Z');
    assert.deepEqual(t, { payouts: 3, paid: 1700.5, funded: 1, passed: 1 });
    // The post itself, as the clock would send it
    reset(); assert.equal(await T.recapPost(C, at('2031-03-07', '17:15')), 1); assert.equal(at('2031-03-07', '17:15').dow, 5);
    const d = to(CH.recap)[0].body.embeds[0].description; assert.match(d, /3 payouts, \$1,701/); assert.match(d, /Accounts Funded:\*\* 1/); assert.match(d, /Evaluations Passed:\*\* 1/);
    // Friday 17:15:00 sharp belongs to next week's recap only, even when this week's post fires at 19:30
    await dbm.q("INSERT INTO payouts(code, account_id, user_id, number, gross, split, amount, status, paid_at) VALUES($1,$2,$3,1,300,90,300,'paid','2031-03-07T22:15:00Z'), ($4,$2,$3,1,400,90,400,'paid','2031-03-08T00:00:00Z')", [TAG + 'b1', TAG + 'a' + real.id, real.id, TAG + 'b2']);
    reset(); assert.equal(await T.recapPost(C, at('2031-03-07', '19:30')), 1); assert.match(to(CH.recap)[0].body.embeds[0].description, /3 payouts, \$1,701/, 'this week excludes both');
    reset(); await dbm.q("DELETE FROM payouts WHERE code=$1 OR code=$2", [TAG + 'p1', TAG + 'p2']);
    assert.equal(await T.recapPost(C, at('2031-03-14', '19:30')), 1); assert.match(to(CH.recap)[0].body.embeds[0].description, /2 payouts, \$700/, 'next week has both, once');
    // A week with nothing real
    reset(); assert.equal(await T.recapPost(C, at('2031-03-28', '17:15')), 0); assert.equal(sent.length, 0);
  } finally { await cleanup(); }
});

dbTest('blog: posted once after the bot was set up, no backlog, 7 posts over 2 runs, none older than 2 days, cover only from Unsplash', async () => {
  const keepSince = DC.since; const keepClaim = DC.D.claim, keepRel = DC.D.release;
  // The real claim (auto_sent) is used, as the query leaves out posts already claimed there
  DC.D.claim = (k) => require('../../server/automations').once(k); DC.D.release = (k) => dbm.q('DELETE FROM auto_sent WHERE key=$1', [k]).then(() => true);
  try {
    DC.since = async () => new Date('2031-01-10T00:00:00Z');
    const mk = (s, ts, cover) => dbm.q("INSERT INTO blog_posts(slug, title, summary, status, published_at, cover_url) VALUES($1,$2,$3,'published',$4,$5)", [TAG + s, 'Post ' + s, 'About ' + s, ts, cover || '']);
    await mk('old', '2031-01-09T12:00:00Z'); await mk('new', '2031-01-11T12:00:00Z', 'https://images.unsplash.com/photo-1?w=800'); await mk('bad', '2031-01-11T13:00:00Z', 'https://evil.example/x.png');
    await dbm.q("INSERT INTO blog_posts(slug, title, status) VALUES($1,'Draft','draft')", [TAG + 'draft']);
    sent.length = 0; const now = DC.etParts(new Date('2031-01-12T15:00:00Z'));
    const mine = () => to(CH.blog_tips).filter((s) => new RegExp(TAG).test(JSON.stringify(s.body)));
    await T.blogPosts(C, now); assert.equal(mine().length, 2);
    const e = mine().map((s) => s.body.embeds[0]); const n = e.find((x) => /Post new/.test(x.title)); assert.equal(n.image.url, 'https://images.unsplash.com/photo-1?w=800'); assert.match(n.url, /\/blog\//); assert.equal(n.description, 'About new'); assert.equal(n.color, 0x7CC4FF);
    assert.equal(e.find((x) => /Post bad/.test(x.title)).image, undefined); assert.ok(!e.some((x) => /Post old|Draft/.test(x.title)), 'no backlog, no drafts');
    await T.blogPosts(C, now); assert.equal(mine().length, 2, 'once each');
    // 7 more recent posts go out over 2 runs (5 then 2); one older than 2 days never does
    for (let i = 0; i < 7; i++) await mk('r' + i, new Date(Date.parse('2031-01-12T10:00:00Z') + i * 60000).toISOString());
    await mk('stale', '2031-01-10T12:00:00Z');
    assert.equal(await T.blogPosts(C, now), 5); assert.equal(await T.blogPosts(C, now), 2); assert.equal(await T.blogPosts(C, now), 0);
    const all = mine(); assert.equal(all.length, 9); assert.ok(!all.some((s) => /Post stale/.test(JSON.stringify(s.body))), 'older than 2 days is never posted');
  } finally { DC.since = keepSince; DC.D.claim = keepClaim; DC.D.release = keepRel; await dbm.q("DELETE FROM auto_sent WHERE key IN (SELECT 'dc:blog:' || id FROM blog_posts WHERE slug LIKE $1)", [TAG + '%']); await cleanup(); }
});

test('tip: stops when Education is off, only the app\'s course links to a lesson, oneLine skips numbered lists', async () => {
  reset(); const keep = CT.all;
  CT.all = async () => ({ courses: [{ id: 'm', n: 'Main', d: 'Main course about rules.', l: 1, status: 'Published', modules: [{ id: 'mm', t: 'M', d: '', cover: '' }] }, { id: 'o', n: 'Old', d: 'An older course.', l: 1, status: 'Published' }], lessons: { m: [{ t: 'Main Lesson', k: 'main-lesson', m: 'mm', x: 'Stay flat before the close.' }], o: [{ t: 'Old Lesson', x: '1. Do this first. Then more.' }] }, news: [] });
  try {
    const L = await T.lessonList(); const a = L.find((x) => x.title === 'Main Lesson'), b = L.find((x) => x.title === 'Old Lesson');
    assert.match(a.link, /education\?lesson=main-lesson/); assert.doesNotMatch(b.link, /lesson=/); assert.match(b.link, /#education$/); assert.equal(b.line, '1. Do this first. Then more.');
    assert.equal(T.oneLine('Stay inside the limit today. More.', 'x'), 'Stay inside the limit today.'); assert.equal(T.oneLine('1. First item here. 2. Second', 'fallback text'), '1. First item here. 2. Second'); assert.equal(T.oneLine('Short one. Then a second sentence that is long enough.', 'f'), 'Short one. Then a second sentence that is long enough.'); assert.equal(T.oneLine('', 'fallback text'), 'fallback text');
    await withDb({ one: async (sql) => (/settings\.flags/.test(sql) ? { v: { education: false } } : null) }, async () => { assert.equal(await T.tipPost(C, at('2026-12-01', '08:00')), 0); assert.equal(sent.length, 0); });
    await withDb({ one: async () => ({ v: {} }) }, async () => { assert.equal(await T.tipPost(C, at('2026-12-01', '08:00')), 1); });
  } finally { CT.all = keep; }
});

test('stale list: no mod log nudge when the calendar channel is unset', async () => {
  reset(); await withNews(WEEK, async () => { assert.equal(await T.calendarPosts({ botToken: 'x', guildId: C.guildId, ch_mod_log: CH.mod_log }, at('2026-12-08', '07:30')), 0); assert.equal(sent.length, 0); });
});

test('warning shows a relative time', async () => {
  reset(); await withNews(WEEK, async () => { await T.calendarPosts(C, at('2026-12-01', '07:30')); sent.length = 0; await T.calendarPosts(C, at('2026-12-01', '08:20')); assert.match(sent[0].body.embeds[0].description, /Starts <t:\d+:R>/); });
});
