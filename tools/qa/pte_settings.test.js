#!/usr/bin/env node
// Tests for the Trading Engine (PTE) integration settings: provider 'pte' in server/integrations.js, the Base URL rule and PTE_BASE
// stand-in in server/netguard.js, and Test Connection (POST /v1/auth/tokens, then GET /v1/instruments) against an HTTP server started
// inside this test on 127.0.0.1. Nothing here reaches a real engine; the keys are made up per run.
//
//   node --test tools/qa/pte_settings.test.js                                                            unit tests only
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/pte_settings.test.js     also save, list and test()
//
// Database tests run only against a local database (localhost, named fs or fs_<lane>), never in production or on Railway. They put back
// the 'pte' integrations row as it was (or delete it when there was none).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
delete process.env.PTE_BASE;

const NG = require('../../server/netguard');
const I = require('../../server/integrations');

const KEY = 'pk_' + crypto.randomBytes(6).toString('hex'); const SECRET = 'ps_' + crypto.randomBytes(12).toString('hex');
const TOKEN = 'jwt.' + crypto.randomBytes(8).toString('hex');
// The stand-in engine. mode changes how it answers.
let mode = 'ok'; const seen = [];
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || '', body: b });
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method === 'POST' && req.url === '/v1/auth/tokens') {
      if (mode === 'disabled') return send(501, { error: { code: 'NOT_ENABLED', message: 'Token exchange disabled' } });
      if (mode === 'limited') return send(429, { error: { code: 'RATE_LIMITED', message: 'slow down' } });
      if (mode === 'notoken') return send(200, { hello: 'world' });
      if (req.headers.authorization !== 'Basic ' + Buffer.from(KEY + ':' + SECRET).toString('base64')) return send(401, { error: { code: 'UNAUTHORIZED', message: 'bad pair ' + SECRET } });
      return send(200, { token: TOKEN, expiresAtMs: Date.now() + 60000 });
    }
    if (req.method === 'GET' && req.url === '/v1/instruments') {
      if (mode === 'instr401' || req.headers.authorization !== 'Bearer ' + TOKEN) return send(401, { error: { code: 'UNAUTHORIZED', message: 'no' } });
      return send(200, [{ id: 'BTC-PERP' }, { id: 'ETH-PERP' }, { id: 'SOL-PERP' }]);
    }
    send(404, { error: { code: 'NOT_FOUND', message: 'nope' } });
  });
});
let BASE = '';
test.before(async () => { await new Promise((r) => srv.listen(0, '127.0.0.1', r)); BASE = 'http://127.0.0.1:' + srv.address().port; });
test.after(async () => { srv.close(); if (DB_OK) await require('../../server/db').end().catch(() => {}); });
const withEnv = async (vars, fn) => { const old = {}; for (const k of Object.keys(vars)) { old[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k]; } try { return await fn(); } finally { for (const k of Object.keys(old)) { if (old[k] == null) delete process.env[k]; else process.env[k] = old[k]; } } };
const conf = (o) => Object.assign({ gatewayUrl: '', environment: 'sandbox', apiKey: KEY, apiSecret: SECRET, tenantId: 'fundedsky', webhookSecret: '' }, o || {});

test('provider pte: fields, secrets and the server-set webhook secret', () => {
  const p = I.PROVIDERS.pte; assert.ok(p);
  const f = Object.fromEntries(p.fields.map((x) => [x[0], x]));
  assert.deepEqual(Object.keys(f), ['gatewayUrl', 'environment', 'apiKey', 'apiSecret', 'tenantId', 'webhookSecret']);
  assert.equal(f.apiKey[2], 'secret'); assert.equal(f.apiSecret[2], 'secret'); assert.equal(f.webhookSecret[2], 'secret');
  assert.deepEqual(f.environment[4], ['sandbox', 'production']);
  assert.equal(I.roField('pte', 'webhookSecret'), true); assert.equal(I.roField('pte', 'apiKey'), false); assert.equal(I.roField('stripe', 'webhookSecret'), false);
  assert.equal(NG.FIELD_RULES.pte.gatewayUrl, 'pte');
});

