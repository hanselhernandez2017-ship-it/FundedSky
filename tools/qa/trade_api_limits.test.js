#!/usr/bin/env node
// Tests for the SkyX trade API's rate limits and input checks (server/trade/api.js, server/trade/engine.js, server/index.js limit),
// from the Dec 28 2026 API bug hunt: Cancel All has its own count, limits are per trader (with a looser per-address cap), closing
// has its own count, a retried Close returns its first answer, the smallest-size message, strict reduceOnly / leverage / market /
// cid / number types, and a cid from before a Practice reset. Runs against a running local server (a lane or the main copy) and
// its local database; it makes its own users and sessions and removes them at the end.
//
//   FS_PORT=8153 DATABASE_URL=postgres://postgres@localhost:5433/fs_api_fix node --test --test-concurrency=1 tools/qa/trade_api_limits.test.js
//
// Each test sends from its own loopback address (127.77.x.y), so its rate-limit counts never touch another test or another agent.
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
const PORT = parseInt(process.env.FS_PORT || '8153', 10);
const HOST = `trade.fundedsky.localhost:${PORT}`;

// a fresh loopback source address per test (Linux answers on all of 127/8)
const RUN = crypto.randomInt(1, 250);
let ipN = 0;
const freshIp = () => `127.77.${RUN}.${++ipN}`;

function req(method, path, { tok, body, ip } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { Host: HOST, Accept: 'application/json' };
    if (tok) headers.Cookie = 'fs_sess=' + tok;
    if (method !== 'GET') { headers.Origin = 'http://' + HOST; headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data || ''); }
    const r = http.request({ host: '127.0.0.1', port: PORT, localAddress: ip || '127.0.0.1', method, path, headers }, (res) => {
      let s = ''; res.setEncoding('utf8'); res.on('data', (c) => { s += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json }); });
    });
    r.on('error', reject); r.setTimeout(15000, () => r.destroy(new Error('timeout'))); r.end(data || undefined);
  });
}
const post = (p, u, body, ip) => req('POST', p, { tok: u && u.tok, body: body || {}, ip });
const get = (p, u, ip) => req('GET', p, { tok: u && u.tok, ip });

let UP = false;
const USERS = [];
const cid = () => 'qal' + crypto.randomBytes(8).toString('hex');
const skip = () => !DB_OK || !UP;

// a new trader with a session and a Practice account (made by boot)
async function trader(ip) {
  const tag = crypto.randomBytes(5).toString('hex'); const tok = 'qa-tlim-' + crypto.randomBytes(16).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first) VALUES($1,$2,'x','QA') RETURNING id", ['QA-TLIM-' + tag, `qa-tlim-${tag}@example.test`]);
  await db.q("INSERT INTO sessions(token,user_id,expires_at,hashed) VALUES($1,$2,now()+interval '1 hour',false)", [tok, u.id]);
  const me = { id: u.id, tok }; USERS.push(me);
  const b = await get('/api/trade/boot', me, ip); assert.equal(b.status, 200, JSON.stringify(b.json));
  return me;
}
const burst = async (n, fn) => { const out = []; for (let i = 0; i < n; i++) out.push(await fn(i)); return out; };

test.before(async () => {
  if (!DB_OK) return;
  UP = await get('/api/trade/markets').then((r) => r.status === 200).catch(() => false);
});
test.after(async () => {
  if (DB_OK && USERS.length) {
    const ids = USERS.map((u) => u.id);
    const A = (await db.all('SELECT id FROM trade_accounts WHERE user_id = ANY($1::bigint[])', [ids])).map((r) => r.id);
    if (A.length) {
      for (const t of ['trade_fills', 'trade_funding', 'trade_positions']) await db.q(`DELETE FROM ${t} WHERE acct_id = ANY($1::bigint[])`, [A]).catch(() => {});
      await db.q('UPDATE trade_orders SET parent_id=NULL WHERE acct_id = ANY($1::bigint[])', [A]).catch(() => {});
      await db.q('DELETE FROM trade_orders WHERE acct_id = ANY($1::bigint[])', [A]).catch(() => {});
      await db.q('DELETE FROM trade_personal WHERE acct_id = ANY($1::bigint[])', [A]).catch(() => {});
      await db.q('DELETE FROM audit_log WHERE entity = ANY($1::text[])', [A.map((x) => 'T' + x)]).catch(() => {});
      await db.q('DELETE FROM trade_accounts WHERE id = ANY($1::bigint[])', [A]).catch(() => {});
    }
    await db.q('DELETE FROM sessions WHERE user_id = ANY($1::bigint[])', [ids]);
    await db.q('DELETE FROM users WHERE id = ANY($1::bigint[])', [ids]).catch((e) => console.error('cleanup users', e.message));
  }
  await db.end().catch(() => {});
});

