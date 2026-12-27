'use strict';
// Self-test for ws.js, hooks.js and market.js with a stand-in state: node tools/dev/pte-fake/stream-test.js
const assert = require('assert');
const http = require('http');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { createWs } = require('./ws');
const { createHooks } = require('./hooks');
const { createMarket } = require('./market');

const journal = new Map([['a1', []], ['b1', []]]);
const state = Object.assign(new EventEmitter(), {
  tenantId: 't1',
  instruments: [{ instrumentId: 'BTCUSDT-PERP', tickSize: '0.1' }],
  mark: () => 60000,
  events: (id) => journal.get(id) || null,
  account: (id) => (journal.has(id) ? { traderId: id === 'a1' ? 'u1' : 'u2' } : null),
  auth: (t) => ({ plat: { role: 'platform', subject: 'p', expiresAtMs: Date.now() + 60e3 }, u1: { role: 'trader', subject: 'u1' }, short: { role: 'platform', subject: 's', expiresAtMs: Date.now() + 200 } }[t] || null),
});
const add = (id, type) => {
  const e = { eventId: crypto.randomUUID(), tenantId: 't1', accountId: id, sequence: journal.get(id).length + 1, tsUs: Date.now() * 1000, type, data: {} };
  journal.get(id).push(e);
  state.emit('event', e);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const market = createMarket(state), stream = createWs(state, market, { authMs: 300 }), hooks = createHooks(state, { maxAttempts: 2, retryMs: [50] });
  const got = [];
  let status = 500;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/recv') {
      let raw = '';
      req.on('data', (d) => { raw += d; });
      req.on('end', () => { got.push({ h: req.headers, raw }); res.writeHead(status); res.end(); });
      return;
    }
    if (stream.handle(req, res, u) || hooks.handle(req, res, u) || market.handle(req, res, u)) return;
    res.writeHead(404); res.end();
  });
  stream.attach(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = '127.0.0.1:' + server.address().port;
  const api = async (method, path, body, token = 'plat') => {
    const r = await fetch('http://' + base + path, { method, headers: { authorization: 'Bearer ' + token }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const open = async (token) => {
    const ws = new WebSocket('ws://' + base + '/v1/ws');
    const c = { ws, msgs: [], closed: false, send: (o) => ws.send(JSON.stringify(o)) };
    ws.onmessage = (m) => c.msgs.push(JSON.parse(m.data));
    ws.onclose = () => { c.closed = true; };
    await new Promise((r) => { ws.onopen = r; });
    if (token) c.send({ op: 'auth', token });
    await sleep(50);
    return c;
  };
  const seqs = (c) => c.msgs.filter((m) => m.op === 'event').map((m) => m.event.sequence);
  const errors = (c) => c.msgs.filter((m) => m.op === 'error').map((m) => m.code);

  add('a1', 'ACCOUNT_CREATED'); add('a1', 'ORDER_ACCEPTED'); add('a1', 'FILLED');
  const c = await open('plat');
  assert.strictEqual(c.msgs[0].op, 'authenticated');
  c.send({ op: 'subscribe', accountId: 'a1', afterSeq: 1 });
  await sleep(50);
  add('a1', 'DAY_ROLLED');
  await sleep(50);
  assert.deepStrictEqual(seqs(c), [2, 3, 4], 'replay then live');
  assert.strictEqual((await api('POST', '/_fake/gap', { accountId: 'a1', skip: 1 })).status, 200);
  add('a1', 'FILLED'); add('a1', 'FILLED');
  await sleep(50);
  assert.deepStrictEqual(seqs(c), [2, 3, 4, 6], 'sequence jump');
  await api('POST', '/_fake/gap', { accountId: 'a1' });
  await sleep(50);
  assert.deepStrictEqual(errors(c), ['GAP']);

  for (const channel of ['book', 'ticker', 'trades']) c.send({ op: 'subscribeMarket', channel, instrumentId: 'BTCUSDT-PERP', depth: 5 });
  c.send({ op: 'subscribeCandles', instrumentId: 'BTCUSDT-PERP', source: 'last', interval: '1m' });
  await sleep(400);
  for (const op of ['book', 'ticker', 'trades', 'candle']) assert(c.msgs.some((m) => m.op === op), op);
  assert.strictEqual(c.msgs.find((m) => m.op === 'book').data.bids.length, 5);
  const big = 'x'.repeat(300);
  c.send({ op: big });
  await sleep(50);
  assert(errors(c).includes('BAD_REQUEST'), 'long frame');

  const t = await open('u1');
  t.send({ op: 'subscribe', accountId: 'b1', afterSeq: 0 });
  await sleep(50);
  assert.deepStrictEqual(errors(t), ['FORBIDDEN']);
  const s = await open('short');
  await sleep(300);
  assert(errors(s).includes('TOKEN_EXPIRED') && s.closed, 'expiry');
  const n = await open();
  await sleep(400);
  assert(errors(n).includes('UNAUTHORIZED') && n.closed, 'auth timeout');

  assert.strictEqual((await api('GET', '/v1/webhook', undefined, 'u1')).status, 403);
  const put = await api('PUT', '/v1/webhook', { url: 'http://' + base + '/recv' });
  const first = put.body.secret;
  assert(first);
  assert(!(await api('PUT', '/v1/webhook', { url: 'http://' + base + '/recv' })).body.secret, 'secret once');
  add('a1', 'ORDER_ACCEPTED'); add('a1', 'PHASE_PASSED');
  await sleep(300);
  assert.strictEqual(got.length, 2, 'two attempts, order events not sent');
  const dead = (await api('GET', '/v1/webhook/deliveries?status=dead')).body;
  assert.strictEqual(dead.length, 1);
  status = 200;
  const second = (await api('POST', '/v1/webhook/rotate-secret', { overlapHours: 1 })).body.secret;
  assert.strictEqual((await api('POST', '/v1/webhook/deliveries/redrive', { id: dead[0].id })).body.requeued, 1);
  await sleep(100);
  const last = got[got.length - 1];
  const parts = last.h['x-pte-signature'].split(',');
  const ts = parts[0].slice(2);
  assert.deepStrictEqual(parts.slice(1), [second, first].map((k) => 'v1=' + crypto.createHmac('sha256', k).update(ts + '.' + last.raw).digest('hex')));
  assert.strictEqual(last.h['x-pte-event-id'], JSON.parse(last.raw).eventId);
  assert.strictEqual((await api('POST', '/v1/webhook/test')).status, 202);
  await sleep(100);
  assert.strictEqual(JSON.parse(got[got.length - 1].raw).type, 'PING');

  for (const p of ['ticker', 'book?depth=10', 'trades?limit=5', 'candles?interval=5m&limit=20']) assert.strictEqual((await api('GET', '/v1/instruments/BTCUSDT-PERP/' + p)).status, 200, p);
  assert.strictEqual((await api('GET', '/v1/instruments/BTCUSDT-PERP/candles?limit=20')).body.length, 20);

  stream.close(); hooks.close(); server.close(); server.closeAllConnections();
  console.log('pte-fake stream: all checks passed');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
