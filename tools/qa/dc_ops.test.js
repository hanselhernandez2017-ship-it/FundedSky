#!/usr/bin/env node
// Tests for server/dc_live.js (live sessions) and server/dc_ops.js (ticket transcripts, status alerts), lane dc-ops.
// Discord is a local stand-in (DISCORD_API_BASE); nothing here reaches real Discord. Needs a lane database:
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_dc_ops node --test tools/qa/dc_ops.test.js
//
// Covers: event create, edit and cancel payloads (Stage and Voice), the missing-permission message, reminder windows and mentions,
// the Notify Me toggle, transcript paging, the 2,000 cap, retention, the empty-content intent note, who may close, status alerts
// (2 in a row, Resolved, no duplicates, Mod Log only for the rest) and admin roles.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname) && u.pathname !== '/fs'; } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) { console.log('dc_ops tests need DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane>: skipped'); process.exit(0); }

const G = '111111111111111111', LIVE = '400000000000000001', STATUS = '400000000000000002', MODLOG = '400000000000000003', SUPPORT = '400000000000000004';
const R_PING = '500000000000000001', R_MOD = '500000000000000002', R_EVIL = '500000000000000009';
const TH = (n) => '70000000000000' + String(1000 + n);
const C = { botToken: 'unit-test-token', guildId: G, appId: '999999999999999999', ch_live: LIVE, ch_status: STATUS, ch_mod_log: MODLOG, ch_support: SUPPORT, role_live_ping: R_PING, role_moderator: R_MOD };

// ----- the stand-in -----
const log = []; const S = { chType: 13, deny: null, msgs: [], n: 0 };
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
    let body = null; try { body = b ? JSON.parse(b) : null; } catch (e) { body = null; }
    const path = req.url.replace(/^\/api\/v10/, ''); log.push({ method: req.method, path, body });
    const send = (code, j) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(j)); };
    if (S.deny && S.deny.test(req.method + ' ' + path)) return S.code === 503 ? send(503, { message: 'down' }) : send(403, { code: 50013, message: 'Missing Permissions' });
    let m;
    if (req.method === 'GET' && (m = /^\/channels\/(\d+)$/.exec(path))) return send(200, { id: m[1], type: S.chType });
    if (req.method === 'GET' && (m = /^\/channels\/(\d+)\/messages\?limit=(\d+)&after=(\d+)/.exec(path))) { const after = BigInt(m[3]); const page = S.msgs.filter((x) => BigInt(x.id) > after).slice(0, Number(m[2])).reverse(); return send(200, page); }
    if (req.method === 'POST' && /\/scheduled-events$/.test(path)) return send(200, { id: '60000000000000' + (1000 + ++S.n) });
    if (req.method === 'POST' && /\/messages$/.test(path)) return send(200, { id: '80000000000000' + (1000 + ++S.n) });
    return send(200, {});
  });
});
let DC, P, L, dbm; const claims = new Set();
test.before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); process.env.DISCORD_API_BASE = 'http://127.0.0.1:' + srv.address().port + '/api/v10';
  dbm = require('../../server/db'); DC = require('../../server/discord'); P = require('../../server/dc_ops'); L = require('../../server/dc_live');
  require('../../server/integrations').seen = async () => {};
  const H = require('../../server/hooks'); const keep = H.stored; H.stored = async (k) => (k === 'discord' ? C : keep(k));
  require('../../server/integrations').cfg = async (k) => (k === 'discord' ? C : null);
  DC.D.claim = async (k) => (claims.has(k) ? false : (claims.add(k), true)); DC.D.release = async (k) => claims.delete(k);
  await dbm.q('DELETE FROM live_sessions'); await dbm.q("DELETE FROM discord_tickets WHERE thread_id LIKE '70000000000000%'"); await dbm.q("DELETE FROM kv WHERE k='discord.status'");
});
test.after(async () => { await dbm.q('DELETE FROM live_sessions'); await dbm.q("DELETE FROM discord_tickets WHERE thread_id LIKE '70000000000000%'"); await dbm.q("DELETE FROM kv WHERE k='discord.status'"); srv.close(); setTimeout(() => process.exit(0), 50).unref(); });
const reset = () => { log.length = 0; S.deny = null; S.code = 0; S.chType = 13; claims.clear(); };
const calls = (re) => log.filter((x) => re.test(x.method + ' ' + x.path));
const iso = (ms) => new Date(ms).toISOString();
const A = (n) => DC.action('admin', 'live', n);
const admin = { id: null, role: 'admin' };
const soon = (h) => Date.now() + h * 3600000;

test('plugins load, admin roles and methods', () => {
  assert.ok(DC.plugins().has('live') && DC.plugins().has('ops'));
  for (const n of ['create', 'edit', 'cancel']) { const a = A(n); assert.deepEqual(a.roles, ['support']); assert.equal(a.method, 'POST'); }
  const l = A('list'); assert.equal(l.method, 'GET'); assert.equal(l.readOnly, true); assert.deepEqual(l.roles, ['support']);
  for (const n of ['transcripts', 'transcript']) { const a = DC.action('admin', 'ops', n); assert.equal(a.method, 'GET'); assert.equal(a.readOnly, true); assert.deepEqual(a.roles, ['support']); }
  assert.ok(DC.plugins().get('ops').components['tk:close'] && DC.plugins().get('ops').commands.close);
  assert.ok(DC.plugins().get('live').components['live:ping']);
});

