#!/usr/bin/env node
// Continue with Google on an account whose sign-in email staff changed (admin.js PUT /users/:id/details sets settings.reconfirm).
// In-process, against a lane database; Google's token endpoint is answered by a stand-in fetch (nothing reaches Google).
//   A. reconfirm account, Google shows the same (new) address: confirmed, marker cleared, auth.email.confirm logged; NOT reclaimed
//      (password, payout method and two-step login kept) and no staff role, even with a Team invite waiting for that address
//   B. reconfirm account found by its linked Google account, but Google shows another address: signed in, still unconfirmed
//   C. control: a never-confirmed sign-up is still reclaimed (user.google_reclaim), as before
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/google_reconfirm.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const URLDB = process.env.DATABASE_URL || '';
if (!/^postgres:\/\/postgres@localhost:5433\/fs_[a-z0-9_]+$/.test(URLDB)) { console.error('Set DATABASE_URL to a lane database (postgres://postgres@localhost:5433/fs_<lane>).'); process.exit(1); }
const S = (f) => path.join(__dirname, '..', '..', 'server', f);
const db = require(S('db.js'));
const I = require(S('integrations.js'));
const G = require(S('google.js'));
const auth = require(S('auth.js'));

const CLIENT = 'standin-client.apps.googleusercontent.com';
const realCfg = I.cfg; I.cfg = async (id) => (id === 'google' ? { clientId: CLIENT, clientSecret: 'standin-secret' } : realCfg(id));
let CLAIMS = null; const calls = [];
// Every outgoing request is caught: Google's token endpoint gets the stand-in token, anything else fails (never sent)
global.fetch = async (url) => { calls.push(String(url)); if (String(url) === 'https://oauth2.googleapis.com/token') { const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'); return { ok: true, status: 200, json: async () => ({ id_token: b({ alg: 'none' }) + '.' + b(CLAIMS) + '.x' }) }; } throw new Error('blocked in test: ' + url); };

const fakeRes = () => { const r = { cookies: [], to: null, headers: {} }; r.append = (n, v) => { r.cookies.push(v); return r; }; r.setHeader = (n, v) => { r.headers[n] = v; }; r.redirect = (u) => { r.to = u; }; return r; };
const fakeReq = (o) => Object.assign({ headers: { 'user-agent': 'google-reconfirm-test' }, ip: '127.0.0.1', body: {}, query: {}, originalUrl: '/api/auth/google/callback', get(h) { return h.toLowerCase() === 'host' ? 'localhost:8104' : this.headers[h.toLowerCase()]; } }, o);
async function googleSignIn(email, sub) {
  const r1 = fakeRes(); await G.start(fakeReq({}), r1);
  const state = (/fs_gst=([^;]+)/.exec(r1.cookies.join(';')) || [])[1]; assert.ok(state, 'start gave a state cookie');
  CLAIMS = { aud: CLIENT, iss: 'https://accounts.google.com', exp: Math.floor(Date.now() / 1000) + 600, sub, email, email_verified: true };
  const r2 = fakeRes(); await G.callback(fakeReq({ query: { state, code: 'standin-code' }, headers: { 'user-agent': 'google-reconfirm-test', cookie: 'fs_gst=' + state } }), r2); return r2;
}
const rnd = () => crypto.randomBytes(4).toString('hex');
async function mkUser(tag, opt) {
  const email = `nt-g${tag}-${rnd()}@example.com`; const u = await auth.createAccount(fakeReq({ headers: { cookie: '' } }), { email, passHash: '$2a$10$' + 'x'.repeat(53), first: 'Google', last: 'Check', country: 'United States', ph: { iso: 'US', phone: '+12025550' + String(100 + Math.floor(Math.random() * 800)) } });
  await db.q("UPDATE users SET verified=false, settings = settings || $2::jsonb WHERE id=$1", [u.id, JSON.stringify(opt.settings || {})]);
  await db.q("INSERT INTO payout_methods(user_id,rail,label) VALUES($1,'usdc','USDC · 0xab…cd')", [u.id]);
  return db.one('SELECT * FROM users WHERE id=$1', [u.id]);
}
const audits = (tid) => db.all('SELECT action, meta FROM audit WHERE target=$1 ORDER BY id', [tid]);
let invitesBefore = null;
test.before(async () => { invitesBefore = await db.one("SELECT v FROM kv WHERE k='store.team.invites'"); });
test.after(async () => { if (invitesBefore) await db.q("UPDATE kv SET v=$1 WHERE k='store.team.invites'", [JSON.stringify(invitesBefore.v)]); else await db.q("DELETE FROM kv WHERE k='store.team.invites'"); await new Promise((ok) => setTimeout(ok, 300)); await db.pool.end(); });

test('A: reconfirm account, same address: confirmed, not reclaimed, no staff role', async () => {
  const u = await mkUser('a', { settings: { reconfirm: new Date().toISOString() } });
  // a Team invite waiting for this address must not turn into a role here
  const inv = ((invitesBefore && invitesBefore.v) || []).concat([{ email: u.email, role: 'finance', by: 1, byName: 'Test Admin', at: new Date().toISOString() }]);
  await db.q("INSERT INTO kv(k,v) VALUES('store.team.invites',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify(inv)]);
  const r = await googleSignIn(u.email, 'g-a-' + rnd());
  assert.equal(r.to, '/app', 'signed in to the dashboard');
  const after = await db.one('SELECT * FROM users WHERE id=$1', [u.id]);
  assert.equal(after.verified, true); assert.equal(after.settings.reconfirm, undefined, 'marker cleared');
  assert.equal(after.pass_hash, u.pass_hash, 'password kept (no reclaim)'); assert.notEqual(after.settings.noPassword, true);
  assert.equal(after.role, 'trader', 'no staff role from the invite');
  assert.equal((await db.one('SELECT count(*)::int n FROM payout_methods WHERE user_id=$1', [u.id])).n, 1, 'payout method kept');
  const a = await audits(u.tid);
  assert.ok(a.some((x) => x.action === 'auth.email.confirm' && x.meta.via === 'google'), 'auth.email.confirm logged');
  assert.ok(!a.some((x) => x.action === 'user.google_reclaim' || x.action === 'user.staff_role'), 'no reclaim or staff role rows');
  assert.ok(a.some((x) => x.action === 'auth.login'), 'sign-in logged');
});

test('B: reconfirm account found by its Google link with another address: still unconfirmed', async () => {
  const sub = 'g-b-' + rnd(); const u = await mkUser('b', { settings: { reconfirm: new Date().toISOString(), googleSub: sub } });
  const r = await googleSignIn('old-address-' + rnd() + '@example.com', sub);
  assert.equal(r.to, '/app');
  const after = await db.one('SELECT * FROM users WHERE id=$1', [u.id]);
  assert.equal(after.verified, false, 'the new address is not confirmed by another address'); assert.ok(after.settings.reconfirm, 'marker kept');
  assert.equal(after.pass_hash, u.pass_hash);
  const a = await audits(u.tid); assert.ok(!a.some((x) => ['auth.email.confirm', 'user.google_reclaim'].includes(x.action)));
});

test('C: a never-confirmed sign-up is still reclaimed', async () => {
  const u = await mkUser('c', {});
  const r = await googleSignIn(u.email, 'g-c-' + rnd());
  assert.equal(r.to, '/app');
  const after = await db.one('SELECT * FROM users WHERE id=$1', [u.id]);
  assert.equal(after.verified, true); assert.notEqual(after.pass_hash, u.pass_hash, 'password replaced by the reclaim');
  assert.ok((await audits(u.tid)).some((x) => x.action === 'user.google_reclaim'));
  assert.ok(calls.every((x) => x === 'https://oauth2.googleapis.com/token'), 'only the stand-in token endpoint was called');
});
