#!/usr/bin/env node
// Packs launch lineup (owner, Dec 23 2026; server/packs_launch.js): the 22 launch cards, earned and shop pools, monthly and per-person
// caps, status cards and equipping, sets, trade-up and its refund lineage, Comeback Pass, Priority Payout, the value caps on payout
// cards, the credits shop switch, account origin for stats, and the one-time update of the saved config (kv migr.packslaunch.v1).
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/packs_launch.test.js
//
// The pure part always runs. The database part needs a local database (localhost, named fs or fs_<lane>; never production or
// Railway) and skips without one. It puts back kv packs.config, migr.packslaunch.v1 and settings.flags and removes what it made.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

const PK = require('../../server/packs');
const LA = require('../../server/packs_launch');
const R = require('../../server/rules');
const C = require('../../server/catalog');
const cat = C.DEFAULT_CATALOG;
const PRE = require('../../server/packs-prelaunch.json');
const clone = (x) => JSON.parse(JSON.stringify(x));
const LINEUP = {
  Common: ['Extra 5% Off', '10% Off a Starter Evaluation', '15% Off Add-Ons', 'Card Back'],
  Uncommon: ['Extra 10% Off', '15% Off a Classic Evaluation', '30% Off Add-Ons', 'Priority Payout', 'Profile Badge'],
  Rare: ['Extra 15% Off', '20% Off a Pro Evaluation', 'Free Fee Back Add-On', 'Comeback Pass', 'Leaderboard Frame'],
  Epic: ['Split Boost', 'Free 90% Split Add-On', 'Fast Track First Payout', 'Animated Card Back'],
  Legendary: ['90% Split', 'Free Add-On Pair', 'Discord Role'],
  Mythic: ['Founding Trader']
};
const ODDS = { takeoff: [62, 30, 6.5, 1.2, 0.28, 0.02], climb: [52, 35, 10.5, 2, 0.45, 0.05], jet: [43, 37, 15, 4, 0.9, 0.1], strato: [0, 63, 30, 5.5, 1.3, 0.2], orbit: [0, 0, 87, 10, 2.6, 0.4] };
const MONEY = ['esplit', 'efast', 'l100', 'mcash', 'efree90', 'lpair', 'rfeeback'];

// ---------- pure ----------
test('launch lineup: 22 cards by rarity, status cards cost nothing, payout cards earned only, $500 card held, launch odds and minimums', () => {
  const cfg = PK.withCatalog(PK.normalize(null), cat);
  for (const [r, names] of Object.entries(LINEUP)) assert.deepEqual(cfg.cards.filter((c) => c.active && c.r === r).map((c) => c.name), names, r);
  const act = cfg.cards.filter((c) => c.active); assert.equal(act.length, 22);
  act.forEach((c) => { assert.ok(c.name.split(' ').every((w) => /^[A-Z0-9$%+−]/.test(w) || ['a', 'an', 'of', 'off', 'on', 'the'].includes(w)), 'Title Case: ' + c.name); assert.equal(c.set, c.id === 's_found' ? '' : 'launch', c.id); });
  assert.equal(act.filter((c) => c.set === 'launch').length, 21, 'Launch Season: the 21 cards below Mythic');
  const st = act.filter((c) => c.fx.t === 'status'); assert.equal(st.length, 6); st.forEach((c) => { assert.equal(c.cost, 0); assert.equal(c.on, 'status'); assert.ok(LA.SLOTS.includes(c.fx.slot)); });
  assert.deepEqual(st.map((c) => c.fx.slot).sort(), ['badge', 'cardBack', 'cardBack', 'foil', 'frame', 'role']);
  MONEY.forEach((id) => assert.deepEqual(cfg.cards.find((c) => c.id === id).src, ['earned'], id));
  assert.equal(cfg.cards.find((c) => c.id === 'mcash').active, false);
  assert.deepEqual(Object.fromEntries(['esplit', 'l100', 'efast'].map((id) => [id, cfg.cards.find((c) => c.id === id).valueCap])), { esplit: 100, l100: 200, efast: 75 });
  cfg.packs.forEach((p) => { assert.deepEqual(p.odds, ODDS[p.id], p.id); assert.ok(Math.abs(p.odds.reduce((a, b) => a + b, 0) - 100) < 1e-9); });
  assert.deepEqual(cfg.ladder.tiers.map((t) => [t.n, t.min]), [[2, 125], [3, 150], [4, 275], [5, 500]]);
  assert.equal(cfg.rules.shop, false); assert.deepEqual(cfg.tradeUp, { on: true, n: 5, top: 'Epic' }); assert.deepEqual(cfg.comeback, { perPerson: 1, perDays: 30, kyc: true });
  assert.equal(PK.numbering(cfg).of, 22);
});

test('normalize and checks: a saved payout card never joins the shop pool; launch fields come from the built-in card; bad values are refused', () => {
  const c = PK.normalize({ cards: [{ id: 'esplit', r: 'Epic', name: 'Split Boost', on: 'funded', fx: { t: 'split', add: 5 }, src: ['earned', 'shop'] }, { id: 'c5', r: 'Common', name: 'Extra 5% Off', on: 'checkout', fx: { t: 'coupon', pct: 5, maxOff: 50 } }] });
  assert.deepEqual(c.cards.find((x) => x.id === 'esplit').src, ['earned']); assert.equal(c.cards.find((x) => x.id === 'esplit').valueCap, 100);
  assert.deepEqual(c.cards.find((x) => x.id === 'c5').src, ['earned', 'shop']);
  const before = PK.normalize(null); const chk = (v) => () => PK.checkInput(v, before);
  assert.throws(chk({ cards: [{ id: 'esplit', name: 'Split Boost', fx: { t: 'split', add: 5 }, src: ['shop'] }] }), /only be in earned packs/);
  assert.throws(chk({ cards: [{ id: 'c5', name: 'X', fx: { t: 'coupon', pct: 5, maxOff: 50 }, monthCap: -1 }] }), /monthly limit/);
  assert.throws(chk({ cards: [{ id: 'c5', name: 'X', fx: { t: 'coupon', pct: 5, maxOff: 50 }, personCap: 1.5 }] }), /per person/);
  assert.throws(chk({ cards: [{ id: 'efast', name: 'FT', on: 'funded', fx: { t: 'fastTrack', days: 2, bestDay: 50 }, valueCap: 20 }] }), /\$50 minimum payout/);
  assert.throws(chk({ cards: [{ id: 's_badge', name: 'B', on: 'status', fx: { t: 'status', slot: 'hat' } }] }), /slot/);
  assert.throws(chk({ cards: [{ id: 'rcomeback', name: 'CB', on: 'failed', fx: { t: 'comeback', pct: 60, days: 7 } }] }), /1% to 50%/);
  assert.throws(chk({ cards: [{ id: 'upriority', name: 'P', on: 'checkout', fx: { t: 'priority', hours: 24 } }] }), /funded account/);
  assert.throws(chk({ tradeUp: { n: 1 } }), /2 to 10/); assert.throws(chk({ tradeUp: { top: 'Mythic' } }), /Uncommon, Rare or Epic/);
  assert.throws(chk({ comeback: { perPerson: 0 } }), /1 to 10/);
});

