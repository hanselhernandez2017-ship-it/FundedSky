#!/usr/bin/env node
// Tests for the home page's community data (server/community.js: the Discord invite, GET /api/community) and the social links
// (server/integrations.js SOCIAL). Discord is a local stand-in (DISCORD_API_BASE); nothing here reaches real Discord.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/community.test.js
//
// Covers: the fallback (no bot, no Welcome channel), the first invite (POST with max_age 0, max_uses 0, unique false, kept in kv,
// audited), reuse within the hour (no Discord call), the hourly check (GET /invites/<code>), a 404 re-creates it, an invite that now
// expires is replaced, Discord down keeps the saved one, a failed create falls back, one create for two requests at once, the 10-minute
// cache and the slow-Discord answer, and the social link rules (domains, https, placeholders never in production).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) { console.error('Set DATABASE_URL to a local fs or fs_<lane> database.'); process.exit(1); }

// ---------- the Discord stand-in ----------
const S = { reqs: [], dead: new Set(), n: 0, checkStatus: 0, createStatus: 0, expires: null, delay: 0 };
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => setTimeout(() => {
    const path = req.url.replace(/^\/api\/v10/, ''); S.reqs.push({ method: req.method, path, body: b ? JSON.parse(b) : null, auth: req.headers.authorization });
    const out = (st, o) => { res.statusCode = st; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    let m = /^\/channels\/(\d+)\/invites$/.exec(path);
    if (m && req.method === 'POST') { if (S.createStatus) return out(S.createStatus, { message: 'Missing Permissions', code: 50013 }); S.n++; return out(200, { code: 'unitInv' + S.n, channel: { id: m[1] }, guild: { id: GUILD }, max_age: 0, max_uses: 0 }); }
    m = /^\/invites\/([A-Za-z0-9-]+)\?with_expiration=true$/.exec(path);
    if (m && req.method === 'GET') { if (S.checkStatus) return out(S.checkStatus, { message: 'Server error' }); if (S.dead.has(m[1])) return out(404, { message: 'Unknown Invite', code: 10006 });
      return out(200, { code: m[1], guild: { id: GUILD }, channel: { id: WELCOME }, expires_at: S.expires }); }
    out(404, { message: 'Not found' });
  }, S.delay));
});

const GUILD = '111111111111111111'; const WELCOME = '1578185583476351006';
const CONF = { botToken: 'unit-test-token', guildId: GUILD, ch_welcome: WELCOME };
let DC, CM, I, db, conf = CONF, audits = [], keep, realPublic;
const reset = async () => { S.n = 0; S.reqs.length = 0; S.dead.clear(); S.checkStatus = 0; S.createStatus = 0; S.expires = null; S.delay = 0; audits = []; conf = CONF;
  await db.q("DELETE FROM kv WHERE k='discord.invite'"); CM._reset(); CM.D.now = () => Date.now(); CM.D.wait = 2500; await DC._idle(); };
const saved = async () => ((await db.one("SELECT v FROM kv WHERE k='discord.invite'")) || {}).v || null;

test.before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); process.env.DISCORD_API_BASE = 'http://127.0.0.1:' + srv.address().port;
  db = require('../../server/db'); DC = require('../../server/discord'); CM = require('../../server/community'); I = require('../../server/integrations');
  keep = await db.one("SELECT v FROM kv WHERE k='discord.invite'");
  DC.bot = async () => conf;
  const H = require('../../server/hooks'); const st = H.stored; H.stored = async (k) => (k === 'discord' ? conf : st(k));
  require('../../server/core').audit = async (actor, action, target, meta) => { audits.push({ actor, action, target, meta }); };
  I.seen = async () => {}; realPublic = I.socialPublic; I.socialPublic = async () => [];
});
test.after(async () => {
  await db.q("DELETE FROM kv WHERE k='discord.invite'");
  if (keep) await db.q("INSERT INTO kv(k,v) VALUES('discord.invite',$1)", [JSON.stringify(keep.v)]);
  srv.close(); setTimeout(() => process.exit(0), 50).unref();
});

