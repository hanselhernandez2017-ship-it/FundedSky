#!/usr/bin/env node
// The one-time perps content update (server/contentperps.js run, plan) and the legal version record (legalOnce).
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/contentperps.test.js
//
// The pure part (plan) always runs. The database part needs a local database (localhost, named fs or fs_<lane>; never production
// or Railway) and skips without one: it saves the kv rows it touches, runs the real update, and puts every row back as it was.
// Audit rows it writes stay (actions content.perps, list.docs with meta.migration).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

const CP = require('../../server/contentperps');
const EDU = require('../../server/edu');
const OLD = require('../../server/perps-olddefaults.json').content;
const SEED = require('../../server/content-seed.json');
const clone = (x) => JSON.parse(JSON.stringify(x));

// ---------- pure ----------
test('fixture: the old defaults are the futures texts and differ from the perps seed', () => {
  assert.ok(OLD.articles.some((a) => a[1] === 'Logging In to Tradovate'));
  assert.ok(OLD.rewards.some((r) => r.id === 'r2' && r.type === 'free_reset'));
  assert.deepEqual(OLD.competitions.map((c) => c.id), ['C-08', 'C-09']);
  assert.equal(OLD.lessons['pass-eval'].length, 29);
  assert.ok(!SEED.rewards.some((r) => r.type === 'free_reset'));
  const r5 = SEED.rewards.find((r) => r.id === 'r5'); assert.equal(r5.value, 90); assert.equal(r5.n, 'Payout Split Up to 90%');
  assert.ok(SEED.rewards.find((r) => r.id === 'r2').n === '15% Off Any Evaluation');
});

test('plan: untouched defaults are replaced, edited entries kept and listed, new articles added without duplicate titles', () => {
  const rows = clone({ articles: OLD.articles, topics: OLD.topics, news: OLD.news, rewards: OLD.rewards, competitions: OLD.competitions, courses: OLD.courses, lessons: OLD.lessons });
  // staff edits: one article rewritten, one deleted, one added; a reward re-priced; a staff topic; this week's news event
  rows.articles[1] = [rows.articles[1][0], rows.articles[1][1], rows.articles[1][2] + ' Edited by staff.'];
  const goneTitle = rows.articles[8][1]; rows.articles.splice(8, 1);
  rows.articles.push(['Billing', 'Staff Article', 'Our own text.']);
  rows.rewards.find((r) => r.id === 'r5').pts = 8000;
  rows.topics.push('Staff Topic');
  rows.news.unshift(['Mon Dec 21', '8:30 AM', 'Staff Event', 'High']);
  const p = CP.plan(rows, OLD, SEED);
  // articles: untouched ones are the perps texts now; the edited one, the staff one are kept
  const titles = p.writes.articles.map((a) => a[1]);
  assert.ok(titles.includes('How the Max Loss Works') && titles.includes('No Resets: What Happens After a Breach'));
  assert.ok(!titles.includes('Logging In to Tradovate') && !titles.includes('Resets: What Happens to Your Account'));
  assert.ok(p.writes.articles.some((a) => /Edited by staff\.$/.test(a[2])), 'edited article kept');
  assert.ok(titles.includes('Staff Article'));
  assert.ok(p.report.articles.kept.some((x) => /Edited by staff|The Daily Loss Limit/.test(x)) && p.report.articles.kept.some((x) => /Staff Article/.test(x)));
  // the perps article in the slot of a deleted (or edited) futures one is added at the end, and listed as added
  const idx = OLD.articles.findIndex((a) => a[1] === goneTitle); assert.ok(titles.includes(SEED.articles[idx][1]) && !titles.includes(goneTitle));
  assert.ok(p.report.articles.added.includes(`${SEED.articles[idx][0]}: ${SEED.articles[idx][1]}`));
  // the edited one has the same title as its perps counterpart: staff's version stays alone and the perps one is listed
  assert.equal(titles.filter((t) => t === SEED.articles[1][1]).length, 1); assert.ok(p.report.articles.skipped.includes(`${SEED.articles[1][0]}: ${SEED.articles[1][1]}`));
  assert.equal(new Set(titles).size, titles.length, 'no duplicate titles');
  // topics: Platform and Login -> FundedSky Trade, staff topic kept
  assert.ok(p.writes.topics.includes('FundedSky Trade') && !p.writes.topics.includes('Platform and Login') && p.writes.topics.includes('Staff Topic'));
  // news: the old CME early close is removed, the staff event stays
  assert.ok(!p.writes.news.some((n) => n[2] === 'CME Early Close') && p.writes.news.some((n) => n[2] === 'Staff Event'));
  assert.ok(p.report.news.removed.some((x) => /CME Early Close/.test(x)));
  // a calendar staff replaced with this week's events gets no sample events back
  const pn = CP.plan({ news: [['Mon Dec 21', '8:30 AM', 'Staff Event', 'High']] }, OLD, SEED);
  assert.equal(pn.writes.news, undefined); assert.equal(pn.report.news.skipped.length, 0);
  // rewards: r2 Free Reset -> 15% off; edited r5 (95%) kept and listed
  assert.equal(p.writes.rewards.find((r) => r.id === 'r2').n, '15% Off Any Evaluation');
  assert.equal(p.writes.rewards.find((r) => r.id === 'r5').value, 95);
  assert.ok(p.report.rewards.kept.some((x) => x.startsWith('r5 ')));
  // sample competitions removed
  assert.deepEqual(p.writes.competitions, []); assert.equal(p.report.competitions.removed.length, 2);
  // course and lessons together
  assert.deepEqual(p.writes.courses.find((c) => c.id === 'pass-eval'), SEED.courses[0]);
  assert.equal(p.writes.lessons['pass-eval'].length, SEED.lessons['pass-eval'].length);
});

