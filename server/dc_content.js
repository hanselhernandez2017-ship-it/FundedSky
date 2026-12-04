// Discord bot plugin (dc_content): timed posts run by the 1-minute clock (see server/discord.js, section 6).
//   1. Economic calendar (channel calendar): weekdays from 7:30 AM ET, today's events from the staff-entered content.news list, High
//      impact first. 15 minutes before CPI, FOMC, NFP or any High impact event a warning. A stale or empty week posts nothing and
//      sends one nudge a day to the mod log.
//   2. Market bells (channel market): open 9:30 AM ET and close 4:00 PM ET on trading days, the early-close time on short days
//      (calendar.js), none on closed days. Holiday and short-day notice at 5:00 PM ET on the business day before.
//   3. Weekly recap (channel recap): Fridays from 5:15 PM ET: payouts paid, traders funded, evaluations passed this ET week. Real
//      traders only, zero lines left out, nothing posted when all are zero.
//   4. New blog posts (channel blog_tips): once per post, never one published before the bot was set up (discord.since).
//   5. Daily tip (channel blog_tips): weekdays from 8:00 AM ET, the next published education lesson in turn (nothing is written).
// Every post is claimed with postOnce. The clock tests a time window, not one minute, so a restart or a slow minute still posts.
// An unset channel is skipped quietly. Embeds are #7CC4FF with Title Case titles.
const db = require('./db');
const DC = () => require('./discord');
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
  if (!at.weekday || !ch) return 0;
  const C = await require('./content').all(); const list = C.news; const wk = require('./content').newsWeek(list, at.now);
  const posted = (r) => r === 'posted';
  if (wk.stale || wk.empty || !Array.isArray(list) || !list.length) {
    if (mod && at.hm >= '07:30' && at.hm < '12:00' && posted(await D.postOnce('dc:cal:nudge:' + at.day, 'Calendar nudge', () => D.send(mod, { embeds: [D.embed({ title: 'Economic Calendar Needs An Update', description: wk.empty || !list || !list.length ? 'The news list is empty, so no economic calendar was posted today.' : `The news list is for the week of ${wk.week || 'a past week'}, so no economic calendar was posted today.`, fields: [{ name: 'Fix', value: 'Back Office › Content › News: enter this week\'s events.' }] })] })))) n++;
    return n;
  }
  const evs = todays(list, at.day); if (!evs.length) return n;
  if (at.hm >= '07:30' && at.hm < '12:00' && posted(await D.postOnce('dc:cal:' + at.day, 'Economic calendar post', () => D.send(ch, { embeds: [D.embed({ title: 'Economic Calendar', description: `Today's events, ${D.tstamp(etInstant(at.day, '12:00'), 'D')}. Times show in your own time zone.\n\n` + evs.slice(0, 25).map(eventLine).join('\n') })] })))) n++;
  // Warnings: from 15 minutes before an event until it starts, one post per start time
  const soon = {}; evs.filter((e) => e.at && flagged(e) && at.now >= new Date(e.at.getTime() - 15 * 60000) && at.now < e.at).forEach((e) => { (soon[e.time] = soon[e.time] || []).push(e); });
  for (const [t, es] of Object.entries(soon)) {
    if (posted(await D.postOnce(`dc:cal:warn:${at.day}:${t}`, 'News warning post', () => D.send(ch, { embeds: [D.embed({ title: 'News Coming Up', description: 'Starts ' + D.tstamp(es[0].at, 'R') + '.\n' + es.map(eventLine).join('\n') + '\n\nExpect fast moves and wide spreads. Check your account\'s news rule before trading.' })] })))) n++;
  }
  return n;
}

