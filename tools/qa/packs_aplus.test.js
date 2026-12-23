#!/usr/bin/env node
// Pack lineup A+ (owner, Dec 2026; docs/plans/pack-lineup-options.html): checkout cards for one plan or for the add-ons, free add-on
// cards, a dollar cap on every % card, the best card for THIS cart picked automatically (core.priceCart cardTake), Fast Track First
// Payout (rules.perked, cleared when the first payout is paid), payout cards on funded accounts from a paid order only (never
// competition or prize accounts), and the one-time config update (packs.migrateAplus).
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test --test-concurrency=1 tools/qa/packs_aplus.test.js
//
// The pure part always runs. The database part needs a local database (localhost, named fs or fs_<lane>; never production or
// Railway) and skips without one. It puts kv packs.config, migr.packsaplus.v1 and settings.flags back and removes what it made.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
const T2 = DB_OK ? test : test.skip;

const PK = require('../../server/packs');
const R = require('../../server/rules');
const C = require('../../server/catalog');
const cat = C.DEFAULT_CATALOG;
const clone = (x) => JSON.parse(JSON.stringify(x));
const RETIRED = ['cday', 'crs', 'cnews', 'ucons', 'uidle', 'rreset', 'rcons', 'e25', 'l50', 'm150'];
const LINEUP = {
  Common: ['Extra 5% Off', '10% Off a Starter Evaluation', '15% Off Add-Ons'],
  Uncommon: ['Extra 10% Off', '15% Off a Classic Evaluation', '30% Off Add-Ons'],
  Rare: ['Extra 15% Off', '20% Off a Pro Evaluation', 'Free Fee Back Add-On'],
  Epic: ['Split Boost', 'Free 90% Split Add-On', 'Fast Track First Payout'],
  Legendary: ['90% Split', 'Free Add-On Pair'],
  Mythic: ['$500 Balance Card']
};

// ---------- pure ----------
// The A+ lineup as it shipped is kept in server/packs-prelaunch.json (what migrateAplus writes, and what packs_launch.migrate compares
// with). DEF holds the launch lineup since Dec 23 2026 (tools/qa/packs_launch.test.js): every A+ card but the held $500 Balance Card
// is still drawn, with the same effect and dollar cap.
test('lineup A+: the cards per rarity, new ids never reuse retired ids, every % card has a dollar cap, odds unchanged', () => {
  const PRE = require('../../server/packs-prelaunch.json');
  const cfg = PK.withCatalog(PK.normalize({ packs: PRE.packs.map((p) => Object.assign({}, PK.DEF.packs.find((d) => d.id === p.id), { odds: p.odds })), cards: PRE.cards.concat(PK.DEF.cards.filter((c) => !c.active && !PRE.cards.some((x) => x.id === c.id))) }), cat);
  for (const [r, names] of Object.entries(LINEUP)) assert.deepEqual(cfg.cards.filter((c) => c.active && c.r === r).map((c) => c.name), names, r);
  const act = cfg.cards.filter((c) => c.active); assert.equal(act.length, 15);
  assert.ok(act.every((c) => !RETIRED.includes(c.id)), 'no active card uses a retired id');
  assert.deepEqual(act.map((c) => c.id).sort(), PK.APLUS_IDS.slice().sort());
  const caps = Object.fromEntries(act.filter((c) => c.fx.t === 'coupon').map((c) => [c.id, c.fx.maxOff]));
  assert.deepEqual(caps, { c5: 50, csprint: 100, caddon15: 50, u10: 100, uclassic: 150, uaddon30: 100, r15: 150, rwide: 200 });
  assert.deepEqual(act.filter((c) => c.fx.t === 'freeAddon').map((c) => [c.id, c.fx.addon]), [['rfeeback', 'feeBack'], ['efree90', 'split90'], ['lpair', 'both']]);
  assert.deepEqual(cfg.cards.find((c) => c.id === 'efast').fx, { t: 'fastTrack', days: 2, bestDay: 50 }); assert.equal(cfg.cards.find((c) => c.id === 'efast').on, 'funded');
  assert.deepEqual(cfg.packs.map((p) => p.odds), [[60.025, 30, 7.5, 2, 0.45, 0.025], [50.075, 35, 11, 3, 0.85, 0.075], [42.2, 36, 15, 5, 1.6, 0.2], [0, 62.4, 28, 7, 2.2, 0.4], [0, 0, 84.5, 12, 3, 0.5]]);
  // card numbers come from the active count (no more "/16")
  const nb = PK.numbering(cfg); assert.equal(nb.of, 15); assert.equal(nb.by.c5, 1); assert.equal(nb.by.mcash, 15); assert.equal(nb.by.cday, undefined);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', '..', 'web', 'runtime', 'packart.js'), 'utf8'), /'\/16'/);
  // the launch DEF keeps every A+ card's effect and cap; only the $500 Balance Card is held
  const L = PK.withCatalog(PK.normalize(null), cat);
  for (const c of PRE.cards) { const d = L.cards.find((x) => x.id === c.id); assert.deepEqual(d.fx, c.fx, c.id); assert.equal(d.active, c.id !== 'mcash', c.id); }
});