test('times: ET wall clock (winter and summer) and ISO', () => {
  assert.equal(L._t.parseWhen('2026-12-10 19:00').toISOString(), '2026-12-11T00:00:00.000Z');
  assert.equal(L._t.parseWhen('2027-07-01T09:30').toISOString(), '2027-07-01T13:30:00.000Z');
  assert.equal(L._t.parseWhen('2026-12-10T19:00:00-05:00').toISOString(), '2026-12-11T00:00:00.000Z');
  assert.equal(L._t.parseWhen('2026-12-10T19:00:00').toISOString(), '2026-12-11T00:00:00.000Z', 'no zone means ET');
  assert.equal(L._t.parseWhen('soon'), null);
});

test('create: Stage event, announcement with Notify Me, row stored', async () => {
  reset(); const start = soon(30);
  const r = await A('create').run(admin, { title: 'Live Trading Room', description: 'ES and NQ', host: 'Sam', startsAt: iso(start), endsAt: iso(start + 3600000) });
  const ev = calls(/^POST .*scheduled-events$/)[0].body;
  assert.equal(ev.entity_type, 1); assert.equal(ev.channel_id, LIVE); assert.equal(ev.privacy_level, 2); assert.equal(ev.name, 'Live Trading Room');
  assert.equal(ev.scheduled_start_time, iso(start)); assert.equal(ev.scheduled_end_time, iso(start + 3600000)); assert.match(ev.description, /Host: Sam/);
  const post = calls(/^POST \/channels\/400000000000000001\/messages/)[0].body;
  assert.equal(post.components[0].components[0].custom_id, 'live:ping'); assert.equal(post.components[0].components[0].label, 'Notify Me');
  assert.equal(post.embeds[0].color, 0x7CC4FF); assert.match(JSON.stringify(post.embeds[0].fields), /<t:\d+:F>/); assert.deepEqual(post.allowed_mentions, { parse: [], users: [], roles: [] });
  const row = await dbm.one('SELECT * FROM live_sessions WHERE id=$1', [r.session.id]);
  assert.equal(row.status, 'scheduled'); assert.ok(row.event_id); assert.ok(row.meta.message_id); assert.equal(row.meta.entity, 1);
});

test('create: Voice channel gives entity_type 2; other channel types and past times refused', async () => {
  reset(); S.chType = 2; const start = soon(30);
  await A('create').run(admin, { title: 'Voice Hangout', startsAt: iso(start) });
  assert.equal(calls(/^POST .*scheduled-events$/)[0].body.entity_type, 2);
  reset(); S.chType = 0;
  await assert.rejects(A('create').run(admin, { title: 'Nope Nope', startsAt: iso(start) }), /Stage or Voice/); assert.equal(calls(/scheduled-events/).length, 0);
  reset();
  await assert.rejects(A('create').run(admin, { title: 'Past Session', startsAt: iso(Date.now() - 3600000) }), /future/);
  await assert.rejects(A('create').run(admin, { title: 'Bad End', startsAt: iso(start), endsAt: iso(start - 1000) }), /after the start/);
  await assert.rejects(A('create').run(admin, { title: 'No', startsAt: iso(start) }), /title/);
  await assert.rejects(A('create').run(admin, { title: 'No Time', startsAt: 'tomorrow' }), /Enter the start/);
});

test('create: a missing Create Events permission is a clear error and nothing is stored', async () => {
  reset(); const before = (await dbm.one('SELECT count(*)::int n FROM live_sessions')).n; S.deny = /POST .*scheduled-events/;
  await assert.rejects(A('create').run(admin, { title: 'Needs Perm', startsAt: iso(soon(30)) }), (e) => e.status === 502 && /Create Events/.test(e.message) && /Manage Events/.test(e.message));
  assert.equal((await dbm.one('SELECT count(*)::int n FROM live_sessions')).n, before);
});

