#!/usr/bin/env node
// Engine (PTE) accounts and the page trade.<base> serves (server/trade/version.js decide / engineAcct), and the stream never
// carrying another market's data under the asked name (server/trade/api.js openStream, server/pte/tradeapi.js stream).
//
// Part 1 (always): decide() with a stand-in database, no server needed:
//   node --test tools/qa/trade_version_engine.test.js
// Part 2 (optional, HTTP against a LANE started with PTE_BASE pointing at the local fake engine, tools/dev/pte-fake):
//   FS_PORT=<lane port> FS_TRADER_TOKEN=... FS_PTE_ACCT=<engine trade account id of that trader> node --test tools/qa/trade_version_engine.test.js
// Part 2 only reads (page loads and a few seconds of the stream); it never writes.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../../server/trade/version');

// stand-in db: trade.v2 setting, and trade_accounts rows [{ id, user_id, kind, status, engine, created_at }]
function fakeDb(mode, rows) {
  return {
    async one(sql, p) {
      if (/FROM kv/.test(sql)) return mode ? { v: { mode, beta: [] } } : null;
      if (/WHERE id=\$1 AND user_id=\$2/.test(sql)) { const r = rows.find((x) => String(x.id) === String(p[0]) && x.user_id === p[1]); return r ? { engine: r.engine } : null; }
      if (/ORDER BY created_at DESC/.test(sql)) { const r = rows.filter((x) => x.user_id === p[0] && ['eval', 'funded'].includes(x.kind) && x.status === 'active').sort((a, b) => b.created_at - a.created_at || b.id - a.id)[0]; return r ? { engine: r.engine } : null; }
      throw new Error('unexpected query ' + sql);
    }
  };
}
const trader = { id: 7, role: 'trader', status: 'active' };
const other = { id: 8, role: 'trader', status: 'active' };
const rows = [
  { id: 100, user_id: 7, kind: 'practice', status: 'active', engine: 'fs', created_at: 1 },
  { id: 101, user_id: 7, kind: 'eval', status: 'active', engine: 'fs', created_at: 2 },
  { id: 102, user_id: 7, kind: 'eval', status: 'active', engine: 'pte', created_at: 3 },
  { id: 200, user_id: 8, kind: 'eval', status: 'active', engine: 'fs', created_at: 4 }
];
const req = (user, query, cookie) => ({ user, query: query || {}, headers: { cookie: cookie || '' } });
async function pick(mode, r) { V.clear(); return V.decide(r, fakeDb(mode, rows)); }

test('an engine account opens in Trade 2 whatever the switch, ?v=1 or the cookie', async () => {
  for (const mode of [null, 'off', 'staff', 'all']) {
    assert.equal((await pick(mode, req(trader, { acct: 'T102' }))).v2, true, 'acct=T102 mode ' + mode);
    assert.equal((await pick(mode, req(trader, { acct: '102' }))).v2, true, 'acct=102 mode ' + mode);
    // no ?acct=: the newest active evaluation or funded account (102, on the engine), as /api/trade/boot opens
    assert.equal((await pick(mode, req(trader, {}))).v2, true, 'default mode ' + mode);
  }
  const v1 = await pick('off', req(trader, { v: '1', acct: 'T102' }));
  assert.deepEqual([v1.v2, v1.cookie, v1.engine], [true, 'set', true], '?v=1 still gives Trade 2 (the cookie is for the other accounts)');
  assert.equal((await pick('off', req(trader, { acct: 'T102' }, 'fs_tv=1'))).v2, true, 'cookie fs_tv=1');
  const v2 = await pick('off', req(trader, { v: '2', acct: 'T102' }, 'fs_tv=1'));
  assert.deepEqual([v2.v2, v2.cookie], [true, 'clear']);
});

test('an account on our engine follows the switch as before', async () => {
  assert.equal((await pick('off', req(trader, { acct: 'T101' }))).v2, false);
  assert.equal((await pick('off', req(trader, { acct: 'T100' }))).v2, false, 'Practice');
  assert.equal((await pick('all', req(trader, { acct: 'T101' }))).v2, true);
  assert.deepEqual(await pick('all', req(trader, { acct: 'T101', v: '1' })), { v2: false, cookie: 'set' });
  assert.equal((await pick('all', req(trader, { acct: 'T101' }, 'fs_tv=1'))).v2, false);
});

test('another trader\'s engine account, a bad id, signed out or suspended: no engine override', async () => {
  assert.equal((await pick('off', req(other, { acct: 'T102' }))).v2, false, 'not theirs');
  assert.equal((await pick('off', req(other, {}))).v2, false);
  assert.equal((await pick('off', req(trader, { acct: 'nope' }))).v2, false, 'malformed id');
  assert.equal((await pick('off', req(trader, { acct: ['102', '101'] }))).v2, false, 'array id');
  assert.equal((await pick('off', req(null, { acct: 'T102' }))).v2, false, 'signed out');
  assert.equal((await pick('off', req(Object.assign({}, trader, { status: 'suspended' }), { acct: 'T102' }))).v2, false, 'suspended');
});

