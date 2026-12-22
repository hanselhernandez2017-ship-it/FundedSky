#!/usr/bin/env node
// Tests for the FundedSky Trade account API (server/trade/api.js): the account list, the acct parameter on every account route,
// status refusals, boot fallback and the per-account stream. Runs against a running local server (a lane or the main copy) and
// its own local database; it makes its own users, sessions and trade accounts and removes them at the end.
//
//   FS_PORT=8104 DATABASE_URL=postgres://postgres@localhost:5433/fs_trade_accts_api node --test tools/qa/trade_accounts_api.test.js
//
// Without a local database or a server answering on FS_PORT the tests are skipped. Nothing here reaches fundedsky.com.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const db = require('../../server/db');
const PORT = parseInt(process.env.FS_PORT || '8104', 10);
const HOST = `trade.fundedsky.localhost:${PORT}`;
const NF = 'That trading account was not found.';

// one request to the local server: { status, json, type }
function req(method, path, { tok, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { Host: HOST, Accept: 'application/json' };
    if (tok) headers.Cookie = 'fs_sess=' + tok;
    if (method !== 'GET') { headers.Origin = 'http://' + HOST; headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data || ''); }
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path, headers }, (res) => {
      let s = ''; res.setEncoding('utf8'); res.on('data', (c) => { s += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json, type: res.headers['content-type'] || '' }); });
    });
    r.on('error', reject); r.setTimeout(15000, () => r.destroy(new Error('timeout'))); r.end(data || undefined);
  });
}
const get = (p, tok) => req('GET', p, { tok });
const post = (p, tok, body) => req('POST', p, { tok, body: body || {} });
// open the stream for ms and collect its events: { status, events: [{ ev, data }] } (a refused stream answers JSON at once)
function stream(path, tok, ms) {
  return new Promise((resolve, reject) => {
    const headers = { Host: HOST, Accept: 'text/event-stream' }; if (tok) headers.Cookie = 'fs_sess=' + tok;
    const r = http.request({ host: '127.0.0.1', port: PORT, method: 'GET', path, headers }, (res) => {
      let s = ''; res.setEncoding('utf8'); res.on('data', (c) => { s += c; });
      const done = () => { const events = []; for (const blk of s.split('\n\n')) { const ev = (/^event: (.+)$/m.exec(blk) || [])[1]; const d = (/^data: (.+)$/m.exec(blk) || [])[1]; if (ev) { let data = null; try { data = JSON.parse(d); } catch (e) { data = d; } events.push({ ev, data }); } }
        resolve({ status: res.statusCode, type: res.headers['content-type'] || '', events, body: s }); };
      if (!/event-stream/.test(res.headers['content-type'] || '')) { res.on('end', done); return; }
      setTimeout(() => { r.destroy(); done(); }, ms);
    });
    r.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); }); r.end();
  });
}

let UP = false;
const U = {}; // name -> { id, tok, practice }
const T = {}; // name -> trade account id
const cid = () => 'qa' + crypto.randomBytes(8).toString('hex');
const skip = () => !DB_OK || !UP;

