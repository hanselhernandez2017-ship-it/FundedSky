#!/usr/bin/env node
// Tests for server/dc_help.js (Help Center auto-answer, ticket follow-up), lane dc-help.
// Discord is a local stand-in (DISCORD_API_BASE); nothing here reaches real Discord. Needs a lane database:
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_dc_help node --test tools/qa/dc_help.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname) && u.pathname !== '/fs'; } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) { console.log('dc_help tests need DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane>: skipped'); process.exit(0); }

const G = '111111111111111111', CH1 = '400000000000000001', CH2 = '400000000000000002', R_MOD = '500000000000000002';
const C = { botToken: 'unit-test-token', guildId: G, appId: '999999999999999999', ch_help_watch: CH1, ch_help_watch2: CH2, role_moderator: R_MOD };
const U1 = '600000000000000001', U2 = '600000000000000002', U3 = '600000000000000003', MODU = '600000000000000009', BOT = '600000000000000008';
const EPOCH = 1420070400000n;
const sid = (ms, n = 0) => String(((BigInt(ms) - EPOCH) << 22n) + BigInt(n));
const TAG = 'dchelp' + Date.now().toString(36);
const THREADS = ['70000000000010' + '0001', '70000000000010' + '0002', '70000000000010' + '0003', '70000000000010' + '0004', '70000000000010' + '0005', '70000000000010' + '0006', '70000000000010' + '0007', '70000000000010' + '0008'];

const log = []; const S = { msgs: {}, members: {}, refuse: new Set() };
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
    let body = null; try { body = b ? JSON.parse(b) : null; } catch (e) { body = null; }
    const path = req.url.replace(/^\/api\/v10/, ''); log.push({ method: req.method, path, body });
    const send = (code, j) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(j)); };
    let m;
    if (req.method === 'GET' && (m = /^\/channels\/(\d+)\/messages\?limit=(\d+)(?:&after=(\d+))?/.exec(path))) {
      const all = (S.msgs[m[1]] || []).filter((x) => m[3] == null || BigInt(x.id) > BigInt(m[3])).sort((a, c) => (BigInt(a.id) < BigInt(c.id) ? 1 : -1));
      return send(200, all.slice(0, Number(m[2])));
    }
    if (req.method === 'GET' && (m = /^\/guilds\/\d+\/members\/(\d+)$/.exec(path))) return S.membersDown ? send(503, { message: 'down' }) : S.members[m[1]] ? send(200, S.members[m[1]]) : send(404, { code: 10007, message: 'Unknown Member' });
    if (req.method === 'POST' && path === '/users/@me/channels') return S.refuse.has(body.recipient_id) ? send(403, { code: 50007, message: 'Cannot send messages to this user' }) : send(200, { id: 'dm' + body.recipient_id });
    if (req.method === 'POST' && /\/messages$/.test(path)) return send(200, { id: '80000000000000' + (1000 + log.length) });
    return send(200, {});
  });
});
let DC, P, AL, dbm; const claims = new Set(); const now0 = Date.now();
const ARTICLES = [{ id: '1', title: 'How Payouts Work', description: 'When and how you get paid', text: 'payout schedule withdraw', url: 'https://help.fundedsky.com/en/articles/1-how-payouts-work' },
  { id: '2', title: 'Daily Loss Limit Explained', description: 'The daily loss rule', text: 'daily loss limit', url: 'https://help.fundedsky.com/en/articles/2-daily-loss' }];
test.before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); process.env.DISCORD_API_BASE = 'http://127.0.0.1:' + srv.address().port + '/api/v10';
  dbm = require('../../server/db'); DC = require('../../server/discord'); P = require('../../server/dc_help'); AL = require('../../server/dc_alerts');
  require('../../server/integrations').seen = async () => {};
  const H = require('../../server/hooks'); const keep = H.stored; H.stored = async (k) => (k === 'discord' ? C : keep(k));
  require('../../server/integrations').cfg = async (k) => (k === 'discord' ? C : null);
  DC.D.claim = async (k) => (claims.has(k) ? false : (claims.add(k), true)); DC.D.release = async (k) => claims.delete(k); DC.D.sleep = async () => {};
  const HC = require('../../server/helpcenter'); HC.load = async () => ({ articles: ARTICLES, collections: [] });
  HC.search = async (q) => { const w = q.split(/\s+/); return ARTICLES.filter((a) => w.every((x) => (a.title + ' ' + a.description + ' ' + a.text).toLowerCase().includes(x))).map((a) => a.id); };
  await dbm.q("DELETE FROM kv WHERE k='discord.helpwatch'"); await dbm.q("DELETE FROM discord_tickets WHERE thread_id LIKE '7000000000001%'");
  await dbm.q("INSERT INTO kv(k,v) VALUES('discord.since', to_jsonb($1::text)) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v", [new Date(now0 - 30 * 86400000).toISOString()]);
});
test.after(async () => { await dbm.q("DELETE FROM discord_tickets WHERE thread_id LIKE '7000000000001%'"); await dbm.q("DELETE FROM users WHERE tid LIKE $1", [TAG + '%']); await dbm.q("DELETE FROM kv WHERE k='discord.helpwatch'"); srv.close(); setTimeout(() => process.exit(0), 50).unref(); });
const reset = () => { log.length = 0; claims.clear(); P._t.resetMem(); S.refuse.clear(); };
const posts = () => log.filter((x) => x.method === 'POST' && /\/channels\/\d+\/messages$/.test(x.path) && !/^\/channels\/dm/.test(x.path));
const msg = (id, author, content, o = {}) => Object.assign({ id, type: 0, content, author: { id: author, bot: false } }, o);
const fresh = (n) => sid(Date.now() - 60000, n);

