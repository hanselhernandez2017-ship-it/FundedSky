#!/usr/bin/env node
// Tests for the Discord REST queue in server/discord.js (nightly finding F9, Dec 4): a rate-limited (429) request is put back with its
// retry time instead of sleeping inside the queue, interactive ('first') requests go ahead of background ones, and the Link Discord
// callback keeps the trader waiting at most D.linkWait, then finishes joining and role sync in the background.
// fetch is mocked: nothing here ever reaches Discord.
//
//   node --test tools/qa/dc_queue.test.js
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dc_queue.test.js   (same tests; the database is
//   never written: every database call is stubbed)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
delete process.env.DISCORD_API_BASE;

const DC = require('../../server/discord');
const I = require('../../server/integrations');
const core = require('../../server/core');
I.seen = async () => {};
core.audit = async () => {};
// Real waits here (capped at 2 s), so the order of events in time can be checked
DC.D.sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 2000)));
const dbm = require('../../server/db');
async function withDb(stubs, fn) { const keep = { one: dbm.one, q: dbm.q, all: dbm.all }; Object.assign(dbm, stubs); try { return await fn(); } finally { Object.assign(dbm, keep); } }
const memClaims = () => { const S = new Set(); DC.D.claim = async (k) => (S.has(k) ? false : (S.add(k), true)); DC.D.release = async (k) => S.delete(k); return S; };

const t0 = Date.now(); const at = () => Date.now() - t0;
function mockFetch(handler) {
  const calls = [];
  global.fetch = async (url, init = {}) => {
    assert.ok(String(url).startsWith('https://discord.com/api/v10/'), 'only Discord API addresses: ' + url);
    const path = String(url).replace('https://discord.com/api/v10', ''); const c = { path, method: init.method, at: at() }; calls.push(c);
    const r = await handler(path, init, calls.length);
    const st = r.status || 200; const text = r.json === undefined ? '' : JSON.stringify(r.json);
    return new Response(st === 204 ? null : text, { status: st, headers: Object.assign({ 'content-type': 'application/json' }, r.headers || {}) });
  };
  return calls;
}
const C = { botToken: 'unit-test-token', guildId: '111111111111111111', appId: '600000000000000001', clientId: '600000000000000001', clientSecret: 'unit-test-secret',
  role_member: '400000000000000001', role_evaluation: '400000000000000002', role_funded: '400000000000000003' };
test.beforeEach(async () => { await DC._idle(); });

test('a background request hit by 429 does not hold up an interactive one queued after it', async () => {
  let bgN = 0; const done = [];
  const calls = mockFetch((p) => { if (p === '/channels/1/messages') return ++bgN === 1 ? { status: 429, json: { retry_after: 1, global: false } } : { status: 200, json: { id: 'bg' } }; return { status: 200, json: { id: 'hi' } }; });
  const bg = DC.call('POST', '/channels/1/messages', { token: 't', json: { content: 'x' } }).then((r) => { done.push(['bg', at()]); return r; });
  await new Promise((r) => setTimeout(r, 30));
  const start = at(); const hi = await DC.call('GET', '/users/@me', { token: 't', first: true }); done.push(['hi', at()]);
  assert.deepEqual(hi, { id: 'hi' }); assert.ok(at() - start < 600, 'the interactive request went straight through (' + (at() - start) + ' ms)');
  assert.deepEqual(await bg, { id: 'bg' });
  assert.deepEqual(done.map((d) => d[0]), ['hi', 'bg']);
  const bgCalls = calls.filter((c) => c.path === '/channels/1/messages'); assert.equal(bgCalls.length, 2);
  assert.ok(bgCalls[1].at - bgCalls[0].at >= 1000, 'the background request waited its Retry-After (' + (bgCalls[1].at - bgCalls[0].at) + ' ms)');
});

test('while a background request waits on its 429, other background requests wait too (no pile of 429s), interactive ones do not', async () => {
  let n = 0;
  const calls = mockFetch((p) => (p === '/channels/1/messages' && ++n === 1 ? { status: 429, json: { retry_after: 1 } } : { status: 200, json: {} }));
  const a = DC.call('POST', '/channels/1/messages', { token: 't', json: {} }); await new Promise((r) => setTimeout(r, 30));
  const b = DC.call('POST', '/channels/2/messages', { token: 't', json: {} }); const h = DC.call('GET', '/guilds/1', { token: 't', first: true });
  await Promise.all([a, b, h]);
  const first429 = calls[0].at; const bCall = calls.find((c) => c.path === '/channels/2/messages'); const hCall = calls.find((c) => c.path === '/guilds/1');
  assert.ok(hCall.at - first429 < 600, 'interactive went ahead'); assert.ok(bCall.at - first429 >= 1000, 'background waited for the hold (' + (bCall.at - first429) + ' ms)');
});

