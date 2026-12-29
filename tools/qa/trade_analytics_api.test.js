#!/usr/bin/env node
// SkyX Portfolio > Analytics routes (GET /api/trade/accounts/:id/analytics and .csv, server/trade/api.js): signed out is 401,
// another trader's account is 404 by either id, your own answers. Needs the local database and a running server:
//
//   FS_PORT=8181 DATABASE_URL=postgres://postgres@localhost:5433/fs_skyx_analytics node --test tools/qa/trade_analytics_api.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const db = require('../../server/db');

const PORT = parseInt(process.env.FS_PORT || '0', 10);
const get = (path, tok) => new Promise((resolve) => {
  const r = http.get({ host: '127.0.0.1', port: PORT, path, headers: Object.assign({ Host: `trade.fundedsky.localhost:${PORT}` }, tok ? { Cookie: 'fs_sess=' + tok } : {}) }, (res) => { let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', body: s })); });
  r.on('error', () => resolve(null));
});

test('analytics: signed out 401, not yours 404, yours 200; Practice has none', { skip: !PORT || !DB_OK }, async (t) => {
  if (!(await get('/api/trade/accounts/T1/analytics'))) return t.skip('no server');
  const mine = await db.one('SELECT t.id, t.user_id, t.fs_account FROM trade_accounts t JOIN accounts a ON a.id=t.fs_account AND a.user_id=t.user_id LIMIT 1');
  if (!mine) return t.skip('no SkyX account in this database');
  const toks = [];
  const session = async (userId) => {
    const tok = 'qaan' + require('crypto').randomBytes(16).toString('hex');
    await db.q("INSERT INTO sessions(token,user_id,expires_at) VALUES($1,$2,now() + interval '5 minutes')", [require('../../server/util').tokHash(tok), userId]);
    toks.push(require('../../server/util').tokHash(tok));
    return tok;
  };
  const other = await db.one("INSERT INTO users(tid,email,pass_hash) VALUES($1,$2,'x') RETURNING id", ['QAAN' + process.pid, 'an-' + process.pid + '@qa.invalid']);
  t.after(async () => { await db.q('DELETE FROM sessions WHERE token = ANY($1::text[])', [toks]); await db.q('DELETE FROM users WHERE id=$1', [other.id]); });
  const own = await session(mine.user_id); const not = await session(other.id);
  for (const id of ['T' + mine.id, String(mine.id), mine.fs_account]) {
    for (const end of ['analytics', 'analytics.csv?what=days&range=30']) {
      const path = `/api/trade/accounts/${encodeURIComponent(id)}/${end}`;
      assert.equal((await get(path)).status, 401, 'signed out ' + path);
      assert.equal((await get(path, not)).status, 404, 'another trader ' + path);
      const r = await get(path, own);
      assert.equal(r.status, 200, 'owner ' + path);
      assert.match(r.type, end === 'analytics' ? /json/ : /csv/);
    }
    assert.equal(JSON.parse((await get(`/api/trade/accounts/${encodeURIComponent(id)}/analytics`, own)).body).account.id, mine.fs_account);
  }
  const practice = await db.one("SELECT id FROM trade_accounts WHERE user_id=$1 AND kind='practice'", [mine.user_id]);
  if (practice) assert.equal((await get(`/api/trade/accounts/T${practice.id}/analytics`, own)).status, 404);
});

test.after(async () => { if (db.pool) await db.pool.end().catch(() => {}); });
