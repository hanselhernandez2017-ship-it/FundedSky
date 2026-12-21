#!/usr/bin/env node
// Tests for server/discord.js. fetch is mocked: nothing here ever reaches Discord.
//
//   node --test tools/qa/discord.test.js                                                          unit tests only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/discord.test.js   also once() on the database
//
// Covers: the Ed25519 signature check, the OAuth state (tied to the session, user and time, used once), role-sync decisions,
// opt-in vs anonymous payout and Just Funded posts (and that the anonymous certificate carries no name or ID), de-dup with once(),
// 429 handling, the rules button (Member role, "You're in", already-have-access), the ticket button and the rule-change summary.
// Database tests run only against a local database (localhost, named fs or fs_<lane>), never in production or on Railway, and
// remove their auto_sent rows at the end.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
delete process.env.DISCORD_API_BASE;

const DC = require('../../server/discord');
const I = require('../../server/integrations');
const core = require('../../server/core');
I.seen = async () => {};
core.audit = async () => {};
DC.D.sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20)));
// Swap database calls for a test (restored after): stubs { one, q, all } get (sql, params)
const dbm = require('../../server/db');
async function withDb(stubs, fn) { const keep = { one: dbm.one, q: dbm.q, all: dbm.all }; Object.assign(dbm, stubs); try { return await fn(); } finally { Object.assign(dbm, keep); } }
const dbQuiet = { one: async () => null, q: async () => ({ rowCount: 0 }), all: async () => [] };
const memClaims = () => { const S = new Set(); return { claim: async (k) => (S.has(k) ? false : (S.add(k), true)), release: async (k) => S.delete(k), S }; };
const useMem = () => { const m = memClaims(); DC.D.claim = m.claim; DC.D.release = m.release; return m; };

// A fetch stand-in: answers from a list of handlers, records every call. Refuses any address that is not Discord's API.
function mockFetch(handler) {
  const calls = [];
  global.fetch = async (url, init = {}) => {
    assert.ok(String(url).startsWith('https://discord.com/api/v10/'), 'only Discord API addresses: ' + url);
    const body = init.body instanceof FormData ? init.body : init.body ? String(init.body) : '';
    calls.push({ url: String(url), method: init.method, headers: init.headers || {}, body });
    const r = await handler(String(url).replace('https://discord.com/api/v10', ''), init, calls.length);
    const st = r.status || 200; const text = r.json === undefined ? '' : JSON.stringify(r.json);
    return new Response(st === 204 ? null : text, { status: st, headers: Object.assign({ 'content-type': 'application/json' }, r.headers || {}) });
  };
  return calls;
}
const C = { botToken: 'unit-test-token', guildId: '111111111111111111', appId: '600000000000000001', ch_support: '300000000000000009', ch_mod_log: '', ch_payouts: '300000000000000002', role_member: '400000000000000001', role_evaluation: '400000000000000002', role_funded: '400000000000000003', role_moderator: '400000000000000004' };

// ---------- signatures ----------
test('signature: a valid Ed25519 signature on timestamp + raw body passes; any change fails', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('hex');
  const body = Buffer.from('{"type":1}'); const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.sign(null, Buffer.concat([Buffer.from(ts), body]), privateKey).toString('hex');
  assert.equal(DC.verify(pub, sig, ts, body), true);
  assert.equal(DC.verify(pub, sig, ts, Buffer.from('{"type":2}')), false, 'changed body');
  assert.equal(DC.verify(pub, sig, String(Number(ts) + 1), body), false, 'changed timestamp');
  const other = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('hex');
  assert.equal(DC.verify(other, sig, ts, body), false, 'another key');
  assert.equal(DC.verify(pub, 'zz' + sig.slice(2), ts, body), false, 'not hex');
  assert.equal(DC.verify(pub, '', ts, body), false, 'no signature');
  assert.equal(DC.verify('', sig, ts, body), false, 'no public key');
});

// ---------- OAuth state ----------
test('OAuth state: only the same session and user, within 10 minutes, untouched', () => {
  const st = DC.makeState('sess-a', 20294);
  assert.ok(DC.checkState(st, 'sess-a', 20294), 'same session');
  assert.equal(DC.checkState(st, 'sess-b', 20294), null, 'another session');
  assert.equal(DC.checkState(st, 'sess-a', 20295), null, 'another user');
  assert.equal(DC.checkState(st, '', 20294), null, 'no session');
  assert.equal(DC.checkState(st.slice(0, -1) + (st.endsWith('0') ? '1' : '0'), 'sess-a', 20294), null, 'tampered');
  assert.equal(DC.checkState(DC.makeState('sess-a', 20294, Date.now() - 11 * 60000), 'sess-a', 20294), null, 'expired');
  assert.equal(DC.checkState('garbage', 'sess-a', 20294), null);
});
test('OAuth state: a second use of the same state is refused (claimed once)', async () => {
  const m = useMem(); const nonce = DC.checkState(DC.makeState('s', 1), 's', 1);
  assert.equal(await m.claim('dcstate:' + nonce), true); assert.equal(await m.claim('dcstate:' + nonce), false);
});

