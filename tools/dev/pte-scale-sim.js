#!/usr/bin/env node
'use strict';
// Engine (PTE) capacity simulation against the local fake engine (tools/dev/pte-fake, its own process on 127.0.0.1), never the
// real gateway. Gap report row I: 5,000 accounts (2 per trader), a fifth with an open BTC position, 10 trades a second across the
// book, marks stepping every 500 ms, and N traders with the dashboard open (GET /api/trader/live every 2 s, which calls
// server/pte/live.js many() for their accounts).
//
// Scenarios, each SECS seconds:
//   before          live.js as on main (BEFORE_LIVE, default /home/claude/fundedsky/server/pte/live.js) with main's client: one
//                   GET per account per 5 s through the platform bucket (15 a second)
//   after @ 20      this lane's live.js fed by the account stream (server/pte/ws.js, pool 'platform', capacity.apply at the engine's
//                   default 20 connections, 4 kept for market data: 3,200 accounts fit, the rest read by REST)
//   after @ 30      the same with the cap raised to 30 (the fake allows 30)
// Printed per scenario: live.js engine requests a second, reads answered (not null), and the equity difference from the fake's
// own figure (a sample of answers, each checked by a direct read right after), plus this process's event-loop lag.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node tools/dev/pte-scale-sim.js [--accounts 5000]
//     [--viewers 100,500,1000,2500] [--secs 15] [--out /tmp/team/pte-scale/sim.json] [--port 8791]

const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf('--' + n); return i < 0 ? d : args[i + 1]; };
const ACCOUNTS = Number(flag('accounts', 5000));
const VIEWERS = String(flag('viewers', '100,500,1000,2500')).split(',').map(Number);
const SECS = Number(flag('secs', 15));
const OUT = flag('out', '/tmp/team/pte-scale/sim.json');
const PORT = Number(flag('port', 8791));
const ROOT = path.join(__dirname, '..', '..');
const BEFORE = process.env.BEFORE_LIVE || '/home/claude/fundedsky/server/pte/live.js';

