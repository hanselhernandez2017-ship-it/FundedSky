#!/usr/bin/env node
// Paper Trading Engine client (server/pte/client.js) and ids (server/pte/ids.js), against an in-test HTTP server.
// No database, no network beyond 127.0.0.1.
//   node --test tools/qa/pte_client.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const util = require('util');

const ids = require('../../server/pte/ids');
const pte = require('../../server/pte/client');

const KEY = 'pk_test_KEYVALUE_123';
const SECRET = 'ps_test_SECRETVALUE_456';
const issued = [];
const logs = [];
let now = Date.now();
let handler = null;
const seen = [];
let ttlMs = 900000;
let tokenDelay = 0;
let tokenStatus = 200;
let n = 0;

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', async () => {
    const body = raw ? JSON.parse(raw) : undefined;
    const rec = { method: req.method, url: req.url, auth: req.headers.authorization || '', body };
    seen.push(rec);
    const json = (s, d, h = {}) => { res.writeHead(s, Object.assign({ 'content-type': 'application/json' }, h)); res.end(d === undefined ? '' : JSON.stringify(d)); };
    if (req.url === '/v1/auth/tokens') {
      if (tokenDelay) await new Promise((r) => setTimeout(r, tokenDelay));
      const want = 'Basic ' + Buffer.from(KEY + ':' + SECRET).toString('base64');
      if (rec.auth !== want || tokenStatus === 401) return json(401, { error: { code: 'UNAUTHORIZED', message: 'bad credentials' } });
      const tok = 'jwt.' + body.role + '.' + body.subject + '.' + (++n) + '.SIGNATURE' + Math.random().toString(36).slice(2);
      issued.push(tok);
      return json(200, { token: tok, expiresAtMs: now + ttlMs });
    }
    return handler(req, res, rec, json);
  });
});

let BASE;
const creds = { gatewayUrl: '', apiKey: KEY, apiSecret: SECRET, environment: 'sandbox', tenantId: 't1' };
const PLAT = { role: 'platform', subject: ids.PLATFORM };

test.before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  creds.gatewayUrl = BASE;
  delete process.env.PTE_BASE;
  pte.configure({ timeoutMs: 150, attempts: 3, retryBaseMs: 2, maxRetryAfterMs: 60, now: () => now, log: (s) => logs.push(s) });
  pte.setCredentials(async () => creds);
});
test.after(() => { server.close(); });
test.beforeEach(() => { pte.reset(); seen.length = 0; ttlMs = 900000; tokenDelay = 0; tokenStatus = 200; now = Date.now(); handler = (req, res, rec, json) => json(200, { ok: true }); });
const calls = (url) => seen.filter((r) => r.url === url);
const tokenCalls = () => calls('/v1/auth/tokens');

// ---------- ids ----------
test('ids: builders produce opaque ids that match the engine pattern', () => {
  assert.equal(ids.trader(42), 'u42');
  assert.equal(ids.staff('7'), 'staff:7');
  assert.equal(ids.account('FS-100K-1001'), 'fs-FS-100K-1001');
  assert.equal(ids.practice(5, 2), 'px-u5-2');
  assert.equal(ids.payout(9), 'fs-pay-9');
  assert.equal(ids.adjustment(11), 'fs-adj-11');
  assert.equal(ids.card(12), 'fs-card-12');
  for (const s of [ids.PLATFORM, ids.trader(1), ids.staff(1), ids.account('FS-5K-1'), ids.payout(1)]) assert.ok(ids.RE.test(s));
  for (const bad of [0, -1, 1.5, '', null, 'a', '01', 'x@y.com']) assert.throws(() => ids.trader(bad));
  assert.throws(() => ids.account('a/b'));
  assert.throws(() => ids.account('x'.repeat(62)));
  assert.equal(ids.account('x'.repeat(61)).length, 64);
  assert.equal(ids.valid('.'), false);
  assert.equal(ids.valid('..'), false);
  assert.equal(ids.valid('x'.repeat(65)), false);
});
test('ids: parsers and order legs', () => {
  assert.equal(ids.parseAccount('fs-FS-100K-1001'), 'FS-100K-1001');
  assert.equal(ids.parseAccount('ch-001'), null);
  assert.equal(ids.parseTrader('u42'), 42);
  assert.equal(ids.parseTrader('sandbox-trader'), null);
  assert.equal(ids.parseStaff('staff:3'), 3);
  assert.equal(ids.parsePayout('fs-pay-77'), 77);
  assert.deepEqual(ids.parsePractice('px-u5-2'), { uid: 5, n: 2 });
  assert.equal(ids.order('abcDEF12_-'), 'abcDEF12_-');
  assert.throws(() => ids.order('short'));
  assert.throws(() => ids.order('x'.repeat(62)));
  assert.deepEqual(ids.orderLeg('abcdefgh:sl'), { base: 'abcdefgh', leg: 'sl' });
  assert.deepEqual(ids.orderLeg('abcdefgh:tp'), { base: 'abcdefgh', leg: 'tp' });
  assert.deepEqual(ids.orderLeg('abcdefgh'), { base: 'abcdefgh', leg: 'entry' });
});

