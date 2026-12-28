#!/usr/bin/env node
// Tests for server/pte/ws.js (PTE stream client) against the local fake engine stream (tools/dev/pte-fake/ws.js + market.js) with a
// stand-in journal, plus a scripted socket for the cases the fake cannot produce (silent connection, flattened event frames).
// No network beyond 127.0.0.1, no database, no real engine.
//
//   node --test tools/qa/pte_ws.test.js
//   PTE_FAKE_DIR=/path/to/tools/dev/pte-fake node --test tools/qa/pte_ws.test.js   (a lane cut before the fake was merged)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const path = require('path');
const { EventEmitter } = require('events');

const ROOT = path.join(__dirname, '..', '..');
const FAKE = process.env.PTE_FAKE_DIR || path.join(ROOT, 'tools', 'dev', 'pte-fake');
const { createStream, wsUrl, marketKey } = require(path.join(ROOT, 'server', 'pte', 'ws.js'));
const { createWs } = require(path.join(FAKE, 'ws.js'));
const { createMarket } = require(path.join(FAKE, 'market.js'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 2000, what = 'condition') {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await sleep(10); }
  assert.fail('timed out waiting for ' + what);
}

// ---------- fake engine with a stand-in journal ----------
const TOKENS = new Map();
function mint(ttlMs = 60000) {
  const token = 'tok-' + crypto.randomBytes(12).toString('hex');
  TOKENS.set(token, { role: 'platform', subject: 'fs-backend', expiresAtMs: Date.now() + ttlMs });
  return { token, expiresAtMs: Date.now() + ttlMs };
}
const journal = new Map();
const state = Object.assign(new EventEmitter(), {
  tenantId: 't1',
  instruments: [{ instrumentId: 'BTCUSDT-PERP', tickSize: '0.1' }],
  mark: () => 60000,
  events: (id) => journal.get(id) || null,
  account: (id) => (journal.has(id) ? { traderId: 'u1' } : null),
  auth: (t) => {
    const w = TOKENS.get(t);
    return w && w.expiresAtMs > Date.now() ? w : null;
  },
});
function add(id, type = 'FILLED') {
  if (!journal.has(id)) journal.set(id, []);
  const e = { eventId: crypto.randomUUID(), tenantId: 't1', accountId: id, sequence: journal.get(id).length + 1, tsUs: Date.now() * 1000, type, data: {} };
  journal.get(id).push(e);
  state.emit('event', e);
  return e;
}