test('netguard pte Base URL: https on a public host; a path is kept as a prefix, a trailing / and /v1 are dropped', () => {
  const ok = (v, want) => { const r = NG.checkField('pte', 'gatewayUrl', v); assert.equal(r.ok, true, v); assert.equal(r.value, want, v); };
  const no = (v) => { const r = NG.checkField('pte', 'gatewayUrl', v); assert.equal(r.ok, false, v); assert.match(r.msg, /public https address, for example https:\/\/engine\.example\.com or https:\/\/engine\.example\.com\/v1\./); };
  ok('https://Engine.Example.com', 'https://engine.example.com'); ok('https://engine.example.com/', 'https://engine.example.com'); ok('https://engine.example.com:443', 'https://engine.example.com');
  ok('https://8.8.8.8', 'https://8.8.8.8'); ok('', '');
  ok('https://engine.example.com/v1', 'https://engine.example.com'); ok('https://engine.example.com/v1/', 'https://engine.example.com'); ok('https://engine.example.com/V1//', 'https://engine.example.com');
  ok('https://engine.example.com/pte', 'https://engine.example.com/pte'); ok('https://engine.example.com/pte/', 'https://engine.example.com/pte');
  ok('https://engine.example.com/pte/v1', 'https://engine.example.com/pte'); ok('https://Engine.Example.com:443/pte/v1/', 'https://engine.example.com/pte');
  ok('https://engine.example.com/api/pte-2_x~y', 'https://engine.example.com/api/pte-2_x~y'); ok('https://8.8.8.8/pte/v1', 'https://8.8.8.8/pte');
  ['https://engine.example.com/pte?x=1', 'https://engine.example.com/pte#a', 'https://engine.example.com/?', 'https://engine.example.com/pte/../admin', 'https://engine.example.com/a/%2e%2e/b',
    'https://engine.example.com/./pte', 'https://engine.example.com/pte/.', 'https://engine.example.com//pte', 'https://engine.example.com/pte//v1', 'https://engine.example.com/p%20te',
    'https://engine.example.com/p%2fte', 'https://engine.example.com\\pte', 'https://engine.example.com/p\nte', 'https://engine.example.com:8443/pte', 'https://u:p@engine.example.com/pte',
    'http://engine.example.com/pte', 'https://10.0.0.5/pte', 'https://localhost/pte'].forEach(no);
  ['http://engine.example.com', 'https://engine.example.com?x=1', 'https://engine.example.com#a', 'https://engine.example.com:8443',
    'https://u:p@engine.example.com', 'https://localhost', 'https://a.localhost', 'https://engine.internal', 'https://box.local', 'https://engine',
    'https://127.0.0.1', 'https://10.0.0.5', 'https://192.168.1.1', 'https://169.254.169.254', 'https://100.64.0.1', 'https://[::1]', 'https://[fd00:ec2::254]',
    'https://[::ffff:127.0.0.1]', 'ftp://engine.example.com', 'javascript:alert(1)', 'not a url'].forEach(no);
});

test('PTE_BASE stand-in: loopback http only, never in production or on Railway', async () => {
  await withEnv({ PTE_BASE: 'http://127.0.0.1:9123/', NODE_ENV: null }, () => { assert.equal(NG.pteBase('https://engine.example.com'), 'http://127.0.0.1:9123'); });
  await withEnv({ PTE_BASE: 'http://127.0.0.1:9123', NODE_ENV: 'production' }, () => { assert.equal(NG.pteBase('https://engine.example.com'), 'https://engine.example.com'); assert.equal(NG.pteBase(''), ''); });
  await withEnv({ PTE_BASE: 'http://127.0.0.1:9123', RAILWAY_ENVIRONMENT: 'production' }, () => { assert.equal(NG.pteBase('https://engine.example.com'), 'https://engine.example.com'); });
  await withEnv({ PTE_BASE: 'http://10.0.0.5:9123' }, () => { assert.equal(NG.pteBase(''), ''); });
  await withEnv({ PTE_BASE: 'http://127.0.0.1:9123/evil' }, () => { assert.equal(NG.pteBase(''), ''); });
  await withEnv({ PTE_BASE: null }, () => { assert.equal(NG.pteBase('https://127.0.0.1'), ''); assert.equal(NG.pteBase('https://engine.example.com/'), 'https://engine.example.com'); assert.equal(NG.pteBase('https://engine.example.com/pte/v1/'), 'https://engine.example.com/pte'); });
  await withEnv({ PTE_BASE: 'http://127.0.0.1:9123', NODE_ENV: null }, () => { assert.equal(NG.pteBase('https://engine.example.com/pte'), 'http://127.0.0.1:9123', 'PTE_BASE still wins outside production'); });
});