// ---------- tokens ----------
test('token: exchanged once with HTTP Basic, then reused; body has role, subject, ttl', async () => {
  await pte.call('GET', '/v1/instruments', { as: PLAT });
  await pte.call('GET', '/v1/instruments', { as: PLAT });
  assert.equal(tokenCalls().length, 1);
  assert.deepEqual(tokenCalls()[0].body, { role: 'platform', subject: 'fs-backend', ttlSec: 900 });
  const gets = calls('/v1/instruments');
  assert.equal(gets.length, 2);
  assert.equal(gets[0].auth, 'Bearer ' + issued[issued.length - 1]);
  assert.equal(gets[1].auth, gets[0].auth);
});
test('token: one per (role, subject, accounts); trader accounts sorted and sent; accounts refused for other roles', async () => {
  const tr = { role: 'trader', subject: 'u5', accounts: ['fs-B', 'fs-A'] };
  await pte.call('GET', '/v1/accounts/fs-A', { as: tr });
  await pte.call('GET', '/v1/accounts/fs-A', { as: { role: 'trader', subject: 'u5', accounts: ['fs-A', 'fs-B'] } });
  await pte.call('GET', '/v1/accounts/fs-A', { as: { role: 'trader', subject: 'u6' } });
  await pte.call('GET', '/v1/payouts/pending', { as: { role: 'reviewer', subject: 'staff:1' } });
  assert.equal(tokenCalls().length, 3);
  assert.deepEqual(tokenCalls()[0].body.accounts, ['fs-A', 'fs-B']);
  assert.equal(tokenCalls()[1].body.accounts, undefined);
  await assert.rejects(pte.call('GET', '/v1/instruments', { as: { role: 'platform', subject: 'fs-backend', accounts: ['fs-A'] } }), TypeError);
  await assert.rejects(pte.call('GET', '/v1/instruments', { as: { role: 'admin', subject: 'x' } }), TypeError);
  await assert.rejects(pte.call('GET', '/v1/instruments', { as: { role: 'trader', subject: 'a b' } }), TypeError);
});
test('token: single-flight, 8 parallel calls make one exchange', async () => {
  tokenDelay = 40;
  await Promise.all(Array.from({ length: 8 }, () => pte.call('GET', '/v1/instruments', { as: PLAT })));
  assert.equal(tokenCalls().length, 1);
  assert.equal(new Set(calls('/v1/instruments').map((r) => r.auth)).size, 1);
});
test('token: refreshed 60 s before expiry', async () => {
  ttlMs = 120000;
  await pte.call('GET', '/v1/instruments', { as: PLAT });
  now += 59000;
  await pte.call('GET', '/v1/instruments', { as: PLAT });
  assert.equal(tokenCalls().length, 1, 'still more than 60 s left: reused');
  now += 2000;
  await pte.call('GET', '/v1/instruments', { as: PLAT });
  assert.equal(tokenCalls().length, 2, 'under 60 s left: exchanged again');
});
test('tokenInfo: gives expiresAtMs (the stream refreshes before it); token() is the same bearer string', async () => {
  ttlMs = 120000;
  const t = await pte.tokenInfo(PLAT);
  assert.equal(typeof t.token, 'string'); assert.equal(t.expiresAtMs, now + 120000);
  assert.equal(await pte.token(PLAT), t.token, 'cached');
  const f = await pte.tokenInfo(PLAT, true);
  assert.notEqual(f.token, t.token, 'fresh on request'); assert.equal(tokenCalls().length, 2);
});
test('saved gateway: https on 443 with a public host only; a name that resolves to a private address is refused at connect', async () => {
  for (const g of ['https://gw.example.com:8443', 'https://127.0.0.1', 'https://10.0.0.5', 'https://[::1]', 'https://localhost', 'https://box.internal'])
    assert.equal(pte.baseUrl({ gatewayUrl: g }), '', g);
  assert.equal(pte.baseUrl({ gatewayUrl: 'https://gw.example.com:443' }), 'https://gw.example.com');
  const dns = require('dns'); const orig = dns.lookup; const asked = [];
  dns.lookup = (h, o, cb) => { asked.push(h); (typeof o === 'function' ? o : cb)(null, [{ address: '10.1.2.3', family: 4 }]); };
  try {
    pte.setCredentials(async () => Object.assign({}, creds, { gatewayUrl: 'https://gw.example.com' }));
    await assert.rejects(pte.call('POST', '/v1/accounts', { body: {} }), (e) => e.code === 'NETWORK' && e.uncertain === false);
    await assert.rejects(pte.wsUrl(), (e) => e.code === 'NETWORK' && /private or internal/.test(e.detail));
    assert.ok(asked.includes('gw.example.com'), 'the connection used the guarded lookup');
  } finally { dns.lookup = orig; pte.setCredentials(async () => creds); }
  assert.equal(seen.length, 0);
});
test('token: a new key pair never reuses the old token', async () => {
  await pte.call('GET', '/v1/instruments', { as: PLAT });
  const old = creds.apiSecret;
  creds.apiSecret = old + 'x';
  await assert.rejects(pte.call('GET', '/v1/instruments', { as: PLAT }), (e) => e.code === 'AUTH_FAILED' && e.status === 401);
  creds.apiSecret = old;
  assert.equal(tokenCalls().length, 2);
});
test('token: a 401 on a call drops the token and retries once with a fresh one', async () => {
  let k = 0;
  handler = (req, res, rec, json) => (++k === 1 ? json(401, { error: { code: 'UNAUTHORIZED', message: 'expired' } }) : json(201, { orderId: 'o1', clientOrderId: 'abcdefgh1' }));
  const r = await pte.call('POST', '/v1/accounts/fs-A/orders', { as: PLAT, body: { clientOrderId: 'abcdefgh1' } });
  assert.equal(r.status, 201);
  assert.equal(tokenCalls().length, 2);
  handler = (req, res, rec, json) => json(401, { error: { code: 'UNAUTHORIZED', message: 'nope' } });
  await assert.rejects(pte.call('GET', '/v1/instruments', { as: PLAT }), (e) => e.status === 401 && e.code === 'UNAUTHORIZED' && !e.uncertain);
});