test('a saved % card without a cap is capped at $10 per percent when read', () => {
  const cfg = PK.normalize({ cards: [{ id: 'x7', r: 'Common', name: 'Staff 7%', on: 'checkout', fx: { t: 'coupon', pct: 7 } }] });
  assert.equal(cfg.cards.find((c) => c.id === 'x7').fx.maxOff, 70);
  assert.equal(PK.capOf({ pct: 15 }), 150); assert.equal(PK.capOf({ pct: 15, maxOff: 40 }), 40);
});

test('rules: Fast Track eases the first payout only (2 days, best day 40 -> 50); a Risk override and later payouts are untouched', () => {
  const ft = { days: 2, bestDay: 50 };
  const a = (o) => Object.assign({ id: 'FS-QA', plan: 'classic', size: 50000, kind: 'funded', phase: 'active', perks: {}, addons: [], payout_count: 0 }, o);
  const plain = R.rulesFor(cat, a()); assert.equal(plain.firstDays, 3); assert.equal(plain.bestDayPct, 40);
  const on = R.rulesFor(cat, a({ perks: { fastTrack: ft } })); assert.equal(on.firstDays, 2); assert.equal(on.winDays, 2); assert.equal(on.bestDayPct, 50);
  const later = R.rulesFor(cat, a({ perks: { fastTrack: ft }, payout_count: 1 })); assert.equal(later.firstDays, 3); assert.equal(later.bestDayPct, 40);
  const ovr = R.rulesFor(cat, a({ perks: { fastTrack: ft }, ovr: { k: 'funded', v: { consistency: 35 } } })); assert.equal(ovr.bestDayPct, 35, 'the Risk override wins');
  const ev = R.rulesFor(cat, a({ kind: 'evaluation', perks: { fastTrack: ft } })); assert.equal(ev.firstDays, undefined);
  // the quote reads them through bridge.inputsFor (trade/payquote.js unchanged)
  const inp = require('../../server/trade/bridge').inputsFor(on, a({ perks: { fastTrack: ft } }), { ta: { balance: 50000 }, pos: [], days: [], pays: [], settings: {}, feeCents: 0 }, {});
  assert.equal(inp.settings.firstDays, 2); assert.equal(inp.settings.bestDayPct, 0.5);
  // cleared when the first payout is paid (core.reviewPayout), with splitOnce and payCons
  assert.match(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'core.js'), 'utf8'), /perks = perks - 'payCons' - 'splitOnce' - 'fastTrack'/);
});