test('Test Connection: good keys exchange for a token and list instruments', async () => {
  await withEnv({ PTE_BASE: BASE }, async () => {
    mode = 'ok'; seen.length = 0;
    const msg = await I.pteTest(conf());
    assert.match(msg, /^Connected to the trading engine \(sandbox\): the keys work and 3 instruments are listed$/);
    assert.equal(seen[0].method, 'POST'); assert.equal(seen[0].url, '/v1/auth/tokens');
    assert.deepEqual(JSON.parse(seen[0].body), { role: 'platform', subject: 'fs-backend', ttlSec: 60 });
    assert.equal(seen[1].url, '/v1/instruments'); assert.equal(seen[1].auth, 'Bearer ' + TOKEN);
    const m2 = await I.pteTest(conf({ tenantId: '', environment: 'production' }));
    assert.match(m2, /\(production\).*Add the Tenant ID/);
    assert.ok(!msg.includes(TOKEN) && !msg.includes(SECRET));
  });
});

test('Test Connection: bad keys and other engine answers fail with a plain sentence that never carries a secret', async () => {
  await withEnv({ PTE_BASE: BASE }, async () => {
    const fails = async (c, re) => { const e = await I.pteTest(c).then(() => null, (x) => x); assert.ok(e, 'expected a failure'); assert.match(e.message, re); assert.ok(!e.message.includes(SECRET) && !e.message.includes(TOKEN) && !e.message.includes(KEY)); };
    mode = 'ok'; await fails(conf({ apiSecret: 'wrong' }), /did not accept this API Key and Secret/);
    mode = 'disabled'; await fails(conf(), /key exchange switched off/);
    mode = 'limited'; await fails(conf(), /limiting sign-in attempts/);
    mode = 'notoken'; await fails(conf(), /did not return a token/);
    mode = 'instr401'; await fails(conf(), /refused the token when listing instruments/);
    mode = 'ok';
  });
  const s2 = http.createServer(); await new Promise((r) => s2.listen(0, '127.0.0.1', r)); const dead = s2.address().port; await new Promise((r) => s2.close(r));
  await withEnv({ PTE_BASE: 'http://127.0.0.1:' + dead }, async () => { const e = await I.pteTest(conf()).then(() => null, (x) => x); assert.equal(e.message, 'We could not connect to the trading engine at 127.0.0.1:' + dead + '.'); });
  await withEnv({ PTE_BASE: null }, async () => {
    const e = await I.pteTest(conf()).then(() => null, (x) => x); assert.equal(e.message, 'Missing: Base URL');
    const e2 = await I.pteTest(conf({ gatewayUrl: 'https://10.1.2.3' })).then(() => null, (x) => x); assert.equal(e2.message, 'Missing: Base URL');
  });
});

test('Test Connection: a saved path prefix is kept (POST {base}/v1/auth/tokens, GET {base}/v1/instruments)', async () => {
  const dns = require('dns'); const origLookup = dns.lookup; const origFetch = globalThis.fetch; const urls = [];
  dns.lookup = (h, o, cb) => { (typeof o === 'function' ? o : cb)(null, [{ address: '93.184.216.34', family: 4 }]); };
  globalThis.fetch = async (u, opt) => { urls.push([opt.method || 'GET', String(u)]); return String(u).endsWith('/auth/tokens') ? new Response(JSON.stringify({ token: TOKEN }), { status: 200 }) : new Response('[{"id":"BTC-PERP"}]', { status: 200 }); };
  try {
    await withEnv({ PTE_BASE: null }, async () => {
      for (const [g, base] of [['https://engine.example.com', 'https://engine.example.com'], ['https://engine.example.com/v1/', 'https://engine.example.com'], ['https://engine.example.com/pte', 'https://engine.example.com/pte'], ['https://engine.example.com/pte/v1', 'https://engine.example.com/pte']]) {
        urls.length = 0;
        assert.match(await I.pteTest(conf({ gatewayUrl: g })), /1 instrument is listed/);
        assert.deepEqual(urls, [['POST', base + '/v1/auth/tokens'], ['GET', base + '/v1/instruments']], g);
      }
      urls.length = 0; const e = await I.pteTest(conf({ gatewayUrl: 'https://engine.example.com/pte/../x' })).then(() => null, (x) => x); assert.equal(e.message, 'Missing: Base URL'); assert.equal(urls.length, 0);
    });
  } finally { dns.lookup = origLookup; globalThis.fetch = origFetch; }
});

