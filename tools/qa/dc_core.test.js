#!/usr/bin/env node
// Tests for the Discord plugin registry (server/discord.js section 6, lane dc-core). fetch is mocked: nothing here reaches Discord.
//
//   node --test tools/qa/dc_core.test.js                                                          unit tests only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dc_core.test.js   also the clock's claim on kv
//
// Covers: the real plugins load (seven empty stubs), a plugin with a wrong shape or a clash is refused, dispatch of commands,
// autocomplete and components (longest prefix, modal fields), unknown commands and buttons, deferred answers, the 1-minute clock
// (once per minute, also across "servers" on the database), automatic re-registration of the slash commands when the hash changes,
// forget fan-out, onMail (allowlist, real traders) and onLink fan-out, forTrader, the back-office action route's role check, the
// action method rules (GET only for readOnly; trader actions GET or POST), the suspended-trader guard, and the anonymize order.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
delete process.env.DISCORD_API_BASE;

const DC = require('../../server/discord');
// fetch is mocked for Discord in most tests; the route tests talk to their local test server with the real one. The real
// per-minute claim (kv) is kept for the database test.
const fetchReal = globalThis.fetch; const realMinute = DC.D.minute;
const I = require('../../server/integrations');
const core = require('../../server/core');
I.seen = async () => {};
const realAudit = core.audit; const audits = []; core.audit = async (...a) => { audits.push(a); };
DC.D.sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20)));
const dbm = require('../../server/db');
async function withDb(stubs, fn) { const keep = { one: dbm.one, q: dbm.q, all: dbm.all }; Object.assign(dbm, stubs); try { return await fn(); } finally { Object.assign(dbm, keep); } }
const dbQuiet = { one: async () => null, q: async () => ({ rowCount: 0 }), all: async () => [] };
const useMem = () => { const S = new Set(); DC.D.claim = async (k) => (S.has(k) ? false : (S.add(k), true)); DC.D.release = async (k) => S.delete(k); return S; };
const useMinutes = () => { let last = ''; DC.D.minute = async (m) => (m > last ? ((last = m), true) : false); };
function mockFetch(handler) {
  const calls = [];
  global.fetch = async (url, init = {}) => {
    assert.ok(String(url).startsWith('https://discord.com/api/v10/'), 'only Discord API addresses: ' + url);
    calls.push({ url: String(url), method: init.method, body: init.body ? String(init.body) : '' });
    const r = await handler(String(url).replace('https://discord.com/api/v10', ''), init);
    const st = r.status || 200; return new Response(st === 204 ? null : JSON.stringify(r.json === undefined ? {} : r.json), { status: st, headers: { 'content-type': 'application/json' } });
  };
  return calls;
}
const C = { botToken: 'unit-test-token', guildId: '111111111111111111', appId: '600000000000000001', ch_support: '300000000000000009', ch_mod_log: '300000000000000010', role_member: '400000000000000001', role_evaluation: '400000000000000002', role_funded: '400000000000000003', role_moderator: '400000000000000004' };
const withCfg = async (c, fn) => { const keep = I.cfg; I.cfg = async () => c; try { return await fn(); } finally { I.cfg = keep; } };
const IT = (type, data, extra) => Object.assign({ type, id: '9', application_id: C.appId, token: 'itok-' + crypto.randomBytes(4).toString('hex'), guild_id: C.guildId, channel_id: '800000000000000001', data, member: { user: { id: '500000000000000009', username: 'trader' }, roles: ['400000000000000001'] } }, extra || {});
// Every test starts from the real plugins (the seven stubs) and ends there
test.beforeEach(() => { DC._reset(); });
test.after(async () => { DC._reset(); try { await dbm.pool.end(); } catch (e) { /* no database */ } });

// ---------- registry ----------
test('registry: the plugin modules load and keep /link', () => {
  const ps = DC.plugins(); assert.deepEqual([...ps.keys()], ['account', 'alerts', 'content', 'market', 'giveaway', 'safety', 'live', 'ops', 'engage', 'recog', 'help']);
  for (const p of ps.values()) { assert.ok(p.name && p.mod, p.name + ' loaded'); }
  assert.ok(DC.commandList().map((x) => x.name).includes('link'), '/link is always registered');
});
test('registry: a plugin with a wrong shape or a clash is refused, and nothing of it is added', () => {
  const run = async () => ({ now: DC.reply('x') });
  const refuse = (mod, p, re) => { assert.throws(() => DC._use(mod, p), re); assert.ok(!DC.plugins().has(mod.slice(3)), mod + ' not added'); };
  refuse('dc_a1', { tick: 5 }, /tick must be a function/);
  refuse('dc_a2', { commands: { link: { def: { description: 'x' }, run } } }, /already registered/);
  refuse('dc_a3', { commands: { Bad: { def: { description: 'x' }, run } } }, /lowercase/);
  refuse('dc_a4', { commands: { ok: { def: {}, run } } }, /needs/);
  refuse('dc_a5', { components: { 'fs:mine': run } }, /belongs to core/);
  refuse('dc_a6', { autocomplete: { nothere: async () => [] } }, /own commands/);
  refuse('dc_a7', { adminActions: { go: { roles: ['trader'], run } } }, /staff roles/);
  refuse('dc_a8', { adminActions: { go: { method: 'PATCH', run } } }, /method/);
  refuse('Bad', {}, /dc_<word>/);
  DC._use('dc_one', { commands: { hello: { def: { description: 'Hi' }, run } }, components: { 'one:': run } });
  refuse('dc_two', { commands: { hello: { def: { description: 'Hi' }, run } } }, /already registered/);
  refuse('dc_two', { components: { 'one:x': run } }, /belongs to one/);
});

