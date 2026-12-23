#!/usr/bin/env node
// The public pack data (server/landing.js packsData, what the home page and /packs show) follows Back Office › Packs: a save shows at
// once, and only cards a pack can drop now are listed (switched on, in a pool people can get, under the monthly limit).
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/landing_packs.test.js
//
// Needs a local database (localhost, named fs or fs_<lane>; never production or Railway) and skips without one. It puts back
// kv packs.config and settings.flags and removes what it made.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

const db = require('../../server/db');
const PK = require('../../server/packs');
const L = require('../../server/landing');
const clone = (x) => JSON.parse(JSON.stringify(x));
const kv = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v;
const put = async (k, v) => (v === undefined ? db.q('DELETE FROM kv WHERE k=$1', [k]) : db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [k, JSON.stringify(v)]));

test('public pack data follows the Back Office settings', { skip: !DB_OK }, async (t) => {
  const saved = await kv('packs.config'); const flags = await kv('settings.flags');
  let uid = null;
  const auditFrom = (await db.one('SELECT COALESCE(max(id),0)::int n FROM audit')).n;
  t.after(async () => {
    if (uid) { await db.q('DELETE FROM user_cards WHERE user_id=$1', [uid]); await db.q('DELETE FROM users WHERE id=$1', [uid]); }
    await db.q("DELETE FROM audit WHERE id > $1 AND action='packs.config'", [auditFrom]);
    await put('packs.config', saved); await put('settings.flags', flags); await PK.config(true); L.clear(); await db.end();
  });
  await put('settings.flags', Object.assign({}, flags, { packs: true }));
  await put('packs.config', PK.normalize(null)); await PK.config(true);
  const get = () => L.packsData();
  const pack = (d, id) => d.packs.find((p) => p.id === id);
  const names = (d, id) => pack(d, id).drops.flat().map((c) => c.name);

  let d = await get();
  assert.equal(pack(d, 'jet').sub, 'Better Rare and Epic odds'); assert.equal(pack(d, 'jet').offerSub, 'Three cards, better Rare and Epic odds');
  assert.equal(d.cards.length, 22); assert.equal(d.ladder[0].min, 125);

  // the same save the Back Office makes
  const cfg = clone(await PK.config(true));
  const jet = cfg.packs.find((p) => p.id === 'jet'); jet.tag = 'New tag.'; jet.sub = 'New line'; jet.short = 'Swinger'; jet.odds = [40, 37, 18, 4, 0.9, 0.1];
  cfg.cards.find((c) => c.id === 'c5').name = 'Renamed Card';
  cfg.cards.find((c) => c.id === 'upriority').active = false;
  cfg.ladder.tiers[0].min = 140;
  cfg.kinds.Funded.title = 'Funded Extras';
  await PK.saveConfig(cfg, null);
  d = await get();
  assert.deepEqual([pack(d, 'jet').tag, pack(d, 'jet').sub, pack(d, 'jet').short], ['New tag.', 'New line', 'Swinger']);
  assert.deepEqual(pack(d, 'jet').odds, [40, 37, 18, 4, 0.9, 0.1]);
  assert.ok(names(d, 'jet').includes('Renamed Card')); assert.ok(!names(d, 'jet').includes('Priority Payout'), 'a card switched off is not listed');
  assert.equal(d.cards.length, 21); assert.equal(d.ladder[0].min, 140); assert.equal(d.kinds.Funded.title, 'Funded Extras');
  assert.ok(!names(d, 'orbit').includes('Renamed Card'), 'a rarity with no odds drops nothing');
  assert.match(L.packsDesc(d), /^Free card packs with qualifying orders/);

  // a card for shop packs only is listed only while the shop is on
  cfg.cards.find((c) => c.id === 'u10').src = ['shop'];
  await PK.saveConfig(cfg, null);
  assert.ok(!names(await get(), 'jet').includes('Extra 10% Off'));
  cfg.rules.shop = true;
  await PK.saveConfig(cfg, null);
  d = await get();
  assert.equal(pack(d, 'jet').drops[1].find((c) => c.name === 'Extra 10% Off').only, 'bought packs only');
  assert.equal(pack(d, 'jet').drops[3].find((c) => c.id === 'esplit').only, 'free packs only');

  // a card that met its monthly limit is not listed
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last) VALUES('QALP1','qa-landing-packs@fundedsky.test','x','Qa','Packs') RETURNING id"); uid = u.id;
  const month = (await db.one("SELECT count(*)::int n FROM user_cards WHERE card='l100' AND status<>'revoked' AND created_at >= (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')")).n;
  cfg.cards.find((c) => c.id === 'l100').monthCap = month + 1;
  await PK.saveConfig(cfg, null);
  assert.ok((await get()).cards.some((c) => c.id === 'l100'));
  await db.q("INSERT INTO user_cards(user_id,card,rarity,data) VALUES($1,'l100','Legendary','{}')", [uid]);
  assert.ok(!(await get()).cards.some((c) => c.id === 'l100'));

  // checkout rewards off: no free-pack steps; packs switched off: nothing at all
  cfg.ladder.on = false;
  await PK.saveConfig(cfg, null);
  assert.deepEqual((await get()).ladder, []);
  await PK.setEnabled(false, null);
  assert.equal(await get(), null);
  await db.q("DELETE FROM audit WHERE id > $1 AND action='packs.off'", [auditFrom]);

  // $ patterns typed in the back office reach the page as typed (a replacement string would expand them and break the script)
  await PK.setEnabled(true, null);
  await db.q("DELETE FROM audit WHERE id > $1 AND action='packs.on'", [auditFrom]);
  const odd = "Win $' more $& $$ $` $1";
  cfg.ladder.on = true; cfg.packs[0].sub = odd; cfg.kinds.Checkout.text = odd;
  await PK.saveConfig(cfg, null); L.clear();
  let html = null;
  const res = { locals: {}, setHeader() {}, type() { return this; }, send(x) { html = x; } };
  await L.page({ headers: {} }, res, async () => ({ plans: [], rules: {} }), null, 'packs.html');
  const line = html.split('\n').find((x) => x.includes('window.__LP={'));
  const lp = JSON.parse(line.slice(line.indexOf('window.__LP=') + 12, line.indexOf(';(function(){var t=')));
  assert.equal(lp.packs.packs[0].sub, odd); assert.equal(lp.packs.kinds.Checkout.text, odd);
  assert.ok(!html.includes('/*__LP_DATA__*/'));

  // text that is too long is refused with its reason
  const bad = clone(cfg); bad.packs[0].sub = 'x'.repeat(61);
  await assert.rejects(PK.saveConfig(bad, null), /line under the cover/);
});
