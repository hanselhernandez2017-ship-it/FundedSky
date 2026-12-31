#!/usr/bin/env node
// Engine (PTE) stream capacity (server/pte/capacity.js): limits from Back Office (kv pte.ws.limits), else env, else the engine's
// defaults; saving needs confirm and a reason, refuses numbers out of range, is audited with the difference and applies to the
// platform pool of server/pte/ws.js at once; Use Defaults clears it; the capacity alert goes once per level, with an audit row.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/pte_capacity.test.js
//
// Local lane database only. The kv rows and audit rows made here are removed at the end (the kv row is put back as it was).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T = DB_OK ? test : test.skip;

const CAP = require('../../server/pte/capacity');
const WS = require('../../server/pte/ws');

test('words: what the alert says at each level', () => {
  const c = { used: 3250, waiting: 0, cap: 4000, pct: 81.3, connCap: 24, reserve: 4, perConn: 200 };
  assert.match(CAP.words(Object.assign({}, c, { level: 'warn' })), /^Trading engine stream is filling up: 3,250 of 4,000 accounts followed live \(81\.3%; 20 connections x 200, 4 kept for market data\)\. Ask the engine team/);
  assert.match(CAP.words(Object.assign({}, c, { level: 'critical' })), /almost full/);
  assert.match(CAP.words(Object.assign({}, c, { level: 'full', waiting: 1 })), /full: 1 more account is waiting for room/);
  assert.match(CAP.words(Object.assign({}, c, { level: 'full', waiting: 7 })), /7 more accounts are waiting/);
  assert.equal(CAP.critOf(80), 95); assert.equal(CAP.critOf(88), 98); assert.equal(CAP.critOf(95), 100);
});

let db; let keep = null; const AUD0 = { id: 0 };
const ENVK = Object.values(CAP.ENV); const envKeep = {};
test.before(async () => {
  if (!DB_OK) return;
  db = require('../../server/db');
  keep = await db.one('SELECT v FROM kv WHERE k=$1', [CAP.KEY]);
  AUD0.id = (await db.one('SELECT COALESCE(max(id),0)::bigint id FROM audit')).id;
  for (const k of ENVK) { envKeep[k] = process.env[k]; delete process.env[k]; }
  await db.q('DELETE FROM kv WHERE k=$1', [CAP.KEY]);
});
test.after(async () => {
  if (!DB_OK) return;
  await db.q('DELETE FROM kv WHERE k=$1', [CAP.KEY]);
  if (keep) await db.q('INSERT INTO kv(k, v) VALUES($1, $2::jsonb)', [CAP.KEY, JSON.stringify(keep.v)]);
  await db.q("DELETE FROM audit WHERE id > $1 AND action IN ('pte.ws.limits', 'pte.ws.capacity')", [AUD0.id]);
  for (const k of ENVK) { if (envKeep[k] === undefined) delete process.env[k]; else process.env[k] = envKeep[k]; }
  CAP.stop(); await db.pool.end().catch(() => {});
});

const ADMIN = { id: 1, first: 'QA', last: 'Admin' };
T('read: defaults, then env, then what is saved here; out-of-range env values are ignored', async () => {
  let r = await CAP.read();
  assert.deepEqual(r.limits, { connections: 20, accounts: 200, reserve: 4, warnPct: 80 });
  assert.deepEqual(r.source, { connections: 'default', accounts: 'default', reserve: 'default', warnPct: 'default' });
  process.env.PTE_WS_CONNECTIONS = '30'; process.env.PTE_WS_ACCOUNTS = '5000';
  try {
    r = await CAP.read();
    assert.equal(r.limits.connections, 30); assert.equal(r.source.connections, 'env'); assert.equal(r.limits.accounts, 200, '5,000 per connection is out of range');
    await CAP.save(ADMIN, { confirm: true, reason: 'Roman agreed 40', connections: 40 });
    r = await CAP.read(); assert.equal(r.limits.connections, 40); assert.equal(r.source.connections, 'saved', 'Back Office wins over env');
  } finally { delete process.env.PTE_WS_CONNECTIONS; delete process.env.PTE_WS_ACCOUNTS; await db.q('DELETE FROM kv WHERE k=$1', [CAP.KEY]); }
});

