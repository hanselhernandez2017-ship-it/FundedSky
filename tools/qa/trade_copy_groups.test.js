#!/usr/bin/env node
// Tests for SkyX Copy Trading groups (server/trade/copy.sql, copygroups.js, copyapi.js; the `copy` field of the accounts list).
// Part 1 needs only the local database (schema, constraints, pure helpers, the fan-out hooks). Part 2 runs against a running local
// server (a lane) on FS_PORT with the same database. It makes its own users, sessions and trade accounts and removes them at the end.
//
//   FS_PORT=8160 DATABASE_URL=postgres://postgres@localhost:5433/fs_copy_groups node --test --test-concurrency=1 tools/qa/trade_copy_groups.test.js
//
// Without a local database (or, for part 2, a server on FS_PORT) the tests are skipped. Nothing here reaches fundedsky.com.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
// it makes users and trade accounts (left behind if a run stops half way): never on the main local database unless asked for
const ON_MAIN = (() => { try { return new URL(process.env.DATABASE_URL || '').pathname === '/fs'; } catch (e) { return false; } })();
if (ON_MAIN && process.env.FS_ALLOW_MAIN !== '1') { console.error('trade_copy_groups.test.js: refusing to run against the main fs database (use a lane database, or set FS_ALLOW_MAIN=1).'); process.exit(1); }
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const db = require('../../server/db');
const CG = require('../../server/trade/copygroups');
const PORT = parseInt(process.env.FS_PORT || '8160', 10);
const HOST = `trade.fundedsky.localhost:${PORT}`;
const NF = 'That trading account was not found.';
const NG = 'That Copy Trading group was not found.';
// the launch switch (server/trade/copyswitch.js, kv trade.copy): on ('all') for these tests, as it was at the end. The server keeps the
// setting for SW_TTL ms, so a test waits that long after changing it.
const SW = require('../../server/trade/copyswitch'); let SW_WAS = null;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function setSwitch(mode) { await db.q("INSERT INTO kv(k,v) VALUES('trade.copy',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify({ mode })]); SW.clear(); if (UP) await sleep(SW.TTL + 300); }

function req(method, path, { tok, body, origin } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { Host: HOST, Accept: 'application/json' };
    if (tok) headers.Cookie = 'fs_sess=' + tok;
    if (method !== 'GET') { if (origin !== false) headers.Origin = origin || 'http://' + HOST; headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data || ''); }
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path, headers }, (res) => {
      let s = ''; res.setEncoding('utf8'); res.on('data', (c) => { s += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json }); });
    });
    r.on('error', reject); r.setTimeout(20000, () => r.destroy(new Error('timeout'))); r.end(data || undefined);
  });
}
const get = (p, tok) => req('GET', p, { tok });
// the 20-per-10-s write limit is real on the lane: a 429 waits for Retry-After and tries again (the rate limit test uses rawPost)
const rawPost = (p, tok, body, o) => req('POST', p, Object.assign({ tok, body: body || {} }, o || {}));
// starting a group and adding a follower need the trader's tick (consent: true); sent unless a test sets it
const withConsent = (p, body) => (/\/copy\/(group|member)$/.test(p) && body && typeof body === 'object' && body.consent === undefined ? Object.assign({ consent: true }, body) : body);
async function post(p, tok, body, o) {
  body = withConsent(p, body);
  for (let i = 0; ; i++) { const r = await rawPost(p, tok, body, o); if (r.status !== 429 || i >= 3) return r; await new Promise((ok) => setTimeout(ok, 10500)); }
}