test('eligibility: competition and prize accounts never take a card', () => {
  const f = { kind: 'funded', phase: 'active' };
  assert.equal(PK.eligible('funded', f), true);
  assert.equal(PK.eligible('funded', Object.assign({ comp: 'C-09' }, f)), false);
  assert.equal(PK.eligible('funded', Object.assign({ steps: { prize: 'C-08' } }, f)), false);
  assert.equal(PK.eligible('eval', { kind: 'evaluation', phase: 'active', comp: 'C-09' }), false);
});

// ---------- database ----------
let db, core; const USERS = []; const FSIDS = []; let kvBack = [];
if (DB_OK) {
  test.before(async () => {
    db = require('../../server/db'); core = require('../../server/core');
    kvBack = await db.all("SELECT k, v FROM kv WHERE k IN ('packs.config', $1, 'settings.flags')", [PK.APLUS_MIGR]);
    await db.q("INSERT INTO kv(k,v) VALUES('settings.flags', '{\"packs\": true}') ON CONFLICT (k) DO UPDATE SET v = kv.v || '{\"packs\": true}'");
  });
  test.after(async () => {
    await db.q('DELETE FROM audit WHERE target = ANY($1) OR actor_id = ANY($2)', [FSIDS, USERS]);
    await db.q("DELETE FROM audit WHERE action='packs.aplus' AND created_at > now() - interval '1 hour'");
    await db.q('DELETE FROM payouts WHERE user_id = ANY($1)', [USERS]);
    await db.q('DELETE FROM user_cards WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM coupons WHERE user_id = ANY($1)', [USERS]);
    await db.q('DELETE FROM points_log WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM notifications WHERE user_id = ANY($1)', [USERS]);
    await db.q('UPDATE accounts SET parent_id=NULL WHERE id = ANY($1)', [FSIDS]);
    await db.q('DELETE FROM accounts WHERE id = ANY($1)', [FSIDS]); await db.q('DELETE FROM orders WHERE user_id = ANY($1)', [USERS]); await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]);
    await db.q("DELETE FROM kv WHERE k IN ('packs.config', $1, 'settings.flags')", [PK.APLUS_MIGR]);
    for (const r of kvBack) await db.q('INSERT INTO kv(k,v) VALUES($1,$2)', [r.k, JSON.stringify(r.v)]);
    await db.end();
  });
}
async function mkUser() {
  const tag = crypto.randomBytes(5).toString('hex');
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,last,role,verified,status) VALUES($1,$2,'x','Aplus','Test','trader',true,'active') RETURNING *", ['T-AP' + tag, 'aplus-' + tag + '@qa.fundedsky.test']);
  USERS.push(u.id); return u;
}
async function paidOrder(uid, total = 399) { return (await db.one("INSERT INTO orders(code,user_id,kind,subtotal,total,status) VALUES($1,$2,'account',$3,$3,'paid') RETURNING id", ['FS-ORD-QAA' + crypto.randomBytes(3).toString('hex'), uid, total])).id; }
async function acct(uid, o = {}) {
  const id = 'FS-QAA' + crypto.randomBytes(4).toString('hex').toUpperCase();
  await db.q("INSERT INTO accounts(id,user_id,plan,size,kind,phase,start_bal,balance,peak_eod,floor,platform,order_id,parent_id,comp,steps,payout_count,ovr,rs) VALUES($1,$2,'classic',50000,$3,$4,50000,50000,50000,47000,'FundedSky Trade',$5,$6,$7,$8,$9,$10,$11)",
    [id, uid, o.kind || 'funded', o.phase || 'active', o.order || null, o.parent || null, o.comp || null, JSON.stringify(o.steps || {}), o.payouts || 0, o.ovr ? JSON.stringify(o.ovr) : null, o.rs ? JSON.stringify(o.rs) : null]);
  FSIDS.push(id); return id;
}
const card = async (uid, id) => { const d = PK.DEF.cards.find((x) => x.id === id); return (await db.one("INSERT INTO user_cards(user_id,card,rarity,data,status,revealed_at) VALUES($1,$2,$3,$4,'ready',now()) RETURNING id", [uid, d.id, d.r, JSON.stringify(d)])).id; };
const status = async (id) => (await db.one('SELECT status FROM user_cards WHERE id=$1', [id])).status;
async function code(uid, kind, pct, meta, label) {
  const c = 'FS-QAA-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  await db.q("INSERT INTO coupons(code,user_id,pct,label,kind,source,meta,expires_at) VALUES($1,$2,$3,$4,$5,'card',$6, now() + interval '30 days')", [c, uid, pct, label || 'Card: ' + c, kind, JSON.stringify(meta)]); return c;
}
const it = (plan, size, addons = [], qty = 1) => ({ plan, size, addons, qty });
const takeOf = (left, raw) => Math.round((left - Math.floor(left - raw + 1e-6)) * 100) / 100;
const addonAmt = (p, id) => -(-(p.lines.find((l) => l.kind === 'addon' && new RegExp(id === 'split90' ? '90% Split' : 'Fee Back').test(l.label)) || {}).amount || 0);
async function freshUser() { const u = await mkUser(); return u; }