test.before(async () => {
  if (!DB_OK) return;
  UP = await get('/api/trade/markets').then((r) => r.status === 200).catch(() => false);
  if (!UP) return;
  // the schema lane adds closed_reason; until it is merged this test adds it to its own local database only
  await db.q('ALTER TABLE trade_accounts ADD COLUMN IF NOT EXISTS closed_reason TEXT');
  for (const n of ['a', 'b', 'c']) {
    const tag = crypto.randomBytes(5).toString('hex'); const tok = 'qa-tapi-' + crypto.randomBytes(16).toString('hex');
    const u = await db.one("INSERT INTO users(tid,email,pass_hash,first) VALUES($1,$2,'x','QA') RETURNING id", ['QA-TAPI-' + tag, `qa-tapi-${tag}@example.test`]);
    await db.q("INSERT INTO sessions(token,user_id,expires_at,hashed) VALUES($1,$2,now()+interval '1 hour',false)", [tok, u.id]);
    U[n] = { id: u.id, tok };
  }
  // user a: an evaluation account linked to a FundedSky account, an older breached funded account, and (made by the API) Practice
  const fsId = 'QA-TAPI-' + crypto.randomBytes(4).toString('hex').toUpperCase(); const fsId2 = fsId + 'F';
  for (const [id, kind] of [[fsId, 'evaluation'], [fsId2, 'funded']]) await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,sim) VALUES($1,$2,'classic',50000,$3,'active',50000,50000,50000,47000,'{\"paused\":true}')", [id, U.a.id, kind]);
  const rules = { mode: 'perps', target: 5000, dll: 1500, maxLoss: 3000 };
  T.fund = (await db.one("INSERT INTO trade_accounts(user_id,kind,fs_account,status,start_balance,balance,rules,closed_reason,created_at) VALUES($1,'funded',$2,'breached',50000,48400,$3,'Daily loss limit: lost $1,600 in one day, the limit is $1,500.',now()-interval '2 days') RETURNING id", [U.a.id, fsId2, rules])).id;
  T.eval = (await db.one("INSERT INTO trade_accounts(user_id,kind,fs_account,status,start_balance,balance,rules,created_at) VALUES($1,'eval',$2,'active',50000,50000,$3,now()-interval '1 day') RETURNING id", [U.a.id, fsId, rules])).id;
  U.a.fs = [fsId, fsId2];
});
test.after(async () => {
  if (DB_OK && Object.keys(U).length) {
    const ids = Object.values(U).map((u) => u.id);
    await db.q('DELETE FROM accounts WHERE user_id = ANY($1)', [ids]); await db.q('DELETE FROM audit WHERE target IN (SELECT \'T\' || id FROM trade_accounts WHERE user_id = ANY($1))', [ids]).catch(() => {});
    await db.q('DELETE FROM users WHERE id = ANY($1)', [ids]);
  }
  await db.end().catch(() => {});
});

test('pure: acct parsing, reasons and the status gate', () => {
  const A = require('../../server/trade/api');
  assert.equal(A.parseAcct(undefined), null); assert.equal(A.parseAcct(''), null);
  assert.equal(A.parseAcct('123'), '123'); assert.equal(A.parseAcct('T123'), '123'); assert.equal(A.parseAcct(123), '123'); assert.equal(A.parseAcct(' t007 '), '7');
  for (const v of ['T', 'abc', '1.5', '-1', '0', 'T-1', '12a', '1234567890123456', ['1'], { id: 1 }, true, 1.5]) assert.equal(A.parseAcct(v), false, JSON.stringify(v));
  assert.equal(A.reasonOf({ status: 'active' }), null);
  assert.match(A.reasonOf({ status: 'breached', closed_reason: 'Max loss: equity fell to $46,900.' }), /^This account broke a rule: Max loss: equity fell to \$46,900\. It can no longer trade\.$/);
  assert.match(A.reasonOf({ status: 'paused' }), /paused\. You can close positions/);
  const G = (status, op) => { try { A.gate({ status }, op); return 'ok'; } catch (e) { return e.status; } };
  for (const s of ['breached', 'passed', 'paused', 'closed', 'liquidated']) { assert.equal(G(s, 'open'), 409, s); assert.equal(G(s, 'cancel'), 'ok', s); }
  assert.equal(G('paused', 'reduce'), 'ok'); for (const s of ['breached', 'passed', 'closed']) assert.equal(G(s, 'reduce'), 409, s);
  assert.equal(G('active', 'open'), 'ok');
  assert.equal(A.labelOf({ kind: 'eval' }, { plan: 'classic', size: 50000 }, { plans: [{ id: 'classic', name: 'Classic' }] }), 'Classic 50K Evaluation');
  assert.equal(A.labelOf({ kind: 'practice' }, null, null), 'Practice');
});