// ---------- reads ----------
test('read: retried on 429 honouring Retry-After, then succeeds', async () => {
  let k = 0;
  handler = (req, res, rec, json) => (++k === 1 ? json(429, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, { 'retry-after': '0.05' }) : json(200, [{ instrumentId: 'BTCUSDT-PERP' }]));
  const t0 = Date.now();
  const r = await pte.call('GET', '/v1/instruments', { as: PLAT });
  assert.ok(Date.now() - t0 >= 45, 'waited for Retry-After');
  assert.equal(r.data[0].instrumentId, 'BTCUSDT-PERP');
  assert.equal(calls('/v1/instruments').length, 2);
});
test('read: retried on 503 and on timeout; gives up after the attempt limit', async () => {
  let k = 0;
  handler = (req, res, rec, json) => { k++; if (k === 1) return json(503, { error: { code: 'INTERNAL', message: 'x' } }); if (k === 2) return setTimeout(() => json(200, {}), 400); return json(200, { ok: 1 }); };
  const r = await pte.call('GET', '/v1/accounts/fs-A', { as: PLAT });
  assert.deepEqual(r.data, { ok: 1 });
  assert.equal(k, 3);
  handler = (req, res, rec, json) => json(500, { error: { code: 'INTERNAL', message: 'boom' } });
  seen.length = 0;
  await assert.rejects(pte.call('GET', '/v1/accounts/fs-A', { as: PLAT }), (e) => e.status === 500 && e.code === 'INTERNAL' && e.uncertain === false);
  assert.equal(calls('/v1/accounts/fs-A').length, 3);
});
test('read: query object is encoded; health needs no token', async () => {
  handler = (req, res, rec, json) => json(200, []);
  await pte.call('GET', '/v1/accounts/fs-A/events', { as: PLAT, query: { afterSeq: 120, limit: 1000 } });
  assert.equal(seen[seen.length - 1].url, '/v1/accounts/fs-A/events?afterSeq=120&limit=1000');
  seen.length = 0;
  await pte.call('GET', '/health');
  assert.equal(tokenCalls().length, 0);
  assert.equal(seen[0].auth, '');
});

