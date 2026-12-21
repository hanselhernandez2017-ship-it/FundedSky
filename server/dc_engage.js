// Discord bot plugin (dc_engage): community posts run by the 1-minute clock (see server/discord.js, section 6). Phase 3, items 10 to 12.
// FundedSky Trade perpetuals run 24/7, so every schedule is UTC and runs on weekends too (no holidays, no market hours).
//   1. Daily journal (channel journal, a forum): every day from 07:00 UTC, a new post titled "Journal: Thu Dec 4" (the UTC date)
//      with Today's Plan and Today's Review prompts.
//   2. Weekly poll (channel community): Mondays from 08:30 UTC, Discord's own poll, 24 hours, the question taken in turn from a
//      fixed list.
//   3. Weekly rules quiz (channel community): Wednesdays from 12:00 UTC, 3 multiple-choice questions built from the live catalog's
//      perps rules per plan and size (static max loss, daily loss from the day start equity, profit target, first payout cap; no number
//      is written here), each naming its plan and size. Members answer with buttons and get a private (ephemeral) right or wrong.
//      The answers are posted Thursdays from 12:00 UTC. The quiz is kept in kv (dc:quiz:<Monday>).
// Every post is claimed with postOnce. The clock tests a time window, so a restart or a slow minute still posts. A channel that is
// not set is skipped quietly. Embeds are #7CC4FF with Title Case titles.
const db = require('./db');
const DC = () => require('./discord');
// The UTC clock of a minute (the core gives plugins the Eastern clock)
const U = (at) => DC().utcParts(at.now);
const NS = 'eng:q:';
const plusDays = (day, n) => new Date(new Date(day + 'T12:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);
// Weeks since a fixed Monday, for the day's Monday: steps by one each week
const weekNo = (monday) => Math.round((new Date(monday + 'T12:00:00Z') - new Date('1970-01-05T12:00:00Z')) / 6048e5);
const mondayOf = (day) => plusDays(day, -((new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7));
const pick = (list, n) => list[((n % list.length) + list.length) % list.length];
const title = (day) => { const d = new Date(day + 'T12:00:00Z'); return 'Journal: ' + d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }) + ' ' + d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }); };

// ---------- 1. journal ----------
async function journalPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'journal'); const u = U(at); if (!ch || u.hm < '07:00' || u.hm >= '12:00') return 0;
  return (await D.postOnce('dc:journal:' + u.day, 'Journal post', () => D.call('POST', `/channels/${ch}/threads`, { json: {
    name: title(u.day), message: { embeds: [D.embed({ title: 'Trading Journal', description: 'Keep your own log here. One short note a day builds a habit that lasts.\n\n**Today\'s Plan**\nBefore you trade: which markets, where are your levels, how much leverage, and what is your max risk before today\'s daily loss line (it resets at 00:00 UTC)?\n\n**Today\'s Review**\nAt the end of your session: what went well, what would you change, and what will you do tomorrow?\n\nReply in this thread. Be kind to each other.' })], allowed_mentions: { parse: [] } } }, reason: 'FundedSky post' }))) === 'posted' ? 1 : 0;
}

// ---------- 2. weekly poll ----------
const POLLS = [
  ['What are you trading this week?', ['BTC and ETH', 'Other Crypto', 'Stocks', 'Commodities and Indices', 'Other']],
  ['Which part of the day do you trade most?', ['Asia Hours (00:00 to 08:00 UTC)', 'Europe Hours (08:00 to 14:00 UTC)', 'US Hours (14:00 to 21:00 UTC)', 'Late US (21:00 to 24:00 UTC)']],
  ['What leverage do you usually use?', ['Under 3x', '3x to 5x', '5x to 10x', 'It Depends on the Market']],
  ['What is your biggest challenge right now?', ['Discipline', 'Position Sizing', 'Patience', 'Managing Losses', 'Finding Setups']],
  ['How do you plan your day?', ['Written Plan', 'Mental Notes', 'I Trade What I See', 'Still Working On It']]
];
async function pollPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'community'); const u = U(at); if (!ch || u.dow !== 1 || u.hm < '08:30' || u.hm >= '12:00') return 0;
  const [q, a] = pick(POLLS, weekNo(u.day));
  return (await D.postOnce('dc:poll:' + u.day, 'Weekly poll post', () => D.send(ch, { poll: { question: { text: q }, answers: a.map((t) => ({ poll_media: { text: t } })), duration: 24, allow_multiselect: false } }))) === 'posted' ? 1 : 0;
}