test('Cancel All has its own count: 20 single cancels do not refuse it', async (t) => { if (skip()) return t.skip();
  const ip = freshIp(); const a = await trader(ip);
  const R = await burst(20, () => post('/api/trade/cancel', a, { id: 1 }, ip));
  assert.ok(R.every((r) => r.status !== 429), 'single cancels under their own limit');
  const ca = await post('/api/trade/cancel-all', a, {}, ip); assert.equal(ca.status, 200, JSON.stringify(ca.json)); assert.equal(ca.json.cancelled, 0);
  // and Cancel All's own count still holds (20 per 10 s)
  const more = await burst(20, () => post('/api/trade/cancel-all', a, {}, ip));
  assert.equal(more.filter((r) => r.status === 429).length, 1, 'the 21st Cancel All in 10 s is refused');
});

test('limits are per trader: one trader\'s order spam does not refuse another trader on the same address, nor anyone\'s Close', async (t) => { if (skip()) return t.skip();
  const ip = freshIp(); const a = await trader(ip); const b = await trader(ip);
  const R = await burst(41, () => post('/api/trade/order', a, {}, ip));
  assert.equal(R.filter((r) => r.status === 429).length, 1, 'the 41st order in 10 s is refused');
  assert.equal(R[40].json.code, 'rate_limited');
  // the spammer can still close (its own count)
  const ca = await post('/api/trade/close', a, { market: 'BTC-PERP', cid: cid() }, ip); assert.equal(ca.status, 404, JSON.stringify(ca.json));
  // the other trader behind the same address: orders, Close and tpsl all go through
  const ob = await post('/api/trade/order', b, {}, ip); assert.equal(ob.status, 400, JSON.stringify(ob.json));
  const cb = await post('/api/trade/close', b, { market: 'BTC-PERP', cid: cid() }, ip); assert.equal(cb.status, 404, JSON.stringify(cb.json));
  const tb = await post('/api/trade/tpsl', b, { market: 'BTC-PERP', tp: 1 }, ip); assert.notEqual(tb.status, 429, JSON.stringify(tb.json));
  // reads are per trader too
  const RR = await burst(121, () => get('/api/trade/ticker?m=BTC-PERP', a, ip));
  assert.equal(RR.filter((r) => r.status === 429).length, 1, 'the 121st read in a minute is refused');
  const rb = await get('/api/trade/ticker?m=BTC-PERP', b, ip); assert.equal(rb.status, 200);
});

test('the per-address cap still holds as a second guard (10 traders x 20 Cancel All, then an 11th trader is refused)', async (t) => { if (skip()) return t.skip();
  const ip = freshIp(); const T = []; for (let i = 0; i < 11; i++) T.push(await trader(ip));
  for (let i = 0; i < 10; i++) { const R = await burst(20, () => post('/api/trade/cancel-all', T[i], {}, ip)); assert.ok(R.every((r) => r.status === 200), 'each trader within their own 20'); }
  const r = await post('/api/trade/cancel-all', T[10], {}, ip); assert.equal(r.status, 429, 'address cap 200 per 10 s');
  // another address is not affected
  const ok = await post('/api/trade/cancel-all', T[10], {}, freshIp()); assert.equal(ok.status, 200);
});

test('signed out: still counted per address', async (t) => { if (skip()) return t.skip();
  const ip = freshIp();
  const R = await burst(41, () => post('/api/trade/order', null, {}, ip));
  assert.equal(R.filter((r) => r.status === 401).length, 40); assert.equal(R[40].status, 429);
});

test('a retried Close with the same cid returns the first answer with dup:true', async (t) => { if (skip()) return t.skip();
  const ip = freshIp(); const a = await trader(ip);
  const o = await post('/api/trade/order', a, { market: 'BTC-PERP', cid: cid(), side: 'buy', type: 'market', sz: 0.001 }, ip); assert.equal(o.status, 200, JSON.stringify(o.json));
  const c = cid();
  const c1 = await post('/api/trade/close', a, { market: 'BTC-PERP', cid: c }, ip); assert.equal(c1.status, 200, JSON.stringify(c1.json)); assert.ok(c1.json.order && c1.json.order.id);
  const c2 = await post('/api/trade/close', a, { market: 'BTC-PERP', cid: c }, ip); assert.equal(c2.status, 200, JSON.stringify(c2.json));
  assert.equal(c2.json.dup, true); assert.equal(String(c2.json.order.id), String(c1.json.order.id));
  // a new cid on a flat market is still the usual 404
  const c3 = await post('/api/trade/close', a, { market: 'BTC-PERP', cid: cid() }, ip); assert.equal(c3.status, 404);
});

test('the smallest-size message prints the step, not a float artefact (order and modify)', async (t) => { if (skip()) return t.skip();
  const ip = freshIp(); const a = await trader(ip);
  const o = await post('/api/trade/order', a, { market: 'BTC-PERP', cid: cid(), side: 'buy', type: 'market', sz: 1e-9 }, ip);
  assert.equal(o.status, 400); assert.match(o.json.error, /^The smallest size for BTC-USD is 0\.00001\.$/);
  const l = await post('/api/trade/order', a, { market: 'BTC-PERP', cid: cid(), side: 'buy', type: 'limit', px: 1000, sz: 0.01 }, ip); assert.equal(l.status, 200, JSON.stringify(l.json));
  const m = await post('/api/trade/modify', a, { orderId: l.json.order.id, size: 1e-12 }, ip);
  assert.equal(m.status, 400); assert.match(m.json.error, /^The smallest size for BTC-USD is 0\.00001\.$/);
  await post('/api/trade/cancel-all', a, {}, ip);
});