// ---------- commands ----------
test('command: 500 is uncertain and never retried', async () => {
  handler = (req, res, rec, json) => json(500, { error: { code: 'INTERNAL', message: 'boom' } });
  await assert.rejects(pte.call('POST', '/v1/accounts/fs-A/orders', { as: PLAT, body: { clientOrderId: 'abcdefgh1' } }), (e) => e.uncertain === true && e.status === 500 && /may or may not/.test(e.message));
  assert.equal(calls('/v1/accounts/fs-A/orders').length, 1);
});
test('command: timeout is uncertain and never retried', async () => {
  handler = (req, res, rec, json) => setTimeout(() => json(201, {}), 400);
  await assert.rejects(pte.call('POST', '/v1/accounts/fs-A/payouts', { as: PLAT, body: { payoutId: 'fs-pay-1' } }), (e) => e.uncertain === true && e.code === 'TIMEOUT');
  assert.equal(calls('/v1/accounts/fs-A/payouts').length, 1);
});
test('command: 429 is not retried and not uncertain (refused before running)', async () => {
  handler = (req, res, rec, json) => json(429, { error: { code: 'RATE_LIMITED', message: 'x' } }, { 'retry-after': '2' });
  await assert.rejects(pte.call('DELETE', '/v1/accounts/fs-A/orders/abcdefgh1', { as: PLAT }), (e) => e.code === 'RATE_LIMITED' && e.uncertain === false && e.retryAfterMs === 60);
  assert.equal(calls('/v1/accounts/fs-A/orders/abcdefgh1').length, 1);
});
test('command: connection refused is not uncertain', async () => {
  const dead = http.createServer();
  await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const port = dead.address().port;
  await new Promise((r) => dead.close(r));
  const saved = creds.gatewayUrl;
  creds.gatewayUrl = 'http://127.0.0.1:' + port;
  try {
    await assert.rejects(pte.call('POST', '/v1/accounts/fs-A/close', { as: { role: 'trader', subject: 'u1' }, body: { reason: 'x' } }), (e) => e.code === 'NETWORK');
  } finally { creds.gatewayUrl = saved; }
});
test('command: 202 PENDING returns pending + commandId; replay flagged', async () => {
  handler = (req, res, rec, json) => json(202, { status: 'PENDING', commandId: 'cmd-9' });
  const r = await pte.call('POST', '/v1/accounts', { as: PLAT, body: { accountId: 'fs-A' } });
  assert.deepEqual([r.status, r.pending, r.commandId], [202, true, 'cmd-9']);
  handler = (req, res, rec, json) => json(200, { replayed: true, payout: { payoutId: 'fs-pay-1', status: 'REQUESTED' } });
  const p = await pte.call('POST', '/v1/accounts/fs-A/payouts', { as: PLAT, body: { payoutId: 'fs-pay-1', amount: '1000' } });
  assert.equal(p.replayed, true);
  assert.equal(p.pending, undefined);
});
test('command: 422 maps the engine code to a plain sentence, keeps detail and event', async () => {
  handler = (req, res, rec, json) => json(422, { error: { code: 'INSUFFICIENT_MARGIN', message: 'required 512.3 available 10' }, event: { sequence: 0, type: 'ORDER_REJECTED' } });
  await assert.rejects(pte.call('POST', '/v1/accounts/fs-A/orders', { as: PLAT, body: {} }), (e) => e instanceof pte.HttpError && e.status === 422 && e.code === 'INSUFFICIENT_MARGIN' && e.message === 'Not enough margin for this order.' && /512/.test(e.detail) && e.event.type === 'ORDER_REJECTED' && !e.uncertain);
  handler = (req, res, rec, json) => json(404, { error: { code: 'UNKNOWN_ACCOUNT', message: 'x' } });
  await assert.rejects(pte.call('GET', '/v1/accounts/fs-Z', { as: PLAT }), (e) => e.code === 'UNKNOWN_ACCOUNT' && e.message === 'That account was not found.');
});