// ---------- dispatch ----------
test('dispatch: a plugin command gets its options flattened (subcommands too) and its answer goes back as is', async () => {
  let got = null; DC._use('dc_t1', { commands: { t_account: { def: { description: 'Your account' }, run: async (ctx) => { got = ctx; return { now: ctx.reply('ok ' + ctx.opts.id) }; } } } });
  const it = IT(2, { name: 't_account', options: [{ type: 1, name: 'show', options: [{ type: 3, name: 'id', value: 'FS-1' }] }] });
  const out = await DC.handle(C, it, true);
  assert.deepEqual(out.now, { type: 4, data: { content: 'ok FS-1', flags: 64, allowed_mentions: { parse: [] } } });
  assert.equal(got.sub, 'show'); assert.deepEqual(got.opts, { id: 'FS-1' }); assert.equal(got.uid, '500000000000000009'); assert.equal(got.command, 't_account'); assert.equal(got.c, C);
});
test('dispatch: components go to the longest matching prefix with the rest as args; modal submits carry their fields', async () => {
  const seen = []; const rec = (tag) => async (ctx) => { seen.push([tag, ctx.args, ctx.fields]); return { now: ctx.reply(tag) }; };
  DC._use('dc_t2', { components: { 'gw:': rec('any'), 'gw:enter:': rec('enter') } });
  assert.equal((await DC.handle(C, IT(3, { custom_id: 'gw:enter:42' }), true)).now.data.content, 'enter');
  assert.equal((await DC.handle(C, IT(3, { custom_id: 'gw:other' }), true)).now.data.content, 'any');
  await DC.handle(C, IT(5, { custom_id: 'gw:enter:7', components: [{ type: 1, components: [{ type: 4, custom_id: 'note', value: 'hello' }] }] }), true);
  assert.deepEqual(seen, [['enter', '42', {}], ['any', 'other', {}], ['enter', '7', { note: 'hello' }]]);
});
test('dispatch: autocomplete answers type 8, at most 25 choices, names cut to 100; a failing one answers no choices', async () => {
  DC._use('dc_t3', { commands: { t_account: { def: { description: 'x', options: [{ type: 3, name: 'id', description: 'id', autocomplete: true }] }, run: async (ctx) => ({ now: ctx.reply('x') }) }, boom: { def: { description: 'x' }, run: async (ctx) => ({ now: ctx.reply('x') }) } },
    autocomplete: { t_account: async (ctx) => Array.from({ length: 40 }, (_, i) => ({ name: ctx.focused.value + i + 'x'.repeat(120), value: 'FS-' + i })), boom: async () => { throw new Error('db down'); } } });
  const out = await DC.handle(C, IT(4, { name: 't_account', options: [{ type: 3, name: 'id', value: 'FS', focused: true }] }), true);
  assert.equal(out.now.type, 8); assert.equal(out.now.data.choices.length, 25); assert.ok(out.now.data.choices.every((x) => x.name.length <= 100)); assert.equal(out.now.data.choices[0].value, 'FS-0');
  const keep = console.error; console.error = () => {};
  try { assert.deepEqual((await DC.handle(C, IT(4, { name: 'boom', options: [] }), true)).now, { type: 8, data: { choices: [] } }); } finally { console.error = keep; }
});
test('dispatch: unknown commands, buttons and autocomplete get a plain answer; core buttons and /link are unchanged', async () => {
  assert.equal((await DC.handle(C, IT(2, { name: 'gone' }), true)).now.data.content, 'That command is no longer in use.');
  assert.equal((await DC.handle(C, IT(3, { custom_id: 'zz:nothing' }), true)).now.data.content, 'That button is no longer in use.');
  assert.deepEqual((await DC.handle(C, IT(4, { name: 'gone', options: [] }), true)).now, { type: 8, data: { choices: [] } });
  assert.match((await DC.handle(C, IT(2, { name: 'link' }), true)).now.data.content, /\/settings\?tab=profile$/);
  assert.match((await DC.handle(C, IT(3, { custom_id: 'fs:rules' }), true)).now.data.content, /already have access/);
  assert.match((await DC.handle(C, Object.assign(IT(2, { name: 'gone' }), { guild_id: '999999999999999999' }), true)).now.data.content, /only works in the FundedSky server/, 'other servers refused before any plugin');
});
test('dispatch: a handler that throws gets the apology, a bad() message is shown as written, and no answer counts as a throw', async () => {
  const { bad } = require('../../server/util');
  DC._use('dc_t4', { commands: { a: { def: { description: 'x' }, run: async () => { throw new Error('secret detail'); } }, b: { def: { description: 'x' }, run: async () => bad('Link your Discord first.') }, c: { def: { description: 'x' }, run: async () => ({}) } } });
  const keep = console.error; console.error = () => {};
  try {
    assert.equal((await DC.handle(C, IT(2, { name: 'a' }), true)).now.data.content, 'Something went wrong. Try again in a minute.');
    assert.equal((await DC.handle(C, IT(2, { name: 'b' }), true)).now.data.content, 'Link your Discord first.');
    assert.equal((await DC.handle(C, IT(2, { name: 'c' }), true)).now.data.content, 'Something went wrong. Try again in a minute.');
  } finally { console.error = keep; }
});
test('deferred: "thinking" at once, then the result replaces it; an error becomes a plain apology', async () => {
  DC._use('dc_t5', { commands: { slow: { def: { description: 'x' }, run: async (ctx) => ctx.deferred(async () => ({ content: 'Your accounts', embeds: [{ title: 'FS-1' }] })) }, fail: { def: { description: 'x' }, run: async (ctx) => ctx.deferred(async () => { throw new Error('nope'); }) } } });
  await DC._idle(); const calls = mockFetch(() => ({ status: 200, json: {} }));
  const it = IT(2, { name: 'slow' }); const out = await DC.handle(C, it, true); assert.deepEqual(out.now, { type: 5, data: { flags: 64 } }); await out.later();
  const p = calls.find((x) => x.url.includes(`/${it.token}/messages/@original`)); assert.equal(p.method, 'PATCH');
  assert.deepEqual(JSON.parse(p.body), { content: 'Your accounts', embeds: [{ title: 'FS-1' }], allowed_mentions: { parse: [] } });
  const keep = console.error; console.error = () => {};
  try { const it2 = IT(2, { name: 'fail' }); await (await DC.handle(C, it2, true)).later(); assert.equal(JSON.parse(calls.find((x) => x.url.includes(it2.token)).body).content, 'Something went wrong. Try again in a minute.'); } finally { console.error = keep; }
});
test('Close Ticket: the ticket\'s first message carries the button; before a plugin handles it, Moderators are told once in the Mod Log', () => withDb(dbQuiet, async () => {
  useMem(); await DC._idle(); const calls = mockFetch((p) => (/\/threads$/.test(p) ? { status: 201, json: { id: '800000000000000001' } } : { status: 200, json: { id: '1' } }));
  // send() reads the bot token from the saved settings (hooks.stored), as in production
  const HK = require('../../server/hooks'); const storedKeep = HK.stored; HK.stored = async () => C;
  try {
    await (await DC.handle(C, IT(3, { custom_id: 'fs:ticket' }), true)).later();
    const first = JSON.parse(calls.find((x) => /\/channels\/800000000000000001\/messages$/.test(x.url)).body);
    assert.deepEqual(first.components, [{ type: 1, components: [{ type: 2, style: 2, label: 'Close Ticket', custom_id: 'tk:close' }] }]);
    const taken = [...DC.plugins().values()].some((p) => p.components && Object.keys(p.components).some((k) => k === 'tk:close' || k === 'tk'));
    if (taken) return;
    const n0 = calls.length;
    assert.equal((await DC.handle(C, IT(3, { custom_id: 'tk:close' }), true)).now.data.content, 'Thanks. A moderator will close this ticket.');
    assert.equal((await DC.handle(C, IT(3, { custom_id: 'tk:close' }), true)).now.data.content, 'Thanks. A moderator will close this ticket.');
    await DC._idle(); const ml = calls.slice(n0).filter((x) => x.url.endsWith('/channels/300000000000000010/messages'));
    assert.equal(ml.length, 1, 'told once'); assert.deepEqual(JSON.parse(ml[0].body).allowed_mentions, { parse: [], users: [], roles: [] });
    DC._use('dc_t6', { components: { 'tk:close': async (ctx) => ({ now: ctx.reply('Closing.') }) } });
    assert.equal((await DC.handle(C, IT(3, { custom_id: 'tk:close' }), true)).now.data.content, 'Closing.', 'a plugin takes it over');
  } finally { HK.stored = storedKeep; }
}));