// ---------- role sync decisions ----------
test('role sync: Member for everyone linked, Evaluation and Funded Trader by open accounts, nothing when banned', () => {
  // the phase-1 roles only (the phase-2 roles: tools/qa/dc_roles.test.js)
  const B3 = ['member', 'evaluation', 'funded'];
  assert.deepEqual(DC.decide({ status: 'active', ev: false, fu: false }, B3), { member: true, evaluation: false, funded: false });
  assert.deepEqual(DC.decide({ status: 'active', ev: true, fu: false }, B3), { member: true, evaluation: true, funded: false });
  assert.deepEqual(DC.decide({ status: 'active', ev: false, fu: true }, B3), { member: true, evaluation: false, funded: true }, 'funded with no evaluation left drops Evaluation');
  assert.deepEqual(DC.decide({ status: 'active', ev: true, fu: true }, B3), { member: true, evaluation: true, funded: true });
  assert.deepEqual(DC.decide({ status: 'suspended', ev: true, fu: true }, B3), { member: true, evaluation: false, funded: false });
  assert.deepEqual(DC.decide({ status: 'banned', ev: true, fu: true }, B3), { member: false, evaluation: false, funded: false });
});

// ---------- payout and Just Funded posts ----------
const CAT = { plans: [{ id: 'prime', short: 'Prime', kind: 'evaluation' }, { id: 'instant', short: 'Instant', kind: 'funded' }] };
test('payout post: opted in mentions the trader; anonymous names no one', () => {
  const p = { amount: 2350 }; const a = { size: 50000, plan: 'prime', kind: 'funded' };
  const named = DC.payoutMessage(p, a, { discord_id: '500000000000000001', discord_share_wins: true }, CAT);
  assert.equal(named.named, true); assert.equal(named.mention, '500000000000000001');
  assert.match(named.json.embeds[0].description, /^<@500000000000000001> was paid \*\*\$2,350\*\* from a \$50K Prime funded account/);
  for (const u of [{ discord_id: '500000000000000001', discord_share_wins: false }, { discord_id: null, discord_share_wins: true }, {}]) {
    const anon = DC.payoutMessage(p, a, u, CAT); const txt = JSON.stringify(anon.json);
    assert.equal(anon.named, false); assert.equal(anon.mention, null); assert.ok(!/<@/.test(txt), 'no mention'); assert.match(anon.json.embeds[0].description, /^A FundedSky trader was paid/);
  }
  assert.equal(named.json.embeds[0].title, 'Payout Sent'); assert.equal(named.json.embeds[0].color, 0x7CC4FF);
  assert.deepEqual(named.json.embeds[0].fields.map((f) => f.name), ['Amount', 'Account Size', 'Plan']);
});
test('Just Funded post: same opt-in rule', () => {
  const a = { size: 100000, plan: 'prime' };
  assert.match(DC.fundedMessage(a, { discord_id: '500000000000000001', discord_share_wins: true }, CAT).json.embeds[0].description, /^<@500000000000000001> passed the \$100K Prime Evaluation and is now funded/);
  const anon = DC.fundedMessage(a, { discord_id: '500000000000000001', discord_share_wins: false }, CAT);
  assert.match(anon.json.embeds[0].description, /^A FundedSky trader passed a \$100K Prime Evaluation/); assert.equal(anon.mention, null); assert.equal(anon.json.embeds[0].title, 'Just Funded');
});
test('anonymous certificate: the picture does not change with the name or the certificate ID (neither is drawn)', () => {
  const certs = require('../../server/certs');
  const mk = (name, id) => ({ d: { kind: 'payout', amount: '$2,350', what: '$50K Funded Account', name, first: name.split(' ')[0], date: 'December 3, 2026', id, host: 'fundedsky.com' } });
  assert.equal(certs.pngSvg(mk('Alex R.', 'CF-O-AAAAAAAAAAAA'), true), certs.pngSvg(mk('Jordan Q.', 'CF-O-BBBBBBBBBBBB'), true));
  assert.notEqual(certs.pngSvg(mk('Alex R.', 'CF-O-AAAAAAAAAAAA'), false), certs.pngSvg(mk('Jordan Q.', 'CF-O-BBBBBBBBBBBB'), false), 'the named one does');
  const png = certs.png(mk('Alex R.', 'CF-O-AAAAAAAAAAAA'), true); assert.equal(png.subarray(1, 4).toString(), 'PNG');
});