test('draws: the shop pool never gives a card that changes payouts; a capped card falls to another of its rarity, then the rarity below', () => {
  const cfg = PK.withCatalog(PK.normalize(null), cat);
  for (let i = 0; i < 3000; i++) { const p = cfg.packs[i % 5]; const cd = PK.drawOne(cfg, p.odds, { src: 'shop' }); assert.ok(!MONEY.includes(cd.id), 'shop drew ' + cd.id); }
  const epic = new Set(); for (let i = 0; i < 400; i++) epic.add(PK.drawOne(cfg, [0, 0, 0, 100, 0, 0], { src: 'shop' }).id);
  assert.deepEqual([...epic].sort(), ['s_anim']);
  const ep2 = new Set(); for (let i = 0; i < 600; i++) ep2.add(PK.drawOne(cfg, [0, 0, 0, 100, 0, 0], { src: 'earned' }).id);
  assert.deepEqual([...ep2].sort(), ['efast', 'efree90', 'esplit', 's_anim']);
  const leg = new Set(); for (let i = 0; i < 300; i++) leg.add(PK.drawOne(cfg, [0, 0, 0, 0, 100, 0], { src: 'earned', blocked: new Set(['l100']) }).id);
  assert.deepEqual([...leg].sort(), ['lpair', 's_role']);
  const down = PK.drawOne(cfg, [0, 0, 0, 0, 100, 0], { src: 'earned', blocked: new Set(['l100', 'lpair', 's_role']) }); assert.equal(down.r, 'Epic', 'every Legendary capped: the next rarity down');
  assert.throws(() => PK.drawOne(cfg, [0, 0, 0, 0, 100, 0], { src: 'earned', blocked: new Set(['l100', 'lpair', 's_role']), exact: true }), /No Legendary card/);
  const st = { capped: new Map([['l100', { id: 'l100', monthCap: 2, personCap: 1 }]]), month: { l100: 1 }, person: {} };
  assert.equal(LA.blocked(st).size, 0); LA.took(st, 'l100'); assert.deepEqual([...LA.blocked(st)], ['l100']);
});

test('value caps in the quote: a split card stops at its dollar limit; Fast Track pays at most its limit when only its eased rules allow the payout', () => {
  const F = C.FUTURES_CATALOG; const plan = F.plans.find((p) => p.kind !== 'funded').id;
  const a = { id: 'X1', kind: 'funded', plan, size: 50000, phase: 'active', start_bal: 50000, balance: 53000, cycle_profit_start: 50000, cycle_win_days: 5, cycle_best: 500, payout_count: 1, addons: [], perks: {} };
  const base = R.payoutQuote(F, a, {}); assert.ok(base.ok); assert.equal(base.splitCap, undefined);
  const full = R.payoutQuote(F, Object.assign({}, a, { perks: { splitAdd: 5, splitCap: { cap: 100, used: 0 } } }), {});
  assert.equal(full.max, base.max, 'plenty left: no change'); assert.equal(full.splitCap.base, base.split); assert.equal(full.splitCap.card, base.split + 5);
  const near = R.payoutQuote(F, Object.assign({}, a, { perks: { splitAdd: 5, splitCap: { cap: 100, used: 90, name: 'Split Boost' } } }), {});
  const gmax = near.splitCap.gmax; assert.equal(near.max, Math.floor(gmax * base.split / 100 + 10)); assert.equal(near.limitBy, 'card'); assert.match(near.cardLimit, /\$10 of its \$100 left/);
  // the payout made at that max: the normal split on the gross, plus what is left of the card, never more gross than the quote
  const sg = LA.splitGross(near.max, near); assert.ok(sg.gross <= gmax + 1e-9); assert.ok(sg.extra <= 10 && sg.extra > 9.9, String(sg.extra)); assert.ok(Math.abs(sg.gross * base.split / 100 + sg.extra - near.max) < 0.01);
  const small = LA.splitGross(100, near); assert.equal(small.split, near.split); assert.ok(small.extra > 0 && small.extra < 10);
  assert.deepEqual(LA.splitGross(100, base), { gross: Math.floor(100 * 10000 / base.split + 1e-7) / 100, split: base.split, extra: 0 });
  assert.equal(R.payoutQuote(F, Object.assign({}, a, { perks: { splitAdd: 5, splitCap: { cap: 100, used: 100, done: 'x' } } }), {}).splitCap, undefined, 'a used-up card is quoted as nothing');
  // Fast Track (perps): stub the perps quote so it passes only on the eased first-payout days
  const PQ = require('../../server/trade/payquote'); const keep = PQ.quoteFor;
  PQ.quoteFor = (r) => ({ ok: r.firstDays <= 2, reasons: r.firstDays <= 2 ? [] : ['3 profitable days'], checks: [], max: 900, split: r.split, payoutMin: 50, number: 1 });
  try {
    const pa = { id: 'X2', kind: 'funded', plan: 'classic', size: 50000, phase: 'active', start_bal: 50000, balance: 51000, payout_count: 0, addons: [], perks: { fastTrack: { days: 2, bestDay: 50, cap: 75 } } };
    const q = R.payoutQuote(cat, pa, {}); assert.ok(q.ok); assert.equal(q.max, 75); assert.equal(q.fastTrackCap.plainOk, false);
    const nocap = R.payoutQuote(cat, Object.assign({}, pa, { perks: { fastTrack: { days: 2, bestDay: 50 } } }), {}); assert.equal(nocap.max, 900, 'a card used before the limits keeps its terms');
    PQ.quoteFor = (r) => ({ ok: true, reasons: [], checks: [], max: 900, split: r.split, payoutMin: 50, number: 1 });
    assert.equal(R.payoutQuote(cat, pa, {}).max, 900, 'the normal rules allow it: the limit changes nothing');
  } finally { PQ.quoteFor = keep; }
});

test('cost report: each pack against its price, shop never above earned, checkout steps against their minimum order', () => {
  const r = LA.costReport(PK.normalize(null)); assert.equal(r.packs.length, 5);
  r.packs.forEach((p) => { assert.ok(p.shop > 0 && p.shop <= p.earned, p.id); assert.ok(p.shopPct > 0 && p.shopPct < 60, p.id + ' ' + p.shopPct); });
  r.ladder.forEach((t) => { assert.ok(t.min > 0); assert.ok(t.pct > 0 && t.pct < 15, `step ${t.n}: ${t.pct}% of $${t.min}`); });
});

