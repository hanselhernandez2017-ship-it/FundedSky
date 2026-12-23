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
    await put('packs.config', saved); await put('settings.flags', flags); await PK.config(true); L.clear();
  });
  await put('settings.flags', Object.assign({}, flags, { packs: true }));
  await put('packs.config', PK.normalize(null)); await PK.config(true);
  const get = () => L.packsData();
  const pack = (d, id) => d.packs.find((p) => p.id === id);
  const names = (d, id) => pack(d, id).drops.flat().map((c) => c.name);

  let d = await get();
  assert.equal(pack(d, 'jet').sub, 'Better Rare and Epic odds'); assert.equal(pack(d, 'jet').offerSub, 'Three cards, better Rare and Epic odds');
  assert.equal(d.cards.length, 22); assert.equal(d.ladder[0].min, 125);
  // the home page's lines and the Packs description name what the packs hold, in section order
  assert.deepEqual(d.perks.long, ['checkout discounts', 'add-on perks', 'comeback passes', 'payout perks', 'split upgrades', 'collectible status cards']);
  assert.deepEqual(d.perks.short, ['discounts', 'add-on perks', 'comeback passes', 'payout perks', 'split upgrades', 'status cards']);
  // the search description is short (owner, Dec 23 2026) and grouped from the same sections: discounts, payout perks, status cards
  assert.equal(L.packsDesc(d), 'Free card packs with qualifying orders: checkout discounts, payout perks and collectible status cards.'); assert.ok(L.packsDesc(d).length <= L.DESC_MAX);
  { const only = (kinds) => Object.assign({}, d, { cards: d.cards.filter((c) => kinds.includes(c.kind)) });
    assert.equal(L.packsDesc(only(['Second Chance'])), 'Free card packs with qualifying orders: checkout discounts.', 'a Second Chance card alone counts as a checkout discount');
    assert.equal(L.packsDesc(only(['Split', 'Status'])), 'Free card packs with qualifying orders: payout perks and collectible status cards.');
    assert.equal(L.packsDesc(only(['Add-On', 'Payout'])), 'Free card packs with qualifying orders: checkout discounts and payout perks.');
    assert.equal(L.packsDesc(Object.assign(only(['Status', 'Discount']), { kinds: Object.fromEntries(Object.entries(d.kinds).sort((x, y) => (x[0] === 'Status' ? -1 : y[0] === 'Status' ? 1 : 0))) })), 'Free card packs with qualifying orders: collectible status cards and checkout discounts.', 'in the page order of the sections');
    assert.equal(L.packsDesc(Object.assign(only(['Discount']), { ladder: [] })), 'Card packs with checkout discounts.', 'no free packs from orders: no "Free"');
    const every = Object.assign({}, d, { cards: Object.keys(d.kinds).map((k) => ({ kind: k })) }); assert.ok(L.packsDesc(every).length <= L.DESC_MAX, L.packsDesc(every)); }
  // a card left in an old section says the same phrase once
  { const c = clone(await PK.config(true)); c.cards.find((x) => x.id === 'c5').kind = 'Checkout'; c.cards.find((x) => x.id === 'upriority').kind = 'Funded';
    await PK.saveConfig(c, null); const y = await get();
    assert.equal(y.perks.long.filter((w) => w === 'checkout discounts').length, 1); assert.equal(y.perks.long.filter((w) => w === 'payout perks').length, 1);
    await put('packs.config', PK.normalize(null)); await PK.config(true); L.clear(); }

  // the sections of "Where Each Card Works": their order and each card's section come from the config
  const sections = (x) => Object.entries(x.kinds).sort((a, b) => a[1].order - b[1].order).map(([k, y]) => [y.title, x.cards.filter((c) => c.kind === k).length]).filter(([, n]) => n);
  assert.deepEqual(sections(d), [['Evaluation Discounts', 6], ['Add-On Perks', 5], ['Second Chance', 1], ['Payout Perks', 2], ['Split Upgrades', 2], ['Status Items', 6]]);
  { const c = clone(await PK.config(true)); c.kinds.Split.order = 1; c.kinds.Discount.order = 5; c.kinds.Split.title = 'Bigger Splits'; c.cards.find((x) => x.id === 'upriority').kind = 'Split';
    await PK.saveConfig(c, null); const y = await get();
    assert.deepEqual(Object.keys(y.kinds).slice(0, 6), ['Split', 'Add-On', 'Second Chance', 'Payout', 'Discount', 'Status']);
    assert.deepEqual(sections(y).slice(0, 4), [['Bigger Splits', 3], ['Add-On Perks', 5], ['Second Chance', 1], ['Payout Perks', 1]]);
    const no = clone(c); no.cards[0].kind = 'Nonsense'; await assert.rejects(PK.saveConfig(no, null), /section from the list/);
    const o = clone(c); o.kinds.Split.order = 0; await assert.rejects(PK.saveConfig(o, null), /place on the page/);
    await put('packs.config', PK.normalize(null)); await PK.config(true); L.clear(); }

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
  assert.match(L.packsDesc(d), /^Free card packs with qualifying orders: checkout discounts, payout perks and collectible status cards\.$/);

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