const okDb = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1'].includes(u.hostname) && /^\/fs_[a-z0-9_]+$/.test(u.pathname); } catch (e) { return false; } })();
if (!okDb || process.env.NODE_ENV === 'production' || Object.keys(process.env).some((k) => /^RAILWAY_/.test(k))) { console.error('Set DATABASE_URL to a local lane database (fs_<lane>).'); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r1 = (x) => Math.round(x * 10) / 10;
const BASE = 'http://127.0.0.1:' + PORT;

(async () => {
  const child = spawn(process.execPath, [path.join(ROOT, 'tools', 'dev', 'pte-fake', 'server.js'), '--port', String(PORT), '--delay', '0', '--ws-connections', '30'], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((res, rej) => { child.stdout.on('data', (d) => { if (/fake engine on/.test(String(d))) res(); }); child.on('exit', (c) => rej(new Error('fake exited ' + c))); });
  const done = () => { try { child.kill(); } catch (e) { /* gone */ } };
  process.on('exit', done);
  process.env.PTE_BASE = BASE;

  // direct calls to the fake (setup, activity, truth checks), outside our client and its counters; the fake's documented test pair
  const tok = (await (await fetch(BASE + '/v1/auth/tokens', { method: 'POST', headers: { authorization: 'Basic ' + Buffer.from('pte_test_key:pte_test_secret').toString('base64'), 'content-type': 'application/json' }, body: JSON.stringify({ role: 'platform', subject: 'fs-backend', ttlSec: 3600 }) })).json()).token;
  const raw = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return r.status < 300 ? r.json().catch(() => null) : null; };
  const pool = async (list, n, fn) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) { const x = list[i++]; await fn(x); } })); };

  // ---------- 5,000 accounts, 2 per trader; a fifth hold a BTC position ----------
  const ids = []; const tas = [];
  for (let i = 0; i < ACCOUNTS; i++) { const id = 'fs-SIM-' + String(i).padStart(5, '0'); const uid = 1 + Math.floor(i / 2); ids.push(id); tas.push({ id: 100000 + i, user_id: uid, engine: 'pte', status: 'active', ext_id: id, balance: '25000' }); }
  await pool(ids, 50, (id) => raw('POST', '/v1/accounts', { accountId: id, traderId: 'u' + (1 + Math.floor(Number(id.slice(7)) / 2)), initialBalance: '25000', config: { phase: 'EVALUATION', maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045' } }));
  let n = 0; const order = (id, side, qty) => raw('POST', '/v1/accounts/' + id + '/orders', { clientOrderId: 'sim' + (++n) + 'x', instrumentId: 'BTCUSDT-PERP', side, type: 'MARKET', qty: String(qty) }).catch(() => null);
  await pool(ids.filter((_, i) => i % 5 === 0), 50, (id) => order(id, 'BUY', '0.01'));
  await sleep(500);
  console.log(`fake (own process): ${ACCOUNTS} accounts, ${Math.ceil(ACCOUNTS / 5)} with an open position`);

  let actT = null; let walkT = null;
  const activity = (on) => {
    clearInterval(actT); clearInterval(walkT); if (!on) return;
    actT = setInterval(() => { order(ids[Math.floor(Math.random() * ids.length)], Math.random() < 0.5 ? 'BUY' : 'SELL', '0.001'); }, 100);
    walkT = setInterval(() => { fetch(BASE + '/_fake/walk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"steps":1}' }).catch(() => {}); }, 500);
  };

  async function scenario(name, LIVE, nViewers) {
    LIVE.reset();
    const real = LIVE._opts.call; let asked = 0; const kinds = {};
    LIVE._opts.call = (m, p, o) => { asked++; const k = p === '/v1/accounts' ? (o && o.query && o.query.status ? 'sweep page' : 'per trader') : 'by id'; kinds[k] = (kinds[k] || 0) + 1; return real(m, p, o); };
    const traders = new Map(); for (const t of tas) { if (!traders.has(t.user_id)) traders.set(t.user_id, []); traders.get(t.user_id).push(t); }
    const viewers = [...traders.values()].slice(0, nViewers);
    let reads = 0; let answered = 0; const errs = []; let checking = 0;
    const timers = []; const t0 = Date.now(); let stop = false;
    let lag = 0; let lagAt = Date.now(); timers.push(setInterval(() => { const t = Date.now(); lag = Math.max(lag, t - lagAt - 100); lagAt = t; }, 100));
    const poll = async (L) => {
      if (stop) return;
      const m = await LIVE.many(L).catch(() => ({}));
      for (const ta of L) {
        reads++; const v = m[ta.id]; if (!v || !('equity' in v)) continue; answered++;
        // about 1 answer in 50 is checked against the engine's own equity read straight after (at most 20 checks at a time)
        if (Math.random() < 0.02 && checking < 20) { checking++; raw('GET', '/v1/accounts/' + ta.ext_id).then((a) => { if (a) errs.push(Math.abs(Number(a.equity) - v.equity)); }).finally(() => { checking--; }); }
      }
    };
    for (const L of viewers) { const h = setTimeout(() => { poll(L); timers.push(setInterval(() => poll(L), 2000)); }, Math.random() * 2000); timers.push(h); }
    await sleep(SECS * 1000); stop = true; for (const h of timers) { clearTimeout(h); clearInterval(h); }
    const secs = (Date.now() - t0) / 1000;
    await sleep(500);
    LIVE._opts.call = real;
    errs.sort((a, b) => a - b);
    const q = (f) => (errs.length ? Math.round(errs[Math.min(errs.length - 1, Math.floor(f * errs.length))] * 100) / 100 : null);
    const out = { name, viewers: nViewers, accountsViewed: viewers.reduce((a, L) => a + L.length, 0), secs: r1(secs), restPerSec: r1(asked / secs), byKind: Object.fromEntries(Object.entries(kinds).map(([k, x]) => [k, r1(x / secs)])),
      reads, answeredPct: reads ? r1((answered / reads) * 100) : 0, equityChecks: errs.length, equityErrP50: q(0.5), equityErrP99: q(0.99), equityErrMax: q(1), lagMaxMs: lag, stats: LIVE.stats ? LIVE.stats() : null };
    console.log(`${name.padEnd(11)} viewers ${String(nViewers).padStart(5)} (${String(out.accountsViewed).padStart(5)} accts)  live.js REST ${String(out.restPerSec).padStart(6)}/s  answered ${String(out.answeredPct).padStart(5)}%  equity diff p50 $${out.equityErrP50} p99 $${out.equityErrP99}  lag ${lag} ms  ${JSON.stringify(out.byKind)}`);
    return out;
  }

  const results = { at: new Date().toISOString(), accounts: ACCOUNTS, open: Math.ceil(ACCOUNTS / 5), secs: SECS, before: [], after20: [], after30: [], stream: {} };
  const creds = async () => ({ apiKey: 'pte_test_key', apiSecret: 'pte_test_secret', gatewayUrl: '' });

  // ---------- before ----------
  {
    const C0 = require(path.join(path.dirname(BEFORE), 'client')); C0.setCredentials(creds); C0.configure({ log: () => {} });
    const L0 = require(BEFORE); L0._opts.ttlMs = 5000;
    const err = console.error; let quietN = 0; console.error = (...a) => { if (/not readable/.test(String(a[0]))) { quietN++; return; } err(...a); };
    activity(true);
    for (const v of VIEWERS) results.before.push(await scenario('before', L0, v));
    activity(false);
    console.error = err; results.beforeUnreadableLogs = quietN;
  }
  await sleep(3000);

  // ---------- after: the account stream at 20 connections, then 30 ----------
  const C = require(path.join(ROOT, 'server', 'pte', 'client')); C.setCredentials(creds); C.configure({ log: () => {} });
  const WS = require(path.join(ROOT, 'server', 'pte', 'ws'));
  const CAP = require(path.join(ROOT, 'server', 'pte', 'capacity'));
  const LIVE = require(path.join(ROOT, 'server', 'pte', 'live'));
  const MK = require(path.join(ROOT, 'server', 'pte', 'market'));
  const alerts = [];
  CAP.configure({ alert: (t) => alerts.push(t), audit: async () => {} });
  WS.pools.on('capacity', (c) => { CAP.onCapacity(c).catch(() => {}); });
  CAP.apply({ connections: 20, accounts: 200, reserve: 4, warnPct: 80 });
  const M = MK.create({ offered: null, controls: async () => {}, statusOf: () => 'open', marketStatus: () => ({ all: false, status: {} }), config: async () => ({}), ours: null, log: () => {} });
  await M.ready();
  const stream = WS.createStream({ url: await C.wsUrl(), getToken: ({ force } = {}) => C.tokenInfo({ role: 'platform', subject: 'fs-backend' }, !!force), pool: 'platform', log: () => {} });
  stream.on('event', (ev) => LIVE.onStream(ev));
  LIVE._opts.streamLive = (ext) => stream.liveness(ext);
  LIVE._opts.markOf = (pid) => { const id = M.ourId(pid); const q = id ? M.quote(id) : null; return q && !q.halted && q.mark > 0 ? q.mark : null; };
  // live only (no replay): a fresh follow's cursor does not matter for this measurement
  const followAll = () => { let ok = 0; for (const id of ids) if (stream.follow(id)) ok++; return ok; };
  const confirmed = async (want, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (ids.filter((id) => stream.liveness(id)).length >= want) return true; await sleep(100); } return false; };
  let t = Date.now(); followAll(); stream.start();
  await confirmed(stream.capacity().used, 30000);
  results.stream.at20 = Object.assign(stream.capacity(), { confirmedMs: Date.now() - t, perConn: stream.status().map((c) => c.accounts), alerts: alerts.slice() });
  console.log('stream at 20:', JSON.stringify({ used: results.stream.at20.used, waiting: results.stream.at20.waiting, cap: results.stream.at20.cap, level: results.stream.at20.level, poolConns: results.stream.at20.poolConns, confirmedMs: results.stream.at20.confirmedMs }));
  for (const a of alerts) console.log('  alert: ' + a);
  await sleep(5000);
  activity(true);
  for (const v of VIEWERS) results.after20.push(await scenario('after @ 20', LIVE, v));
  activity(false);

  CAP.apply({ connections: 30, accounts: 200, reserve: 4, warnPct: 80 });
  t = Date.now(); followAll();
  await confirmed(ACCOUNTS, 30000);
  results.stream.at30 = Object.assign(stream.capacity(), { confirmedMs: Date.now() - t, perConn: stream.status().map((c) => c.accounts), alerts: alerts.slice() });
  console.log('stream at 30:', JSON.stringify({ used: results.stream.at30.used, waiting: results.stream.at30.waiting, cap: results.stream.at30.cap, level: results.stream.at30.level, poolConns: results.stream.at30.poolConns, confirmedMs: results.stream.at30.confirmedMs, perConn: results.stream.at30.perConn }));
  await sleep(3000);
  activity(true);
  for (const v of VIEWERS) results.after30.push(await scenario('after @ 30', LIVE, v));
  activity(false);

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2));
  console.log('written ' + OUT);
  stream.stop(); M.stop(); done();
  try { await require(path.join(ROOT, 'server', 'db')).pool.end(); } catch (e) { /* none */ }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