test('guest: account routes refuse with 401; the stream carries prices only', async (t) => {
  if (skip()) return t.skip('no local server or database');
  for (const p of ['/api/trade/accounts', '/api/trade/account', '/api/trade/history']) assert.equal((await get(p)).status, 401, p);
  assert.equal((await post('/api/trade/order', null, { market: 'BTC-PERP', cid: cid(), side: 'buy', type: 'market', sz: 0.001 })).status, 401);
  const b = await get('/api/trade/boot?acct=1'); assert.equal(b.status, 200); assert.equal(b.json.me, null); assert.equal(b.json.accounts, undefined);
  const s = await stream('/api/trade/stream?m=BTC-PERP&acct=' + T.eval, null, 1500);
  assert.equal(s.status, 200); const hello = s.events.find((e) => e.ev === 'hello'); assert.equal(hello.data.signedIn, false);
  assert.ok(s.events.some((e) => e.ev === 'mids')); assert.ok(!s.events.some((e) => e.ev === 'acct'), 'no account data signed out');
});

test('list: Practice first (made on first use), then active, then newest; labels, linked account and rules', async (t) => {
  if (skip()) return t.skip('no local server or database');
  const r = await get('/api/trade/accounts', U.a.tok); assert.equal(r.status, 200);
  const L = r.json.accounts; assert.equal(L.length, 3); U.a.practice = r.json.practice;
  assert.deepEqual(L.map((x) => x.id), [r.json.practice, T.eval, T.fund]);
  assert.equal(L[0].label, 'Practice'); assert.equal(L[0].kind, 'practice'); assert.equal(L[0].fsAccount, null); assert.equal(L[0].rules, null); assert.equal(L[0].canTrade, true); assert.equal(L[0].reason, null);
  assert.match(L[1].label, /^Classic 50K Evaluation$/); assert.equal(L[1].canTrade, true);
  assert.deepEqual(L[1].fsAccount, { id: U.a.fs[0], plan: 'classic', planName: L[1].fsAccount.planName, size: 50000, kind: 'evaluation', phase: 'active' }); assert.ok(L[1].fsAccount.planName);
  assert.equal(L[1].rules.target, 5000); assert.equal(L[1].rules.dll, 1500); assert.equal(L[1].rules.maxLoss, 3000); assert.ok(L[1].rules.lines && typeof L[1].rules.lines === 'object', 'rule lines { max, daily, target }');
  assert.equal(L[2].status, 'breached'); assert.equal(L[2].canTrade, false); assert.match(L[2].reason, /broke a rule: Daily loss limit/); assert.match(L[2].label, /Funded$/);
  for (const k of ['id', 'label', 'kind', 'status', 'canTrade', 'reason', 'fsAccount', 'start', 'balance', 'equity', 'upnl', 'positions', 'orders', 'rules', 'createdAt']) assert.ok(k in L[1], k);
  assert.equal(L[2].balance, 48400); assert.equal(L[2].start, 50000);
  // a second user sees only their own (a new Practice)
  const rb = await get('/api/trade/accounts', U.b.tok); assert.equal(rb.json.accounts.length, 1); U.b.practice = rb.json.practice; assert.notEqual(U.b.practice, U.a.practice);
  const rc = await get('/api/trade/accounts', U.c.tok); U.c.practice = rc.json.practice;
});

test('order: no acct trades Practice; T<id>, a plain id and a JSON number pick the same account', async (t) => {
  if (skip()) return t.skip('no local server or database');
  const o = await post('/api/trade/order', U.b.tok, { market: 'BTC-PERP', cid: cid(), side: 'buy', type: 'market', sz: 0.01 });
  assert.equal(o.status, 200, JSON.stringify(o.json)); assert.ok(['filled', 'cancelled'].includes(o.json.order.status));
  const d = await get('/api/trade/account', U.b.tok); assert.equal(d.json.acct.id, U.b.practice); assert.equal(d.json.acct.canTrade, true); assert.equal(d.json.acct.reason, null);
  assert.ok(d.json.sum.positions.some((p) => p.market === 'BTC-PERP'));
  for (const v of ['T' + U.b.practice, String(U.b.practice)]) { const x = await get('/api/trade/account?acct=' + v, U.b.tok); assert.equal(x.status, 200); assert.equal(x.json.acct.id, U.b.practice); }
  const lev = await post('/api/trade/leverage', U.b.tok, { acct: U.b.practice, market: 'ETH-PERP', lev: 3 }); assert.equal(lev.status, 200, JSON.stringify(lev.json));
  const h = await get(`/api/trade/history?kind=fills&acct=T${U.b.practice}`, U.b.tok); assert.equal(h.status, 200); assert.ok(h.json.rows.length >= 1);
  const l = await get('/api/trade/accounts', U.b.tok); assert.equal(l.json.accounts[0].positions, 1);
});