let UP = false;
const U = {}; // name -> { id, tok }
const A = {}; // name -> trade account id
const skipDb = () => !DB_OK;
const skipHttp = () => !DB_OK || !UP;
const rules = { mode: 'perps', target: 5000, dll: 1500, maxLoss: 3000 };
async function acct(user, name, kind, start, o) {
  const x = Object.assign({ status: 'active', engine: 'fs', comp: null }, o || {});
  let fs = null;
  if (kind !== 'practice') {
    fs = `FS-${Math.round(start / 1000)}K-Q${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,sim,comp,engine) VALUES($1,$2,'classic',$3::numeric,$4,'active',$3::numeric,$3::numeric,$3::numeric,$3::numeric*0.94,'{\"paused\":true}',$5,$6)",
      [fs, U[user].id, start, kind === 'funded' ? 'funded' : 'evaluation', x.comp, x.engine]);
  }
  const r = await db.one('INSERT INTO trade_accounts(user_id,kind,fs_account,status,start_balance,balance,rules,engine) VALUES($1,$2,$3,$4,$5,$5,$6,$7) RETURNING id', [U[user].id, kind, fs, x.status, start, kind === 'practice' ? {} : rules, x.engine]);
  A[name] = r.id; return r.id;
}
const roleIn = async (id) => CG.roleOf(id);
const audits = (target, action) => db.all('SELECT action, meta, actor_id FROM audit WHERE target=$1 AND ($2::text IS NULL OR action=$2) ORDER BY id', [target, action || null]);

test.before(async () => {
  if (!DB_OK) return;
  await require('../../server/migrate').copySchema();
  for (const n of ['a', 'b', 'p', 'r', 's']) {
    const tag = crypto.randomBytes(5).toString('hex'); const tok = 'qa-copy-' + crypto.randomBytes(16).toString('hex');
    const u = await db.one("INSERT INTO users(tid,email,pass_hash,first) VALUES($1,$2,'x','QA') RETURNING id", ['QA-COPY-' + tag, `qa-copy-${tag}@example.test`]);
    await db.q("INSERT INTO sessions(token,user_id,expires_at,hashed) VALUES($1,$2,now()+interval '1 hour',false)", [tok, u.id]);
    U[n] = { id: u.id, tok };
  }
  // trader a: our engine only
  await acct('a', 'prac', 'practice', 50000);
  await acct('a', 'e50', 'eval', 50000); await acct('a', 'f100', 'funded', 100000); await acct('a', 'e10', 'eval', 10000); await acct('a', 'e30', 'eval', 30000);
  await acct('a', 'e25', 'eval', 25000); await acct('a', 'e5', 'eval', 5000);
  await acct('a', 'breached', 'eval', 50000, { status: 'breached' }); await acct('a', 'passed', 'eval', 50000, { status: 'passed' });
  await acct('a', 'closed', 'funded', 50000, { status: 'closed' }); await acct('a', 'paused', 'funded', 50000, { status: 'paused' });
  await acct('a', 'comp', 'comp', 50000); await acct('a', 'compEval', 'eval', 50000, { comp: 'qa-comp-x' });
  for (let i = 0; i < 12; i++) await acct('a', 'm' + i, 'eval', 25000);
  // trader b: someone else's accounts
  await acct('b', 'b1', 'eval', 50000); await acct('b', 'b2', 'eval', 50000);
  // trader p: the external engine (and a Practice, which is always on ours)
  await acct('p', 'pprac', 'practice', 50000);
  for (let i = 0; i < 7; i++) await acct('p', 'p' + i, 'eval', 50000, { engine: 'pte' });
  await acct('p', 'pfs', 'eval', 50000);
  // trader r: the rate limit
  await acct('r', 'r1', 'eval', 50000); await acct('r', 'r2', 'eval', 50000);
  // trader s: the launch switch
  await acct('s', 's1', 'eval', 50000); await acct('s', 's2', 'eval', 50000); await acct('s', 's3', 'eval', 25000); await acct('s', 's4', 'eval', 25000);
  UP = await get('/api/trade/markets').then((r) => r.status === 200).catch(() => false);
  SW_WAS = await db.one("SELECT v FROM kv WHERE k='trade.copy'"); await setSwitch('all');
});
test.after(async () => {
  if (DB_OK) { if (SW_WAS) await db.q("UPDATE kv SET v=$1 WHERE k='trade.copy'", [JSON.stringify(SW_WAS.v)]).catch(() => {}); else await db.q("DELETE FROM kv WHERE k='trade.copy'").catch(() => {}); }
  if (DB_OK && Object.keys(U).length) {
    const ids = Object.values(U).map((u) => u.id);
    const G = await db.all('SELECT id FROM copy_groups WHERE user_id = ANY($1)', [ids]).catch(() => []);
    await db.q("DELETE FROM audit WHERE target = ANY($1::text[])", [G.map((g) => 'CG' + g.id).concat(Object.values(A).map((x) => 'T' + x))]).catch(() => {});
    await db.q('DELETE FROM accounts WHERE user_id = ANY($1)', [ids]);
    await db.q('DELETE FROM users WHERE id = ANY($1)', [ids]);
  }
  await db.end().catch(() => {});
});

// ---------- part 1: database ----------
test('pure: scale, names, group ids and who can join', () => {
  assert.equal(CG.scaleOf(50000, 100000), 2); assert.equal(CG.scaleOf(50000, 25000), 0.5); assert.equal(CG.scaleOf(30000, 10000), 0.3333);
  assert.equal(CG.scaleOf(100000, 5000), 0.05); assert.equal(CG.scaleOf(5000, 100000), 20); assert.equal(CG.scaleOf(0, 1), null); assert.equal(CG.scaleOf(1e12, 1), null);
  assert.equal(CG.nameOf({ id: 5, kind: 'practice' }), 'Practice'); assert.equal(CG.nameOf({ id: 5, kind: 'eval', fs_account: 'FS-50K-1' }), 'FS-50K-1'); assert.equal(CG.nameOf({ id: 5, kind: 'eval' }), 'T5');
  assert.equal(CG.parseGroup('CG12'), '12'); assert.equal(CG.parseGroup(12), '12'); for (const v of ['x', 'CG', '-1', [1], {}, 1.5]) assert.equal(CG.parseGroup(v), false, String(v));
  assert.equal(CG.cannot({ kind: 'eval', status: 'active' }), null); assert.equal(CG.cannot({ kind: 'practice', status: 'active', engine: 'fs' }), null);
  assert.match(CG.cannot({ kind: 'comp', status: 'active' }), /competition/); assert.match(CG.cannot({ kind: 'eval', status: 'active', comp: 'c1' }), /competition/);
  assert.match(CG.cannot({ kind: 'practice', status: 'active', engine: 'pte' }), /same trading system/);
  for (const s of ['breached', 'passed', 'closed', 'liquidated', 'paused']) assert.ok(CG.cannot({ kind: 'eval', status: s }), s);
  assert.deepEqual(CG.MAX, { fs: 10, pte: 5 });
});

test('schema: applied again it takes no lock (trade_accounts held ACCESS EXCLUSIVE by another session)', async (t) => {
  if (skipDb()) return t.skip('no local database');
  const { Client } = require('pg'); const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  try {
    await c.query('BEGIN'); await c.query('LOCK TABLE trade_accounts, copy_groups, copy_members, copy_actions, copy_results IN ACCESS EXCLUSIVE MODE');
    const t0 = Date.now(); await require('../../server/migrate').copySchema(); assert.ok(Date.now() - t0 < 3000, 'no wait for a lock');
  } finally { await c.query('ROLLBACK').catch(() => {}); await c.end(); }
});

test('schema: one live group per account in either role, one leader row per group, valid states only', async (t) => {
  if (skipDb()) return t.skip('no local database');
  const g = await db.one("INSERT INTO copy_groups(user_id,engine,leader_acct) VALUES($1,'fs',$2) RETURNING id", [U.b.id, A.b1]);
  await db.q("INSERT INTO copy_members(group_id,acct_id,role,scale) VALUES($1,$2,'leader',1)", [g.id, A.b1]);
  await db.q("INSERT INTO copy_members(group_id,acct_id,role,scale) VALUES($1,$2,'follower',1)", [g.id, A.b2]);
  const code = (p) => p.then(() => 'ok', (e) => e.code);
  // the follower cannot also lead (or follow) in another live group, the leader cannot follow: no chains
  const g2 = await db.one("INSERT INTO copy_groups(user_id,engine,leader_acct) VALUES($1,'fs',$2) RETURNING id", [U.b.id, A.b2]);
  assert.equal(await code(db.q("INSERT INTO copy_members(group_id,acct_id,role,scale) VALUES($1,$2,'leader',1)", [g2.id, A.b2])), '23505');
  assert.equal(await code(db.q("INSERT INTO copy_groups(user_id,engine,leader_acct) VALUES($1,'fs',$2)", [U.b.id, A.b1])), '23505', 'one live group per leader');
  assert.equal(await code(db.q("INSERT INTO copy_members(group_id,acct_id,role,scale) VALUES($1,$2,'leader',1)", [g.id, A.b2])), '23505');
  assert.equal(await code(db.q("UPDATE copy_groups SET status='ended' WHERE id=$1", [g2.id])), '23514', 'ended needs ended_at');
  assert.equal(await code(db.q("UPDATE copy_groups SET status='paused' WHERE id=$1", [g2.id])), '23514', 'paused needs a reason');
  assert.equal(await code(db.q("UPDATE copy_members SET is_on=false WHERE group_id=$1 AND role='follower'", [g.id])), '23514', 'off needs a reason');
  assert.equal(await code(db.q("UPDATE copy_members SET is_on=false, off_reason='x' WHERE group_id=$1 AND role='leader'", [g.id])), '23514', 'the leader is always on');
  assert.equal(await code(db.q("INSERT INTO copy_actions(group_id,leader_acct,kind) VALUES($1,$2,'teleport')", [g.id, A.b1])), '23514');
  const act = await db.one("INSERT INTO copy_actions(group_id,leader_acct,kind,leader_cid) VALUES($1,$2,'order','qa1') RETURNING id", [g.id, A.b1]);
  assert.equal(await code(db.q("INSERT INTO copy_actions(group_id,leader_acct,kind,leader_cid) VALUES($1,$2,'order','qa1')", [g.id, A.b1])), '23505', 'a retried leader request is one action');
  await db.q("INSERT INTO copy_results(action_id,group_id,follower_acct,status) VALUES($1,$2,$3,'done')", [act.id, g.id, A.b2]);
  assert.equal(await code(db.q("INSERT INTO copy_results(action_id,group_id,follower_acct,status) VALUES($1,$2,$3,'done')", [act.id, g.id, A.b2])), '23505', 'one result per action and follower');
  // after the group is cleared, the accounts are free again (left_at set)
  await db.q('DELETE FROM copy_groups WHERE id = ANY($1::bigint[])', [[g.id, g2.id]]);
  assert.equal(await roleIn(A.b1), null);
});

// ---------- part 2: HTTP ----------
test('guest and refused origin', async (t) => {
  if (skipHttp()) return t.skip('no local server or database');
  assert.equal((await get('/api/trade/copy')).status, 401);
  assert.equal((await post('/api/trade/copy/group', null, { leader: A.e50, followers: [A.f100] })).status, 401);
  const r = await post('/api/trade/copy/group', U.a.tok, { leader: A.e50, followers: [A.f100] }, { origin: 'https://evil.example' });
  assert.equal(r.status, 403); assert.equal(await roleIn(A.e50), null);
});

let G1 = null;
test('create: own accounts only, scale fixed at join, audit on the group and every account', async (t) => {
  if (skipHttp()) return t.skip('no local server or database');
  // another trader's account, as leader or follower, is the same 404 as an unknown id
  for (const body of [{ leader: A.b1, followers: [A.e50] }, { leader: A.e50, followers: [A.b1] }, { leader: 'T999999999', followers: [A.e50] }, { leader: 'nope', followers: [A.e50] }]) {
    const r = await post('/api/trade/copy/group', U.a.tok, body); assert.equal(r.status, 404, JSON.stringify(body)); assert.equal(r.json.error, NF);
  }
  for (const [body, re] of [[{ followers: [A.e50] }, /Choose the leader/], [{ leader: A.e50 }, /at least one/], [{ leader: A.e50, followers: [] }, /at least one/],
    [{ leader: A.e50, followers: [A.f100, 'T' + A.f100] }, /chosen once/], [{ leader: A.e50, followers: [A.e50] }, /can't copy itself/]]) {
    const r = await post('/api/trade/copy/group', U.a.tok, body); assert.equal(r.status, 400, JSON.stringify(body)); assert.match(r.json.error, re);
  }
  const r = await post('/api/trade/copy/group', U.a.tok, { leader: 'T' + A.e50, followers: [A.f100, String(A.e10), A.e30, A.prac] });
  assert.equal(r.status, 200, JSON.stringify(r.json)); const g = r.json.group; G1 = g.id;
  assert.equal(g.code, 'CG' + g.id); assert.equal(g.engine, 'fs'); assert.equal(g.status, 'active'); assert.equal(g.maxFollowers, 10);
  assert.equal(g.leader.acct, A.e50); assert.equal(g.leader.role, 'leader'); assert.equal(g.leader.scale, 1);
  assert.deepEqual(g.followers.map((f) => [f.acct, f.scale, f.on]), [[A.f100, 2, true], [A.e10, 0.2, true], [A.e30, 0.6, true], [A.prac, 1, true]]);
  assert.equal(g.followers[3].name, 'Practice'); assert.match(g.followers[0].name, /^FS-100K-/);
  const ga = await audits('CG' + g.id, 'trade.copy.create'); assert.equal(ga.length, 1); assert.equal(ga[0].actor_id, U.a.id); assert.equal(ga[0].meta.followers.length, 4);
  for (const id of [A.e50, A.f100, A.e10, A.e30, A.prac]) assert.equal((await audits('T' + id, 'trade.copy.create')).length, 1, 'T' + id);
  const L = await get('/api/trade/copy', U.a.tok); assert.equal(L.status, 200); assert.equal(L.json.groups.length, 1); assert.deepEqual(L.json.maxFollowers, { fs: 10, pte: 5 });
  const free = L.json.available.map((x) => x.acct); for (const id of [A.e50, A.f100, A.prac, A.breached, A.comp, A.compEval]) assert.ok(!free.includes(id), 'not available: ' + id); assert.ok(free.includes(A.e25));
  // the other trader sees none of it
  const B = await get('/api/trade/copy', U.b.tok); assert.equal(B.json.groups.length, 0); assert.ok(!B.json.available.some((x) => x.acct === A.e25));
});

test('one group per account, no chains', async (t) => {
  if (skipHttp() || !G1) return t.skip('no group');
  // a follower cannot lead; a leader cannot follow; a follower cannot follow twice
  let r = await post('/api/trade/copy/group', U.a.tok, { leader: A.f100, followers: [A.e25] }); assert.equal(r.status, 409); assert.match(r.json.error, /already in another Copy Trading group \(CG\d+\)/);
  r = await post('/api/trade/copy/group', U.a.tok, { leader: A.e25, followers: [A.e50] }); assert.equal(r.status, 409); assert.match(r.json.error, /already in another Copy Trading group/);
  r = await post('/api/trade/copy/group', U.a.tok, { leader: A.e25, followers: [A.e10] }); assert.equal(r.status, 409);
  // a member call on a follower already in the group switches it on or off; it never adds it twice
  r = await post('/api/trade/copy/member', U.a.tok, { group: G1, acct: A.f100, on: true }); assert.equal(r.status, 200); assert.equal(r.json.added, false);
  const n = await db.one('SELECT count(*)::int n FROM copy_members WHERE acct_id=$1 AND left_at IS NULL', [A.f100]); assert.equal(n.n, 1);
});

test('inactive, competition and other-engine accounts are refused', async (t) => {
  if (skipHttp()) return t.skip('no local server or database');
  for (const k of ['breached', 'passed', 'closed', 'paused', 'comp', 'compEval']) {
    let r = await post('/api/trade/copy/group', U.a.tok, { leader: A[k], followers: [A.e25] }); assert.equal(r.status, 409, k + ' as leader'); assert.match(r.json.error, /can't join Copy Trading/);
    r = await post('/api/trade/copy/group', U.a.tok, { leader: A.e25, followers: [A[k]] }); assert.equal(r.status, 409, k + ' as follower');
    if (/comp/.test(k)) assert.match(r.json.error, /it's a competition account/);
    if (G1) { r = await post('/api/trade/copy/member', U.a.tok, { group: G1, acct: A[k] }); assert.equal(r.status, 409, k + ' added'); }
  }
  assert.equal(await roleIn(A.e25), null, 'nothing was half made');
  // one engine per group; Practice only with our engine
  let r = await post('/api/trade/copy/group', U.p.tok, { leader: A.p0, followers: [A.pfs] }); assert.equal(r.status, 409); assert.match(r.json.error, /different trading system/);
  r = await post('/api/trade/copy/group', U.p.tok, { leader: A.p0, followers: [A.pprac] }); assert.equal(r.status, 409); assert.match(r.json.error, /different trading system/);
  r = await post('/api/trade/copy/group', U.p.tok, { leader: A.pprac, followers: [A.p1] }); assert.equal(r.status, 409); assert.match(r.json.error, /different trading system/);
});

test('max followers: 10 on our engine, 5 on the external engine', async (t) => {
  if (skipHttp()) return t.skip('no local server or database');
  const ms = Array.from({ length: 12 }, (_, i) => A['m' + i]);
  let r = await post('/api/trade/copy/group', U.a.tok, { leader: A.e25, followers: ms.slice(0, 11) }); assert.equal(r.status, 409); assert.match(r.json.error, /up to 10 followers/);
  r = await post('/api/trade/copy/group', U.a.tok, { leader: A.e25, followers: ms.slice(0, 10) }); assert.equal(r.status, 200, JSON.stringify(r.json)); const g = r.json.group;
  assert.equal(g.followers.length, 10); assert.ok(g.followers.every((f) => f.scale === 1));
  r = await post('/api/trade/copy/member', U.a.tok, { group: g.id, acct: A.m10 }); assert.equal(r.status, 409); assert.match(r.json.error, /up to 10/);
  r = await post('/api/trade/copy/remove', U.a.tok, { group: g.id, acct: A.m0 }); assert.equal(r.status, 200);
  r = await post('/api/trade/copy/member', U.a.tok, { group: 'CG' + g.id, acct: 'T' + A.m10 }); assert.equal(r.status, 200); assert.equal(r.json.added, true); assert.equal(r.json.group.followers.length, 10);
  r = await post('/api/trade/copy/end', U.a.tok, { group: g.id }); assert.equal(r.status, 200); assert.equal(r.json.group.status, 'ended');
  // the external engine: 5
  const ps = Array.from({ length: 6 }, (_, i) => A['p' + (i + 1)]);
  r = await post('/api/trade/copy/group', U.p.tok, { leader: A.p0, followers: ps }); assert.equal(r.status, 409); assert.match(r.json.error, /up to 5 followers/);
  r = await post('/api/trade/copy/group', U.p.tok, { leader: A.p0, followers: ps.slice(0, 5) }); assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.group.engine, 'pte'); assert.equal(r.json.group.maxFollowers, 5);
  r = await post('/api/trade/copy/member', U.p.tok, { group: r.json.group.id, acct: A.p6 }); assert.equal(r.status, 409); assert.match(r.json.error, /up to 5/);
  // more than 10 in one request is refused before any lookup
  r = await post('/api/trade/copy/group', U.p.tok, { leader: A.p0, followers: Array.from({ length: 11 }, (_, i) => i + 1) }); assert.equal(r.status, 409);
});

test('members: on / off / remove; the leader stays on; switching on needs an active account; another trader gets 404', async (t) => {
  if (skipHttp() || !G1) return t.skip('no group');
  // another trader: every route on this group is a 404
  for (const [p, b] of [['/api/trade/copy/member', { group: G1, acct: A.e10, on: false }], ['/api/trade/copy/member', { group: G1, acct: A.b1 }], ['/api/trade/copy/remove', { group: G1, acct: A.e10 }],
    ['/api/trade/copy/end', { group: G1 }], ['/api/trade/copy/pause', { group: G1, paused: true }]]) {
    const r = await post(p, U.b.tok, b); assert.equal(r.status, 404, p); assert.equal(r.json.error, NG, p);
  }
  assert.equal((await get('/api/trade/copy/activity?group=' + G1, U.b.tok)).status, 404);
  // trader a adding trader b's account to their own group: 404
  let r = await post('/api/trade/copy/member', U.a.tok, { group: G1, acct: A.b1 }); assert.equal(r.status, 404); assert.equal(r.json.error, NF);
  r = await post('/api/trade/copy/member', U.a.tok, { group: G1, acct: A.e10, on: false }); assert.equal(r.status, 200); assert.equal(r.json.added, false);
  const f = r.json.group.followers.find((x) => x.acct === A.e10); assert.equal(f.on, false); assert.equal(f.offReason, 'Switched off by you.');
  assert.equal((await post('/api/trade/copy/member', U.a.tok, { group: G1, acct: A.e10, on: 'false' })).status, 200, 'the same state again');
  assert.equal((await audits('T' + A.e10, 'trade.copy.off')).length, 1, 'no second audit row for the same state');
  r = await post('/api/trade/copy/member', U.a.tok, { group: G1, acct: A.e10, on: 'maybe' }); assert.equal(r.status, 400);
  r = await post('/api/trade/copy/member', U.a.tok, { group: G1, acct: A.e10 }); assert.equal(r.status, 400, 'a member call on a follower needs on');
  r = await post('/api/trade/copy/member', U.a.tok, { group: G1, acct: A.e50, on: false }); assert.equal(r.status, 409); assert.match(r.json.error, /leader can't be switched off/);
  r = await post('/api/trade/copy/remove', U.a.tok, { group: G1, acct: A.e50 }); assert.equal(r.status, 409); assert.match(r.json.error, /Use Stop Copying/);
  r = await post('/api/trade/copy/member', U.a.tok, { group: G1, acct: A.e25, on: false }); assert.equal(r.status, 404, 'off for an account not in the group');
  // a follower that broke a rule cannot be switched back on
  await db.q("UPDATE trade_accounts SET status='breached' WHERE id=$1", [A.e10]);
  r = await post('/api/trade/copy/member', U.a.tok, { group: G1, acct: A.e10, on: true }); assert.equal(r.status, 409); assert.match(r.json.error, /breached a rule/);
  await db.q("UPDATE trade_accounts SET status='active' WHERE id=$1", [A.e10]);
  r = await post('/api/trade/copy/member', U.a.tok, { group: G1, acct: A.e10, on: true }); assert.equal(r.status, 200); assert.equal(r.json.group.followers.find((x) => x.acct === A.e10).offReason, null);
  // remove keeps the account's own trading; it is free for another group and its scale is set again when it joins
  r = await post('/api/trade/copy/remove', U.a.tok, { group: G1, acct: A.e30 }); assert.equal(r.status, 200); assert.ok(!r.json.group.followers.some((x) => x.acct === A.e30));
  assert.equal(await roleIn(A.e30), null); assert.equal((await audits('T' + A.e30, 'trade.copy.remove')).length, 1);
  r = await post('/api/trade/copy/remove', U.a.tok, { group: G1, acct: A.e30 }); assert.equal(r.status, 404);
  r = await post('/api/trade/copy/member', U.a.tok, { group: G1, acct: A.e30 }); assert.equal(r.status, 200); assert.equal(r.json.added, true);
  assert.equal(r.json.group.followers.find((x) => x.acct === A.e30).scale, 0.6);
  const rows = await db.one('SELECT count(*)::int n FROM copy_members WHERE acct_id=$1', [A.e30]); assert.equal(rows.n, 2, 'a stay is a new row');
});

test('pause / resume, and the fan-out hooks (followersFor, memberOff, leaderDown)', async (t) => {
  if (skipHttp() || !G1) return t.skip('no group');
  let F = await CG.followersFor(A.e50); assert.equal(F.group.id, G1); assert.equal(F.group.status, 'active'); assert.equal(F.group.leader, A.e50);
  assert.deepEqual(F.followers.map((x) => x.acct).sort(), [A.f100, A.e10, A.prac, A.e30].sort()); assert.equal(F.followers.find((x) => x.acct === A.f100).scale, 2);
  assert.equal(F.group.accts[0], A.e50); assert.equal(F.group.accts.length, 5);
  assert.equal(await CG.followersFor(A.f100), null, 'a follower leads nothing');
  // memberOff: once, with the reason; a second call changes nothing; the account stays in the group (group.accts) but is not copied to
  let m = await CG.memberOff(A.e10, 'Switched off: FS-10K broke a rule.'); assert.deepEqual(m, { changed: true, group: G1 });
  m = await CG.memberOff(A.e10, 'again'); assert.equal(m.changed, false); assert.equal((await audits('T' + A.e10, 'trade.copy.off')).filter((x) => x.meta.by === 'system').length, 1);
  F = await CG.followersFor(A.e50); assert.ok(!F.followers.some((x) => x.acct === A.e10)); assert.ok(F.group.accts.includes(A.e10));
  assert.equal((await CG.memberOff(A.e25)).changed, false, 'not in a group');
  // leaderDown pauses the group (system); the trader cannot resume while the leader cannot trade
  await db.q("UPDATE trade_accounts SET status='breached' WHERE id=$1", [A.e50]);
  assert.deepEqual(await CG.leaderDown(A.e50, 'Paused: FS-50K broke a rule.'), { changed: true, group: G1 });
  assert.equal((await CG.leaderDown(A.e50, 'x')).changed, false);
  let r = await post('/api/trade/copy/pause', U.a.tok, { group: G1, paused: false }); assert.equal(r.status, 409); assert.match(r.json.error, /Copying stays paused/);
  await db.q("UPDATE trade_accounts SET status='active' WHERE id=$1", [A.e50]);
  r = await post('/api/trade/copy/pause', U.a.tok, { group: G1, paused: false }); assert.equal(r.status, 200); assert.equal(r.json.group.status, 'active'); assert.equal(r.json.group.pausedReason, null);
  r = await post('/api/trade/copy/pause', U.a.tok, { group: G1, paused: true }); assert.equal(r.status, 200); assert.equal(r.json.group.status, 'paused'); assert.equal(r.json.group.pausedReason, 'Paused by you.');
  r = await post('/api/trade/copy/pause', U.a.tok, { group: G1 }); assert.equal(r.status, 400);
  r = await post('/api/trade/copy/pause', U.a.tok, { group: G1, paused: false }); assert.equal(r.status, 200);
  const kinds = (await audits('CG' + G1)).map((x) => x.action);
  for (const k of ['create', 'off', 'on', 'remove', 'join', 'pause', 'resume']) assert.ok(kinds.includes('trade.copy.' + k), k);
  // the system rows carry no actor
  assert.ok((await audits('CG' + G1, 'trade.copy.pause')).some((x) => x.actor_id === null && x.meta.by === 'system'));
});

test('accounts list and boot rows carry copy', async (t) => {
  if (skipHttp() || !G1) return t.skip('no group');
  const r = await get('/api/trade/accounts', U.a.tok); assert.equal(r.status, 200);
  const row = (id) => r.json.accounts.find((x) => x.id === id);
  assert.deepEqual(row(A.e50).copy, { group: G1, role: 'leader', on: true, scale: 1, leaderId: A.e50, offReason: null, status: 'active' });
  assert.deepEqual(row(A.f100).copy, { group: G1, role: 'follower', on: true, scale: 2, leaderId: A.e50, offReason: null, status: 'active' });
  assert.deepEqual(row(A.e10).copy, { group: G1, role: 'follower', on: false, scale: 0.2, leaderId: A.e50, offReason: 'Switched off: FS-10K broke a rule.', status: 'active' });
  assert.equal(row(A.e25).copy, null); assert.equal(row(A.breached).copy, null);
  const b = await get('/api/trade/boot?acct=T' + A.f100, U.a.tok); assert.equal(b.status, 200);
  assert.equal(b.json.accounts.find((x) => x.id === A.f100).copy.role, 'follower');
  const pb = await get('/api/trade/accounts', U.p.tok); assert.equal(pb.status, 200);
  assert.equal(pb.json.accounts.find((x) => x.id === A.p0).copy.role, 'leader', 'engine account rows keep copy');
  // trader b's list never shows a's groups
  const bb = await get('/api/trade/accounts', U.b.tok); assert.ok(bb.json.accounts.every((x) => x.copy === null));
});

test('activity: actions with results, group changes, paging, another trader 404', async (t) => {
  if (skipHttp() || !G1) return t.skip('no group');
  const ids = [];
  for (let i = 0; i < 52; i++) ids.push((await db.one("INSERT INTO copy_actions(group_id,leader_acct,kind,market,state,payload) VALUES($1,$2,'order','BTC-PERP','done',$3) RETURNING id", [G1, A.e50, { side: 'buy', sz: 0.01, secret: { x: 1 }, note: 'internal' }])).id);
  await db.q("INSERT INTO copy_results(action_id,group_id,follower_acct,status,reason,size,filled,avg_px,latency_ms) VALUES($1,$2,$3,'skipped','Not enough margin.',0.02,0,null,12)", [ids[51], G1, A.f100]);
  let r = await get('/api/trade/copy/activity?group=CG' + G1, U.a.tok); assert.equal(r.status, 200);
  assert.equal(r.json.actions.length, 50); assert.equal(r.json.actions[0].id, ids[51]); assert.deepEqual(r.json.actions[0].detail, { side: 'buy', sz: 0.01 }, 'only whitelisted payload fields');
  assert.deepEqual(r.json.actions[0].results.map((x) => [x.acct, x.status, x.reason, x.latencyMs]), [[A.f100, 'skipped', 'Not enough margin.', 12]]);
  assert.ok(r.json.changes.length >= 5); assert.ok(r.json.changes.some((c) => c.kind === 'off' && c.reason === 'Switched off by you.'));
  assert.ok(r.json.next);
  r = await get(`/api/trade/copy/activity?group=${G1}&before=${r.json.next}`, U.a.tok);
  // the two oldest of ours, and any action the running fan-out queued earlier for this group (the stop row of a removed follower)
  assert.ok(ids.slice(0, 2).every((id) => r.json.actions.some((x) => x.id === id))); assert.ok(r.json.actions.length >= 2); assert.equal(r.json.next, null); assert.equal(r.json.changes, undefined);
  assert.equal((await get(`/api/trade/copy/activity?group=${G1}&before=abc`, U.a.tok)).status, 400);
  assert.equal((await get('/api/trade/copy/activity', U.a.tok)).status, 400);
  assert.equal((await get('/api/trade/copy/activity?group=99999999999', U.a.tok)).status, 404);
});

test('end: every account leaves, the group shows who was in it, and nothing more can change', async (t) => {
  if (skipHttp() || !G1) return t.skip('no group');
  let r = await post('/api/trade/copy/end', U.a.tok, { group: G1 }); assert.equal(r.status, 200); const g = r.json.group;
  assert.equal(g.status, 'ended'); assert.equal(g.endedReason, 'Stopped by you.'); assert.ok(g.endedAt); assert.equal(g.followers.length, 4); assert.ok(g.followers.every((f) => f.leftAt));
  for (const id of [A.e50, A.f100, A.e10, A.prac, A.e30]) { assert.equal(await roleIn(id), null); assert.equal((await audits('T' + id, 'trade.copy.end')).length, 1, 'T' + id); }
  assert.equal(await CG.followersFor(A.e50), null);
  for (const [p, b] of [['/api/trade/copy/end', { group: G1 }], ['/api/trade/copy/member', { group: G1, acct: A.e25 }], ['/api/trade/copy/pause', { group: G1, paused: true }]]) {
    r = await post(p, U.a.tok, b); assert.equal(r.status, 409, p); assert.match(r.json.error, /stopped/);
  }
  r = await get('/api/trade/copy?ended=1', U.a.tok); assert.ok(r.json.ended.some((x) => x.id === G1)); assert.ok(!r.json.groups.some((x) => x.id === G1));
  // the accounts can form a new group (the old leader now follows: no chain, since the old group has ended)
  r = await post('/api/trade/copy/group', U.a.tok, { leader: A.f100, followers: [A.e50] }); assert.equal(r.status, 200); assert.equal(r.json.group.followers[0].scale, 0.5);
  // removing the last follower ends the group
  r = await post('/api/trade/copy/remove', U.a.tok, { group: r.json.group.id, acct: A.e50 }); assert.equal(r.status, 200); assert.equal(r.json.group.status, 'ended'); assert.equal(r.json.group.endedReason, 'Stopped: its last follower was removed.');
});

test('stopping: positions keep (default) or close, stored per follower, hook after the commit, pending until done', async (t) => {
  if (skipHttp()) return t.skip('no local server or database');
  const row = (gid, id) => db.one('SELECT close_copied, close_done_at FROM copy_members WHERE group_id=$1 AND acct_id=$2', [gid, id]);
  let r = await post('/api/trade/copy/group', U.a.tok, { leader: A.m4, followers: [A.m5, A.m6, A.m7] }); assert.equal(r.status, 200); const gid = r.json.group.id;
  // a value other than keep / close is refused and changes nothing
  r = await post('/api/trade/copy/remove', U.a.tok, { group: gid, acct: A.m5, positions: 'sell' }); assert.equal(r.status, 400); assert.match(r.json.error, /Keep Copied Positions Open or Close Copied Positions At Market/);
  r = await post('/api/trade/copy/end', U.a.tok, { group: gid, positions: true }); assert.equal(r.status, 400);
  assert.equal((await roleIn(A.m5)).group, gid);
  // remove with no choice keeps; with close records the request on that follower only
  r = await post('/api/trade/copy/remove', U.a.tok, { group: gid, acct: A.m5 }); assert.equal(r.status, 200); assert.equal((await row(gid, A.m5)).close_copied, false);
  assert.equal((await audits('T' + A.m5, 'trade.copy.remove'))[0].meta.positions, 'keep');
  r = await post('/api/trade/copy/remove', U.a.tok, { group: gid, acct: A.m6, positions: 'close' }); assert.equal(r.status, 200); assert.equal((await row(gid, A.m6)).close_copied, true);
  assert.equal((await audits('T' + A.m6, 'trade.copy.remove'))[0].meta.positions, 'close');
  // end with close: every follower still in it, never the leader; the hook runs after the commit with the member rows
  const seen = []; CG.onStop((ev) => { seen.push(ev); });
  await CG.end(U.a.id, gid, { positions: 'close' }); await new Promise((ok) => setTimeout(ok, 50));
  assert.equal((await row(gid, A.m7)).close_copied, true); assert.equal((await row(gid, A.m4)).close_copied, false);
  assert.equal(seen.length, 1); assert.equal(seen[0].action, 'end'); assert.equal(seen[0].closeCopied, true); assert.deepEqual(seen[0].accts.sort(), [A.m4, A.m7].sort()); assert.equal(seen[0].members.length, 1);
  assert.equal((await audits('CG' + gid, 'trade.copy.end'))[0].meta.positions, 'close');
  // m6 left over HTTP, so the lane server's fan-out may already have done its close (close_done_at); m7 was ended in this process
  const P = (await CG.pendingCloses()).filter((x) => x.group === gid); const m6 = await row(gid, A.m6);
  assert.ok(P.some((x) => x.acct === A.m7)); assert.ok(P.some((x) => x.acct === A.m6) || m6.close_done_at, 'm6 pending or done');
  const p7 = P.find((x) => x.acct === A.m7);
  assert.equal(await CG.closeDone(p7.member), true); assert.equal(await CG.closeDone(p7.member), false, 'done once');
  assert.ok(!(await CG.pendingCloses()).some((x) => x.member === p7.member));
  const E = await get('/api/trade/copy?ended=1', U.a.tok); const eg = E.json.ended.find((x) => x.id === gid);
  assert.equal(eg.followers.find((f) => f.acct === A.m7).positions, 'close'); assert.equal(eg.leader.positions, 'keep');
});

test('launch switch: off hides Copy Trading and refuses starting; staff only for staff logins; a group left when it goes off can be wound down', async (t) => {
  if (skipHttp()) return t.skip('no lane server');
  const OFF = "Copy Trading isn't available yet.";
  const refused = (r, what) => { assert.equal(r.status, 403, what); assert.equal(r.json.code, 'copy_off', what); assert.equal(r.json.error, OFF, what); };
  try {
    await setSwitch('off');
    let r = await get('/api/trade/copy?ended=1', U.s.tok); assert.equal(r.status, 200);
    assert.equal(r.json.enabled, false); assert.deepEqual(r.json.groups, []); assert.deepEqual(r.json.available, []); assert.deepEqual(r.json.locked, []); assert.deepEqual(r.json.ended, []);
    refused(await post('/api/trade/copy/group', U.s.tok, { leader: A.s1, followers: [A.s2] }), 'start');
    assert.equal(await roleIn(A.s1), null, 'nothing made');
    // the accounts list keeps its copy field (null: in no group)
    const L = await get('/api/trade/accounts', U.s.tok); assert.ok(L.json.accounts.filter((x) => x.kind !== 'practice').every((x) => x.copy === null));
    // staff only: a trader is still refused; a staff login (support here) can start
    await setSwitch('staff');
    refused(await post('/api/trade/copy/group', U.s.tok, { leader: A.s1, followers: [A.s2] }), 'staff mode, trader');
    await db.q("UPDATE users SET role='support' WHERE id=$1", [U.s.id]);
    r = await get('/api/trade/copy', U.s.tok); assert.equal(r.json.enabled, true); assert.ok(r.json.available.length >= 4);
    r = await post('/api/trade/copy/group', U.s.tok, { leader: A.s1, followers: [A.s2, A.s3] }); assert.equal(r.status, 200, JSON.stringify(r.json)); const g = r.json.group.id;
    // the owner is a trader again (or the switch goes off): the group is still listed so it can be wound down; nothing can start or grow
    await db.q("UPDATE users SET role='trader' WHERE id=$1", [U.s.id]);
    r = await get('/api/trade/copy?ended=1', U.s.tok); assert.equal(r.json.enabled, false); assert.deepEqual(r.json.groups.map((x) => x.id), [g]); assert.deepEqual(r.json.available, []);
    assert.equal((await get('/api/trade/copy/activity?group=' + g, U.s.tok)).status, 200, 'its activity still reads');
    refused(await post('/api/trade/copy/member', U.s.tok, { group: g, acct: A.s4 }), 'add a follower');
    r = await post('/api/trade/copy/member', U.s.tok, { group: g, acct: A.s3, on: false }); assert.equal(r.status, 200, 'switch off works');
    refused(await post('/api/trade/copy/member', U.s.tok, { group: g, acct: A.s3, on: true }), 'switch back on');
    r = await post('/api/trade/copy/pause', U.s.tok, { group: g, paused: true }); assert.equal(r.status, 200, 'pause works'); assert.equal(r.json.group.status, 'paused');
    refused(await post('/api/trade/copy/pause', U.s.tok, { group: g, paused: false }), 'resume');
    r = await post('/api/trade/copy/remove', U.s.tok, { group: g, acct: A.s3 }); assert.equal(r.status, 200, 'remove works');
    await setSwitch('off');
    r = await post('/api/trade/copy/end', U.s.tok, { group: g, positions: 'keep' }); assert.equal(r.status, 200, 'stop works'); assert.equal(r.json.group.status, 'ended');
    r = await get('/api/trade/copy?ended=1', U.s.tok); assert.equal(r.json.enabled, false); assert.deepEqual(r.json.groups, []); assert.deepEqual(r.json.ended, [], 'no live group: nothing shows');
    // on for everyone: the same trader sees it and can start again
    await setSwitch('all');
    r = await get('/api/trade/copy', U.s.tok); assert.equal(r.json.enabled, true); assert.ok(r.json.available.some((x) => x.acct === A.s1));
  } finally { await db.q("UPDATE users SET role='trader' WHERE id=$1", [U.s.id]); await setSwitch('all'); }
});

test('two tabs at once: the same account never lands in two groups', async (t) => {
  if (skipHttp()) return t.skip('no local server or database');
  const R = await Promise.all([post('/api/trade/copy/group', U.a.tok, { leader: A.m1, followers: [A.m2] }), post('/api/trade/copy/group', U.a.tok, { leader: A.m3, followers: [A.m2] })]);
  // (m1-m3: free again after the max-followers test ended its group)
  assert.deepEqual(R.map((r) => r.status).sort(), [200, 409]);
  const n = await db.one('SELECT count(*)::int n FROM copy_members WHERE acct_id=$1 AND left_at IS NULL', [A.m2]); assert.equal(n.n, 1);
});

test('rate limit: 20 changes per 10 s per trader', async (t) => {
  if (skipHttp()) return t.skip('no local server or database');
  const S = []; for (let i = 0; i < 21; i++) S.push((await rawPost('/api/trade/copy/end', U.r.tok, { group: 'x' })).status);
  if (S[20] !== 429 && S.every((s) => s === 404)) return t.skip('limits are off on this server (QA_NO_LIMIT)');
  assert.ok(S.slice(0, 20).every((s) => s === 404), S.join(',')); assert.equal(S[20], 429);
  // another trader is not affected
  assert.equal((await rawPost('/api/trade/copy/end', U.b.tok, { group: 'x' })).status, 404);
});
