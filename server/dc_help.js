// Discord bot plugin (dc_help): Help Center auto-answer and ticket follow-up. Built in lane dc-help. Plugin interface: server/discord.js section 6.
//
// 1. Help Center auto-answer (clock, every minute). The bot has no gateway, so it reads new messages through REST in the channels set
//    as Help Center Watch (ch_help_watch, ch_help_watch2; the owner picks #general and #faq). A cursor per channel (the id of the last
//    message read) is kept in kv discord.helpwatch; the first run for a channel only sets the cursor to the newest message, so a
//    backlog is never answered. A message that looks like a question (ends with ?, or starts with how, what, when, why, can, do or
//    is) is searched in the Help Center (the same search /faq uses, dc_account faqMatches). Only a strong match gets a reply: at
//    least 2 meaningful words in the question and at least 2 of them in the article's title (or the title is the question). The reply
//    is a plain reply to that message with the article title and link. It pings nobody: no mention in the text, and the reply
//    itself does not notify the asker (allowed_mentions empty, replied_user off).
//    Limits (kept in memory, so a restart resets them): one reply per member per 10 minutes, 30 replies an hour overall. Never to bots
//    or webhooks, never to staff (the Moderator or Admin role, or a FundedSky staff account linked to that Discord account), never
//    to a message older than 10 minutes. Message text is held in memory for the run only; the database holds the cursor ids and
//    the auto_sent claim (dc:hlp:reply:<message id>), nothing else.
//    Needs View Channel, Read Message History and Send Messages in those channels, and the Message Content intent (without it the
//    text comes back empty and nothing is answered).
// 2. Ticket follow-up (tick, every 15 minutes). 24 hours after a ticket closes, the person who opened it gets one DM, "Did This Solve
//    It?", with Yes (thumbs up) and No (thumbs down) buttons (custom_id hlp:y:<thread>, hlp:n:<thread>). Only tickets closed in the
//    last 7 days and after the bot was set up. One DM per ticket (claimed once as dc:hlp:fu:<thread>). Skipped for a trader who
//    switched the Ticket Follow-Up alert off (users.settings.dcAlerts.followup = false, the same switches as dc_alerts), who is
//    backed off because Discord refused DMs (dc_alerts deliver: 50007, 7 days), who is banned, left the server or is a mock account,
//    or who holds the Moderator or Admin role in the server (staff who opened a ticket are not asked; { skipped: 'staff' }).
//    The answer is kept on the ticket row: discord_tickets.transcript.meta.followup = { sentAt, answer: 'up'|'down', answeredAt } or
//    { skipped: <why> }. The back office Ticket Transcripts tab shows the rate (satisfaction), from the transcripts action in dc_ops.
const db = require('./db');
const DC = require('./discord');

const STAFF_ROLE_KEYS = ['moderator', 'admin'];
const MEMBER_GAP = 10 * 60 * 1000;
const HOURLY_MAX = 30;
const MAX_AGE = 10 * 60 * 1000;
const FOLLOW_AFTER_HOURS = 24;
const FOLLOW_WINDOW_DAYS = 7;
const FOLLOW_PER_TICK = 10;
const KEY = 'discord.helpwatch';
const SNOW = /^\d{17,20}$/;
// Overridable in tests: the clock
const A = { now: () => Date.now() };
// In memory only: when each member was last answered, and when the last replies went out
const mem = { byMember: new Map(), hour: [] };
const resetMem = () => { mem.byMember.clear(); mem.hour.length = 0; };