test('reduceOnly: "true" is reduce-only, anything not true/false is refused, never an opening order', async (t) => { if (skip()) return t.skip();
  const ip = freshIp(); const a = await trader(ip);
  const base = { market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.001 };
  const s = await post('/api/trade/order', a, { ...base, cid: cid(), reduceOnly: 'true' }, ip);
  assert.equal(s.status, 400); assert.match(s.json.error, /reduce-only order can only make an open position smaller/);
  for (const v of ['yes', 1, 0, 'TRUE', [true], {}]) {
    const r = await post('/api/trade/order', a, { ...base, cid: cid(), reduceOnly: v }, ip);
    assert.equal(r.status, 400, JSON.stringify(v)); assert.equal(r.json.error, 'Reduce Only must be true or false.');
  }
  const held = await db.one('SELECT count(*)::int AS n FROM trade_positions p JOIN trade_accounts x ON x.id=p.acct_id WHERE x.user_id=$1', [a.id]); assert.equal(held.n, 0, 'nothing was opened');
  // false and "false" are ordinary orders
  const f = await post('/api/trade/order', a, { ...base, cid: cid(), reduceOnly: 'false' }, ip); assert.equal(f.status, 200, JSON.stringify(f.json));
  const now = await db.one('SELECT count(*)::int AS n FROM trade_positions p JOIN trade_accounts x ON x.id=p.acct_id WHERE x.user_id=$1', [a.id]); assert.equal(now.n, 1, 'the check above can see a position');
  await post('/api/trade/close', a, { market: 'BTC-PERP', cid: cid() }, ip);
});

test('strict types: leverage, market, cid and number text', async (t) => { if (skip()) return t.skip();
  const ip = freshIp(); const a = await trader(ip);
  for (const lev of ['5abc', '1e1', 2.9, [5], '', true, '0x5']) {
    const r = await post('/api/trade/leverage', a, { market: 'BTC-PERP', lev }, ip); assert.equal(r.status, 400, JSON.stringify(lev)); assert.match(r.json.error, /^Leverage for BTC-USD can be 1× to \d+×/);
  }
  for (const lev of [5, '3', 1]) { const r = await post('/api/trade/leverage', a, { market: 'BTC-PERP', lev }, ip); assert.equal(r.status, 200, JSON.stringify([lev, r.json])); }
  const base = { market: 'BTC-PERP', cid: cid(), side: 'buy', type: 'limit', px: 1000, sz: 0.01 };
  const m = await post('/api/trade/order', a, { ...base, market: ['BTC-PERP'] }, ip); assert.equal(m.status, 400); assert.equal(m.json.error, 'That market is not available.');
  const c = await post('/api/trade/order', a, { ...base, cid: [cid()] }, ip); assert.equal(c.status, 400); assert.match(c.json.error, /missing its id/);
  const h = await post('/api/trade/order', a, { ...base, cid: cid(), sz: '0x10' }, ip); assert.equal(h.status, 400); assert.equal(h.json.error, 'Enter a size above zero.');
  const ok = await post('/api/trade/order', a, { ...base, cid: cid(), sz: '0.01', px: '1000' }, ip); assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const mh = await post('/api/trade/modify', a, { orderId: ok.json.order.id, price: '0x400' }, ip); assert.equal(mh.status, 400); assert.equal(mh.json.error, 'Enter a valid price.');
  await post('/api/trade/cancel-all', a, {}, ip);
});

test('after a Practice reset an old cid is refused, not answered with the pre-reset order', async (t) => { if (skip()) return t.skip();
  const ip = freshIp(); const a = await trader(ip); const c = cid();
  const o = await post('/api/trade/order', a, { market: 'BTC-PERP', cid: c, side: 'buy', type: 'limit', px: 1000, sz: 0.01 }, ip); assert.equal(o.status, 200, JSON.stringify(o.json));
  const d = await post('/api/trade/order', a, { market: 'BTC-PERP', cid: c, side: 'buy', type: 'limit', px: 1000, sz: 0.01 }, ip); assert.equal(d.json.dup, true, 'same epoch: dup');
  const r = await post('/api/trade/reset', a, { confirm: 'RESET' }, ip); assert.equal(r.status, 200, JSON.stringify(r.json));
  const after = await post('/api/trade/order', a, { market: 'BTC-PERP', cid: c, side: 'buy', type: 'limit', px: 1000, sz: 0.01 }, ip);
  assert.equal(after.status, 409, JSON.stringify(after.json)); assert.match(after.json.error, /used before this account was reset/);
  const cl = await post('/api/trade/close', a, { market: 'BTC-PERP', cid: c }, ip); assert.equal(cl.status, 409, 'a retried close across a reset is refused too');
  const fresh = await post('/api/trade/order', a, { market: 'BTC-PERP', cid: cid(), side: 'buy', type: 'limit', px: 1000, sz: 0.01 }, ip); assert.equal(fresh.status, 200);
  await post('/api/trade/cancel-all', a, {}, ip);
});