// Trading day facts for an ET date: { open: bool, close: 'HH:MM', note }
function sessionOf(day, cal) {
  const w = dowOf(day); const h = (cal || []).find((x) => x.d === day);
  if (w === 0 || w === 6 || (h && h.t === 'closed')) return { open: false, close: '', note: h ? h.n : '' };
  return { open: true, close: h && h.t === 'early' ? h.at : '16:00', early: !!(h && h.t === 'early'), note: h ? h.n : '' };
}
async function bellPosts(c, at) {
  const D = DC(); const ch = D.chan(c, 'market'); if (!ch) return 0; const cal = require('./calendar').calendar(at.now); let n = 0;
  const s = sessionOf(at.day, cal); const posted = (r) => r === 'posted';
  if (s.open) {
    if (at.hm >= '09:30' && at.hm < '10:00' && posted(await D.postOnce('dc:bell:open:' + at.day, 'Market open post', () => D.send(ch, { embeds: [D.embed({ title: 'Market Open', description: `The U.S. equity session opens at ${D.tstamp(etInstant(at.day, '09:30'), 't')}.${s.early ? ` Short day (${s.note}): trading ends early at ${D.tstamp(etInstant(at.day, s.close), 't')}.` : ''}` })] })))) n++;
    if (at.hm >= s.close && at.hm < addMin(s.close, 30) && posted(await D.postOnce('dc:bell:close:' + at.day, 'Market close post', () => D.send(ch, { embeds: [D.embed({ title: s.early ? 'Early Close' : 'Market Close', description: `The ${s.early ? 'early ' : ''}closing bell rang at ${D.tstamp(etInstant(at.day, s.close), 't')}${s.early ? ` (${s.note})` : ''}. Make sure positions are flat for the daily close.` })] })))) n++;
  }
  // Notice at 5:00 PM ET on a business day for the next weekday, when that one is a holiday or a short day
  if (s.open && at.hm >= '17:00' && at.hm < '21:00') {
    let next = plusDays(at.day, 1); while ([0, 6].includes(dowOf(next))) next = plusDays(next, 1);
    const h = cal.find((x) => x.d === next);
    if (h && posted(await D.postOnce('dc:hol:' + next, 'Holiday notice post', () => D.send(ch, { embeds: [D.embed({ title: h.t === 'closed' ? 'Market Holiday Tomorrow' : 'Early Close Tomorrow', description: h.t === 'closed' ? `Markets are closed for **${h.n}** on ${D.tstamp(etInstant(next, '12:00'), 'D')}. Plan your positions accordingly.` : `**${h.n}**, ${D.tstamp(etInstant(next, '12:00'), 'D')}: trading ends early at ${D.tstamp(etInstant(next, h.at), 't')}. Be flat before it.` })] })))) n++;
  }
  return n;
}

// The totals from a start moment to now: from the previous Friday 5:15 PM ET, so weekend activity is never lost. Real traders only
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
  const D = DC(); const ch = D.chan(c, 'recap'); if (!ch || at.dow !== 5 || at.hm < '17:15' || at.hm >= '23:59') return 0;
  const prev = plusDays(at.day, -7); const from = etInstant(prev, '17:15'); const to = etInstant(at.day, '17:15'); const lines = recapLines(await recapTotals(from.toISOString(), to.toISOString()), require('./util').money);
  if (!lines.length) return 0;
  return (await D.postOnce('dc:recap:' + at.day, 'Weekly recap post', () => D.send(ch, { embeds: [D.embed({ title: 'Weekly Recap', description: `Since ${D.tstamp(from, 'f')} until ${D.tstamp(to, 't')}.\n\n` + lines.join('\n') })] }))) === 'posted' ? 1 : 0;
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
// Which lesson on a weekday: the weekday count since a fixed Monday, so it steps by one each weekday, wraps, and never repeats a day
const tipIndex = (day, n) => { const d = Math.round((new Date(day + 'T12:00:00Z') - new Date('1970-01-05T12:00:00Z')) / 864e5); const k = Math.floor(d / 7) * 5 + Math.min(((d % 7) + 7) % 7, 4); return n ? ((k % n) + n) % n : 0; };
async function tipPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'blog_tips'); if (!ch || !at.weekday || at.hm < '08:00' || at.hm >= '12:00') return 0;
  const fl = ((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {}; if (fl.education === false) return 0;
  const L = await lessonList(); if (!L.length) return 0; const l = L[tipIndex(at.day, L.length)];
  return (await D.postOnce('dc:tip:' + at.day, 'Daily tip post', () => D.send(ch, { embeds: [D.embed({ title: 'Daily Tip: ' + l.title, description: l.line || undefined, url: l.link })] }))) === 'posted' ? 1 : 0;
}

async function clock(c, at) {
  let n = 0;
  for (const f of [calendarPosts, bellPosts, recapPost, blogPosts, tipPost]) { try { n += (await f(c, at)) || 0; } catch (e) { console.error('[discord] dc_content ' + f.name, e.message); } }
  return n;
}
module.exports = { clock, _t: { etInstant, time24, dayOf, todays, sessionOf, recapTotals, recapLines, tipIndex, lessonList, oneLine, calendarPosts, bellPosts, recapPost, blogPosts, tipPost } };
