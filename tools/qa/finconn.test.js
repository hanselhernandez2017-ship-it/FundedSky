#!/usr/bin/env node
// Tests for the Sky Data Connector (server/finconn.js, GET /api/intercom/fin/summary), against a running local lane.
//
//   FS_PORT=8104 DATABASE_URL=postgres://postgres@localhost:5433/fs_finconn \
//     FS_ADMIN_TOKEN=<admin> FS_SUPPORT_TOKEN=<support> FS_TRADER_TOKEN=<trader> node --test tools/qa/finconn.test.js
//
// Local only: refuses any database that is not fs_<lane> on localhost or /tmp, and NODE_ENV=production. The session tokens
// come from tools/dev/test-sessions.local.md (optional: without FS_ADMIN_TOKEN the throwaway token is made in the database).
// It saves the connector's kv row and the Intercom integrations row, switches Messenger Security "on" with a dummy value
// (not a key; nothing ever calls Intercom), and puts both back at the end, deleting the throwaway token and its audit rows.
// The rate limits are kept in the server's memory: run it once per server start (bash tools/dev/lane.sh up <name>).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const path = require('path');

const URL0 = process.env.DATABASE_URL || '';
if (process.env.NODE_ENV === 'production' || !/^postgres:\/\/[^@]*@(localhost|127\.0\.0\.1)(:\d+)?\/fs_[a-z0-9_]+$/.test(URL0)) {
  console.error('finconn.test: set DATABASE_URL to a local lane database (postgres://postgres@localhost:5433/fs_<lane>).'); process.exit(1);
}
const PORT = +(process.env.FS_PORT || 0); if (!(PORT >= 8101 && PORT <= 8199)) { console.error('finconn.test: set FS_PORT to the lane port (8101-8199).'); process.exit(1); }
const db = require(path.join(__dirname, '..', '..', 'server', 'db.js'));
const PATH = '/api/intercom/fin/summary';
// The test trader: the user behind FS_TRADER_TOKEN, else qa-trader1 (tools/dev/test-sessions.local.md); never a fixed id, since
// the local database is made again at times.
let TRADER_TID = ''; let TRADER_ID = 0;
async function qaTrader() {
  const tok = process.env.FS_TRADER_TOKEN || ''; const h = crypto.createHash('sha256').update(tok).digest('hex');
  const u = (tok && await db.one("SELECT u.id, u.tid FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.role='trader' AND u.status='active' AND s.token IN ($1,$2) LIMIT 1", [tok, h]))
    || await db.one("SELECT id, tid FROM users WHERE email='qa-trader1@example.test' AND role='trader' AND status='active'");
  if (!u) throw new Error('finconn.test: no test trader (set FS_TRADER_TOKEN to a trader session from tools/dev/test-sessions.local.md).');
  return u;
}

function req(method, p, headers) {
  return new Promise((ok, no) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: Object.assign({ Host: 'fundedsky.localhost:' + PORT }, headers || {}) }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { j = null; } ok({ status: res.statusCode, headers: res.headers, text: b, json: j }); });
    });
    r.on('error', no); r.end();
  });
}
const sum = (id, tok) => req('GET', PATH + (id == null ? '' : '?user_id=' + encodeURIComponent(id)), tok ? { Authorization: 'Bearer ' + tok } : {});
function admPost(p, sess) {
  return new Promise((ok, no) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method: 'POST', path: '/api/admin' + p, headers: { Host: 'admin.fundedsky.localhost:' + PORT, Origin: 'http://admin.fundedsky.localhost:' + PORT, Cookie: 'fs_sess=' + sess, 'Content-Type': 'application/json' } }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { j = null; } ok({ status: res.statusCode, json: j }); });
    });
    r.on('error', no); r.end('{}');
  });
}

let saved = { kv: null, ic: null }; let TOKEN = ''; const START = new Date();
test.before(async () => {
  const t = await qaTrader(); TRADER_TID = t.tid; TRADER_ID = t.id;
  saved.kv = await db.one("SELECT v FROM kv WHERE k='intercom.fin'");
  saved.ic = await db.one("SELECT * FROM integrations WHERE id='intercom'");
});
test.after(async () => {
  if (saved.kv) await db.q("UPDATE kv SET v=$1 WHERE k='intercom.fin'", [JSON.stringify(saved.kv.v)]); else await db.q("DELETE FROM kv WHERE k='intercom.fin'");
  if (saved.ic) await db.q('UPDATE integrations SET config=$2, enabled=$3 WHERE id=$1', ['intercom', saved.ic.config, saved.ic.enabled]); else await db.q("DELETE FROM integrations WHERE id='intercom'");
  await db.q("DELETE FROM audit WHERE action LIKE 'intercom.fin%' AND created_at >= $1", [START]);
  TOKEN = ''; await db.pool.end();
});