// ---------- once() ----------
test('once(): the same key posts once; a failure Discord may recover from is given back and posted on the next try', async () => {
  const m = useMem(); let sent = 0;
  assert.equal(await DC.postOnce('dc:payout:PO-1', 't', async () => { sent++; }), 'posted');
  assert.equal(await DC.postOnce('dc:payout:PO-1', 't', async () => { sent++; }), 'dup');
  assert.equal(sent, 1);
  assert.equal(await DC.postOnce('dc:payout:PO-2', 't', async () => { throw new DC.DiscordError(503, { message: 'down' }); }), 'failed');
  assert.equal(m.S.has('dc:payout:PO-2'), false, 'given back');
  assert.equal(await DC.postOnce('dc:payout:PO-2', 't', async () => { sent++; }), 'posted'); assert.equal(sent, 2);
  assert.equal(await DC.postOnce('dc:payout:PO-3', 't', async () => { throw new DC.DiscordError(403, { message: 'Missing Permissions', code: 50013 }); }), 'failed');
  assert.equal(m.S.has('dc:payout:PO-3'), true, 'a refusal is not retried every 15 minutes');
  assert.equal(await DC.postOnce('dc:payout:PO-4', 't', async () => { throw new TypeError('fetch failed'); }), 'failed');
  assert.equal(m.S.has('dc:payout:PO-4'), false, 'no answer: retried');
});
test('once() on the database: a second claim of the same key is refused', { skip: !DB_OK && 'set DATABASE_URL to a local fs_<lane> database' }, async () => {
  const A = require('../../server/automations'); const db = require('../../server/db'); const key = 'dc:qa-test:' + crypto.randomBytes(6).toString('hex');
  try { assert.equal(await A.once(key), true); assert.equal(await A.once(key), false); } finally { await db.q('DELETE FROM auto_sent WHERE key=$1', [key]); }
});

// ---------- 429 ----------
test('429: waits Retry-After and sends again, then succeeds', async () => {
  let n = 0; const calls = mockFetch(() => (++n === 1 ? { status: 429, json: { message: 'rate limited', retry_after: 0.01, global: false } } : { status: 200, json: { id: '1' } }));
  const r = await DC.call('POST', '/channels/300000000000000002/messages', { token: 'unit-test-token', json: { content: 'x' } });
  assert.deepEqual(r, { id: '1' }); assert.equal(calls.length, 2);
  assert.equal(calls[0].headers.Authorization, 'Bot unit-test-token');
});
test('429: the Retry-After header works without a body', async () => {
  let n = 0; const calls = mockFetch(() => (++n === 1 ? { status: 429, headers: { 'retry-after': '0.01' } } : { status: 204 }));
  await DC.call('PUT', '/guilds/111111111111111111/members/5/roles/4', { token: 't' }); assert.equal(calls.length, 2);
});
test('429: after repeated limits it gives up with a retryable error', async () => {
  const calls = mockFetch(() => ({ status: 429, json: { retry_after: 0.01 } }));
  await assert.rejects(DC.call('GET', '/users/@me', { token: 't' }), (e) => e instanceof DC.DiscordError && e.status === 429 && DC.retryable(e));
  assert.equal(calls.length, 4);
});
test('client: requests run one at a time, a 4xx is not retried, and only Discord API paths are allowed', async () => {
  let live = 0, max = 0; mockFetch(async () => { live++; max = Math.max(max, live); await new Promise((r) => setTimeout(r, 5)); live--; return { status: 200, json: {} }; });
  await Promise.all([1, 2, 3, 4].map(() => DC.call('GET', '/users/@me', { token: 't' }))); assert.equal(max, 1);
  const calls = mockFetch(() => ({ status: 403, json: { message: 'Missing Access', code: 50001 } }));
  await assert.rejects(DC.call('GET', '/channels/1', { token: 't' }), (e) => e.status === 403 && !DC.retryable(e)); assert.equal(calls.length, 1);
  await assert.rejects(DC.call('GET', 'https://evil.example/x', { token: 't' })); await assert.rejects(DC.call('GET', '/../../x', { token: 't' }));
});
test('client: certificate PNGs go up as multipart with payload_json', async () => {
  const calls = mockFetch(() => ({ status: 200, json: { id: '1' } }));
  await DC.call('POST', '/channels/3/messages', { token: 't', json: { embeds: [] }, files: [{ name: 'certificate.png', type: 'image/png', data: Buffer.from('png') }] });
  const fd = calls[0].body; assert.ok(fd instanceof FormData); assert.ok(fd.get('files[0]')); assert.deepEqual(JSON.parse(fd.get('payload_json')).attachments, [{ id: 0, filename: 'certificate.png' }]);
});

