#!/usr/bin/env node
// Tests for interaction timing and DM components (server/discord.js section 5, lane dc-iwh). Discord is never reached: fetch is
// mocked in the unit tests, and the end-to-end part uses a local stand-in on 127.0.0.1 through DISCORD_API_BASE.
//
//   node --test tools/qa/dc_interactions.test.js                                                          unit tests only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dc_interactions.test.js   also the DM button on the database
//
// End to end on a running lane (signed interactions over HTTP; a ticket row held locked makes the handler slow on purpose):
//   DISCORD_API_BASE=http://127.0.0.1:8791 bash tools/dev/lane.sh up <lane>
//   DC_STANDIN_PORT=8791 DC_E2E=http://127.0.0.1:<lane port> DATABASE_URL=... node --test tools/qa/dc_interactions.test.js
// The end-to-end part saves a test Discord setup (a fresh Ed25519 key, a stand-in bot token) in the lane database and puts the old
// one back at the end, with the test ticket row removed.
//
// Covers (the Dec 4 "Unknown Webhook" log): the first answer always goes within the budget (a slow handler is deferred and its
// answer arrives as an edit, for a message, a deferred answer, a message update and autocomplete), a first answer later than 3
// seconds is never followed up, a token near 15 minutes old is never used (also while waiting in the queue), a follow-up after an
// answer with no reply to edit is never sent, answer types that do not fit the interaction are replaced, a refused token logs
// its timings (never the token), a fast type 6, 7 or 9 answer never edits @original, Close Ticket edits its reply before it
// locks the thread the reply is in, and DM buttons: the ticket follow-up's Yes and No are taken from a DM, nothing else is.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const E2E = DB_OK && /^http:\/\/(127\.0\.0\.1|localhost):81\d\d$/.test(process.env.DC_E2E || '') ? process.env.DC_E2E : '';
const STANDIN = /^\d{4,5}$/.test(process.env.DC_STANDIN_PORT || '') ? Number(process.env.DC_STANDIN_PORT) : 0;
delete process.env.DISCORD_API_BASE;