test('404 both ways and for malformed ids, on every account route; nothing changes', async (t) => {
  if (skip()) return t.skip('no local server or database');
  const before = await db.one('SELECT (SELECT count(*) FROM trade_orders WHERE acct_id = ANY($1)) AS o, (SELECT lev::text FROM trade_accounts WHERE id=$2) AS lev', [[U.a.practice, T.eval, U.b.practice], U.b.practice]);
  const cases = [[U.b.tok, 'T' + T.eval], [U.b.tok, String(U.a.practice)], [U.a.tok, 'T' + U.b.practice], [U.a.tok, 'T'], [U.a.tok, '1.5'], [U.a.tok, '99999999999']];
  for (const [tok, acct] of cases) {
    const q = '?acct=' + encodeURIComponent(acct);
    for (const p of ['/api/trade/account', '/api/trade/history']) { const r = await get(p + q, tok); assert.equal(r.status, 404, p + q); assert.equal(r.json.error, NF); }
    const bodies = { order: { market: 'BTC-PERP', cid: cid(), side: 'buy', type: 'market', sz: 0.01 }, cancel: { id: 1 }, 'cancel-all': {}, close: { market: 'BTC-PERP', cid: cid() }, leverage: { market: 'BTC-PERP', lev: 2 }, reset: { confirm: 'RESET' } };
    for (const [k, b] of Object.entries(bodies)) {
      if (k === 'reset' && acct !== 'T' + U.b.practice) continue; // the reset limit is 10 an hour per address: one cross-user try is enough
      const r = await post('/api/trade/' + k, tok, Object.assign({ acct }, b)); assert.equal(r.status, 404, k + ' ' + acct); assert.equal(r.json.error, NF, k);
    }
    const s = await stream('/api/trade/stream?m=BTC-PERP' + q.replace('?', '&'), tok, 500); assert.equal(s.status, 404, 'stream ' + acct); assert.match(s.type, /json/); assert.match(s.body, /not found/);
  }
  // an array (?acct=1&acct=2) is malformed too
  assert.equal((await get(`/api/trade/account?acct=${U.a.practice}&acct=${T.eval}`, U.a.tok)).status, 404);
  const after = await db.one('SELECT (SELECT count(*) FROM trade_orders WHERE acct_id = ANY($1)) AS o, (SELECT lev::text FROM trade_accounts WHERE id=$2) AS lev', [[U.a.practice, T.eval, U.b.practice], U.b.practice]);
  assert.deepEqual(after, before);
});