test('database: save masks and encrypts, refuses the webhook secret, setServerSecret writes it, test() runs end to end', { skip: !DB_OK && 'no local DATABASE_URL' }, async () => {
  const db = require('../../server/db');
  const before = await db.one("SELECT * FROM integrations WHERE id='pte'");
  try {
    await db.q("DELETE FROM integrations WHERE id='pte'"); I.bust();
    await assert.rejects(I.save('pte', { config: { gatewayUrl: 'http://engine.example.com' } }, null), /Base URL must be/);
    await assert.rejects(I.save('pte', { config: { gatewayUrl: 'https://engine.example.com/pte?x=1' } }, null), /Base URL must be/);
    await I.save('pte', { config: { gatewayUrl: 'https://Engine.Example.com/pte/v1/' } }, null);
    assert.equal((await db.one("SELECT config FROM integrations WHERE id='pte'")).config.gatewayUrl, 'https://engine.example.com/pte', 'saved normalised');
    await db.q("DELETE FROM integrations WHERE id='pte'"); I.bust();
    await assert.rejects(I.save('pte', { config: { webhookSecret: 'typed' } }, null), (e) => e.status === 400 && /set by the server/.test(e.message));
    await assert.rejects(I.save('pte', { config: {}, clear: ['webhookSecret'] }, null), /set by the server/);
    const ch = await I.save('pte', { config: { apiKey: KEY, apiSecret: SECRET, tenantId: 'fundedsky', environment: 'sandbox' } }, null);
    assert.equal(ch.apiKey, 'set'); assert.equal(ch.apiSecret, 'set'); assert.deepEqual(ch.enabled, { from: false, to: true });
    const raw = await db.one("SELECT config FROM integrations WHERE id='pte'");
    assert.match(raw.config.apiKey, /^enc:/); assert.match(raw.config.apiSecret, /^enc:/); assert.ok(!JSON.stringify(raw.config).includes(SECRET));
    let card = (await I.list()).find((x) => x.id === 'pte'); const fk = Object.fromEntries(card.fields.map((x) => [x.k, x]));
    assert.equal(fk.apiSecret.value, ''); assert.equal(fk.apiSecret.set, true); assert.equal(fk.apiSecret.hint, '••••' + SECRET.slice(-4));
    assert.equal(fk.webhookSecret.ro, true); assert.equal(fk.webhookSecret.set, false); assert.equal(fk.tenantId.value, 'fundedsky');
    assert.ok(!JSON.stringify(card).includes(SECRET));
    assert.deepEqual(await I.setServerSecret('pte', 'webhookSecret', 'whsec-from-engine-' + crypto.randomBytes(4).toString('hex')), { webhookSecret: 'set' });
    await assert.rejects(I.setServerSecret('pte', 'apiKey', 'x'), /Not a server-set field/);
    card = (await I.list()).find((x) => x.id === 'pte'); assert.equal(card.fields.find((x) => x.k === 'webhookSecret').set, true);
    assert.equal((await I.cfg('pte')).apiSecret, SECRET);
    await withEnv({ PTE_BASE: BASE }, async () => { mode = 'ok'; assert.match(await I.test('pte'), /^Connected to the trading engine/); });
    assert.equal((await db.one("SELECT status FROM integrations WHERE id='pte'")).status, 'live');
    await I.save('pte', { config: { apiSecret: 'wrong-secret' } }, null);
    await withEnv({ PTE_BASE: BASE }, async () => { await assert.rejects(I.test('pte'), /did not accept/); });
    const row = await db.one("SELECT status, last_error FROM integrations WHERE id='pte'"); assert.equal(row.status, 'error'); assert.ok(!row.last_error.includes('wrong-secret'));
  } finally {
    await db.q("DELETE FROM integrations WHERE id='pte'");
    if (before) await db.q('INSERT INTO integrations(id,config,enabled,status,last_check,last_error) VALUES($1,$2,$3,$4,$5,$6)', [before.id, before.config, before.enabled, before.status, before.last_check, before.last_error]);
    I.bust();
  }
});
