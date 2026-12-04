// Discord bot plugin (dc_live): Live sessions (table live_sessions). Built in lane dc-ops; the plugin interface is at the top of server/discord.js.
//
// Staff (admin and support) create a session in the back office. That makes a Discord scheduled event in the live channel (a Stage
// channel: entity_type 1; a Voice channel: 2, whichever is picked in Settings) and posts an announcement there with a Notify Me button
// (custom_id live:ping) that toggles the opt-in Live Ping role. Edit changes the event and the post; Cancel deletes the event and
// marks the post cancelled. Status: scheduled, then live at the start, then done at the end (3 hours after the start when no end is set).
// Reminders (the clock): @Live Ping 24 hours and 15 minutes before the start, each claimed once (postOnce, keyed by session and start
// time, so a moved session reminds again). A reminder only goes out for a window that opened after the time was last set, so a session
// made 2 hours ahead gets no "24 hours" reminder. Only the live_ping role can be mentioned in them. Times are <t:> stamps.
// Times in the back office: ISO with a zone (Z or +hh:mm), or 'YYYY-MM-DD HH:MM' which is Eastern Time.
// The bot needs Create Events (or Manage Events) to make, change and delete events; a refusal comes back to the admin in words.
// forget: personal data deleted takes Live Ping off that member.
const db = require('./db');
const { clean, bad } = require('./util');
const DC = () => require('./discord');

const HOUR = 3600000, MIN = 60000;
const DEFAULT_LEN = 3 * HOUR;
// Moment an ET wall clock happens
function etInstant(day, hm) {
  const [y, mo, d] = day.split('-').map(Number); const want = Date.UTC(y, mo - 1, d, Number(hm.slice(0, 2)), Number(hm.slice(3)));
  let g = want;
  for (let i = 0; i < 2; i++) { const p = DC().etParts(new Date(g)); const [py, pm, pd] = p.day.split('-').map(Number); g -= Date.UTC(py, pm - 1, pd, p.hour, p.min) - want; }
  return new Date(g);
}
// An admin's time: ISO with a zone, or ET wall clock. Returns a Date or null.
function parseWhen(v) {
  const s = String(v == null ? '' : v).trim(); if (!s) return null;
  // The date and time must be real: 2026-02-30 and 25:00 are refused, not rolled over
  const real = (day, hm) => { const [y, mo, d] = day.split('-').map(Number); const t = new Date(Date.UTC(y, mo - 1, d)); if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return false; return !hm || (Number(hm.slice(0, 2)) < 24 && Number(hm.slice(3, 5)) < 60); };
  let m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(s);
  if (m) { if (!real(m[1], m[2]) || (m[3] && Number(m[3]) > 59)) return null; const d = etInstant(m[1], m[2]); return isNaN(d) ? null : d; }
  m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})[\d:.]*(Z|[+-]\d{2}:?\d{2})$/.exec(s);
  if (m) { if (!real(m[1], m[2])) return null; const d = new Date(s); return isNaN(d) ? null : d; }
  return null;
}
const X = { now: () => new Date() };
const urlOf = (c, s) => (s.event_id ? `https://discord.com/events/${c.guildId}/${s.event_id}` : '');

// ---------- Discord calls ----------
// A Discord refusal turned into words for the admin
function wrap(e, what, perm) {
  const D = DC();
  if (e instanceof D.DiscordError) {
    if (e.status === 403 || e.code === 50013 || e.code === 50001) bad(`Discord refused to ${what}. ${perm} Give the bot's role that permission in Server Settings › Roles (or re-invite the bot with the link in docs/integrations/discord.md), then try again.`, 502);
    bad(`Discord did not ${what}: ${e.message}.`, 502);
  }
  throw e;
}
const EVENT_PERM = 'The bot needs the Create Events (or Manage Events) permission, plus View Channel and Connect on the live channel.';
const POST_PERM = 'The bot needs View Channel and Send Messages in the live channel.';
function eventBody(s, entity, ch) {
  const desc = [s.host ? 'Host: ' + s.host : '', s.description].filter(Boolean).join('\n\n').slice(0, 1000);
  const b = { name: s.title.slice(0, 100), description: desc, scheduled_start_time: new Date(s.starts_at).toISOString(), privacy_level: 2, entity_type: entity, channel_id: ch };
  if (s.ends_at) b.scheduled_end_time = new Date(s.ends_at).toISOString();
  return b;
}
const stamps = (d) => `${DC().tstamp(d, 'F')} (${DC().tstamp(d, 'R')})`;
// The announcement post. state: scheduled or live (with Notify Me), cancelled or done (button removed)
function postBody(c, s, state) {
  const D = DC(); const url = urlOf(c, s); const fields = [{ name: s.status === 'cancelled' || state === 'cancelled' ? 'Was Scheduled For' : 'Starts', value: stamps(s.starts_at) }];
  if (s.ends_at) fields.push({ name: 'Ends', value: D.tstamp(s.ends_at, 't') });
  if (s.host) fields.push({ name: 'Host', value: s.host });
  if (url && state !== 'cancelled') fields.push({ name: 'Event', value: url });
  const title = state === 'cancelled' ? 'Cancelled: ' + s.title : state === 'done' ? 'Ended: ' + s.title : s.title;
  const body = { embeds: [D.embed({ title, description: s.description || (state === 'cancelled' ? 'This live session has been cancelled.' : 'Join us live in the Live Trading Room.'), fields })] };
  body.components = state === 'cancelled' || state === 'done' ? [] : [{ type: 1, components: [{ type: 2, style: 2, label: 'Notify Me', custom_id: 'live:ping' }] }];
  return body;
}
const editPost = (c, s, state) => DC().call('PATCH', `/channels/${s.channel_id}/messages/${(s.meta || {}).message_id}`, { token: c.botToken, json: Object.assign(postBody(c, s, state), { allowed_mentions: { parse: [] } }) });