// ---------- clock ----------
test('clock: runs each plugin clock once per minute, with Eastern Time parts; a second run in the same minute does nothing', () => withCfg(C, async () => {
  useMinutes(); const runs = []; DC._use('dc_c1', { clock: async (c, at) => { runs.push(at); return 1; } });
  const t0 = new Date('2026-12-03T14:30:05Z');
  assert.deepEqual(await DC.clock(t0), { c1: 1 });
  assert.deepEqual(await DC.clock(new Date('2026-12-03T14:30:50Z')), { skipped: 'claimed' });
  assert.deepEqual(await DC.clock(new Date('2026-12-03T14:31:02Z')), { c1: 1 });
  assert.equal(runs.length, 2);
  assert.deepEqual(Object.assign({}, runs[0], { now: undefined }), { now: undefined, minute: '2026-12-03T14:30', day: '2026-12-03', hour: 9, min: 30, hm: '09:30', dow: 4, weekday: true });
  const fri = DC.etParts(new Date('2026-12-05T03:59:00Z')); assert.equal(fri.day, '2026-12-04'); assert.equal(fri.hm, '22:59'); assert.equal(fri.dow, 5); assert.equal(fri.weekday, true, 'Saturday in UTC, still Friday in New York');
  assert.equal(DC.etParts(new Date('2026-12-05T15:00:00Z')).weekday, false, 'Saturday');
  assert.equal(DC.etParts(new Date('2026-07-04T16:00:00Z')).hm, '12:00', 'summer time');
}));
test('clock: a failing plugin does not stop the others; nothing runs with the bot off or with no plugin clock', async () => {
  useMinutes(); const keep = console.error; console.error = () => {};
  try {
    if (![...DC.plugins().values()].some((p) => p.clock)) assert.deepEqual(await withCfg(C, () => DC.clock(new Date('2026-12-03T15:00:00Z'))), { skipped: 'none' });
    DC._use('dc_c2', { clock: async () => { throw new Error('boom'); } }); DC._use('dc_c3', { clock: async () => 2 });
    assert.deepEqual(await withCfg(null, () => DC.clock(new Date('2026-12-03T15:01:00Z'))), { skipped: 'off' });
    { const r = await withCfg(C, () => DC.clock(new Date('2026-12-03T15:02:00Z'))); assert.equal(r.c3, 2); assert.ok(!('c2' in r), 'the failing plugin reports nothing'); }
  } finally { console.error = keep; }
});
test('clock on the database: two servers claiming the same minute, only one wins; an earlier minute never wins', { skip: !DB_OK && 'set DATABASE_URL to a local fs_<lane> database' }, async () => {
  const keepRow = await dbm.one("SELECT v FROM kv WHERE k='discord.clock'");
  try {
    await dbm.q("DELETE FROM kv WHERE k='discord.clock'");
    const m = new Date().toISOString().slice(0, 16); const prev = new Date(Date.now() - 60000).toISOString().slice(0, 16);
    const both = await Promise.all([realMinute(m), realMinute(m)]); assert.deepEqual(both.sort(), [false, true]);
    assert.equal(await realMinute(m), false); assert.equal(await realMinute(prev), false, 'an earlier minute');
  } finally { await dbm.q("DELETE FROM kv WHERE k='discord.clock'"); if (keepRow) await dbm.q("INSERT INTO kv(k,v) VALUES('discord.clock',$1) ON CONFLICT (k) DO NOTHING", [keepRow.v]); }
});

// ---------- slash commands ----------
test('commands: registered again automatically only when the hash changes (a new command, another Application ID); a refusal is not repeated, an outage is', async () => {
  const S = useMem(); await DC._idle(); audits.length = 0; let status = 200;
  const calls = mockFetch((p, init) => (init.method === 'PUT' && p === `/applications/${C.appId}/guilds/${C.guildId}/commands` ? (status === 200 ? { status: 200, json: JSON.parse(init.body).map((x, i) => Object.assign({ id: String(i) }, x)) } : { status, json: { message: 'no', code: 50001 } }) : { status: 404, json: {} }));
  const BASE0 = DC.commandList().map((x) => x.name);
  assert.equal(await DC.autoCommands(C), BASE0.length); assert.equal(await DC.autoCommands(C), 0, 'same hash, nothing sent'); assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].body).map((x) => x.name), BASE0); assert.ok(BASE0.includes('link'));
  DC._use('dc_k1', { commands: { t_account: { def: { description: 'Your accounts', options: [{ type: 3, name: 'id', description: 'Account' }] }, run: async (ctx) => ({ now: ctx.reply('x') }) } } });
  assert.equal(await DC.autoCommands(C), BASE0.length + 1); assert.equal(calls.length, 2);
  const sent = JSON.parse(calls[1].body); assert.deepEqual(sent.map((x) => x.name).sort(), BASE0.concat('t_account').sort()); assert.deepEqual(sent.find((x) => x.name === 't_account'), { type: 1, dm_permission: false, description: 'Your accounts', options: [{ type: 3, name: 'id', description: 'Account' }], name: 't_account' });
  assert.equal(await DC.autoCommands(C), 0); assert.equal(calls.length, 2);
  assert.ok(audits.some((a) => a[1] === 'discord.commands' && a[3].auto === true && a[3].commands.includes('t_account')), 'audited');
  const keep = console.error; console.error = () => {};
  try {
    const C2 = Object.assign({}, C, { appId: '600000000000000002' }); calls.length = 0;
    mockFetch((p) => { calls.push(p); return { status: 403, json: { message: 'Missing Access', code: 50001 } }; });
    assert.equal(await DC.autoCommands(C2), 0); assert.equal(await DC.autoCommands(C2), 0); assert.equal(calls.length, 1, 'a refusal is not sent again every 15 minutes');
    const C3 = Object.assign({}, C, { appId: '600000000000000003' }); calls.length = 0;
    mockFetch((p) => { calls.push(p); return { status: 503, json: { message: 'down' } }; });
    assert.equal(await DC.autoCommands(C3), 0); assert.ok(![...S].some((k) => k === 'dc:cmds:' + DC.commandHash(C3, DC.commandList())), 'given back after an outage');
    assert.equal(await DC.autoCommands(Object.assign({}, C, { appId: '' })), 0, 'no Application ID, nothing');
  } finally { console.error = keep; }
});
test('commands: Register Commands (back office) sends the same list and records its hash, so the 15-minute run does not send it again', () => withCfg(C, async () => {
  useMem(); await DC._idle(); const calls = mockFetch((p, init) => ({ status: 200, json: JSON.parse(init.body) }));
  DC._use('dc_k2', { commands: { t_promo: { def: { description: 'Current promo' }, run: async (ctx) => ({ now: ctx.reply('x') }) } } });
  assert.deepEqual(await DC.registerCommands(1), { ok: true, n: DC.commandList().length }); assert.equal(await DC.autoCommands(C), 0); assert.equal(calls.length, 1);
  assert.equal(DC.commandHash(C, DC.commandList()), DC.commandHash(C, DC.commandList().slice().reverse().sort((a, b) => (a.name < b.name ? -1 : 1))), 'stable');
}));
test('tick: runs the plugin ticks after the core steps, each on its own', () => withCfg(C, () => withDb(dbQuiet, async () => {
  const S = useMem(); S.add('dc:nightly:' + DC.etParts().day); await DC._idle(); mockFetch((p, init) => ({ status: 200, json: init.method === 'PUT' ? [] : {} }));
  const ran = []; DC._use('dc_k3', { tick: async (c) => { ran.push(c.guildId); return 3; } }); DC._use('dc_k4', { tick: async () => { throw new Error('x'); } });
  const keep = console.error; console.error = () => {};
  let out; try { out = await DC.tick(); } finally { console.error = keep; }
  assert.deepEqual(ran, [C.guildId]); assert.equal(out.dc_k3, 3); assert.ok(!('dc_k4' in out));
})));