T2('priceCart: each card kind, its cap, plan and add-on scope, and the reason when it does not fit', async () => {
  await PK.config(true);
  const u = await freshUser(); const P = (items, coupon) => core.priceCart(items, { userId: u.id, coupon, noCard: !coupon });
  // Extra 5% Off on a $50K Classic: 5% of $399 -> $20 (whole dollars)
  const b1 = await P([it('classic', 50000)]); const c5 = await code(u.id, 'discount', 5, { maxOff: 50, card: 'c5' });
  const r1 = await P([it('classic', 50000)], c5); assert.equal(r1.total, b1.total - takeOf(b1.total, b1.total * 0.05));
  // the cap: 5% of a $200K Wide is more than $50, so $50 and the line says so
  const b2 = await P([it('wide', 200000)]); const r2 = await P([it('wide', 200000)], c5);
  assert.ok(b2.total * 0.05 > 50); assert.equal(r2.total, b2.total - 50); assert.equal(r2.lines.find((l) => l.kind === 'coupon').note, 'Up to $50 off');
  // a card code saved before caps (no meta.maxOff) is capped at $10 per percent
  const old = await code(u.id, 'discount', 15, {}); const r3 = await P([it('wide', 200000)], old); assert.equal(r3.total, b2.total - 150);
  // plan scope: Sprint only (id sprint; the reason names the catalog's display name, Starter since Dec 21 2026)
  const sp = await code(u.id, 'discount', 10, { maxOff: 100, plan: 'sprint', card: 'csprint' });
  await assert.rejects(P([it('classic', 50000)], sp), /for Starter evaluations/);
  const mix = [it('sprint', 50000), it('classic', 50000)]; const b4 = await P(mix); const sprintRem = 219;
  const r4 = await P(mix, sp); assert.equal(r4.total, b4.total - Math.min(takeOf(b4.total, sprintRem * 0.1), sprintRem));
  // add-on scope: 15% off 90% Split and Fee Back, up to $50
  const ad = await code(u.id, 'discount', 15, { maxOff: 50, lines: 'addon', card: 'caddon15' });
  await assert.rejects(P([it('classic', 50000)], ad), /comes off add-ons/);
  const withAd = [it('classic', 50000, ['split90', 'feeBack'])]; const b5 = await P(withAd); const adds = addonAmt(b5, 'split90') + addonAmt(b5, 'feeBack'); assert.ok(adds > 0);
  const r5 = await P(withAd, ad); assert.equal(r5.total, b5.total - Math.min(takeOf(b5.total, adds * 0.15), 50));
  // free add-on: Fee Back free on one evaluation; needs Fee Back in the cart
  const fb = await code(u.id, 'free_addon', 0, { addon: 'feeBack', card: 'rfeeback' });
  await assert.rejects(P([it('classic', 50000, ['split90'])], fb), /Add Fee Back to an evaluation/);
  const b6 = await P([it('classic', 50000, ['feeBack'])]); const r6 = await P([it('classic', 50000, ['feeBack'])], fb); assert.equal(r6.total, b6.total - addonAmt(b6, 'feeBack'));
  // the pair needs both on one evaluation, and takes them on the evaluation where they cost the most (one evaluation only)
  const pair = await code(u.id, 'free_addon', 0, { addon: 'both', card: 'lpair' });
  await assert.rejects(P([it('classic', 50000, ['split90'])], pair), /Add 90% Split and Fee Back/);
  const two = [it('classic', 50000, ['split90', 'feeBack']), it('wide', 50000, ['split90', 'feeBack'])]; const b7 = await P(two);
  const wideAdds = (await P([it('wide', 50000, ['split90', 'feeBack'])])).lines.filter((l) => l.kind === 'addon').reduce((s, l) => s + l.amount, 0);
  const r7 = await P(two, pair); assert.equal(r7.total, b7.total - wideAdds);
  // a quantity of 2 on one line: still one evaluation's add-on
  const q2 = [it('classic', 50000, ['feeBack'], 2)]; const b8 = await P(q2); const r8 = await P(q2, fb); assert.equal(r8.total, b8.total - addonAmt(b8, 'feeBack') / 2);
});

