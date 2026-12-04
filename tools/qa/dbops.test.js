#!/usr/bin/env node
// Tests for the database and background-job safety work (night-db): server/db.js (pool 'error' handler, timeouts, the separate
// job pool), server/lease.js (single-runner leases with a heartbeat), the risk scan's act lock (riskscan.actLocked), the feed and
// automations locks, and the process fault handlers in server/index.js.
//
//   node --test tools/qa/dbops.test.js                                                        static checks only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/dbops.test.js   also the database tests
//
// Database tests run only against a local database (localhost, named fs or fs_<lane>) and never with NODE_ENV=production or on
// Railway. They use their own kv keys (qa.lease.*) and advisory lock, and remove what they made.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const SKIP = !DB_OK && 'set DATABASE_URL to a local fs_<lane> database';
const src = (f) => fs.readFileSync(path.join(ROOT, 'server', f), 'utf8');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const db = require('../../server/db');

// ---------- static ----------
test('db.js: both pools have an error listener and bounded waits', () => {
  assert.ok(db.pool.listenerCount('error') >= 1, 'request pool has an error listener');
  const o = db.pool.options;
  assert.equal(o.max, 10);
  assert.ok(o.connectionTimeoutMillis > 0 && o.connectionTimeoutMillis <= 15000, 'connect timeout set');
  assert.ok(o.statement_timeout > 0 && o.statement_timeout <= 60000, 'statement timeout set');
  assert.ok(o.idle_in_transaction_session_timeout > 0, 'idle-in-transaction timeout set');
  db.job(() => db.q('SELECT 1').catch(() => {}));
  const J = db.jobPool();
  assert.ok(J && J !== db.pool, 'job pool made on first use');
  assert.ok(J.listenerCount('error') >= 1, 'job pool has an error listener');
  assert.ok(J.options.max <= 5 && J.options.allowExitOnIdle === true);
});

test('db.job: the job context follows timers and promises, and does not leak out', async () => {
  assert.equal(db.inJob(), false);
  const seen = await db.job(() => new Promise((ok) => setTimeout(() => Promise.resolve().then(() => ok(db.inJob())), 5)));
  assert.equal(seen, true);
  // a .then() chained outside the job runs outside it (index.js starts the HTTP server this way)
  const after = await db.job(async () => 1).then(() => db.inJob());
  assert.equal(after, false);
  assert.equal(db.inJob(), false);
});

