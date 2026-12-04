// Discord bot plugin (dc_engage): community posts run by the 1-minute clock (see server/discord.js, section 6). Phase 3, items 10 to 12.
//   1. Daily journal (channel journal, a forum): weekdays from 7:00 AM ET except market holidays (calendar.js), a new post titled
//      "Journal: Thu Dec 4" with Today's Plan and Today's Review prompts.
//   2. Weekly poll (channel community): Mondays from 8:30 AM ET, Discord's own poll, 24 hours, the question taken in turn from a
//      fixed list.
//   3. Weekly rules quiz (channel community): Wednesdays from 12:00 PM ET, 3 multiple-choice questions built from the live plan
//      catalog (drawdown, daily loss, consistency, minimum days; no number is written here). Members answer with buttons and get a
//      private (ephemeral) right or wrong. The answers are posted Thursdays from 12:00 PM ET. The quiz is kept in kv (dc:quiz:<Monday>).
// Every post is claimed with postOnce. The clock tests a time window, so a restart or a slow minute still posts. A channel that is
// not set is skipped quietly. Embeds are #7CC4FF with Title Case titles.
const db = require('./db');
const DC = () => require('./discord');
const NS = 'eng:q:';
const plusDays = (day, n) => new Date(new Date(day + 'T12:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);
// Weeks since a fixed Monday, for the day's Monday: steps by one each week
const weekNo = (monday) => Math.round((new Date(monday + 'T12:00:00Z') - new Date('1970-01-05T12:00:00Z')) / 6048e5);
const mondayOf = (day) => plusDays(day, -((new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7));
const pick = (list, n) => list[((n % list.length) + list.length) % list.length];
const title = (day) => { const d = new Date(day + 'T12:00:00Z'); return 'Journal: ' + d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }) + ' ' + d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }); };

// ---------- 1. journal ----------
const isHoliday = (day, now) => { const h = require('./calendar').calendar(now).find((x) => x.d === day); return !!(h && h.t === 'closed'); };
async function journalPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'journal'); if (!ch || !at.weekday || at.hm < '07:00' || at.hm >= '12:00' || isHoliday(at.day, at.now)) return 0;
  return (await D.postOnce('dc:journal:' + at.day, 'Journal post', () => D.call('POST', `/channels/${ch}/threads`, { json: {
    name: title(at.day), message: { embeds: [D.embed({ title: 'Trading Journal', description: 'Keep your own log here. One short note a day builds a habit that lasts.\n\n**Today\'s Plan**\nBefore the open: what are you trading, where are your levels, and what is your max risk today?\n\n**Today\'s Review**\nAfter the close: what went well, what would you change, and what will you do tomorrow?\n\nReply in this thread. Be kind to each other.' })], allowed_mentions: { parse: [] } } }, reason: 'FundedSky post' }))) === 'posted' ? 1 : 0;
}

// ---------- 2. weekly poll ----------
const POLLS = [
  ['What are you trading this week?', ['NQ', 'ES', 'CL', 'GC', 'Other']],
  ['Which part of the day do you trade most?', ['The Open (9:30 to 11:00)', 'Midday', 'The Afternoon', 'Overnight']],
  ['What is your biggest challenge right now?', ['Discipline', 'Position Sizing', 'Patience', 'Managing Losses', 'Finding Setups']],
  ['How do you plan your day?', ['Written Plan', 'Mental Notes', 'I Trade What I See', 'Still Working On It']]
];
async function pollPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'community'); if (!ch || at.dow !== 1 || at.hm < '08:30' || at.hm >= '12:00') return 0;
  const [q, a] = pick(POLLS, weekNo(at.day));
  return (await D.postOnce('dc:poll:' + at.day, 'Weekly poll post', () => D.send(ch, { poll: { question: { text: q }, answers: a.map((t) => ({ poll_media: { text: t } })), duration: 24, allow_multiselect: false } }))) === 'posted' ? 1 : 0;
}