test('saved gateway with a path prefix: REST calls and the stream address go under the prefix; the path guard still applies', async () => {
  const dns = require('dns'); const https = require('https'); const origLookup = dns.lookup; const origReq = https.request; const sent = [];
  dns.lookup = (h, o, cb) => { (typeof o === 'function' ? o : cb)(null, [{ address: '93.184.216.34', family: 4 }]); };
  // Capture what would be sent and fail the connection as refused (never sent), so nothing leaves this machine
  https.request = (o) => { sent.push(o.hostname + ' ' + o.method + ' ' + o.path); const req = new (require('events'))(); req.end = () => setImmediate(() => req.emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }))); req.write = () => {}; req.destroy = () => {}; req.setTimeout = () => {}; return req; };
  try {
    for (const [g, pre] of [['https://gw.example.com', ''], ['https://gw.example.com/v1/', ''], ['https://gw.example.com/pte', '/pte'], ['https://gw.example.com/pte/v1', '/pte']]) {
      pte.reset(); sent.length = 0;
      pte.setCredentials(async () => Object.assign({}, creds, { gatewayUrl: g }));
      await assert.rejects(pte.call('GET', '/v1/instruments', { as: PLAT }), (e) => e.code === 'NETWORK');
      assert.equal(sent[0], 'gw.example.com POST ' + pre + '/v1/auth/tokens', g);
      await assert.rejects(pte.call('GET', '/health'), (e) => e.code === 'NETWORK');
      assert.ok(sent.includes('gw.example.com GET ' + pre + '/health'), g + ' ' + sent.join(','));
      assert.equal(await pte.wsUrl(), 'wss://gw.example.com' + pre + '/v1/ws', g);
      for (const bad of ['/v1/../admin', '/pte/v1/x', '//evil.example.com/v1/x', '/v1//x', 'v1/x', '/admin'])
        await assert.rejects(pte.call('GET', bad, { as: PLAT }), /Not a PTE API path/, bad);
    }
  } finally { dns.lookup = origLookup; https.request = origReq; pte.setCredentials(async () => creds); pte.reset(); }
});