// ---------- admin actions ----------
const out = (c, s) => ({ id: s.id, title: s.title, description: s.description, host: s.host, startsAt: s.starts_at, endsAt: s.ends_at, status: s.status, eventId: s.event_id || '', channelId: s.channel_id || '', url: urlOf(c || {}, s), type: (s.meta || {}).entity === 2 ? 'voice' : 'stage', createdAt: s.created_at, cancelledAt: s.cancelled_at });
const SEL = 'id, title, description, host, starts_at, ends_at, channel_id, event_id, status, meta, created_at, cancelled_at';
async function setup() {
  const D = DC(); const c = await D.bot(); if (!c) bad('Discord is not set up yet. Save the Bot Token and Server ID in Settings › Integrations › Discord.', 409);
  const ch = D.chan(c, 'live'); if (!ch) bad('Pick the Live Trading Room channel in Settings › Integrations › Discord first.', 409);
  return { D, c, ch };
}
// Input fields: for create all are checked; for edit only those present
function readFields(b, base) {
  const f = {}; const has = (k) => b[k] !== undefined;
  if (!base || has('title')) { f.title = clean(b.title, 100); if (f.title.length < 3) bad('Give the session a title (3 to 100 characters).'); }
  if (!base || has('description')) f.description = clean(b.description, 1000);
  if (!base || has('host')) f.host = clean(b.host, 80);
  if (!base || has('startsAt')) { f.starts_at = parseWhen(b.startsAt); if (!f.starts_at) bad('Enter the start as YYYY-MM-DD HH:MM (Eastern Time) or a full ISO time.'); }
  if (!base || has('endsAt')) { const raw = b.endsAt; if (raw === '' || raw == null) f.ends_at = null; else { f.ends_at = parseWhen(raw); if (!f.ends_at) bad('Enter the end as YYYY-MM-DD HH:MM (Eastern Time) or a full ISO time.'); } }
  return f;
}
function checkTimes(start, end, mustBeFuture) {
  const now = X.now().getTime();
  if (mustBeFuture && start.getTime() < now + MIN) bad('The start must be in the future.');
  if (start.getTime() > now + 365 * 864e5) bad('The start must be within the next year.');
  if (end && end.getTime() <= start.getTime()) bad('The end must be after the start.');
  if (end && end.getTime() - start.getTime() > 24 * HOUR) bad('A session can last at most 24 hours.');
}
const adminActions = {
  list: { roles: ['support'], method: 'GET', readOnly: true, run: async (u, q) => {
    const c = await DC().conf(); const st = String((q && q.status) || '');
    const ok = ['scheduled', 'live', 'done', 'cancelled'].includes(st);
    const rows = await db.all(`SELECT ${SEL} FROM live_sessions ${ok ? 'WHERE status=$1' : ''} ORDER BY starts_at DESC LIMIT 100`, ok ? [st] : []);
    return { sessions: rows.map((s) => out(c, s)) };
  } },
  create: { roles: ['support'], method: 'POST', run: async (u, b) => {
    const f = readFields(b || {}, false); checkTimes(f.starts_at, f.ends_at, true);
    const { D, c, ch } = await setup();
    let info; try { info = await D.call('GET', `/channels/${ch}`, { token: c.botToken }); } catch (e) { wrap(e, 'read the live channel', 'The bot needs View Channel on it.'); }
    const entity = info && info.type === 13 ? 1 : info && info.type === 2 ? 2 : 0; if (!entity) bad('The Live Trading Room channel must be a Stage or Voice channel.', 409);
    let ev; try { ev = await D.call('POST', `/guilds/${c.guildId}/scheduled-events`, { token: c.botToken, json: eventBody(f, entity, ch), reason: 'FundedSky live session' }); } catch (e) { wrap(e, 'create the event', EVENT_PERM); }
    const s = Object.assign({}, f, { channel_id: ch, event_id: ev.id, status: 'scheduled', meta: { entity } });
    let msg; try { msg = await D.send(ch, postBody(c, s, 'scheduled')); } catch (e) { await D.call('DELETE', `/guilds/${c.guildId}/scheduled-events/${ev.id}`, { token: c.botToken }).catch(() => {}); wrap(e, 'post the announcement', POST_PERM); }
    let row; try { row = await db.one(`INSERT INTO live_sessions(title, description, host, starts_at, ends_at, channel_id, event_id, created_by, meta) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${SEL}`,
      [f.title, f.description, f.host, f.starts_at, f.ends_at, ch, ev.id, u.id, JSON.stringify({ entity, message_id: msg && msg.id, timeSetAt: X.now().toISOString() })]); }
    catch (e) { await D.call('DELETE', `/guilds/${c.guildId}/scheduled-events/${ev.id}`, { token: c.botToken }).catch(() => {}); if (msg && msg.id) await D.call('DELETE', `/channels/${ch}/messages/${msg.id}`, { token: c.botToken }).catch(() => {}); throw e; }
    await require('./core').audit(u.id, 'discord.live.create', String(row.id), { title: f.title, startsAt: f.starts_at, event: ev.id });
    return { ok: true, session: out(c, row) };
  } },
  edit: { roles: ['support'], method: 'POST', run: async (u, b) => {
    b = b || {}; const id = Number(b.id); if (!Number.isInteger(id) || id < 1) bad('Pick a session.');
    const s = await db.one(`SELECT ${SEL} FROM live_sessions WHERE id=$1`, [id]); if (!s) bad('No such session.', 404);
    if (!['scheduled', 'live'].includes(s.status)) bad(`A ${s.status} session cannot be edited.`, 409);
    const f = readFields(b, true); const n = Object.assign({}, { title: s.title, description: s.description, host: s.host, starts_at: s.starts_at, ends_at: s.ends_at }, f);
    const moved = f.starts_at && new Date(f.starts_at).getTime() !== new Date(s.starts_at).getTime();
    if (moved && s.status === 'live') bad('A live session cannot be moved. Change the end or the text instead.', 409);
    checkTimes(new Date(n.starts_at), n.ends_at ? new Date(n.ends_at) : null, moved);
    const { D, c } = await setup(); const meta = Object.assign({}, s.meta);
    if (s.event_id) { const body = eventBody(n, meta.entity || 1, s.channel_id); if (s.status === 'live') delete body.scheduled_start_time; try { await D.call('PATCH', `/guilds/${c.guildId}/scheduled-events/${s.event_id}`, { token: c.botToken, json: body, reason: 'FundedSky live session edited' }); } catch (e) { wrap(e, 'update the event', EVENT_PERM); } }
    if (moved) meta.timeSetAt = X.now().toISOString();
    const row = await db.one(`UPDATE live_sessions SET title=$2, description=$3, host=$4, starts_at=$5, ends_at=$6, meta=$7, updated_at=now() WHERE id=$1 RETURNING ${SEL}`, [id, n.title, n.description, n.host, n.starts_at, n.ends_at, JSON.stringify(meta)]);
    let post = true; if (meta.message_id) { try { await editPost(c, row, 'scheduled'); } catch (e) { post = false; D.failed('Edit live post', e); } }
    await require('./core').audit(u.id, 'discord.live.edit', String(id), { changed: Object.keys(f) });
    return { ok: true, session: out(c, row), postUpdated: post };
  } },
  cancel: { roles: ['support'], method: 'POST', run: async (u, b) => {
    const id = Number((b || {}).id); if (!Number.isInteger(id) || id < 1) bad('Pick a session.');
    const s = await db.one(`SELECT ${SEL} FROM live_sessions WHERE id=$1`, [id]); if (!s) bad('No such session.', 404);
    if (!['scheduled', 'live'].includes(s.status)) bad(`A ${s.status} session cannot be cancelled.`, 409);
    const { D, c } = await setup();
    if (s.event_id) { try { await D.call('DELETE', `/guilds/${c.guildId}/scheduled-events/${s.event_id}`, { token: c.botToken, reason: 'FundedSky live session cancelled' }); } catch (e) { if (!(e instanceof D.DiscordError && e.status === 404)) wrap(e, 'delete the event', EVENT_PERM); } }
    const row = await db.one(`UPDATE live_sessions SET status='cancelled', cancelled_at=now(), updated_at=now() WHERE id=$1 AND status IN ('scheduled','live') RETURNING ${SEL}`, [id]); if (!row) bad('That session just changed. Reload and try again.', 409);
    let post = true; if ((s.meta || {}).message_id) { try { await editPost(c, row, 'cancelled'); } catch (e) { post = false; D.failed('Edit live post', e); } }
    await require('./core').audit(u.id, 'discord.live.cancel', String(id), { title: s.title });
    return { ok: true, session: out(c, row), postUpdated: post };
  } }
};