// ---------- 3. rules quiz ----------
// Each kind returns { q, opts: [text], a: index } from the catalog, or null when the catalog lacks the values
const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
const uniq = (l) => [...new Set(l)];
function build(label, correct, others, fmt, q) {
  const all = uniq([correct].concat(others).filter((x) => num(x) != null)).sort((x, y) => x - y).slice(0, 4);
  if (!all.includes(correct) || all.length < 2) return null; return { q, opts: all.map(fmt), a: all.indexOf(correct), label };
}
const KINDS = [
  (cat, w) => { const sz = bySize(cat, 'maxLoss', w); return sz && build('drawdown', sz.v, sz.all, require('./util').money, `What is the maximum loss limit on a ${K(sz.size)} evaluation?`); },
  (cat, w) => { const sz = bySize(cat, 'dll', w + 1); return sz && build('daily loss', sz.v, sz.all, require('./util').money, `What is the daily loss limit on a ${K(sz.size)} evaluation?`); },
  (cat) => { const e = num((cat.evalCommon || {}).consistency); const f = num((cat.fundedCommon || {}).consistency); return e != null && f != null && build('consistency', e, [f], (v) => v + '%', 'What is the consistency rule on an evaluation?'); },
  (cat) => { const m = num((cat.evalCommon || {}).minDays); const d = num((cat.fundedCommon || {}).winDays); return m != null && d != null && build('minimum days', m, [d], (v) => v + ' days', 'How many trading days do you need at least to pass an evaluation?'); }
];
const K = (s) => '$' + s / 1000 + 'K';
// A size's value for a rule, with every size's value as the other choices
function bySize(cat, key, w) {
  const R = cat.evalRules || {}; const sizes = Object.keys(R).map(Number).filter((s) => s > 0 && num((R[s] || {})[key]) != null).sort((a, b) => a - b); if (!sizes.length) return null;
  const size = pick(sizes, w); return { size, v: R[size][key], all: sizes.map((s) => R[s][key]) };
}
// 3 questions in turn through the kinds that the catalog can answer
function questions(cat, monday) {
  const w = weekNo(monday); const out = [];
  for (let i = 0; i < KINDS.length && out.length < 3; i++) { const k = (w + i) % KINDS.length; const q = KINDS[k](cat || {}, w + k); if (q) out.push(q); }
  return out;
}
const quizKey = (monday) => 'dc:quiz:' + monday;
const quizBody = (D, qs, monday) => ({
  embeds: [D.embed({ title: 'Weekly Rules Quiz', description: 'Three questions about the FundedSky rules. Tap an answer and we will tell you, just you, if you got it right. The answers go up Thursday at ' + D.tstamp(new Date(require('./dc_content')._t.etInstant(plusDays(monday, 3), '12:00')), 't') + '.\n\n' + qs.map((q, i) => `**${i + 1}.** ${q.q}\n` + q.opts.map((o, j) => `${'ABCD'[j]}. ${o}`).join('   ')).join('\n\n'), url: D.siteUrl('/rules') })],
  components: qs.map((q, i) => ({ type: 1, components: q.opts.map((o, j) => ({ type: 2, style: 2, label: `${i + 1}${'ABCD'[j]}: ${o}`, custom_id: `${NS}${monday.replace(/-/g, '')}:${i}:${j}` })) }))
});
async function quizPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'community'); if (!ch || at.dow !== 3 || at.hm < '12:00' || at.hm >= '17:00') return 0;
  const monday = mondayOf(at.day); const qs = questions(await require('./core').catalog(), monday); if (qs.length < 1) return 0;
  return (await D.postOnce('dc:quiz:' + at.day, 'Rules quiz post', async () => {
    await db.q("INSERT INTO kv(k,v) VALUES($1,$2::jsonb) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v, updated_at=now()", [quizKey(monday), JSON.stringify({ qs })]);
    await D.send(ch, quizBody(D, qs, monday));
  })) === 'posted' ? 1 : 0;
}
async function answersPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'community'); if (!ch || at.dow !== 4 || at.hm < '12:00' || at.hm >= '17:00') return 0;
  const monday = mondayOf(at.day); const r = await db.one('SELECT v FROM kv WHERE k=$1', [quizKey(monday)]); if (!r || !r.v || !Array.isArray(r.v.qs)) return 0;
  const qs = r.v.qs;
  return (await D.postOnce('dc:quiz:ans:' + at.day, 'Quiz answers post', async () => {
    await D.send(ch, { embeds: [D.embed({ title: 'Rules Quiz Answers', description: qs.map((q, i) => `**${i + 1}.** ${q.q}\n**Answer:** ${q.opts[q.a]}`).join('\n\n') + '\n\nAll the rules are on the Rules page. A new quiz comes next Wednesday.', url: D.siteUrl('/rules') })] });
    await db.q("UPDATE kv SET v = v || '{\"revealed\":true}'::jsonb WHERE k=$1", [quizKey(monday)]);
  })) === 'posted' ? 1 : 0;
}
// A button press: components 'eng:q:' + YYYYMMDD:<question>:<choice>
async function answer(ctx) {
  const m = /^(\d{4})(\d{2})(\d{2}):(\d):(\d)$/.exec(ctx.args || ''); if (!m) return { now: ctx.reply('This quiz has ended.') };
  const r = await db.one('SELECT v FROM kv WHERE k=$1', [quizKey(`${m[1]}-${m[2]}-${m[3]}`)]); const q = r && r.v && Array.isArray(r.v.qs) && r.v.qs[Number(m[4])];
  if (!q || !q.opts[Number(m[5])]) return { now: ctx.reply('This quiz has ended.') };
  if (Number(m[5]) === q.a) return { now: ctx.reply(`Right! ${q.opts[q.a]} is correct for question ${Number(m[4]) + 1}. Nice work.`) };
  return { now: ctx.reply(r.v.revealed ? `Not quite. The answer is ${q.opts[q.a]}.` : `Not quite on question ${Number(m[4]) + 1}. Have another look at the Rules page. The answers go up Thursday.`) };
}

async function clock(c, at) {
  let n = 0;
  for (const f of [journalPost, pollPost, quizPost, answersPost]) { try { n += (await f(c, at)) || 0; } catch (e) { console.error('[discord] dc_engage ' + f.name, e.message); } }
  return n;
}
module.exports = { clock, components: { [NS]: answer }, _t: { title, weekNo, mondayOf, questions, quizBody, POLLS, journalPost, pollPost, quizPost, answersPost, answer } };