const DC = require('../../server/discord');
const I = require('../../server/integrations');
const H = require('../../server/hooks');
const core = require('../../server/core');
const dbm = require('../../server/db');
I.seen = async () => {};
core.audit = async () => {};
DC.D.sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20)));
async function withDb(stubs, fn) { const keep = { one: dbm.one, q: dbm.q, all: dbm.all }; Object.assign(dbm, stubs); try { return await fn(); } finally { Object.assign(dbm, keep); } }
const dbQuiet = { one: async () => null, q: async () => ({ rowCount: 0 }), all: async () => [] };
const useMem = () => { const S = new Set(); DC.D.claim = async (k) => (S.has(k) ? false : (S.add(k), true)); DC.D.release = async (k) => S.delete(k); return S; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const fetchReal = globalThis.fetch;
function mockFetch(handler) {
  const calls = [];
  global.fetch = async (url, init = {}) => {
    assert.ok(String(url).startsWith('https://discord.com/api/v10/'), 'only Discord API addresses: ' + url);
    calls.push({ url: String(url), path: String(url).replace('https://discord.com/api/v10', ''), method: init.method, headers: init.headers || {}, body: init.body ? String(init.body) : '' });
    const r = (handler && (await handler(String(url).replace('https://discord.com/api/v10', ''), init))) || { status: 200, json: {} };
    const st = r.status || 200; return new Response(st === 204 ? null : JSON.stringify(r.json === undefined ? {} : r.json), { status: st, headers: { 'content-type': 'application/json' } });
  };
  return calls;
}
const C = { publicKey: '', botToken: 'unit-test-token', guildId: '111111111111111111', appId: '600000000000000001', ch_support: '300000000000000009', ch_mod_log: '', role_member: '400000000000000001', role_moderator: '400000000000000004' };
const USER = '500000000000000009';
// A snowflake made now, as Discord's interaction ids are
const snow = (ms) => String((BigInt(ms == null ? Date.now() : ms) - 1420070400000n) << 22n);
const IT = (type, data, extra) => Object.assign({ type, id: snow(), application_id: C.appId, token: 'itok-' + crypto.randomBytes(6).toString('hex'), guild_id: C.guildId, channel_id: '800000000000000001', data, member: { user: { id: USER, username: 'newbie' }, roles: [], permissions: '0' } }, extra || {});
const DM = (custom, extra) => Object.assign({ type: 3, id: snow(), application_id: C.appId, token: 'itok-' + crypto.randomBytes(6).toString('hex'), context: 1, channel_id: '810000000000000001', user: { id: USER, username: 'newbie' }, message: { id: '820000000000000001' }, data: { custom_id: custom, component_type: 2 } }, extra || {});

// interactions() through a fake request and response: the signature check is the real one, with a key made for the test
const KEYS = crypto.generateKeyPairSync('ed25519'); C.publicKey = KEYS.publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('hex');
async function post(it) {
  const raw = Buffer.from(JSON.stringify(it)); const ts = String(Math.floor(Date.now() / 1000)); const sig = crypto.sign(null, Buffer.concat([Buffer.from(ts), raw]), KEYS.privateKey).toString('hex');
  const hdr = { 'x-signature-ed25519': sig, 'x-signature-timestamp': ts }; const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200, status(n) { this.statusCode = n; return this; }, json(b) { resolve({ status: this.statusCode, body: b, ms: Date.now() - t0 }); return this; }, send(b) { resolve({ status: this.statusCode, body: b, ms: Date.now() - t0 }); return this; }, end() { resolve({ status: this.statusCode, body: null, ms: Date.now() - t0 }); return this; } };
    DC.interactions({ body: raw, get: (h) => hdr[String(h).toLowerCase()] }, res).catch(reject);
  });
}
// Captures console.error for one test
async function quiet(fn) { const lines = []; const keep = console.error; console.error = (...a) => lines.push(a.map(String).join(' ')); try { await fn(lines); } finally { console.error = keep; } return lines; }
async function until(cond, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await wait(10); } return cond(); }

let keepStored, keepCfg, keepBudget;
test.beforeEach(async () => { DC._reset(); await DC._idle(); useMem(); keepStored = H.stored; keepCfg = I.cfg; keepBudget = DC.D.budget; H.stored = async () => C; I.cfg = async () => C; });
test.afterEach(() => { H.stored = keepStored; I.cfg = keepCfg; DC.D.budget = keepBudget; global.fetch = fetchReal; DC._reset(); });
test.after(async () => { try { await dbm.pool.end(); } catch (e) { /* no database */ } });