test('plan: a sample competition someone entered for real, or edited, stays; status and players do not count as edits', () => {
  const rows = { competitions: clone(OLD.competitions).concat([{ id: 'M-1', n: 'Staff Comp' }]) };
  rows.competitions[0].st = 'ended'; rows.competitions[0].players = 12;
  rows.competitions[1].n = 'Renamed by staff';
  const p = CP.plan(rows, OLD, SEED, new Set());
  assert.deepEqual(p.writes.competitions.map((c) => c.id), ['C-09', 'M-1']);
  assert.ok(p.report.competitions.kept.some((x) => /^C-09 .*edited by staff/.test(x)));
  assert.ok(!p.report.competitions.kept.some((x) => x.startsWith('M-1')), 'staff competitions are not listed');
  const p2 = CP.plan({ competitions: clone(OLD.competitions) }, OLD, SEED, new Set(['C-08']));
  assert.deepEqual(p2.writes.competitions.map((c) => c.id), ['C-08']);
  assert.ok(p2.report.competitions.kept.some((x) => /^C-08 .*real traders entered it/.test(x)));
});

test('plan: an edited lesson keeps the whole course (card and lessons) and lists it', () => {
  const L = clone(OLD.lessons); L['pass-eval'][3].x += '\nStaff note.';
  const p = CP.plan({ courses: clone(OLD.courses), lessons: L }, OLD, SEED);
  assert.equal(p.writes.courses, undefined); assert.equal(p.writes.lessons, undefined);
  assert.ok(/lesson\(s\) edited or added/.test(p.report.education.kept[0]));
  // lessons saved without courses: lessons alone are replaced (the course card follows the seed)
  const p2 = CP.plan({ lessons: clone(OLD.lessons) }, OLD, SEED);
  assert.equal(p2.writes.courses, undefined); assert.deepEqual(p2.writes.lessons['pass-eval'], SEED.lessons['pass-eval']);
  // a lesson changed by an earlier seed version (hash matches its own text) still counts as built in
  const L3 = clone(OLD.lessons); const l = L3['pass-eval'][0]; l.x += ' (older wording)'; l.h = EDU.lessonHash(l);
  assert.ok(CP.plan({ lessons: L3 }, OLD, SEED).writes.lessons);
});

test('plan: nothing saved, or already the perps defaults: nothing to write', () => {
  assert.deepEqual(CP.plan({}, OLD, SEED).writes, {});
  const p = CP.plan(clone({ articles: SEED.articles, topics: SEED.topics, news: SEED.news, rewards: SEED.rewards, competitions: SEED.competitions, courses: SEED.courses, lessons: SEED.lessons }), OLD, SEED);
  assert.deepEqual(p.writes, {});
  assert.ok(Object.values(p.report).every((r) => !r.kept.length && !r.skipped.length));
});

// ---------- database ----------
let db; const KEYS = ['content.articles', 'content.topics', 'content.news', 'content.rewards', 'content.competitions', 'content.courses', 'content.lessons', CP.KEY, CP.LEGAL_KEY, 'list.docs']; let saved = [];
if (DB_OK) {
  test.before(async () => { db = require('../../server/db'); saved = await db.all('SELECT k, v FROM kv WHERE k = ANY($1)', [KEYS]); });
  test.after(async () => {
    await db.q('DELETE FROM kv WHERE k = ANY($1)', [KEYS]);
    for (const r of saved) await db.q('INSERT INTO kv(k,v) VALUES($1,$2)', [r.k, JSON.stringify(r.v)]);
    try { require('../../server/content').reset(); } catch (e) { /* cache only */ }
    await db.end();
  });
}
const put = (k, v) => db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v)]);
const get = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v;