test('index.js: unhandled rejections are logged, uncaught exceptions log and then shut down with code 1', () => {
  const s = src('index.js');
  assert.match(s, /process\.on\('unhandledRejection', \(e\) => \{ fault\('unhandledRejection', e\); \}\);/);
  assert.match(s, /process\.on\('uncaughtException'/);
  assert.match(s, /shutdown\('uncaughtException', \{ code: 1/);
  assert.match(s, /await db\.end\(\)/, 'shutdown closes both pools');
  assert.match(s, /db\.job\(\(\) => migrate\(\)\)\.then\(\(\) => db\.job\(async/, 'boot work and job timers on the job pool');
  // the HTTP server is started outside the job context
  const listen = s.indexOf('app.listen(PORT'); const jobEnd = s.indexOf('})).then(() => {');
  assert.ok(jobEnd > 0 && listen > jobEnd, 'app.listen comes after the job block closes');
});

test('automations.js: the inactivity notice goes only with a close this run made', () => {
  const s = src('automations.js');
  assert.match(s, /if \(shut\) \{ await core\.audit\(null, 'rule\.inactive'[^\n]*await core\.notify\(db, a\.user_id, `\$\{a\.id\} closed for inactivity`[^\n]*hit\('inactiveClosed'\); \} continue; \}/);
  assert.match(s, /acquire\('automations\.running', \{ staleSec: 600, beatSec: 60/);
});

test('timeouts: Stripe client and the Resend domain lookup', () => {
  assert.match(src('payments.js'), /require\('stripe'\)\(key, Object\.assign\(\{ timeout: 20000, maxNetworkRetries: 1 \}/);
  const a = src('admin.js');
  assert.match(a, /fetch\('https:\/\/api\.resend\.com\/domains', \{ headers: H, signal: AbortSignal\.timeout\(\d+\) \}\)/);
  assert.match(a, /fetch\('https:\/\/api\.resend\.com\/domains\/' \+ d0\.id, \{ headers: H, signal: AbortSignal\.timeout\(\d+\) \}\)/);
});

test('sim.js and riskscan.js: feed lease and scan overlap guard are wired in', () => {
  const s = src('sim.js');
  assert.match(s, /acquire\('sim\.feed', \{ staleSec: 55/);
  assert.match(s, /const run = \(\) => locked\(\(\) => tick\(\)/);
  assert.match(s, /setTimeout\(\(\) => locked\(\(\) => tick\(\)/);
  const r = src('riskscan.js');
  assert.match(r, /return actLocked\(storeAndAct\);/);
  assert.doesNotMatch(r, /SELECT pg_advisory_xact_lock\(hashtext\(\$1\)\)', \['fundedsky\.riskscan\.act'\]/, 'no blocking wait on a pooled connection');
  assert.match(r, /if \(running\) return running;/);
});

// ---------- database ----------
test('pools: the session settings reach Postgres', { skip: SKIP }, async () => {
  assert.equal((await db.one('SHOW statement_timeout')).statement_timeout, '30s');
  assert.equal((await db.one('SHOW idle_in_transaction_session_timeout')).idle_in_transaction_session_timeout, '1min');
  assert.equal((await db.one('SELECT current_setting($1) v', ['application_name'])).v, 'fundedsky-req');
  const j = await db.job(() => db.one("SELECT current_setting('statement_timeout') st, current_setting('application_name') app"));
  assert.deepEqual(j, { st: '5min', app: 'fundedsky-job' });
  // a statement over the limit fails instead of hanging (SET LOCAL lowers it for this test only)
  await assert.rejects(db.tx(async (c) => { await c.q("SET LOCAL statement_timeout = '200ms'"); await c.q('SELECT pg_sleep(2)'); }), (e) => e.code === '57014');
});

test('pool error: a connection dropped while idle is logged, the process carries on, the next query works', { skip: SKIP }, async () => {
  const lines = []; const orig = console.error; console.error = (...a) => lines.push(a.join(' '));
  try {
    const c = await db.pool.connect(); const pid = (await c.query('SELECT pg_backend_pid() p')).rows[0].p; c.release();
    // kill it from a separate connection, as a Postgres restart would
    const { Client } = require('pg'); const k = new Client({ connectionString: process.env.DATABASE_URL }); await k.connect();
    await k.query('SELECT pg_terminate_backend($1)', [pid]); await k.end();
    for (let i = 0; i < 40 && !lines.some((l) => l.includes('[db] request pool')); i++) await wait(50);
  } finally { console.error = orig; }
  assert.ok(lines.some((l) => l.includes('[db] request pool: idle connection lost')), 'logged: ' + lines.join(' | '));
  assert.equal((await db.one('SELECT 1 AS n')).n, 1);
});

test('tx: a connection that cannot roll back is closed, not reused; the original error is kept', { skip: SKIP }, async () => {
  const before = db.pool.totalCount;
  await assert.rejects(db.tx(async (c) => { const p = (await c.one('SELECT pg_backend_pid() p')).p;
    const { Client } = require('pg'); const k = new Client({ connectionString: process.env.DATABASE_URL }); await k.connect();
    await k.query('SELECT pg_terminate_backend($1)', [p]); await k.end(); await wait(100);
    throw new Error('step failed'); }), /step failed/);
  await wait(50);
  assert.ok(db.pool.totalCount <= before, 'broken client removed from the pool');
  assert.equal((await db.one('SELECT 2 AS n')).n, 2);
});

test('tx: a transaction left idle past the limit fails cleanly (no unhandled error event)', { skip: SKIP }, async () => {
  const lines = []; const orig = console.error; console.error = (...a) => lines.push(a.join(' '));
  try {
    await assert.rejects(db.tx(async (c) => { await c.q("SET LOCAL idle_in_transaction_session_timeout = '300ms'"); await wait(900); await c.q('SELECT 1'); }));
  } finally { console.error = orig; }
  assert.ok(lines.some((l) => l.includes('[db] connection lost in a transaction')), 'logged: ' + lines.join(' | '));
  assert.equal((await db.one('SELECT 3 AS n')).n, 3);
});

test('lease: one holder, heartbeat, release, takeover of a stale lease, and keep', { skip: SKIP }, async () => {
  const L = require('../../server/lease');
  const key = 'qa.lease.' + process.pid;
  try {
    const a = await L.acquire(key, { staleSec: 2, beatSec: 1 });
    assert.ok(a, 'first runner gets it');
    assert.equal(await L.acquire(key, { staleSec: 2 }), null, 'second runner is refused');
    // the heartbeat keeps a slow run's lease: after 3 s (longer than staleSec) it is still held
    await wait(3000);
    assert.equal(await L.acquire(key, { staleSec: 2 }), null, 'slow run not taken over');
    await a.release();
    assert.equal(await db.one('SELECT 1 FROM kv WHERE k=$1', [key]), null, 'released');
    // a crashed runner (no heartbeat) is taken over once stale, and the old holder notices on its next beat
    const b = await L.acquire(key, { staleSec: 1, beatSec: 3600 });
    await wait(1300);
    const c = await L.acquire(key, { staleSec: 1, beatSec: 3600 });
    assert.ok(c, 'stale lease taken over');
    assert.equal(await b.beat(), false); assert.equal(b.lost, true);
    await b.release();
    assert.ok(await db.one("SELECT 1 FROM kv WHERE k=$1 AND v->>'by'=$2", [key, c.by]), "the old holder's release does not remove the new lease");
    await c.release();
    // keep: no new run until staleSec after the last one started, even right after it ended
    const d = await L.acquire(key, { staleSec: 2 });
    await d.release({ keep: true });
    assert.equal(await L.acquire(key, { staleSec: 2 }), null, 'kept: too soon');
    await wait(2200);
    const e = await L.acquire(key, { staleSec: 2 });
    assert.ok(e, 'kept: free again after staleSec');
    await e.release();
    // maxSec: a run that goes on too long stops refreshing and is marked lost
    const f = await L.acquire(key, { staleSec: 5, beatSec: 3600, maxSec: 0.2 });
    await wait(300);
    assert.equal(await f.beat(), false); assert.equal(f.lost, true);
    await f.release();
  } finally { await db.q('DELETE FROM kv WHERE k=$1', [key]); }
});

test('automations.run: skipped while another runner holds the lease', { skip: SKIP }, async () => {
  const held = await db.one("SELECT v FROM kv WHERE k='automations.running'");
  if (held) return; // a real run is going on in this database: leave it alone
  await db.q("INSERT INTO kv(k,v) VALUES('automations.running', jsonb_build_object('at', now(), 'by', 'qa-other'))");
  try { assert.deepEqual(await require('../../server/automations').run(), { skipped: 'running' }); }
  finally { await db.q("DELETE FROM kv WHERE k='automations.running' AND v->>'by'='qa-other'"); }
});

test('risk scan act lock: waiting holds no connection, gives up with 409, and runs once free', { skip: SKIP }, async () => {
  const RS = require('../../server/riskscan');
  const { Client } = require('pg'); const k = new Client({ connectionString: process.env.DATABASE_URL }); await k.connect();
  try {
    await k.query("SELECT pg_advisory_lock(hashtext('fundedsky.riskscan.act'))");
    let ran = false; const t0 = Date.now();
    const p = RS.actLocked(async () => { ran = true; }, 3000);
    await wait(1000);
    // between tries the pool holds nothing for the waiting scan
    assert.equal(db.pool.totalCount - db.pool.idleCount, 0, 'no connection held while waiting');
    await assert.rejects(p, (e) => e.status === 409 && /already running/.test(e.message));
    assert.equal(ran, false); assert.ok(Date.now() - t0 >= 2900);
    await k.query("SELECT pg_advisory_unlock(hashtext('fundedsky.riskscan.act'))");
    assert.equal(await RS.actLocked(async () => { ran = true; return 'done'; }, 3000), 'done');
    assert.equal(ran, true);
  } finally { await k.end(); }
});

test.after(async () => { try { await db.end(); } catch (e) { /* no database */ } });