// ---------- the first answer within the budget ----------
test('fast: I Agree answers with a private defer at once, then gives Member and edits that reply', () => withDb(dbQuiet, async () => {
  const calls = mockFetch((p) => (p.includes('/roles/') ? { status: 204 } : { status: 200, json: {} }));
  const it = IT(3, { custom_id: 'fs:rules' }); const r = await post(it);
  assert.deepEqual(r.body, { type: 5, data: { flags: 64 } }); assert.ok(r.ms < 1000, 'answered in ' + r.ms + ' ms');
  assert.ok(await until(() => calls.some((x) => x.path.endsWith('/messages/@original'))), 'the reply was edited');
  const put = calls.findIndex((x) => x.method === 'PUT'); const edit = calls.findIndex((x) => x.path === `/webhooks/${C.appId}/${it.token}/messages/@original`);
  assert.ok(put >= 0 && edit > put, 'role first, then the edit'); assert.match(JSON.parse(calls[edit].body).content, /You're in/);
}));
test('PING is answered at once, before the settings switch is read', async () => {
  I.cfg = async () => { throw new Error('should not be read'); };
  assert.deepEqual((await post({ type: 1, id: snow() })).body, { type: 1 });
});
test('slow handler: a private defer goes within the budget and the message answer arrives as an edit (no flags)', async () => {
  DC.D.budget = 100; const calls = mockFetch();
  DC._use('dc_slow', { components: { 'slow:': async () => { await wait(300); return { now: DC.reply('Here is your answer.') }; } } });
  const it = IT(3, { custom_id: 'slow:x' });
  const lines = await quiet(async () => {
    const r = await post(it); assert.deepEqual(r.body, { type: 5, data: { flags: 64 } }); assert.ok(r.ms < 250, 'answered in ' + r.ms + ' ms');
    assert.ok(await until(() => calls.length > 0));
  });
  assert.equal(calls.length, 1); assert.equal(calls[0].method, 'PATCH'); assert.equal(calls[0].path, `/webhooks/${C.appId}/${it.token}/messages/@original`);
  const b = JSON.parse(calls[0].body); assert.equal(b.content, 'Here is your answer.'); assert.equal(b.flags, undefined); assert.deepEqual(b.allowed_mentions, { parse: [] });
  assert.ok(lines.some((l) => /handler took over 100 ms, deferred, slow:x/.test(l)), lines.join('\n'));
  assert.ok(lines.every((l) => !l.includes(it.token)), 'the token is never logged');
});
test('slow handler that defers itself: its own later work edits the reply once', async () => {
  DC.D.budget = 50; const calls = mockFetch();
  DC._use('dc_slow', { commands: { slowcmd: { def: { description: 'x' }, run: async (ctx) => { await wait(150); return ctx.deferred(async () => 'Worked it out.'); } } } });
  const it = IT(2, { name: 'slowcmd' });
  await quiet(async () => { assert.equal((await post(it)).body.type, 5); assert.ok(await until(() => calls.length > 0)); await wait(50); });
  assert.equal(calls.length, 1); assert.equal(JSON.parse(calls[0].body).content, 'Worked it out.');
});
test('slow handler that throws: the deferred reply becomes a plain apology', async () => {
  DC.D.budget = 50; const calls = mockFetch();
  DC._use('dc_slow', { commands: { boom: { def: { description: 'x' }, run: async () => { await wait(150); throw new Error('database gone'); } } } });
  await quiet(async () => { assert.equal((await post(IT(2, { name: 'boom' }))).body.type, 5); assert.ok(await until(() => calls.length > 0)); });
  assert.equal(JSON.parse(calls[0].body).content, 'Something went wrong. Try again in a minute.');
});
test('slow autocomplete: an empty list goes within the budget and nothing follows', async () => {
  DC.D.budget = 50; const calls = mockFetch();
  DC._use('dc_slow', { commands: { look: { def: { description: 'x' }, run: async () => ({ now: DC.reply('x') }) } }, autocomplete: { look: async () => { await wait(150); return [{ name: 'a', value: 'a' }]; } } });
  await quiet(async () => { assert.deepEqual((await post(IT(4, { name: 'look', options: [{ type: 3, name: 'q', value: 'a', focused: true }] }))).body, { type: 8, data: { choices: [] } }); await wait(250); });
  assert.equal(calls.length, 0);
});

// ---------- tokens that are dead or too old ----------
test('a first answer later than 3 seconds is never followed up (the cause of the Dec 4 log)', () => withDb(dbQuiet, async () => {
  const calls = mockFetch((p) => (p.includes('/roles/') ? { status: 204 } : { status: 404, json: { message: 'Unknown Webhook', code: 10015 } }));
  H.stored = async () => { await wait(3100); return C; };
  const it = IT(3, { custom_id: 'fs:rules' });
  const lines = await quiet(async () => { const r = await post(it); assert.equal(r.body.type, 5); assert.ok(await until(() => calls.some((x) => x.method === 'PUT'))); await wait(100); });
  assert.equal(calls.filter((x) => x.path.includes('/webhooks/')).length, 0, 'no follow-up on a dead token');
  assert.ok(lines.some((l) => /follow-up not sent \(the first answer missed Discord's 3 seconds\), fs:rules/.test(l)), lines.join('\n'));
  assert.ok(lines.every((l) => !l.includes(it.token)));
}));
test('a token near 15 minutes old is never used, also when it expires while waiting in the queue', async () => {
  const calls = mockFetch();
  const old = IT(2, { name: 'x' }, { id: snow(Date.now() - 14.8 * 60000) }); DC._timing(old).first = 5;
  const lines = await quiet(async () => { assert.equal(await DC.finish(old, 'late'), null); });
  assert.equal(calls.length, 0); assert.ok(lines.some((l) => /older than 15 minutes/.test(l)));
  // A slow request holds the queue past the token's time: the edit is dropped, never sent
  let release; global.fetch = async (url, init) => { calls.push({ path: String(url), method: init.method }); if (String(url).includes('/channels/')) await new Promise((r) => { release = r; }); return new Response('{}', { status: 200 }); };
  const it = IT(2, { name: 'x' }); const t = DC._timing(it); t.first = 5;
  const busy = DC.call('GET', '/channels/1', { token: 't' }); await until(() => !!release);
  t.until = Date.now() + 30; const f = DC.finish(it, 'answer'); await wait(80); release(); await busy;
  const lines2 = await quiet(async () => { assert.equal(await f, null); });
  assert.equal(calls.filter((x) => x.path.includes('/webhooks/')).length, 0, 'never sent');
  assert.ok(lines2.some((l) => /expired while waiting/.test(l)), lines2.join('\n'));
});
test('no follow-up after a first answer with no reply to edit (message update, modal)', async () => {
  const calls = mockFetch();
  for (const type of [7, 9]) { const it = IT(3, { custom_id: 'x:y' }); DC._timing(it).first = type; await quiet(async () => { assert.equal(await DC.finish(it, 'x'), null); }); }
  assert.equal(calls.length, 0);
});
test('Unknown Webhook from Discord logs the timings, never the token', () => withDb(dbQuiet, async () => {
  mockFetch((p) => (p.includes('/roles/') ? { status: 204 } : { status: 404, json: { message: 'Unknown Webhook', code: 10015 } }));
  const it = IT(3, { custom_id: 'fs:rules' });
  const lines = await quiet(async (ls) => { await post(it); assert.ok(await until(() => ls.some((l) => /token refused/.test(l)))); });
  assert.ok(lines.some((l) => /Interaction: Discord said Unknown Webhook/.test(l)));
  assert.ok(lines.some((l) => /token refused: fs:rules, first answer type 5 after \d+ ms, follow-up \d+ s after it arrived/.test(l)), lines.join('\n'));
  assert.ok(lines.every((l) => !l.includes(it.token)));
}));

// ---------- a fast first answer that leaves no reply to edit (the coordinator's check of the Dec 4 log) ----------
test('fast answers of type 6, 7 or 9 with later work never edit @original (a panel posted with send() would be overwritten)', async () => {
  const calls = mockFetch(); const done = [];
  const mk = (type) => async (ctx) => ({ now: { type, data: type === 9 ? { custom_id: 'm', title: 'T', components: [] } : type === 7 ? { content: 'updated' } : undefined }, later: async () => { done.push(await DC.finish(ctx.it, 'answer')); } });
  DC._use('dc_fast', { commands: { modal: { def: { description: 'x' }, run: mk(9) } }, components: { 'fast:upd': mk(7), 'fast:def': mk(6) } });
  const lines = await quiet(async () => {
    for (const it of [IT(3, { custom_id: 'fast:upd' }, { message: { id: '820000000000000002' } }), IT(3, { custom_id: 'fast:def' }, { message: { id: '820000000000000002' } }), IT(2, { name: 'modal' })]) {
      const r = await post(it); assert.ok([6, 7, 9].includes(r.body.type), 'answered with its own type, fast: ' + r.ms + ' ms');
    }
    assert.ok(await until(() => done.length === 3));
  });
  assert.equal(calls.length, 0, 'no PATCH to @original after 6, 7 or 9');
  assert.equal(lines.filter((l) => /follow-up not sent \(the first answer has no reply to edit\)/.test(l)).length, 3, lines.join('\n'));
});
test('a fast refusal (type 4) with later work edits its own reply, which Discord allows', async () => {
  const calls = mockFetch();
  DC._use('dc_fast', { components: { 'fast:': async (ctx) => ({ now: DC.reply('No.'), later: async () => { await DC.finish(ctx.it, 'Still no.'); } }) } });
  const it = IT(3, { custom_id: 'fast:x' }); assert.equal((await post(it)).body.type, 4); assert.ok(await until(() => calls.length > 0));
  assert.equal(calls[0].path, `/webhooks/${C.appId}/${it.token}/messages/@original`);
});

// ---------- Close Ticket: the private reply lives in the thread it locks ----------
const TH = '810000000000000555';
const ticketDb = (state) => ({ one: async (sql) => (/SELECT \* FROM discord_tickets/.test(sql) ? { thread_id: TH, channel_id: C.ch_support, discord_id: USER, name: 'Ticket', status: 'open' } : /UPDATE discord_tickets SET status='closed'/.test(sql) ? (state.closed = true, { thread_id: TH }) : null), q: dbQuiet.q, all: dbQuiet.all });
// Discord as seen on Dec 4: once the thread is archived and locked, the interaction's reply in it can no longer be edited (10015)
const lockingDiscord = (st, archive) => (p, init) => {
  if (init.method === 'GET' && p.startsWith(`/channels/${TH}/messages`)) return { json: p.includes('after=0') ? [{ id: '900000000000000001', author: { id: USER }, content: 'help', attachments: [], timestamp: new Date().toISOString() }] : [] };
  if (init.method === 'PATCH' && p === `/channels/${TH}`) { if (archive === 403) return { status: 403, json: { message: 'Missing Permissions', code: 50013 } }; st.locked = true; return { json: {} }; }
  if (p.startsWith('/webhooks/') && st.locked) return { status: 404, json: { message: 'Unknown Webhook', code: 10015 } };
  return { json: { id: '1' } };
};
test('Close Ticket: the reply is edited before the thread is archived and locked, never after (reproduces Dec 4)', () => { const st = {}; return withDb(ticketDb(st), async () => {
  const calls = mockFetch(lockingDiscord(st)); const it = IT(3, { custom_id: 'tk:close' }, { channel_id: TH });
  const lines = await quiet(async () => { const r = await post(it); assert.deepEqual(r.body, { type: 5, data: { flags: 64 } }); assert.ok(await until(() => st.locked)); await wait(100); });
  const edits = calls.filter((x) => x.path.startsWith('/webhooks/')); const arch = calls.findIndex((x) => x.method === 'PATCH' && x.path === `/channels/${TH}`);
  assert.equal(edits.length, 1, 'one edit'); assert.ok(calls.indexOf(edits[0]) < arch, 'the reply is edited first, then the thread is locked');
  assert.equal(edits[0].path, `/webhooks/${C.appId}/${it.token}/messages/@original`); assert.equal(JSON.parse(edits[0].body).content, 'Ticket closed.');
  assert.deepEqual(JSON.parse(calls[arch].body), { archived: true, locked: true }); assert.ok(st.closed, 'transcript saved');
  assert.ok(lines.every((l) => !/Unknown Webhook/.test(l)), lines.join('\n'));
}); });
test('Close Ticket: when the archive is refused the thread stays open, so the reply is edited again with the note', () => { const st = {}; return withDb(ticketDb(st), async () => {
  const calls = mockFetch(lockingDiscord(st, 403)); const it = IT(3, { custom_id: 'tk:close' }, { channel_id: TH });
  await quiet(async () => { await post(it); assert.ok(await until(() => calls.filter((x) => x.path.startsWith('/webhooks/')).length === 2)); });
  const edits = calls.filter((x) => x.path.startsWith('/webhooks/')).map((x) => JSON.parse(x.body).content);
  assert.deepEqual(edits, ['Ticket closed.', 'Ticket closed. The thread could not be archived: the bot needs Manage Threads.']);
}); });

// ---------- the right answer type ----------
test('an answer type that does not fit the interaction is replaced before Discord sees it', async () => {
  DC._use('dc_bad', { commands: { upd: { def: { description: 'x' }, run: async () => ({ now: { type: 7, data: { content: 'x' } } }) } }, components: { 'bad:': async () => ({ now: { type: 8, data: { choices: [] } } }) } });
  await quiet(async () => {
    assert.equal((await post(IT(2, { name: 'upd' }))).body.data.content, 'Something went wrong. Try again in a minute.');
    assert.equal((await post(IT(3, { custom_id: 'bad:1' }))).body.type, 4);
  });
  await quiet(async () => { assert.deepEqual(DC.fit({ type: 4 }, { now: DC.reply('x') }).now, { type: 8, data: { choices: [] } }); });
  assert.equal(DC.fit({ type: 3 }, { now: { type: 7, data: {} } }).now.type, 7, 'a message update fits a button');
});

// ---------- DMs ----------
test('DM: the ticket follow-up Yes and No reach dc_help with the user from it.user and update the DM message', () => withDb({ one: async (sql) => (/FROM discord_tickets/.test(sql) && /SELECT discord_id/.test(sql) ? { discord_id: USER } : /UPDATE discord_tickets/.test(sql) ? { thread_id: '1' } : null), q: dbQuiet.q, all: dbQuiet.all }, async () => {
  const out = await post(DM('hlp:y:700000000000000001'));
  assert.equal(out.body.type, 7, 'the DM message is updated in place'); assert.match(out.body.data.embeds[0].description, /Glad it is sorted/); assert.deepEqual(out.body.data.components, []);
  assert.ok(DC.inDm(DM('hlp:y:1')));
}));
test('DM: someone else\'s click is refused by dc_help; every other button, command or context from a DM is refused by the core', () => withDb({ one: async (sql) => (/SELECT discord_id/.test(sql) ? { discord_id: '500000000000000777' } : null), q: dbQuiet.q, all: dbQuiet.all }, async () => {
  const calls = mockFetch();
  assert.match((await post(DM('hlp:n:700000000000000001'))).body.data.content, /Only the person who opened the ticket/);
  for (const id of ['fs:rules', 'fs:ticket', 'tk:close', 'eng:q:20261202:0:1', 'live:ping', 'safety:dismiss:1']) assert.match((await post(DM(id))).body.data.content, /only works in the FundedSky server/, id);
  assert.match((await post({ type: 2, id: snow(), application_id: C.appId, token: 't', user: { id: USER }, data: { name: 'account' } })).body.data.content, /only works in the FundedSky server/, 'commands');
  assert.match((await post(DM('hlp:y:700000000000000001', { context: 0 }))).body.data.content, /only works in the FundedSky server/, 'a guild context with no guild');
  assert.equal(calls.length, 0, 'nothing sent to Discord');
}));
test('DM: a slow DM button gets a defer, the DM message is updated with the bot token and the reply says Done', () => withDb({ one: async (sql) => { if (/SELECT discord_id/.test(sql)) { await wait(150); return { discord_id: USER }; } return /UPDATE/.test(sql) ? { thread_id: '1' } : null; }, q: dbQuiet.q, all: dbQuiet.all }, async () => {
  DC.D.budget = 50; const calls = mockFetch(); const it = DM('hlp:n:700000000000000001');
  await quiet(async () => { assert.equal((await post(it)).body.type, 5); assert.ok(await until(() => calls.length >= 2)); });
  assert.equal(calls[0].method, 'PATCH'); assert.equal(calls[0].path, '/channels/810000000000000001/messages/820000000000000001'); assert.equal(calls[0].headers.Authorization, 'Bot unit-test-token');
  assert.match(JSON.parse(calls[0].body).embeds[0].description, /open a new ticket/);
  assert.equal(calls[1].path, `/webhooks/${C.appId}/${it.token}/messages/@original`); assert.equal(JSON.parse(calls[1].body).content, 'Done.');
}));
test('plugins: dm may list only the plugin\'s own components', () => {
  const run = async () => ({ now: DC.reply('x') });
  assert.throws(() => DC._use('dc_d1', { components: { 'd1:': run }, dm: ['other:'] }), /own component prefixes/);
  assert.throws(() => DC._use('dc_d2', { components: { 'd2:': run }, dm: 'd2:' }), /own component prefixes/);
  DC._use('dc_d3', { components: { 'd3:': run }, dm: ['d3:'] });
  assert.deepEqual(DC.plugins().get('help').dm, ['hlp:']);
});

// ---------- on the database: the real ticket row ----------
const THREAD = '799000000000000' + String(crypto.randomInt(100, 999));
test('database: a DM Yes is saved on the ticket once; a second click says it already has the answer', { skip: !DB_OK && 'set DATABASE_URL to a local fs or fs_<lane> database' }, async () => {
  await dbm.q("INSERT INTO discord_tickets(thread_id, channel_id, discord_id, name, status, closed_at, transcript) VALUES($1,'300000000000000009',$2,'Ticket test','closed',now(),$3::jsonb)", [THREAD, USER, JSON.stringify({ v: 1, messages: [], meta: { followup: { sentAt: new Date().toISOString() } } })]);
  try {
    assert.match((await post(DM('hlp:y:' + THREAD))).body.data.embeds[0].description, /Glad it is sorted/);
    assert.match((await post(DM('hlp:n:' + THREAD))).body.data.embeds[0].description, /already have your answer/);
    assert.equal((await dbm.one('SELECT transcript FROM discord_tickets WHERE thread_id=$1', [THREAD])).transcript.meta.followup.answer, 'up');
  } finally { await dbm.q('DELETE FROM discord_tickets WHERE thread_id=$1', [THREAD]); }
});

// ---------- end to end on a running lane ----------
function req(base, method, path, body, headers) {
  const u = new URL(base + path);
  return new Promise((resolve, reject) => { const t0 = Date.now(); const r = http.request({ host: u.hostname, port: u.port, path: u.pathname, method, headers: Object.assign({ 'content-type': 'application/json' }, headers || {}) }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, text: b, ms: Date.now() - t0 })); }); r.on('error', reject); if (body) r.write(body); r.end(); });
}
test('end to end: signed I Agree, a DM Yes held up by a locked row (deferred, then edited), and a DM button from the wrong person', { skip: !(E2E && STANDIN) && 'set DC_E2E and DC_STANDIN_PORT (see the top of this file)' }, async () => {
  const SEEN = []; const srv = http.createServer((rq, rs) => { let b = ''; rq.on('data', (d) => { b += d; }); rq.on('end', () => { SEEN.push({ method: rq.method, path: rq.url.replace(/^\/api\/v10/, ''), auth: rq.headers.authorization || '', body: b ? JSON.parse(b) : null }); rs.writeHead(rq.method === 'PUT' ? 204 : 200, { 'content-type': 'application/json' }); rs.end(rq.method === 'PUT' ? undefined : '{"id":"1"}'); }); });
  await new Promise((r) => srv.listen(STANDIN, '127.0.0.1', r));
  const lanePort = new URL(E2E).port; const host = { host: `fundedsky.localhost:${lanePort}` };
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519'); const pub = publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('hex');
  const hadRow = await dbm.one("SELECT id, config, enabled FROM integrations WHERE id='discord'"); const hadSince = await dbm.one("SELECT v FROM kv WHERE k='discord.since'");
  await I.save('discord', { config: { publicKey: pub, botToken: C.botToken, guildId: C.guildId, appId: C.appId, role_member: C.role_member }, enabled: true }, null);
  const send = async (it) => { const raw = JSON.stringify(it); const ts = String(Math.floor(Date.now() / 1000)); const sig = crypto.sign(null, Buffer.concat([Buffer.from(ts), Buffer.from(raw)]), privateKey).toString('hex');
    const r = await req(E2E, 'POST', '/discord/interactions', raw, Object.assign({}, host, { 'x-signature-ed25519': sig, 'x-signature-timestamp': ts })); return { status: r.status, ms: r.ms, json: r.status === 200 ? JSON.parse(r.text) : null }; };
  const edits = (it) => SEEN.filter((s) => s.method === 'PATCH' && s.path === `/webhooks/${C.appId}/${it.token}/messages/@original`);
  const lock = new (require('pg').Client)({ connectionString: process.env.DATABASE_URL });
  await dbm.q("INSERT INTO discord_tickets(thread_id, channel_id, discord_id, name, status, closed_at, transcript) VALUES($1,'300000000000000009',$2,'Ticket test','closed',now(),$3::jsonb)", [THREAD, USER, JSON.stringify({ v: 1, messages: [], meta: { followup: { sentAt: new Date().toISOString() } } })]);
  try {
    let on = false; for (let i = 0; i < 40 && !on; i++) { const r = await send(IT(3, { custom_id: 'zz:none' })); on = r.status === 200 && /no longer in use/.test((r.json.data || {}).content || ''); if (!on) await wait(500); }
    assert.ok(on, 'the lane answers signed interactions with the test setup');
    const agree = IT(3, { custom_id: 'fs:rules' }, { member: { user: { id: '500000000000000123', username: 'e2e' }, roles: [] } });
    const a = await send(agree); assert.deepEqual(a.json, { type: 5, data: { flags: 64 } }); assert.ok(a.ms < 1500, 'I Agree answered in ' + a.ms + ' ms');
    assert.ok(await until(() => edits(agree).length > 0, 5000), 'I Agree reply edited'); assert.match(edits(agree)[0].body.content, /You're in/);
    assert.ok(SEEN.some((s) => s.method === 'PUT' && s.path === `/guilds/${C.guildId}/members/500000000000000123/roles/${C.role_member}` && s.auth === 'Bot ' + C.botToken), 'Member given with the bot token');
    // Hold the ticket row so dc_help's UPDATE waits: the server must still answer inside Discord's 3 seconds
    await lock.connect(); await lock.query('BEGIN'); await lock.query('SELECT 1 FROM discord_tickets WHERE thread_id=$1 FOR UPDATE', [THREAD]);
    const yes = DM('hlp:y:' + THREAD); const y = await send(yes);
    assert.deepEqual(y.json, { type: 5, data: { flags: 64 } }, 'deferred while the row is held'); assert.ok(y.ms < 2800, 'answered in ' + y.ms + ' ms');
    await wait(300); await lock.query('ROLLBACK');
    assert.ok(await until(() => edits(yes).length > 0, 5000), 'the deferred reply was edited after the row was free');
    assert.ok(SEEN.some((s) => s.method === 'PATCH' && s.path === '/channels/810000000000000001/messages/820000000000000001' && /Glad it is sorted/.test(s.body.embeds[0].description)), 'the DM message updated');
    assert.equal(edits(yes)[0].body.content, 'Done.');
    assert.equal((await dbm.one('SELECT transcript FROM discord_tickets WHERE thread_id=$1', [THREAD])).transcript.meta.followup.answer, 'up');
    const other = await send(DM('hlp:n:' + THREAD, { user: { id: '500000000000000777' } })); assert.match(other.json.data.content, /Only the person who opened the ticket/);
    const dmRules = await send(DM('fs:rules')); assert.match(dmRules.json.data.content, /only works in the FundedSky server/);
  } finally {
    try { await lock.end(); } catch (e) { /* not connected */ }
    await dbm.q('DELETE FROM discord_tickets WHERE thread_id=$1', [THREAD]);
    await dbm.q("DELETE FROM auto_sent WHERE key=$1", ['dc:agreed:' + DC.idKey('500000000000000123')]);
    if (hadRow) await dbm.q("UPDATE integrations SET config=$1, enabled=$2 WHERE id='discord'", [hadRow.config, hadRow.enabled]); else await dbm.q("DELETE FROM integrations WHERE id='discord'");
    if (!hadSince) await dbm.q("DELETE FROM kv WHERE k='discord.since'");
    srv.close();
  }
});