test('plugin loads; channel keys exist', () => {
  assert.ok(DC.plugins().has('help')); assert.ok(DC.plugins().get('help').components['hlp:']);
  const keys = require('../../server/integrations').DC_CHANNELS.map((x) => x[0]); assert.ok(keys.includes('help_watch') && keys.includes('help_watch2'));
});

test('question test', () => {
  const q = P._t.isQuestion;
  for (const t of ['How do I get my payout?', 'when is the next payout', 'Is the daily loss limit static', 'what happens on a breach', 'Can I trade news', 'Do you allow EAs', 'payouts take how long?']) assert.equal(q(t), true, t);
  for (const t of ['thanks!', 'I got paid today', 'ok', '', 'Whatever dude lol', 'x'.repeat(400) + '?']) assert.equal(q(t), false, t);
});

test('first run sets the cursor and never answers the backlog', async () => {
  reset(); S.msgs[CH1] = [msg(fresh(1), U1, 'How do payouts work?')]; S.msgs[CH2] = [];
  assert.equal(await P._t.watch(C), 0); assert.equal(posts().length, 0);
  const cur = (await dbm.one("SELECT v FROM kv WHERE k='discord.helpwatch'")).v; assert.equal(cur[CH1], S.msgs[CH1][0].id); assert.equal(cur[CH2], '0');
});

test('a strong match gets a plain reply that pings nobody; the database holds no message text', async () => {
  reset(); const id = fresh(2); S.msgs[CH1].push(msg(id, U1, 'How do payouts work?'));
  assert.equal(await P._t.watch(C), 1);
  const p = posts()[0]; assert.equal(p.path, `/channels/${CH1}/messages`);
  assert.match(p.body.content, /How Payouts Work/); assert.match(p.body.content, /articles\/1-how-payouts-work/);
  assert.deepEqual(p.body.message_reference, { message_id: id, fail_if_not_exists: false }); assert.deepEqual(p.body.allowed_mentions, { parse: [], users: [], roles: [] }); assert.ok(!p.body.allowed_mentions.replied_user && !/<@/.test(p.body.content), 'no ping');
  const dump = JSON.stringify(await dbm.all('SELECT k, v FROM kv WHERE k LIKE $1', ['discord.%'])) + JSON.stringify(await dbm.all("SELECT key FROM auto_sent WHERE key LIKE 'dc:hlp:%'"));
  assert.ok(!/payouts work/i.test(dump), 'no message text stored');
  reset(); assert.equal(await P._t.watch(C), 0, 'the cursor moved on: nothing read twice'); assert.equal(posts().length, 0);
});

test('no reply: weak match, not a question, bot, staff, old, wrong type', async () => {
  reset();
  S.msgs[CH1].push(msg(fresh(10), U1, 'How do I bake bread?'), msg(fresh(11), U1, 'payouts are great'), msg(fresh(12), BOT, 'How do payouts work?', { author: { id: BOT, bot: true } }),
    msg(fresh(13), MODU, 'How do payouts work?'), msg(sid(Date.now() - 11 * 60000, 14), U2, 'How do payouts work?'), msg(fresh(15), U3, 'How do payouts work?', { type: 7 }), msg(fresh(16), U3, 'How do payouts work?', { webhook_id: '1' }), msg(fresh(17), U1, 'What is life?'));
  S.members[MODU] = { roles: [R_MOD] }; S.members[U1] = { roles: [] }; S.members[U2] = { roles: [] }; S.members[U3] = { roles: [] };
  assert.equal(await P._t.watch(C), 0); assert.equal(posts().length, 0);
});