let server, fake, base;
test.before(async () => {
  const market = createMarket(state);
  fake = createWs(state, market, { authMs: 500, marketMs: 50 });
  server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  fake.attach(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(() => { fake.close(); server.closeAllConnections(); server.close(); });

// Opens streams against the fake and records every frame the client sends (the token is checked against logs and warnings).
function harness(extra = {}) {
  const sent = [];
  const logs = [];
  const warns = [];
  const events = [];
  const resyncs = [];
  const tokens = [];
  const forces = [];
  const s = createStream(Object.assign({
    url: base,
    getToken: async ({ force }) => { forces.push(!!force); const t = mint(extra.ttlMs); tokens.push(t.token); return t; },
    socketFactory: (u) => {
      const w = new WebSocket(u);
      const raw = w.send.bind(w);
      w.send = (d) => { sent.push(JSON.parse(d)); raw(d); };
      return w;
    },
    log: (m) => logs.push(m),
    backoffBaseMs: 20, backoffMaxMs: 200, stableMs: 100,
  }, extra));
  s.on('warn', (w) => warns.push(w));
  s.on('event', (e) => events.push(e));
  s.on('resync', (r) => resyncs.push(r));
  return { s, sent, logs, warns, events, resyncs, tokens, forces, seqs: (id) => events.filter((e) => e.accountId === id).map((e) => e.sequence) };
}
const isOpen = (h) => h.s.status().every((c) => c.state === 'open');

test('auth frame first, then subscribe with afterSeq: replay then live events', async () => {
  add('acc-a', 'ACCOUNT_CREATED'); add('acc-a'); add('acc-a');
  const h = harness();
  h.s.follow('acc-a', 1);
  h.s.start();
  await until(() => h.seqs('acc-a').length === 2, 2000, 'replay');
  assert.equal(h.sent[0].op, 'auth');
  assert.equal(h.sent[0].token, h.tokens[0]);
  assert.deepEqual(h.sent[1], { op: 'subscribe', accountId: 'acc-a', afterSeq: 1 });
  add('acc-a', 'DAY_ROLLED');
  await until(() => h.seqs('acc-a').length === 3, 2000, 'live');
  assert.deepEqual(h.seqs('acc-a'), [2, 3, 4]);
  const ev = h.events[2];
  for (const k of ['eventId', 'tenantId', 'accountId', 'sequence', 'tsUs', 'type', 'data']) assert.ok(k in ev, k);
  h.s.stop();
});

test('follow without afterSeq is live only; follow on a followed account only moves the cursor up', async () => {
  add('acc-l'); add('acc-l');
  const h = harness();
  h.s.start();
  await until(() => isOpen(h));
  h.s.follow('acc-l');
  await until(() => h.sent.some((f) => f.op === 'subscribe'));
  assert.deepEqual(h.sent.find((f) => f.op === 'subscribe'), { op: 'subscribe', accountId: 'acc-l' });
  await sleep(50);
  assert.deepEqual(h.seqs('acc-l'), []);
  add('acc-l');
  await until(() => h.seqs('acc-l').length === 1);
  h.s.follow('acc-l', 5);
  h.s.follow('acc-l', 3);
  assert.equal(h.s.cursor('acc-l'), 5);
  assert.equal(h.sent.filter((f) => f.op === 'subscribe').length, 1, 'no second subscribe');
  assert.throws(() => h.s.follow('bad id with spaces', 0));
  assert.throws(() => h.s.follow('acc-x', -1));
  h.s.stop();
});

test('more accounts than one connection holds open more connections (limit per connection, then per subject)', async () => {
  for (const id of ['sh-1', 'sh-2', 'sh-3', 'sh-4', 'sh-5']) add(id);
  const h = harness({ limits: { accounts: 2, connections: 3 } });
  h.s.start();
  for (const id of ['sh-1', 'sh-2', 'sh-3', 'sh-4', 'sh-5']) assert.equal(h.s.follow(id, 0), true);
  await until(() => ['sh-1', 'sh-2', 'sh-3', 'sh-4', 'sh-5'].every((id) => h.seqs(id).length === 1), 3000, 'all replays');
  assert.deepEqual(h.s.status().map((c) => c.accounts), [2, 2, 1]);
  assert.equal(h.s.status().length, 3);
  add('sh-6');
  assert.equal(h.s.follow('sh-6', 0), true, 'room left on the third connection');
  add('sh-7');
  assert.equal(h.s.follow('sh-7', 0), false, 'full');
  assert.ok(h.warns.some((w) => w.code === 'LIMIT' && w.accountId === 'sh-7'));
  h.s.unfollow('sh-6');
  h.s.unfollow('sh-5');
  await until(() => h.s.status().length === 2, 2000, 'empty connection retired');
  h.s.stop();
});

test('GAP on one account: subscribes that account again from the caller cursor, other accounts untouched', async () => {
  for (let i = 0; i < 4; i++) add('gap-a');
  add('gap-b');
  const committed = { 'gap-a': 4, 'gap-b': 1 };
  const asked = [];
  const h = harness({ getCursors: async (ids) => { asked.push(ids.slice()); return Object.fromEntries(ids.map((id) => [id, committed[id]])); } });
  h.s.follow('gap-a', 4);
  h.s.follow('gap-b', 1);
  h.s.start();
  await until(() => isOpen(h) && h.sent.filter((f) => f.op === 'subscribe').length === 2);
  // the ingester only got to 2 (for example after a gap refill it rolled back)
  committed['gap-a'] = 2;
  fake.error('GAP', 'gap-a');
  await until(() => h.resyncs.length === 1, 2000, 'resync');
  assert.deepEqual(h.resyncs[0].accounts, ['gap-a']);
  assert.equal(h.resyncs[0].reason, 'GAP');
  await until(() => h.seqs('gap-a').length === 2);
  assert.deepEqual(h.seqs('gap-a'), [3, 4], 'replayed from the committed cursor');
  assert.deepEqual(h.sent.filter((f) => f.op === 'subscribe').pop(), { op: 'subscribe', accountId: 'gap-a', afterSeq: 2 });
  assert.equal(h.s.status()[0].state, 'open', 'socket kept');
  add('gap-b');
  await until(() => h.seqs('gap-b').length === 1);
  h.s.stop();
});

test('SLOW_CONSUMER: reconnects, subscribes every account from getCursors, announces resync', async () => {
  add('slow-a'); add('slow-a'); add('slow-b');
  const h = harness({ getCursors: async (ids) => Object.fromEntries(ids.map((id) => [id, 1])) });
  h.s.follow('slow-a', 2);
  h.s.follow('slow-b', 1);
  h.s.start();
  await until(() => isOpen(h) && h.sent.filter((f) => f.op === 'subscribe').length === 2);
  fake.error('SLOW_CONSUMER', 'slow-a');
  await until(() => h.resyncs.length === 1, 3000, 'resync');
  assert.equal(h.resyncs[0].reason, 'SLOW_CONSUMER');
  assert.deepEqual(h.resyncs[0].accounts.sort(), ['slow-a', 'slow-b']);
  assert.equal(h.sent.filter((f) => f.op === 'auth').length, 2);
  await until(() => h.seqs('slow-a').includes(2));
  assert.deepEqual(h.forces, [false, false], 'same token is fine after SLOW_CONSUMER');
  h.s.stop();
});

test('TOKEN_EXPIRED: reconnects with a forced fresh token', async () => {
  add('exp-a');
  const h = harness();
  h.s.follow('exp-a', 0);
  h.s.start();
  await until(() => isOpen(h) && h.seqs('exp-a').length === 1);
  fake.error('TOKEN_EXPIRED', 'exp-a');
  await until(() => h.resyncs.length === 1, 3000, 'resync');
  assert.equal(h.resyncs[0].reason, 'TOKEN_EXPIRED');
  assert.deepEqual(h.forces, [false, true]);
  assert.notEqual(h.tokens[0], h.tokens[1]);
  h.s.stop();
});

test('token is replaced before it expires (no TOKEN_EXPIRED from the engine)', async () => {
  add('ref-a');
  const h = harness({ ttlMs: 1300, refreshLeadMs: 300 });
  h.s.follow('ref-a', 0);
  h.s.start();
  await until(() => h.resyncs.some((r) => r.reason === 'TOKEN_REFRESH'), 3000, 'refresh');
  assert.ok(!h.warns.some((w) => w.code === 'TOKEN_EXPIRED'));
  assert.ok(h.tokens.length >= 2);
  assert.equal(h.forces[0], false); assert.equal(h.forces[1], true, 'the planned replacement asks for a fresh token, not the cached one');
  assert.deepEqual(h.sent.filter((f) => f.op === 'subscribe').pop(), { op: 'subscribe', accountId: 'ref-a', afterSeq: 0 });
  h.s.stop();
});

test('refused token: warns, retries with backoff and a forced token, then connects', async () => {
  let n = 0;
  const h = harness({ getToken: async ({ force }) => { n++; if (n === 1) return { token: 'not-a-real-token', expiresAtMs: Date.now() + 60000 }; assert.equal(force, true); return mint(); } });
  h.s.start();
  await until(() => isOpen(h), 3000, 'open after retry');
  assert.ok(h.warns.some((w) => w.code === 'UNAUTHORIZED'));
  assert.equal(n, 2);
  h.s.stop();
});

test('getToken failing keeps retrying with growing delays until stop()', async () => {
  const at = [];
  const h = harness({ getToken: async () => { at.push(Date.now()); const e = new Error('no creds'); e.code = 'NOT_CONFIGURED'; throw e; }, backoffBaseMs: 20, backoffMaxMs: 400 });
  h.s.start();
  await until(() => at.length >= 5, 4000, 'retries');
  h.s.stop();
  const gaps = at.slice(1).map((t, i) => t - at[i]);
  assert.ok(gaps[3] > gaps[0], 'backoff grows: ' + gaps.join(','));
  const k = at.length;
  await sleep(500);
  assert.equal(at.length, k, 'stopped');
  assert.ok(h.warns.every((w) => w.code === 'NOT_CONFIGURED'));
});

test('market subscriptions are shared and reference counted; frames reach listeners', async () => {
  const h = harness();
  const got = [];
  h.s.on('market', (f) => got.push(f));
  h.s.start();
  await until(() => isOpen(h));
  const off1 = h.s.market({ channel: 'book', instrumentId: 'BTCUSDT-PERP', depth: 5 });
  const off2 = h.s.market({ channel: 'book', instrumentId: 'BTCUSDT-PERP', depth: 5 });
  const offC = h.s.market({ channel: 'candles', instrumentId: 'BTCUSDT-PERP', source: 'mark', interval: '1m' });
  const offT = h.s.market({ channel: 'ticker', instrumentId: 'BTCUSDT-PERP' });
  await until(() => ['book', 'candle', 'ticker'].every((op) => got.some((f) => f.op === op)), 2000, 'market frames');
  assert.equal(h.sent.filter((f) => f.op === 'subscribeMarket' && f.channel === 'book').length, 1);
  assert.deepEqual(h.sent.find((f) => f.op === 'subscribeCandles'), { op: 'subscribeCandles', instrumentId: 'BTCUSDT-PERP', source: 'mark', interval: '1m' });
  off1();
  off1();
  assert.equal(h.sent.filter((f) => f.op === 'unsubscribeMarket').length, 0, 'one ref left (and a second off() of the same handle is ignored)');
  off2();
  assert.deepEqual(h.sent.filter((f) => f.op === 'unsubscribeMarket'), [{ op: 'unsubscribeMarket', channel: 'book', instrumentId: 'BTCUSDT-PERP', depth: 5 }]);
  offC();
  assert.equal(h.sent.filter((f) => f.op === 'unsubscribeCandles').length, 1);
  assert.equal(h.s.status()[0].market, 1);
  offT();
  assert.throws(() => h.s.market({ channel: 'orders', instrumentId: 'BTCUSDT-PERP' }));
  assert.throws(() => h.s.market({ channel: 'candles', instrumentId: 'BTCUSDT-PERP' }));
  h.s.stop();
});

test('market subscriptions come back after a reconnect (no replay, resync lists them)', async () => {
  const h = harness();
  h.s.start();
  await until(() => isOpen(h));
  h.s.market({ channel: 'trades', instrumentId: 'BTCUSDT-PERP' });
  fake.error('SLOW_CONSUMER');
  await until(() => h.resyncs.length === 1, 3000, 'resync');
  assert.deepEqual(h.resyncs[0].markets, ['trades|BTCUSDT-PERP']);
  await until(() => h.sent.filter((f) => f.op === 'subscribeMarket').length === 2);
  h.s.stop();
});

// ---------- scripted socket (browser WebSocket shape) ----------
function scripted(onSend) {
  const socks = [];
  const factory = () => {
    const w = { readyState: 0, sent: [], closed: null };
    w.send = (d) => { const f = JSON.parse(d); w.sent.push(f); onSend(w, f); };
    w.close = (code) => { if (w.readyState === 3) return; w.readyState = 3; w.closed = code; setTimeout(() => w.onclose && w.onclose({ code }), 0); };
    w.rx = (f) => w.onmessage && w.onmessage({ data: JSON.stringify(f) });
    setTimeout(() => { w.readyState = 1; w.onopen && w.onopen(); }, 0);
    socks.push(w);
    return w;
  };
  return { socks, factory };
}

test('silent connection: one app ping, then replaced after two quiet intervals; BAD_REQUEST reply to the ping counts as alive', async () => {
  let reply = false;
  const sc = scripted((w, f) => {
    if (f.op === 'auth') setTimeout(() => w.rx({ op: 'authenticated' }), 0);
    if (f.op === 'ping' && reply) setTimeout(() => w.rx({ op: 'error', code: 'BAD_REQUEST', message: 'unknown op' }), 0);
  });
  const warns = [];
  const s = createStream({ url: 'http://127.0.0.1:1', getToken: async () => 'x', socketFactory: sc.factory, pingMs: 100, backoffBaseMs: 10, stableMs: 10 });
  s.on('warn', (w) => warns.push(w));
  s.start();
  await until(() => sc.socks.length === 2, 2000, 'replaced');
  assert.equal(sc.socks[0].sent.filter((f) => f.op === 'ping').length, 1);
  assert.equal(sc.socks[0].closed, 4000);
  reply = true;
  await sleep(450);
  assert.equal(sc.socks.length, 2, 'answered pings keep the socket');
  assert.ok(sc.socks[1].sent.filter((f) => f.op === 'ping').length >= 2);
  assert.ok(!warns.some((w) => w.code === 'BAD_REQUEST'));
  s.stop();
});

test('event frames with the event flattened into the frame are accepted; server ping answered; junk ignored', async () => {
  const sc = scripted((w, f) => { if (f.op === 'auth') setTimeout(() => w.rx({ op: 'authenticated' }), 0); });
  const s = createStream({ url: 'http://127.0.0.1:1', getToken: async () => 'x', socketFactory: sc.factory, pingMs: 0 });
  const events = [];
  const warns = [];
  s.on('event', (e) => events.push(e));
  s.on('warn', (w) => warns.push(w));
  s.start();
  await until(() => sc.socks[0] && sc.socks[0].sent.length === 1);
  await sleep(10);
  const w = sc.socks[0];
  w.rx({ op: 'event', eventId: 'e1', tenantId: 't', accountId: 'fs-1', sequence: 7, tsUs: 1, type: 'FILLED', data: {} });
  w.rx({ op: 'ping' });
  w.onmessage({ data: 'not json' });
  w.rx({ op: 'somethingNew', x: 1 });
  assert.deepEqual(events, [{ eventId: 'e1', tenantId: 't', accountId: 'fs-1', sequence: 7, tsUs: 1, type: 'FILLED', data: {} }]);
  assert.deepEqual(w.sent.pop(), { op: 'pong' });
  assert.deepEqual(warns.map((x) => x.code), ['BAD_FRAME']);
  s.stop();
});

test('no auth answer within the limit: socket closed and retried', async () => {
  const sc = scripted(() => {});
  const s = createStream({ url: 'http://127.0.0.1:1', getToken: async () => 'x', socketFactory: sc.factory, authTimeoutMs: 50, backoffBaseMs: 10 });
  s.start();
  await until(() => sc.socks.length >= 2, 2000, 'retry');
  assert.equal(sc.socks[0].closed, 4000);
  s.stop();
  const k = sc.socks.length;
  await sleep(200);
  assert.equal(sc.socks.length, k, 'stop() ends retries');
});

test('the token never appears in logs, warnings or socket URLs', async () => {
  const h = harness();
  h.s.follow('acc-a', 0);
  h.s.start();
  await until(() => isOpen(h));
  fake.error('TOKEN_EXPIRED', 'acc-a');
  await until(() => h.resyncs.length === 1, 3000);
  h.s.stop();
  const text = JSON.stringify([h.logs, h.warns, h.s.status()]);
  for (const t of h.tokens) assert.ok(!text.includes(t), 'token leaked');
});

test('wsUrl: https -> wss, path /v1/ws; plain ws refused in production', () => {
  assert.equal(wsUrl('https://gw.example.com'), 'wss://gw.example.com/v1/ws');
  assert.equal(wsUrl('http://127.0.0.1:8790'), 'ws://127.0.0.1:8790/v1/ws');
  assert.throws(() => wsUrl('ftp://x'));
  // A Base URL path is kept as a prefix; a full stream address from client.wsUrl() is used as is
  assert.equal(wsUrl('https://gw.example.com/v1/'), 'wss://gw.example.com/v1/ws');
  assert.equal(wsUrl('https://gw.example.com/pte'), 'wss://gw.example.com/pte/v1/ws');
  assert.equal(wsUrl('https://gw.example.com/pte/v1'), 'wss://gw.example.com/pte/v1/ws');
  assert.equal(wsUrl('wss://gw.example.com/pte/v1/ws'), 'wss://gw.example.com/pte/v1/ws');
  assert.equal(wsUrl('wss://gw.example.com/v1/ws?x=1#y'), 'wss://gw.example.com/v1/ws');
  assert.throws(() => wsUrl('https://gw.example.com//pte'), /bad gateway path/);
  const old = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try { assert.throws(() => wsUrl('http://127.0.0.1:8790'), /wss/); assert.equal(wsUrl('https://gw.example.com'), 'wss://gw.example.com/v1/ws'); } finally { if (old === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = old; }
  assert.equal(marketKey({ channel: 'book', instrumentId: 'BTCUSDT-PERP', depth: 7 }).sub.depth, 20, 'unsupported depth falls back to 20');
  assert.throws(() => createStream({ url: 'https://x' }), /getToken/);
});