// ---------- database ----------
let db, core; const USERS = []; const FSIDS = []; let kvBack = []; let auditFrom = 0;
if (DB_OK) {
  test.before(async () => {
    db = require('../../server/db'); core = require('../../server/core');
    await db.q(require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'server', 'schema.sql'), 'utf8'));
    kvBack = await db.all("SELECT k, v FROM kv WHERE k IN ('packs.config', $1, $2, 'settings.flags')", [LA.LAUNCH_MIGR, LA.WORDS_MIGR]);
    auditFrom = Number((await db.one('SELECT coalesce(max(id),0) AS m FROM audit')).m);
    await db.q("INSERT INTO kv(k,v) VALUES('settings.flags', '{\"packs\": true}') ON CONFLICT (k) DO UPDATE SET v = kv.v || '{\"packs\": true}'");
    await putCfg(PK.normalize(null));
  });
  test.after(async () => {
    await db.q('DELETE FROM audit WHERE id > $1 AND (target = ANY($2) OR actor_id = ANY($3) OR action LIKE $4 OR action LIKE $5)', [auditFrom, FSIDS, USERS, 'packs.%', 'card.%']);
    await db.q('DELETE FROM payouts WHERE user_id = ANY($1)', [USERS]);
    await db.q('DELETE FROM user_cards WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM user_packs WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM coupons WHERE user_id = ANY($1)', [USERS]);
    await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]);
    await db.q('UPDATE accounts SET parent_id=NULL WHERE id = ANY($1)', [FSIDS]);
    await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]); await db.q('DELETE FROM orders WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
    await db.q("DELETE FROM kv WHERE k IN ('packs.config', $1, $2, 'settings.flags')", [LA.LAUNCH_MIGR, LA.WORDS_MIGR]);
    for (const r of kvBack) await db.q('INSERT INTO kv(k,v) VALUES($1,$2)', [r.k, JSON.stringify(r.v)]);
    await db.end();
  });
}
async function putCfg(v) { await db.q("INSERT INTO kv(k,v) VALUES('packs.config',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify(v)]); return PK.config(true); }
async function mkUser(o = {}) {
  const tag = crypto.randomBytes(5).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified,status,kyc,kyc_status) VALUES($1,$2,'x','Launch','Test','trader',true,'active',$3,$4) RETURNING *",
    ['T-LA' + tag, 'launch-' + tag + '@qa.fundedsky.test', JSON.stringify(o.kyc || {}), o.kycStatus || 'none']);
  USERS.push(u.id); return u;
}
const kycOf = (name) => ({ name, dob: '1990-01-' + String(1 + (crypto.randomInt(0, 27))).padStart(2, '0'), country: 'US', idType: 'passport', idLast4: String(crypto.randomInt(1000, 9999)) });
async function order(uid, o = {}) {
  return db.one("INSERT INTO orders(code,user_id,kind,items,subtotal,discount,total,status,meta,promo) VALUES($1,$2,'evaluation',$3,$4,$5,$6,'paid',$7,$8) RETURNING *",
    ['FS-ORD-QLA' + crypto.randomBytes(3).toString('hex'), uid, JSON.stringify(o.items || [{ plan: 'classic', size: 50000, qty: 1 }]), o.subtotal != null ? o.subtotal : 399, o.discount || 0, o.total != null ? o.total : 399, JSON.stringify(o.meta || {}), o.promo || null]);
}
async function acct(uid, o = {}) {
  const id = 'FS-QLA' + crypto.randomBytes(4).toString('hex').toUpperCase();
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,platform,order_id,parent_id,comp,steps,payout_count,perks,breached_at) VALUES($1,$2,$3,$4,$5,$6,50000,50000,50000,47000,'FundedSky Trade',$7,$8,$9,$10,$11,$12,$13)",
    [id, uid, o.plan || 'classic', o.size || 50000, o.kind || 'funded', o.phase || 'active', o.order || null, o.parent || null, o.comp || null, JSON.stringify(o.steps || {}), o.payouts || 0, JSON.stringify(o.perks || {}), o.breachedAt || null]);
  FSIDS.push(id); return id;
}
const card = async (uid, id, o = {}) => { const d = PK.normalize(null).cards.find((x) => x.id === id); return (await db.one("INSERT INTO user_cards(user_id,card,rarity,data,status,revealed_at,pack_id,src) VALUES($1,$2,$3,$4,'ready',now(),$5,$6) RETURNING id", [uid, d.id, d.r, JSON.stringify(d), o.pack || null, o.src || null])).id; };
const row = async (id) => db.one('SELECT * FROM user_cards WHERE id=$1', [id]);
// failed 30 hours ago: past the 24-hour pause, inside the 7-day window
const failed = async (uid, o = {}) => acct(uid, Object.assign({ kind: 'evaluation', phase: 'breached', breachedAt: new Date(Date.now() - 30 * 36e5) }, o));

