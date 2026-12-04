#!/usr/bin/env node
// Tests for the Discord engagement plugin (server/dc_engage.js, lane dc-engage). Discord is a local stand-in (DISCORD_API_BASE);
// nothing here reaches real Discord. The quiz is kept in a stand-in for the kv table, so no database is needed.
//
//   node --test tools/qa/dc_engage.test.js
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dc_engage.test.js
//
// Covers: journal (weekdays 7:00 to noon ET, holidays skipped, forum thread, title, once), weekly poll (Mondays 8:30, native poll,
// 24 hours, rotation), the quiz (Wednesday noon, 3 questions from each plan's own evaluation rules, naming the plan and size, Prime
// with Prime's values and no daily loss question, right answer in the options, private
// replies, answers Thursday noon, nothing when no quiz), a missing channel (skipped quietly), and the plugin registration.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

const sent = [];
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
    const m = /\/channels\/(\d+)\/(messages|threads)/.exec(req.url); if (m) { let j = {}; try { j = JSON.parse(b); } catch (e) { j = {}; } sent.push({ ch: m[1], kind: m[2], body: j }); }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"id":"900000000000000001"}');
  });
});
let DC, E, T, CAT; const dbm = require('../../server/db');
test.before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); process.env.DISCORD_API_BASE = 'http://127.0.0.1:' + srv.address().port;
  DC = require('../../server/discord'); E = require('../../server/dc_engage'); T = E._t;
  // The launch catalog (plans2026: Essential, Prime, Instant with full rule sets per plan and size), as the live catalog holds it
  CAT = require('../../server/plans2026').buildCatalog(require('../../server/catalog').DEFAULT_CATALOG);
  require('../../server/integrations').seen = async () => {};
  const H = require('../../server/hooks'); const keepStored = H.stored; H.stored = async (k) => (k === 'discord' ? { botToken: 'unit-test-token' } : keepStored(k));
  require('../../server/core').catalog = async () => CAT;
});
test.after(() => { srv.close(); setTimeout(() => process.exit(0), 50).unref(); });

const CH = { journal: '400000000000000001', community: '400000000000000002' };
const C = { botToken: 'unit-test-token', guildId: '111111111111111111', ch_journal: CH.journal, ch_community: CH.community };
const mem = () => { const S = new Set(); DC.D.claim = async (k) => (S.has(k) ? false : (S.add(k), true)); DC.D.release = async (k) => S.delete(k); return S; };
const et = (day, hm, off = 5) => new Date(`${day}T${hm}:00-0${off}:00`);
const at = (day, hm, off) => DC.etParts(et(day, hm, off));
const reset = () => { sent.length = 0; return mem(); };
const KV = new Map();
const withKv = async (fn) => {
  const keep = { q: dbm.q, one: dbm.one }; KV.clear();
  dbm.q = async (sql, a) => { if (/INSERT INTO kv/.test(sql)) KV.set(a[0], JSON.parse(a[1])); else if (/UPDATE kv SET v = v/.test(sql)) Object.assign(KV.get(a[0]), { revealed: true }); return { rows: [] }; };
  dbm.one = async (sql, a) => (/FROM kv WHERE k=\$1/.test(sql) ? (KV.has(a[0]) ? { v: KV.get(a[0]) } : null) : null);
  try { return await fn(); } finally { Object.assign(dbm, keep); }
};
const it = (id) => ({ type: 3, application_id: '1', token: 't', data: { custom_id: id }, member: { user: { id: '1' }, roles: [] } });

test('registration: a valid plugin with the eng namespace, channels listed', () => {
  const reg = DC.plugins(); assert.ok(reg.has('engage')); assert.ok(DC.MODS.includes('dc_engage'));
  const keys = require('../../server/integrations').DC_CHANNELS.map((x) => x[0]); assert.ok(keys.includes('journal') && keys.includes('community'));
});

test('journal: weekdays 7:00 AM ET, forum thread titled with the date, once, holidays and weekends skipped', async () => {
  reset(); assert.equal(await T.journalPost(C, at('2026-12-03', '06:59')), 0);
  assert.equal(await T.journalPost(C, at('2026-12-03', '07:00')), 1);
  const s = sent[0]; assert.equal(s.kind, 'threads'); assert.equal(s.ch, CH.journal); assert.equal(s.body.name, 'Journal: Thu Dec 3');
  const e = s.body.message.embeds[0]; assert.equal(e.color, 0x7CC4FF); assert.match(e.description, /Today's Plan/); assert.match(e.description, /Today's Review/);
  assert.equal(await T.journalPost(C, at('2026-12-03', '09:00')), 0, 'catch-up does not repeat'); assert.equal(sent.length, 1);
  assert.equal(await T.journalPost(C, at('2026-12-03', '12:00')), 0, 'after the window');
  reset(); assert.equal(await T.journalPost(C, at('2026-12-05', '07:00')), 0, 'Saturday');
  assert.equal(await T.journalPost(C, at('2026-12-25', '07:00')), 0, 'Christmas Day'); assert.equal(sent.length, 0);
  assert.equal(await T.journalPost(Object.assign({}, C, { ch_journal: '' }), at('2026-12-04', '07:00')), 0, 'no channel');
});

