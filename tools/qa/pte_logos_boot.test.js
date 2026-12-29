'use strict';
// Market logos right after a server start (server/trade/offered.js start, kv trade.logos): the lane's own server is started against
// the fake engine and nobody opens an engine account or runs Diagnostics.
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> FS_PORT=<lane port> node --test tools/qa/pte_logos_boot.test.js
// The lane's server must be down (this file starts its own). Skipped without a lane database. The 'pte' integration row and
// kv trade.logos / trade.offered are put back afterwards.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const DB_URL = process.env.DATABASE_URL || '';
const PORT = parseInt(process.env.FS_PORT || '0', 10);
const OK = /^postgres:\/\/[^@]*@(localhost|127\.0\.0\.1):\d+\/fs_[a-z0-9_]+$/.test(DB_URL) && PORT > 0 && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
const ROOT = path.join(__dirname, '../..');

const get = (p) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port: PORT, path: p, headers: { Host: 'trade.fundedsky.localhost:' + PORT } }, (res) => {
    const b = []; res.on('data', (c) => b.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(b) }));
  });
  r.on('error', reject); r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(100); } throw last || new Error('timed out'); }
async function server(engine) {
  const env = Object.assign({}, process.env, { NODE_ENV: 'development', PORT: String(PORT), ADMIN_EMAILS: 'admin@example.com', PUBLIC_URL: 'http://fundedsky.localhost:' + PORT, BASE_DOMAIN: 'fundedsky.localhost', DEV_HOST_PORT: String(PORT), PTE_BASE: engine, TRADE_FEED: 'replay' });
  for (const k of ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'RESEND_API_KEY', 'QA_NO_LIMIT']) delete env[k];
  const p = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; p.stdout.on('data', (d) => { log += d; }); p.stderr.on('data', (d) => { log += d; });
  await until(async () => (await get('/api/trade/markets')).status === 200, 60000).catch((e) => { p.kill('SIGKILL'); throw new Error(e.message + '\n' + log.slice(-2000)); });
  return { log: () => log, stop: () => new Promise((r) => { if (p.exitCode !== null) return r(); p.once('exit', r); p.kill('SIGTERM'); setTimeout(() => p.kill('SIGKILL'), 8000).unref(); }) };
}
const markets = async () => JSON.parse((await get('/api/trade/markets')).body).markets;
const withLogo = (L) => L.filter((m) => m.logo);

test('logos are listed after a start with no trader or admin action, and after a restart with the engine down', { skip: !OK && 'needs a lane database and FS_PORT', timeout: 180000 }, async () => {
  const db = require('../../server/db');
  const I = require('../../server/integrations');
  const fake = require('../dev/pte-fake/server');
  const keys = ['trade.logos', 'trade.offered'];
  const before = await db.one("SELECT * FROM integrations WHERE id='pte'", []);
  const kvBefore = [];
  for (const k of keys) kvBefore.push(await db.one('SELECT v FROM kv WHERE k=$1', [k]));
  const F = await fake.start({ port: 0, delayMs: 0, bases: ['BTC', 'ETH', 'SOL'] });
  let S = null; let down = false;
  try {
    for (const k of keys) await db.q('DELETE FROM kv WHERE k=$1', [k]);

    // no engine connected: nothing changes
    await db.q("DELETE FROM integrations WHERE id='pte'", []);
    S = await server(F.url);
    await sleep(1500);
    assert.equal(withLogo(await markets()).length, 0);
    assert.ok(!(await db.one("SELECT v FROM kv WHERE k='trade.logos'", [])), "nothing saved");
    await S.stop(); S = null;

    await I.save('pte', { config: { apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }, enabled: true }, null);
    S = await server(F.url);
    const L = await until(async () => { const l = withLogo(await markets()); return l.length === 3 && l; });
    assert.deepEqual(L.map((m) => m.id).sort(), ['BTC-PERP', 'ETH-PERP', 'SOL-PERP']);
    const urls = Object.fromEntries(L.map((m) => [m.id, m.logo]));
    const saved = await until(async () => db.one("SELECT v FROM kv WHERE k='trade.logos'", []));
    assert.deepEqual(Object.keys(saved.v.logos).sort(), ['BTC-PERP', 'ETH-PERP', 'SOL-PERP']);
    assert.ok(!/icon|http|base64/.test(JSON.stringify(saved.v.logos)), 'ids and hashes only');
    const img = await get(urls['BTC-PERP']); assert.equal(img.status, 200); assert.match(img.headers['content-type'], /svg/);

    // the engine goes away while the server runs: still listed, the image comes from memory, one never read is a 404
    await F.stop(); down = true;
    assert.equal(withLogo(await markets()).length, 3);
    assert.equal((await get(urls['BTC-PERP'])).status, 200);
    assert.equal((await get(urls['ETH-PERP'])).status, 404);
    await S.stop(); S = null;

    // restart with the engine down: listed at once, with the same addresses; the logo route answers 404, not kept by the browser
    S = await server(F.url);
    const R = withLogo(await markets());
    assert.deepEqual(Object.fromEntries(R.map((m) => [m.id, m.logo])), urls);
    const miss = await get(urls['BTC-PERP']); assert.equal(miss.status, 404); assert.equal(miss.headers['cache-control'], 'no-store');

    // the engine comes back: the retry reads it and the images are served again, with no restart
    const F2 = await fake.start({ port: Number(new URL(F.url).port), delayMs: 0, bases: ['BTC', 'ETH', 'SOL'] });
    try { await until(async () => (await get(urls['BTC-PERP'])).status === 200, 60000); } finally { await S.stop(); S = null; await F2.stop(); }
  } finally {
    if (S) await S.stop();
    if (!down) await F.stop();
    await db.q("DELETE FROM integrations WHERE id='pte'", []);
    if (before) await db.q('INSERT INTO integrations(id,config,enabled,updated_by,updated_at) VALUES($1,$2,$3,$4,$5)', ['pte', before.config, before.enabled, before.updated_by, before.updated_at]);
    for (let i = 0; i < keys.length; i++) {
      await db.q('DELETE FROM kv WHERE k=$1', [keys[i]]);
      if (kvBefore[i]) await db.q('INSERT INTO kv(k, v) VALUES($1, $2::jsonb)', [keys[i], JSON.stringify(kvBefore[i].v)]);
    }
    await db.end();
  }
});