// ---------- 3. rules quiz ----------
// Questions come from the live catalog's full rule sets (planRules[plan][size].eval and .funded) of the plans on sale, and each one
// names its plan and size ("On a $50K Classic evaluation, ..."). The wrong choices are other real values of the same rule: the same
// plan's other sizes first, then the other plans'. Never a number typed in here. A rule a plan does not have (null or off) gives no
// question about that plan; a rule with no second real value gives no question at all. Each kind returns
// { q, opts: [text], a: index, label, plan, size } or null.
// A number, or null when the plan has no such value
const val = (v) => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
const uniq = (l) => [...new Set(l)];
const K = (s) => '$' + s / 1000 + 'K';
const money = (v) => require('./util').money(v);
const RULES = [
  { label: 'max loss', get: (x) => val(x.ev.maxLoss), fmt: money, q: (p) => `On a ${p} evaluation, what is the static maximum loss? It never trails, the line stays fixed under the starting balance.` },
  { label: 'daily loss', get: (x) => val(x.ev.dll), fmt: money, q: (p) => `On a ${p} evaluation, what is the daily loss limit, counted from your day start equity at 00:00 UTC?` },
  { label: 'profit target', get: (x) => val(x.ev.target), fmt: money, q: (p) => `On a ${p} evaluation, what is the profit target?` },
  { label: 'first payout cap', get: (x) => val(x.fd && x.fd.cap && x.fd.cap.first), fmt: money, q: (p) => `On a funded account from a ${p} evaluation, what is the cap on each of your first payouts?` }
];
// The plans and sizes on sale with their evaluation and funded rules, [{ plan, name, size, ev, fd }], ordered by size and then by the
// catalog's plan order, so the plan changes from one week to the next and the size every few weeks
function evalSets(cat) {
  const PR = (cat && cat.planRules) || {}; const out = [];
  ((cat && cat.plans) || []).forEach((p, i) => {
    if (!p || p.active === false || p.kind !== 'evaluation' || !PR[p.id]) return;
    for (const z of p.sizes || []) { const size = Number(z && z.size); const r = size > 0 && PR[p.id][size]; const ev = r && r.eval; if (ev && typeof ev === 'object') out.push({ plan: p.id, name: p.short || p.name || p.id, size, ev, fd: r.funded && typeof r.funded === 'object' ? r.funded : null, i }); }
  });
  return out.sort((x, y) => x.size - y.size || x.i - y.i);
}
// One question about rule R, for the n-th set (in turn) of those that have the rule
function ask(R, sets, n) {
  const can = sets.filter((x) => R.get(x) != null); if (!can.length) return null;
  const x = pick(can, n); const v = R.get(x);
  const same = can.filter((y) => y.plan === x.plan && y.size !== x.size); const other = can.filter((y) => y.plan !== x.plan).sort((a, b) => (a.size === x.size ? 0 : 1) - (b.size === x.size ? 0 : 1));
  const wrong = uniq(same.concat(other).map((y) => R.get(y))).filter((y) => y !== v).slice(0, 3); if (!wrong.length) return null;
  const all = [v].concat(wrong).sort((a, b) => a - b);
  return { q: R.q(`${K(x.size)} ${x.name}`), opts: all.map(R.fmt), a: all.indexOf(v), label: R.label, plan: x.plan, size: x.size };
}
// How many times kind k has been asked before week w: week w asks every kind but (w + 3) % 4, so it skips one week in four
const turn = (w, k) => { const n = RULES.length; return w - Math.max(0, Math.floor((w - ((k + 1) % n) + n - 1) / n)); };
// 3 questions in turn through the kinds the catalog can answer. Each kind steps to the next plan and size each time it is asked,
// starting from its own place in the list (so the questions in one week are not all about the same plan)
function questions(cat, monday) {
  const w = weekNo(monday); const sets = evalSets(cat || {}); const out = [];
  for (let i = 0; i < RULES.length && out.length < 3; i++) { const k = (w + i) % RULES.length; const q = ask(RULES[k], sets, turn(w, k) + k); if (q) out.push(q); }
  return out;
}
const quizKey = (monday) => 'dc:quiz:' + monday;
const quizBody = (D, qs, monday) => ({
  embeds: [D.embed({ title: 'Weekly Rules Quiz', description: 'Three questions about the FundedSky rules. Tap an answer and we will tell you, just you, if you got it right. The answers go up Thursday at ' + D.tstamp(new Date(plusDays(monday, 3) + 'T12:00:00Z'), 't') + ' (12:00 UTC).\n\n' + qs.map((q, i) => `**${i + 1}.** ${q.q}\n` + q.opts.map((o, j) => `${'ABCD'[j]}. ${o}`).join('   ')).join('\n\n'), url: D.siteUrl('/rules') })],
  components: qs.map((q, i) => ({ type: 1, components: q.opts.map((o, j) => ({ type: 2, style: 2, label: `${i + 1}${'ABCD'[j]}: ${o}`, custom_id: `${NS}${monday.replace(/-/g, '')}:${i}:${j}` })) }))
});
async function quizPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'community'); const u = U(at); if (!ch || u.dow !== 3 || u.hm < '12:00' || u.hm >= '17:00') return 0;
  const monday = mondayOf(u.day); const qs = questions(await require('./core').catalog(), monday); if (qs.length < 1) return 0;
  return (await D.postOnce('dc:quiz:' + u.day, 'Rules quiz post', async () => {
    await db.q("INSERT INTO kv(k,v) VALUES($1,$2::jsonb) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v, updated_at=now()", [quizKey(monday), JSON.stringify({ qs })]);
    await D.send(ch, quizBody(D, qs, monday));
  })) === 'posted' ? 1 : 0;
}
async function answersPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'community'); const u = U(at); if (!ch || u.dow !== 4 || u.hm < '12:00' || u.hm >= '17:00') return 0;
  const monday = mondayOf(u.day); const r = await db.one('SELECT v FROM kv WHERE k=$1', [quizKey(monday)]); if (!r || !r.v || !Array.isArray(r.v.qs)) return 0;
  const qs = r.v.qs;
  return (await D.postOnce('dc:quiz:ans:' + u.day, 'Quiz answers post', async () => {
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
module.exports = { clock, components: { [NS]: answer }, _t: { title, weekNo, mondayOf, questions, evalSets, quizBody, POLLS, journalPost, pollPost, quizPost, answersPost, answer } };