// ---------- interactions ----------
const IT = (custom, roles) => ({ type: 3, id: '9', application_id: C.appId, token: 'itok', guild_id: C.guildId, data: { custom_id: custom }, member: { user: { id: '500000000000000009', username: 'newbie' }, roles } });
test('interactions: PING, wrong server, bot switched off, /link', async () => {
  assert.deepEqual((await DC.handle(C, { type: 1 }, false)).now, { type: 1 }, 'PING is answered even while switched off');
  assert.match((await DC.handle(C, Object.assign(IT('fs:rules', []), { guild_id: '999999999999999999' }), true)).now.data.content, /only works in the FundedSky server/);
  assert.match((await DC.handle(C, IT('fs:rules', []), false)).now.data.content, /switched off/);
  const l = (await DC.handle(C, { type: 2, guild_id: C.guildId, member: { user: { id: '5' } }, data: { name: 'link' } }, true)).now;
  assert.equal(l.type, 4); assert.equal(l.data.flags, 64); assert.match(l.data.content, /\/settings\?tab=profile$/);
});
test('rules button: gives Member and says "You\'re in. Welcome to FundedSky."; clicking again says they already have access', () => withDb(dbQuiet, async () => {
  // Deterministic: its own member id and interaction token, an idle client queue first, and calls picked by address, not by position
  await DC._idle(); useMem();
  const uid = '5' + String(crypto.randomInt(1e9)).padStart(9, '0') + '00000000'; const itok = 'itok-' + crypto.randomBytes(8).toString('hex');
  const it = (roles) => ({ type: 3, id: '9', application_id: C.appId, token: itok, guild_id: C.guildId, data: { custom_id: 'fs:rules' }, member: { user: { id: uid, username: 'newbie' }, roles } });
  const calls = mockFetch(() => ({ status: 204 }));
  const out = await DC.handle(C, it([]), true); assert.deepEqual(out.now, { type: 5, data: { flags: 64 } });
  await out.later();
  const put = calls.filter((x) => x.url.includes(`/members/${uid}/roles/`)); const patch = calls.filter((x) => x.url.includes(`/${itok}/`));
  assert.equal(put.length, 1); assert.equal(put[0].method, 'PUT'); assert.match(put[0].url, new RegExp(`/guilds/111111111111111111/members/${uid}/roles/400000000000000001$`));
  assert.equal(patch.length, 1); assert.equal(patch[0].method, 'PATCH'); assert.match(patch[0].url, new RegExp(`/webhooks/600000000000000001/${itok}/messages/@original$`)); assert.equal(patch[0].headers.Authorization, undefined);
  assert.ok(calls.indexOf(put[0]) < calls.indexOf(patch[0]), 'role first, then the reply');
  assert.equal(JSON.parse(patch[0].body).content, "You're in. Welcome to FundedSky. Staff never DM you first — report anyone who does.");
  const again = await DC.handle(C, it(['400000000000000001']), true);
  assert.equal(again.later, undefined); assert.equal(again.now.type, 4); assert.equal(again.now.data.flags, 64); assert.match(again.now.data.content, /already have access/);
}));
test('rules button: Discord refusing the role gives a plain message, never a crash', async () => {
  await DC._idle(); useMem(); const calls = mockFetch((p, init) => (init.method === 'PUT' ? { status: 403, json: { message: 'Missing Permissions', code: 50013 } } : { status: 200, json: {} }));
  const out = await DC.handle(C, IT('fs:rules', []), true); await out.later();
  const reply = calls.filter((x) => x.method === 'PATCH' && x.url.includes('/itok/')); assert.equal(reply.length, 1);
  assert.match(JSON.parse(reply[0].body).content, /could not give you access/);
});
test('ticket button: a private thread in Support, the trader added, Moderators pinged; a second click within 10 minutes is refused', async () => {
  useMem(); const calls = mockFetch((p) => (/\/threads$/.test(p) ? { status: 201, json: { id: '800000000000000001' } } : /messages$/.test(p) ? { status: 200, json: { id: '1' } } : /@original$/.test(p) ? { status: 200, json: {} } : { status: 204 }));
  const out = await DC.handle(C, IT('fs:ticket', []), true); assert.equal(out.now.type, 5); await out.later();
  const th = JSON.parse(calls[0].body); assert.equal(th.type, 12); assert.equal(th.invitable, false); assert.match(calls[0].url, /\/channels\/300000000000000009\/threads$/);
  assert.match(calls[1].url, /\/channels\/800000000000000001\/thread-members\/500000000000000009$/);
  const msg = JSON.parse(calls[2].body); assert.match(msg.content, /<@&400000000000000004>/); assert.deepEqual(msg.allowed_mentions, { parse: [], users: ['500000000000000009'], roles: ['400000000000000004'] });
  assert.match(JSON.parse(calls[3].body).content, /Your ticket is open: <#800000000000000001>/);
  assert.match((await DC.handle(C, IT('fs:ticket', []), true)).now.data.content, /opened a ticket a few minutes ago/);
});

test('auto_sent keys never hold the Discord user id (rules agreement, ticket limit)', () => withDb(dbQuiet, async () => {
  const m = useMem(); mockFetch((p) => (/\/threads$/.test(p) ? { status: 201, json: { id: '800000000000000001' } } : { status: p.includes('@original') || p.endsWith('/messages') ? 200 : 204, json: {} }));
  await (await DC.handle(C, IT('fs:rules', []), true)).later(); await (await DC.handle(C, IT('fs:ticket', []), true)).later();
  const keys = [...m.S]; assert.ok(keys.some((k) => k.startsWith('dc:agreed:')) && keys.some((k) => k.startsWith('dc:ticket:')), keys.join(' '));
  assert.ok(keys.every((k) => !k.includes('500000000000000009')), keys.join(' '));
  assert.ok(keys.includes('dc:agreed:' + DC.idKey('500000000000000009')));
}));

// ---------- secrets never logged ----------
test('logs: an interaction follow-up that fails never logs the interaction token', async () => {
  const tok = 'aW50ZXJhY3Rpb246OTk5OnNlY3JldA.SECRET-interaction-token_123';
  assert.equal(DC.safePath(`/webhooks/600000000000000001/${tok}/messages/@original`), '/webhooks/600000000000000001/…');
  assert.equal(DC.safePath('/channels/3/messages'), '/channels/3/messages');
  assert.equal(new DC.DiscordError(500, null, `/webhooks/1/${tok}/messages/@original`).path, '/webhooks/1/…');
  const logged = []; const keep = console.error; console.error = (...a) => logged.push(a.map(String).join(' '));
  try {
    useMem(); mockFetch((p, init) => (init.method === 'PUT' ? { status: 204 } : { status: 404, json: { message: 'Unknown Webhook', code: 10015 } }));
    const it = Object.assign(IT('fs:rules', []), { token: tok });
    await withDb(dbQuiet, async () => { await (await DC.handle(C, it, true)).later().catch((e) => logged.push(String(e && e.path) + ' ' + String(e && e.message))); });
    mockFetch(() => ({ status: 500, json: { message: 'boom' } }));
    await DC.call('PATCH', `/webhooks/600000000000000001/${tok}/messages/@original`, { auth: 'none', json: {} }).catch((e) => { logged.push(String(e.path)); });
  } finally { console.error = keep; }
  assert.ok(logged.length > 0, 'something was logged');
  assert.ok(logged.every((l) => !l.includes(tok) && !l.includes('SECRET')), logged.join('\n'));
});

// ---------- interaction timestamps ----------
test('interactions: a correctly signed request older than 5 minutes is refused (replay)', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519'); const pub = publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('hex');
  const body = Buffer.from('{"type":1}'); const sign = (ts) => crypto.sign(null, Buffer.concat([Buffer.from(ts), body]), privateKey).toString('hex');
  const now = String(Math.floor(Date.now() / 1000)); const old = String(Math.floor(Date.now() / 1000) - 301);
  assert.equal(DC.authentic(pub, sign(now), now, body), true);
  assert.equal(DC.verify(pub, sign(old), old, body), true, 'the signature itself is fine');
  assert.equal(DC.authentic(pub, sign(old), old, body), false, 'but it is too old');
  assert.equal(DC.authentic(pub, sign(''), '', body), false);
});