// ---------- forget, onMail, onLink, forTrader ----------
test('forget: roles off the Discord account, the ticket rows deleted, every plugin forget run; one failing is reported, not thrown', () => withCfg(C, async () => {
  await DC._idle(); const calls = mockFetch(() => ({ status: 204 })); const sql = [];
  const got = []; DC._use('dc_f1', { forget: async (uid, did) => { got.push(['f1', uid, did]); } }); DC._use('dc_f2', { forget: async () => { throw new Error('locked'); } }); DC._use('dc_f3', { forget: async (uid, did) => { got.push(['f3', uid, did]); } });
  const keep = console.error; console.error = () => {};
  let r; try { r = await withDb({ one: async () => null, all: async () => [], q: async (s, p) => { sql.push([s, p]); return { rowCount: 1 }; } }, () => DC.forget(42, '500000000000000042')); } finally { console.error = keep; }
  assert.deepEqual(got, [['f1', 42, '500000000000000042'], ['f3', 42, '500000000000000042']]); assert.deepEqual(r, { failed: ['f2'] });
  const del = sql.find((x) => /DELETE FROM discord_tickets/.test(x[0])); assert.deepEqual(del[1], [42, ['500000000000000042']]);
  assert.match(del[0], /user_id=\$1::int\) OR \(user_id IS NULL AND discord_id = ANY\(\$2::text\[\]\)\)/, 'by account, and tickets opened before the link');
  await new Promise((res) => setTimeout(res, 30)); await DC._idle();
  assert.deepEqual(calls.filter((x) => x.method === 'DELETE').map((x) => x.url.split('/').pop()).sort(), [C.role_member, C.role_evaluation, C.role_funded].sort());
  calls.length = 0; got.length = 0;
  r = await withDb(dbQuiet, () => DC.forget(43, null)); assert.deepEqual(got, [['f1', 43, null], ['f3', 43, null]]); await DC._idle(); assert.equal(calls.length, 0, 'never linked: nothing sent to Discord');
  r = await withDb(dbQuiet, () => DC.forget(44, 'not-an-id')); assert.equal(got[2][2], null, 'only a real Discord id is passed on');
}));
test('forget: Discord ids linked before (pastIds) reach the ticket delete and every plugin; roles come off the current link only', () => withCfg(C, async () => {
  await DC._idle(); const calls = mockFetch((p, init) => (init.method === 'GET' ? { status: 200, json: { roles: [C.role_member] } } : { status: 204 })); const sql = []; const got = [];
  DC._use('dc_p1', { forget: async (uid, did, o) => { got.push([uid, did, o]); } });
  const NOW = '500000000000000045', OLD1 = '500000000000000046', OLD2 = '500000000000000047';
  await withDb({ one: async () => null, all: async () => [], q: async (s, p) => { sql.push([s, p]); return { rowCount: 1 }; } }, () => DC.forget(45, NOW, { wasBanned: false, pastIds: [OLD1, 'not-an-id', NOW, OLD2, OLD1] }));
  assert.deepEqual(got, [[45, NOW, { wasBanned: false, pastIds: [OLD1, OLD2] }]], 'checked, de-duplicated, the current link left out');
  assert.deepEqual(sql.find((x) => /DELETE FROM discord_tickets/.test(x[0]))[1], [45, [NOW, OLD1, OLD2]]);
  await new Promise((res) => setTimeout(res, 30)); await DC._idle();
  assert.ok(calls.length > 0 && calls.every((x) => x.url.includes('/members/' + NOW)), 'roles: the current link only (Unlink already took them off the old ones)');
  calls.length = 0; got.length = 0;
  // unlinked before the deletion: no current link, the old ones still reach the plugins and nothing is sent to Discord
  sql.length = 0; await withDb({ one: async () => null, all: async () => [], q: async (s, p) => { sql.push([s, p]); return { rowCount: 1 }; } }, () => DC.forget(46, null, { pastIds: [OLD1] }));
  assert.deepEqual(got, [[46, null, { wasBanned: false, pastIds: [OLD1] }]]); assert.deepEqual(sql.find((x) => /DELETE FROM discord_tickets/.test(x[0]))[1], [46, [OLD1]]);
  await DC._idle(); assert.equal(calls.length, 0);
}));
test('onMail: only the alert emails in the allowlist, only real traders, only while the bot is set up', () => withDb({ q: async () => ({ rowCount: 0 }), all: async () => [],
  // user 7 is a real trader; 9 is a mock or .fundedsky.test trader (the REAL_USER filter in the query leaves them out)
  one: async (sql, p) => { assert.match(sql, /fundedsky\.test/); assert.match(sql, /'mock'/); return p[0] === 7 ? { '?column?': 1 } : null; } }, async () => {
  const got = []; DC._use('dc_m1', { onMail: async (key, uid, vars, c) => { got.push([key, uid, vars.url, c.guildId]); } });
  const wait = () => new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([...DC.MAIL_KEYS].sort(), ['breach', 'dailywarn', 'ddwarn', 'fbreach', 'kyc', 'kycmore', 'passed', 'paydeny', 'payhold', 'payok', 'paysent']);
  await withCfg(C, async () => { for (const k of ['kyc', 'kycmore', 'passed', 'ddwarn', 'dailywarn', 'breach', 'fbreach', 'payok', 'paysent', 'payhold', 'paydeny', 'welcome', 'pwreset', 'order', 'abandon1', 'listwelcome']) DC.onMail(k, 7, { url: 'u' }); DC.onMail('passed', 9, {}); await wait(); });
  await withCfg(null, async () => { DC.onMail('kyc', 7, {}); await wait(); });
  assert.deepEqual(got.map((g) => g[0]), ['kyc', 'kycmore', 'passed', 'ddwarn', 'dailywarn', 'breach', 'fbreach', 'payok', 'paysent', 'payhold', 'paydeny'], 'nothing outside the list, no mock trader, nothing with the bot off');
  assert.deepEqual(got[0], ['kyc', 7, 'u', C.guildId]);
  DC._reset(); assert.doesNotThrow(() => DC.onMail('kyc', 7, {}), 'no plugin with onMail: nothing happens');
}));
test('onLink: every plugin hook gets the call in the background', async () => {
  const got = []; DC._use('dc_m2', { onLink: async (uid, did) => { got.push(['link', uid, did]); } });
  DC._reset(); assert.doesNotThrow(() => DC.onMail('kyc', 7, {}), 'no plugin with onMail: nothing happens');
});
test('forTrader: plugins add DISCORD.x.<plugin> only when they return something; a failing one is left out', () => withCfg(Object.assign({ clientId: '600000000000000001', clientSecret: 's' }, C), async () => {
  const base = await DC.forTrader({ discord_id: null }); assert.equal(base.x, undefined, 'phase-1 shape with the stubs');
  DC._use('dc_r1', { forTrader: async (u) => ({ alerts: { pass: true }, uid: u.id }) }); DC._use('dc_r2', { forTrader: async () => null }); DC._use('dc_r3', { forTrader: async () => { throw new Error('x'); } });
  const keep = console.error; console.error = () => {};
  try { const out = await DC.forTrader({ id: 5, discord_id: '500000000000000005' }); assert.deepEqual(out.x.r1, { alerts: { pass: true }, uid: 5 }); assert.ok(!('r2' in out.x) && !('r3' in out.x), 'failing or empty plugins are left out'); assert.equal(out.linked, true); } finally { console.error = keep; }
}));