T2('priceCart: the automatic pick is the card that takes the most off THIS cart, one card per order', async () => {
  const u = await freshUser(); const auto = (items) => core.priceCart(items, { userId: u.id });
  const c5 = await code(u.id, 'discount', 5, { maxOff: 50 }, 'Card: Extra 5% Off');
  const a30 = await code(u.id, 'discount', 30, { maxOff: 100, lines: 'addon' }, 'Card: 30% Off Add-Ons');
  const sp = await code(u.id, 'discount', 10, { maxOff: 100, plan: 'sprint' }, 'Card: 10% Off a Starter Evaluation');
  // no add-ons, Classic: the 30% and Sprint cards do not fit; the old "highest % first" pick would have applied nothing
  const r1 = await auto([it('classic', 50000)]); assert.equal(r1.coupon, c5); assert.equal(r1.autoCard, true); assert.equal(r1.lines.filter((l) => l.kind === 'coupon').length, 1);
  // a $50K Sprint: 10% beats 5%
  const r2 = await auto([it('sprint', 50000)]); assert.equal(r2.coupon, sp);
  // a free Fee Back is worth more than 5% of the evaluation or 30% of the add-on
  const fb = await code(u.id, 'free_addon', 0, { addon: 'feeBack' }, 'Card: Free Fee Back Add-On');
  const r3 = await auto([it('classic', 50000, ['feeBack'])]); assert.equal(r3.coupon, fb);
  // priced again at pay with that code (payments.js repriceCart): the same total
  const again = await core.priceCart([it('classic', 50000, ['feeBack'])], { userId: u.id, coupon: fb, anyUse: true }); assert.equal(again.total, r3.total);
  // a withdrawn code is never picked
  await db.q("UPDATE coupons SET meta = meta || '{\"revoked\": true}' WHERE code=$1", [fb]);
  assert.notEqual((await auto([it('classic', 50000, ['feeBack'])])).coupon, fb);
  void a30;
});