T('save: confirm and a reason; whole numbers in range; reserve under connections; audited with the difference; applied to the pool', async () => {
  CAP._reset();
  const bad = async (b, re) => assert.rejects(CAP.save(ADMIN, b), (e) => re.test(e.message), JSON.stringify(b));
  await bad({ reason: 'x y z', connections: 30 }, /Confirm the change first/);
  await bad({ confirm: true, reason: 'no', connections: 30 }, /Add a reason/);
  await bad({ confirm: true, reason: 'raise', connections: 0 }, /Connections must be a whole number from 1 to 200/);
  await bad({ confirm: true, reason: 'raise', connections: 25.5 }, /Connections must be a whole number/);
  await bad({ confirm: true, reason: 'raise', accounts: '200; drop' }, /Accounts per Connection must be a whole number from 1 to 1000/);
  await bad({ confirm: true, reason: 'raise', warnPct: 99 }, /Alert At must be a whole number from 50 to 95/);
  await bad({ confirm: true, reason: 'raise', connections: 4, reserve: 4 }, /Kept for Market Data must be less than Connections/);
  await bad({ confirm: true, reason: 'raise' }, /Change at least one number/);
  assert.equal(await db.one('SELECT v FROM kv WHERE k=$1', [CAP.KEY]), null, 'nothing saved by a refusal (the transaction rolled back)');
  const out = await CAP.save(ADMIN, { confirm: true, reason: 'Roman raised our cap to 36 connections', connections: 36, warnPct: 75 });
  assert.deepEqual(out.limits, { connections: 36, accounts: 200, reserve: 4, warnPct: 75 });
  assert.deepEqual(out.diff, { connections: { from: 20, to: 36 }, warnPct: { from: 80, to: 75 } });
  const a = await db.one("SELECT actor_id, target, meta FROM audit WHERE id > $1 AND action='pte.ws.limits' ORDER BY id DESC LIMIT 1", [AUD0.id]);
  assert.equal(Number(a.actor_id), 1); assert.equal(a.target, CAP.KEY); assert.equal(a.meta.reason, 'Roman raised our cap to 36 connections'); assert.deepEqual(a.meta.diff.connections, { from: 20, to: 36 });
  assert.deepEqual(WS.poolLimits(CAP.POOL) && [WS.poolLimits(CAP.POOL).connections, WS.poolLimits(CAP.POOL).reserve, WS.poolLimits(CAP.POOL).warnPct, WS.poolLimits(CAP.POOL).critPct], [36, 4, 75, 95], 'the platform pool has them at once');
  const st = await CAP.status();
  assert.equal(st.cap, 32 * 200); assert.equal(st.changed.byName, 'QA Admin'); assert.equal(st.source.accounts, 'default');
  // a second save keeps the first one's fields
  await CAP.save(ADMIN, { confirm: true, reason: 'per connection too', accounts: 250 });
  assert.deepEqual((await CAP.read()).limits, { connections: 36, accounts: 250, reserve: 4, warnPct: 75 });
  // Use Defaults
  const r = await CAP.save(ADMIN, { confirm: true, reason: 'back to the engine defaults', reset: true });
  assert.deepEqual(r.limits, { connections: 20, accounts: 200, reserve: 4, warnPct: 80 });
  assert.equal(await db.one('SELECT 1 FROM kv WHERE k=$1', [CAP.KEY]), null);
  assert.equal(WS.poolLimits(CAP.POOL).connections, 20);
  const n = await db.one("SELECT count(*)::int n FROM audit WHERE id > $1 AND action='pte.ws.limits' AND meta->>'reset'='true'", [AUD0.id]); assert.equal(n.n, 1);
});

T('alerts: once per level going up (an audit row each), again only after realertMs; back to ok is audited, not alerted', async () => {
  CAP._reset(); const said = [];
  const keepO = Object.assign({}, CAP._opts);
  CAP.configure({ alert: (t) => said.push(t), realertMs: 3600000 });
  try {
    const c = (level, used, waiting = 0) => ({ pool: 'platform', level, used, waiting, cap: 3200, pct: Math.round(((used + waiting) / 3200) * 1000) / 10, conns: 16, connCap: 20, perConn: 200, reserve: 4 });
    await CAP.onCapacity(c('warn', 2560)); await CAP.onCapacity(c('critical', 3040)); await CAP.onCapacity(c('full', 3200, 3));
    assert.equal(said.length, 3); assert.match(said[2], /full: 3 more accounts are waiting/);
    await CAP.onCapacity(c('critical', 3200)); assert.equal(said.length, 3, 'going down is not alerted');
    await CAP.onCapacity(c('full', 3200, 1)); assert.equal(said.length, 3, 'full again within realertMs: no second alert');
    await CAP.onCapacity(c('ok', 1000)); await CAP.onCapacity(c('warn', 2600)); assert.equal(said.length, 4, 'after ok the next rise is alerted again');
    await CAP.onCapacity(Object.assign(c('full', 1, 1), { pool: 'other' })); assert.equal(said.length, 4, 'another pool is not ours');
    const rows = await db.all("SELECT actor_id, meta FROM audit WHERE id > $1 AND action='pte.ws.capacity' ORDER BY id", [AUD0.id]);
    assert.deepEqual(rows.map((r) => r.meta.level), ['warn', 'critical', 'full', 'ok', 'warn']); assert.ok(rows.every((r) => r.actor_id === null), 'no actor: the system');
    const snap = await db.one('SELECT v FROM kv WHERE k=$1', [CAP.STATE_KEY]); assert.equal(snap.v.level, 'warn'); assert.equal(snap.v.used, 2600);
  } finally { Object.assign(CAP._opts, keepO); await db.q('DELETE FROM kv WHERE k=$1', [CAP.STATE_KEY]); }
});
