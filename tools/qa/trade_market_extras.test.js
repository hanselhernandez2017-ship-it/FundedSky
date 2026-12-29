#!/usr/bin/env node
// Tests for SkyX's positioning totals, position caps and footer status (server/trade/marketextras.js): the signed-in check, the 10-a-side privacy
// threshold, who is left out (staff, test, demo and mock logins, practice and competition accounts, closed accounts), both
// engines, and the online count. The unit tests need nothing. The database tests run inside one transaction that is rolled back,
// against a local database; the HTTP tests also need the server.
//
//   FS_PORT=8176 DATABASE_URL=postgres://postgres@localhost:5433/fs_px_sentiment node --test tools/qa/trade_market_extras.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const db = require('../../server/db');
const M = require('../../server/trade/marketextras');

const rows = (kind, long, short, sz = 1) => [...Array(long)].map((_, i) => ({ kind, user_id: i, sz })).concat([...Array(short)].map((_, i) => ({ kind, user_id: 100 + i, sz: -sz })));

test('a side under 10 traders hides the whole group', () => {
  for (const [l, s] of [[9, 14], [14, 9], [30, 0], [0, 0], [9, 9]]) assert.deepEqual(M.summarise(rows('funded', l, s), 100).funded, { enough: false }, `${l}/${s}`);
  assert.deepEqual(M.summarise(rows('funded', 10, 10, 2), 100).funded, { enough: true, traders: { long: 10, short: 10 }, notional: { long: 2000, short: 2000 } });
});

test('funded and evaluation are counted apart, and other kinds not at all', () => {
  const out = M.summarise([...rows('funded', 10, 11), ...rows('eval', 2, 19), ...rows('practice', 20, 20), ...rows('comp', 20, 20)], 10);
  assert.deepEqual(out.funded.traders, { long: 10, short: 11 });
  assert.deepEqual(out.eval, { enough: false });
});

test('a flat net does not count, dollar totals keep three figures, no price gives counts only', () => {
  const r = rows('eval', 10, 10, 1.234567);
  assert.equal(M.summarise([...r, { kind: 'eval', user_id: 50, sz: 0 }], 9999).eval.traders.long, 10);
  assert.deepEqual(M.summarise(r, 9999).eval.notional, { long: 123000, short: 123000 });
  assert.equal(M.summarise(r, null).eval.notional, null);
});

test('the online count is hidden under 10 and counts each trader once, for one minute', (t) => {
  assert.equal(M.onlineShown(9), null);
  assert.equal(M.onlineShown(10), 10);
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  let open = [1, 1, 2, null];
  const p = M.presence(() => open);
  assert.deepEqual(p.recent().sort(), [1, 2]);
  open = [2];
  t.mock.timers.tick(59000);
  assert.deepEqual(p.recent().sort(), [1, 2]);
  t.mock.timers.tick(2000);
  assert.deepEqual(p.recent(), [2]);
});

test('position cap: the lower of the venue maximum and the open interest cap; none when the latter cannot be worked out', () => {
  assert.equal(M.capFrom({ maxNotional: 1e6, oiCapUsd: 250000 }), 250000);
  assert.equal(M.capFrom({ maxNotional: 1e6, oiCapUsd: null, oiPct: null }), 1e6);
  assert.equal(M.capFrom({ maxNotional: 1e6, oiCapUsd: null, oiPct: 1 }), null);
  assert.equal(M.capFrom({ oiCapUsd: 10000, engine: 'pte' }), 10000);
  assert.equal(M.capFrom({}), null);
});

test('one read is shared and kept', async () => {
  let n = 0;
  const c = M.cached(1000);
  const make = async () => ++n;
  assert.deepEqual(await Promise.all([c('a', make), c('a', make)]), [1, 1]);
  assert.equal(await c('a', make), 1);
  assert.equal(await c('b', make), 2);
});