T2('useCard: checkout cards save a code carrying plan, add-on and cap; free add-on cards save a free_addon code', async () => {
  const u = await freshUser();
  const r1 = await PK.useCard(u, await card(u.id, 'csprint'), {}); const k1 = await db.one('SELECT * FROM coupons WHERE code=$1', [r1.code]);
  assert.equal(k1.kind, 'discount'); assert.equal(Number(k1.pct), 10); assert.deepEqual(k1.meta, { card: 'csprint', plan: 'sprint', maxOff: 100 });
  const r2 = await PK.useCard(u, await card(u.id, 'uaddon30'), {}); assert.deepEqual((await db.one('SELECT meta FROM coupons WHERE code=$1', [r2.code])).meta, { card: 'uaddon30', maxOff: 100, lines: 'addon' });
  const r3 = await PK.useCard(u, await card(u.id, 'lpair'), {}); const k3 = await db.one('SELECT * FROM coupons WHERE code=$1', [r3.code]);
  assert.equal(k3.kind, 'free_addon'); assert.equal(Number(k3.pct), 0); assert.deepEqual(k3.meta, { card: 'lpair', addon: 'both', maxOff: 175 }); assert.match(r3.msg, /90% Split and Fee Back are on an evaluation/);
  // a card drawn before caps (snapshot without maxOff) still gets one when it is saved
  const d = Object.assign(clone(PK.DEF.cards.find((x) => x.id === 'r15')), { fx: { t: 'coupon', pct: 15 } });
  const id = (await db.one("INSERT INTO user_cards(user_id,card,rarity,data,status,revealed_at) VALUES($1,'r15','Rare',$2,'ready',now()) RETURNING id", [u.id, JSON.stringify(d)])).id;
  const r4 = await PK.useCard(u, id, {}); assert.equal((await db.one('SELECT meta FROM coupons WHERE code=$1', [r4.code])).meta.maxOff, 150);
  const au = await db.one("SELECT meta FROM audit WHERE action='card.use' AND actor_id=$1 ORDER BY id DESC LIMIT 1", [u.id]); assert.equal(au.meta.code, r4.code);
});

T2('payout cards: only on funded accounts from a paid order; competition, prize, staff and free-code accounts are refused and keep the card', async () => {
  const u = await freshUser();
  const comp = await acct(u.id, { comp: 'C-QA' }); const prize = await acct(u.id, { steps: { prize: 'C-08' } }); const staff = await acct(u.id);
  const free = await acct(u.id, { order: (await db.one("INSERT INTO orders(code,user_id,kind,subtotal,total,status) VALUES($1,$2,'account',399,0,'paid') RETURNING id", ['FS-ORD-QAA' + crypto.randomBytes(3).toString('hex'), u.id])).id });
  const evPaid = await acct(u.id, { kind: 'evaluation', phase: 'closed', order: await paidOrder(u.id) }); const ok = await acct(u.id, { parent: evPaid });
  const evComp = await acct(u.id, { kind: 'evaluation', phase: 'closed', comp: 'C-QA' }); const fromComp = await acct(u.id, { parent: evComp });
  for (const [a, re] of [[comp, /competition account/], [prize, /competition prize account/], [staff, /was not paid for/], [free, /was not paid for/], [fromComp, /was not paid for/]]) {
    for (const cid of ['esplit', 'efast', 'mcash']) { if (cid === 'mcash') continue; const c = await card(u.id, cid); await assert.rejects(PK.useCard(u, c, { account: a }), re, `${cid} on ${a}`); assert.equal(await status(c), 'ready'); }
  }
  // the dashboard lists only the paid one as a place for funded cards
  const td = await PK.traderData(u.id); const tags = Object.fromEntries(td.accts.map((x) => [x.id, x.t]));
  assert.ok(tags[ok].includes('funded')); for (const a of [comp, prize]) assert.deepEqual(tags[a], [], a); for (const a of [staff, free, fromComp]) assert.ok(!tags[a].includes('funded'), a);
  assert.match((await PK.useCard(u, await card(u.id, 'esplit'), { account: ok })).msg, /pays you 85%/);
});