test('status: breached, passed and closed refuse orders, close and leverage (409, with the reason); cancel works; reset is Practice only', async (t) => {
  if (skip()) return t.skip('no local server or database');
  const A = 'T' + T.eval; const ord = () => ({ acct: A, market: 'BTC-PERP', cid: cid(), side: 'buy', type: 'market', sz: 0.01 });
  for (const [st, why, re] of [['breached', 'Max loss: equity fell to $46,900, the floor is $47,000', /broke a rule: Max loss: equity fell to \$46,900/], ['passed', null, /passed/], ['closed', 'Closed by support', /closed: Closed by support/]]) {
    await db.q('UPDATE trade_accounts SET status=$2, closed_reason=$3 WHERE id=$1', [T.eval, st, why]);
    const o = await post('/api/trade/order', U.a.tok, ord()); assert.equal(o.status, 409, st); assert.match(o.json.error, re);
    const ro = await post('/api/trade/order', U.a.tok, Object.assign(ord(), { reduceOnly: true })); assert.equal(ro.status, 409, st + ' reduce-only');
    const c = await post('/api/trade/close', U.a.tok, { acct: A, market: 'BTC-PERP', cid: cid() }); assert.equal(c.status, 409, st + ' close');
    const l = await post('/api/trade/leverage', U.a.tok, { acct: A, market: 'BTC-PERP', lev: 2 }); assert.equal(l.status, 409, st + ' leverage');
    const ca = await post('/api/trade/cancel-all', U.a.tok, { acct: A }); assert.equal(ca.status, 200, st + ' cancel-all');
    const s = await get('/api/trade/account?acct=' + A, U.a.tok); assert.equal(s.json.acct.canTrade, false); assert.match(s.json.acct.reason, re);
  }
  const rs = await post('/api/trade/reset', U.a.tok, { acct: A, confirm: 'RESET' }); assert.equal(rs.status, 403); assert.match(rs.json.error, /Only the Practice account/);
  await db.q("UPDATE trade_accounts SET status='active', closed_reason=NULL WHERE id=$1", [T.eval]);
});