test('positions: both engines; staff, test, demo, mock, practice, competition and closed accounts left out', { skip: !DB_OK }, async () => {
  const MK = 'QAPOS-PERP';
  const stop = new Error('rollback');
  await db.tx(async (c) => {
    let n = 0;
    const user = async (email, role = 'trader', settings = {}) => (await c.one("INSERT INTO users(tid,email,pass_hash,role,settings) VALUES($1,$2,'x',$3,$4) RETURNING id", ['QAP' + (++n) + process.pid, email.replace('#', n + '-' + process.pid), role, JSON.stringify(settings)])).id;
    const acct = (uid, kind, engine = 'fs', status = 'active') => c.one('INSERT INTO trade_accounts(user_id,kind,start_balance,balance,engine,status) VALUES($1,$2,50000,50000,$3,$4) RETURNING id, epoch', [uid, kind, engine, status]);
    const pos = (a, sz) => c.q('INSERT INTO trade_positions(acct_id,market,sz,entry_px,lev) VALUES($1,$2,$3,100,1)', [a.id, MK, sz]);
    const fill = (a, side, sz) => c.q("INSERT INTO trade_fills(acct_id,epoch,market,side,px,sz) VALUES($1,$2,$3,$4,100,$5)", [a.id, a.epoch, MK, side, sz]);
    const real = await user('pos#@qa.invalid');
    await pos(await acct(real, 'funded'), 2);
    await pos(await acct(real, 'funded'), -0.5);
    await pos(await acct(real, 'eval'), -1);
    const pte = await user('pos#@qa.invalid');
    const p = await acct(pte, 'funded', 'pte');
    await fill(p, 'sell', 3); await fill(p, 'buy', 1);
    const flat = await user('pos#@qa.invalid');
    const f = await acct(flat, 'funded', 'pte');
    await fill(f, 'buy', 1); await fill(f, 'sell', 1);
    for (const args of [['pos#@qa.test'], ['pos#@example.com'], ['pos#@qa.invalid', 'admin'], ['pos#@qa.invalid', 'risk'], ['pos#@qa.invalid', 'trader', { mock: true }], ['pos#@qa.invalid', 'trader', { demo: true }]]) {
      const u = await user(...args);
      await pos(await acct(u, 'funded'), 5);
      await fill(await acct(u, 'eval', 'pte'), 'buy', 5);
    }
    const other = await user('pos#@qa.invalid');
    await pos(await acct(other, 'practice'), 7);
    await pos(await acct(other, 'comp'), 7);
    await pos(await acct(other, 'funded', 'fs', 'closed'), 7);
    await fill(await acct(other, 'eval', 'pte', 'breached'), 'buy', 7);
    const got = (await M.positionsOf([MK], c)).map((r) => [r.kind, r.user_id, r.sz]).filter((r) => Math.abs(r[2]) > 1e-9).sort();
    assert.deepEqual(got, [['eval', real, -1], ['funded', real, 1.5], ['funded', pte, -2]].sort());
    throw stop;
  }).catch((e) => { if (e !== stop) throw e; });
});

const PORT = parseInt(process.env.FS_PORT || '0', 10);
const get = (path, tok) => new Promise((resolve) => {
  const r = http.get({ host: '127.0.0.1', port: PORT, path, headers: Object.assign({ Host: `trade.fundedsky.localhost:${PORT}` }, tok ? { Cookie: 'fs_sess=' + tok } : {}) }, (res) => { let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(s) })); });
  r.on('error', () => resolve(null));
});

test('HTTP: positioning is signed in only and totals only; status and caps answer signed out', { skip: !PORT || !DB_OK }, async (t) => {
  const out = await get('/api/trade/positioning?m=BTC-PERP');
  if (!out) return t.skip('no server');
  assert.equal(out.status, 401);
  assert.equal(out.json.funded, undefined);
  const tok = 'qapos' + require('crypto').randomBytes(16).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash) VALUES($1,$2,'x') RETURNING id", ['QAPS' + process.pid, 'pos-http-' + process.pid + '@qa.invalid']);
  t.after(() => db.q('DELETE FROM users WHERE id=$1', [u.id]));
  await db.q("INSERT INTO sessions(token,user_id,expires_at) VALUES($1,$2,now() + interval '5 minutes')", [require('../../server/util').tokHash(tok), u.id]);
  const r = await get('/api/trade/positioning?m=BTC-PERP', tok);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json).sort(), ['eval', 'funded', 'market']);
  for (const g of [r.json.funded, r.json.eval]) {
    assert.ok(Object.keys(g).every((k) => ['enough', 'traders', 'notional'].includes(k)));
    if (g.enough) assert.ok(g.traders.long >= 10 && g.traders.short >= 10);
  }
  assert.equal((await get('/api/trade/positioning?m=NOPE-PERP', tok)).status, 404);
  assert.equal((await get('/api/trade/positioning?m=%27', tok)).status, 404);
  const s = await get('/api/trade/status');
  assert.ok(['ok', 'degraded', null].includes(s.json.system));
  assert.ok(s.json.online === null || s.json.online >= 10);
  const c = await get('/api/trade/caps');
  assert.ok(c.json.caps['BTC-PERP'] > 0);
});

test.after(async () => { if (db.pool) await db.pool.end().catch(() => {}); });