test('poll: Mondays 8:30 AM ET, a native 24-hour poll, rotating', async () => {
  reset(); assert.equal(await T.pollPost(C, at('2026-11-30', '08:29')), 0); assert.equal(await T.pollPost(C, at('2026-12-01', '08:30')), 0, 'Tuesday');
  assert.equal(await T.pollPost(C, at('2026-11-30', '08:30')), 1);
  const p = sent[0].body.poll; assert.equal(sent[0].ch, CH.community); assert.equal(p.duration, 24); assert.ok(p.question.text && p.answers.length >= 2 && p.answers.length <= 10);
  assert.equal(await T.pollPost(C, at('2026-11-30', '10:00')), 0); assert.equal(sent.length, 1);
  const q = (d) => { sent.length = 0; mem(); return T.pollPost(C, at(d, '08:30')).then(() => sent[0].body.poll.question.text); };
  const a = await q('2026-11-30'); const b = await q('2026-12-07'); assert.notEqual(a, b);
  assert.equal(T.POLLS[0][0], 'What are you trading this week?'); assert.deepEqual(T.POLLS[0][1], ['NQ', 'ES', 'CL', 'GC', 'Other']);
});

const mondays = (n) => Array.from({ length: n }, (_, w) => new Date(Date.UTC(2026, 10, 30 + w * 7)).toISOString().slice(0, 10));
const money = (v) => '$' + v.toLocaleString('en-US');
const FMT = { drawdown: ['maxLoss', money], 'daily loss': ['dll', money], consistency: ['consistency', (v) => v + '%'], 'minimum days': ['minDays', (v) => v + ' days'] };
const PLAN = { essential: 'Essential', prime: 'Prime' };

test('quiz questions: 3 a week, each naming its plan and size, the answer is that plan\'s own evaluation rule', () => {
  const seen = new Set(); const kinds = new Set();
  for (const m of mondays(24)) {
    const qs = T.questions(CAT, m); assert.equal(qs.length, 3, m); assert.equal(new Set(qs.map((q) => q.label)).size, 3, 'three different rules');
    for (const q of qs) {
      assert.ok(['essential', 'prime'].includes(q.plan), 'evaluation plans only: ' + q.plan);
      assert.ok(q.q.startsWith(`On a $${q.size / 1000}K ${PLAN[q.plan]} evaluation, `), q.q);
      const [key, fmt] = FMT[q.label]; const ev = CAT.planRules[q.plan][q.size].eval;
      assert.equal(q.opts[q.a], fmt(ev[key]), q.q);
      // Every choice is a real evaluation value of the same rule (any evaluation plan, any size), never a funded one
      const real = new Set(); for (const p of ['essential', 'prime']) for (const s of [25000, 50000, 100000, 150000]) { const v = CAT.planRules[p][s].eval[key]; if (v != null) real.add(fmt(v)); }
      assert.ok(q.opts.length >= 2 && q.opts.length <= 4 && new Set(q.opts).size === q.opts.length);
      for (const o of q.opts) assert.ok(real.has(o), 'real value: ' + o + ' in ' + q.q);
      seen.add(q.plan + ':' + q.size + ':' + q.label); kinds.add(q.label);
    }
  }
  assert.deepEqual([...kinds].sort(), ['consistency', 'daily loss', 'drawdown', 'minimum days']);
  for (const p of ['essential', 'prime']) for (const s of [25000, 50000, 100000, 150000]) assert.ok(seen.has(`${p}:${s}:drawdown`), 'the maximum loss question rotates through every plan and size: ' + p + ' ' + s);
  assert.deepEqual(T.questions({}, '2026-11-30'), [], 'an empty catalog gives no quiz');
  assert.deepEqual(T.questions(require('../../server/catalog').DEFAULT_CATALOG, '2026-11-30'), [], 'no full rule sets: no quiz (the old shared blocks are never used)');
});

test('quiz questions: Prime carries Prime\'s values and never gets a daily loss question', () => {
  const all = mondays(52).flatMap((m) => T.questions(CAT, m)); const prime = all.filter((q) => q.plan === 'prime');
  assert.ok(!all.some((q) => q.plan === 'prime' && q.label === 'daily loss'), 'Prime has no daily loss limit: no question');
  assert.ok(all.filter((q) => q.label === 'daily loss').every((q) => q.plan === 'essential'));
  const dd = prime.find((q) => q.label === 'drawdown' && q.size === 50000); assert.ok(dd, 'a $50K Prime maximum loss question');
  assert.equal(dd.q, 'On a $50K Prime evaluation, what is the maximum loss?'); assert.equal(dd.opts[dd.a], '$2,500');
  assert.deepEqual(dd.opts, ['$1,250', '$2,500', '$3,500', '$5,000'], 'the wrong choices are Prime\'s other sizes');
  const md = prime.find((q) => q.label === 'minimum days'); assert.equal(md.opts[md.a], '3 days'); assert.deepEqual(md.opts, ['2 days', '3 days']);
  const cs = prime.find((q) => q.label === 'consistency'); assert.equal(cs.opts[cs.a], '40%'); assert.deepEqual(cs.opts, ['40%', '50%']);
  const es = all.find((q) => q.plan === 'essential' && q.label === 'consistency'); assert.equal(es.opts[es.a], '50%');
  const ed = all.find((q) => q.plan === 'essential' && q.label === 'minimum days'); assert.equal(ed.opts[ed.a], '2 days');
  // Funded values (Essential funded consistency 40 equals Prime's evaluation value; funded minimum days 5) never appear
  assert.ok(!all.some((q) => q.label === 'minimum days' && q.opts.includes('5 days')));
});