T2('run: replaces exact matches, keeps edits, reports, audits; a rerun is a no-op', async () => {
  await db.q('DELETE FROM kv WHERE k = ANY($1)', [KEYS]);
  const arts = clone(OLD.articles); arts[0] = [arts[0][0], arts[0][1], 'Staff rewrote this.'];
  await put('content.articles', arts); await put('content.rewards', OLD.rewards); await put('content.competitions', OLD.competitions.concat([{ id: 'QA-1', n: 'QA Comp', startAt: '2026-12-01', endAt: '2026-12-02', size: 25000 }]));
  await put('content.lessons', OLD.lessons);
  const r = await CP.run();
  assert.equal(r.result, 'partial'); assert.deepEqual(r.wrote.sort(), ['articles', 'competitions', 'lessons', 'rewards']);
  const a = await get('content.articles'); assert.equal(a[0][2], 'Staff rewrote this.'); assert.equal(a[1][1], SEED.articles[1][1]); assert.ok(!a.some((x) => x[1] === 'Logging In to Tradovate'));
  assert.deepEqual(a[a.length - 1], SEED.articles[0], 'the perps article beside the edited one is added at the end');
  assert.deepEqual(await get('content.rewards'), SEED.rewards);
  assert.deepEqual((await get('content.competitions')).map((c) => c.id), ['QA-1']);
  assert.deepEqual((await get('content.lessons'))['pass-eval'], SEED.lessons['pass-eval']);
  assert.equal(await get('content.topics'), undefined, 'missing keys stay missing');
  const k = await get(CP.KEY); assert.equal(k.state, 'done'); assert.equal(k.result, 'partial'); assert.ok(k.report.articles.kept.length === 1);
  const au = await db.one("SELECT meta FROM audit WHERE action='content.perps' ORDER BY id DESC LIMIT 1"); assert.equal(au.meta.migration, CP.KEY); assert.equal(au.meta.result, 'partial');
  // what traders get through content.all()
  require('../../server/content').reset(); const C = await require('../../server/content').all();
  assert.equal(C.rewards.find((x) => x.id === 'r5').value, 90);
  // rerun: nothing happens, even when the data looks old again
  await put('content.rewards', OLD.rewards);
  assert.equal(await CP.run(), null); assert.deepEqual(await get('content.rewards'), OLD.rewards);
});

T2('run: a failure rolls back the claim, so the next start tries again; values that are not lists are left alone', async () => {
  await db.q('DELETE FROM kv WHERE k = ANY($1)', [KEYS]);
  await put('content.rewards', OLD.rewards); await put('content.topics', 'not a list');
  const M = require('../../server/mock'); const w = M.MOCK_WHERE; M.MOCK_WHERE = 'this is not sql';
  try { await assert.rejects(CP.run()); } finally { M.MOCK_WHERE = w; }
  assert.equal(await get(CP.KEY), undefined, 'no claim left behind'); assert.deepEqual(await get('content.rewards'), OLD.rewards, 'nothing changed');
  const r = await CP.run(); assert.equal(r.result, 'replaced'); assert.deepEqual(await get('content.rewards'), SEED.rewards);
  assert.equal(await get('content.topics'), 'not a list');
});

T2('legalOnce: records the current version for the changed documents once, asks per the board defaults; traders are asked again', async () => {
  const LD = require('../../server/legaldocs'); const L = require('../../server/legal');
  await db.q('DELETE FROM kv WHERE k = ANY($1)', [[CP.LEGAL_KEY, 'list.docs']]);
  await put('list.docs', [{ n: 'Affiliate Terms', v: '1.1', at: '2026-01-01T00:00:00Z', ask: true, url: '/affiliate-terms', prev: '1.0' }, { n: 'Risk Disclosure', v: '2.0', at: '2026-01-01T00:00:00Z', ask: true, url: '/risk-disclosure', prev: '1.0' }]);
  const rec = await CP.legalOnce();
  // 4.3 (the credits shop): only the Terms and the Refund Policy changed, so only they get the new version
  assert.deepEqual(rec.map((x) => x.doc).sort(), ['Refund Policy', 'Terms of Service']); assert.deepEqual(CP.LEGAL_CHANGED, ['terms', 'refund']);
  const list = await get('list.docs');
  assert.equal(list.find((x) => x.n === 'Affiliate Terms').v, '1.1', 'unchanged documents are left alone');
  const risk = list.find((x) => x.n === 'Risk Disclosure'); assert.equal(risk.v, '2.0', 'not changed in 4.3: left as it was'); assert.equal(risk.ask, true);
  // the Refund Policy gets 4.3 but is not asked again (board default); the Terms are
  assert.equal(list.find((x) => x.n === 'Refund Policy').v, '4.3'); assert.equal(list.find((x) => x.n === 'Refund Policy').ask, false); assert.equal(list.find((x) => x.n === 'Terms of Service').ask, true);
  assert.equal(await CP.legalOnce(), null, 'runs once');
  // a trader who accepted before is asked again for the Terms only; after accepting, nothing is pending
  const u = { id: -1, agreements: { terms: '2026-12-01T00:00:00Z', privacy: '2026-12-01T00:00:00Z', risk: '2026-12-01T00:00:00Z' } };
  const p = await L.pending(u); assert.deepEqual(p.map((x) => x.key).sort(), ['terms']); assert.ok(p.every((x) => x.v === LD.VERSION));
  const now = new Date(Date.now() + 1000).toISOString(); u.agreements = { terms: now, privacy: now, risk: now };
  assert.deepEqual(await L.pending(u), []);
  assert.deepEqual(LD.pending(), [], 'no legal text waits for review'); assert.equal(LD.VERSION, '4.3'); assert.match(LD.EFFECTIVE, /^2026-\d\d-\d\d$/);
});