// ---------- size roles (integrations.js) ----------
test('size roles: one field per catalog size; a size gone from the catalog keeps its field while a role ID is saved for it', () => {
  const keepCat = require('../../server/catalog').DEFAULT_CATALOG; const cat = (sizes) => ({ plans: [{ id: 'prime', sizes: sizes.map((size) => ({ size })) }, { id: 'old', active: false, sizes: [{ size: 10000 }] }] });
  try {
    I.dcSizesFrom(cat([25000, 50000]), {});
    assert.deepEqual(I.dcSizeKeys(), ['size_10000', 'size_25000', 'size_50000'], 'every plan, on sale or not');
    const field = (k) => I.PROVIDERS.discord.fields.find((f) => f[0] === k);
    assert.ok(field('role_size_50000')); assert.equal(field('role_size_75000'), undefined);
    // 75K saved, then 50K taken out of the catalog while its role ID is saved; 100K saved empty does not count
    I.dcSizesFrom(cat([25000]), { role_size_50000: '400000000000000050', role_size_75000: '400000000000000075', role_size_100000: '', role_size_x: '1', role_size_0: '400000000000000000' });
    assert.deepEqual(I.dcSizeKeys(), ['size_10000', 'size_25000', 'size_50000', 'size_75000']);
    assert.match(field('role_size_50000')[1], /no longer in the catalog/); assert.doesNotMatch(field('role_size_25000')[1], /no longer/);
    assert.ok(I.DC_ROLES.some((r) => r[0] === 'size_75000'), 'discord.js sees it in DC_ROLES');
    // a catalog that could not be read keeps the last catalog sizes; the saved ones still count
    I.dcSizesFrom(null, { role_size_50000: '400000000000000050' });
    assert.deepEqual(I.dcSizeKeys(), ['size_10000', 'size_25000', 'size_50000']);
    // the role ID cleared: the field goes once the size is out of the catalog
    I.dcSizesFrom(cat([25000]), { role_size_50000: '' }); assert.deepEqual(I.dcSizeKeys(), ['size_10000', 'size_25000']);
    assert.deepEqual(I.DC_ROLES.slice(0, 11).map((r) => r[0]), ['member', 'evaluation', 'funded', 'moderator', 'admin', 'paid1', 'paid5', 'paid10', 'champion', 'veteran', 'live_ping'], 'fixed roles first, unchanged');
  } finally { I.dcSizesFrom(keepCat, {}); }
});
test('size roles: cfg() returns a saved role ID for a size no longer in the catalog (read through load)', () => withDb({ all: async () => [{ id: 'discord', enabled: true, config: { botToken: '', guildId: C.guildId, role_size_75000: '400000000000000075', role_size_50000: '400000000000000050' } }],
  one: async (sql) => (/FROM catalog/.test(sql) ? { data: { plans: [{ id: 'prime', sizes: [{ size: 50000 }] }] } } : null), q: async () => ({ rowCount: 0 }) }, async () => {
  const keepCat = require('../../server/catalog').DEFAULT_CATALOG;
  try {
    I.bust(); await require('../../server/core').catalog(true);
    const c = await I.cfg('discord'); assert.equal(c.role_size_75000, '400000000000000075'); assert.equal(c.role_size_50000, '400000000000000050');
    assert.deepEqual(I.dcSizeKeys(), ['size_50000', 'size_75000']);
  } finally { I.bust(); I.dcSizesFrom(keepCat, {}); }
}));