test('paused: new orders and leverage refused; close and reduce-only orders go through; cancel works', async (t) => {
  if (skip()) return t.skip('no local server or database');
  const C = U.c; const P = 'T' + C.practice;
  const o = await post('/api/trade/order', C.tok, { acct: P, market: 'BTC-PERP', cid: cid(), side: 'buy', type: 'market', sz: 0.02 }); assert.equal(o.status, 200, JSON.stringify(o.json));
  const lim = await post('/api/trade/order', C.tok, { acct: P, market: 'BTC-PERP', cid: cid(), side: 'buy', type: 'limit', px: 1000, sz: 0.02 }); assert.equal(lim.status, 200, JSON.stringify(lim.json));
  await db.q("UPDATE trade_accounts SET status='paused', closed_reason='Payment dispute under review' WHERE id=$1", [C.practice]);
  try {
    const n = await post('/api/trade/order', C.tok, { acct: P, market: 'BTC-PERP', cid: cid(), side: 'buy', type: 'market', sz: 0.01 }); assert.equal(n.status, 409); assert.match(n.json.error, /paused \(Payment dispute under review\)\. You can close positions/);
    assert.equal((await post('/api/trade/leverage', C.tok, { acct: P, market: 'BTC-PERP', lev: 2 })).status, 409);
    const st = await get('/api/trade/account?acct=' + P, C.tok); assert.equal(st.json.acct.canTrade, false); assert.match(st.json.acct.reason, /paused/);
    assert.equal((await post('/api/trade/cancel', C.tok, { acct: P, id: lim.json.order.id })).status, 200, 'cancel while paused');
    // the API lets these through; the engine has the last word under the account lock
    const ro = await post('/api/trade/order', C.tok, { acct: P, market: 'BTC-PERP', cid: cid(), side: 'sell', type: 'market', sz: 0.01, reduceOnly: true });
    const cl = await post('/api/trade/close', C.tok, { acct: P, market: 'BTC-PERP', cid: cid() });
    for (const [k, r] of [['reduce-only', ro], ['close', cl]]) {
      assert.ok(!/paused \(|broke a rule/.test((r.json && r.json.error) || ''), k + ' not refused by the API');
      if (r.status === 409 && r.json.error === 'This account cannot trade right now.') t.diagnostic(`${k}: the engine still refuses paused accounts (engine lane not merged yet)`);
      else assert.equal(r.status, 200, k + ' ' + JSON.stringify(r.json));
    }
  } finally { await db.q("UPDATE trade_accounts SET status='active', closed_reason=NULL WHERE id=$1", [C.practice]); }
});

test('boot: acct opens that account with the list; a bad or other trader\'s id falls back to Practice with acctNotFound', async (t) => {
  if (skip()) return t.skip('no local server or database');
  const a = await get('/api/trade/boot?acct=T' + T.eval, U.a.tok); assert.equal(a.status, 200);
  assert.equal(a.json.account.acct.id, T.eval); assert.equal(a.json.account.acct.canTrade, true); assert.equal(a.json.acctNotFound, undefined); assert.equal(a.json.accounts.length, 3); assert.equal(a.json.practice, U.a.practice);
  // no acct and no remembered choice: the newest active evaluation or funded account (the breached funded one is not picked)
  const d = await get('/api/trade/boot', U.a.tok); assert.equal(d.json.account.acct.id, T.eval); assert.equal(d.json.acctNotFound, undefined);
  for (const v of ['T' + U.b.practice, 'nope', '0']) { const r = await get('/api/trade/boot?acct=' + v, U.a.tok); assert.equal(r.status, 200); assert.equal(r.json.account.acct.id, U.a.practice, v); assert.equal(r.json.acctNotFound, true, v); assert.ok(!r.json.accounts.some((x) => x.id === U.b.practice)); }
});

test('boot default: newest active real account, never a paused, closed or competition one; Practice when there is none', async (t) => {
  if (skip()) return t.skip('no local server or database');
  // user c: only Practice (made on first use)
  const c0 = await get('/api/trade/boot', U.c.tok); assert.equal(c0.status, 200); assert.equal(c0.json.account.acct.kind, 'practice'); assert.equal(c0.json.acctNotFound, undefined);
  const rules = { mode: 'perps', target: 5000, dll: 1500, maxLoss: 3000 };
  const ins = (kind, status, ago) => db.one(`INSERT INTO trade_accounts(user_id,kind,status,start_balance,balance,rules,created_at) VALUES($1,$2,$3,50000,50000,$4,now()-interval '${ago} minutes') RETURNING id`, [U.c.id, kind, status, rules]).then((r) => r.id);
  const evOld = await ins('eval', 'active', 60); const fund = await ins('funded', 'active', 30);
  await ins('eval', 'paused', 5); await ins('eval', 'breached', 4); await ins('comp', 'active', 3);
  const c1 = await get('/api/trade/boot', U.c.tok); assert.equal(c1.json.account.acct.id, fund, 'the newest active evaluation or funded account');
  // an explicit acct still wins, and a remembered Practice choice (sent as acct) opens Practice
  assert.equal((await get('/api/trade/boot?acct=T' + evOld, U.c.tok)).json.account.acct.id, evOld);
  assert.equal((await get('/api/trade/boot?acct=' + c0.json.account.acct.id, U.c.tok)).json.account.acct.kind, 'practice');
  // the account-ready email links to that account (fills.loginVars: trade_url carries ?acct=T<id>)
  const fsId = 'QA-TAPI-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor) VALUES($1,$2,'classic',50000,'evaluation','active',50000,50000,50000,47000)", [fsId, U.c.id]);
  await db.q('UPDATE trade_accounts SET fs_account=$2 WHERE id=$1', [evOld, fsId]);
  const lv = await require('../../server/fills').loginVars('FundedSky Trade', fsId);
  assert.equal(lv.trade_acct, 'T' + evOld); assert.match(lv.trade_url, new RegExp('/\\?acct=T' + evOld + '$'));
});

test('stream: one account per stream; another account\'s changes never reach it', async (t) => {
  if (skip()) return t.skip('no local server or database');
  const sA = stream('/api/trade/stream?m=BTC-PERP&acct=T' + T.eval, U.a.tok, 2500);
  const sD = stream('/api/trade/stream?m=BTC-PERP', U.a.tok, 2500);
  await new Promise((r) => setTimeout(r, 600));
  // changes on b's account and on a's Practice while a's streams are open
  await post('/api/trade/order', U.b.tok, { market: 'BTC-PERP', cid: cid(), side: 'sell', type: 'market', sz: 0.005 });
  await post('/api/trade/leverage', U.a.tok, { market: 'SOL-PERP', lev: 2 });
  const [A, D] = await Promise.all([sA, sD]);
  const accA = A.events.filter((e) => e.ev === 'acct'); const accD = D.events.filter((e) => e.ev === 'acct');
  // the eval account has nothing open, so its stream gets the first state and nothing else; a's Practice also gets its leverage change
  assert.equal(accA.length, 1, 'changes on other accounts do not wake the eval stream'); assert.ok(accD.length >= 2, 'Practice stream got its own change');
  assert.ok(accA.every((e) => e.data.acct.id === T.eval), 'eval stream only carries the eval account');
  assert.ok(accD.every((e) => e.data.acct.id === U.a.practice), 'default stream is Practice');
  assert.ok('canTrade' in accA[0].data.acct && 'reason' in accA[0].data.acct);
  assert.equal(A.events.find((e) => e.ev === 'hello').data.signedIn, true);
});

// The server's engine reads the control board's kv at most 2 s late (another process changed it, so no 'change' event reaches it)
test('market status: close-only and halted from kv reach the list, boot, account state and markets; orders refused with 409', async (t) => {
  if (skip()) return t.skip('no local server or database');
  const kv0 = await db.all("SELECT k, v FROM kv WHERE k IN ('trade.markets','trade.halt')");
  const C = U.c; const P = 'T' + C.practice;
  try {
    const o = await post('/api/trade/order', C.tok, { acct: P, market: 'BTC-PERP', cid: cid(), side: 'buy', type: 'market', sz: 0.01 }); assert.equal(o.status, 200, JSON.stringify(o.json));
    await db.q("INSERT INTO kv(k,v) VALUES('trade.markets',$1) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v", [JSON.stringify({ 'BTC-PERP': { status: 'close_only', reason: 'qa' }, 'ETH-PERP': { status: 'halted', reason: 'qa' } })]);
    await new Promise((r) => setTimeout(r, 2600));
    const add = await post('/api/trade/order', C.tok, { acct: P, market: 'BTC-PERP', cid: cid(), side: 'buy', type: 'market', sz: 0.01 }); assert.equal(add.status, 409); assert.match(add.json.error, /^This market is in close-only mode\./);
    const eth = await post('/api/trade/order', C.tok, { acct: P, market: 'ETH-PERP', cid: cid(), side: 'buy', type: 'market', sz: 0.01 }); assert.equal(eth.status, 409); assert.match(eth.json.error, /^This market is halted\./);
    const l = await get('/api/trade/accounts', C.tok); assert.deepEqual(l.json.markets.status, { 'BTC-PERP': 'close_only', 'ETH-PERP': 'halted' }); assert.equal(l.json.markets.all, false);
    const row = l.json.accounts.find((x) => x.id === C.practice); assert.deepEqual(row.markets, [{ id: 'BTC-PERP', status: 'close_only' }]); assert.equal(row.checksWait, false);
    const s = await get('/api/trade/account?acct=' + P, C.tok); assert.equal(s.json.sum.positions.find((p) => p.market === 'BTC-PERP').status, 'close_only'); assert.equal(s.json.markets.status['ETH-PERP'], 'halted');
    const b = await get('/api/trade/boot', null); assert.equal(b.json.markets.status['ETH-PERP'], 'halted', 'guests see market status too');
    assert.ok(!JSON.stringify(b.json).includes('"qa"'), 'the staff reason is never sent');
    const m = await get('/api/trade/markets'); const by = Object.fromEntries(m.json.markets.map((x) => [x.id, x]));
    assert.equal(by['BTC-PERP'].status, 'close_only'); assert.equal(by['ETH-PERP'].status, 'halted'); assert.equal(by['ETH-PERP'].halted, true); assert.equal(by['SOL-PERP'].status, 'open');
    const cl = await post('/api/trade/close', C.tok, { acct: P, market: 'BTC-PERP', cid: cid() }); assert.equal(cl.status, 200, 'close allowed in close-only ' + JSON.stringify(cl.json));
  } finally {
    await db.q("DELETE FROM kv WHERE k IN ('trade.markets','trade.halt')"); for (const r of kv0) await db.q('INSERT INTO kv(k,v) VALUES($1,$2)', [r.k, JSON.stringify(r.v)]);
  }
});