test('create: when the announcement fails the new event is deleted again', async () => {
  reset(); S.deny = /POST \/channels\/\d+\/messages/;
  await assert.rejects(A('create').run(admin, { title: 'Post Fails', startsAt: iso(soon(30)) }), /Send Messages/);
  assert.equal(calls(/^DELETE .*scheduled-events\//).length, 1);
});

test('edit and cancel: event and post updated', async () => {
  reset(); const start = soon(40); const r = await A('create').run(admin, { title: 'Edit Me', startsAt: iso(start) }); const id = r.session.id; const row0 = await dbm.one('SELECT * FROM live_sessions WHERE id=$1', [id]);
  log.length = 0; const nstart = start + 2 * 3600000;
  const e = await A('edit').run(admin, { id, title: 'Edited Title', startsAt: iso(nstart) });
  const pe = calls(/^PATCH .*scheduled-events\//)[0]; assert.ok(pe.path.endsWith('/' + row0.event_id)); assert.equal(pe.body.name, 'Edited Title'); assert.equal(pe.body.scheduled_start_time, iso(nstart));
  const pm = calls(/^PATCH \/channels\/400000000000000001\/messages\//)[0]; assert.ok(pm.path.endsWith('/' + row0.meta.message_id)); assert.equal(pm.body.embeds[0].title, 'Edited Title'); assert.equal(pm.body.components[0].components[0].custom_id, 'live:ping');
  assert.equal(e.postUpdated, true); const row1 = await dbm.one('SELECT * FROM live_sessions WHERE id=$1', [id]); assert.equal(new Date(row1.starts_at).getTime(), nstart); assert.ok(row1.meta.timeSetAt >= row0.meta.timeSetAt);
  await assert.rejects(A('edit').run(admin, { id, startsAt: iso(Date.now() - 1000) }), /future/);
  log.length = 0; const c = await A('cancel').run(admin, { id });
  assert.equal(calls(/^DELETE .*scheduled-events\//).length, 1); const cp = calls(/^PATCH \/channels\/\d+\/messages\//)[0].body;
  assert.match(cp.embeds[0].title, /^Cancelled: /); assert.deepEqual(cp.components, []); assert.equal(c.session.status, 'cancelled');
  assert.ok((await dbm.one('SELECT cancelled_at FROM live_sessions WHERE id=$1', [id])).cancelled_at);
  await assert.rejects(A('edit').run(admin, { id, title: 'Too Late' }), /cancelled/); await assert.rejects(A('cancel').run(admin, { id }), /cancelled/);
});

test('list: all sessions, newest start first, status filter', async () => {
  const all = await A('list').run(admin, {}); assert.ok(all.sessions.length >= 3);
  const cancelled = await A('list').run(admin, { status: 'cancelled' }); assert.ok(cancelled.sessions.length >= 1 && cancelled.sessions.every((s) => s.status === 'cancelled'));
});

// A session with a fixed start; times in the test are relative to NOW0
const NOW0 = new Date('2031-03-03T15:00:00Z').getTime();
const mk = async (startMin, setMin, extra = {}) => (await dbm.one("INSERT INTO live_sessions(title, host, starts_at, ends_at, channel_id, event_id, meta) VALUES($1,'Sam',$2,$3,$4,'60000000000' || lpad((random()*1e7)::int::text, 7, '0'),$5) RETURNING id", [extra.title || 'Reminder Test', iso(NOW0 + startMin * 60000), extra.end ? iso(NOW0 + extra.end * 60000) : null, LIVE, JSON.stringify({ entity: 1, message_id: '8000000000000001', timeSetAt: iso(NOW0 + setMin * 60000) })])).id;
const runClock = (min) => L.clock(C, DC.etParts(new Date(NOW0 + min * 60000)));
const pings = () => calls(/^POST \/channels\/400000000000000001\/messages/);

test('reminders: 24 hours and 15 minutes before, once each, only the Live Ping role', async () => {
  await dbm.q('DELETE FROM live_sessions'); reset(); const id = await mk(24 * 60 + 5, -2000);
  assert.equal(await runClock(0), 0, 'not yet'); assert.equal(pings().length, 0);
  assert.equal(await runClock(6), 1); let b = pings()[0].body;
  assert.match(b.content, new RegExp('^<@&' + R_PING + '> \\*\\*Reminder Test\\*\\* is live in 24 hours')); assert.deepEqual(b.allowed_mentions, { parse: [], users: [], roles: [R_PING] });
  assert.match(b.embeds[0].description, /<t:\d+:F>/); assert.equal(b.embeds[0].title, 'Live In 24 Hours');
  assert.equal(await runClock(8), 0, 'catch-up window does not repeat'); assert.equal(pings().length, 1);
  assert.equal(await runClock(60), 0, 'past the 30 minute catch-up'); reset();
  assert.equal(await runClock(24 * 60 + 5 - 15), 1); b = pings()[0].body; assert.match(b.content, /in 15 minutes/); assert.equal(b.embeds[0].title, 'Live In 15 Minutes'); assert.deepEqual(b.allowed_mentions.roles, [R_PING]);
  assert.equal(await runClock(24 * 60 + 5 - 12), 0, 'once'); assert.equal(await runClock(24 * 60 + 5 - 2), 0, 'too late for 15 minutes');
  await dbm.q('DELETE FROM live_sessions WHERE id=$1', [id]);
});

test('reminders: none for a window that opened before the time was set; a moved session reminds again', async () => {
  await dbm.q('DELETE FROM live_sessions'); reset();
  const a = await mk(120, 0); assert.equal(await runClock(0), 0, 'made 2 hours ahead: no 24 hour reminder'); assert.equal(pings().length, 0);
  assert.equal(await runClock(105), 1, '15 minute reminder still goes'); assert.match(pings()[0].body.content, /15 minutes/);
  await dbm.q("UPDATE live_sessions SET starts_at=$2, meta=jsonb_set(meta,'{timeSetAt}',to_jsonb($3::text)) WHERE id=$1", [a, iso(NOW0 + 400 * 60000), iso(NOW0 + 110 * 60000)]); reset();
  assert.equal(await runClock(385), 1, 'moved start has its own claim'); assert.equal(pings().length, 1);
  await dbm.q('DELETE FROM live_sessions');
});

test('reminders: no mention when the role is not set, nothing without a live channel', async () => {
  await dbm.q('DELETE FROM live_sessions'); reset(); await mk(10, -2000);
  const keep = C.role_live_ping; delete C.role_live_ping; await runClock(0); C.role_live_ping = keep;
  const b = pings()[0].body; assert.doesNotMatch(b.content, /<@&/); assert.deepEqual(b.allowed_mentions.roles, []);
  await dbm.q('DELETE FROM live_sessions');
});

test('status: scheduled, live, then done (3 hours after the start with no end), post loses its button', async () => {
  await dbm.q('DELETE FROM live_sessions'); reset(); const id = await mk(30, -5000);
  const st = async () => (await dbm.one('SELECT status FROM live_sessions WHERE id=$1', [id])).status;
  await runClock(0); assert.equal(await st(), 'scheduled'); await runClock(31); assert.equal(await st(), 'live');
  await runClock(30 + 179); assert.equal(await st(), 'live'); log.length = 0; await runClock(30 + 181); assert.equal(await st(), 'done');
  await new Promise((r) => setTimeout(r, 100)); const p = calls(/^PATCH \/channels\/\d+\/messages\//)[0]; assert.deepEqual(p.body.components, []); assert.match(p.body.embeds[0].title, /^Ended: /);
  const e = await mk(10, -5000, { end: 40 }); await runClock(41); assert.equal((await dbm.one('SELECT status FROM live_sessions WHERE id=$1', [e])).status, 'done');
  await dbm.q('DELETE FROM live_sessions');
});

const press = async (roles) => { const it = { type: 3, application_id: C.appId, token: 'tok', guild_id: G, channel_id: LIVE, member: { user: { id: '300000000000000001' }, roles }, data: { custom_id: 'live:ping' } }; const out = await DC.dispatch(C, it); if (out.later) await out.later(); await DC._idle(); return out; };
test('Notify Me toggles the Live Ping role', async () => {
  reset(); let o = await press([]); assert.equal(o.now.type, 5);
  let c = calls(/^PUT \/guilds\/\d+\/members\/300000000000000001\/roles\//); assert.equal(c.length, 1); assert.ok(c[0].path.endsWith('/' + R_PING));
  assert.match(calls(/^PATCH \/webhooks\//)[0].body.content, /Live Ping is on/);
  reset(); await press([R_PING, R_MOD]); c = calls(/^DELETE \/guilds\/\d+\/members\/300000000000000001\/roles\//); assert.equal(c.length, 1); assert.ok(c[0].path.endsWith('/' + R_PING)); assert.match(calls(/^PATCH \/webhooks\//)[0].body.content, /Live Ping is off/);
  reset(); const keep = C.role_live_ping; delete C.role_live_ping; o = await press([]); C.role_live_ping = keep; assert.equal(o.now.type, 4); assert.equal(calls(/roles/).length, 0);
});
test('forget takes Live Ping off the member', async () => {
  reset(); await L.forget(1, '300000000000000002'); const c = calls(/^DELETE \/guilds\/\d+\/members\/300000000000000002\/roles\//); assert.equal(c.length, 1); assert.ok(c[0].path.endsWith('/' + R_PING));
});

// ----- transcripts -----
const mkMsgs = (n, f) => { S.msgs = []; for (let i = 1; i <= n; i++) S.msgs.push(Object.assign({ id: String(900000000000000000n + BigInt(i)), timestamp: iso(NOW0 + i * 1000), content: 'message ' + i, author: { id: i % 2 ? '300000000000000001' : '300000000000000009', username: i % 2 ? 'trader' : 'mod', bot: false }, attachments: [], embeds: [{ x: 1 }], pinned: false }, f ? f(i) : {})); };
const openTicket = async (n, opener = '300000000000000001') => { const th = TH(n); await dbm.q("INSERT INTO discord_tickets(thread_id, channel_id, discord_id, name) VALUES($1,$2,$3,'Ticket Test') ON CONFLICT (thread_id) DO UPDATE SET status='open', closed_at=NULL, transcript=NULL", [th, SUPPORT, opener]); return th; };
const closeBtn = async (th, uid, roles = [], perms) => { const it = { type: 3, application_id: C.appId, token: 'tok', guild_id: G, channel_id: th, member: { user: { id: uid }, roles, permissions: perms || '0' }, data: { custom_id: 'tk:close' } }; const out = await DC.dispatch(C, it); if (out.later) await out.later(); await DC._idle(); return out; };
const row = (th) => dbm.one('SELECT * FROM discord_tickets WHERE thread_id=$1', [th]);

test('close: pages oldest first, keeps only the listed fields, saves, notes, archives and locks', async () => {
  reset(); const th = await openTicket(1); mkMsgs(250, (i) => (i === 3 ? { attachments: [{ filename: 'shot.png', url: 'https://cdn/x', size: 5 }] } : {}));
  const o = await closeBtn(th, '300000000000000009', [R_MOD]); assert.equal(o.now.type, 5);
  assert.equal(calls(/^GET \/channels\/\d+\/messages/).length, 3, '100 + 100 + 50'); assert.match(calls(/^GET .*messages/)[0].path, /limit=100&after=0$/);
  const r = await row(th); assert.equal(r.status, 'closed'); assert.equal(r.msg_count, 250); assert.equal(r.truncated, false); assert.equal(r.closed_by, '300000000000000009'); assert.ok(r.closed_at);
  const m = r.transcript.messages; assert.equal(m.length, 250); assert.equal(m[0].content, 'message 1'); assert.equal(m[249].content, 'message 250');
  assert.deepEqual(Object.keys(m[0]).sort(), ['at', 'author_id', 'bot', 'content', 'files', 'username']); assert.deepEqual(m[2].files, ['shot.png']); assert.doesNotMatch(JSON.stringify(m), /cdn|embeds|pinned/);
  assert.deepEqual(r.transcript.meta, {});
  assert.match(calls(/^POST \/channels\/\d+\/messages$/).find((x) => x.path.includes(th)).body.content, /Ticket closed by <@300000000000000009>/);
  assert.deepEqual(calls(/^PATCH \/channels\/\d+$/)[0].body, { archived: true, locked: true });
  assert.match(calls(/^PATCH \/webhooks\//)[0].body.content, /Ticket closed/);
  const again = await closeBtn(th, '300000000000000009', [R_MOD]); assert.equal(again.now.type, 4); assert.match(again.now.data.content, /already closed/);
});

test('close: the cap is 2,000 and marks truncated', async () => {
  reset(); const th = await openTicket(2); mkMsgs(2100); await closeBtn(th, '300000000000000001');
  const r = await row(th); assert.equal(r.msg_count, 2000); assert.equal(r.truncated, true); assert.equal(r.transcript.messages[1999].content, 'message 2000'); assert.equal(calls(/^GET .*messages/).length, 21);
  reset(); const t3 = await openTicket(3); mkMsgs(2000); await closeBtn(t3, '300000000000000001'); const r3 = await row(t3); assert.equal(r3.msg_count, 2000); assert.equal(r3.truncated, false);
});

test('close: empty content for every message saves anyway, notes it, one Mod Log reminder', async () => {
  reset(); const t1 = await openTicket(4); mkMsgs(5, (i) => ({ content: '', author: { id: '300000000000000001', username: 'trader' } })); S.msgs[0].author = { id: '999999999999999999', username: 'FundedSky', bot: true }; S.msgs[0].content = 'thanks for reaching out';
  await closeBtn(t1, '300000000000000001'); const r = await row(t1); assert.equal(r.status, 'closed'); assert.equal(r.msg_count, 5); assert.match(r.transcript.meta.note, /Message Content intent/);
  const ml = () => calls(/^POST \/channels\/400000000000000003\/messages/).filter((x) => x.body.embeds && /Intent/.test(x.body.embeds[0].title)); assert.equal(ml().length, 1);
  const t2 = await openTicket(5); await closeBtn(t2, '300000000000000001'); assert.equal(ml().length, 1, 'one reminder a day');
  reset(); const t3 = await openTicket(6); mkMsgs(3); await closeBtn(t3, '300000000000000001'); assert.deepEqual((await row(t3)).transcript.meta, {}); assert.equal(ml().length, 0);
});

test('close: who may close', async () => {
  reset(); mkMsgs(3); const th = await openTicket(7, '300000000000000001');
  let o = await closeBtn(th, '300000000000000055', ['500000000000000077']); assert.equal(o.now.type, 4); assert.match(o.now.data.content, /Only a moderator/); assert.equal((await row(th)).status, 'open'); assert.equal(calls(/messages\?/).length, 0);
  o = await closeBtn(th, '300000000000000055', [R_EVIL], '8'); assert.equal(o.now.type, 5); assert.equal((await row(th)).status, 'closed');
  const t2 = await openTicket(8, '300000000000000001'); o = await closeBtn(t2, '300000000000000001'); assert.equal(o.now.type, 5); assert.equal((await row(t2)).status, 'closed');
  const t3 = await openTicket(9); await closeBtn(t3, '300000000000000055', [R_MOD]); assert.equal((await row(t3)).status, 'closed');
  const o4 = await closeBtn('700000000000009999', '300000000000000001', [R_MOD]); assert.match(o4.now.data.content, /inside a ticket/);
});

test('/close works the same inside a ticket thread; a read failure leaves it open', async () => {
  reset(); mkMsgs(4); const th = await openTicket(10); const cmd = (uid) => ({ type: 2, application_id: C.appId, token: 'tok', guild_id: G, channel_id: th, member: { user: { id: uid }, roles: [], permissions: '0' }, data: { name: 'close' } });
  let out = await DC.dispatch(C, cmd('300000000000000077')); assert.equal(out.now.data.content.startsWith('Only a moderator'), true);
  S.deny = /GET .*messages/; out = await DC.dispatch(C, cmd('300000000000000001')); await out.later(); await DC._idle(); assert.equal((await row(th)).status, 'open'); assert.match(calls(/^PATCH \/webhooks\//)[0].body.content, /left it open|left open/);
  reset(); out = await DC.dispatch(C, cmd('300000000000000001')); await out.later(); await DC._idle(); assert.equal((await row(th)).status, 'closed');
});

test('retention: transcripts closed over a year ago are deleted by the daily retention hook', async () => {
  await dbm.q("DELETE FROM discord_tickets WHERE thread_id LIKE '70000000000000%'");
  for (const [n, age] of [[20, '13 months'], [21, '11 months']]) await dbm.q("INSERT INTO discord_tickets(thread_id, channel_id, discord_id, status, closed_at, transcript) VALUES($1,$2,'300000000000000001','closed', now() - $3::interval, '{}')", [TH(n), SUPPORT, age]);
  await openTicket(22); await dbm.q("UPDATE discord_tickets SET opened_at = now() - interval '2 years' WHERE thread_id=$1", [TH(22)]);
  assert.equal(await P.retention(), 1); assert.equal(await row(TH(20)), null); assert.ok(await row(TH(21))); assert.ok(await row(TH(22)), 'an open ticket is never deleted');
});

test('admin: transcripts list and one', async () => {
  const ls = DC.action('admin', 'ops', 'transcripts'), one = DC.action('admin', 'ops', 'transcript');
  const th = await openTicket(30); mkMsgs(3, () => ({ content: '' })); await closeBtn(th, '300000000000000001');
  const l = await ls.run(admin, { status: 'closed' }); const t = l.tickets.find((x) => x.id === th); assert.ok(t); assert.equal(t.messages, 3); assert.match(t.note, /intent/); assert.equal(t.messages === undefined, false); assert.equal(JSON.stringify(l).includes('"content"'), false, 'the list carries no message text');
  const d = await one.run(admin, { id: th }); assert.equal(d.messages.length, 3); assert.equal(d.status, 'closed');
  await assert.rejects(one.run(admin, { id: 'abc' }), /Pick a ticket/); await assert.rejects(one.run(admin, { id: TH(99) }), /No such ticket/);
});

// ----- status alerts -----
const okRes = () => ({ checkout: '', trading: '', signin: '', other: [] });
const probeWith = (r) => { P._t.X.probe = async () => r; };
const posts = (ch) => calls(new RegExp('^POST /channels/' + ch + '/messages')).map((x) => x.body.embeds[0].title);
const tickMin = (i) => P._t.status(C, DC.etParts(new Date(NOW0 + i * 60000)));
test('status: 2 failed checks in a row post Investigating to Status and Mod Log, Resolved after, never twice', async () => {
  await dbm.q("DELETE FROM kv WHERE k='discord.status'"); reset();
  probeWith(Object.assign(okRes(), { checkout: 'Every connected payment processor is failing: Stripe.' }));
  await tickMin(1); assert.deepEqual(posts(STATUS), [], 'one failure is not enough'); assert.deepEqual(posts(MODLOG), []);
  await tickMin(2); assert.deepEqual(posts(STATUS), ['Investigating: Checkout']); assert.deepEqual(posts(MODLOG), ['Investigating: Checkout']);
  assert.match(calls(new RegExp('^POST /channels/' + MODLOG))[0].body.embeds[0].description, /Stripe/); assert.equal(calls(new RegExp('^POST /channels/' + STATUS))[0].body.embeds[0].color, 0x7CC4FF);
  await tickMin(3); await tickMin(4); assert.equal(posts(STATUS).length, 1, 'no duplicates while it lasts');
  probeWith(okRes()); await tickMin(5); assert.deepEqual(posts(STATUS), ['Investigating: Checkout', 'Resolved: Checkout']); assert.equal(posts(MODLOG).length, 2);
  await tickMin(6); assert.equal(posts(STATUS).length, 2, 'Resolved posts once');
});
test('status: a single blip never posts; a second incident posts again; each service on its own', async () => {
  await dbm.q("DELETE FROM kv WHERE k='discord.status'"); reset();
  probeWith(Object.assign(okRes(), { trading: 'The trade feed is failing.' })); await tickMin(10); probeWith(okRes()); await tickMin(11); probeWith(Object.assign(okRes(), { trading: 'x' })); await tickMin(12); assert.deepEqual(posts(STATUS), [], 'not in a row');
  await tickMin(13); assert.deepEqual(posts(STATUS), ['Investigating: Trading']); probeWith(okRes()); await tickMin(14);
  probeWith(Object.assign(okRes(), { signin: 's' })); await tickMin(15); await tickMin(16); assert.deepEqual(posts(STATUS), ['Investigating: Trading', 'Resolved: Trading', 'Investigating: Sign-In']);
  probeWith(Object.assign(okRes(), { trading: 't' })); await tickMin(17); await tickMin(18); assert.equal(posts(STATUS).filter((t) => t === 'Investigating: Trading').length, 2, 'a new incident posts again');
});
test('status: with no Status channel only the Mod Log hears', async () => {
  await dbm.q("DELETE FROM kv WHERE k='discord.status'"); reset(); probeWith(Object.assign(okRes(), { signin: 's' }));
  const keep = C.ch_status; delete C.ch_status; await tickMin(30); await tickMin(31); C.ch_status = keep; assert.deepEqual(posts(STATUS), []); assert.deepEqual(posts(MODLOG), ['Investigating: Sign-In']);
});
test('status: a post Discord could not take is tried again next minute', async () => {
  await dbm.q("DELETE FROM kv WHERE k='discord.status'"); reset(); probeWith(Object.assign(okRes(), { checkout: 'c' }));
  await tickMin(50); S.code = 503; DC.D.sleep = async () => {}; S.deny = /POST \/channels\/\d+\/messages/; await tickMin(51);
  assert.equal((await dbm.one("SELECT v FROM kv WHERE k='discord.status'")).v.checkout.open, null, 'still not open: nothing was posted');
  S.deny = null; S.code = 0; log.length = 0; await tickMin(52); assert.deepEqual(posts(STATUS), ['Investigating: Checkout']);
});
test('status: every other warning goes to the Mod Log only, once, and Cleared when it goes', async () => {
  await dbm.q("DELETE FROM kv WHERE k='discord.status'"); reset();
  probeWith(Object.assign(okRes(), { other: ['Resend is failing: 401.', 'SECRETS_KEY is missing.'] }));
  await tickMin(40); await tickMin(41); await tickMin(42);
  assert.deepEqual(posts(STATUS), []); assert.deepEqual(posts(MODLOG), ['Health Warning', 'Health Warning']);
  probeWith(Object.assign(okRes(), { other: ['SECRETS_KEY is missing.'] })); await tickMin(43); assert.deepEqual(posts(MODLOG), ['Health Warning', 'Health Warning', 'Health Warning Cleared']);
  probeWith(okRes()); await tickMin(44); assert.equal(posts(MODLOG).length, 4); assert.deepEqual(posts(STATUS), []);
  probeWith(okRes()); await dbm.q("DELETE FROM kv WHERE k='discord.status'");
});
test('status: the real probe: an unconfigured payment processor is a Setup Note, never a Checkout incident', async () => {
  const admin2 = require('../../server/admin'); const keep = admin2.healthWarnings;
  admin2.healthWarnings = () => ['No payment processor is connected and test payments are off, so checkout refuses every payment. Connect Stripe.', 'ALLOW_TEST_PAYMENTS is on in production: x'];
  try { const r = await P._t.probe({}); assert.equal(r.checkout, ''); assert.ok(r.other.some((w) => /^Setup: .*refuses every payment/.test(w.text))); assert.ok(r.other.some((w) => /ALLOW_TEST_PAYMENTS/.test(w.text)));
    await dbm.q("DELETE FROM kv WHERE k='discord.status'"); reset(); P._t.X.probe = P._t.probe; await tickMin(60); await tickMin(61); await tickMin(62);
    assert.deepEqual(posts(STATUS), [], 'nothing public'); assert.equal(posts(MODLOG).filter((t) => t === 'Setup Note').length, 1, 'one setup note, once'); assert.ok(!posts(MODLOG).some((t) => /Investigating/.test(t)));
  } finally { admin2.healthWarnings = keep; P._t.X.probe = async () => okRes(); }
});
test('status: errors count only since the previous check; one burst is not two failures', async () => {
  const st = {}; await dbm.q("DELETE FROM error_log WHERE path LIKE 'POST /api/auth/login'");
  let r = await P._t.probe(st); assert.equal(r.signin, '');
  for (let i = 0; i < 3; i++) await dbm.q("INSERT INTO error_log(path,msg) VALUES('POST /api/auth/login','x')");
  r = await P._t.probe(st); assert.match(r.signin, /3 or more/); r = await P._t.probe(st); assert.equal(r.signin, '', 'the same burst is not counted again');
  await dbm.q("DELETE FROM error_log WHERE path LIKE 'POST /api/auth/login'");
});
test('status: a failed feed.tick counts once; the same row seen again changes nothing; a new one counts', async () => {
  const sim = require('../../server/sim'); const keepM = sim.marketOpen; sim.marketOpen = () => true; await dbm.q("DELETE FROM jobs_log WHERE job='feed.tick'"); const st = {};
  try {
    await dbm.q("INSERT INTO jobs_log(job,ok,detail) VALUES('feed.tick',false,'x')"); let r = await P._t.probe(st); assert.match(r.trading, /failing/);
    r = await P._t.probe(st); assert.equal(r.trading, '=', 'same row: no new evidence');
    await dbm.q("INSERT INTO jobs_log(job,ok,detail) VALUES('feed.tick',false,'x')"); r = await P._t.probe(st); assert.match(r.trading, /failing/);
    await dbm.q("INSERT INTO jobs_log(job,ok,detail) VALUES('feed.tick',true,'1 trades')"); r = await P._t.probe(st); assert.equal(r.trading, '');
    await dbm.q("UPDATE jobs_log SET created_at = now() - interval '9 minutes' WHERE job='feed.tick'"); r = await P._t.probe(st); assert.match(r.trading, /not ticked/);
    await dbm.q("DELETE FROM jobs_log WHERE job='feed.tick'");
    await dbm.q("DELETE FROM kv WHERE k='discord.status'"); reset(); const seq = [{ trading: 'f' }, { trading: '=' }, { trading: '=' }]; let i = 0; P._t.X.probe = async () => Object.assign(okRes(), seq[i++]);
    await tickMin(70); await tickMin(71); await tickMin(72); assert.deepEqual(posts(STATUS), [], 'one failed row never makes an incident');
  } finally { sim.marketOpen = keepM; P._t.X.probe = async () => okRes(); }
});
test('status: Resolved is public only when Investigating was public; Mod Log items are keyed by id, not text', async () => {
  await dbm.q("DELETE FROM kv WHERE k='discord.status'"); reset(); const keep = C.ch_status; delete C.ch_status;
  probeWith(Object.assign(okRes(), { signin: 's' })); await tickMin(80); await tickMin(81); C.ch_status = keep; probeWith(okRes()); await tickMin(82);
  assert.deepEqual(posts(STATUS), [], 'nothing public'); assert.deepEqual(posts(MODLOG), ['Investigating: Sign-In', 'Resolved: Sign-In']);
  await dbm.q("DELETE FROM kv WHERE k='discord.status'"); reset();
  probeWith(Object.assign(okRes(), { other: [{ key: 'int:resend', text: 'Resend is failing. Open Settings.' }] })); await tickMin(90);
  probeWith(Object.assign(okRes(), { other: [{ key: 'int:resend', text: 'Resend is failing. Open Settings.' }] })); await tickMin(91); assert.equal(posts(MODLOG).length, 1);
  await dbm.q("DELETE FROM kv WHERE k='discord.status'"); probeWith(okRes());
});

// ----- review fixes -----
test('times: rolled-over dates and times are refused', () => {
  for (const bad of ['2026-02-30 10:00', '2026-12-10 25:00', '2026-12-10 12:60', '2026-13-01 10:00', '2026-02-30T10:00:00Z', '2026-12-10T24:00:00-05:00']) assert.equal(L._t.parseWhen(bad), null, bad);
  assert.ok(L._t.parseWhen('2028-02-29 10:00'));
});
test('create: if the row cannot be saved the event and the post are removed', async () => {
  reset(); const keep = dbm.one; dbm.one = async (sql, ...a) => { if (/^INSERT INTO live_sessions/.test(sql)) throw new Error('db down'); return keep.call(dbm, sql, ...a); };
  try { await assert.rejects(A('create').run(admin, { title: 'Db Fails', startsAt: iso(soon(30)) }), /db down/); } finally { dbm.one = keep; }
  assert.equal(calls(/^DELETE .*scheduled-events\//).length, 1); assert.equal(calls(/^DELETE \/channels\/\d+\/messages\//).length, 1);
});
test('done: the Discord event is completed, or deleted when Discord refuses; reminders use the stored channel', async () => {
  await dbm.q('DELETE FROM live_sessions'); reset(); const id = await mk(-200, -5000); await runClock(0); await DC._idle(); await new Promise((r) => setTimeout(r, 50));
  assert.equal(calls(/^PATCH .*scheduled-events\//)[0].body.status, 3);
  await dbm.q('DELETE FROM live_sessions'); reset(); await mk(-300, -5000); S.deny = /PATCH .*scheduled-events/; await runClock(0); await DC._idle(); await new Promise((r) => setTimeout(r, 50)); assert.equal(calls(/^DELETE .*scheduled-events\//).length, 1);
  await dbm.q('DELETE FROM live_sessions'); reset(); const other = '400000000000000077'; const r = await mk(10, -5000); await dbm.q('UPDATE live_sessions SET channel_id=$2 WHERE id=$1', [r, other]); await runClock(0);
  assert.equal(calls(/^POST \/channels\/400000000000000077\/messages/).length, 1); assert.equal(pings().length, 0);
  await dbm.q('DELETE FROM live_sessions');
});
test('close: NUL characters cannot block it; a second close while one runs is refused and the claim is given back on failure', async () => {
  reset(); mkMsgs(3, (i) => (i === 2 ? { content: 'a\u0000b' } : {})); const th = await openTicket(40); await closeBtn(th, '300000000000000001');
  const r = await row(th); assert.equal(r.status, 'closed'); assert.equal(r.transcript.messages[1].content, 'ab');
  reset(); const t2 = await openTicket(41); claims.add('dc:tkclosing:' + t2); let o = await closeBtn(t2, '300000000000000001'); assert.equal((await row(t2)).status, 'open'); assert.match(calls(/^PATCH \/webhooks\//)[0].body.content, /already being closed/);
  reset(); S.deny = /GET .*messages/; await closeBtn(t2, '300000000000000001'); assert.equal(claims.has('dc:tkclosing:' + t2), false, 'given back so it can be tried again'); assert.ok(calls(/^GET .*messages/).length >= 1);
});
test('close: an old ticket with no row gets its opener, and forget deletes transcripts the person wrote in', async () => {
  reset(); const th = TH(50); await dbm.q('DELETE FROM discord_tickets WHERE thread_id=$1', [th]); S.msgs = [];
  S.msgs.push({ id: '900000000000000001', timestamp: iso(NOW0), content: '<@300000000000000042> thanks for reaching out', author: { id: '999999999999999999', username: 'FundedSky', bot: true }, attachments: [] }, { id: '900000000000000002', timestamp: iso(NOW0), content: 'help', author: { id: '300000000000000042', username: 'asker' }, attachments: [] });
  const it = { type: 3, application_id: C.appId, token: 'tok', guild_id: G, channel_id: th, channel: { parent_id: SUPPORT, name: 'Ticket Old' }, member: { user: { id: '300000000000000009' }, roles: [R_MOD], permissions: '0' }, data: { custom_id: 'tk:close' } };
  const out = await DC.dispatch(C, it); await out.later(); await DC._idle(); const r = await row(th); assert.equal(r.status, 'closed'); assert.equal(r.discord_id, '300000000000000042');
  const th2 = TH(51); await dbm.q("INSERT INTO discord_tickets(thread_id, channel_id, discord_id, status, closed_at, transcript) VALUES($1,$2,'300000000000000100','closed',now(),$3)", [th2, SUPPORT, JSON.stringify({ messages: [{ author_id: '300000000000000042', content: 'x' }] })]);
  await P.forget(null, '300000000000000042'); assert.equal(await row(th), null); assert.equal(await row(th2), null);
  const th3 = TH(52); await dbm.q("INSERT INTO discord_tickets(thread_id, channel_id, discord_id, status) VALUES($1,$2,'300000000000000101','open')", [th3, SUPPORT]); await P.forget(null, '300000000000000042'); assert.ok(await row(th3));
});
test('forget after Unlink: transcripts written by Discord accounts linked before (pastIds) go too, with or without a current link', async () => {
  const mk = async (n, author) => { const th = TH(n); await dbm.q('DELETE FROM discord_tickets WHERE thread_id=$1', [th]); await dbm.q("INSERT INTO discord_tickets(thread_id, channel_id, discord_id, status, closed_at, transcript) VALUES($1,$2,'300000000000000100','closed',now(),$3)", [th, SUPPORT, JSON.stringify({ messages: [{ author_id: '300000000000000100', content: 'hi' }, { author_id: author, content: 'x' }] })]); return th; };
  const a = await mk(53, '300000000000000061'), b = await mk(54, '300000000000000062'), c = await mk(55, '300000000000000063'), keep = await mk(56, '300000000000000064');
  await P.forget(7, null, { pastIds: ['300000000000000061', 'nope'] }); assert.equal(await row(a), null); assert.ok(await row(b));
  await P.forget(7, '300000000000000063', { pastIds: ['300000000000000062'] }); assert.equal(await row(b), null); assert.equal(await row(c), null); assert.ok(await row(keep), 'someone else');
  await dbm.q('DELETE FROM discord_tickets WHERE thread_id=$1', [keep]);
});
test('admin: viewing one transcript is audited', async () => {
  const th = await openTicket(60); mkMsgs(2); await closeBtn(th, '300000000000000001'); await dbm.q("DELETE FROM audit WHERE action='discord.transcript.view'");
  await DC.action('admin', 'ops', 'transcript').run(admin, { id: th }); assert.equal((await dbm.one("SELECT count(*)::int n FROM audit WHERE action='discord.transcript.view' AND target=$1", [th])).n, 1);
});