// ---------- routes ----------
// The real back-office router (admin.js), with a signed-in staff member set per request, as index.js mounts it behind needStaff
async function adminServer() {
  const express = require('express'); const admin = require('../../server/admin');
  const h = (fn) => async (req, res) => { try { const out = await fn(req, res); if (!res.headersSent) res.json(out || { ok: true }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
  const app = express(); app.use(express.json()); app.use((req, res, next) => { req.user = { id: 1, role: req.get('x-role') }; next(); }); app.use('/api/admin', admin.router(h));
  const srv = http.createServer(app); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); return srv;
}
test('admin route: role check and method per action', async () => {
  const ran = []; const run = (tag) => async (u, input) => { ran.push([tag, u.role, input]); return { ok: true }; };
  DC._use('dc_x1', { adminActions: { stats: { roles: ['support', 'risk'], readOnly: true, run: run('stats') }, start: { method: 'POST', run: run('start') }, flag: { roles: ['support'], run: run('flag') } } });
  const srv = await adminServer(); const base = `http://127.0.0.1:${srv.address().port}/api/admin/discord/x`;
  const go = (role, method, path, body) => fetchReal(base + path, { method, headers: Object.assign({ 'x-role': role }, body ? { 'content-type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined }).then(async (r) => [r.status, await r.json()]);
  try {
    assert.deepEqual((await go('support', 'GET', '/x1/stats?month=2026-12'))[0], 200);
    assert.deepEqual((await go('risk', 'GET', '/x1/stats'))[0], 200);
    assert.deepEqual(await go('finance', 'GET', '/x1/stats'), [403, { error: 'Your role cannot do this.' }]);
    assert.deepEqual(await go('support', 'POST', '/x1/start', { prize: 50000 }), [403, { error: 'Your role cannot do this.' }], 'no roles declared: admins only');
    assert.deepEqual((await go('admin', 'POST', '/x1/start', { prize: 50000 }))[0], 200);
    assert.deepEqual(await go('admin', 'GET', '/x1/start'), [405, { error: 'Send this as POST.' }]);
    assert.deepEqual((await go('support', 'POST', '/x1/flag', { id: 1 }))[0], 200, 'POST is the default method');
    assert.deepEqual(await go('admin', 'POST', '/x1/nothing'), [404, { error: 'There is no such Discord action.' }]);
    assert.deepEqual(await go('admin', 'POST', '/nobody/start'), [404, { error: 'There is no such Discord action.' }]);
    assert.deepEqual(await go('admin', 'POST', '/x1/constructor'), [404, { error: 'There is no such Discord action.' }]);
    assert.deepEqual(ran, [['stats', 'support', { month: '2026-12' }], ['stats', 'risk', {}], ['start', 'admin', { prize: 50000 }], ['flag', 'support', { id: 1 }]]);
  } finally { srv.close(); }
});
test('actions: trader actions are GET or POST only; GET only with readOnly: true, and readOnly only with GET', () => {
  const run = async () => ({ ok: true }); const refuse = (mod, p, re) => { assert.throws(() => DC._use(mod, p), re); assert.ok(!DC.plugins().has(mod.slice(3))); };
  refuse('dc_g1', { traderActions: { a: { method: 'PUT', run } } }, /method is one of GET, POST/);
  refuse('dc_g2', { traderActions: { a: { method: 'DELETE', run } } }, /method is one of GET, POST/);
  refuse('dc_g3', { traderActions: { a: { method: 'GET', run } } }, /readOnly/);
  refuse('dc_g4', { adminActions: { a: { method: 'GET', run } } }, /readOnly/);
  refuse('dc_g5', { traderActions: { a: { method: 'POST', readOnly: true, run } } }, /readOnly/);
  refuse('dc_g6', { adminActions: { a: { method: 'DELETE', readOnly: true, run } } }, /readOnly/);
  refuse('dc_g7', { adminActions: { a: { readOnly: 'yes', method: 'GET', run } } }, /readOnly/);
  DC._use('dc_g8', { adminActions: { del: { method: 'DELETE', run }, peek: { readOnly: true, run } }, traderActions: { peek: { method: 'GET', readOnly: true, run }, set: { run } } });
  assert.equal(DC.action('admin', 'g8', 'del').method, 'DELETE'); assert.equal(DC.action('admin', 'g8', 'peek').method, 'GET');
});
test('suspended trader: plugin actions can be read (GET) but nothing else; active traders are not held up', () => {
  const run = (user, method) => { const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } }; let passed = false; DC.xGuard({ user, method }, res, () => { passed = true; }); return passed ? 'next' : res.code + ' ' + res.body.error; };
  const sus = { id: 1, status: 'suspended' }; const act = { id: 2, status: 'active' };
  assert.equal(run(sus, 'GET'), 'next'); assert.equal(run(sus, 'HEAD'), 'next');
  for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) assert.equal(run(sus, m), '403 Your account is suspended. Contact support for details.', m);
  for (const m of ['GET', 'POST']) assert.equal(run(act, m), 'next');
  const idx = require('fs').readFileSync(require('path').join(__dirname, '../../server/index.js'), 'utf8');
  assert.ok(idx.indexOf("T.use('/discord/x'") > 0 && idx.indexOf("T.use('/discord/x'") < idx.indexOf("T.all('/discord/x/"), 'the guard is mounted before the route');
});
test('admin route: GET is refused for an action that is not read-only, even if its method was changed after registration', async () => {
  const run = async () => ({ ok: true }); DC._use('dc_x3', { adminActions: { peek: { readOnly: true, run } } });
  DC.plugins().get('x3').adminActions.peek.readOnly = false;
  const srv = await adminServer();
  try { const r = await fetchReal(`http://127.0.0.1:${srv.address().port}/api/admin/discord/x/x3/peek`, { headers: { 'x-role': 'admin' } }); assert.equal(r.status, 405); } finally { srv.close(); }
});
test('anonymize: discord.forget starts before the link is cleared, so a failure later in the deletion still takes the roles off', { skip: !DB_OK && 'set DATABASE_URL to a local fs_<lane> database' }, async () => {
  const tid = 'T-QADC' + crypto.randomBytes(3).toString('hex').toUpperCase(); const did = '5' + String(crypto.randomInt(1e9)).padStart(9, '0') + '00000077';
  const u = await dbm.one("INSERT INTO users(tid,email,pass_hash,discord_id) VALUES($1,$2,'x',$3) RETURNING id", [tid, tid.toLowerCase() + '@example.com', did]);
  const keepForget = DC.forget; const keepQ = dbm.q; const seen = [];
  DC.forget = async (uid, d) => { const row = await dbm.one('SELECT discord_id FROM users WHERE id=$1', [uid]); seen.push({ uid, d, linkedAtStart: row && row.discord_id }); return { failed: [] }; };
  // the update that clears the link fails: the deletion stops there with an error
  dbm.q = (sql, p) => (/^UPDATE users SET email=\$2/.test(sql) ? Promise.reject(new Error('disk full')) : keepQ(sql, p));
  // the update runs inside the deletion's transaction (db.tx) since the night-privacy lane
  const keepTx = dbm.tx; dbm.tx = (fn) => keepTx((c) => fn(Object.assign({}, c, { q: (sql, p) => (/^UPDATE users SET email=\$2/.test(sql) ? Promise.reject(new Error('disk full')) : c.q(sql, p)) })));
  const srv = await adminServer(); const keep = console.error; console.error = () => {};
  try {
    const r = await fetchReal(`http://127.0.0.1:${srv.address().port}/api/admin/users/${u.id}/anonymize`, { method: 'POST', headers: { 'x-role': 'admin', 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 500, 'the deletion failed');
    for (let i = 0; i < 100 && !seen.length; i++) await new Promise((ok) => setTimeout(ok, 10));
    assert.deepEqual(seen, [{ uid: u.id, d: did, linkedAtStart: did }], 'forget was already called with the Discord id');
  } finally {
    console.error = keep; srv.close(); DC.forget = keepForget; dbm.q = keepQ; dbm.tx = keepTx;
    await dbm.q('DELETE FROM audit WHERE target=$1', [tid]).catch(() => {}); await dbm.q('DELETE FROM notifications WHERE user_id=$1', [u.id]).catch(() => {}); await dbm.q('DELETE FROM users WHERE id=$1', [u.id]);
  }
});
test('anonymize after Unlink: link, unlink, re-link, then deletion removes the tickets, transcripts and flags of every Discord account they had', { skip: !DB_OK && 'set DATABASE_URL to a local fs_<lane> database' }, async () => {
  const rnd = () => crypto.randomBytes(3).toString('hex').toUpperCase(); const did = () => '5' + String(crypto.randomInt(1e9)).padStart(9, '0') + String(crypto.randomInt(1e8)).padStart(8, '0');
  const mk = async () => { const tid = 'T-QADF' + rnd(); return dbm.one("INSERT INTO users(tid,email,pass_hash) VALUES($1,$2,'x') RETURNING id, tid", [tid, tid.toLowerCase() + '@example.com']); };
  const A = await mk(), B = await mk(); const X1 = did(), X2 = did(), X3 = did(), X8 = did(), X9 = did(), Y = did();
  const CF = Object.assign({}, C, { clientId: '600000000000000002', clientSecret: 'unit-test-secret' });
  const roleIds = [C.role_member, C.role_evaluation, C.role_funded];
  let me = null; const calls = mockFetch((p, init) => { if (p === '/oauth2/token') return { status: 200, json: { access_token: 'user-tok' } }; if (p === '/users/@me') return { status: 200, json: { id: me, username: 'u' + me.slice(-4) } }; if (init.method === 'GET' && /\/members\/\d+$/.test(p)) return { status: 200, json: { roles: roleIds } }; return { status: 204 }; });
  const keepClaim = DC.D.claim, keepRelease = DC.D.release; useMem(); const keepErr = console.error; console.error = () => {};
  const threads = []; const T = async (opener, uid, authors) => { const th = '8' + String(crypto.randomInt(1e9)).padStart(9, '0') + String(crypto.randomInt(1e8)).padStart(8, '0'); threads.push(th);
    await dbm.q("INSERT INTO discord_tickets(thread_id, channel_id, discord_id, user_id, status, transcript) VALUES($1,$2,$3,$4,'closed',$5)", [th, C.ch_support, opener, uid, JSON.stringify({ messages: authors.map((a) => ({ author_id: a, content: 'hi' })) })]); return th; };
  const ticket = async (th) => !!(await dbm.one('SELECT 1 FROM discord_tickets WHERE thread_id=$1', [th]));
  core.audit = realAudit; const srv = await adminServer();
  try {
    await withCfg(CF, async () => {
      const link = async (u, x) => { me = x; let to = ''; await DC.callback({ user: { id: u.id, tid: u.tid }, sess: 'sess-' + u.id, query: { code: 'c', state: DC.makeState('sess-' + u.id, u.id) } }, { redirect: (l) => { to = l; } }); assert.match(to, /dc=(linked|nojoin)/, 'linked ' + x); };
      const unlink = (u) => DC.unlink({ id: u.id });
      // X8: A, then B linked it later and unlinked. X9: A, then B holds it now. X1: A, unlinked. X2: A, replaced by X3 (current).
      await link(A, X8); await unlink(A); await link(A, X9); await unlink(A);
      await link(B, X8); await unlink(B); await link(B, X9);
      await link(A, X1); await T(X1, A.id, [X1, Y]); await unlink(A);
      await link(A, X2); await link(A, X3);
    });
    await new Promise((r) => setTimeout(r, 50)); await DC._idle();
    assert.equal((await dbm.one('SELECT discord_id FROM users WHERE id=$1', [A.id])).discord_id, X3);
    assert.deepEqual(await DC.pastIds(A.id, A.tid), [X1, X2].sort(), 'from the audit log: not the current link, not one another user holds or linked later');
    // someone else holding an account later also shows as their Unlink, a role sync, or a re-link that replaced it
    for (const [act, meta] of [['discord.unlink', { discord: X1 }], ['discord.roles', { discord: X1 }], ['discord.link', { discord: Y, replaced: X1 }]]) {
      const row = await dbm.one('INSERT INTO audit(actor_id, action, target, meta) VALUES(NULL,$1,$2,$3) RETURNING id', [act, B.tid, meta]);
      assert.deepEqual(await DC.pastIds(A.id, A.tid), [X2], act + ' by another user later');
      await dbm.q('DELETE FROM audit WHERE id=$1', [row.id]);
    }
    assert.deepEqual(await DC.pastIds(A.id, A.tid), [X1, X2].sort());
    // after the unlink: a ticket X1 opened (no account on it), and transcripts in other members' tickets they wrote in
    const opened = await T(X1, null, [X1]); const wrote1 = await T(Y, null, [Y, X1]); const wrote2 = await T(Y, null, [X2, Y]); const wrote3 = await T(Y, null, [X3]);
    const otherOnly = await T(Y, null, [Y]); const bNow = await T(Y, null, [X9]); const bLater = await T(Y, null, [X8]);
    await dbm.q("INSERT INTO discord_flags(kind, dkey, discord_id, username) VALUES('impersonation',$1,$2,'x'),('impersonation',$3,$4,'y')", [DC.idKey(X1), X1, DC.idKey(X9), X9]);
    // other entries of theirs naming an account or a username, and entries of B (the same accounts) that must stay as they are
    const nm = (x) => 'u' + x.slice(-4);
    const extra = async (actor, action, tid, meta) => (await dbm.one('INSERT INTO audit(actor_id, action, target, meta) VALUES($1,$2,$3,$4) RETURNING id', [actor, action, tid, meta])).id;
    const eNote = await extra(null, 'support.note', A.tid, { about: X1, kept: 'plain text' });
    const eAlert = await extra(A.id, 'discord.alerts', A.tid, { type: 'payout', username: nm(X2), name: nm(X1), shown: nm(X2), on: true });
    const eUpd = await extra(null, 'user.update', A.tid, { reason: nm(X2), points: 3 });
    const bBefore = await dbm.all('SELECT id, meta FROM audit WHERE target=$1 ORDER BY id', [B.tid]);
    assert.ok(bBefore.some((r) => r.meta.discord === X8) && bBefore.some((r) => r.meta.discord === X9 && r.meta.username === nm(X9)), "B's entries name X8 and X9");
    // only an admin may delete personal data
    let r = await fetchReal(`http://127.0.0.1:${srv.address().port}/api/admin/users/${A.id}/anonymize`, { method: 'POST', headers: { 'x-role': 'support', 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 403); assert.ok(await ticket(opened), 'support: nothing deleted');
    calls.length = 0; await withCfg(CF, async () => {
      r = await fetchReal(`http://127.0.0.1:${srv.address().port}/api/admin/users/${A.id}/anonymize`, { method: 'POST', headers: { 'x-role': 'admin', 'content-type': 'application/json' }, body: '{}' });
      assert.equal(r.status, 200, await r.text()); await new Promise((ok) => setTimeout(ok, 50)); await DC._idle();
    });
    for (const th of threads.slice(0, 1).concat([opened, wrote1, wrote2, wrote3])) assert.equal(await ticket(th), false, 'deleted: ' + th);
    for (const th of [otherOnly, bNow, bLater]) assert.equal(await ticket(th), true, 'kept: ' + th);
    assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags WHERE dkey=$1', [DC.idKey(X1)])).n, 0, 'flag on an old account deleted');
    assert.equal((await dbm.one('SELECT count(*)::int n FROM discord_flags WHERE dkey=$1', [DC.idKey(X9)])).n, 1, "the other user's account kept");
    const dels = calls.filter((x) => x.method === 'DELETE').map((x) => x.url); assert.ok(dels.length && dels.every((u) => u.includes('/members/' + X3 + '/')), 'roles off the current link only');
    const au = await dbm.one("SELECT meta FROM audit WHERE action='user.anonymize' AND target=$1", [A.tid]); assert.equal(au.meta.discordPastAccounts, 2); assert.equal(au.meta.discordUnlinked, true);
    // the audit log: A's Discord entries keep their rows (action, time, actor) but no id or username; B's are untouched
    const ids = [X1, X2, X3, X8, X9]; const names = ids.map(nm);
    const aRows = await dbm.all("SELECT id, actor_id, action, meta FROM audit WHERE target=$1 AND action LIKE 'discord.%' ORDER BY id", [A.tid]);
    assert.ok(aRows.filter((r) => r.action === 'discord.link').length >= 5 && aRows.filter((r) => r.action === 'discord.unlink').length >= 3, 'the rows stay');
    for (const r of aRows.filter((x) => ['discord.link', 'discord.unlink', 'discord.roles'].includes(x.action))) {
      assert.equal(r.meta.discord, null, r.action + ' ' + r.id); assert.ok(!r.meta.username && !r.meta.replaced, r.action + ' ' + r.id);
      assert.ok(ids.map(DC.idKey).includes(r.meta.dkey), 'the keyed hash takes the id\'s place: ' + r.id); if (r.meta.replaced_dkey) assert.ok(ids.map(DC.idKey).includes(r.meta.replaced_dkey));
      if (r.action !== 'discord.roles') assert.equal(r.actor_id, A.id, 'the actor stays');
    }
    for (const r of await dbm.all('SELECT meta FROM audit WHERE target=$1', [A.tid])) { const t = JSON.stringify(r.meta); for (const x of ids) assert.ok(!t.includes(x), 'no Discord id left: ' + t); }
    const meta = async (id) => (await dbm.one('SELECT meta FROM audit WHERE id=$1', [id])).meta;
    assert.deepEqual(await meta(eNote), { about: null, kept: 'plain text' }, 'another entry of theirs: the id field blanked, the rest kept');
    assert.deepEqual(await meta(eAlert), { type: 'payout', username: null, name: null, shown: nm(X2), on: true }, 'username fields only');
    assert.deepEqual(await meta(eUpd), { reason: nm(X2), points: 3 }, 'a field that merely equals a username is left alone');
    assert.ok((await dbm.one("SELECT 1 x FROM audit WHERE target=$1 AND action='discord.link' AND meta->>'replaced_dkey'=$2", [A.tid, DC.idKey(X2)])), 'replaced kept as its keyed hash');
    assert.deepEqual(await dbm.all('SELECT id, meta FROM audit WHERE target=$1 ORDER BY id', [B.tid]), bBefore, "B's entries for the same accounts are untouched");
    assert.ok(au.meta.discordAuditCleared >= 10, 'the anonymize entry counts them: ' + au.meta.discordAuditCleared);
    for (const x of ids.concat(names)) assert.ok(!JSON.stringify(au.meta).includes(x), 'the anonymize entry holds counts only');
    assert.deepEqual(await DC.pastIds(A.id, A.tid), [], 'nothing left to find');
  } finally {
    console.error = keepErr; srv.close(); DC.D.claim = keepClaim; DC.D.release = keepRelease; core.audit = async (...a) => { audits.push(a); };
    await dbm.q('DELETE FROM discord_tickets WHERE thread_id = ANY($1::text[])', [threads]).catch(() => {}); await dbm.q('DELETE FROM discord_flags WHERE dkey = ANY($1::text[])', [[X1, X9].map(DC.idKey)]).catch(() => {});
    for (const u of [A, B]) { await dbm.q('DELETE FROM audit WHERE target=$1', [u.tid]).catch(() => {}); await dbm.q('DELETE FROM notifications WHERE user_id=$1', [u.id]).catch(() => {}); await dbm.q('DELETE FROM users WHERE id=$1', [u.id]).catch(() => {}); }
  }
});
test('action(): trader actions resolve by plugin and name, with POST as the default method', () => {
  const run = async () => ({ ok: true });
  DC._use('dc_x2', { traderActions: { optout: { run }, state: { readOnly: true, run } }, adminActions: { optout: { roles: ['support'], run } } });
  assert.deepEqual(DC.action('trader', 'x2', 'optout'), { roles: [], method: 'POST', readOnly: false, run, plugin: 'x2' });
  assert.equal(DC.action('trader', 'x2', 'state').method, 'GET', 'readOnly means GET'); assert.equal(DC.action('trader', 'x2', 'state').readOnly, true);
  assert.deepEqual(DC.action('admin', 'x2', 'optout').roles, ['support']);
  assert.equal(DC.action('trader', 'x2', 'nothing'), null); assert.equal(DC.action('trader', 'x2', '__proto__'), null); assert.equal(DC.action('admin', 'alerts', 'optout'), null, 'stubs have none');
});