// ---------- configuration and guards ----------
test('not configured: no credentials, missing secret, or a non-https gateway', async () => {
  pte.setCredentials(async () => null);
  await assert.rejects(pte.call('GET', '/v1/instruments', { as: PLAT }), (e) => e.code === 'NOT_CONFIGURED' && e.message === 'The trading engine is not connected yet.');
  pte.setCredentials(async () => ({ gatewayUrl: BASE, apiKey: KEY, apiSecret: '' }));
  await assert.rejects(pte.call('GET', '/v1/instruments', { as: PLAT }), (e) => e.code === 'NOT_CONFIGURED');
  pte.setCredentials(async () => ({ gatewayUrl: 'http://gw.example.com', apiKey: KEY, apiSecret: SECRET }));
  await assert.rejects(pte.call('GET', '/v1/instruments', { as: PLAT }), (e) => e.code === 'NOT_CONFIGURED');
  pte.setCredentials(async () => { throw new Error('db down'); });
  await assert.rejects(pte.call('GET', '/v1/instruments', { as: PLAT }), (e) => e.code === 'NOT_CONFIGURED');
  pte.setCredentials(async () => creds);
  assert.equal(seen.length, 0);
});
test('gateway: https with an optional path prefix; trailing / and /v1 dropped', () => {
  for (const [g, want] of [['https://gw.example.com', 'https://gw.example.com'], ['https://gw.example.com/', 'https://gw.example.com'], ['https://gw.example.com/v1', 'https://gw.example.com'],
    ['https://gw.example.com/v1/', 'https://gw.example.com'], ['https://gw.example.com/pte', 'https://gw.example.com/pte'], ['https://gw.example.com/pte/v1', 'https://gw.example.com/pte'], ['https://gw.example.com/pte/v1/', 'https://gw.example.com/pte']])
    assert.equal(pte.baseUrl({ gatewayUrl: g }), want, g);
  for (const g of ['https://gw.example.com/pte/../x', 'https://gw.example.com/%2e%2e/x', 'https://gw.example.com//pte', 'https://gw.example.com/pte?x=1', 'https://gw.example.com/pte#a', 'https://gw.example.com:8443/pte', 'https://10.0.0.5/pte', 'http://127.0.0.1:9000/pte'])
    assert.equal(pte.baseUrl({ gatewayUrl: g }), '', g);
  for (const g of ['https://u:p@gw.example.com', 'https://gw.example.com?x=1', 'ftp://gw.example.com', 'gw.example.com', ''])
    assert.equal(pte.baseUrl({ gatewayUrl: g }), '', g);
});
test('PTE_BASE: used outside production, refused in production (saved gateway used instead)', async () => {
  const savedEnv = process.env.NODE_ENV;
  try {
    process.env.PTE_BASE = BASE;
    pte.setCredentials(async () => ({ gatewayUrl: '', apiKey: KEY, apiSecret: SECRET }));
    const r = await pte.call('GET', '/v1/instruments', { as: PLAT });
    assert.equal(r.status, 200);
    assert.equal(pte.baseUrl({ gatewayUrl: 'https://gw.example.com' }), BASE);
    process.env.PTE_BASE = 'http://10.0.0.5:8080';
    assert.equal(pte.baseUrl({ gatewayUrl: 'https://gw.example.com' }), 'https://gw.example.com', 'non-loopback PTE_BASE ignored');
    process.env.PTE_BASE = BASE;
    process.env.NODE_ENV = 'production';
    pte.reset();
    seen.length = 0;
    assert.equal(pte.baseUrl({ gatewayUrl: 'https://gw.example.com' }), 'https://gw.example.com');
    assert.equal(pte.baseUrl({ gatewayUrl: BASE }), '', 'plain http gateway refused in production');
    await assert.rejects(pte.call('GET', '/v1/instruments', { as: PLAT }), (e) => e.code === 'NOT_CONFIGURED');
    assert.equal(seen.length, 0, 'nothing sent to PTE_BASE in production');
    assert.ok(logs.some((l) => /PTE_BASE ignored: not allowed in production/.test(l)));
  } finally {
    if (savedEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = savedEnv;
    delete process.env.PTE_BASE;
    pte.setCredentials(async () => creds);
  }
});
test('paths: only /v1/..., /health, /ready; no traversal, schemes or double slashes; bad methods refused', async () => {
  for (const p of ['/v1/accounts/../admin', '/v1/accounts/./x', 'https://evil.example/v1/x', '//evil.example/v1', '/v1//accounts', '/admin', '/v1/a b', '/v1/x#y'])
    await assert.rejects(pte.call('GET', p, { as: PLAT }), TypeError, p);
  await assert.rejects(pte.call('TRACE', '/v1/instruments', { as: PLAT }), TypeError);
  assert.equal(seen.length, 0);
});

// ---------- secrets never logged ----------
test('logs and errors never contain the key pair, a token or an Authorization header', async () => {
  const captured = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig)) console[k] = (...a) => { captured.push(a.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: 5 }))).join(' ')); };
  pte.configure({ log: (s) => console.error(s) });
  const errs = [];
  try {
    const scenarios = [
      (req, res, rec, json) => json(500, { error: { code: 'INTERNAL', message: 'boom' } }),
      (req, res, rec, json) => json(401, { error: { code: 'UNAUTHORIZED', message: 'x' } }),
      (req, res, rec, json) => json(429, { error: { code: 'RATE_LIMITED', message: 'x' } }),
      (req, res, rec, json) => setTimeout(() => json(200, {}), 400),
      (req, res, rec, json) => { res.writeHead(200); res.end('not json'); },
    ];
    for (const h of scenarios) {
      handler = h;
      for (const m of ['GET', 'POST']) { try { await pte.call(m, '/v1/accounts/fs-A/orders', { as: PLAT, body: m === 'POST' ? {} : undefined }); } catch (e) { errs.push(e); } }
    }
    tokenStatus = 401;
    pte.reset();
    try { await pte.call('GET', '/v1/instruments', { as: PLAT }); } catch (e) { errs.push(e); }
  } finally { Object.assign(console, orig); pte.configure({ log: (s) => logs.push(s) }); }
  assert.ok(errs.length >= 10);
  assert.ok(captured.length > 0, 'failures were logged');
  const text = captured.concat(errs.map((e) => util.inspect(e, { depth: 5 }) + ' ' + JSON.stringify(e) + ' ' + e.message + ' ' + e.stack)).join('\n');
  const basic = Buffer.from(KEY + ':' + SECRET).toString('base64');
  for (const bad of [KEY, SECRET, basic, 'Bearer ', 'Basic ', 'SIGNATURE', ...issued]) assert.ok(!text.includes(bad), 'leaked: ' + bad.slice(0, 12));
  assert.ok(!/authorization/i.test(text), 'no Authorization in logs or errors');
});