test('no bot set up: the fallback invite, nothing asked of Discord', async () => {
  await reset(); conf = null;
  assert.deepEqual(await CM.invite(), { url: CM.FALLBACK, src: 'fallback' });
  assert.equal(CM.FALLBACK, 'https://discord.gg/UU7EjU85n');
  conf = { botToken: 'unit-test-token', guildId: GUILD };
  assert.equal((await CM.invite()).url, CM.FALLBACK, 'no Welcome channel: fallback');
  assert.equal(S.reqs.length, 0);
});

test('the Welcome channel has its default in the Discord settings', () => {
  const f = I.PROVIDERS.discord.fields.find((x) => x[0] === 'ch_welcome');
  assert.equal(f[3], WELCOME);
});

test('first request creates a permanent invite in the Welcome channel, saves and audits it', async () => {
  await reset();
  const r = await CM.invite();
  assert.deepEqual(r, { url: 'https://discord.gg/unitInv1', src: 'created' });
  assert.equal(S.reqs.length, 1);
  assert.equal(S.reqs[0].method, 'POST'); assert.equal(S.reqs[0].path, `/channels/${WELCOME}/invites`);
  assert.deepEqual(S.reqs[0].body, { max_age: 0, max_uses: 0, unique: false });
  assert.equal(S.reqs[0].auth, 'Bot unit-test-token');
  const v = await saved(); assert.equal(v.code, 'unitInv1'); assert.equal(v.ch, WELCOME); assert.equal(v.guild, GUILD);
  assert.equal(audits.length, 1); assert.equal(audits[0].action, 'discord.invite'); assert.equal(audits[0].meta.code, 'unitInv1'); assert.equal(audits[0].meta.replaced, null);
});

test('within the hour the saved invite is reused without asking Discord', async () => {
  await reset(); await CM.invite(); S.reqs.length = 0;
  CM.D.now = () => Date.now() + 59 * 60 * 1000;
  assert.deepEqual(await CM.invite(), { url: 'https://discord.gg/unitInv1', src: 'saved' });
  assert.equal(S.reqs.length, 0);
});

test('after an hour it is checked once with GET /invites/<code> and kept', async () => {
  await reset(); await CM.invite(); S.reqs.length = 0;
  const later = Date.now() + 61 * 60 * 1000; CM.D.now = () => later;
  assert.deepEqual(await CM.invite(), { url: 'https://discord.gg/unitInv1', src: 'checked' });
  assert.deepEqual(S.reqs.map((x) => x.method + ' ' + x.path), ['GET /invites/unitInv1?with_expiration=true']);
  assert.equal((await saved()).checked, later);
  S.reqs.length = 0; assert.equal((await CM.invite()).src, 'saved'); assert.equal(S.reqs.length, 0);
});

test('a deleted invite (404) is made again and the new one replaces it', async () => {
  await reset(); await CM.invite(); S.reqs.length = 0; S.dead.add('unitInv1');
  CM.D.now = () => Date.now() + 2 * 60 * 60 * 1000;
  assert.deepEqual(await CM.invite(), { url: 'https://discord.gg/unitInv2', src: 'created' });
  assert.deepEqual(S.reqs.map((x) => x.method), ['GET', 'POST']);
  assert.equal((await saved()).code, 'unitInv2');
  assert.equal(audits[1].meta.replaced, 'unitInv1');
});

test('an invite that now expires is replaced by a permanent one', async () => {
  await reset(); await CM.invite(); S.expires = '2026-12-11T00:00:00Z';
  CM.D.now = () => Date.now() + 2 * 60 * 60 * 1000;
  assert.equal((await CM.invite()).url, 'https://discord.gg/unitInv2');
});

test('Discord down during the check: the saved invite stays', async () => {
  await reset(); await CM.invite(); S.checkStatus = 500;
  CM.D.now = () => Date.now() + 2 * 60 * 60 * 1000;
  assert.deepEqual(await CM.invite(), { url: 'https://discord.gg/unitInv1', src: 'saved' });
  assert.equal((await saved()).code, 'unitInv1');
});

