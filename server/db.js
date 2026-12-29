const { Pool, Client, types } = require('pg');
const { AsyncLocalStorage } = require('async_hooks');
types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v))); // NUMERIC -> number
types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10)));  // BIGINT -> number
types.setTypeParser(1082, (v) => v);                                    // DATE stays 'YYYY-MM-DD'
const url = process.env.DATABASE_URL || 'postgres://fs:fs@localhost/fundedsky';
const ssl = /localhost|127\.0\.0\.1|railway\.internal/.test(url) ? false : { rejectUnauthorized: false };
// Two pools on the same database.
// - Requests (pages, API, webhooks): 10 connections. Waiting more than 10 s for a free one, a statement over 30 s, or a transaction
//   left idle for 60 s fails with an error instead of hanging the request.
// - Background jobs (automations, the feed, the risk scan, workers, start-up migrations: anything run inside db.job()): a separate
//   pool of 5, so a busy job can never take the connections requests need. Jobs get longer limits (5 minutes); a step that needs
//   more sets its own with SET LOCAL inside its transaction. allowExitOnIdle: scripts and tests that never close it still exit.
// Each pool names itself (application_name), so pg_stat_activity shows which side holds a connection.
// Which pool a query uses is decided by where it runs (AsyncLocalStorage), so job code calls db.q / db.tx as before.
const REQ = { application_name: 'fundedsky-req', max: 10, connectionTimeoutMillis: 10000, idleTimeoutMillis: 30000, statement_timeout: 30000, idle_in_transaction_session_timeout: 60000 };
const JOB = { application_name: 'fundedsky-job', max: 5, connectionTimeoutMillis: 30000, idleTimeoutMillis: 30000, statement_timeout: 300000, idle_in_transaction_session_timeout: 300000, allowExitOnIdle: true };
// A connection that drops while idle in the pool (Postgres restart, network reset) is removed by pg and reported here. Without
// a listener Node treats the 'error' event as fatal and the whole app exits. The next query simply opens a new connection.
const watch = (p, name) => p.on('error', (e) => console.error(`[db] ${name} pool: idle connection lost (${(e && e.code) || 'no code'}): ${(e && e.message) || e}`));
const pool = watch(new Pool(Object.assign({ connectionString: url, ssl }, REQ)), 'request');
let jobPool = null;
const jobs = () => jobPool || (jobPool = watch(new Pool(Object.assign({ connectionString: url, ssl }, JOB)), 'job'));
const ctx = new AsyncLocalStorage();
const cur = () => (ctx.getStore() ? jobs() : pool);
// Run fn (and every timer and promise it starts) on the job pool
const job = (fn) => ctx.run(true, fn);
const q = (text, params) => cur().query(text, params);
const one = async (text, params) => (await cur().query(text, params)).rows[0] || null;
const all = async (text, params) => (await cur().query(text, params)).rows;
async function tx(fn) {
  const c = await cur().connect();
  let broken;
  // pg-pool listens for errors only on idle clients. A connection lost while checked out here (Postgres restart, or a transaction
  // left idle past idle_in_transaction_session_timeout) would otherwise be an unhandled 'error' event; the next query fails instead.
  const lost = (e) => { if (!broken) console.error(`[db] connection lost in a transaction (${(e && e.code) || 'no code'}): ${(e && e.message) || e}`); broken = broken || e; };
  c.on('error', lost);
  try { await c.query('BEGIN'); const r = await fn({ q: (t, p) => c.query(t, p), one: async (t, p) => (await c.query(t, p)).rows[0] || null, all: async (t, p) => (await c.query(t, p)).rows }); await c.query('COMMIT'); return r; }
  catch (e) {
    // A connection that cannot even roll back is broken: it is closed, never handed to the next caller
    await c.query('ROLLBACK').catch((re) => { broken = re; });
    throw e;
  } finally { c.removeListener('error', lost); c.release(broken); }
}
// One connection of its own, outside both pools, for session-level advisory locks held across many queries (the Copy Trading
// fan-out's lock per group, server/trade/copyfan.js). The caller listens for 'error', and ends it. -> a connected pg Client
// TCP keepalive (first probe after 10 s idle): a connection that died silently (a network drop, a proxy that forgot it) ends with an
// 'error' instead of looking alive, so the caller drops the locks it held and takes them again on a fresh connection.
async function session(name) {
  const c = new Client({ connectionString: url, ssl, application_name: name || 'fundedsky-session', statement_timeout: 30000, keepAlive: true, keepAliveInitialDelayMillis: 10000 });
  await c.connect(); return c;
}
// Closes both pools (shutdown)
async function end() { await Promise.all([pool.end(), jobPool ? jobPool.end() : null]); }
module.exports = { pool, q, one, all, tx, job, end, session, inJob: () => !!ctx.getStore(), jobPool: () => jobPool };