// ---------- re-link ----------
const OLD = '500000000000000001', NEW = '500000000000000002';
test('re-link to a different Discord account: the old account loses Member, Evaluation and Funded Trader before the new one is linked', async () => {
  useMem(); const ev = []; const cfgKeep = I.cfg;
  I.cfg = async () => Object.assign({ clientId: '600000000000000001', clientSecret: 'unit-test-secret' }, C);
  mockFetch((p, init) => { ev.push(init.method + ' ' + p);
    if (p === '/oauth2/token') return { status: 200, json: { access_token: 'user-tok' } };
    if (p === '/users/@me') return { status: 200, json: { id: NEW, username: 'newacct' } };
    if (p === `/guilds/${C.guildId}/members/${NEW}` && init.method === 'PUT') return { status: 201, json: {} };
    if (p === `/guilds/${C.guildId}/members/${NEW}`) return { status: 200, json: { roles: [C.role_member] } };
    return { status: 204 }; });
  const stubs = { one: async (sql) => { if (/discord_id=\$1 AND id<>\$2/.test(sql)) return null; if (/^SELECT discord_id FROM users WHERE id=\$1/.test(sql)) return { discord_id: OLD }; if (/FROM users u WHERE u.discord_id IS NOT NULL AND u.id=\$1/.test(sql)) return { id: 1, tid: 'T-1', discord_id: NEW, status: 'active', discord_roles: null, discord_left_at: null, ev: false, fu: true }; return null; },
    q: async (sql) => { if (/^UPDATE users SET discord_id=\$2/.test(sql)) ev.push('LINK NEW'); return { rowCount: 1 }; }, all: async () => [] };
  const res = { redirect: (u) => { res.to = u; } };
  try { await withDb(stubs, () => DC.callback({ user: { id: 1, tid: 'T-1' }, sess: 'sess-a', query: { code: 'abc', state: DC.makeState('sess-a', 1) } }, res)); } finally { I.cfg = cfgKeep; }
  assert.match(res.to, /dc=linked$/);
  const link = ev.indexOf('LINK NEW'); const drops = ev.filter((e, i) => i < link && e.startsWith('DELETE ') && e.includes(`/members/${OLD}/roles/`));
  assert.deepEqual(drops.map((e) => e.split('/').pop()).sort(), [C.role_member, C.role_evaluation, C.role_funded].sort(), ev.join('\n'));
  assert.ok(!ev.some((e) => e.startsWith('PUT ') && e.includes(OLD)), 'nothing given to the old account');
  assert.ok(ev.some((e) => e === `PUT /guilds/${C.guildId}/members/${NEW}/roles/${C.role_funded}`), 'the new account gets its roles');
});
test('re-link to the same Discord account takes nothing off', async () => {
  useMem(); const ev = []; const cfgKeep = I.cfg; I.cfg = async () => Object.assign({ clientId: '600000000000000001', clientSecret: 'unit-test-secret' }, C);
  mockFetch((p, init) => { ev.push(init.method + ' ' + p); if (p === '/oauth2/token') return { status: 200, json: { access_token: 't' } }; if (p === '/users/@me') return { status: 200, json: { id: OLD, username: 'same' } }; if (init.method === 'PUT' && p.endsWith(OLD)) return { status: 204 }; if (init.method === 'GET') return { status: 200, json: { roles: [] } }; return { status: 204 }; });
  const stubs = { one: async (sql) => (/^SELECT discord_id FROM users WHERE id=\$1/.test(sql) ? { discord_id: OLD } : /u.discord_id IS NOT NULL AND u.id/.test(sql) ? { id: 1, tid: 'T-1', discord_id: OLD, status: 'active', ev: true, fu: false } : null), q: async () => ({ rowCount: 1 }), all: async () => [] };
  const res = { redirect: (u) => { res.to = u; } };
  try { await withDb(stubs, () => DC.callback({ user: { id: 1, tid: 'T-1' }, sess: 's', query: { code: 'abc', state: DC.makeState('s', 1) } }, res)); } finally { I.cfg = cfgKeep; }
  assert.match(res.to, /dc=linked$/); assert.ok(!ev.some((e) => e.startsWith('DELETE')), ev.join('\n'));
});