test('a global 429 holds interactive requests as well', async () => {
  let n = 0; const calls = mockFetch((p) => (++n === 1 ? { status: 429, json: { retry_after: 0.3, global: true } } : { status: 200, json: {} }));
  const a = DC.call('POST', '/channels/1/messages', { token: 't', json: {} }); await new Promise((r) => setTimeout(r, 30));
  await DC.call('GET', '/users/@me', { token: 't', first: true }); await a;
  assert.ok(calls[1].at - calls[0].at >= 300, 'the interactive request waited for the global limit (' + (calls[1].at - calls[0].at) + ' ms)');
});

test('the queue never sleeps: nothing is running while a rate-limited request waits', async () => {
  let n = 0; mockFetch(() => (++n === 1 ? { status: 429, json: { retry_after: 0.3 } } : { status: 200, json: {} }));
  const p = DC.call('GET', '/users/@me', { token: 't', first: true }); await new Promise((r) => setTimeout(r, 80));
  const q = DC._q; assert.equal(q.HI.length, 1); assert.equal(q.HI[0].waiting, true, 'put back with its retry time'); assert.equal(q.HI[0].attempt, 1);
  await p;
});

test('a retry that would land after an interaction token\'s deadline fails at once as expired', async () => {
  const calls = mockFetch(() => ({ status: 429, json: { retry_after: 5 } }));
  const s = at(); await assert.rejects(DC.call('PATCH', '/webhooks/1/tok/messages/@original', { auth: 'none', json: {}, first: true, until: Date.now() + 1000 }), (e) => e.expired === true);
  assert.ok(at() - s < 1000, 'did not wait'); assert.equal(calls.length, 1);
});

test('after repeated 429s it still gives up with a retryable error, and a 4xx is still final', async () => {
  let calls = mockFetch(() => ({ status: 429, json: { retry_after: 0.01 } }));
  await assert.rejects(DC.call('GET', '/users/@me', { token: 't' }), (e) => e instanceof DC.DiscordError && e.status === 429 && DC.retryable(e)); assert.equal(calls.length, 4);
  calls = mockFetch(() => ({ status: 403, json: { message: 'Missing Access', code: 50001 } }));
  await assert.rejects(DC.call('GET', '/guilds/1', { token: 't' }), (e) => e.status === 403); assert.equal(calls.length, 1);
});

test('requests still run one at a time, and interactive ones in the order they came', async () => {
  let live = 0, max = 0; const order = [];
  mockFetch(async (p) => { live++; max = Math.max(max, live); order.push(p); await new Promise((r) => setTimeout(r, 5)); live--; return { status: 200, json: {} }; });
  await Promise.all([DC.call('GET', '/a', { token: 't' }), DC.call('GET', '/b', { token: 't' }), DC.call('GET', '/h1', { token: 't', first: true }), DC.call('GET', '/h2', { token: 't', first: true })]);
  assert.equal(max, 1); assert.deepEqual(order, ['/a', '/h1', '/h2', '/b']);
});