T2('shop switch: credits and shop packs are refused and hidden while off; checkout reward packs keep working', async () => {
  const u = await mkUser(); await putCfg(PK.normalize(null));
  const d = await PK.traderData(u.id); assert.equal(d.shop, false); assert.deepEqual(d.bundles, []); assert.ok(d.packs.every((p) => p.buy === false));
  assert.equal((await PK.publicCredits()).bundles.length, 0);
  await assert.rejects(PK.buy(u, 'takeoff'), (e) => e.status === 403 && /can't be bought with credits/.test(e.message));
  await assert.rejects(PK.createCreditsOrder(u, { bundle: 0 }), (e) => e.status === 403 && /Credits can't be bought/.test(e.message));
  const o = await order(u.id, { items: [{ plan: 'classic', size: 5000, qty: 2 }], total: 130 });
  const g = await db.tx((c) => PK.grantForOrder(c, o)); assert.equal(g.label, 'Scalper Pack');
  const on = PK.normalize(null); on.rules.shop = true; await putCfg(on);
  await assert.rejects(PK.buy(u, 'takeoff'), (e) => e.status === 402, 'switched on: past the switch, refused only for credits');
  assert.ok((await PK.traderData(u.id)).bundles.length > 0);
  await putCfg(PK.normalize(null));
});

T2('pack opening: shop packs draw the shop pool; monthly and per-person caps move the draw to another card', async () => {
  const u = await mkUser(); const other = await mkUser();
  const cfg0 = PK.normalize(null); const month = Number((await db.one("SELECT count(*)::int n FROM user_cards WHERE card='l100' AND status<>'revoked' AND created_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'")).n);
  cfg0.cards.find((c) => c.id === 'l100').monthCap = month + 1; cfg0.cards.find((c) => c.id === 'lpair').personCap = 1; await putCfg(cfg0);
  await card(other.id, 'l100');
  await card(u.id, 'lpair');
  const mk = async (uid, source, odds) => (await db.one("INSERT INTO user_packs(user_id,pack,name,odds,source) VALUES($1,'orbit','Mastermind Pack',$2,$3) RETURNING id", [uid, JSON.stringify(odds), source])).id;
  const got = []; for (let i = 0; i < 8; i++) { const p = await mk(u.id, 'grant', [0, 0, 0, 0, 100, 0]); await PK.openOwned(u, p); got.push(...(await db.all('SELECT card, src FROM user_cards WHERE pack_id=$1', [p]))); }
  assert.ok(got.every((x) => x.card === 's_role' && x.src === 'earned'), JSON.stringify([...new Set(got.map((x) => x.card))]));
  const shop = []; for (let i = 0; i < 6; i++) { const p = await mk(u.id, 'bought', [0, 0, 0, 100, 0, 0]); await PK.openOwned(u, p); shop.push(...(await db.all('SELECT card, src FROM user_cards WHERE pack_id=$1', [p]))); }
  assert.ok(shop.every((x) => ['efree90', 's_anim'].includes(x.card) && x.src === 'shop'), JSON.stringify(shop));
  // another person is not held back by this one's limit
  const seen = new Set(); for (let i = 0; i < 6; i++) { const p = await mk(other.id, 'grant', [0, 0, 0, 0, 100, 0]); await PK.openOwned(other, p); (await db.all('SELECT card FROM user_cards WHERE pack_id=$1', [p])).forEach((x) => seen.add(x.card)); }
  assert.ok(seen.has('lpair') && !seen.has('l100'));
  await putCfg(PK.normalize(null));
});

T2('status cards: never used, equipped one per slot, shown as flair; a set badge comes from the collection and its first completion is noted once', async () => {
  const u = await mkUser(); const admin = { id: null, role: 'admin' };
  await PK.grant(admin, u.id, { type: 'card', card: 's_badge', reason: 'qa' }); await PK.grant(admin, u.id, { type: 'card', card: 's_frame', reason: 'qa' });
  await assert.rejects(PK.grant(admin, u.id, { type: 'card', card: 'mcash', reason: 'qa' }), /switched off/);
  const ids = (await db.all("SELECT id, card FROM user_cards WHERE user_id=$1 ORDER BY id", [u.id])); const b = ids.find((x) => x.card === 's_badge').id;
  await assert.rejects(PK.useCard(u, b, {}), /status item/); assert.equal((await row(b)).status, 'ready');
  await LA.equip(u, b, true); await LA.equip(u, ids.find((x) => x.card === 's_frame').id, true);
  const st = await LA.statusOf(u.id, await PK.config()); assert.equal(st.equipped.badge.uid, b); assert.equal(st.equipped.frame.id, 's_frame');
  const fl = (await LA.flairOf([u.id]))[u.id]; assert.equal(fl.badge.name, 'Profile Badge'); assert.equal(fl.frame.name, 'Leaderboard Frame');
  // leaderboards show what the item is, never its card row id
  const pf = require('../../server/comps').pubFlair(fl); assert.deepEqual(Object.keys(pf.badge).sort(), ['anim', 'id', 'name', 'r', 'style']); assert.equal(pf.badge.uid, undefined); assert.equal(pf.frame.id, 's_frame');
  await LA.equip(u, b, false); assert.equal((await LA.statusOf(u.id, await PK.config())).equipped.badge, undefined);
  const plain = await card(u.id, 'c5'); await assert.rejects(LA.equip(u, plain, true), /Only status items/);
  // the Discord role card is an entitlement only
  await PK.grant(admin, u.id, { type: 'card', card: 's_role', reason: 'qa' }); assert.deepEqual((await LA.statusOf(u.id, await PK.config())).entitlements, ['discord:launch']);
  // the set: every active launch card collected (used and traded-in count, revoked does not)
  const cfg = await PK.config(); const have = new Set((await db.all('SELECT card FROM user_cards WHERE user_id=$1', [u.id])).map((r) => r.card));
  for (const c of cfg.cards.filter((x) => x.active && x.set === 'launch' && !have.has(x.id))) await card(u.id, c.id);
  await db.q("UPDATE user_cards SET status='used' WHERE id=$1", [plain]);
  let s = (await LA.setProgress(u.id, cfg))[0]; assert.equal(s.complete, true); assert.equal(s.owned, 21); assert.ok(!s.cards.some((x) => x.id === 's_found'), 'the Founding Trader card is outside the set');
  await db.tx((c) => LA.setCheck(c, u.id, cfg)); await db.tx((c) => LA.setCheck(c, u.id, cfg));
  assert.equal((await db.one("SELECT count(*)::int n FROM points_log WHERE user_id=$1 AND ref='set:launch'", [u.id])).n, 1);
  assert.equal((await LA.statusOf(u.id, cfg)).badges[0].name, 'Launch Season Collector');
  await db.q("UPDATE user_cards SET status='revoked' WHERE user_id=$1 AND card='rwide'", [u.id]);
  s = (await LA.setProgress(u.id, cfg))[0]; assert.equal(s.complete, false); assert.equal((await LA.statusOf(u.id, cfg)).badges.length, 0);
});

T2('trade-up: 5 of one rarity for 1 of the next, up to Epic; status, mixed, used and Epic cards refused; spare copies picked first', async () => {
  const u = await mkUser();
  // one copy of each card is kept: these five are spares (two more c5 and csprint, one caddon15, beyond the copies kept)
  for (const id of ['c5', 'csprint', 'caddon15']) await card(u.id, id);
  const five = []; for (let i = 0; i < 5; i++) five.push(await card(u.id, ['c5', 'csprint', 'caddon15', 'c5', 'csprint'][i]));
  const only = await mkUser(); const singles = []; for (const id of ['c5', 'csprint', 'caddon15', 'c5', 'csprint']) singles.push(await card(only.id, id));
  await assert.rejects(LA.tradeUp(only, { cards: singles }), /spare copies only/);
  await assert.rejects(LA.tradeUp(u, { cards: five.slice(0, 4) }), /Pick 5 different cards/);
  const sb = await card(u.id, 's_back'); await assert.rejects(LA.tradeUp(u, { cards: five.slice(0, 4).concat([sb]) }), /status item/);
  const un = await card(u.id, 'u10'); await assert.rejects(LA.tradeUp(u, { cards: five.slice(0, 4).concat([un]) }), /one rarity/);
  const epics = []; for (let i = 0; i < 6; i++) epics.push(await card(u.id, 'efree90')); await assert.rejects(LA.tradeUp(u, { cards: epics.slice(0, 5) }), /up to Epic/);
  const r = await LA.tradeUp(u, { cards: five }); assert.equal(r.card.r, 'Uncommon');
  const made = await row(r.card.uid); assert.equal(made.origin, 'tradeup'); assert.deepEqual(made.from_cards.slice().sort((a, b) => a - b), five.slice().sort((a, b) => a - b)); assert.equal(made.src, 'earned');
  for (const id of five) { const x = await row(id); assert.equal(x.status, 'traded'); assert.equal(x.traded_to, made.id); }
  await assert.rejects(LA.tradeUp(u, { cards: five }), /already used/);
  // a card from a shop pack keeps the result in the shop pool
  const bp = (await db.one("INSERT INTO user_packs(user_id,pack,name,odds,source,status) VALUES($1,'takeoff','Scalper Pack','[100,0,0,0,0,0]','bought','opened') RETURNING id", [u.id])).id;
  await card(u.id, 'u10'); await card(u.id, 'uclassic');
  const mix = [await card(u.id, 'u10', { pack: bp })]; for (let i = 0; i < 4; i++) mix.push(await card(u.id, 'uclassic'));
  const r2 = await LA.tradeUp(u, { cards: mix }); assert.equal((await row(r2.card.uid)).src, 'shop'); assert.ok(!MONEY.includes(r2.card.id));
  // { rarity }: spare copies first (the newest copy of each card is kept); too few spares is refused with the count
  const v = await mkUser(); const ids = []; for (const id of ['r15', 'r15', 'r15', 'rwide', 'rwide', 'rwide', 'rfeeback']) ids.push(await card(v.id, id));
  await assert.rejects(LA.tradeUp(v, { rarity: 'Rare' }), /You have 4 spare Rare cards/);
  ids.push(await card(v.id, 'rwide')); const r3 = await LA.tradeUp(v, { rarity: 'Rare' }); assert.equal(r3.card.r, 'Epic');
  assert.deepEqual(r3.traded.slice().sort((a, b) => a - b), [ids[0], ids[1], ids[3], ids[4], ids[5]]);
  const d = await PK.traderData(v.id); assert.equal(d.cards.find((c) => c.id === 'rwide').found, true); assert.equal(d.cards.find((c) => c.id === 'rwide').have, 1); assert.equal(d.cards.find((c) => c.id === 'r15').spare, 0);
});

T2('refunds follow trade-up lineage: the result goes back, the other cards traded in return; a used result is flagged for staff', async () => {
  const u = await mkUser();
  const setup = async () => {
    const o = await order(u.id, { items: [{ plan: 'classic', size: 5000, qty: 2 }], total: 130 });
    const p = (await db.one("INSERT INTO user_packs(user_id,pack,name,odds,source,order_id,status,opened_at) VALUES($1,'takeoff','Scalper Pack','[100,0,0,0,0,0]','checkout',$2,'opened',now()) RETURNING id", [u.id, o.id])).id;
    await db.q('UPDATE orders SET meta = meta || $2 WHERE id=$1', [o.id, JSON.stringify({ packsGranted: { packs: [p], credits: 0, label: 'Scalper Pack' } })]);
    for (const id of ['c5', 'csprint', 'caddon15']) await card(u.id, id);
    const A = []; for (let i = 0; i < 3; i++) A.push(await card(u.id, 'c5', { pack: p })); const B = [await card(u.id, 'csprint'), await card(u.id, 'caddon15')];
    const r = await LA.tradeUp(u, { cards: A.concat(B) }); return { o: await db.one('SELECT * FROM orders WHERE id=$1', [o.id]), A, B, R: r.card.uid };
  };
  const s1 = await setup(); const out = await PK.onRefund(s1.o);
  assert.equal((await row(s1.R)).status, 'revoked'); for (const id of s1.A) assert.equal((await row(id)).status, 'revoked');
  for (const id of s1.B) { const x = await row(id); assert.equal(x.status, 'ready'); assert.equal(x.traded_to, null); }
  assert.ok(out.cards >= 2, JSON.stringify(out));
  // the result was used on something that can't be undone: nothing comes back, staff see it on the order
  const s2 = await setup(); await db.q("UPDATE user_cards SET status='used', used_on='FS-SOMEWHERE', used_at=now(), coupon=NULL, data = data || '{\"on\":\"funded\"}' WHERE id=$1", [s2.R]);
  // the refund preview warns staff about it first (payments.refundPreview, needConfirm)
  // three cards of the order went into one trade-up: its result is warned about once, and flagged once
  const pv = await require('../../server/payments').refundPreview(s2.o.code); assert.equal(pv.needConfirm, true); assert.equal((pv.usedCards || []).filter((x) => /from a trade-up/.test(x.card)).length, 1, JSON.stringify(pv.usedCards));
  assert.equal((await db.tx(async (c) => LA.tradedEnds(c, await c.all('SELECT * FROM user_cards WHERE id = ANY($1)', [s2.A])))).length, 1);
  const out2 = await PK.onRefund(s2.o); assert.ok(out2.flags >= 1, JSON.stringify(out2));
  for (const id of s2.B) assert.equal((await row(id)).status, 'traded');
  const fl = (await db.one('SELECT meta FROM orders WHERE id=$1', [s2.o.id])).meta.refundFlags; assert.equal(fl.items.filter((x) => /already used/.test(x.what)).length, 1, JSON.stringify(fl.items));
});

T2('Comeback Pass: from a failed paid evaluation within 7 days, verified identity, once per person in 30 days; 50% at checkout within the floor', async () => {
  const k = kycOf('Casey Comeback'); const u = await mkUser({ kyc: k, kycStatus: 'verified' });
  const o = await order(u.id); const ev = await failed(u.id, { order: o.id });
  const cb = await card(u.id, 'rcomeback');
  // the use sheet words the effect from these: the card's % and days, the account's failure time
  const td = await PK.traderData(u.id); const ta = td.accts.find((x) => x.id === ev); assert.ok(ta && ta.t.includes('failed') && ta.failedAt, JSON.stringify(ta));
  const oc = td.own.find((x) => x.uid === cb); assert.deepEqual([oc.pct, oc.days], [50, 7]);
  const res = await PK.useCard(u, cb, { account: ev }); assert.match(res.code, /^FS-BACK-/); assert.match(res.msg, /50% off a new \$50K Classic 1-Step evaluation/);
  const cp = await db.one('SELECT * FROM coupons WHERE code=$1', [res.code]); assert.equal(cp.kind, 'comeback'); assert.deepEqual([cp.meta.plan, cp.meta.size, cp.meta.from], ['classic', 50000, ev]);
  assert.ok(Math.abs(new Date(cp.expires_at) - (Date.now() - 30 * 36e5 + 7 * 864e5)) < 120e3, 'valid until 7 days after the failure');
  // checkout: one Classic $50K at 50%, never below its floor, applied automatically; another plan or size is not touched
  const pc = await core.priceCart([{ plan: 'classic', size: 50000, qty: 1 }], { userId: u.id }); const line = pc.lines.find((l) => l.kind === 'coupon');
  const s = core.sizeDef(await core.catalog(), 'classic', 50000); assert.ok(line && -line.amount > 0); assert.ok(pc.total >= Number(s.floor || 0)); assert.ok(-line.amount <= Math.ceil(core.priceOf(s) / 2));
  await assert.rejects(core.priceCart([{ plan: 'sprint', size: 50000, qty: 1 }], { userId: u.id, coupon: res.code }), /for a new \$50K Classic 1-Step evaluation/);
  // fulfilment marks the account bought with it (stats count it apart)
  const o2 = await order(u.id, { meta: { coupon: res.code }, total: 200, discount: 199 }); const made = await acct(u.id, { kind: 'evaluation', order: o2.id });
  await db.tx((c) => LA.onFulfil(c, o2, [made])); assert.equal((await db.one('SELECT perks FROM accounts WHERE id=$1', [made])).perks.comeback.from, ev);
  // limits: once per person in 30 days, also across a second sign-up with the same identity
  const ev2 = await failed(u.id, { order: (await order(u.id)).id }); const cb2 = await card(u.id, 'rcomeback');
  await assert.rejects(PK.useCard(u, cb2, { account: ev2 }), /one Comeback Pass every 30 days/); assert.equal((await row(cb2)).status, 'ready');
  const twin = await mkUser({ kyc: Object.assign({}, k), kycStatus: 'verified' }); const tev = await failed(twin.id, { order: (await order(twin.id)).id });
  await assert.rejects(PK.useCard(twin, await card(twin.id, 'rcomeback'), { account: tev }), /every 30 days/);
  // which failed evaluations can give one
  const v = await mkUser({ kyc: kycOf('Vera Rules'), kycStatus: 'verified' }); const vc = async () => card(v.id, 'rcomeback');
  await assert.rejects(PK.useCard(v, await vc(), { account: await failed(v.id, { order: (await order(v.id, { total: 0 })).id }) }), /not bought on a paid order/);
  await assert.rejects(PK.useCard(v, await vc(), { account: await failed(v.id) }), /not bought on a paid order/, 'a staff grant has no order');
  await assert.rejects(PK.useCard(v, await vc(), { account: await failed(v.id, { order: (await order(v.id)).id, perks: { fromCard: 'Free $25K Evaluation' } }) }), /was not bought/, 'a free evaluation card');
  await assert.rejects(PK.useCard(v, await vc(), { account: await failed(v.id, { order: (await order(v.id)).id, perks: { free: true } }) }), /was not bought/);
  await assert.rejects(PK.useCard(v, await vc(), { account: await failed(v.id, { order: (await order(v.id, { meta: { chargeback: true } })).id }) }), /payment dispute/);
  // in a paid order, the one account a free-account code paid for (the first of its size), and the one a Comeback code paid for even
  // when fulfilment did not mark it, can't give one; the other accounts of that order can
  const fz = 'QAFREE' + crypto.randomBytes(3).toString('hex').toUpperCase(); await db.q("INSERT INTO coupons(code,user_id,pct,label,kind,source,size,used) VALUES($1,$2,0,'QA free','free_eval','reward',25000,true)", [fz, v.id]);
  const fo = await order(v.id, { items: [{ plan: 'classic', size: 25000, qty: 1 }, { plan: 'classic', size: 50000, qty: 1 }], subtotal: 598, discount: 199, total: 399, meta: { coupon: fz } });
  const fFree = await failed(v.id, { size: 25000, order: fo.id }); const fPaid = await failed(v.id, { order: fo.id });
  await assert.rejects(PK.useCard(v, await vc(), { account: fFree }), /free with a reward code/);
  const cz = 'FS-BACK-QA' + crypto.randomBytes(2).toString('hex').toUpperCase(); await db.q("INSERT INTO coupons(code,user_id,pct,label,kind,source,used,meta) VALUES($1,$2,50,'QA back','comeback','card',true,$3)", [cz, (await mkUser()).id, JSON.stringify({ plan: 'classic', size: 50000, from: 'X' })]);
  await assert.rejects(PK.useCard(v, await vc(), { account: await failed(v.id, { order: (await order(v.id, { discount: 199, total: 200, meta: { coupon: cz } })).id }) }), /bought with a Comeback Pass/);
  // any paid evaluation counts (owner, Dec 23 2026): a promo code, a sale or bundle discount, a discount card on the order
  for (const o of [{ discount: 40, total: 359, promo: 'QASALE' }, { subtotal: 299, total: 299 }, { discount: 60, total: 339, meta: { coupon: 'QA-CARD' } }]) {
    const w = await mkUser({ kyc: kycOf('Dana Deal'), kycStatus: 'verified' }); const wev = await failed(w.id, { order: (await order(w.id, o)).id });
    const wr = await PK.useCard(w, await card(w.id, 'rcomeback'), { account: wev }); assert.match(wr.code, /^FS-BACK-/, JSON.stringify(o));
    assert.equal((await db.one('SELECT pct FROM coupons WHERE code=$1', [wr.code])).pct, 50);
  }
  { const w = await mkUser({ kyc: kycOf('Paul Paid'), kycStatus: 'verified' }); await db.q('UPDATE orders SET user_id=$1 WHERE id=$2', [w.id, fo.id]); await db.q('UPDATE accounts SET user_id=$1 WHERE id=$2', [w.id, fPaid]);
    assert.match((await PK.useCard(w, await card(w.id, 'rcomeback'), { account: fPaid })).code, /^FS-BACK-/, 'the paid account of an order with a free-account code'); }
  await assert.rejects(PK.useCard(v, await vc(), { account: await failed(v.id, { order: (await order(v.id)).id, breachedAt: new Date(Date.now() - 8 * 864e5) }) }), /within 7 days/);
  await assert.rejects(PK.useCard(v, await vc(), { account: await failed(v.id, { order: (await order(v.id)).id, perks: { comeback: { from: 'X' } } }) }), /bought with a Comeback Pass/);
  await assert.rejects(PK.useCard(v, await vc(), { account: await failed(v.id, { order: (await order(v.id)).id, comp: 'C-QA' }) }), /competition/);
  await assert.rejects(PK.useCard(v, await vc(), { account: await acct(v.id, { kind: 'evaluation', order: (await order(v.id)).id }) }), /failed/);
  // a 24-hour pause after the fail, and never while the trader is under review (Compliance hold, paused account)
  await assert.rejects(PK.useCard(v, await vc(), { account: await failed(v.id, { order: (await order(v.id)).id, breachedAt: new Date(Date.now() - 5 * 36e5) }) }), /from 24 hours after/);
  const hv = await failed(v.id, { order: (await order(v.id)).id }); await db.q(`UPDATE accounts SET sim = jsonb_build_object('paused', true) WHERE id=$1`, [hv]);
  await assert.rejects(PK.useCard(v, await vc(), { account: hv }), /being reviewed/);
  const holds = await db.one("SELECT v FROM kv WHERE k='store.compliance.holds'"); await db.q("INSERT INTO kv(k,v) VALUES('store.compliance.holds',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify([v.id])]);
  try { await assert.rejects(PK.useCard(v, await vc(), { account: await failed(v.id, { order: (await order(v.id)).id }) }), /being reviewed/); }
  finally { if (holds) await db.q("UPDATE kv SET v=$1 WHERE k='store.compliance.holds'", [JSON.stringify(holds.v)]); else await db.q("DELETE FROM kv WHERE k='store.compliance.holds'"); }
  const nk = await mkUser(); await assert.rejects(PK.useCard(nk, await card(nk.id, 'rcomeback'), { account: await failed(nk.id, { order: (await order(nk.id)).id }) }), (e) => e.status === 403 && /Verify your identity/.test(e.message));
  // a 2-Step failure: the code names the 2-Step route; the root's order counts
  const root = await acct(v.id, { kind: 'evaluation', phase: 'passed', plan: 'classic2', order: (await order(v.id)).id });
  const p2 = await failed(v.id, { plan: 'classic2', parent: root, steps: { root } });
  const r2 = await PK.useCard(v, await vc(), { account: p2 }).catch((e) => e);
  if (r2 instanceof Error) assert.match(r2.message, /not on sale/, 'only when 2-Step is not on sale locally'); else assert.equal((await db.one('SELECT meta FROM coupons WHERE code=$1', [r2.code])).meta.plan, 'classic2');
});

T2('Priority Payout: never on a first payout; marks an open payout or the next request with a review target; comes back when that payout is cancelled', async () => {
  const u = await mkUser(); const o = await order(u.id); const ev = await acct(u.id, { kind: 'evaluation', phase: 'passed', order: o.id });
  const first = await acct(u.id, { parent: ev }); const pr = await card(u.id, 'upriority');
  await assert.rejects(PK.useCard(u, pr, { account: first }), /from the second payout on/); assert.equal((await row(pr)).status, 'ready');
  const fu = await acct(u.id, { parent: ev, payouts: 1 });
  const res = await PK.useCard(u, pr, { account: fu }); assert.match(res.msg, /next payout you request .* 24-hour review target/);
  let a = await db.one('SELECT * FROM accounts WHERE id=$1', [fu]); assert.equal(a.perks.priority.hours, 24);
  const po = await db.one("INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,status) VALUES($1,$2,$3,2,100,80,80,'requested') RETURNING *", ['PO-QLA' + crypto.randomBytes(3).toString('hex'), fu, u.id]);
  assert.equal(await db.tx((c) => LA.onPayoutRequest(c, a, po, 1)), null, 'never a first payout');
  const hit = await db.tx((c) => LA.onPayoutRequest(c, a, po, 2)); assert.equal(hit.hours, 24);
  const p = await db.one('SELECT * FROM payouts WHERE id=$1', [po.id]); assert.ok(Math.abs(new Date(p.priority_due) - Date.now() - 24 * 36e5) < 120e3); assert.equal(p.perks.priority.card, 'upriority');
  a = await db.one('SELECT * FROM accounts WHERE id=$1', [fu]); assert.equal(a.perks.priority, undefined);
  await db.tx((c) => LA.onPayoutClosed(c, p)); assert.equal((await db.one('SELECT perks FROM accounts WHERE id=$1', [fu])).perks.priority.back, p.code);
  // used while a payout waits: that payout gets the target now
  const fu2 = await acct(u.id, { parent: ev, payouts: 1 });
  const open = await db.one("INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,status) VALUES($1,$2,$3,2,100,80,80,'requested') RETURNING id", ['PO-QLA' + crypto.randomBytes(3).toString('hex'), fu2, u.id]);
  assert.match((await PK.useCard(u, await card(u.id, 'upriority'), { account: fu2 })).msg, /has a 24-hour review target now/);
  assert.ok((await db.one('SELECT priority_due FROM payouts WHERE id=$1', [open.id])).priority_due);
  await assert.rejects(PK.useCard(u, await card(u.id, 'upriority'), { account: fu2 }), /already has priority/);
});

T2('value caps: a split card carries its limit onto the account; paid payouts count toward it; at the limit the normal split is back', async () => {
  const u = await mkUser(); const o = await order(u.id); const ev = await acct(u.id, { kind: 'evaluation', phase: 'passed', order: o.id }); const fu = await acct(u.id, { parent: ev });
  const res = await PK.useCard(u, await card(u.id, 'esplit'), { account: fu }); assert.match(res.msg, /stops once it has added \$100/);
  let a = await db.one('SELECT * FROM accounts WHERE id=$1', [fu]); assert.equal(a.perks.splitAdd, 5); assert.deepEqual([a.perks.splitCap.cap, a.perks.splitCap.used, a.perks.splitCap.card], [100, 0, 'esplit']);
  await assert.rejects(PK.useCard(u, await card(u.id, 'l100'), { account: fu }), /already has a split card/);
  const pay = (extra) => ({ code: 'PO-QLA' + crypto.randomBytes(2).toString('hex'), perks: { split: { card: 'esplit', extra } } });
  assert.deepEqual(await db.tx((c) => LA.onPayoutPaid(c, a, pay(60))), { used: 60, done: false });
  a = await db.one('SELECT * FROM accounts WHERE id=$1', [fu]); assert.equal(a.perks.splitAdd, 5);
  assert.deepEqual(await db.tx((c) => LA.onPayoutPaid(c, a, pay(40))), { used: 100, done: true });
  a = await db.one('SELECT * FROM accounts WHERE id=$1', [fu]); assert.equal(a.perks.splitAdd, undefined); assert.ok(a.perks.splitCap.done);
  assert.equal(R.rulesFor(await core.catalog(), a).split, R.rulesFor(await core.catalog(), Object.assign({}, a, { perks: {} })).split);
  assert.ok(await db.one("SELECT 1 FROM notifications WHERE user_id=$1 AND title LIKE '%used up%'", [u.id]));
  // used up: another split card can go on
  assert.match((await PK.useCard(u, await card(u.id, 'l100'), { account: fu })).msg, /added \$200/);
  // Fast Track carries its limit
  const fu2 = await acct(u.id, { parent: ev }); assert.match((await PK.useCard(u, await card(u.id, 'efast'), { account: fu2 })).msg, /can be up to \$75/);
  assert.equal((await db.one('SELECT perks FROM accounts WHERE id=$1', [fu2])).perks.fastTrack.cap, 75);
});

T2('stats: free and Comeback accounts are counted apart from paid ones, through their whole line', async () => {
  const u = await mkUser(); const paid = await acct(u.id, { kind: 'evaluation', order: (await order(u.id)).id });
  const cbe = await acct(u.id, { kind: 'evaluation', order: (await order(u.id, { total: 200, discount: 199 })).id, perks: { comeback: { from: 'X' } } });
  const cbf = await acct(u.id, { parent: cbe }); const free = await acct(u.id, { kind: 'evaluation', order: (await order(u.id, { total: 0 })).id }); const staff = await acct(u.id, { kind: 'evaluation' });
  const rows = await db.all(`SELECT a.id, ${LA.ORIGIN} org FROM accounts a ${LA.ORIGIN_JOIN} WHERE a.id = ANY($1)`, [[paid, cbe, cbf, free, staff]]); const by = Object.fromEntries(rows.map((r) => [r.id, r.org]));
  assert.deepEqual([by[paid], by[cbe], by[cbf], by[free], by[staff]], ['paid', 'comeback', 'comeback', 'free', 'free']);
  const st = await LA.originStats(30); assert.deepEqual(st.map((x) => x.origin), ['paid', 'free', 'comeback']);
  const ad = await PK.adminData(); assert.ok(ad.costs.packs.length === 5 && Array.isArray(ad.origins) && Array.isArray(ad.caps));
});

T2('launch migration: built-in values move to the launch lineup, staff edits kept and listed, $500 card held, shop off, minimums raised; runs once', async () => {
  const preCfg = () => { const v = clone(PK.normalize(null)); v.cards = PK.DEF.cards.filter((c) => !c.active && !PRE.cards.some((x) => x.id === c.id)).concat(clone(PRE.cards)); v.packs.forEach((p) => { const q = PRE.packs.find((x) => x.id === p.id); p.odds = q.odds.slice(); p.tag = q.tag; p.ver = 2; }); v.ladder = clone(PRE.ladder); v.rules = Object.assign({}, v.rules); delete v.rules.shop; return v; };
  const v = preCfg(); v.cards.find((c) => c.id === 'c5').name = 'Staff 5% Off'; v.packs.find((p) => p.id === 'orbit').odds = [0, 0, 80, 15, 4, 1];
  const sb = v.cards.find((c) => c.id === 'esplit'); sb.name = 'Staff Split Boost'; sb.desc = '5% more profit split on one funded account, for good, up to 90%.'; sb.uses = 'Permanent';
  v.cards.push({ id: 'x9', r: 'Common', kind: 'Checkout', big: '9%', name: 'Staff 9%', desc: '', uses: '1 use', on: 'checkout', fx: { t: 'coupon', pct: 9, maxOff: 90 }, active: true, cost: 1 });
  await db.q('DELETE FROM kv WHERE k=$1', [LA.LAUNCH_MIGR]); await putCfg(v);
  const both = await Promise.all([LA.migrate(), LA.migrate()]); assert.equal(both.filter(Boolean).length, 1); const r = both.find(Boolean);
  assert.equal(r.result, 'partial'); assert.deepEqual(r.kept.map((k) => k.id).sort(), ['c5', 'esplit', 'x9']);
  assert.deepEqual(r.added.sort(), ['rcomeback', 's_anim', 's_back', 's_badge', 's_found', 's_frame', 's_role', 'upriority'].sort());
  assert.equal(r.replaced.length, 12);
  const ks = (await db.one("SELECT v FROM kv WHERE k='packs.config'")).v.cards.find((c) => c.id === 'esplit');
  assert.equal(ks.name, 'Staff Split Boost'); assert.doesNotMatch(ks.desc, /for good/); assert.match(ks.desc, /\$100 to your payouts/); assert.equal(ks.uses, 'Up to $100'); assert.deepEqual(r.held, { id: 'mcash', name: '$500 Balance Card', wasActive: true });
  assert.deepEqual(r.odds.map((x) => x.id).sort(), ['climb', 'jet', 'strato', 'takeoff']); assert.deepEqual(r.oddsKept.map((x) => x.id), ['orbit']);
  assert.equal(r.ladder.result, 'replaced'); assert.deepEqual(r.shop, { was: false });
  const saved = (await db.one("SELECT v FROM kv WHERE k='packs.config'")).v;
  assert.equal(saved.cards.find((c) => c.id === 'mcash').active, false); assert.equal(saved.cards.find((c) => c.id === 'c5').name, 'Staff 5% Off'); assert.equal(saved.rules.shop, false);
  assert.deepEqual(saved.packs.find((p) => p.id === 'takeoff').odds, ODDS.takeoff); assert.equal(saved.packs.find((p) => p.id === 'takeoff').ver, 3); assert.equal(saved.packs.find((p) => p.id === 'orbit').ver, 2);
  assert.deepEqual(saved.ladder.tiers.map((t) => t.min), [125, 150, 275, 500]);
  const cfg = await PK.config(true); assert.equal(cfg.cards.filter((c) => c.active).length, 23, '22 launch cards + the staff card'); assert.deepEqual(cfg.cards.find((c) => c.id === 'c5').src, ['earned', 'shop']);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='packs.launch' AND id > $1", [auditFrom]));
  assert.equal(await LA.migrate(), null, 'second run does nothing');
  // staff-edited reward steps are kept; only minimums lower than the launch ones are raised, never lowered
  const w = preCfg(); w.ladder.tiers = [{ n: 2, packs: ['takeoff'], credits: 0, min: 200 }, { n: 3, packs: ['climb'], credits: 0 }];
  await db.q('DELETE FROM kv WHERE k=$1', [LA.LAUNCH_MIGR]); await putCfg(w); const r2 = await LA.migrate();
  assert.equal(r2.ladder.result, 'kept, minimums raised'); assert.deepEqual(r2.ladder.raised, [{ n: 3, from: 0, to: 150 }]);
  assert.deepEqual((await db.one("SELECT v FROM kv WHERE k='packs.config'")).v.ladder.tiers.map((t) => [t.n, t.min]), [[2, 200], [3, 150]]);
  // already on the launch lineup: nothing to change
  await db.q('DELETE FROM kv WHERE k=$1', [LA.LAUNCH_MIGR]); await putCfg(PK.normalize(null)); assert.equal((await LA.migrate()).result, 'unchanged');
  await db.q("DELETE FROM kv WHERE k IN ('packs.config', $1)", [LA.LAUNCH_MIGR]); assert.equal((await LA.migrate()).result, 'none');
  await putCfg(PK.normalize(null));
});

T2('Comeback words: the old built-in "full price" text of the card and its section takes the new words once; staff text is kept and listed', async () => {
  const d = PK.DEF.cards.find((c) => c.id === 'rcomeback'); assert.doesNotMatch(d.desc, /full price/i); assert.doesNotMatch(PK.DEF.kinds['Second Chance'].text, /full price/i);
  assert.ok(d.desc.length <= 200);
  const old = () => { const v = clone(PK.normalize(null)); v.cards.find((c) => c.id === 'rcomeback').desc = LA.OLD_WORDS.card; v.kinds = { 'Second Chance': { order: 3, text: LA.OLD_WORDS.kind } }; return v; };
  const shown = async () => { const cfg = await PK.config(true); return [cfg.cards.find((c) => c.id === 'rcomeback').desc, cfg.kinds['Second Chance'].text]; };
  await db.q('DELETE FROM kv WHERE k=$1', [LA.WORDS_MIGR]); await putCfg(old());
  assert.deepEqual(await shown(), [LA.OLD_WORDS.card, LA.OLD_WORDS.kind], 'saved text is what shows before the update');
  const both = await Promise.all([LA.migrateWords(), LA.migrateWords()]); assert.equal(both.filter(Boolean).length, 1); const r = both.find(Boolean);
  assert.equal(r.result, 'replaced'); assert.deepEqual(r.replaced, ['card', 'section']);
  assert.deepEqual(await shown(), [d.desc, PK.DEF.kinds['Second Chance'].text]);
  const sv = (await db.one("SELECT v FROM kv WHERE k='packs.config'")).v; assert.equal(sv.kinds['Second Chance'].text, undefined, 'the built-in section text is not saved'); assert.equal(sv.kinds['Second Chance'].order, 3);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action='packs.comeback' AND id > $1", [auditFrom]));
  assert.equal(await LA.migrateWords(), null, 'second run does nothing');
  // staff text is kept and listed
  const s = old(); s.cards.find((c) => c.id === 'rcomeback').desc = 'Staff words for the pass.'; s.kinds['Second Chance'].text = 'Staff section words.';
  await db.q('DELETE FROM kv WHERE k=$1', [LA.WORDS_MIGR]); await putCfg(s); const r2 = await LA.migrateWords();
  assert.equal(r2.result, 'partial'); assert.deepEqual(r2.kept.map((k) => k.what), ['card', 'section']); assert.deepEqual(await shown(), ['Staff words for the pass.', 'Staff section words.']);
  // already on the new words, and no saved config
  await db.q('DELETE FROM kv WHERE k=$1', [LA.WORDS_MIGR]); await putCfg(PK.normalize(null)); assert.equal((await LA.migrateWords()).result, 'unchanged');
  await db.q("DELETE FROM kv WHERE k IN ('packs.config', $1)", [LA.WORDS_MIGR]); assert.equal((await LA.migrateWords()).result, 'none');
  await putCfg(PK.normalize(null));
});

T2('saving cards unchanged keeps their effects; an effect that is not a known one is refused', async () => {
  await putCfg(PK.normalize(null));
  const before = clone(await PK.config(true)); const fxOf = (cfg, id) => cfg.cards.find((c) => c.id === id).fx;
  const saved = await PK.saveConfig(clone(before), null);
  assert.deepEqual(fxOf(saved, 'rcomeback'), { t: 'comeback', pct: 50, days: 7 }); assert.deepEqual(fxOf(saved, 'upriority'), { t: 'priority', hours: 24 });
  for (const c of before.cards) assert.deepEqual(fxOf(saved, c.id), c.fx, c.id);
  // sent without the effect: it is kept, not replaced by a default
  const bare = clone(before); bare.cards.forEach((c) => { delete c.fx; });
  for (const c of before.cards) assert.deepEqual(fxOf(await PK.config(true), c.id), c.fx, c.id);
  const kept = await PK.saveConfig(bare, null); for (const c of before.cards) assert.deepEqual(fxOf(kept, c.id), c.fx, c.id);
  const change = (id, fx) => { const v = clone(before); v.cards.find((c) => c.id === id).fx = fx; return PK.saveConfig(v, null); };
  await assert.rejects(change('rcomeback', { t: 'mystery' }), /not an effect/);
  await assert.rejects(change('rcomeback', { t: 'comeback', pct: 50, days: 7, maxOff: 10 }), /not an effect/);
  await assert.rejects(change('upriority', { t: 'priority' }), /review target/);
  assert.deepEqual(fxOf(await PK.config(true), 'upriority'), { t: 'priority', hours: 24 });
});

T2('a card off only because its plan left sale turns on again when the plan returns, even after a save', async () => {
  await putCfg(PK.normalize(null));
  const catalog = clone(await core.catalog()); const off = clone(catalog); off.plans.find((p) => p.id === 'sprint').forSale = false;
  const real = core.catalog;
  try {
    core.catalog = async () => off;
    const gone = (await PK.config(true)).cards.find((c) => c.id === 'csprint'); assert.equal(gone.active, false); assert.equal(gone.offSale, true);
    await PK.saveConfig(clone(await PK.config(true)), null);
    assert.equal((await db.one("SELECT v FROM kv WHERE k='packs.config'")).v.cards.find((c) => c.id === 'csprint').active, true);
    assert.equal((await PK.config(true)).cards.find((c) => c.id === 'csprint').active, false);
    core.catalog = async () => catalog;
    const back = (await PK.config(true)).cards.find((c) => c.id === 'csprint'); assert.equal(back.active, true); assert.ok(!back.offSale);
    // one staff switched off stays off
    const v = clone(await PK.config(true)); v.cards.find((c) => c.id === 'csprint').active = false; await PK.saveConfig(v, null);
    core.catalog = async () => off; await PK.saveConfig(clone(await PK.config(true)), null);
    core.catalog = async () => catalog; assert.equal((await PK.config(true)).cards.find((c) => c.id === 'csprint').active, false);
  } finally { core.catalog = real; await putCfg(PK.normalize(null)); }
});