// ---------- Notify Me button ----------
async function pingToggle(ctx) {
  const D = DC(); const c = ctx.c; const rid = D.role(c, 'live_ping'); const uid = ctx.uid;
  if (!rid) return { now: D.reply('Live Ping is not set up yet. Ask a moderator.') };
  const has = (ctx.roles || []).includes(rid);
  return ctx.deferred(async () => {
    await D.call(has ? 'DELETE' : 'PUT', `/guilds/${c.guildId}/members/${uid}/roles/${rid}`, { token: c.botToken, reason: has ? 'Live Ping off' : 'Live Ping on', first: true });
    return has ? "Live Ping is off. You won't be pinged before live sessions. Tap Notify Me again to turn it back on." : "Live Ping is on. You'll get a ping 24 hours and 15 minutes before each live session. Tap Notify Me again to turn it off.";
  }, 'Live Ping');
}

// ---------- clock: reminders and status ----------
const WINDOWS = [['r24', 24 * HOUR, 30 * MIN, 'in 24 hours', 'Live In 24 Hours'], ['r15', 15 * MIN, 10 * MIN, 'in 15 minutes', 'Live In 15 Minutes']];
// A finished session's Discord event: marked completed, or deleted when Discord will not complete it (never started there)
async function endEvent(c, s) {
  const D = DC(); if (!s.event_id) return; const p = `/guilds/${c.guildId}/scheduled-events/${s.event_id}`;
  try { await D.call('PATCH', p, { token: c.botToken, json: { status: 3 } }); } catch (e) { try { await D.call('DELETE', p, { token: c.botToken }); } catch (e2) { if (!(e2 instanceof D.DiscordError && e2.status === 404)) D.failed('End live event', e2); } }
}
async function clock(c, at) {
  const D = DC(); const now = at.now.getTime(); let n = 0; const rid = D.role(c, 'live_ping'); const ch = D.chan(c, 'live');
  for (const s of await db.all(`SELECT ${SEL} FROM live_sessions WHERE status IN ('scheduled','live') ORDER BY starts_at`)) {
    const start = new Date(s.starts_at).getTime(); const end = s.ends_at ? new Date(s.ends_at).getTime() : start + DEFAULT_LEN;
    if (now >= end) { const r = await db.one("UPDATE live_sessions SET status='done', updated_at=now() WHERE id=$1 AND status IN ('scheduled','live') RETURNING " + SEL, [s.id]); if (r) { n++; endEvent(c, r).catch(() => {}); if ((s.meta || {}).message_id) editPost(c, r, 'done').catch((e) => D.failed('Edit live post', e)); } continue; }
    if (s.status === 'scheduled' && now >= start) { await db.q("UPDATE live_sessions SET status='live', updated_at=now() WHERE id=$1 AND status='scheduled'", [s.id]); n++; }
    const rch = s.channel_id || ch; if (now >= start || !rch) continue;
    const setAt = (s.meta || {}).timeSetAt ? new Date(s.meta.timeSetAt).getTime() : new Date(s.created_at).getTime();
    for (const [k, before, catchUp, when, title] of WINDOWS) {
      const open = start - before; if (now < open || now >= Math.min(open + catchUp, start) || setAt >= open) continue;
      const r = await D.postOnce(`dc:live:${k}:${s.id}:${Math.floor(start / 1000)}`, 'Live reminder', () => D.send(rch, { content: `${rid ? `<@&${rid}> ` : ''}**${s.title}** is live ${when}.`, embeds: [D.embed({ title, description: `${s.description ? s.description + '\n\n' : ''}Starts ${stamps(s.starts_at)}.${s.host ? '\nHost: ' + s.host : ''}${s.event_id ? '\n' + urlOf(c, s) : ''}` })] }, null, [], rid ? [rid] : []));
      if (r === 'posted') n++;
    }
  }
  return n;
}

// Personal data deleted: Live Ping comes off that member (nothing about them is stored here)
async function forget(uid, discordId) {
  const D = DC(); if (!discordId) return; const c = await D.bot(); if (!c) return; const rid = D.role(c, 'live_ping'); if (!rid) return;
  try { await D.call('DELETE', `/guilds/${c.guildId}/members/${discordId}/roles/${rid}`, { token: c.botToken, reason: 'Personal data deleted' }); } catch (e) { if (e.status !== 404) throw e; }
}

module.exports = { components: { 'live:ping': pingToggle }, clock, forget, adminActions, _t: { parseWhen, etInstant, eventBody, postBody, X, WINDOWS } };
