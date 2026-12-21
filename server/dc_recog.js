// Discord bot plugin (dc_recog): recognition posts and the stats counters (see server/discord.js, section 6; owner decisions in
// docs/plans/discord-phase3.md, items 1 to 5).
//   1. Weekly leaderboard (channel payouts): Mondays from 09:00 UTC, the top 10 by profit % for Monday to Sunday (UTC days; perps trade at the weekend) of the previous week.
//      One line per trader, % only: never a dollar amount.
//   2. Trader of the Month (channel payouts): the 1st (UTC) from 10:00 UTC, the highest profit % for the previous month among traders
//      with at least one paid payout or a funded account. Gold embed (a trophy post).
//   3. Milestones (channel payouts, the 15-minute tick): first payout, first evaluation passed, $10K and $50K lifetime payouts, and
//      one year since the first paid order. Once per trader per milestone, and only for events after this plugin first ran
//      (kv discord.recog.since): never a backlog.
//   4. Stats counters (voice channels stats_paid and stats_members, the 15-minute tick): "💸 Paid Out: $X" (the real total paid) and
//      "👥 Members: N" (the Discord server's member count). Read first and renamed only when the name differs, at most once a day
//      per channel; a failed rename is tried again on the next tick (15 minutes, under Discord's 2 renames per 10 minutes).
//   5. Monthly recap (channel recap): the 1st (UTC) from 09:00 UTC, the previous UTC month's payouts paid (count and $), accounts funded and
//      evaluations passed. Zero lines are left out; nothing is posted when all are zero.
// Who is named: real traders only (REAL_USER: no mock or test traders; role trader, so staff never are), status active, still in
// the server, linked with Share My Wins on. Everyone else is left out of the leaderboard, Trader of the Month and milestones (not shown as "a trader").
// Profit % for a trader: the sum of daily P&L (days, and days_reset for attempts reset since) over the window, divided by the sum
// of the sizes of their accounts that traded in it. Competition accounts never count. Only a positive % is ranked.
// Every post is claimed with postOnce; the clock tests a time window, so a restart or a slow minute still posts, once. A post that
// already went out is checked first (D.taken), so its ranking or totals are not queried again every minute of the window.
const db = require('./db');
const DC = () => require('./discord');
const GOLD = 0xF5CD7A;
const plusDays = (day, n) => new Date(new Date(day + 'T12:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);
// 'YYYY-MM-DD' -> 'Nov 23'; 'YYYY-MM' -> 'November 2026'
const shortDay = (day) => new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const monthName = (ym) => new Date(ym + '-15T12:00:00Z').toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
// The month before the one containing day: { ym: 'YYYY-MM', first, last } (dates)
function prevMonth(day) {
  const [y, m] = day.split('-').map(Number); const py = m === 1 ? y - 1 : y; const pm = m === 1 ? 12 : m - 1;
  const ym = `${py}-${String(pm).padStart(2, '0')}`; const first = ym + '-01'; const last = plusDays(`${y}-${String(m).padStart(2, '0')}-01`, -1);
  return { ym, first, last, next: `${y}-${String(m).padStart(2, '0')}-01` };
}
// The moment an ET wall clock (day 'YYYY-MM-DD', hm 'HH:MM') happens (kept for tests and callers; the schedules here are UTC)
function etInstant(day, hm) {
  const [y, mo, d] = day.split('-').map(Number); const want = Date.UTC(y, mo - 1, d, Number(hm.slice(0, 2)), Number(hm.slice(3)));
  let g = want;
  for (let i = 0; i < 2; i++) { const p = DC().etParts(new Date(g)); const [py, pm, pd] = p.day.split('-').map(Number); g -= Date.UTC(py, pm - 1, pd, p.hour, p.min) - want; }
  return new Date(g);
}
const posted = (r) => r === 'posted';
// The UTC clock of a minute (the core gives plugins the Eastern clock; FundedSky Trade's days are UTC days)
const U = (at) => DC().utcParts(at.now);
const pctOf = (pnl, base) => Math.round((Number(pnl) / Number(base)) * 10000) / 100;
const signedPct = (p) => (p >= 0 ? '+' : '−') + Math.abs(p).toFixed(2) + '%';

// When this plugin first ran: milestones before it are never posted
async function since() {
  await db.q("INSERT INTO kv(k,v) VALUES('discord.recog.since', to_jsonb(now()::text)) ON CONFLICT (k) DO NOTHING");
  const r = await db.one("SELECT v FROM kv WHERE k='discord.recog.since'"); return new Date(r.v);
}
// The traders who may be named (alias u)
const NAMED = () => `${DC().REAL_USER} AND u.role='trader' AND u.status='active' AND u.discord_id IS NOT NULL AND u.discord_share_wins AND u.discord_left_at IS NULL`;

// ---------- leaderboard and Trader of the Month ----------
// Ranked traders for the trading days from..to (dates, inclusive): [{ uid, discordId, pct }], best first, positive only.
// gate: an extra condition on u (Trader of the Month: a paid payout or a funded account).
async function ranking(from, to, limit, gate) {
  const rows = await db.all(`WITH d AS (SELECT account_id, pnl, n_trades FROM days WHERE day BETWEEN $1::date AND $2::date
      UNION ALL SELECT account_id, pnl, n_trades FROM days_reset WHERE day BETWEEN $1::date AND $2::date),
    per AS (SELECT a.user_id, a.id, a.size, sum(d.pnl) pnl FROM d JOIN accounts a ON a.id=d.account_id WHERE a.comp IS NULL
      GROUP BY a.user_id, a.id, a.size HAVING bool_or(d.n_trades > 0))
    SELECT u.id uid, u.discord_id, sum(per.pnl)::float pnl, sum(per.size)::float base FROM per JOIN users u ON u.id=per.user_id
    WHERE ${NAMED()}${gate ? ' AND ' + gate : ''} GROUP BY u.id, u.discord_id HAVING sum(per.pnl) > 0 AND sum(per.size) > 0
    ORDER BY sum(per.pnl) / sum(per.size) DESC, u.id LIMIT $3`, [from, to, limit]);
  return rows.map((r) => ({ uid: r.uid, discordId: r.discord_id, pct: pctOf(r.pnl, r.base) })).filter((r) => r.pct > 0);
}
const TOM_GATE = "(EXISTS (SELECT 1 FROM payouts p WHERE p.user_id=u.id AND p.status='paid') OR EXISTS (SELECT 1 FROM accounts f WHERE f.user_id=u.id AND f.kind='funded' AND f.comp IS NULL))";

// The posts (pure: tests call them). Returns { json, mentions }.
function leaderboardMessage(rows, from, to) {
  const lines = rows.map((r, i) => `**${i + 1}.** <@${r.discordId}> · ${signedPct(r.pct)}`);
  return { mentions: rows.map((r) => r.discordId), json: { embeds: [DC().embed({ title: 'Weekly Leaderboard', description: `Top traders by profit % for ${shortDay(from)} to ${shortDay(to)}.\n\n${lines.join('\n')}`, footer: { text: 'Profit % across each trader\'s accounts for the UTC week (Monday to Sunday). Only traders with Share My Wins on are listed.' } })] } };
}
function tomMessage(r, ym) {
  return { mentions: [r.discordId], json: { embeds: [DC().embed({ title: '🏆 Trader of the Month', color: GOLD, description: `<@${r.discordId}> is FundedSky's Trader of the Month for **${monthName(ym)}**, with ${signedPct(r.pct)} profit across their accounts. Congrats!` })] } };
}

async function leaderboardPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'payouts'); const u = U(at); if (!ch || u.dow !== 1 || u.hm < '09:00' || u.hm >= '12:00') return 0;
  const key = 'dc:recog:lb:' + u.day; if (await D.D.taken(key)) return 0;
  const from = plusDays(u.day, -7); const to = plusDays(u.day, -1); const rows = await ranking(from, to, 10); if (!rows.length) return 0;
  const m = leaderboardMessage(rows, from, to);
  return posted(await D.postOnce(key, 'Weekly leaderboard post', () => D.send(ch, m.json, null, m.mentions))) ? 1 : 0;
}
async function tomPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'payouts'); const u = U(at); if (!ch || !u.day.endsWith('-01') || u.hm < '10:00' || u.hm >= '13:00') return 0;
  const pm = prevMonth(u.day); const key = 'dc:recog:tom:' + pm.ym; if (await D.D.taken(key)) return 0;
  const [r] = await ranking(pm.first, pm.last, 1, TOM_GATE); if (!r) return 0;
  const m = tomMessage(r, pm.ym);
  return posted(await D.postOnce(key, 'Trader of the Month post', () => D.send(ch, m.json, null, m.mentions))) ? 1 : 0;
}