// ---------- the question test and the match ----------
const START = /^(how|what|when|why|can|do|is)\b/i;
function isQuestion(text) {
  const t = String(text || '').trim(); if (t.length < 8 || t.length > 300) return false;
  return /\?\s*$/.test(t) || START.test(t);
}
const STOP = new Set('a an and are as at be can do does for from get how i if in is it me my of on or the to what when where which who why will with you your'.split(' '));
const keyWords = (q) => [...new Set(String(q || '').toLowerCase().replace(/[^\p{L}\p{N}$%\s-]/gu, ' ').split(/\s+/).filter((w) => w && !STOP.has(w)))];
// The article to answer with, or null. Strong means 2 or more meaningful words of the question are in the title.
async function match(q) {
  const key = keyWords(q); if (key.length < 2) return null;
  const list = await require('./dc_account')._t.faqMatches(q); const qq = String(q || '').trim().toLowerCase().replace(/\?+$/, '');
  for (const a of list) {
    const title = String(a.title || '').toLowerCase(); const hits = key.filter((w) => title.includes(w)).length;
    if ((hits >= 2 || title === qq) && /^https:\/\//.test(String(a.url || ''))) return a;
  }
  return null;
}
const replyText = (a) => `**${String(a.title).replace(/[*_~`|<>[\]\\]/g, '\\$&').slice(0, 150)}**\n${a.url}`;

// ---------- reading the channels ----------
const snowMs = (id) => Number((BigInt(id) >> 22n) + 1420070400000n);
const byId = (a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0);
const watched = (c) => ['help_watch', 'help_watch2'].map((k) => DC.chan(c, k)).filter((x, i, l) => x && l.indexOf(x) === i);
async function getCursors() { const r = await db.one('SELECT v FROM kv WHERE k=$1', [KEY]); return r && r.v && typeof r.v === 'object' ? r.v : {}; }
const putCursor = (ch, id) => db.q("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object($2::text, $3::text)) ON CONFLICT (k) DO UPDATE SET v = kv.v || jsonb_build_object($2::text, $3::text), updated_at=now()", [KEY, ch, id]);
// Holds the Moderator or Admin role in the server (read from Discord; someone no longer in the server holds neither)
async function staffRole(c, discordId) {
  const roles = STAFF_ROLE_KEYS.map((k) => DC.role(c, k)).filter(Boolean); if (!roles.length) return false;
  const m = await DC.call('GET', `/guilds/${c.guildId}/members/${discordId}`, { token: c.botToken }).catch((e) => { if (e instanceof DC.DiscordError && e.status === 404) return { roles: [], gone: true }; throw e; });
  const mine = new Set((m && m.roles) || []); return roles.some((r) => mine.has(r));
}
// Staff: the Moderator or Admin role in the server, or a FundedSky staff account linked to this Discord account
async function isStaff(c, authorId) {
  if (await staffRole(c, authorId)) return true;
  const u = await db.one("SELECT 1 FROM users WHERE discord_id=$1 AND role <> 'trader'", [String(authorId)]); return !!u;
}
const allowed = (authorId, now) => {
  mem.hour = mem.hour.filter((t) => now - t < 3600000); if (mem.hour.length >= HOURLY_MAX) return false;
  const last = mem.byMember.get(authorId); return !(last && now - last < MEMBER_GAP);
};
// Handles one message; true when a reply was sent
async function handle(c, ch, m, now) {
  if (!m || !SNOW.test(String(m.id)) || !m.author || !SNOW.test(String(m.author.id)) || m.author.bot || m.webhook_id) return false;
  if (m.type !== 0 && m.type !== 19) return false;
  if (now - snowMs(m.id) > MAX_AGE) return false;
  if (!isQuestion(m.content)) return false;
  if (!allowed(m.author.id, now)) return false;
  const a = await match(m.content); if (!a) return false;
  if (await isStaff(c, m.author.id)) return false;
  if (!(await DC.D.claim('dc:hlp:reply:' + m.id))) return false;
  try {
    await DC.send(ch, { content: `Here is an article that may answer that:\n${replyText(a)}`, message_reference: { message_id: m.id, fail_if_not_exists: false } });
  } catch (e) { if (DC.retryable(e)) await DC.D.release('dc:hlp:reply:' + m.id).catch(() => {}); DC.failed('Help Center answer', e); return false; }
  mem.byMember.set(m.author.id, now); mem.hour.push(now); require('./integrations').seen('discord', true); return true;
}
async function watch(c) {
  const chans = watched(c); if (!chans.length) return 0;
  const cur = await getCursors(); let n = 0;
  for (const ch of chans) {
    try {
      if (!cur[ch]) { const last = await DC.call('GET', `/channels/${ch}/messages?limit=1`, { token: c.botToken }); const id = Array.isArray(last) && last[0] && last[0].id; await putCursor(ch, SNOW.test(String(id)) ? id : '0'); continue; }
      let after = cur[ch];
      for (let page = 0; page < 3; page++) {
        const list = await DC.call('GET', `/channels/${ch}/messages?limit=100&after=${after}`, { token: c.botToken });
        const msgs = (Array.isArray(list) ? list : []).filter((x) => x && SNOW.test(String(x.id))).sort(byId); if (!msgs.length) break;
        for (const m of msgs) { if (await handle(c, ch, m, A.now())) n++; }
        after = msgs[msgs.length - 1].id; await putCursor(ch, after); if (msgs.length < 100) break;
      }
    } catch (e) { if (e instanceof DC.DiscordError) DC.failed('Help Center answer', e); else console.error('[discord] help watch', e.message); }
  }
  return n;
}
// An empty "0" cursor (the channel had no messages) reads from the start, which is the channel's whole (new) content
async function clock(c) { return watch(c); }

// ---------- ticket follow-up ----------
const followup = (thread) => ({ components: [{ type: 1, components: [
  { type: 2, style: 3, label: 'Yes', emoji: { name: '👍' }, custom_id: 'hlp:y:' + thread },
  { type: 2, style: 4, label: 'No', emoji: { name: '👎' }, custom_id: 'hlp:n:' + thread }] }] });
const setFollow = (thread, v, onlyUnset) => db.one("UPDATE discord_tickets SET transcript = COALESCE(transcript,'{}'::jsonb) || jsonb_build_object('meta', COALESCE(transcript->'meta','{}'::jsonb) || jsonb_build_object('followup', COALESCE(transcript->'meta'->'followup','{}'::jsonb) || $2::jsonb)) WHERE thread_id=$1" + (onlyUnset === 'answer' ? " AND transcript->'meta'->'followup'->>'answer' IS NULL AND transcript->'meta'->'followup'->>'sentAt' IS NOT NULL" : " AND transcript->'meta'->'followup' IS NULL") + ' RETURNING thread_id', [thread, JSON.stringify(v)]);
async function tick(c) {
  const D = DC; const alerts = require('./dc_alerts'); const AT = alerts._t;
  const since = (await D.since()).toISOString();
  const rows = await db.all(`SELECT thread_id, discord_id, name FROM discord_tickets WHERE status='closed' AND discord_id ~ '^\\d{17,20}$' AND transcript->'meta'->'followup' IS NULL
    AND closed_at <= now() - make_interval(hours => ${FOLLOW_AFTER_HOURS}) AND closed_at > now() - make_interval(days => ${FOLLOW_WINDOW_DAYS}) AND closed_at >= $1::timestamptz ORDER BY closed_at LIMIT 100`, [since]);
  let n = 0, tries = 0;
  for (const r of rows) {
    if (tries >= FOLLOW_PER_TICK) break;
    const u = await db.one(`SELECT u.id, u.tid, u.discord_id, u.settings, u.status, u.role, u.discord_left_at, (${D.REAL_USER}) AS real FROM users u WHERE u.discord_id=$1`, [r.discord_id]);
    if (u && (!u.real || u.role !== 'trader' || u.status === 'banned' || u.discord_left_at)) { await setFollow(r.thread_id, { skipped: 'account' }, 'new'); continue; }
    if (u && !AT.wants(u.settings, 'followup')) { await setFollow(r.thread_id, { skipped: 'off' }, 'new'); continue; }
    if (u && AT.blockedUntil(u.settings, new Date(A.now()))) { await setFollow(r.thread_id, { skipped: 'blocked' }, 'new'); continue; }
    // A Moderator or Admin who opened a ticket is not asked. Discord not answering: try again next run.
    let staff; try { staff = !!(c && /^\d{17,20}$/.test(String(c.guildId || '')) && (await staffRole(c, r.discord_id))); } catch (e) { DC.failed('Ticket follow-up', e); break; }
    if (staff) { await setFollow(r.thread_id, { skipped: 'staff' }, 'new'); continue; }
    const msg = D.embed({ title: 'Did This Solve It?', description: `Your support ticket${r.name ? ` “${String(r.name).replace(/[*_~`|<>[\]\\]/g, '\\$&').slice(0, 80)}”` : ''} was closed yesterday. Let us know if we got it sorted.`, footer: { text: 'Turn this message off in Settings › Profile › Discord Alerts.' } });
    if (tries++) await D.D.sleep(1000);
    const target = u || { id: null, discord_id: r.discord_id, settings: {} };
    const res = await AT.deliver(target, ['dc:hlp:fu:' + r.thread_id], msg, 'ticketfollowup', followup(r.thread_id));
    if (res === 'sent') { await setFollow(r.thread_id, { sentAt: new Date(A.now()).toISOString() }, 'new'); n++; }
    else if (res === 'blocked') await setFollow(r.thread_id, { skipped: 'blocked' }, 'new');
    else if (res === 'dup') await setFollow(r.thread_id, { skipped: 'claimed' }, 'new');
    else if (res === 'failed') break;
  }
  return n;
}
// The Yes and No buttons. Only the person who opened the ticket counts, and only the first answer.
async function answerButton(ctx) {
  const m = /^([yn]):(\d{17,20})$/.exec(String(ctx.args || '')); const uid = String((ctx.it && ctx.it.user && ctx.it.user.id) || ctx.uid || '');
  const done = (text) => ({ now: { type: 7, data: { embeds: [DC.embed({ title: 'Did This Solve It?', description: text })], components: [] } } });
  if (!m) return { now: DC.reply('That button is out of date.') };
  const row = await db.one('SELECT discord_id FROM discord_tickets WHERE thread_id=$1', [m[2]]);
  if (!row || !uid || row.discord_id !== uid) return { now: DC.reply('Only the person who opened the ticket can answer.') };
  const up = m[1] === 'y';
  const set = await setFollow(m[2], { answer: up ? 'up' : 'down', answeredAt: new Date(A.now()).toISOString() }, 'answer');
  if (!set) return done('Thanks, we already have your answer.');
  return done(up ? 'Thanks for letting us know. Glad it is sorted.' : 'Sorry about that. You can open a new ticket from the support channel in the server and we will pick it up.');
}

// ---------- the rate ----------
async function satisfaction() {
  const r = await db.one(`SELECT count(*) FILTER (WHERE transcript->'meta'->'followup'->>'sentAt' IS NOT NULL)::int sent, count(*) FILTER (WHERE transcript->'meta'->'followup'->>'answer'='up')::int up, count(*) FILTER (WHERE transcript->'meta'->'followup'->>'answer'='down')::int down FROM discord_tickets WHERE status='closed'`);
  const answered = r.up + r.down; return { sent: r.sent, answered, up: r.up, down: r.down, rate: answered ? Math.round((r.up / answered) * 100) : null };
}

module.exports = {
  clock, tick,
  components: { 'hlp:': answerButton },
  // The follow-up DM's Yes and No buttons come from a DM (no server, no member): discord.js takes them only because they are listed here
  dm: ['hlp:'],
  satisfaction,
  // Tests only
  _t: { isQuestion, keyWords, match, handle, watch, A, mem, resetMem, allowed, isStaff, staffRole, followup, answerButton, snowMs, MAX_AGE, MEMBER_GAP, HOURLY_MAX, KEY }
};