T2('Fast Track: eases the first payout of a paid funded account; refused (card kept) after a payout, during one, with a Risk override, twice, or when it changes nothing', async () => {
  const u = await freshUser(); const C0 = await core.catalog(); const paid = async (o = {}) => acct(u.id, Object.assign({ order: await paidOrder(u.id) }, o));
  const a1 = await paid(); const c1 = await card(u.id, 'efast');
  const r = await PK.useCard(u, c1, { account: a1 }); assert.match(r.msg, /needs 2 profitable days and the best day may be up to 50%/);
  const row = await db.one('SELECT * FROM accounts WHERE id=$1', [a1]); assert.equal(row.perks.fastTrack.days, 2); assert.equal(row.perks.fastTrack.card, 'Fast Track First Payout');
  const q = R.rulesFor(C0, row); assert.equal(q.firstDays, 2); assert.equal(q.bestDayPct, 50);
  const au = await db.one("SELECT meta FROM audit WHERE action='card.use' AND target=$1", [String(c1)]); assert.equal(au.meta.card, 'efast'); assert.deepEqual(au.meta.firstDays, [3, 2]); assert.deepEqual(au.meta.bestDayPct, [40, 50]);
  const tries = [
    [a1, /already on/],
    [await paid({ payouts: 1 }), /already had its first payout/],
    [await paid({ ovr: { k: 'funded', v: { consistency: 45 } } }), /custom rules/],
    [await paid({ rs: { o: Object.assign(clone(C0.planRules.classic[50000]), { funded: Object.assign(clone(C0.planRules.classic[50000].funded), { firstDays: 2, bestDayPct: 0.6 }) }) } }), /would change nothing/]
  ];
  const busy = await paid(); await db.q("INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,status) VALUES($1,$2,$3,1,100,80,80,'requested')", ['PO-QAA' + crypto.randomBytes(3).toString('hex'), busy, u.id]); tries.push([busy, /payout is in progress/]);
  for (const [a, re] of tries) { const c = await card(u.id, 'efast'); await assert.rejects(PK.useCard(u, c, { account: a }), re, a); assert.equal(await status(c), 'ready', a); }
  // once the first payout is paid (core.reviewPayout clears it), the account is back on the plan's rules
  await db.q("UPDATE accounts SET payout_count=1, perks = perks - 'payCons' - 'splitOnce' - 'fastTrack' WHERE id=$1", [a1]);
  const after = R.rulesFor(C0, await db.one('SELECT * FROM accounts WHERE id=$1', [a1])); assert.equal(after.firstDays, 3); assert.equal(after.bestDayPct, 40);
});

T2('saveConfig: % cards need a cap; scope, add-on and Fast Track values are checked', async () => {
  const base = await PK.config(true);
  await assert.rejects(PK.saveConfig({ cards: [{ id: 'xq', r: 'Common', name: 'No Cap', on: 'checkout', fx: { t: 'coupon', pct: 5 }, active: true }] }, null), /most it can take off/);
  await assert.rejects(PK.saveConfig({ cards: [{ id: 'xq', r: 'Common', name: 'Bad Plan', on: 'checkout', fx: { t: 'coupon', pct: 5, maxOff: 50, plan: 'prime' }, active: true }] }, null), /pick the plan/);
  await assert.rejects(PK.saveConfig({ cards: [{ id: 'xq', r: 'Common', name: 'Bad Add-On', on: 'checkout', fx: { t: 'freeAddon', addon: 'reset' }, active: true }] }, null), /add-on it makes free/);
  await assert.rejects(PK.saveConfig({ cards: [{ id: 'xq', r: 'Epic', name: 'Too Easy', on: 'funded', fx: { t: 'fastTrack', days: 0, bestDay: 100 }, active: true }] }, null), /profitable days/);
  const out = await PK.saveConfig(clone(base), null); assert.equal(out.cards.filter((c) => c.active).length, base.cards.filter((c) => c.active).length);
});