// ---------- monthly recap ----------
// The month's totals (from, to: moments). Real traders only; banned traders and accounts FundedSky closed stay in, as in the weekly
// recap (dc_content): that money was really paid. A zero comes back as 0 for the caller to drop.
async function monthTotals(from, to) {
  const R = DC().REAL_USER; const a = [from, to];
  const pay = await db.one(`SELECT count(*)::int n, COALESCE(sum(p.amount),0)::float total FROM payouts p JOIN users u ON u.id=p.user_id WHERE ${R} AND p.status='paid' AND p.paid_at >= $1 AND p.paid_at < $2`, a);
  const fund = await db.one(`SELECT count(*)::int n FROM accounts x JOIN users u ON u.id=x.user_id WHERE ${R} AND x.kind='funded' AND x.parent_id IS NOT NULL AND x.comp IS NULL AND x.funded_at >= $1 AND x.funded_at < $2`, a);
  const pass = await db.one(`SELECT count(*)::int n FROM accounts x JOIN users u ON u.id=x.user_id WHERE ${R} AND x.kind='evaluation' AND x.comp IS NULL AND x.passed_at >= $1 AND x.passed_at < $2`, a);
  return { payouts: (pay && pay.n) || 0, paid: (pay && pay.total) || 0, funded: (fund && fund.n) || 0, passed: (pass && pass.n) || 0 };
}
const plural = (n, w) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`;
function recapLines(t, money) {
  return [t.payouts > 0 && `**Payouts Paid:** ${plural(t.payouts, 'payout')}, ${money(t.paid)} in total`, t.funded > 0 && `**Accounts Funded:** ${t.funded.toLocaleString('en-US')}`, t.passed > 0 && `**Evaluations Passed:** ${t.passed.toLocaleString('en-US')}`].filter(Boolean);
}
async function recapPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'recap'); const u = U(at); if (!ch || !u.day.endsWith('-01') || u.hm < '09:00' || u.hm >= '12:00') return 0;
  const pm = prevMonth(u.day); const key = 'dc:recog:month:' + pm.ym; if (await D.D.taken(key)) return 0;
  const lines = recapLines(await monthTotals(new Date(pm.first + 'T00:00:00Z').toISOString(), new Date(pm.next + 'T00:00:00Z').toISOString()), require('./util').money);
  if (!lines.length) return 0;
  return posted(await D.postOnce(key, 'Monthly recap post', () => D.send(ch, { embeds: [D.embed({ title: 'Monthly Recap', description: `${monthName(pm.ym)} at FundedSky.\n\n` + lines.join('\n') })] }))) ? 1 : 0;
}

// ---------- milestones ----------
const MILESTONES = {
  payout1: { title: 'First Payout', text: (m) => `${m} just received their first FundedSky payout. Congrats!` },
  passed: { title: 'Evaluation Passed', text: (m) => `${m} passed their first FundedSky evaluation. Congrats!` },
  paid10k: { title: '$10K Paid Out', text: (m) => `${m} has reached $10K in lifetime payouts. Congrats!` },
  paid50k: { title: '$50K Paid Out', text: (m) => `${m} has reached $50K in lifetime payouts. Congrats!` },
  year1: { title: 'One Year With FundedSky', text: (m) => `${m} has been trading with FundedSky for a year. Thanks for being here!` }
};
const msKey = (kind, uid) => `dc:recog:ms:${kind}:${uid}`;
// Milestones reached after the plugin's first run and in the last 3 days (a trader who turns Share My Wins on later is not
// celebrated for something long past), not yet claimed, oldest first, at most 10 a run. The event time is when it happened:
// the payout that reached it (paid_at), the first pass, or the first paid order's anniversary.
// A Record Hand-Sent Payout (discord.HAND_SENT) never counts toward a payout milestone.
async function milestones(from, now) {
  return db.all(`WITH u AS (SELECT u.id, u.discord_id FROM users u WHERE ${NAMED()}),
    pay AS (SELECT p.user_id, p.paid_at, sum(p.amount) OVER (PARTITION BY p.user_id ORDER BY p.paid_at, p.id) cum,
      row_number() OVER (PARTITION BY p.user_id ORDER BY p.paid_at, p.id) n FROM payouts p JOIN u ON u.id=p.user_id WHERE p.status='paid' AND p.paid_at IS NOT NULL AND NOT ${DC().HAND_SENT('p.code')}),
    ev AS (SELECT user_id uid, 'payout1' kind, paid_at at FROM pay WHERE n=1
      UNION ALL SELECT user_id, 'paid10k', min(paid_at) FROM pay WHERE cum >= 10000 GROUP BY user_id
      UNION ALL SELECT user_id, 'paid50k', min(paid_at) FROM pay WHERE cum >= 50000 GROUP BY user_id
      UNION ALL SELECT a.user_id, 'passed', min(a.passed_at) FROM accounts a JOIN u ON u.id=a.user_id WHERE a.kind='evaluation' AND a.comp IS NULL AND a.passed_at IS NOT NULL GROUP BY a.user_id
      UNION ALL SELECT o.user_id, 'year1', min(o.paid_at) + interval '1 year' FROM orders o JOIN u ON u.id=o.user_id WHERE o.status='paid' AND o.total > 0 AND o.paid_at IS NOT NULL GROUP BY o.user_id)
    SELECT ev.uid, ev.kind, ev.at, u.discord_id FROM ev JOIN u ON u.id=ev.uid
    WHERE ev.at > $1::timestamptz AND ev.at <= $2::timestamptz AND ev.at > $2::timestamptz - interval '3 days'
      AND NOT EXISTS (SELECT 1 FROM auto_sent s WHERE s.key = 'dc:recog:ms:' || ev.kind || ':' || ev.uid)
    ORDER BY ev.at, ev.uid LIMIT 10`, [from, now]);
}
function milestoneMessage(kind, discordId) {
  const M = MILESTONES[kind]; return { mentions: [discordId], json: { embeds: [DC().embed({ title: M.title, description: M.text(`<@${discordId}>`) })] } };
}
async function milestonePosts(c, now = new Date()) {
  const D = DC(); const ch = D.chan(c, 'payouts'); const from = await since(); if (!ch) return 0; let n = 0;
  for (const r of await milestones(from, now)) {
    if (!MILESTONES[r.kind]) continue; const m = milestoneMessage(r.kind, r.discord_id);
    const res = await D.postOnce(msKey(r.kind, r.uid), 'Milestone post', () => D.send(ch, m.json, null, m.mentions));
    if (posted(res)) n++; else if (res === 'failed') break;
  }
  return n;
}

// ---------- stats counters ----------
async function paidTotal() { const r = await db.one(`SELECT COALESCE(sum(p.amount),0)::float t FROM payouts p JOIN users u ON u.id=p.user_id WHERE ${DC().REAL_USER} AND p.status='paid'`); return (r && r.t) || 0; }
const COUNTERS = {
  paid: { what: 'Paid Out counter', name: async () => '💸 Paid Out: ' + require('./util').money(await paidTotal()) },
  members: { what: 'Members counter', name: async (c) => { const g = await DC().call('GET', `/guilds/${c.guildId}?with_counts=true`, { token: c.botToken }); const n = Number(g && g.approximate_member_count); if (!Number.isFinite(n) || n <= 0) throw new Error('Discord gave no member count'); return '👥 Members: ' + n.toLocaleString('en-US'); } }
};
// Voice (2) and stage (13) channels only: a text channel's name cannot hold this text
const VOICE = [2, 13];
async function statPosts(c, at) {
  const D = DC(); let n = 0;
  for (const [k, x] of Object.entries(COUNTERS)) {
    const ch = D.chan(c, 'stats_' + k); if (!ch) continue;
    const res = await D.postOnce(`dc:recog:stat:${k}:${U(at).day}`, x.what, async () => {
      const name = await x.name(c); const cur = await D.call('GET', `/channels/${ch}`, { token: c.botToken });
      if (!cur || !VOICE.includes(cur.type)) { console.error(`[discord] ${x.what}: ch_stats_${k} is not a voice channel`); return; }
      if (cur.name === name) return;
      await D.call('PATCH', `/channels/${ch}`, { token: c.botToken, json: { name }, reason: 'FundedSky stats counter' });
    });
    if (posted(res)) n++;
  }
  return n;
}

async function clock(c, at) {
  let n = 0;
  for (const f of [leaderboardPost, tomPost, recapPost]) { try { n += (await f(c, at)) || 0; } catch (e) { console.error('[discord] dc_recog ' + f.name, e.message); } }
  return n;
}
async function tick(c) {
  let n = 0; const at = DC().etParts();
  for (const f of [() => milestonePosts(c), () => statPosts(c, at)]) { try { n += (await f()) || 0; } catch (e) { console.error('[discord] dc_recog tick', e.message); } }
  return n;
}
module.exports = { clock, tick, _t: { since, ranking, prevMonth, etInstant, leaderboardMessage, tomMessage, leaderboardPost, tomPost, monthTotals, recapLines, recapPost, milestones, milestoneMessage, milestonePosts, paidTotal, statPosts, signedPct, GOLD, MILESTONES } };