test('staff linked on FundedSky are skipped too', async () => {
  reset(); const st = '600000000000000077'; S.members[st] = { roles: [] };
  await dbm.q("INSERT INTO users(tid,email,pass_hash,role,discord_id) VALUES($1,$2,'x','support',$3)", [TAG + '-staff', TAG + '-staff@example.invalid', st]);
  S.msgs[CH1].push(msg(fresh(20), st, 'How do payouts work?')); assert.equal(await P._t.watch(C), 0); assert.equal(posts().length, 0);
});

test('limits: one reply per member per 10 minutes, 30 an hour', async () => {
  reset(); S.members[U1] = { roles: [] };
  S.msgs[CH1].push(msg(fresh(30), U1, 'How do payouts work?'), msg(fresh(31), U1, 'How do payouts work again?'));
  assert.equal(await P._t.watch(C), 1, 'second message from the same member is left');
  P._t.mem.byMember.clear(); for (let i = 0; i < 30; i++) P._t.mem.hour.push(Date.now() - 1000);
  S.msgs[CH1].push(msg(fresh(32), U2, 'How do payouts work?')); S.members[U2] = { roles: [] };
  assert.equal(await P._t.watch(C), 0, 'hourly cap'); P._t.mem.hour.length = 0;
  S.msgs[CH1].push(msg(fresh(33), U2, 'How do payouts work?')); assert.equal(await P._t.watch(C), 1);
});

test('a second watched channel is read on its own cursor', async () => {
  reset(); S.members[U3] = { roles: [] }; S.msgs[CH2].push(msg(fresh(40), U3, 'What is the daily loss limit?'));
  assert.equal(await P._t.watch(C), 1); assert.equal(posts()[0].path, `/channels/${CH2}/messages`); assert.match(posts()[0].body.content, /Daily Loss Limit Explained/);
});

// ----- ticket follow-up -----
const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();
const mkUser = async (n, o = {}) => (await dbm.one("INSERT INTO users(tid,email,pass_hash,first,role,status,settings,discord_id) VALUES($1,$2,'x','Test','trader',$3,$4,$5) RETURNING id, settings", [`${TAG}-${n}`, `${TAG}-${n}@example.invalid`, o.status || 'active', JSON.stringify(o.settings || {}), o.discord]));
const mkTicket = (thread, discord, closedHoursAgo) => dbm.q("INSERT INTO discord_tickets(thread_id, channel_id, discord_id, name, status, closed_at, transcript) VALUES($1,$2,$3,'Payout question','closed',$4,'{\"v\":1,\"messages\":[],\"meta\":{}}')", [thread, CH1, discord, hoursAgo(closedHoursAgo)]);
const follow = async (t) => (await dbm.one("SELECT transcript->'meta'->'followup' f FROM discord_tickets WHERE thread_id=$1", [t])).f;
const dms = () => log.filter((x) => x.method === 'POST' && /^\/channels\/dm/.test(x.path));

test('follow-up: after 24 hours only, one DM with Yes and No buttons, once', async () => {
  reset(); const d = '610000000000000001'; await mkUser('a', { discord: d });
  await mkTicket(THREADS[0], d, 23); await mkTicket(THREADS[1], d, 30);
  assert.equal(await P.tick(C), 1);
  const m = dms(); assert.equal(m.length, 1); assert.match(m[0].path, new RegExp('dm' + d)); assert.equal(m[0].body.embeds[0].title, 'Did This Solve It?');
  const b = m[0].body.components[0].components; assert.deepEqual(b.map((x) => x.custom_id), ['hlp:y:' + THREADS[1], 'hlp:n:' + THREADS[1]]); assert.deepEqual(b.map((x) => x.emoji.name), ['👍', '👎']);
  assert.ok((await follow(THREADS[1])).sentAt); assert.equal(await follow(THREADS[0]), null);
  log.length = 0; assert.equal(await P.tick(C), 0); assert.equal(dms().length, 0, 'never twice');
});

test('follow-up: opt-out, closed DMs back-off, banned, old tickets', async () => {
  reset(); const off = '610000000000000002', blk = '610000000000000003', ban = '610000000000000004';
  await mkUser('off', { discord: off, settings: { dcAlerts: { followup: false } } }); await mkUser('blk', { discord: blk }); await mkUser('ban', { discord: ban, status: 'banned' });
  await mkTicket(THREADS[2], off, 30); await mkTicket(THREADS[3], blk, 30); await mkTicket(THREADS[4], ban, 30); S.refuse.add(blk);
  await mkTicket('70000000000019' + '0001', off, 24 * 9); 
  assert.equal(await P.tick(C), 0);
  assert.equal((await follow(THREADS[2])).skipped, 'off'); assert.equal((await follow(THREADS[3])).skipped, 'blocked'); assert.equal((await follow(THREADS[4])).skipped, 'account');
  const u = await dbm.one("SELECT settings FROM users WHERE discord_id=$1", [blk]); assert.ok(u.settings.dcDmBlocked, 'the existing back-off is set');
  assert.equal(log.filter((x) => x.path === '/users/@me/channels').length, 1, 'only the refused attempt'); assert.equal(await follow('70000000000019' + '0001'), null, 'older than 7 days: never');
  await dbm.q("DELETE FROM discord_tickets WHERE thread_id='70000000000019' || '0001'");
});