// ---------- Link Discord callback ----------
const NEW = '500000000000000002';
const linkStubs = (log) => ({ one: async (sql) => { if (/discord_id=\$1 AND id<>\$2/.test(sql)) return null; if (/^SELECT discord_id FROM users WHERE id=\$1/.test(sql)) return { discord_id: null };
  if (/u.discord_id IS NOT NULL AND u.id=\$1/.test(sql)) return { id: 1, tid: 'T-1', discord_id: NEW, status: 'active', discord_roles: null, discord_left_at: null, ev: true, fu: false }; return null; },
q: async (sql) => { if (/^UPDATE users SET discord_roles=\$2/.test(sql)) log.push(['roles saved', at()]); return { rowCount: 1 }; }, all: async () => [] });
async function link(fetchHandler, linkWait, before) {
  memClaims(); const keep = { cfg: I.cfg, wait: DC.D.linkWait }; I.cfg = async () => C; DC.D.linkWait = linkWait; const log = [];
  const calls = mockFetch(fetchHandler); if (before) before(); const res = { redirect: (u) => { res.to = u; res.at = at(); } };
  try {
    return await withDb(linkStubs(log), async () => {
      const s = at(); await DC.callback({ user: { id: 1, tid: 'T-1' }, sess: 'sess-q', query: { code: 'abc', state: DC.makeState('sess-q', 1) } }, res); const took = at() - s;
      // the background part finishes while the stubs are still in place
      await new Promise((r) => setTimeout(r, 50)); await DC._idle();
      return { res, took, calls, log };
    });
  } finally { I.cfg = keep.cfg; DC.D.linkWait = keep.wait; }
}
const ok = (p, init) => { if (p === '/oauth2/token') return { status: 200, json: { access_token: 'user-tok' } }; if (p === '/users/@me') return { status: 200, json: { id: NEW, username: 'q' } };
  if (init.method === 'PUT' && p === `/guilds/${C.guildId}/members/${NEW}`) return { status: 201, json: {} }; if (init.method === 'GET') return { status: 200, json: { roles: [] } }; return { status: 204 }; };

test('Link Discord: a rate-limited role sync does not keep the trader waiting past D.linkWait; it finishes in the background', async () => {
  let limited = false;
  const r = await link((p, init) => { if (init.method === 'PUT' && /\/roles\//.test(p) && !limited) { limited = true; return { status: 429, json: { retry_after: 3 } }; } return ok(p, init); }, 1000);
  assert.match(r.res.to, /dc=linked$/); assert.ok(r.took >= 900 && r.took < 2000, 'sent back after about linkWait (' + r.took + ' ms)');
  assert.ok(r.log.length === 1 && r.log[0][1] > r.res.at, 'roles saved after the trader was sent back');
  assert.ok(r.calls.some((c) => c.method === 'PUT' && c.path.endsWith('/roles/' + C.role_member)), 'Member given in the end');
});

test('Link Discord: with no rate limit everything is done before the redirect, as before', async () => {
  const r = await link(ok, 8000);
  assert.match(r.res.to, /dc=linked$/); assert.ok(r.log.length === 1 && r.log[0][1] <= r.res.at, 'roles saved before the redirect');
});

test('Link Discord: role sync requests go in the interactive line, ahead of background work already queued', async () => {
  let n = 0; const bgs = [];
  // 30 background posts of 30 ms each (about 0.9 s) are queued first. One request runs at a time, so a background post may slip in
  // between two of the callback's requests, but the role sync must not wait for the whole background line (it did before).
  const queueBg = () => { for (let i = 0; i < 30; i++) bgs.push(DC.call('POST', `/channels/9${i}/messages`, { token: 't', json: {} })); };
  const r = await link((p, init) => { if (/^\/channels\/9/.test(p)) { n++; return new Promise((ok2) => setTimeout(() => ok2({ status: 200, json: {} }), 30)); } return ok(p, init); }, 8000, queueBg);
  await Promise.all(bgs);
  const idx = (f) => r.calls.map((c, i) => (f(c) ? i : -1)).filter((i) => i >= 0);
  const roleIdx = idx((c) => /\/roles\//.test(c.path)); const bgIdx = idx((c) => /^\/channels\/9/.test(c.path));
  const bgBeforeLastRole = bgIdx.filter((i) => i < Math.max(...roleIdx)).length;
  assert.ok(roleIdx.length >= 1 && bgBeforeLastRole < 15, `role sync done after only ${bgBeforeLastRole} of 30 background posts`);
  assert.equal(n, 30);
});

test('Link Discord: when Discord rate-limits the code exchange past D.linkWait, the trader is sent back with dc=failed', async () => {
  const r = await link((p, init) => (p === '/oauth2/token' ? { status: 429, json: { retry_after: 5 } } : ok(p, init)), 1000);
  assert.match(r.res.to, /dc=failed$/); assert.ok(r.took < 1000, 'no wait (' + r.took + ' ms)');
  assert.equal(r.calls.filter((c) => c.path === '/oauth2/token').length, 1);
});

test('Link Discord: when the server join fails within the wait, the trader still sees dc=nojoin', async () => {
  const r = await link((p, init) => (init.method === 'PUT' && p === `/guilds/${C.guildId}/members/${NEW}` ? { status: 403, json: { message: 'Missing Permissions', code: 50013 } } : ok(p, init)), 8000);
  assert.match(r.res.to, /dc=nojoin$/);
});