test('a refused create (missing permission) falls back, and a dead saved code is never shown', async () => {
  await reset(); S.createStatus = 403;
  assert.deepEqual(await CM.invite(), { url: CM.FALLBACK, src: 'fallback' });
  S.createStatus = 0; await CM.invite(); S.dead.add('unitInv1'); S.createStatus = 403;
  CM.D.now = () => Date.now() + 2 * 60 * 60 * 1000;
  assert.equal((await CM.invite()).url, CM.FALLBACK);
});

test('two requests at once make one invite', async () => {
  await reset();
  const [a, b] = await Promise.all([CM.invite(), CM.invite()]);
  assert.equal(a.url, b.url); assert.equal(S.reqs.filter((x) => x.method === 'POST').length, 1);
});

test('data(): { invite, socials }, cached for 10 minutes', async () => {
  await reset();
  const d = await CM.data(); assert.deepEqual(d, { invite: 'https://discord.gg/unitInv1', socials: [] });
  S.reqs.length = 0; CM.D.now = () => Date.now() + 9 * 60 * 1000;
  assert.deepEqual(await CM.data(), d); assert.equal(S.reqs.length, 0);
});

test('data(): Discord slower than the page can wait gives the fallback now', async () => {
  await reset(); S.delay = 400; CM.D.wait = 50;
  assert.equal((await CM.data()).invite, CM.FALLBACK);
  await new Promise((r) => setTimeout(r, 600)); await DC._idle();
  assert.equal((await saved()).code, 'unitInv1', 'the invite made meanwhile is kept for the next build');
});

test('social links: https on the platform\'s own domain, saved without query', () => {
  const ok = (k, v, want) => { const r = I.socialUrl(k, v); assert.equal(r.ok, true, v + ': ' + r.msg); assert.equal(r.value, want); };
  const no = (k, v) => assert.equal(I.socialUrl(k, v).ok, false, v);
  ok('x', 'https://x.com/fundedsky', 'https://x.com/fundedsky');
  ok('x', 'x.com/fundedsky/', 'https://x.com/fundedsky');
  ok('x', 'https://twitter.com/fundedsky?s=21', 'https://twitter.com/fundedsky');
  ok('instagram', 'https://www.instagram.com/fundedsky/', 'https://www.instagram.com/fundedsky');
  ok('facebook', 'https://facebook.com/profile.php?id=1234567', 'https://facebook.com/profile.php?id=1234567');
  ok('youtube', 'https://www.youtube.com/@fundedsky', 'https://www.youtube.com/@fundedsky');
  ok('tiktok', 'https://www.tiktok.com/@fundedsky', 'https://www.tiktok.com/@fundedsky');
  ok('instagram', '', '');
  no('x', 'http://x.com/fundedsky'); no('x', 'https://x.com'); no('x', 'https://x.com.evil.com/fundedsky'); no('x', 'https://evilx.com/fundedsky');
  no('instagram', 'https://instagram.com:8443/fundedsky'); no('instagram', 'https://user:pw@instagram.com/fundedsky'); no('facebook', 'https://instagram.com/fundedsky');
  no('facebook', 'javascript:alert(1)'); no('facebook', 'https://facebook.com/profile.php'); no('x', 'https://x.com/a%20b'); no('nope', 'https://x.com/a');
  assert.equal(I.socialHandle('youtube', 'https://www.youtube.com/@fundedsky'), '@fundedsky');
  assert.equal(I.socialHandle('facebook', 'https://facebook.com/profile.php?id=1'), '');
});

test('social links: X by default, empty hides, placeholders only off production', async () => {
  const fresh = { socialPublic: realPublic };
  const L = await fresh.socialPublic({});
  assert.deepEqual(L.map((x) => [x.k, x.url, x.handle]), [['x', 'https://x.com/fundedsky', '@fundedsky']]);
  assert.deepEqual(await fresh.socialPublic({ x: '' }), []);
  const raw = { instagram: 'https://instagram.com/fundedsky', facebook: 'https://facebook.com/fundedsky', placeholder: ['instagram', 'facebook'] };
  const dev = await fresh.socialPublic(raw);
  assert.deepEqual(dev.map((x) => [x.k, !!x.placeholder]), [['x', false], ['instagram', true], ['facebook', true]]);
  const was = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
  try { assert.deepEqual((await fresh.socialPublic(raw)).map((x) => x.k), ['x']); } finally { if (was === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = was; }
});
