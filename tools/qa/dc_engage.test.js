#!/usr/bin/env node
// Tests for the Discord engagement plugin (server/dc_engage.js, lane dc-engage). Discord is a local stand-in (DISCORD_API_BASE);
// nothing here reaches real Discord. The quiz is kept in a stand-in for the kv table, so no database is needed.
//
//   node --test tools/qa/dc_engage.test.js
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dc_engage.test.js
//
// Covers: journal (weekdays 7:00 to noon ET, holidays skipped, forum thread, title, once), weekly poll (Mondays 8:30, native poll,
// 24 hours, rotation), the quiz (Wednesday noon, 3 questions from the catalog values only, right answer in the options, private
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
  DC = require('../../server/discord'); E = require('../../server/dc_engage'); T = E._t; CAT = require('../../server/catalog').DEFAULT_CATALOG;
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

test('quiz questions: 3, built only from catalog numbers, the right answer is among the choices', () => {
  const real = new Set(); const R = CAT.evalRules;
  for (const s of Object.keys(R)) for (const k of ['maxLoss', 'dll']) real.add('$' + R[s][k].toLocaleString('en-US'));
  [CAT.evalCommon.consistency, CAT.fundedCommon.consistency].forEach((v) => real.add(v + '%')); [CAT.evalCommon.minDays, CAT.fundedCommon.winDays].forEach((v) => real.add(v + ' days'));
  for (let w = 0; w < 12; w++) {
    const qs = T.questions(CAT, new Date(Date.UTC(2026, 10, 30 + w * 7)).toISOString().slice(0, 10)); assert.equal(qs.length, 3);
    for (const q of qs) { assert.ok(q.opts.length >= 2 && q.opts.length <= 4); for (const o of q.opts) assert.ok(real.has(o), 'real value: ' + o); }
  }
  const all = [0, 1, 2, 3].flatMap((w) => T.questions(CAT, new Date(Date.UTC(2026, 10, 30 + w * 7)).toISOString().slice(0, 10)).map((q) => q.label)); assert.ok(['drawdown', 'daily loss', 'consistency', 'minimum days'].every((l) => all.includes(l)));
  const m = [0, 1, 2, 3].flatMap((w) => T.questions(CAT, new Date(Date.UTC(2026, 10, 30 + w * 7)).toISOString().slice(0, 10))).find((q) => q.label === 'drawdown'); const size = /\$(\d+)K/.exec(m.q)[1] * 1000; assert.equal(m.opts[m.a], '$' + CAT.evalRules[size].maxLoss.toLocaleString('en-US'));
  assert.deepEqual(T.questions({}, '2026-11-30'), [], 'an empty catalog gives no quiz');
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