test('no token set: 503', async () => {
  await db.q("DELETE FROM kv WHERE k='intercom.fin'");
  const r = await sum(TRADER_TID, 'fsky_fin_' + 'x'.repeat(43));
  assert.equal(r.status, 503); assert.equal(r.headers['cache-control'], 'no-store');
});

test('making the token: admin only, shown once, only a hash stored', async () => {
  for (const [k, who] of [['FS_SUPPORT_TOKEN', 'support'], ['FS_TRADER_TOKEN', 'trader']]) {
    if (!process.env[k]) continue;
    const r = await admPost('/integrations/intercom/fin/rotate', process.env[k]);
    assert.ok([401, 403].includes(r.status), who + ' must be refused, got ' + r.status);
  }
  if (process.env.FS_ADMIN_TOKEN) {
    const r = await admPost('/integrations/intercom/fin/rotate', process.env.FS_ADMIN_TOKEN);
    assert.equal(r.status, 200); TOKEN = r.json.token; assert.match(TOKEN, /^fsky_fin_[A-Za-z0-9_-]{43}$/);
  } else {
    TOKEN = 'fsky_fin_' + crypto.randomBytes(32).toString('base64url');
    await db.q("INSERT INTO kv(k,v) VALUES('intercom.fin',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify({ hash: crypto.createHash('sha256').update(TOKEN).digest('hex'), tail: TOKEN.slice(-4), at: new Date().toISOString(), by: null })]);
  }
  const row = (await db.one("SELECT v FROM kv WHERE k='intercom.fin'")).v;
  assert.equal(row.hash, crypto.createHash('sha256').update(TOKEN).digest('hex'));
  assert.ok(!JSON.stringify(row).includes(TOKEN), 'the plain token must not be stored');
  if (process.env.FS_ADMIN_TOKEN) {
    const s = await req('GET', '/api/admin/integrations/intercom/fin', { Host: 'admin.fundedsky.localhost:' + PORT, Cookie: 'fs_sess=' + process.env.FS_ADMIN_TOKEN });
    assert.equal(s.status, 200); assert.equal(s.json.set, true); assert.ok(!s.text.includes(TOKEN) && !s.text.includes(row.hash), 'status never shows the token or hash');
    assert.match(s.json.url, /\/api\/intercom\/fin\/summary$/);
  }
});

test('wrong or missing token: 401; other methods: 405', async () => {
  assert.equal((await sum(TRADER_TID, null)).status, 401);
  assert.equal((await sum(TRADER_TID, 'fsky_fin_' + 'A'.repeat(43))).status, 401);
  assert.equal((await req('GET', PATH + '?user_id=' + TRADER_TID, { Authorization: 'Basic ' + Buffer.from('a:b').toString('base64') })).status, 401);
  const p = await req('POST', PATH + '?user_id=' + TRADER_TID, { Authorization: 'Bearer ' + TOKEN });
  assert.equal(p.status, 405);
});

test('right token, Messenger Security not enforced: 503', async () => {
  await db.q("INSERT INTO integrations(id,config,enabled) VALUES('intercom',$1,true) ON CONFLICT (id) DO UPDATE SET config=$1, enabled=true", [JSON.stringify({ appId: 'localtest', messengerSecret: 'dummy-not-a-key', enforced: 'No' })]);
  const r = await sum(TRADER_TID, TOKEN); assert.equal(r.status, 503); assert.match(r.json.error, /Messenger Security/);
  await db.q("UPDATE integrations SET config=$1 WHERE id='intercom'", [JSON.stringify({ appId: 'localtest', messengerSecret: 'dummy-not-a-key', enforced: 'Yes' })]);
});

test('unknown, staff, banned, email and odd ids: 404 with one generic body', async () => {
  const staff = await db.one("SELECT tid FROM users WHERE role='admin' LIMIT 1");
  const banned = await db.one("SELECT tid FROM users WHERE role='trader' AND status='banned' LIMIT 1");
  const email = (await db.one('SELECT email FROM users WHERE id=$1', [TRADER_ID])).email;
  const ids = ['T-0000000', '', staff && staff.tid, banned && banned.tid, email, String(TRADER_ID), TRADER_TID + "' OR '1'='1"].filter((x) => x != null);
  const bodies = new Set();
  for (const id of ids) { const r = await sum(id, TOKEN); assert.equal(r.status, 404, 'id ' + JSON.stringify(id)); bodies.add(r.text); }
  const arr = await req('GET', PATH + '?user_id[]=' + TRADER_TID, { Authorization: 'Bearer ' + TOKEN }); assert.equal(arr.status, 404); bodies.add(arr.text);
  assert.equal(bodies.size, 1, 'every not-found answer is the same');
});

test('test trader: 200, expected shape, nothing private', async () => {
  const r = await sum(TRADER_TID, TOKEN); assert.equal(r.status, 200, r.text);
  const j = r.json;
  assert.ok(j.generatedAt.iso && /UTC$/.test(j.generatedAt.utc)); assert.match(j.notes, /simulated/i); assert.match(j.notes, /Help Center/);
  assert.ok(Array.isArray(j.accounts) && j.accounts.length > 0);
  for (const a of j.accounts) {
    assert.match(a.code, /^FS-\d+K-\d+$/); assert.ok(['evaluation', 'funded', 'instant', 'competition'].includes(a.kind), a.kind);
    assert.ok(['active', 'passed', 'in review', 'paused', 'paused today', 'breached', 'closed'].includes(a.status), a.status);
    for (const k of ['balance', 'startBalance', 'profit']) assert.equal(typeof a[k].usd, 'number');
    assert.match(a.balance.text, /^-?\$[\d,]+\.\d\d$/);
    if (a.platform === 'FundedSky Trade') {
      // perps (finconn perpsAccount, Dec 20): the engine's equity and lines in UTC; no contracts, trading days, floor or resets
      assert.ok(a.tradeAccount); assert.equal(typeof a.equity.usd, 'number'); assert.ok(a.maxLoss.type && typeof a.maxLoss.amount.usd === 'number');
      for (const k of ['line', 'roomLeft']) assert.ok(a.maxLoss[k] === null || typeof a.maxLoss[k].usd === 'number', 'maxLoss.' + k);
      assert.ok(a.dailyLossLimit === 'none' || typeof a.dailyLossLimit.limit.usd === 'number');
      assert.equal(a.contracts, undefined); assert.equal(a.tradingDays, undefined); assert.match(a.resets, /No resets/); assert.ok(a.leverageByMarket && a.created.iso);
      if (a.kind === 'evaluation') { assert.ok(a.profitTarget === 'none' || typeof a.profitTarget.progressPct === 'number'); assert.equal(a.minimumTradingDays, 'none'); }
      continue;
    }
    assert.ok(a.maxLoss.type && typeof a.maxLoss.floor.usd === 'number' && typeof a.maxLoss.roomLeft.usd === 'number');
    assert.ok(a.dailyLossLimit === 'none' || typeof a.dailyLossLimit.limit.usd === 'number');
    if (a.profitTarget) assert.ok(a.consistency === 'none' || (typeof a.consistency.limitPct === 'number' && a.consistency.scope === 'whole evaluation'));
    else { assert.equal(a.consistency, undefined, 'funded accounts use consistencyThisCycle'); assert.ok(a.consistencyThisCycle === 'none' || (typeof a.consistencyThisCycle.bestDayPctOfCycleProfit === 'number' && a.consistencyThisCycle.scope === 'current payout cycle')); }
    assert.ok(a.contracts && a.platform && a.created.iso);
    if (a.kind === 'evaluation' || a.kind === 'competition') { assert.ok(a.profitTarget && typeof a.profitTarget.progressPct === 'number'); assert.equal(typeof a.tradingDays.required, 'number'); }
  }
  // the numbers match the database the dashboard reads
  for (const a1 of j.accounts) {
    const db1 = await db.one('SELECT a.balance, a.floor, t.balance AS tbal FROM accounts a LEFT JOIN trade_accounts t ON t.fs_account=a.id WHERE a.id=$1 AND a.user_id=$2', [a1.code, TRADER_ID]);
    assert.ok(db1, 'the account is the trader\'s own: ' + a1.code);
    if (a1.platform === 'FundedSky Trade') assert.ok(Math.abs(a1.balance.usd - Number(db1.tbal)) < 0.006, a1.code + ' balance is the engine\'s');
    else { assert.equal(a1.balance.usd, Number(db1.balance)); assert.equal(a1.maxLoss.floor.usd, Number(db1.floor)); }
  }
  assert.ok(Array.isArray(j.payouts.byFundedAccount) && Array.isArray(j.payouts.recent) && j.payouts.recent.length <= 10);
  for (const p of j.payouts.byFundedAccount) { assert.equal(typeof p.canRequestNow, 'boolean'); assert.ok(Array.isArray(p.reasons)); assert.ok(p.canRequestNow || p.reasons.length > 0);
    // perps (perpsPayoutState): the split as a number, with the bridge's quote; futures accounts: the split as text
    if (p.tradeAccount) { assert.ok(typeof p.splitPct === 'number' && p.splitPct > 0 && p.splitPct <= 100, 'splitPct'); assert.equal(typeof p.maxIfEligible.usd, 'number'); assert.ok(p.capText && p.window); } else assert.ok(p.split); }
  assert.ok(['not started', 'in review', 'approved', 'action needed'].includes(j.identity.status)); assert.deepEqual(Object.keys(j.identity).sort(), ['detail', 'status']);
  assert.ok(Array.isArray(j.orders) && j.orders.length <= 10);
  // nothing private: the trader's own details, and the words and shapes of private fields
  const u = await db.one('SELECT email, phone, first, last, kyc FROM users WHERE id=$1', [TRADER_ID]);
  const t = r.text; const tl = t.toLowerCase();
  assert.ok(!t.includes('@'), 'no @ (emails)');
  for (const w of ['iban', 'address', 'phone', 'dob', 'birth', 'passport', 'license', 'document', 'wallet', 'pass_hash', 'kyc_ref', 'tax_ref', 'rejectnote', 'token', 'secret', '"risk', 'flag', 'internal', 'ip ', '"ip"', '"dest"', '"note"', 'card', '4242', 'stripe', 'provider_ref']) assert.ok(!tl.includes(w), 'must not contain ' + w);
  assert.ok(!/0x[a-f0-9]{40}/i.test(t), 'no wallet addresses'); assert.ok(!/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(t), 'no IPv4 addresses');
  if (u.phone) assert.ok(!t.includes(u.phone)); if (u.last && u.last.length > 2) assert.ok(!t.includes(u.last), 'no last name');
  if (u.first && u.first.length > 2) assert.ok(!new RegExp('\\b' + u.first + '\\b').test(t), 'no first name');
  // audited with the user id and the result code only
  const au = await db.all("SELECT target, meta FROM audit WHERE action='intercom.fin.call' AND created_at >= $1 ORDER BY id", [START]);
  assert.ok(au.some((x) => x.target === TRADER_TID && x.meta.code === 200));
  for (const x of au) { assert.deepEqual(Object.keys(x.meta), ['code']); assert.ok(!JSON.stringify(x).includes(TOKEN)); }
  console.log('sample (trimmed):', JSON.stringify({ accounts: j.accounts.slice(0, 2), payouts: { byFundedAccount: j.payouts.byFundedAccount.slice(0, 1), recent: j.payouts.recent.slice(0, 1) }, identity: j.identity, orders: j.orders.slice(0, 1) }));
});

test('wrong tokens never block the right one; global wrong-token cap stops audit writes', async () => {
  const before = (await db.one("SELECT count(*)::int n FROM audit WHERE action='intercom.fin.call' AND created_at >= $1 AND meta->>'code'='401'", [START])).n;
  const codes = [];
  for (let i = 0; i < 80; i++) codes.push((await sum(TRADER_TID, 'fsky_fin_' + crypto.randomBytes(32).toString('base64url'))).status);
  assert.ok(codes.includes(429), 'per-address wrong-token throttle trips'); assert.ok(codes.every((c) => c === 401 || c === 429));
  const ok = await sum(TRADER_TID, TOKEN); assert.equal(ok.status, 200, 'the right token still works from the same address');
  const after = (await db.one("SELECT count(*)::int n FROM audit WHERE action='intercom.fin.call' AND created_at >= $1 AND meta->>'code'='401'", [START])).n;
  assert.ok(after - before <= 50, 'at most 50 wrong-token calls audited in 10 minutes, got ' + (after - before));
});

test('rate limits: per trader 20 a minute, per address 600 a minute (right token only)', async () => {
  let n = 0; let r;
  do { r = await sum(TRADER_TID, TOKEN); n++; } while (r.status === 200 && n < 40);
  assert.equal(r.status, 429, 'per-trader limit trips'); assert.ok(n <= 21, 'within 21 calls, took ' + n);
  n = 0; do { r = await sum('T-NOPE' + n, TOKEN); n++; } while (r.status === 404 && n < 700);
  assert.equal(r.status, 429, 'per-address limit trips'); assert.ok(n > 500 && n <= 601, 'trips near 600 (less the right-token calls made earlier in this minute), took ' + n);
});

test('removing the token: 503 again', async () => {
  if (process.env.FS_ADMIN_TOKEN) { const r = await admPost('/integrations/intercom/fin/remove', process.env.FS_ADMIN_TOKEN); assert.equal(r.status, 200); assert.equal(r.json.set, false); }
  else await db.q("DELETE FROM kv WHERE k='intercom.fin'");
  const row = await db.one("SELECT v FROM kv WHERE k='intercom.fin'"); assert.ok(!row || !row.v.hash);
});