test('one-time section split: old defaults move, staff changes are kept and listed, a second run does nothing', { skip: !DB_OK }, async (t) => {
  const saved = await kv('packs.config'); const claim = await kv(PK.KINDS_MIGR);
  const auditFrom = (await db.one('SELECT COALESCE(max(id),0)::int n FROM audit')).n;
  t.after(async () => { await db.q("DELETE FROM audit WHERE id > $1 AND action IN ('packs.kinds','packs.config')", [auditFrom]); await put('packs.config', saved); await put(PK.KINDS_MIGR, claim); await PK.config(true); L.clear(); await db.end(); });
  // a config as it was saved before the split
  const v = clone(PK.normalize(null));
  const oldKind = (c) => (['Discount', 'Add-On', 'Second Chance'].includes(c.kind) ? 'Checkout' : ['Payout', 'Split'].includes(c.kind) ? 'Funded' : c.kind);
  v.cards.forEach((c) => { c.kind = oldKind(c); });
  v.cards.find((c) => c.id === 'r15').kind = 'Any Account';
  v.cards.push({ id: 'x9', r: 'Common', kind: 'Checkout', name: 'Staff Card', on: 'checkout', fx: { t: 'coupon', pct: 9, maxOff: 90 }, active: true });
  v.kinds = { Checkout: { title: 'Savings', text: 'Ours.' }, Funded: { title: 'Funded Perks', text: v.kinds.Funded.text }, Status: { title: 'Trophies', text: v.kinds.Status.text } };
  await put('packs.config', v); await db.q('DELETE FROM kv WHERE k=$1', [PK.KINDS_MIGR]);
  const both = await Promise.all([PK.migrateKinds(), PK.migrateKinds()]); assert.equal(both.filter(Boolean).length, 1);
  const r = both.find(Boolean);
  assert.equal(r.result, 'partial'); assert.equal(r.moved.length, 15);
  assert.deepEqual(r.kept.map((x) => x.id).sort(), ['r15', 'x9']);
  assert.deepEqual(r.keptSections.map((x) => x.kind).sort(), ['Checkout', 'Status']);
  assert.deepEqual(r.added, ['Discount', 'Add-On', 'Second Chance', 'Payout', 'Split', 'Evaluation', 'Any Account', 'New Account']);
  const cfg = await PK.config(true); const kind = (id) => cfg.cards.find((c) => c.id === id).kind;
  assert.deepEqual(['c5', 'caddon15', 'rcomeback', 'upriority', 'l100', 'r15', 'x9', 's_back'].map(kind), ['Discount', 'Add-On', 'Second Chance', 'Payout', 'Split', 'Any Account', 'Checkout', 'Status']);
  assert.equal(cfg.kinds.Status.title, 'Trophies'); assert.equal(cfg.kinds.Checkout.title, 'Savings');
  // only the place is saved where the wording is the built-in one, so a later wording change still reaches it
  const raw = (await kv('packs.config')).kinds;
  assert.deepEqual(raw.Discount, { order: 1 }); assert.deepEqual(raw.Funded, { order: 8 }); assert.deepEqual(raw.Status, { order: 6, title: 'Trophies' });
  await PK.saveConfig(clone(cfg), null);
  const again = (await kv('packs.config')).kinds; assert.deepEqual(again.Discount, { order: 1 }); assert.deepEqual(again.Checkout, { order: 7, title: 'Savings', text: 'Ours.' });
  assert.equal((await db.one("SELECT count(*)::int n FROM audit WHERE id > $1 AND action='packs.kinds'", [auditFrom])).n, 1);
  assert.equal(await PK.migrateKinds(), null);
});