test('a failing read never throws and serves the current page', async () => {
  V.clear(); const d = await V.decide(req(trader, { acct: 'T102' }), { one: async () => { throw new Error('db down'); } });
  assert.equal(d.v2, false);
});

// ---------- part 2: HTTP against a lane ----------
const PORT = process.env.FS_PORT; const TOK = process.env.FS_TRADER_TOKEN; const ACCT = process.env.FS_PTE_ACCT;
const HTTP_OK = PORT && TOK && ACCT && /^\d+$/.test(ACCT) && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
const host = `trade.fundedsky.localhost:${PORT}`;
// node's fetch ignores a Host header, so plain http to 127.0.0.1 with the trade host
const http = require('node:http');
function req2(path, cookie, onData) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, path, headers: Object.assign({ host }, cookie ? { cookie } : {}) }, (res) => { res.setEncoding('utf8'); resolve(res); if (onData) res.on('data', onData); });
    r.on('error', reject); r.end();
  });
}
async function page(path, cookie) {
  const res = await req2(path, cookie); let t = ''; for await (const ch of res) t += ch;
  return /trade2\.js/.test(t) ? 'v2' : 'v1';
}
// the stream's events for ms milliseconds: { status, out: [{ ev, data }] }
async function events(path, cookie, ms) {
  const out = []; let buf = '';
  const res = await req2(path, cookie, (ch) => { buf += ch; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const blk = buf.slice(0, i); buf = buf.slice(i + 2); const ev = (/^event: (.*)$/m.exec(blk) || [])[1]; const d = (/^data: (.*)$/m.exec(blk) || [])[1]; if (ev) out.push({ ev, data: d ? JSON.parse(d) : null }); } });
  await new Promise((r) => setTimeout(r, res.statusCode === 200 ? ms : 50)); res.destroy();
  return { status: res.statusCode, out };
}

test('HTTP: page pick and no fallback market (skipped without FS_PORT, FS_TRADER_TOKEN, FS_PTE_ACCT)', { skip: !HTTP_OK }, async () => {
  const ck = 'fs_sess=' + TOK;
  assert.equal(await page('/?acct=T' + ACCT, ck), 'v2');
  assert.equal(await page('/?v=1&acct=T' + ACCT, ck), 'v2');
  assert.equal(await page('/BTC-PERP?acct=' + ACCT, ck + '; fs_tv=1'), 'v2');
  assert.equal(await page('/?acct=T' + ACCT), 'v1', 'signed out');
  // Trade 2 served for an engine account is marked (its start-up error then offers the dashboard, not the old platform)
  const marked = async (p, c) => { const res = await req2(p, c); let t = ''; for await (const ch of res) t += ch; return t.includes('data-fs-engine="1"'); };
  assert.equal(await marked('/?acct=T' + ACCT, ck), true);
  // engine stream: a market the engine does not list is refused by name, never swapped for BTC-PERP
  const a = await events(`/api/trade/stream?m=ZZZQ-PERP&iv=15m&acct=${ACCT}`, ck, 7000);
  const hello = a.out.find((x) => x.ev === 'hello');
  assert.ok(hello, 'hello'); assert.equal(hello.data.market, null); assert.equal(hello.data.unavailable, 'ZZZQ-PERP');
  assert.ok(!a.out.some((x) => ['q', 'book', 'trades', 'candle'].includes(x.ev)), 'no market data for an unavailable market');
  const b = await events(`/api/trade/stream?m=BTC-PERP&iv=15m&acct=${ACCT}`, ck, 7000);
  assert.equal(b.out.find((x) => x.ev === 'hello').data.market, 'BTC-PERP');
  for (const x of b.out) { if (x.ev === 'q') assert.equal(x.data.id, 'BTC-PERP'); if (x.ev === 'book') assert.equal(x.data.m, 'BTC-PERP'); }
  // our own feed: an unknown market is refused by name too, and the stream keeps carrying mids and the account
  const ar = await req2('/api/trade/accounts', ck); let aj = ''; for await (const ch of ar) aj += ch; const prac = JSON.parse(aj).practice;
  const c = await events(`/api/trade/stream?m=ZZZQ-PERP&iv=15m&acct=${prac}`, ck, 4000);
  assert.equal(c.status, 200);
  const h2 = c.out.find((x) => x.ev === 'hello'); assert.equal(h2.data.market, null); assert.equal(h2.data.unavailable, 'ZZZQ-PERP');
  assert.ok(c.out.filter((x) => x.ev === 'mids').length >= 2, 'mids keep flowing');
  assert.ok(c.out.some((x) => x.ev === 'acct' && String(x.data.acct.id) === String(prac)), 'account events keep flowing');
  assert.ok(!c.out.some((x) => ['q', 'book', 'trades', 'candle'].includes(x.ev)), 'no market data');
  // and a listed market on our feed is still that market
  const e = await events('/api/trade/stream?m=ETH-PERP&iv=15m', null, 2500);
  assert.equal(e.out.find((x) => x.ev === 'hello').data.market, 'ETH-PERP');
  for (const x of e.out) { if (x.ev === 'q') assert.equal(x.data.id, 'ETH-PERP'); if (x.ev === 'book') assert.equal(x.data.m, 'ETH-PERP'); }
});