test('follow-up: never to an opener with the Moderator or Admin role; Discord down waits for the next run', async () => {
  reset(); const R_ADM = '500000000000000003'; const CA = Object.assign({}, C, { role_admin: R_ADM });
  const mod = '610000000000000011', adm = '610000000000000012', plain = '610000000000000013';
  S.members[mod] = { roles: [R_MOD] }; S.members[adm] = { roles: [R_ADM] }; S.members[plain] = { roles: [] };
  // The moderator has a trader account; the admin and the plain member have none linked
  await mkUser('mod', { discord: mod });
  await mkTicket(THREADS[5], mod, 30); await mkTicket(THREADS[6], adm, 30); await mkTicket(THREADS[7], plain, 30);
  assert.equal(await P.tick(CA), 1);
  assert.deepEqual(dms().map((x) => x.path), ['/channels/dm' + plain + '/messages'], 'only the member without a staff role');
  assert.equal((await follow(THREADS[5])).skipped, 'staff'); assert.equal((await follow(THREADS[6])).skipped, 'staff'); assert.ok((await follow(THREADS[7])).sentAt);
  log.length = 0; assert.equal(await P.tick(CA), 0); assert.equal(dms().length, 0, 'never asked later either');
  await dbm.q("DELETE FROM discord_tickets WHERE thread_id = ANY($1)", [THREADS.slice(5)]);
  // Discord does not answer the member lookup: nothing is sent or marked, and the next run asks again
  reset(); await mkTicket(THREADS[7], plain, 30); S.membersDown = true;
  const keepErr = console.error; console.error = () => {};
  try { assert.equal(await P.tick(CA), 0); } finally { S.membersDown = false; console.error = keepErr; }
  assert.equal(dms().length, 0); assert.equal(await follow(THREADS[7]), null);
  assert.equal(await P.tick(CA), 1); assert.ok((await follow(THREADS[7])).sentAt);
  await dbm.q("DELETE FROM discord_tickets WHERE thread_id = ANY($1)", [THREADS.slice(5)]);
});

test('the switch is a dc_alerts type, set through the same action', async () => {
  assert.ok(AL._t.TYPES.followup); const u = await dbm.one("SELECT id, tid FROM users WHERE tid=$1", [TAG + '-a']);
  await dbm.q("UPDATE users SET discord_id='610000000000000001' WHERE id=$1", [u.id]);
  const set = DC.action('trader', 'alerts', 'set'); await set.run({ id: u.id }, { type: 'followup', on: false });
  assert.equal(AL._t.wants((await dbm.one('SELECT settings FROM users WHERE id=$1', [u.id])).settings, 'followup'), false);
  const f = await AL.forTrader({ id: u.id, discord_id: '610000000000000001' }); assert.equal(f.types.followup, false);
});

test('answers: only the opener, first answer counts, rate', async () => {
  reset(); const d = '610000000000000001'; const T = THREADS[1];
  const click = (who, kind, t) => P._t.answerButton({ args: kind + ':' + (t || T), it: { user: { id: who } }, uid: who });
  let r = await click('610000000000000555', 'y'); assert.match(r.now.data.content, /Only the person/); assert.equal((await follow(T)).answer, undefined);
  r = await click(d, 'n'); assert.equal(r.now.type, 7); assert.deepEqual(r.now.data.components, []); assert.match(r.now.data.embeds[0].description, /Sorry/);
  assert.equal((await follow(T)).answer, 'down');
  r = await click(d, 'y'); assert.match(r.now.data.embeds[0].description, /already/); assert.equal((await follow(T)).answer, 'down');
  r = await click(d, 'y', THREADS[0]); assert.equal((await follow(THREADS[0])), null, 'a ticket with no DM sent takes no answer');
  await dbm.q("UPDATE discord_tickets SET transcript = jsonb_set(transcript, '{meta,followup}', '{\"sentAt\":\"2026-01-01T00:00:00Z\",\"answer\":\"up\"}') WHERE thread_id=$1", [THREADS[2]]);
  const s = await P.satisfaction(); assert.ok(s.up >= 1 && s.down >= 1 && s.rate === Math.round(s.up / (s.up + s.down) * 100));
  const list = await DC.action('admin', 'ops', 'transcripts').run({}, {}); assert.ok(list.satisfaction && 'rate' in list.satisfaction);
});