// ---------- left the server ----------
test('role sync: someone who left the server is marked once and then skipped by the 15-minute run', async () => {
  const cfgKeep = I.cfg; I.cfg = async () => C; let rows = [{ id: 7, tid: 'T-7', discord_id: '500000000000000007', status: 'active', discord_roles: ['member'], discord_left_at: null, ev: true, fu: false }]; const marks = [];
  const stubs = { all: async () => rows, one: async () => null, q: async (sql) => { if (/discord_left_at=now\(\)/.test(sql)) marks.push(sql); return { rowCount: 1 }; } };
  try {
    let calls = mockFetch(() => ({ status: 404, json: { message: 'Unknown Member', code: 10007 } }));
    await withDb(stubs, () => DC.syncAll(false)); assert.equal(calls.length, 1); assert.equal(marks.length, 1, 'marked as gone');
    rows = [Object.assign({}, rows[0], { discord_left_at: new Date() })];
    calls = mockFetch(() => ({ status: 204 }));
    await withDb(stubs, () => DC.syncAll(false)); await withDb(stubs, () => DC.syncAll(false)); assert.equal(calls.length, 0, 'not retried every 15 minutes');
    calls = mockFetch((p, init) => (init.method === 'GET' ? { status: 200, json: { roles: [] } } : { status: 204 }));
    await withDb(stubs, () => DC.syncAll(true)); assert.equal(calls[0].method, 'GET'); assert.ok(calls.some((x) => x.method === 'PUT'), 'the nightly check finds them back and gives the roles');
  } finally { I.cfg = cfgKeep; }
});