// A config as live has it before A+: the pre-A+ % cards, the three funded cards, the retired cards, no A+ ids
// Before A+: the retired cards, Split Boost, 90% Split and the $500 Balance Card as A+ found them (no launch cards yet)
function preAplus() {
  const PRE = require('../../server/packs-prelaunch.json');
  const v = clone(PK.normalize(null)); v.cards = PK.DEF.cards.filter((c) => !c.active && !PRE.cards.some((x) => x.id === c.id)).concat(PRE.cards).filter((c) => !PK.APLUS_IDS.includes(c.id) || ['esplit', 'l100', 'mcash'].includes(c.id)).map((c) => { const o = Object.assign({}, clone(c), { active: true }); delete o.retired; delete o.offSale; return o; });
  ['c5', 'u10', 'r15'].forEach((id, i) => v.cards.splice(i, 0, Object.assign(clone(PK.PRE_APLUS[id]), { active: true }))); return v;
}
T2('migrateAplus: a pre-A+ config gets the new cards and caps; staff edits kept, capped and listed; runs once', async () => {
  await db.q("DELETE FROM kv WHERE k IN ('packs.config', $1)", [PK.APLUS_MIGR]);
  await db.q("INSERT INTO kv(k,v) VALUES('packs.config',$1)", [JSON.stringify(preAplus())]);
  const r = await PK.migrateAplus(); assert.equal(r.result, 'replaced');
  assert.deepEqual(r.replaced.sort(), ['c5', 'r15', 'u10']); assert.deepEqual(r.added.sort(), ['caddon15', 'csprint', 'efast', 'efree90', 'lpair', 'rfeeback', 'rwide', 'uaddon30', 'uclassic']);
  assert.deepEqual(r.already.sort(), ['esplit', 'l100', 'mcash']);
  const cfg = await PK.config(true); for (const [rr, names] of Object.entries(LINEUP)) assert.deepEqual(cfg.cards.filter((c) => c.active && c.r === rr).map((c) => c.name).sort(), names.slice().sort(), rr);
  const saved = (await db.one("SELECT v FROM kv WHERE k='packs.config'")).v; assert.equal(saved.cards.find((c) => c.id === 'c5').fx.maxOff, 50, 'written, not only read');
  const au = await db.one("SELECT meta FROM audit WHERE action='packs.aplus' ORDER BY id DESC LIMIT 1"); assert.equal(au.meta.result, 'replaced');
  assert.equal(await PK.migrateAplus(), null, 'second run does nothing');
});

T2('migrateAplus: staff edits kept and capped; no config means none; two starts at once change it once', async () => {
  await db.q("DELETE FROM kv WHERE k IN ('packs.config', $1)", [PK.APLUS_MIGR]);
  const v = preAplus(); v.cards.find((c) => c.id === 'c5').name = 'Staff 5% Off'; v.cards.push({ id: 'x12', r: 'Common', kind: 'Checkout', big: '12%', name: 'Staff 12%', desc: '', uses: '1 use', on: 'checkout', fx: { t: 'coupon', pct: 12 }, active: true, cost: 1 });
  await db.q("INSERT INTO kv(k,v) VALUES('packs.config',$1)", [JSON.stringify(v)]);
  const both = await Promise.all([PK.migrateAplus(), PK.migrateAplus()]); const r = both.find(Boolean); assert.equal(both.filter(Boolean).length, 1);
  assert.equal(r.result, 'partial'); assert.deepEqual(r.kept.map((k) => [k.id, k.capped]), [['c5', 50], ['x12', 120]]);
  const saved = (await db.one("SELECT v FROM kv WHERE k='packs.config'")).v; assert.equal(saved.cards.find((c) => c.id === 'c5').name, 'Staff 5% Off'); assert.equal(saved.cards.find((c) => c.id === 'x12').fx.maxOff, 120);
  await db.q("DELETE FROM kv WHERE k IN ('packs.config', $1)", [PK.APLUS_MIGR]);
  assert.equal((await PK.migrateAplus()).result, 'none');
});