test('quiz questions: a plan with no value for a rule is skipped; one real value alone is no question; nothing invented', () => {
  const c = JSON.parse(JSON.stringify(CAT));
  // Prime alone on sale: no daily loss, and consistency and minimum days have no second real value
  c.plans = c.plans.map((p) => (p.id === 'essential' ? Object.assign({}, p, { active: false }) : p));
  for (const m of mondays(8)) { const qs = T.questions(c, m); assert.ok(qs.length >= 1 && qs.every((q) => q.plan === 'prime' && q.label === 'drawdown'), m); }
  // A rule switched off on one size (null or 100% consistency) is left out of the choices and is never asked about
  const d = JSON.parse(JSON.stringify(CAT)); d.planRules.essential[25000].eval.dll = null; d.planRules.essential[50000].eval.consistency = 100;
  const all = mondays(24).flatMap((m) => T.questions(d, m));
  assert.ok(!all.some((q) => q.plan === 'essential' && q.size === 25000 && q.label === 'daily loss'));
  assert.ok(!all.some((q) => q.plan === 'essential' && q.size === 50000 && q.label === 'consistency'));
  assert.ok(!all.some((q) => q.opts.includes('$500') || q.opts.includes('100%')));
  // Instant (funded) is never asked about
  assert.ok(!mondays(24).flatMap((m) => T.questions(CAT, m)).some((q) => q.plan === 'instant' || /Instant/.test(q.q)));
});

test('quiz: Wednesday noon post, private replies, Thursday answers, each once', async () => {
  reset(); await withKv(async () => {
    assert.equal(await T.quizPost(C, at('2026-12-02', '11:59')), 0); assert.equal(await T.quizPost(C, at('2026-12-03', '12:00')), 0, 'Thursday');
    assert.equal(await T.answersPost(C, at('2026-12-03', '12:00')), 0, 'no quiz, no answers');
    assert.equal(await T.quizPost(C, at('2026-12-02', '12:00')), 1);
    const m = sent[0].body; assert.equal(sent[0].ch, CH.community); assert.equal(m.embeds[0].title, 'Weekly Rules Quiz'); assert.equal(m.components.length, 3);
    assert.ok(m.components.every((r) => r.components.length >= 2 && r.components.length <= 4 && r.components.every((b) => b.custom_id.startsWith('eng:q:20261130:') && b.label.length <= 80)));
    assert.equal(await T.quizPost(C, at('2026-12-02', '13:00')), 0); assert.equal(sent.length, 1);
    const qs = KV.get('dc:quiz:2026-11-30').qs; assert.equal(qs.length, 3);
    const right = await DC.dispatch(C, it(`eng:q:20261130:0:${qs[0].a}`)); assert.equal(right.now.data.flags, 64); assert.match(right.now.data.content, /^Right/);
    const wrong = await DC.dispatch(C, it(`eng:q:20261130:0:${(qs[0].a + 1) % qs[0].opts.length}`)); assert.equal(wrong.now.data.flags, 64); assert.match(wrong.now.data.content, /^Not quite/); assert.ok(!wrong.now.data.content.includes(qs[0].opts[qs[0].a]), 'no reveal before Thursday');
    assert.match((await DC.dispatch(C, it('eng:q:20200101:0:0'))).now.data.content, /ended/);
    assert.equal(await T.answersPost(C, at('2026-12-03', '11:59')), 0);
    assert.equal(await T.answersPost(C, at('2026-12-03', '12:00')), 1); const a = sent[sent.length - 1].body.embeds[0]; assert.equal(a.title, 'Rules Quiz Answers');
    qs.forEach((q) => assert.ok(a.description.includes(q.opts[q.a]))); assert.equal(await T.answersPost(C, at('2026-12-03', '14:00')), 0);
    const late = await DC.dispatch(C, it(`eng:q:20261130:0:${(qs[0].a + 1) % qs[0].opts.length}`)); assert.match(late.now.data.content, /answer is/);
  });
});

test('clock: runs all four, a missing channel posts nothing', async () => {
  reset(); await withKv(async () => {
    assert.equal(await E.clock({ botToken: 'x', guildId: '1' }, at('2026-12-02', '12:00')), 0); assert.equal(sent.length, 0);
    assert.equal(await E.clock(C, at('2026-12-02', '12:00')), 1);
  });
});