// ---------- competitions (owner's rule: @mention only when linked and opted in, else "Trader #<rank>") ----------
const CP = { n: 'December Sprint' };
const ROWS = [{ uid: 11, rank: 1, pnl: 2535, pct: 2.53, first: 'Isabella', last: 'Rossi', country: 'United States' }, { uid: 12, rank: 2, pnl: 1941, pct: 1.94, first: 'Chloe', last: 'Becker', country: 'Germany' }, { uid: 13, rank: 2, pnl: 1941, pct: 1.94, first: 'Kenji', last: 'Jones', country: 'Japan' }];
const noLeak = (txt) => { for (const r of ROWS) for (const v of [r.first, r.last, r.country, r.last.slice(0, 1) + '.']) assert.ok(!txt.includes(v), `"${v}" leaked: ${txt}`); };
test('leaderboard: the opted-in trader is their @mention; everyone else is "Trader #N" with no name or country', () => {
  const m = DC.leaderboardMessage(CP, ROWS, 40, new Map([[12, '500000000000000012']]), 'Dec 3'); const d = m.json.embeds[0].description;
  assert.match(d, /\*\*1\.\*\* Trader #1 · \+\$2,535 \(2\.53%\)/); assert.match(d, /\*\*2\.\*\* <@500000000000000012> · /); assert.match(d, /\*\*2\.\*\* Trader #2 · /);
  assert.deepEqual(m.mentions, ['500000000000000012']); noLeak(JSON.stringify(m.json));
  const none = DC.leaderboardMessage(CP, ROWS, 40, new Map(), 'Dec 3'); assert.deepEqual(none.mentions, []); assert.ok(!/<@/.test(JSON.stringify(none.json))); noLeak(JSON.stringify(none.json));
});
test('results: winners are their @mention only when opted in, else "Trader #N"; nothing named when the public leaderboard is off', () => {
  const W = [{ uid: 11, place: '1st', pos: 1, rank: 1, prize: '$100K Funded Account' }, { uid: 12, place: '2nd', pos: 2, rank: 2, prize: '$50K Funded Account' }];
  const m = DC.resultsMessage(CP, W, new Map([[11, '500000000000000011']]), true); const d = m.json.embeds[0].description;
  assert.match(d, /\*\*1st:\*\* <@500000000000000011> · \$100K Funded Account/); assert.match(d, /\*\*2nd:\*\* Trader #2 · \$50K Funded Account/);
  assert.deepEqual(m.mentions, ['500000000000000011']); noLeak(JSON.stringify(m.json));
  const off = DC.resultsMessage(CP, W, new Map([[11, '500000000000000011']]), false); assert.deepEqual(off.mentions, []); assert.ok(!/<@|Trader #/.test(JSON.stringify(off.json))); assert.match(off.json.embeds[0].description, /told in their dashboard/);
});

// ---------- banned traders are never named ----------
test('banned: an opted-in but banned trader is anonymous in payout and Just Funded posts', () => {
  const u = { discord_id: '500000000000000001', discord_share_wins: true, status: 'banned' };
  const p = DC.payoutMessage({ amount: 100 }, { size: 50000, plan: 'prime', kind: 'funded' }, u, CAT); assert.equal(p.named, false); assert.equal(p.mention, null); assert.ok(!/<@/.test(JSON.stringify(p.json)));
  const f = DC.fundedMessage({ size: 50000, plan: 'prime' }, Object.assign({}, u, { status: undefined, ustatus: 'banned' }), CAT); assert.equal(f.named, false); assert.ok(!/<@/.test(JSON.stringify(f.json)));
  assert.equal(DC.payoutMessage({ amount: 100 }, { size: 50000, plan: 'prime', kind: 'funded' }, Object.assign({}, u, { status: 'active' }), CAT).named, true, 'the same trader, not banned, is named');
});
// A stand-in for users: rows filtered the way the SQL asks (opted in, linked, and not banned only when the query says so)
const USERS = [{ id: 21, discord_id: '500000000000000021', discord_share_wins: true, status: 'active' }, { id: 22, discord_id: '500000000000000022', discord_share_wins: true, status: 'banned' }, { id: 23, discord_id: null, discord_share_wins: true, status: 'active' }];
const usersAll = async (sql, params) => { const ids = (params && params[0]) || []; let r = USERS.filter((u) => ids.includes(u.id));
  if (/discord_share_wins/.test(sql)) { r = r.filter((u) => u.discord_id && u.discord_share_wins); if (/status <> 'banned'/.test(sql)) r = r.filter((u) => u.status !== 'banned'); return r.map((u) => ({ id: u.id, discord_id: u.discord_id })); }
  return r.map((u) => ({ id: u.id })); };
test('banned: optedMap leaves out banned traders, so competition posts show them as "Trader #N"', () => withDb({ all: usersAll }, async () => {
  const m = await DC.optedMap([21, 22, 23]); assert.deepEqual([...m.keys()], [21]);
  const d = DC.leaderboardMessage(CP, [{ uid: 21, rank: 1, pnl: 10, pct: 1 }, { uid: 22, rank: 2, pnl: 5, pct: 0.5 }], 2, m, 'Dec 3').json.embeds[0].description;
  assert.match(d, /<@500000000000000021>/); assert.match(d, /Trader #2/); assert.ok(!d.includes('500000000000000022'));
}));
test('competition post: send() pings only opted-in users, never @everyone or roles (allowed_mentions parse [] and roles [])', async () => {
  useMem(); const cfgKeep = I.cfg; I.cfg = async () => Object.assign({}, C, { ch_competitions: '300000000000000005' });
  const HK = require('../../server/hooks'); const storedKeep = HK.stored; HK.stored = async () => C;
  const CO = require('../../server/comps'); const keep = { list: CO.list, settings: CO.settings, board: CO.board };
  CO.list = async () => [{ id: 'C-1', n: 'December Sprint', st: 'ended', startAt: '2026-01-01', endAt: '2026-12-01', start: 'Jan 1', end: 'Dec 1', size: '$50K practice account', rule: 'Highest profit', prize: '$100K Funded Account', entry: 'Free' }];
  CO.settings = async () => ({ pubLb: true }); CO.board = async () => ({ rows: [], total: { ranked: 0 } });
  const W = [{ uid: 21, place: '1st', pos: 1, rank: 1, prize: '$100K Funded Account' }, { uid: 22, place: '2nd', pos: 2, rank: 2, prize: '$50K Funded Account' }];
  const calls = mockFetch(() => ({ status: 200, json: { id: '1' } }));
  try {
    await withDb({ all: usersAll, q: async () => ({ rowCount: 1 }), one: async (sql) => (/discord\.since/.test(sql) ? { v: '2026-01-01T00:00:00Z' } : /store\.competitions\.winners/.test(sql) ? { v: { 'C-1': W } } : null) }, () => DC.postComps());
  } finally { I.cfg = cfgKeep; HK.stored = storedKeep; Object.assign(CO, keep); }
  const res = calls.map((x) => JSON.parse(x.body)).find((b) => b.embeds && b.embeds[0].title === 'Competition Results'); assert.ok(res, 'results posted: ' + calls.map((x) => x.url).join(' '));
  assert.deepEqual(res.allowed_mentions, { parse: [], users: ['500000000000000021'], roles: [] });
  assert.match(res.embeds[0].description, /<@500000000000000021>/); assert.match(res.embeds[0].description, /\*\*2nd:\*\* Trader #2/);
  const start = calls.map((x) => JSON.parse(x.body)).find((b) => b.embeds && b.embeds[0].title === 'Competition Started'); assert.deepEqual(start.allowed_mentions, { parse: [], users: [], roles: [] });
});

// ---------- rule changes ----------
test('rule changes: a short summary from the diff of the rule tables', () => {
  const { FUTURES_CATALOG: DEFAULT_CATALOG } = require('../../server/catalog'); const a = JSON.parse(JSON.stringify(DEFAULT_CATALOG)); const b = JSON.parse(JSON.stringify(DEFAULT_CATALOG));
  const z = Object.keys(b.evalRules)[1]; b.evalRules[z].target = Number(b.evalRules[z].target) + 500;
  const lines = DC.ruleDiff(a, b); assert.ok(lines.length >= 1, 'something changed');
  assert.ok(lines.some((l) => /Profit Target: \$\d+K \$[\d,]+ → \$[\d,]+/.test(l)), lines.join('\n'));
  assert.deepEqual(DC.ruleDiff(a, JSON.parse(JSON.stringify(a))), [], 'nothing changed, nothing posted');
});

// The ticket test writes its ticket row (discord_tickets) when a local database is set: removed here
test.after(async () => { if (DB_OK) { try { await require('../../server/db').q("DELETE FROM discord_tickets WHERE thread_id='800000000000000001'"); } catch (e) { /* table not there yet */ } } try { await require('../../server/db').pool.end(); } catch (e) { /* no database */ } });
