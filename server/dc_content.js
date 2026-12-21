// Discord bot plugin (dc_content): timed posts run by the 1-minute clock (see server/discord.js, section 6).
// FundedSky Trade perpetuals run 24/7, so every schedule is UTC and runs on weekends too; there are no market holidays or closes.
//   1. Macro calendar (channel calendar, optional): every day from 07:30 UTC, today's events from the staff-entered content.news list,
//      High impact first. 15 minutes before CPI, FOMC, NFP or any High impact event a warning. A stale or empty week posts nothing and
//      sends one nudge a day to the mod log. Event times are the staff-entered times (US Eastern wall clock) and show as Discord
//      timestamps in each member's own time zone.
//   2. Day roll notice (channel market): 15 minutes before 00:00 UTC, when the trading day ends: the daily loss lines reset to each
//      account's day start equity. No market bells: the markets never close.
//   3. Weekly recap (channel recap): Mondays from 00:30 UTC: payouts paid, traders funded, evaluations passed in the UTC week that
//      just ended (Monday 00:00 to Monday 00:00 UTC). Real traders only, zero lines left out, nothing posted when all are zero.
//   4. New blog posts (channel blog_tips): once per post, never one published before the bot was set up (discord.since).
//   5. Daily tip (channel blog_tips): every day from 08:00 UTC, the next published education lesson in turn (nothing is written).
// Every post is claimed with postOnce. The clock tests a time window, not one minute, so a restart or a slow minute still posts.
// An unset channel is skipped quietly. Embeds are #7CC4FF with Title Case titles.
const db = require('./db');
const DC = () => require('./discord');
// The UTC clock of a minute (the core gives plugins the Eastern clock; FundedSky Trade runs on UTC)
const U = (at) => DC().utcParts(at.now);
const HM = (h, m) => String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
const addMin = (hm, n) => { const t = Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3)) + n; return HM(Math.floor(t / 60), t % 60); };
const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const iso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
const plusDays = (day, n) => new Date(new Date(day + 'T12:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);
const dowOf = (day) => new Date(day + 'T12:00:00Z').getUTCDay();
// The moment an ET wall clock (day 'YYYY-MM-DD', hm 'HH:MM') happens
function etInstant(day, hm) {
  const [y, mo, d] = day.split('-').map(Number); const want = Date.UTC(y, mo - 1, d, Number(hm.slice(0, 2)), Number(hm.slice(3)));
  let g = want;
  for (let i = 0; i < 2; i++) { const p = DC().etParts(new Date(g)); const [py, pm, pd] = p.day.split('-').map(Number); g -= Date.UTC(py, pm - 1, pd, p.hour, p.min) - want; }
  return new Date(g);
}
// '8:30 AM' -> '08:30' ('' for All Day or anything else)
function time24(s) { const m = /^\s*(\d{1,2}):(\d{2})\s*([AP]M)\s*$/i.exec(String(s || '')); if (!m) return ''; let h = Number(m[1]) % 12; if (/p/i.test(m[3])) h += 12; return Number(m[1]) > 12 || Number(m[2]) > 59 ? '' : HM(h, Number(m[2])); }
// 'Tue Nov 24' -> 'YYYY-MM-DD', the year nearest to today (ET)
function dayOf(label, today) {
  const m = /([A-Za-z]{3,})\s+(\d{1,2})\s*$/.exec(String(label || '')); if (!m || MON[m[1].slice(0, 3).toLowerCase()] == null) return '';
  const y = Number(today.slice(0, 4)); const t = new Date(today + 'T12:00:00Z').getTime();
  const c = [y - 1, y, y + 1].map((yr) => iso(yr, MON[m[1].slice(0, 3).toLowerCase()], Number(m[2]))).sort((a, b) => Math.abs(new Date(a + 'T12:00:00Z') - t) - Math.abs(new Date(b + 'T12:00:00Z') - t));
  return c[0];
}
const RANK = { high: 0, medium: 1, low: 2 };
const rank = (i) => (RANK[String(i || '').toLowerCase()] == null ? 3 : RANK[String(i || '').toLowerCase()]);
const WARN = /\b(cpi|fomc|nfp)\b|non-?farm\s+payrolls?/i;
const isHigh = (e) => String(e.impact || '').toLowerCase() === 'high';
const flagged = (e) => isHigh(e) || WARN.test(e.name);
// Today's events from the weekly list: [{ name, impact, time ('HH:MM' or ''), at (Date|null) }], High first, then by time
function todays(list, day) {
  return (Array.isArray(list) ? list : []).filter((r) => Array.isArray(r) && r[2] && dayOf(r[0], day) === day).map((r) => {
    const time = time24(r[1]); return { name: String(r[2]).trim(), impact: String(r[3] || '').trim(), time, at: time ? etInstant(day, time) : null };
  }).sort((a, b) => rank(a.impact) - rank(b.impact) || (a.time || '99').localeCompare(b.time || '99') || a.name.localeCompare(b.name));
}
const eventLine = (e) => `${e.at ? DC().tstamp(e.at, 't') : 'All Day'} · **${e.name}**${e.impact ? ' · ' + e.impact : ''}`;

async function calendarPosts(c, at) {
  const D = DC(); const ch = D.chan(c, 'calendar'); const mod = D.chan(c, 'mod_log'); let n = 0;
  const u = U(at); if (!ch) return 0;
  const C = await require('./content').all(); const list = C.news; const wk = require('./content').newsWeek(list, at.now);
  const posted = (r) => r === 'posted';
  // content.newsWeek counts a weekend as the next week already (it calls last week's list stale from Friday 5 PM ET); perps trade at the weekend, so a weekend never nudges for it
  if ((wk.stale && u.weekday) || wk.empty || !Array.isArray(list) || !list.length) {
    if (mod && u.hm >= '07:30' && u.hm < '12:00' && posted(await D.postOnce('dc:cal:nudge:' + u.day, 'Calendar nudge', () => D.send(mod, { embeds: [D.embed({ title: 'Macro Calendar Needs An Update', description: wk.empty || !list || !list.length ? 'The news list is empty, so no macro calendar was posted today.' : `The news list is for the week of ${wk.week || 'a past week'}, so no macro calendar was posted today.`, fields: [{ name: 'Fix', value: 'Back Office › Content › News: enter this week\'s events.' }] })] })))) n++;
    return n;
  }
  const evs = todays(list, u.day); if (!evs.length) return n;
  if (u.hm >= '07:30' && u.hm < '12:00' && posted(await D.postOnce('dc:cal:' + u.day, 'Macro calendar post', () => D.send(ch, { embeds: [D.embed({ title: 'Macro Calendar', description: `Today's events, ${D.tstamp(etInstant(u.day, '12:00'), 'D')}. Times show in your own time zone.\n\n` + evs.slice(0, 25).map(eventLine).join('\n') })] })))) n++;
  // Warnings: from 15 minutes before an event until it starts, one post per start time
  const soon = {}; evs.filter((e) => e.at && flagged(e) && at.now >= new Date(e.at.getTime() - 15 * 60000) && at.now < e.at).forEach((e) => { (soon[e.time] = soon[e.time] || []).push(e); });
  for (const [t, es] of Object.entries(soon)) {
    if (posted(await D.postOnce(`dc:cal:warn:${u.day}:${t}`, 'News warning post', () => D.send(ch, { embeds: [D.embed({ title: 'News Coming Up', description: 'Starts ' + D.tstamp(es[0].at, 'R') + '.\n' + es.map(eventLine).join('\n') + '\n\nExpect fast moves and thin books across crypto perps and the other FundedSky Trade markets. Mind your leverage and your daily loss line.' })] })))) n++;
  }
  return n;
}

// The trading day ends at 00:00 UTC: from 15 minutes before it, one notice a day
async function dayRollPosts(c, at) {
  const D = DC(); const ch = D.chan(c, 'market'); const u = U(at); if (!ch || u.hm < '23:45') return 0;
  const next = require('./calendar').nextDayStart(at.now);
  return (await D.postOnce('dc:dayroll:' + u.day, 'Day roll post', () => D.send(ch, { embeds: [D.embed({ title: 'New Trading Day Soon', description: `The UTC trading day ends ${D.tstamp(next, 'R')} (00:00 UTC, ${D.tstamp(next, 't')} your time). Every account's day start equity and daily loss line reset then. Markets stay open: funding settles every hour on the hour.` })] }))) === 'posted' ? 1 : 0;
}

// The totals between two moments (the UTC week for the recap). Real traders only
// (REAL_USER filters mock and test users). Banned traders and accounts FundedSky closed stay in: that money was really paid or earned.
// A zero is returned as 0 for the caller to drop.
async function recapTotals(from, now) {
  const R = DC().REAL_USER; const w = '$1::timestamptz'; const a = [from, now];
  const pay = await db.one(`SELECT count(*)::int n, COALESCE(sum(p.amount),0)::float total FROM payouts p JOIN users u ON u.id=p.user_id WHERE ${R} AND p.status='paid' AND p.paid_at >= ${w} AND p.paid_at < $2`, a);
  const fund = await db.one(`SELECT count(*)::int n FROM accounts x JOIN users u ON u.id=x.user_id WHERE ${R} AND x.kind='funded' AND x.parent_id IS NOT NULL AND x.comp IS NULL AND x.funded_at >= ${w} AND x.funded_at < $2`, a);
  const pass = await db.one(`SELECT count(*)::int n FROM accounts x JOIN users u ON u.id=x.user_id WHERE ${R} AND x.kind='evaluation' AND x.comp IS NULL AND x.passed_at >= ${w} AND x.passed_at < $2`, a);
  return { payouts: (pay && pay.n) || 0, paid: (pay && pay.total) || 0, funded: (fund && fund.n) || 0, passed: (pass && pass.n) || 0 };
}
const plural = (n, w) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`;
function recapLines(t, money) {
  return [t.payouts > 0 && `**Payouts Paid:** ${plural(t.payouts, 'payout')}, ${money(t.paid)} in total`, t.funded > 0 && `**Accounts Funded:** ${t.funded.toLocaleString('en-US')}`, t.passed > 0 && `**Evaluations Passed:** ${t.passed.toLocaleString('en-US')}`].filter(Boolean);
}
async function recapPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'recap'); const u = U(at); if (!ch || u.dow !== 1 || u.hm < '00:30') return 0;
  const from = new Date(plusDays(u.day, -7) + 'T00:00:00Z'); const to = new Date(u.day + 'T00:00:00Z'); const lines = recapLines(await recapTotals(from.toISOString(), to.toISOString()), require('./util').money);
  if (!lines.length) return 0;
  return (await D.postOnce('dc:recap:' + u.day, 'Weekly recap post', () => D.send(ch, { embeds: [D.embed({ title: 'Weekly Recap', description: `The UTC week from ${D.tstamp(from, 'f')} until ${D.tstamp(to, 'f')}.\n\n` + lines.join('\n') })] }))) === 'posted' ? 1 : 0;
}

// Posts published since the bot was set up and in the last 2 days, oldest first, a few per run. Posts already claimed (auto_sent)
// are left out of the query, so a run is never filled by old ones and a deploy cannot post a backlog.
async function blogPosts(c, at) {
  const D = DC(); const ch = D.chan(c, 'blog_tips'); if (!ch) return 0; let n = 0;
  const since = await D.since();
  const rows = await db.all("SELECT id, slug, title, summary, cover_url FROM blog_posts WHERE status='published' AND published_at IS NOT NULL AND published_at > $1 AND published_at <= $2 AND published_at > $2::timestamptz - interval '2 days' AND NOT EXISTS (SELECT 1 FROM auto_sent s WHERE s.key = 'dc:blog:' || blog_posts.id) ORDER BY published_at LIMIT 5", [since, at.now]);
  for (const p of rows) {
    const cover = /^https:\/\/images\.unsplash\.com\/(?!premium)/.test(p.cover_url || '') ? p.cover_url : '';
    if ((await D.postOnce('dc:blog:' + p.id, 'Blog post', () => D.send(ch, { embeds: [D.embed({ title: p.title, description: p.summary || undefined, url: D.siteUrl('/blog/' + p.slug), image: cover ? { url: cover } : undefined })] }))) === 'posted') n++;
  }
  return n;
}

// The published lessons in course order: [{ title, line, link }]
const plain = (s) => String(s || '').replace(/```[\s\S]*?```/g, ' ').replace(/^\s*#{1,6}\s.*$/gm, ' ').replace(/^\s*[-*>|].*$/gm, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
function oneLine(x, fallback) {
  const t = plain(x); const re = /[.!?](?=\s|$)/g; let m;
  while ((m = re.exec(t))) { const s = t.slice(0, m.index + 1); if (/(^|\s)\d+[.)]$/.test(s)) continue; if (s.length > 220) break; if (s.length >= 20) return s; }
  return require('./discord').cut(t || fallback, 220);
}
// The app opens a lesson link only for the first course with modules (edCourse in web/src/tr_edu.js); other lessons link to the page
async function lessonList() {
  const CT = require('./content'); const C = await CT.all(); const out = []; const live = CT.liveCourses(C); const main = live.find((c) => c.modules && c.modules.length && c.l > 0);
  for (const co of live) for (const l of co.lessons || []) { if (!l || l.draft || !l.t) continue; out.push({ title: l.t, line: oneLine(l.x, co.d), link: DC().appUrl('/#education' + (co === main && l.k ? '?lesson=' + encodeURIComponent(l.k) : '')) }); }
  return out;
}
// Which lesson on a day: the day count since a fixed day, so it steps by one each day (weekends too), wraps, and never repeats a day
const tipIndex = (day, n) => { const d = Math.round((new Date(day + 'T12:00:00Z') - new Date('1970-01-05T12:00:00Z')) / 864e5); return n ? ((d % n) + n) % n : 0; };
async function tipPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'blog_tips'); const u = U(at); if (!ch || u.hm < '08:00' || u.hm >= '12:00') return 0;
  const fl = ((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {}; if (fl.education === false) return 0;
  const L = await lessonList(); if (!L.length) return 0; const l = L[tipIndex(u.day, L.length)];
  return (await D.postOnce('dc:tip:' + u.day, 'Daily tip post', () => D.send(ch, { embeds: [D.embed({ title: 'Daily Tip: ' + l.title, description: l.line || undefined, url: l.link })] }))) === 'posted' ? 1 : 0;
}

async function clock(c, at) {
  let n = 0;
  for (const f of [calendarPosts, dayRollPosts, recapPost, blogPosts, tipPost]) { try { n += (await f(c, at)) || 0; } catch (e) { console.error('[discord] dc_content ' + f.name, e.message); } }
  return n;
}
module.exports = { clock, _t: { etInstant, time24, dayOf, todays, recapTotals, recapLines, tipIndex, lessonList, oneLine, calendarPosts, dayRollPosts, recapPost, blogPosts, tipPost } };
