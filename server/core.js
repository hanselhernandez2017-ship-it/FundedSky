// Core services: catalog, pricing, orders, accounts, payouts, notifications, points.
const db = require('./db');
const R = require('./rules');
// Keep 100% (Instant add-on): bound here because priceCart has its own local R (the priced run)
const { KEEP100, keep100Ok } = R;
// Perps plans trade on SkyX only (server/trade/bridge.js); bound here for the same reason (priceCart's local R)
const isPerpsPlan = (cat, plan, size) => R.isPerps(cat, { plan, size });
const TRADE_PLATFORM = 'FundedSky Trade';
const { round2, bad, money, money2, tradeDate, bizDate, HttpError } = require('./util');

let CAT = null, CAT_AT = 0;
async function catalog(force) {
  if (!force && CAT && Date.now() - CAT_AT < 15000) return CAT;
  const row = await db.one('SELECT data FROM catalog WHERE id=1');
  CAT = row.data; CAT_AT = Date.now(); return CAT;
}
async function saveCatalog(data, by) {
  try { const prev = (await db.one('SELECT data FROM catalog WHERE id=1')).data; require('./planmigr').syncPhases(data, prev); } catch (e) { console.error('rule sync', e.message); }
  await db.q('UPDATE catalog SET data=$1, updated_by=$2, updated_at=now() WHERE id=1', [data, by || null]);
  CAT = data; CAT_AT = Date.now();
  try { require('./landing').clear(); } catch (e) { /* the home page refreshes on its own within 30 seconds */ }
}
const planDef = (cat, id) => cat.plans.find((p) => p.id === id);
const sizeDef = (cat, pid, size) => { const p = planDef(cat, pid); return p && p.sizes.find((s) => s.size === Number(size)); };
const kLabel = (s) => '$' + s / 1000 + 'K';
// Fees an account was sold with (accounts.fees, set at sale from the order line). Accounts sold before fees were kept fall back
// to the size's current fees, then to the Back Office copy of a size that is no longer on sale. Never throws.
function feesOf(cat, a, ord) {
  const f = (a && a.fees) || {}; const s = sizeDef(cat, a.plan, a.size); const xs = ((((cat.x || {}).plans || {})[a.plan] || {}).sizes || {})[a.size] || {}; const xf = ((((cat.x || {}).fees || {})[a.plan]) || {})[a.size] || {};
  const line = ord && Array.isArray(ord.items) ? ord.items.find((it) => it.plan === a.plan && Number(it.size) === Number(a.size)) : null;
  const price = f.price != null ? Number(f.price) : s ? priceOf(s) : line && line.unit != null ? Number(line.unit) : Number(xs.price || 0);
  const activation = f.activation != null ? Number(f.activation) : line && line.activation != null ? Number(line.activation) : s ? Number(s.activation || 0) : Number(xs.act || 0);
  const reset = f.reset != null ? Number(f.reset) : line && line.reset != null ? Number(line.reset) : s && s.reset ? Number(s.reset) : xs.rst ? Number(xs.rst) : xf.reset ? Number(xf.reset) : Math.round(price * (cat.resetPct || 50) / 100);
  return { price, activation, reset, onSale: !!s };
}
// Add-ons (catalog addons[id]): { name, desc, pct, pctBy?, flat?, discountable?, forSale?, fx? }.
// pctBy: a percent per plan ({ starter: 20, prime: 15 }), else pct for every plan. forSale: false is a retired add-on: never sold
// again (checkout, resets), but kept in the catalog because accounts that bought it still read its name and keep its effect.
const addonOnSale = (def) => !!def && def.forSale !== false;
function addonPct(def, planId) { const by = def && def.pctBy && typeof def.pctBy === 'object' ? def.pctBy[planId] : null; return by != null && by !== '' && Number.isFinite(Number(by)) ? Number(by) : Number((def && def.pct) || 0); }
// The price of one add-on on one account of a plan whose size costs unit (whole dollars, as every add-on is priced)
function addonAmt(def, planId, unit) { return def.flat != null && Number(def.flat) > 0 ? Number(def.flat) : Math.round(Number(unit) * addonPct(def, planId) / 100); }
// The activation fees an evaluation order's accounts owe later (Starter), from the order's own lines (the fee each was sold with):
// [{ fee: '+$149', amount: 149, txt: 'activation fee when you pass (not charged today)' }]. The payment page, the "You're In" page,
// the receipt and Billing all say it the same way. Other order kinds, and plans with no fee, give an empty list.
function actNotes(cat, items, kind) {
  if (kind && !['evaluation', 'mixed'].includes(kind)) return [];
  const L = (Array.isArray(items) ? items : []).filter((i) => Number(i && i.activation) > 0); const many = (Array.isArray(items) ? items : []).length > 1; const out = [];
  for (const i of L) { const p = planDef(cat, i.plan) || {}; const amount = Number(i.activation);
    const t = { fee: '+$' + amount.toLocaleString('en-US'), amount, txt: 'activation fee ' + (many ? `on ${p.short || String(i.plan).charAt(0).toUpperCase() + String(i.plan).slice(1)} $${Number(i.size) / 1000}K ` : '') + 'when you pass (not charged today)' };
    if (!out.some((x) => x.fee === t.fee && x.txt === t.txt)) out.push(t); }
  return out;
}
// Fees to keep on a new account of this size, as the catalog has them now
function feesNow(cat, plan, size) { const s = sizeDef(cat, plan, size); if (!s) return null; const price = priceOf(s); return { price, activation: Number(s.activation || 0), reset: s.reset ? Number(s.reset) : Math.round(price * (cat.resetPct || 50) / 100) }; }
const M = (...a) => require('./mail').t(...a);
// Trader-facing times use UTC, as the perps trading day (00:00 UTC) does; etTime stays for staff notes
const utcTime = (d) => new Date(d || Date.now()).toLocaleString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' UTC';
const etTime = (d) => new Date(d || Date.now()).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET';
const pName = async (id) => ((planDef(await catalog(), id) || {}).name || id);

// A plan named on a promotion, card, bundle or pack switch covers that plan and, when it names a family's 1-Step plan (sprint, classic,
// wide), the family's 2-Step plan too (owner, Dec 21 2026: codes and cards apply to both routes; bundles count both together).
// A 2-Step id named on its own covers only the 2-Step plan.
const famOf = (cat, id) => require('./catalog').familyOf(id, cat);
const planCovers = (cat, named, plan) => named === plan || (!!named && famOf(cat, plan) === named);
function promoFor(cat, code, planId, now = new Date()) {
  if (!code) return null;
  const p = (cat.promos || []).find((x) => x.code.toUpperCase() === String(code).toUpperCase() && x.active);
  if (!p) return null;
  const d = bizDate(now);
  if ((p.starts && d < p.starts) || (p.ends && d > p.ends)) return null;
  if (planId && p.plans && p.plans.length && !p.plans.some((x) => planCovers(cat, x, planId))) return { ...p, applies: false };
  return { ...p, applies: true };
}

async function referralSettings() { const v = ((await db.one("SELECT v FROM kv WHERE k='store.rewards.settings'")) || {}).v || {}; const pctOf = (x) => { const m = String(x || '').match(/(\d+(?:\.\d+)?)\s*%/); return m ? Number(m[1]) : 10; }; return { on: v.refOn !== false, pct: v.refFriend != null ? pctOf(v.refFriend) : 10, pts: v.refPts != null ? Number(v.refPts) : 1000 }; }
// Effective price of a size right now: a scheduled price switches on by itself at its date
function priceOf(s, now = new Date()) { const sc = s && s.sched; if (sc && sc.price && sc.at && new Date(sc.at) <= now) return Number(sc.price); return Number(s.price); }
// Whole-dollar prices (owner, Dec 4): every price a buyer sees or pays is a whole dollar amount, whatever discount applies. A discounted
// line is rounded DOWN (the buyer never pays more than the advertised % off), but never under its floor rounded UP. The tiny allowance
// keeps float noise (100 x 0.07 = 7.000000000000001) from costing or giving a dollar.
const wDown = (v) => Math.floor(Number(v) + 1e-6);
const wUp = (v) => Math.ceil(Number(v) - 1e-6);
// What comes off a line now costing rem, for a discount worth raw: rem minus the line's new price, rounded down to whole dollars and kept at
// or above its floor (rounded up). Never negative; a line already at or under its floor gets nothing more off.
function wholeTake(rem, raw, floor) {
  rem = Number(rem) || 0; if (!(Number(raw) > 0) || !(rem > 0)) return 0;
  const after = Math.max(Math.min(rem, wUp(Number(floor) || 0)), wDown(rem - Number(raw)), 0);
  return Math.max(0, round2(rem - after));
}
// A promotion in one shape (catalog codes may be the simple { code, pct } kind or the full kind from the back office)
function normPromo(p) {
  const vtype = p.vtype || 'percent'; const value = p.value != null ? Number(p.value) : Number(p.pct || 0);
  return { code: p.code ? String(p.code).toUpperCase() : '', name: p.name || p.code || 'Offer', vtype, value, freeAddon: p.freeAddon || '', plans: p.plans || [], sizes: (p.sizes || []).map(Number),
    lines: Object.assign({ base: true, addon: false, reset: false }, p.lines || {}), withBundles: !!p.withBundles, first: !!p.first, minCart: Number(p.minCart || 0),
    countries: String(p.countries || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean), total: Number(p.total || 0), maxOff: Number(p.maxOff || 0),
    perTrader: p.perTrader != null ? Number(p.perTrader) : (p.once ? 1 : 0), exclusive: !!p.exclusive, priority: Number(p.priority || 10), active: p.active !== false, starts: p.starts || p.start || '', ends: p.ends || p.end || '' };
}
const liveOn = (p, d) => p.active && !(p.starts && d < p.starts) && !(p.ends && d > p.ends);
// Price a cart. items: [{plan,size,platform,addons:[...],qty}]. Same rules as the back office Live Preview.
// Free-account rewards and competition evaluation prizes are for evaluations: never an Instant (funded from day one) account
const isEvalPlan = (cat, id) => { const p = planDef(cat, id); return !!p && p.kind !== 'funded' && id !== 'instant'; };
async function priceCart(items, { promo, coupon, userId, country, kind, ref, noCard, anyUse } = {}) {
  const cat = await catalog(); const today = bizDate();
  if (!Array.isArray(items) || !items.length) bad('Your cart is empty.');
  if (items.length > 10) bad('Too many accounts in one order.');
  const comps = []; const accts = []; const norm = []; const notes = []; let count = 0;
  items.forEach((it, li) => {
    if (!it || typeof it !== 'object') bad('Your cart could not be read. Start again from the plans page.');
    it = Object.assign({}, it, { addons: [...new Set(Array.isArray(it.addons) ? it.addons : [])] }); // each add-on once per line
    const p = planDef(cat, it.plan); if (!p || !p.active) bad('Unknown plan');
    const s = sizeDef(cat, it.plan, it.size); if (!s) bad('That size is not offered on the ' + p.name + '.');
    const qty = Math.max(1, Math.min(5, parseInt(it.qty, 10) || 1));
    // a perps plan trades on SkyX only: any platform an older cart or link sends (Tradovate...) is ignored
    const perps = isPerpsPlan(cat, p.id, s.size);
    if (!perps && it.platform && !p.platforms.includes(it.platform)) bad(`${it.platform} is not offered on the ${p.name}.`);
    const platform = perps ? TRADE_PLATFORM : it.platform || p.defPlatform || p.platforms[0];
    // only add-ons the plan offers and that are still for sale (a retired add-on, addonOnSale, is never sold again)
    const addons = (it.addons || []).filter((x) => p.addons.includes(x) && addonOnSale(cat.addons[x]) && (x !== KEEP100.id || keep100Ok(p)));
    (it.addons || []).filter((x) => !addons.includes(x)).forEach((x) => notes.push(`${(cat.addons[x] || {}).name || 'An add-on'} is not offered on the ${p.name}, so it was taken out of your cart.`));
    const unit = priceOf(s); count += qty;
    comps.push({ li, type: 'base', plan: p.id, size: s.size, label: `${kLabel(s.size)} ${p.short} · ${p.kind === 'funded' ? 'Funded Account' : 'Evaluation'}${qty > 1 ? ' × ' + qty : ''}`, amt: unit * qty, rem: unit * qty, floor: Number(s.floor || 0) * qty });
    for (let i = 0; i < qty; i++) accts.push({ li, plan: p.id, size: s.size, price: unit });
    for (const ad of addons) { const a = cat.addons[ad]; const amt = round2(addonAmt(a, p.id, unit) * qty);
      comps.push({ li, type: 'addon', aid: ad, plan: p.id, size: s.size, label: `${a.name}${qty > 1 ? ' × ' + qty : ''}`, amt, rem: amt, floor: 0, discountable: a.discountable !== false }); }
    const fz = feesNow(cat, p.id, s.size); norm.push({ plan: p.id, size: s.size, platform, addons, qty, unit, activation: fz.activation, reset: fz.reset });
  });
  const sub = round2(comps.reduce((n, c) => n + c.amt, 0));
  const u = userId ? await db.one("SELECT referred_by, country, (SELECT count(*)::int FROM orders WHERE user_id=$1 AND status='paid') n FROM users WHERE id=$1", [userId]) : null;
  const firstBuy = !u || u.n === 0; const ctry = String(country || (u && u.country) || '').toLowerCase();
  // ---- bundles: the single best one wins
  const elig = (pid, bid) => { const pl = planDef(cat, pid); return !(pl && pl.bundleOff && pl.bundleOff[bid]); };
  const bundleDefs = (cat.bundles || []).length ? [{ id: 'tier', type: 'tier', name: (cat.bundleName || 'Multi-Account Savings'), samePlan: !!cat.bundleSamePlan, tiers: cat.bundles.map((b) => ({ min: b.min, pct: b.pct, buy: b.buy })) }] : [];
  (cat.bundleRules || []).forEach((b) => bundleDefs.push(b));
  // one code field at checkout: a promo code, an affiliate's code, or one of the trader's own reward or card codes. A reward code is recognised here, before bundles.
  if (promo && !coupon && !(cat.promos || []).some((x) => String(x.code).toUpperCase() === String(promo).trim().toUpperCase())) {
    // only the buyer's own reward codes are looked up, so the field cannot be used to find out which codes exist
    const own = userId ? await db.one('SELECT code FROM coupons WHERE upper(code)=upper($1) AND user_id=$2', [String(promo).trim(), userId]) : null;
    if (own) { coupon = own.code; promo = null; }
  }
  // a free account from a reward code doesn't count toward a bundle (owner decision Nov 27): one account of the reward's size is left out
  let bAccts = accts;
  if (coupon && userId) { const c0 = await db.one("SELECT kind, size, meta FROM coupons WHERE upper(code)=upper($1) AND user_id=$2", [String(coupon).trim(), userId]);
    if (c0 && c0.kind === 'free_eval') { const fz = Number(c0.size) || Number((c0.meta || {}).size) || 25000; const fp = (c0.meta || {}).plan; const k = accts.findIndex((x) => x.size === fz && isEvalPlan(cat, x.plan) && (!fp || x.plan === fp)); if (k >= 0) bAccts = accts.filter((x, i) => i !== k); } }
  const bestBundle = () => { let best = null; const accts = bAccts;
    bundleDefs.forEach((b) => { let off = 0; let hit = [];
      if (b.type === 'tier') { const by = {}; accts.forEach((a) => { if (elig(a.plan, b.id)) { const g = b.samePlan ? famOf(cat, a.plan) : 'all'; (by[g] = by[g] || []).push(a); } });
        Object.values(by).forEach((arr) => { const t = b.tiers.filter((x) => arr.length >= x.min).sort((x, y) => y.min - x.min)[0]; if (t) { off += arr.reduce((n, a) => n + a.price, 0) * t.pct / 100; hit.push(...new Set(arr.map((a) => a.li))); b._label = t.buy ? `${t.buy}: ${t.pct}% off` : `${b.name}: ${t.pct}% off`; } }); }
      else if (b.type === 'mix') { const arr = accts.filter((a) => (b.mixPlans || []).some((x) => planCovers(cat, x, a.plan)) && elig(a.plan, b.id)); if (arr.length >= b.min) { off = arr.reduce((n, a) => n + a.price, 0) * b.pct / 100; hit = [...new Set(arr.map((a) => a.li))]; b._label = `${b.name}: ${b.pct}% off`; } }
      else if (b.type === 'fixed') { let ok = true; let val = 0; const used = []; (b.items || []).forEach((it) => { const arr = accts.filter((a) => a.plan === it.plan && a.size === Number(it.size) && elig(a.plan, b.id)); if (arr.length < it.qty) ok = false; else { val += it.qty * arr[0].price; used.push(...arr.slice(0, it.qty).map((a) => a.li)); } }); if (ok && (b.items || []).length) { off = Math.max(0, val - Number(b.price)); hit = [...new Set(used)]; b._label = `${b.name}: ${money(b.price)}`; } }
      off = round2(off); if (off > 0 && (!best || off > best.off)) best = { b, off, hit }; });
    return best; };
  // ---- promotions
  const applyPromo = (C, pr) => { let tot = 0;
    C.forEach((c) => { if (pr.plans.length && !pr.plans.some((x) => planCovers(cat, x, c.plan))) return; if (pr.sizes.length && !pr.sizes.includes(c.size)) return; if (c.bundled && !pr.withBundles) return;
      let take = 0;
      if (pr.vtype === 'free') { if (c.type === 'addon' && c.aid === pr.freeAddon) take = c.rem; }
      else { if (c.type === 'base' && !pr.lines.base) return; if (c.type === 'addon' && (!pr.lines.addon || !c.discountable)) return;
        const pctV = pr.vtype === 'percent' ? Math.min(pr.value, pr.code || pr.auto ? (cat.maxPromoPct || 100) : 100) : 0;
        take = pr.vtype === 'percent' ? c.rem * pctV / 100 : pr.vtype === 'fixed' ? Math.min(c.rem, pr.value) : 0; }
      // the line is rounded down to whole dollars (wholeTake); a promotion's "up to $X off" (maxOff) still holds, so where it binds the line is rounded up instead
      take = wholeTake(c.rem, take, c.floor); if (pr.maxOff && take > pr.maxOff - tot) take = Math.max(0, round2(c.rem - wUp(c.rem - Math.max(0, pr.maxOff - tot))));
      take = Math.max(0, round2(take)); c.rem = round2(c.rem - take); tot += take; });
    return round2(tot); };
  const autos = (cat.autos || []).map((p) => Object.assign(normPromo(p), { auto: true })).filter((p) => liveOn(p, today) && (!p.first || firstBuy) && (!p.minCart || sub >= p.minCart) && (!p.countries.length || p.countries.includes(ctry))).sort((a, b) => a.priority - b.priority);
  // the code a trader typed: a catalog promotion, or an affiliate's code
  const AFF = require('./affiliates'); let codeP = null; let affRow = null; let promoRow = null;
  // (a reward code typed into the code field is recognised earlier, before bundles, so a free account never counts toward a bundle)
  if (promo) {
    promoRow = (cat.promos || []).find((x) => String(x.code).toUpperCase() === String(promo).toUpperCase());
    if (promoRow) { const pr = normPromo(promoRow);
      if (!pr.active) bad('That promo code is not valid.');
      if (pr.starts && today < pr.starts) bad('That code is not active yet.');
      if (pr.ends && today > pr.ends) bad('That code has expired.');
      if (pr.first && !firstBuy) bad('That code is for your first purchase only.');
      if (pr.minCart && sub < pr.minCart) bad(`That code needs a cart of at least ${money(pr.minCart)}.`);
      if (pr.countries.length && ctry && !pr.countries.includes(ctry)) bad('That code is not available in your country.');
      if (pr.total) { const used = (await db.one("SELECT count(*)::int n FROM orders WHERE upper(promo)=$1 AND status='paid'", [pr.code])).n; if (used >= pr.total) bad('That code has been fully used.'); }
      if (pr.perTrader && userId) { const mine = (await db.one("SELECT count(*)::int n FROM orders WHERE user_id=$1 AND upper(promo)=$2 AND status='paid'", [userId, pr.code])).n; if (mine >= pr.perTrader) bad(pr.perTrader === 1 ? 'You have already used this code.' : 'You have used this code the maximum number of times.'); }
      codeP = pr;
    } else if (/^WELCOME-/i.test(String(promo).trim())) {
      // the email list's welcome code (server/maillist.js): its % off a first evaluation order, once, until it expires
      const w = await require('./maillist').codeFor(promo); if (!w) bad('That promo code is not valid.');
      if (!firstBuy) bad('That welcome code is for your first purchase only.');
      codeP = Object.assign(normPromo({ code: w.code, pct: w.pct, name: 'Welcome Code', plans: cat.plans.filter((p) => p.kind !== 'funded' && p.id !== 'instant').map((p) => p.id), first: true }), { welcome: true });
    } else { affRow = await AFF.byCode(promo); if (!affRow) bad('That promo code is not valid.'); if (userId && affRow.user === userId) bad('You cannot use your own affiliate code.');
      const t = await AFF.tierOf(affRow); if (!t.disc) bad('That code has no discount right now.'); affRow = Object.assign({}, affRow, { code: AFF.up(affRow.code) }); codeP = Object.assign(normPromo({ code: affRow.code, pct: t.disc, name: 'Code ' + affRow.code }), { aff: affRow.user }); }
  }
  // no code: a referred trader's first order gets the referral discount
  let refP = null; const RS = await referralSettings();
  // (a guest who came through a referral link sees the same discount before signing up: ref is the referrer from the link)
  const refBy = u ? (u.n === 0 ? u.referred_by : null) : (ref || null);
  if (!codeP && refBy) { const af = await AFF.any(refBy);
    if (af) { if (af.status === 'active' && !(await AFF.isMock(af))) { const t = await AFF.tierOf(af); if (t.disc) refP = Object.assign(normPromo({ code: AFF.up(af.code), pct: t.disc }), { label: `Code ${AFF.up(af.code)}: ${t.disc}% off`, ref: true }); } }
    // buying for yourself through your own link doesn't count: no friend discount when the buyer and the referrer share a device, phone or card
    else if (RS.on && RS.pct && (!userId || !(await AFF.selfSignals(userId, refBy)).length)) refP = Object.assign(normPromo({ code: '', pct: RS.pct }), { label: `Friend referral: ${RS.pct}% off your first order`, ref: true }); }
  const one = codeP || refP;
  // run the cart with or without the bundle and keep the cheaper result for the trader
  // ---- the bundle ladder (Catalog › Bundles, mode "ladder", the default since Nov 30): codes and sales come off first, then each
  // extra account of the same plan gets more off: by default the 1st full price, the 2nd 10%, the 3rd 15%, the 4th 20%, the 5th free
  // (then it starts again for the 6th). The cheapest accounts get the biggest cut. All discounts together (sales, code, bundle) stop at
  // maxDiscountPct (default 50%) of the accounts' list price: the bundle gives way first. Reward codes and cards come after and take only the room left (cardRoom); staff-issued codes and free_eval are not limited.
  const LADDER = (cat.bundleMode || 'ladder') === 'ladder' ? (Array.isArray(cat.bundleLadder) && cat.bundleLadder.length ? cat.bundleLadder.map((x) => Math.max(0, Math.min(100, Number(x) || 0))) : [0, 10, 15, 20, 100]) : null;
  const CAP = Math.max(0, Math.min(100, Number(cat.maxDiscountPct == null ? 50 : cat.maxDiscountPct)));
  // Every plan whose bundle switch is on (Catalog › Plans › Bundles, kept as plan.bundleOff) is in the ladder, Instant included (owner, Dec 2).
  // A family's 1-Step and 2-Step accounts climb one ladder together (owner, Dec 21 2026).
  const ladder = (C, sav) => { const by = {}; bAccts.forEach((a) => { const pl = planDef(cat, a.plan); if (!pl || !elig(a.plan, 'tier')) return; const g = famOf(cat, a.plan); (by[g] = by[g] || []).push(a); });
    const per = {}; C.filter((c) => c.type === 'base').forEach((c) => { per[c.li] = c.rem / norm[c.li].qty; }); // what one account of each line costs after codes
    const take = {}; const free = {}; let n = 0;
    Object.values(by).forEach((arr) => { if (arr.length < 2) return; arr.slice().sort((x, y) => y.price - x.price || x.li - y.li).forEach((a, i) => { const pct = LADDER[i % LADDER.length]; if (!pct) return; take[a.li] = (take[a.li] || 0) + per[a.li] * pct / 100; if (pct >= 100) free[a.li] = (free[a.li] || 0) + 1; }); n += arr.length; });
    // a free account is free: its share of the line's minimum price (Catalog › floor) does not apply; partial discounts keep the floor
    let got = 0; C.filter((c) => c.type === 'base' && take[c.li]).forEach((c) => { const fl = Math.max(0, c.floor - (free[c.li] || 0) * c.floor / norm[c.li].qty); const t = wholeTake(c.rem, take[c.li], fl); c.rem = round2(c.rem - t); c.bundled = true; got += t; });
    // a short label that fits one line in the order summary; n is every account in a bundle (each plan's group of 2 or more)
    got = round2(got); if (got > 0) sav.push({ label: `Bundle · ${n} Accounts`, amount: got, type: 'bundle' }); };
  // The one basis of the total cap (maxDiscountPct) for the bundle (capIt) and for reward codes and cards (cardRoom): the accounts'
  // list price, add-ons left out
  const capMax = () => wDown(comps.filter((c) => c.type === 'base').reduce((t, c) => t + c.amt, 0) * CAP / 100);
  const capIt = (C, sav) => { const max = capMax(); const tot = round2(sav.reduce((t, x) => t + x.amount, 0));
    const over = round2(tot - max); const b = sav.find((x) => x.type === 'bundle'); if (!(over > 0) || !b) return;
    let back = Math.min(over, b.amount); b.amount = round2(b.amount - back); b.capped = true; b.note = `Capped at ${CAP}% off in total`;
    C.filter((c) => c.type === 'base' && c.bundled).sort((x, y) => y.li - x.li).forEach((c) => { if (back <= 0) return; const r = Math.min(back, c.amt - c.rem); c.rem = round2(c.rem + r); back = round2(back - r); });
    if (!(b.amount > 0)) sav.splice(sav.indexOf(b), 1); };
  const run = (useBundle) => { const C = comps.map((c) => Object.assign({}, c)); const sav = []; let bun = null;
    if (useBundle && !LADDER) { bun = bestBundle(); if (bun) { const off = wUp(bun.off); let left = off; C.filter((c) => c.type === 'base' && bun.hit.includes(c.li)).forEach((c) => { const take = wholeTake(c.rem, left, c.floor); c.rem = round2(c.rem - take); left = Math.max(0, round2(left - take)); c.bundled = true; }); sav.push({ label: bun.b._label, amount: round2(off - left), type: 'bundle' }); } }
    let excl = false; autos.forEach((pr) => { const got = applyPromo(C, pr); if (got) { sav.push({ label: `${pr.name}`, amount: got, type: 'auto', first: !!pr.first }); if (pr.exclusive) excl = true; } });
    let codeGot = 0; let why = '';
    if (one) { if (excl && codeP) why = 'That code can\'t be combined with the current sale.'; else { codeGot = applyPromo(C, one); if (codeGot) sav.push({ label: one.label || (one.aff ? `Code ${one.code}: ${one.value}% off` : `${one.name}${one.vtype === 'percent' ? `: ${Math.min(one.value, cat.maxPromoPct || 100)}% off` : one.vtype === 'fixed' ? `: ${money(one.value)} off` : ''}`), amount: codeGot, type: one.ref ? 'referral' : one.aff ? 'affiliate' : 'promo', first: !!(one.ref || one.first) }); } }
    if (LADDER && useBundle) { ladder(C, sav); bun = sav.find((x) => x.type === 'bundle') ? { b: { _label: 'ladder' }, hit: [] } : null; capIt(C, sav); }
    return { C, sav, bun, codeGot, why, total: round2(C.reduce((n, c) => n + c.rem, 0)) }; };
  let R = run(true); let beaten = false;
  if (one && !R.codeGot && !LADDER) { const R2 = run(false); if (R2.codeGot && R2.total < R.total) R = R2; else if (R2.codeGot && R.bun) beaten = true; }
  // a valid code that the bundle beats is not an error: the cart keeps the better deal and says so
  if (beaten && codeP) { const nb = bAccts.filter((x) => R.bun.hit.includes(x.li)).length; notes.push(`Your ${nb > 1 ? nb + '-account ' : ''}bundle saves more than this code, so we applied the bundle.`); }
  if (codeP && !R.codeGot && !beaten) bad(R.why || 'That code does not apply to the plans in your cart.');
  // note: detail shown small under a discount line (summary, payment page, receipt), e.g. the bundle held back by the total cap
  const lines = comps.map((c) => ({ label: c.label, amount: c.amt, kind: c.type === 'base' ? 'plan' : 'addon' })).concat(R.sav.map((x) => Object.assign({ label: x.label, amount: -x.amount, kind: 'discount' }, x.note ? { note: x.note } : {})));
  let discount = round2(R.sav.reduce((n, x) => n + x.amount, 0)); let applied = R.sav.length ? { type: R.sav[R.sav.length - 1].type, label: R.sav.map((x) => x.label).join(' + ') } : null;
  if (codeP && codeP.aff) applied = Object.assign(applied || {}, { type: 'affiliate', code: affRow.code, affiliate: affRow.user });
  // What a % reward or card comes off: what is still owed on the evaluation plan lines (Essential, Prime) after codes and bundles; never
  // Instant accounts (owner, Dec 2) and never add-ons (the card is "off your next account"). Codes issued by staff keep applying to the
  // whole order; free-account rewards (free_eval) are priced on their own below. The one basis for a typed code, a card picked automatically at the
  // cart and the same card priced again at pay (payments.js repriceCart passes it as coupon), so the quote and the charge agree.
  // Lineup A+ (owner, Dec 2026): a card code may be for one plan (meta.plan) or for the add-on lines (meta.lines 'addon'), and has a
  // dollar cap (meta.maxOff; a card code saved before caps: $10 per percent). A free add-on code (kind free_addon, meta.addon split90 |
  // feeBack | both) takes what that add-on still costs on ONE evaluation of the cart, the one where it is worth the most.
  const pctBase = (c) => { const left = round2(sub - discount); if (c.source === 'staff') return left; const m = c.meta || {};
    const on = (x) => isEvalPlan(cat, x.plan) && (!m.plan || planCovers(cat, m.plan, x.plan)) && (m.lines === 'addon' ? x.type === 'addon' && x.discountable !== false : x.type === 'base');
    return Math.min(left, round2(R.C.filter(on).reduce((t, x) => t + Number(x.rem || 0), 0))); };
  const capOf = (c) => { const m = c.meta || {}; return Number(m.maxOff) >= 1 ? Math.round(Number(m.maxOff)) : c.source === 'card' && c.kind === 'discount' ? Math.max(1, Math.round(Number(c.pct) * 10)) : 0; };
  const FREE_ADDON = { split90: ['split90'], feeBack: ['feeBack'], both: ['split90', 'feeBack'] };
  const addonWords = (k) => ({ split90: '90% Split', feeBack: 'Fee Back', both: '90% Split and Fee Back' })[k] || 'the add-on';
  const planWords = (id) => { const p = planDef(cat, id); return (p && (p.short || p.name)) || id; };
  // What a card or reward code takes off this cart, after codes and bundles: { d } or { d: 0, why } with the reason in the trader's words
  // A Comeback Pass code (kind comeback, packs_launch.useComeback): c.pct off ONE evaluation of exactly meta.plan and meta.size (the
  // plan id carries the route, 1-Step or 2-Step), the cart line where it is worth the most; the plan floor and the total cap below hold
  const backLine = (m) => { let best = null; norm.forEach((n, li) => { if (n.plan !== m.plan || Number(n.size) !== Number(m.size) || !isEvalPlan(cat, n.plan)) return; const b = R.C.find((x) => x.type === 'base' && x.li === li); const per = b ? Number(b.rem || 0) / n.qty : 0; if (per > 0 && (!best || per > best.per)) best = { li, per, floor: Number(b.floor || 0) / n.qty }; }); return best; };
  const cardTake = (c) => { const left = round2(sub - discount); const m = c.meta || {}; const cap = capOf(c); let d = 0;
    if (c.kind === 'comeback') { const b = backLine(m);
      if (!b) return { d: 0, why: `This Comeback Pass is for a new ${kLabel(Number(m.size) || 0)} ${require('./catalog').displayName(m.plan, { cat, route: true }) || planWords(m.plan)} evaluation. Add one to your cart to use it.` };
      d = Math.min(wholeTake(left, b.per * Number(c.pct) / 100, 0), b.per); }
    else if (c.kind === 'free_addon') { const want = FREE_ADDON[m.addon]; if (!want) return { d: 0, why: 'This card can\'t be used at checkout.' };
      let best = 0; norm.forEach((n, li) => { if (!isEvalPlan(cat, n.plan) || (m.plan && !planCovers(cat, m.plan, n.plan))) return; const ads = R.C.filter((x) => x.type === 'addon' && x.li === li && want.includes(x.aid)); if (ads.length !== want.length) return; const v = round2(ads.reduce((s, x) => s + Number(x.rem || 0) / n.qty, 0)); if (v > best) best = v; });
      if (!(best > 0)) return { d: 0, why: `This card makes ${addonWords(m.addon)} free on one ${m.plan ? planWords(m.plan) + ' ' : ''}evaluation. Add ${addonWords(m.addon)} to ${m.plan ? 'a ' + planWords(m.plan) : 'an'} evaluation in your cart to use it.` };
      d = Math.min(wholeTake(left, best, 0), left); }
    else { const base = pctBase(c);
      if (!(base > 0)) return { d: 0, why: m.lines === 'addon' ? `This card comes off add-ons (90% Split and Fee Back)${m.plan ? ' on ' + planWords(m.plan) + ' evaluations' : ''}. Add one to an evaluation in your cart to use it.` : m.plan ? `This card is for ${planWords(m.plan)} evaluations. Add one to your cart to use it.` : 'This reward is for evaluations. Add an evaluation to your cart to use it.' };
      d = Math.min(wholeTake(left, base * Number(c.pct) / 100, 0), base); }
    // the cap is whole dollars, so a capped line stays a whole-dollar price
    const capped = cap > 0 && d > cap; if (capped) d = cap;
    // Reward codes and pack cards follow the promotions' limits (owner, Dec 22 2026): no plan line goes below its minimum price
    // (Catalog floor) and the whole order never gets more than maxDiscountPct (CAP) off its list price. Staff-issued codes and
    // free-account rewards (free_eval, priced below) are not limited here.
    let limited = '';
    if (c.source !== 'staff' && d > 0) { const rm = cardRoom(c);
      if (!(rm.room >= 1)) return { d: 0, why: `Your order already has the most discount allowed (${rm.why === 'floor' ? 'the plan\'s minimum price' : CAP + '% off in total'}), so this ${c.source === 'card' ? 'card' : 'code'} can't take more off. Keep it for another order.` };
      if (d > rm.room) { d = rm.room; limited = rm.why; } }
    return { d: round2(d), capped: capped && !limited, cap, limited }; };
  // How much more a card or reward code may take off: { room (whole dollars), why: 'floor' | 'cap' (the one that binds) }
  function cardRoom(c) { const m = c.meta || {};
    const capRoom = Math.max(0, wDown(capMax() - discount));
    // a card on the plan lines: what those lines still cost above their minimum price (add-ons have no minimum)
    let floorRoom = Infinity;
    if (c.kind === 'comeback') { const b = backLine(m); floorRoom = b ? wDown(Math.max(0, b.per - wUp(b.floor))) : 0; }
    if (c.kind === 'discount' && m.lines !== 'addon') floorRoom = wDown(R.C.filter((x) => x.type === 'base' && isEvalPlan(cat, x.plan) && (!m.plan || planCovers(cat, m.plan, x.plan))).reduce((t, x) => t + Math.max(0, Number(x.rem || 0) - wUp(x.floor || 0)), 0));
    return floorRoom <= capRoom ? { room: floorRoom, why: 'floor' } : { room: capRoom, why: 'cap' }; }
  const cardLine = (c, t) => Object.assign({ label: c.label, amount: -t.d, kind: 'coupon' }, t.limited ? { note: t.limited === 'floor' ? 'Limited: a plan can\'t go below its minimum price' : `Limited: at most ${CAP}% off in total` } : t.capped ? { note: `Up to $${t.cap.toLocaleString('en-US')} off` } : {});
  // reward code from the rewards store (credits)
  let autoCard = false;
  if (coupon) {
    const c = await db.one("SELECT * FROM coupons WHERE upper(code)=upper($1) AND user_id=$2 AND (used=false OR $3)", [String(coupon).trim(), userId || 0, !!anyUse]); // anyUse: the caller already checked this order may use the code (payments.js repriceCart)
    if (!c) bad('That reward code is not valid.'); coupon = c.code;
    if (c.expires_at ? new Date(c.expires_at) < new Date() : new Date(c.created_at) < new Date(Date.now() - 90 * 86400000)) bad(c.expires_at ? 'That code has expired.' : 'That reward code has expired (codes last 90 days).');
    const left = round2(sub - discount);
    // a % reward or card ("10% Off Any Evaluation"): see pctBase
    if (c.kind === 'discount' || c.kind === 'free_addon' || c.kind === 'comeback') { const tk = cardTake(c); if (!(tk.d > 0)) bad(tk.why || 'This reward is for evaluations. Add an evaluation to your cart to use it.');
      discount += tk.d; lines.push(cardLine(c, tk)); }
    else if (c.kind === 'free_eval') { // one free account of the reward's size, on whichever cart line has that size
      const size = Number(c.size) || Number((c.meta || {}).size) || 25000; const fp = (c.meta || {}).plan; const li = norm.findIndex((x) => x.size === size && isEvalPlan(cat, x.plan) && (!fp || x.plan === fp));
      // a code with meta.plan (giveaway prizes, dc_giveaway.js) is for that exact plan and size only; codes without one work on any evaluation plan of the size
      if (li < 0 && fp) { const pd = planDef(cat, fp); bad(`This code is for the Free ${kLabel(size)} ${(pd && (pd.short || pd.name)) || fp} Evaluation.`); }
      if (li < 0) bad(`This reward is for a ${kLabel(size)} evaluation. Add one to your cart to use it.`);
      const b = R.C.find((x) => x.type === 'base' && x.li === li); const d = wholeTake(left, Math.min(left, b.rem / norm[li].qty), 0); discount += d; lines.push({ label: c.label, amount: -d, kind: 'coupon' }); }
    else if (c.kind === 'free_reset' || c.kind === 'reset_discount') bad('This code is for a reset. Use it when you reset an account.');
    else bad('This reward can\'t be used at checkout.');
    applied = { ...(applied || {}), coupon: c.code };
  } else if (userId && !noCard && (await require('./packs').enabled())) {
    // a card the trader saved for checkout comes off automatically: the one that takes the most off THIS cart (on the same basis as
    // a card typed or priced again at pay, cardTake), the one expiring first on a tie. A card that does not fit the cart is kept for later.
    const list = await db.all("SELECT * FROM coupons WHERE user_id=$1 AND used=false AND source='card' AND kind IN ('discount','free_addon','comeback') AND NOT (meta ? 'revoked') AND (expires_at IS NULL OR expires_at > now()) ORDER BY expires_at NULLS LAST, created_at, code", [userId]);
    let best = null; for (const cc of list) { const tk = cardTake(cc); if (tk.d > 0 && (!best || tk.d > best.tk.d)) best = { cc, tk }; }
    if (best) { const cc = best.cc; discount += best.tk.d; lines.push(cardLine(cc, best.tk)); applied = { ...(applied || {}), coupon: cc.code }; coupon = cc.code; autoCard = true; }
  }
  const total = Math.max(0, round2(sub - discount));
  // firstOnly: a discount for a first order only is in this price (checked again when the order is paid, payments.js settle)
  return { items: norm, lines, subtotal: sub, discount: round2(discount), total, applied, firstOnly: R.sav.some((x) => x.first), promo: beaten ? null : codeP && !codeP.aff ? codeP.code : affRow ? String(affRow.code).toUpperCase() : null, affiliate: affRow && !beaten ? affRow.user : null, coupon: coupon || null, autoCard, notes };
}

const ordCode = async (c) => 'FS-ORD-' + (await (c || db).one("SELECT nextval('seq_order') AS n")).n;
async function newAccountId(c, size) {
  for (;;) { const id = `FS-${size / 1000}K-${String(1000 + Math.floor(Math.random() * 9000))}`; if (!(await c.one('SELECT 1 FROM accounts WHERE id=$1', [id]))) return id; }
}
function simTraits(kind) {
  // Trader "skill" for the simulated feed. Tuned so roughly 15% of evaluations pass.
  const g = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  // Evaluations: about 15% pass. Funded: a fresh draw, about 30% reach a payout (published industry rates).
  const sk = kind === 'funded' ? -0.06 + g() * 0.2 : -0.14 + g() * 0.18;
  return { skill: round2(sk), vol: round2(0.75 + Math.random() * 0.5), activity: round2(0.6 + Math.random() * 0.35), seed: Math.floor(Math.random() * 1e9) };
}
// comp: the competition id, written with the row so a perps competition account opens its trade account as 'comp' (never passes)
// stage: 2 for the Phase 2 evaluation of a two-step plan (openPhase2, with the baked R.phase2Snap snapshot); anything else is 1
async function createAccount(c, { userId, orderId, plan, size, platform, addons, kind, parentId, rs, fees, comp, stage }) {
  const cat = await catalog(); const fee = fees || feesNow(cat, plan, size);
  let snap = rs || R.snapshot(cat, plan, size);
  const k = kind || (plan === 'instant' ? 'funded' : 'evaluation');
  const stg = Number(stage) === 2 && k === 'evaluation' ? 2 : 1;
  // Keep 100%: 100% split on the first 3 payouts, written into this account's rule snapshot (rules.keep100Snap), on every plan. On an
  // evaluation it goes into the evaluation's snapshot (its funded rules); the funded account opens from that snapshot (rs, passed in by
  // activateFunded, already carrying it) and a reset keeps the same row and snapshot. Only an account bought with it gets it; the add-on
  // stays on the account's add-on list for the dashboard and Back Office.
  if ((addons || []).includes(R.KEEP100.id)) { if (R.keep100Ok(planDef(cat, plan) || { id: plan })) { if (!(rs && rs.keep100)) snap = R.keep100Snap(snap); } else addons = addons.filter((x) => x !== R.KEEP100.id); }
  // Rule effects of other add-ons (catalog addons[id].fx, rules.addonFxSnap), applied once at purchase; a funded account opened from an
  // evaluation already has them in the snapshot it is given
  for (const x of addons || []) if (x !== R.KEEP100.id && !(snap.fx && snap.fx[x]) && cat.addons && cat.addons[x]) snap = R.addonFxSnap(snap, x, cat.addons[x]);
  const id = await newAccountId(c, size);
  const st = R.initialState(cat, { plan, size, kind: k, rs: snap });
  const freeResets = (addons || []).includes('reset') ? 1 : 0;
  // a perps account always trades on SkyX, whatever platform the caller passed (older carts, packs, competitions, mock data)
  const perps = R.isPerps(cat, { plan, size, rs: snap });
  const row = await c.one(`INSERT INTO accounts(id,user_id,order_id,parent_id,plan,size,platform,kind,phase,start_bal,balance,peak_eod,floor,cycle_profit_start,addons,free_resets,today_date,sim,funded_at,rs,fees,comp,stage)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,'active',$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) RETURNING *`,
  [id, userId, orderId || null, parentId || null, plan, size, perps ? TRADE_PLATFORM : platform || TRADE_PLATFORM, k, st.start_bal, st.balance, st.peak_eod, st.floor, st.cycle_profit_start, JSON.stringify(addons || []), freeResets, tradeDate(), simTraits(k), k === 'funded' ? new Date() : null, snap, fee ? JSON.stringify(fee) : null, comp || null, stg]);
  // SkyX: the trade account opens in this same transaction (a rollback leaves neither)
  if (perps) await require('./trade/bridge').openFor(c, row, { cat });
  // the account's History shows the split it was sold with (Keep 100%)
  if (snap.keep100 && !(rs && rs.keep100)) await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [null, 'account.keep100', id, { order: orderId || null, splitFirst: snap.o.funded.splitFirst, splitFirstCount: snap.o.funded.splitFirstCount, then: R.rulesFor(cat, { plan, size, kind: k, payout_count: 1e6, rs: snap }).split }]);
  // Discord role sync (server/discord.js) a few seconds after this commits (a new evaluation or funded account)
  require('./discord').syncSoon(userId);
  return id;
}

// Traders who switched In-App Notifications off (settings.nPush) get nothing new in the bell: the notice is kept as already read,
// so it is in their history if they switch the bell back on.
async function notify(c, userId, title, body, go = 'accounts') {
  await (c || db).q("INSERT INTO notifications(user_id,title,body,go,read) SELECT u.id,$2,$3,$4, COALESCE(u.settings->>'nPush','true')='false' FROM users u WHERE u.id=$1", [userId, title, body, go]);
}
async function points(c, userId, delta, label, kind) {
  if (!delta) return;
  await (c || db).q('INSERT INTO points_log(user_id,label,delta,kind) VALUES($1,$2,$3,$4)', [userId, label, delta, kind || (delta > 0 ? 'earned' : 'refund')]);
  await (c || db).q('UPDATE users SET points=points+$1 WHERE id=$2', [delta, userId]);
}
// A ban or a deletion of personal data stops everything the trader has running. Payouts nobody has started sending (requested, or
// failed) with no provider reference are denied, as for a refund: the held profit goes back to the account, the trader is told
// (note), payout.deny is logged, and their hold and first-approval entries are cleared as the Deny button does. Approved payouts,
// and any with a provider reference, may already be on their way: they are left to Finance (left), with a staff note and an alert.
// Then every open account closes. Logged on each account (its History) and once on the trader (profile log).
const DENY_ON_CLOSE = ['requested', 'failed'];
// breach_reason of an account closeTrader closed: Finance can still Mark Sent a payout it left (payStop, opt.closedOk)
const CLOSED_BY_FS = 'Account closed by FundedSky';
async function closeTrader(actorId, userId, why, note) {
  const denied = []; const left = [];
  for (const p of await db.all('SELECT code, status, provider_ref FROM payouts WHERE user_id=$1 AND status = ANY($2) ORDER BY id', [userId, OPEN_PAY])) {
    if (!DENY_ON_CLOSE.includes(p.status) || p.provider_ref) { left.push(p.code); continue; }
    // denyOnly: checked again under the payout's row lock, so one approved in the meantime is left alone
    try { await reviewPayout(actorId, p.code, 'deny', note, null, { denyOnly: DENY_ON_CLOSE, closing: true }); denied.push(p.code); } catch (e) { left.push(p.code); console.error('close trader payout', p.code, e.message); } }
  if (denied.length) await db.q("UPDATE kv SET v = v - $1::text[], updated_at=now() WHERE k IN ('store.risk.payhold', 'payout.firstok')", [denied]);
  if (left.length) { const u = await db.one('SELECT tid FROM users WHERE id=$1', [userId]); const msg = `${why}. Not denied automatically, check with Finance: ${left.join(', ')} (approved or already with the payout provider).`;
    await db.q("INSERT INTO kv(k,v) VALUES($1, jsonb_build_array($2::jsonb)) ON CONFLICT (k) DO UPDATE SET v = kv.v || $2::jsonb", ['note.user.' + userId, JSON.stringify({ by: 'System', at: new Date().toISOString(), body: msg })]);
    require('./integrations').alert('payout', `:warning: ${u ? u.tid : 'A trader'} was closed (${why}). Payouts left for Finance to send or deny: ${left.join(', ')}`).catch(() => {}); }
  // SkyX (perps) accounts close through the engine (perpsw.close; the bridge mirrors phase and breach_reason), never here
  const PW = require('./perpsw'); const perps = [...(await PW.tradeMap((await db.all("SELECT id FROM accounts WHERE user_id=$1 AND phase IN ('active','passed','review')", [userId])).map((x) => x.id))).keys()];
  const closed = (await db.all("UPDATE accounts SET phase='closed', closed_at=now(), breach_reason=$2 WHERE user_id=$1 AND phase IN ('active','passed','review') AND NOT (id = ANY($3)) RETURNING id", [userId, CLOSED_BY_FS, perps])).map((x) => x.id);
  const notClosed = []; const queued = [];
  // queued: a Trading Engine account the engine has not confirmed closed yet; server/pte/control.js keeps retrying and alerts risk
  for (const id of perps) { try { const r = await PW.close(id, { reason: CLOSED_BY_FS, actor: actorId }); if (r && r.status === 'closed' && !r.already) closed.push(id); else if (r && r.queued) queued.push(id); }
    catch (e) { notClosed.push(id); console.error('close trader account', id, e.message); require('./integrations').alert('payout', `:warning: ${id} (SkyX) could not be closed (${e.message}). Close it by hand.`).catch(() => {}); } }
  for (const id of closed) await audit(actorId, 'account.close', id, { reason: why });
  require('./discord').syncSoon(userId);
  if (closed.length || denied.length || left.length || queued.length || notClosed.length) await db.q('INSERT INTO audit(actor_id,action,target,meta) SELECT $1, $2, tid, $4 FROM users WHERE id=$3', [actorId || null, 'user.accounts_closed', userId, Object.assign({ reason: why, closed, denied, left }, notClosed.length ? { notClosed } : {}, queued.length ? { queued } : {})]);
  return { closed, denied, left, notClosed };
}
// What changed between two saved values, for the audit log: { changes: { key: { from, to } } } for top-level keys (list items by
// their id, else their place), the same shape as integration.update; values are cut to 160 characters, at most 25 keys
const shortVal = (v) => { if (v === undefined) return null; const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > 160 ? s.slice(0, 157) + '...' : s; };
function changeOf(before, after) {
  const key = (x, i) => (x && typeof x === 'object' && (x.id != null || x.key != null) ? String(x.id != null ? x.id : x.key) : String(i));
  const asMap = (v) => (Array.isArray(v) ? Object.fromEntries(v.map((x, i) => [key(x, i), x])) : v && typeof v === 'object' ? v : v === undefined || v === null ? {} : { value: v });
  const A = asMap(before); const B = asMap(after); const ks = [...new Set([...Object.keys(A), ...Object.keys(B)])].filter((k) => JSON.stringify(A[k]) !== JSON.stringify(B[k]));
  return { changes: Object.fromEntries(ks.slice(0, 25).map((k) => [k, { from: shortVal(A[k]), to: shortVal(B[k]) }])), more: ks.length > 25 ? ks.length - 25 : undefined };
}
async function audit(actorId, action, target, meta) {
  await db.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actorId || null, action, target || '', meta || {}]);
}

// "Your account <id> is ready": the bell and the 'ready' email of a newly bought account (fulfilOrder; for an engine account,
// server/pte/opening.js once the engine has opened it). In c; the email is queued by mail.t as before.
async function readyNote(c, userId, id, cat) {
  cat = cat || await catalog();
  const ac = await c.one('SELECT plan, size, platform, kind FROM accounts WHERE id=$1', [id]); if (!ac) return false;
  const lv = await require('./fills').loginVars(ac.platform, id, c); // while the platform connection is not live, the login comes later by email (SkyX: open it)
  await notify(c, userId, `Your account ${id} is ready`, `${lv.platform_live && !lv.trade_acct ? 'Log in to your platform and place your first trade.' : lv.login_note} Your rules are on the account page.`, 'account?acct=' + id);
  const two = ac.kind === 'evaluation' && R.isTwoStep(cat, { plan: ac.plan, size: ac.size }); const CA = require('./catalog');
  // a 2-Step evaluation is named ("Your $50K Classic 2-Step evaluation") and says Phase 2 opens on its own after Phase 1
  M('ready', userId, Object.assign({ acct_kind: ac.kind === 'funded' ? 'Instant account' : two ? CA.displayName(ac.plan, { cat }) + ' evaluation' : 'evaluation', rules_line: ac.kind === 'funded' ? 'Your rules are on your dashboard.' : two ? 'This is Phase 1. Pass it and your Phase 2 account opens on its own. Your rules are on your dashboard.' : 'Your rules are on your dashboard and stay the same until you pass.', account: id, plan: two ? CA.displayName(ac.plan, { cat }) : await pName(ac.plan), size: kLabel(ac.size), platform: ac.platform, login: id, server: 'FundedSky Simulated Feed', balance: money(ac.size), url: require('./auth').BASE() + '/app#account?acct=' + id }, lv));
  return true;
}

// Fulfil a paid order (idempotent). The order row is locked for the whole transaction and meta.fulfilled is set in it, so two callers
// at once (the payment path and the automations sweep, payments.sweepUnfulfilled) fulfil it once. Only a paid order is fulfilled.
// already: true when this call did nothing (fulfilled before, or not paid), so the caller skips the receipt and alerts.
async function fulfilOrder(orderId) {
  return db.tx(async (c) => {
    const o = await c.one('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [orderId]);
    if (!o) return null;
    if ((o.meta || {}).fulfilled || o.status !== 'paid') return { ...o, accounts: ((o.meta || {}).accounts) || [], already: true };
    const cat = await catalog(); const made = [];
    if (o.kind === 'evaluation' || o.kind === 'instant' || o.kind === 'mixed') {
      for (const it of o.items) for (let i = 0; i < it.qty; i++) {
        made.push(await createAccount(c, { userId: o.user_id, orderId: o.id, plan: it.plan, size: it.size, platform: it.platform, addons: it.addons, fees: it.unit != null && it.activation != null ? { price: Number(it.unit), activation: Number(it.activation), reset: Number(it.reset) } : undefined }));
      }
      // "Your account is ready" (bell and email, readyNote). An engine (PTE) account is not open yet at purchase: its bell and email
      // go when the engine has opened it (server/pte/opening.js bells, marked here by the audit row pte.ready.deferred)
      for (const id of made) {
        const eng = await c.one('SELECT engine FROM accounts WHERE id=$1', [id]);
        if (eng && eng.engine === 'pte') { await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['pte.ready.deferred', id, JSON.stringify({ order: o.code })]); continue; }
        await readyNote(c, o.user_id, id, cat);
      }
    } else if (o.kind === 'reset') {
      await resetAccount(c, o.meta.account, o.user_id, o.total, o.meta.addons);
      made.push(o.meta.account);
    } else if (o.kind === 'activation') {
      made.push(await activateFunded(c, o.meta.account, o.user_id, o.id));
    } else if (o.kind === 'credits') {
      await require('./packs').fulfilCredits(c, o);
      await require('./affiliates').onPaid(c, o, module.exports);
      await c.q("UPDATE orders SET meta = meta || $2 WHERE id=$1", [o.id, JSON.stringify({ fulfilled: true, accounts: [] })]);
      return { ...o, accounts: [] };
    }
    // free packs for orders with several accounts (Back Office › Packs › Checkout Rewards)
    if (made.length && (o.kind === 'evaluation' || o.kind === 'instant' || o.kind === 'mixed')) await require('./packs').grantForOrder(c, o);
    // the order's one-use code is used up now (it was held for this order when the order was created)
    if (o.meta && o.meta.coupon) await c.q('UPDATE coupons SET used=true, order_id=$2 WHERE code=$1 AND used=false AND (order_id IS NULL OR order_id=$2)', [o.meta.coupon, o.id]);
    // where the accounts came from, for stats: bought with a Comeback Pass (perks.comeback) or for nothing (perks.free)
    if (made.length && (o.kind === 'evaluation' || o.kind === 'instant' || o.kind === 'mixed')) await require('./packs_launch').onFulfil(c, o, made);
    // credits back on a purchase: earnPerDollar credits per $1 (Back Office › Packs › rules; 100 credits = $1)
    const per = Math.max(0, Number(((await require('./packs').config()).rules || {}).earnPerDollar) || 1); const pts = Math.floor(Number(o.total) * per);
    await points(c, o.user_id, pts, o.kind === 'reset' ? 'Reset ' + o.meta.account : o.kind === 'activation' ? 'Activation Fee' : 'Bought ' + o.items.map((x) => kLabel(x.size)).join(', ') + ' account' + (made.length > 1 ? 's' : ''));
    // who earns from this order: an affiliate's commission or the referrer's one-time reward (server/affiliates.js)
    await require('./affiliates').onPaid(c, o, module.exports);
    await c.q("UPDATE orders SET meta = meta || $2 WHERE id=$1", [o.id, JSON.stringify({ fulfilled: true, accounts: made, earned: pts })]);
    return { ...o, accounts: made };
  });
}

const PERPS_NO_RESET = 'SkyX evaluations cannot be reset. Start a new evaluation from the plans page instead.';
// addons: add-ons bought with the reset (reset checkout). 'reset' adds one free reset to the account, 'daily' turns on Daily Payouts.
async function resetAccount(c, accountId, userId, paid = 0, addons = []) {
  const a = await c.one('SELECT * FROM accounts WHERE id=$1 AND user_id=$2 FOR UPDATE', [accountId, userId]);
  if (!a) bad('Account not found', 404);
  if (a.kind !== 'evaluation') bad('Only evaluations can be reset.');
  // SkyX (perps) accounts have no resets: refused on every path (checkout, a free reset, a reset card, staff)
  if (R.isPerps(await catalog(), a) || await c.one('SELECT 1 FROM trade_accounts WHERE fs_account=$1', [a.id])) bad(PERPS_NO_RESET);
  // every way to reset (checkout, a free reset, a reset card) comes through here: competition accounts and accounts closed by
  // FundedSky (risk review, ban, chargeback) are never brought back by a reset; only Risk can reinstate them
  if (a.comp) bad('Competition accounts cannot be reset.');
  if (!['active', 'breached'].includes(a.phase) || (a.sim && a.sim.staffClosed)) bad('This account was closed by FundedSky and cannot be reset. Contact support with questions.');
  const cat = await catalog(); const st = R.initialState(cat, a);
  await c.q(`UPDATE accounts SET phase='active', balance=$2, peak_eod=$3, floor=$4, today_pnl=0, halted_today=false, days_traded=0, best_day=0, breach_reason=NULL, breached_at=NULL, reset_count=reset_count+1, reset_at=now(), scalp_profit=0, cycle_scalp=0, last_trade_at=now(), today_date=$5, steps='{}' WHERE id=$1`,
    [a.id, st.balance, st.peak_eod, st.floor, tradeDate()]);
  { const got = [...new Set(Array.isArray(addons) ? addons : [])]; const keep = [...new Set((a.addons || []).concat(got.filter((x) => x === 'daily' || x === 'reset')))];
    if (got.includes('reset') || keep.length !== (a.addons || []).length) await c.q('UPDATE accounts SET free_resets=free_resets+$2, addons=$3 WHERE id=$1', [a.id, got.includes('reset') ? 1 : 0, JSON.stringify(keep)]); }
  // The attempt that just ended keeps its Journal history: its trades and days move to trades_reset / days_reset (attempt 1 is the
  // first try). A day that was traded but not closed yet (reset the same day) is kept with the P&L it had at the reset.
  { const att = (a.reset_count || 0) + 1;
    if (a.today_date && !(await c.one('SELECT 1 FROM days WHERE account_id=$1 AND day=$2', [a.id, a.today_date]))) {
      const n = (await c.one('SELECT count(*)::int n FROM trades WHERE account_id=$1 AND day=$2', [a.id, a.today_date])).n;
      if (n || Number(a.today_pnl)) await c.q('INSERT INTO days_reset(account_id,attempt,day,pnl,n_trades,eod_balance,floor,closed) VALUES($1,$2,$3,$4,$5,$6,$7,false) ON CONFLICT DO NOTHING', [a.id, att, a.today_date, Number(a.today_pnl) || 0, n, a.balance, a.floor]);
    }
    await c.q('INSERT INTO days_reset(account_id,attempt,day,pnl,n_trades,eod_balance,floor,closed) SELECT account_id,$2,day,pnl,n_trades,eod_balance,floor,closed FROM days WHERE account_id=$1 ON CONFLICT DO NOTHING', [a.id, att]);
    await c.q('INSERT INTO trades_reset(id,account_id,attempt,ts,day,instrument,side,qty,pnl,hold_min,tag,note) SELECT id,account_id,$2,ts,day,instrument,side,qty,pnl,hold_min,tag,note FROM trades WHERE account_id=$1 ON CONFLICT (id) DO NOTHING', [a.id, att]); }
  await c.q('DELETE FROM days WHERE account_id=$1', [a.id]);
  await c.q('DELETE FROM trades WHERE account_id=$1', [a.id]);
  await notify(c, userId, `${a.id} has been reset`, 'Fresh balance, same rules. Good luck.', 'account?acct=' + a.id);
  M('resetdone', userId, { account: a.id, plan: await pName(a.plan), size: kLabel(a.size), platform: a.platform, balance: money(st.balance), paid: Number(paid) > 0 ? money(paid) : 'Free', url: require('./auth').BASE() + '/app#account?acct=' + a.id });
}

// Passed evaluation -> funded account (Prime after agreement; Essential after activation fee)
// opt.staff: a staff member opened it (Back Office Fund): refusals are worded for staff
async function activateFunded(c, accountId, userId, orderId, opt) {
  const cat0 = await catalog();
  const a = await c.one('SELECT * FROM accounts WHERE id=$1 AND user_id=$2 FOR UPDATE', [accountId, userId]);
  if (!a) bad('Account not found', 404);
  // Phase 1 of a two-step never opens a funded account (its pass opens Phase 2: openPhase2)
  if (isPhase1(cat0, a)) bad(PHASE1.fund(opt && opt.staff));
  if (a.phase !== 'passed') bad('This account has not passed yet.');
  const existing = await c.one('SELECT id FROM accounts WHERE parent_id=$1', [a.id]);
  if (existing) return existing.id;
  // the per-trader funded cap (catalog traderCaps.funded) holds for every way a funded account opens: the agreement, the paid
  // activation fee, staff Fund (which checks first, in staff words) and seeding. Over it, nothing opens and the reason is given.
  // a paid activation order was already checked before payment (payments.js); fulfilling it never fails on the cap afterwards
  if (!orderId) await require('./payments').checkCaps(userId, [{ plan: a.plan, size: a.size, qty: 1, kind: 'funded' }], cat0, { q: c, staff: !!(opt && opt.staff) });
  // the add-ons bought with the evaluation carry over (rules.carriedAddons: Daily Payouts on older accounts, Keep 100%, any add-on
  // with rule effects); their effects are already in the evaluation's snapshot (a.rs), which the funded account opens with
  const id = await createAccount(c, { userId, orderId, plan: a.plan, size: a.size, platform: a.platform, addons: R.carriedAddons(a.addons), kind: 'funded', parentId: a.id, rs: a.rs || undefined, fees: a.fees || feesOf(cat0, a) });
  const steps = { ...(a.steps || {}), funded: new Date().toISOString(), ...(orderId ? { activation: new Date().toISOString() } : {}) };
  await c.q("UPDATE accounts SET phase='closed', closed_at=now(), steps=$2 WHERE id=$1", [a.id, steps]);
  await c.q('UPDATE accounts SET steps=$2 WHERE id=$1', [id, steps]);
  // Discord (server/discord.js): the Funded Trader role, and the Just Funded post, a few seconds after this commits. An engine
  // account is not open yet here: its post goes from fundedNote, once the engine has opened it (LEG engine-v1 review item 2)
  { const DC = require('./discord'); const e = await c.one('SELECT engine FROM accounts WHERE id=$1', [id]); if (!e || e.engine !== 'pte') DC.fundedSoon(id); DC.syncSoon(userId); }
  // A funded account opened on the engine (server/pte/switch.js rule 0, kv pte.funded on) is queued, not open yet: the trader hears
  // now that it is being opened; "You're funded" (the bell and the 'funded' email, fundedNote) goes once the engine has opened it
  // (server/pte/opening.js bells, marked by the audit row pte.funded.deferred), as openPhase2 does with pte.phase2.deferred.
  const b = await c.one('SELECT engine FROM accounts WHERE id=$1', [id]);
  if (b && b.engine === 'pte') {
    await notify(c, userId, `Your funded account ${id} is being opened`, `You passed ${a.id}. Your ${kLabel(a.size)} funded account ${id} is being opened on SkyX. We will tell you here as soon as it is ready. You do not need to do anything.`, 'account?acct=' + id);
    // pte.funded.deferred on the funded account (opening.js reads it); pte.funded.promoted on the evaluation, whose History then says
    // which engine account its funded account is (the evaluation's own engine account is left as it is: frozen, never reused)
    const pm = JSON.stringify({ evaluation: a.id, funded: id });
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3),(NULL,$4,$5,$3)', ['pte.funded.deferred', id, pm, 'pte.funded.promoted', a.id]);
    return id;
  }
  const send = await fundedNote(c, userId, id, { a });
  if (send) send();
  return id;
}
// a staff note as its own sentence in a bell: ends with a full stop (or its own ? or !)
const sentence = (s) => { const t = String(s || '').trim().replace(/[,;:]+$/, ''); return !t || /[.!?…]["')\]]*$/.test(t) ? t : t + '.'; };
// "You're funded": the bell (in c) and the 'funded' email (the returned function; activateFunded calls it at once, server/pte/opening.js
// after its commit). The funded account's rules are read from the evaluation it came from (its snapshot), as activateFunded always did.
// opt.a: that evaluation row when the caller already has it. -> the email function, or null when the account is not found.
async function fundedNote(c, userId, id, opt = {}) {
  const f = await c.one('SELECT id, parent_id, engine FROM accounts WHERE id=$1 AND user_id=$2', [id, userId]); if (!f) return null;
  // the engine account is open now (server/pte/opening.js): the Just Funded post that activateFunded held back (after this commits)
  if (f.engine === 'pte') require('./discord').fundedSoon(id);
  const a = opt.a || (f.parent_id ? await c.one('SELECT * FROM accounts WHERE id=$1', [f.parent_id]) : null); if (!a) return null;
  const lv = await require('./fills').loginVars(a.platform, id, c);
  // the new funded account's own rules (its plan's funded rule set, kept from the evaluation's snapshot)
  const fr = R.fundedOf(await catalog(), a);
  const frSplit = R.splitText(fr); const fwd = fr.daily ? 1 : (fr.winDays || 5);
  const vars = Object.assign({ account: id, plan: await pName(a.plan), size: kLabel(a.size), platform: a.platform, login: id, split: frSplit, url: require('./auth').BASE() + '/app#account?acct=' + id }, lv);
  await notify(c, userId, `You're funded: ${id}`, `Your ${kLabel(a.size)} funded account is live. Payouts start after ${fwd} profitable ${fwd === 1 ? 'day' : 'days'}.${lv.platform_live && !lv.trade_acct ? '' : ' ' + lv.login_note}`, 'account?acct=' + id);
  return () => M('funded', userId, vars);
}

// ---------- Two-step evaluations (docs/plans/two-step-plan.md section 3) ----------
// Phase 1: an evaluation of a two-step plan at stage 1 (R.isTwoStep && R.stageOf 1). Its pass opens Phase 2 (openPhase2); it never
// signs the funded agreement, opens a funded account or takes a payout. The same test everywhere: the agreement (signAgreement,
// agreementReady, payments.createActivationOrder, automations' reminders), funding (activateFunded, fundState, staffFund) and payouts
// (requestPayout). kind 'evaluation' is part of it: a funded account from a two-step is two-step too, and must still be paid.
const isPhase1 = (cat, a) => !!a && a.kind === 'evaluation' && R.isTwoStep(cat, a) && R.stageOf(a) === 1;
const PHASE1 = {
  agreement: 'This is Phase 1 of a 2-Step evaluation. There is no agreement to sign yet: pass Phase 2 first.',
  fund: (staff) => (staff ? 'This is Phase 1 of a 2-Step evaluation. It cannot be funded: its pass opens Phase 2, and the funded account comes after Phase 2 passes.' : 'This is Phase 1 of a 2-Step evaluation. Pass Phase 2 to get your funded account.'),
  payout: 'This is Phase 1 of a 2-Step evaluation. Payouts start on the funded account, after you pass Phase 2.'
};
// Phase 1 passed -> its Phase 2: a new evaluation account (same trader, plan, size, order, fees and add-ons; stage 2; the baked
// R.phase2Snap snapshot of Phase 1's own snapshot, so later catalog edits and Phase 1's add-on effects carry as sold; Risk overrides
// (accounts.ovr) are not copied), opened on SkyX in this transaction (createAccount -> bridge.openFor). Phase 1 closes with
// steps.phase2; Phase 2's steps are { root: Phase 1 id, phase1: {...} } (rules.cbFor follows root, and activateFunded copies steps to
// the funded account). Phase 1 keeps passed_at empty (bridge.mirror): the Passed certificate, the 500 credits, the Passed and
// Agreement emails and the team alert are for the final pass only (owner decision 7); here: the bell, and the 'phase2' email when
// that template exists (mail.sendT skips a missing one). No traderCaps check: Phase 2 replaces Phase 1.
// Idempotent: Phase 1's row is locked, and a child already there is returned ({ id, created: false }), so a retried outbox row, the
// sweep (bridge.openMissingPhase2) and staff all open one Phase 2. c: the caller's transaction (null: its own). opt.after: functions
// to run after the caller commits (the outbox); without c they run after this call's own commit. opt.why, opt.actor: the audit row.
async function openPhase2(c, phase1, opt = {}) {
  if (!c) {
    const after = []; const r = await db.tx((t) => openPhase2(t, phase1, Object.assign({}, opt, { after })));
    for (const f of after) { try { await f(); } catch (e) { console.error('openPhase2 after', e.message); } }
    return r;
  }
  const cat = await catalog(); const pid = String(phase1 && typeof phase1 === 'object' ? phase1.id : phase1 || '');
  // The order that bought the chain, locked (FOR SHARE) before Phase 1, in the same order as payments.disputeClosed (order, then
  // accounts): a refund's claim or a chargeback's mark waits for this transaction, and this one sees theirs once they commit.
  const a0 = await c.one('SELECT id, order_id, parent_id, steps FROM accounts WHERE id=$1', [pid]); if (!a0) bad('Account not found', 404);
  const ordId = await rootOrderId(c, a0);
  const ord = ordId ? await c.one('SELECT id, code, status, meta FROM orders WHERE id=$1 FOR SHARE', [ordId]) : null;
  const a = await c.one('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [pid]); if (!a) bad('Account not found', 404);
  const kid = await c.one('SELECT id FROM accounts WHERE parent_id=$1 ORDER BY created_at LIMIT 1', [a.id]);
  if (kid) return { id: kid.id, created: false };
  if (!isPhase1(cat, a)) bad('Only Phase 1 of a 2-Step evaluation opens a Phase 2.');
  if (a.phase !== 'passed') bad('Phase 1 has not passed yet.');
  // The money for this evaluation went back, or is going back: no Phase 2 (phase2Stop)
  const stop = phase2Stop(ord);
  if (stop) return phase2Blocked(c, a, ord, stop, opt);
  const now = new Date().toISOString(); const st1 = a.steps || {}; const passedAt = st1.passed || now;
  const ta1 = await c.one('SELECT id FROM trade_accounts WHERE fs_account=$1', [a.id]);
  const id = await createAccount(c, { userId: a.user_id, orderId: a.order_id, plan: a.plan, size: a.size, platform: a.platform, addons: a.addons || [], kind: 'evaluation', stage: 2,
    parentId: a.id, rs: R.phase2Snap(a.rs || R.snapshot(cat, a.plan, a.size)), fees: a.fees || feesOf(cat, a) });
  const phase1Log = { id: a.id, passed_at: passedAt, balance: round2(a.balance), start: round2(a.start_bal), days_traded: a.days_traded || 0, best_day: round2(a.best_day || 0), trade: ta1 ? 'T' + ta1.id : null };
  await c.q('UPDATE accounts SET steps=$2 WHERE id=$1', [id, { root: a.id, phase1: phase1Log, started: now }]);
  await c.q("UPDATE accounts SET phase='closed', closed_at=now(), steps=$2 WHERE id=$1", [a.id, Object.assign({}, st1, { passed: passedAt, phase2: id })]);
  const meta = { phase1: a.id, phase2: id, via: opt.why || 'pass', balance: round2(a.balance) };
  await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4),($1,$2,$5,$4)', [opt.actor || null, 'account.phase2', a.id, meta, id]);
  const b = await c.one('SELECT * FROM accounts WHERE id=$1', [id]); const tgt = R.rulesFor(cat, b).target;
  // An engine (PTE) Phase 2 is not open yet: it is queued for the engine (server/pte/provision.js). The trader hears they passed now;
  // "Phase 2 is open" (the bell and the 'phase2' email, phase2Note) goes once the engine has opened it (server/pte/opening.js bells,
  // marked by the audit row pte.phase2.deferred), as fulfilOrder does with pte.ready.deferred.
  if (b.engine === 'pte') {
    await notify(c, a.user_id, `You passed Phase 1 of ${a.id}`, `Your Phase 2 account ${id} is being opened on SkyX. We will tell you here as soon as it is ready. You do not need to do anything.`, 'account?acct=' + id);
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['pte.phase2.deferred', id, JSON.stringify({ phase1: a.id })]);
    return { id, created: true };
  }
  await notify(c, a.user_id, `You passed Phase 1 of ${a.id}`, `Your Phase 2 account ${id} is open on SkyX.${tgt > 0 ? ` Reach the ${money(tgt)} Phase 2 target to get funded.` : ''}`, 'account?acct=' + id);
  const vars = await phase2Vars(cat, a, b);
  const send = () => M('phase2', a.user_id, vars);
  if (Array.isArray(opt.after)) opt.after.push(send); else send();
  return { id, created: true };
}
// 'phase2' email (emaildefs.json E.phase2); these vars are its contract. dll and max_loss: Phase 2's own limits (its baked snapshot,
// which may differ from Phase 1's); dll is empty when the plan has no daily loss limit. mail.fillVars makes limits_line from them.
// a: Phase 1's row (id, plan, size), b: Phase 2's row.
async function phase2Vars(cat, a, b) {
  const rr2 = R.rulesFor(cat, b); const tgt = rr2.target;
  return { account: b.id, phase1: a.id, plan: await pName(a.plan), size: kLabel(a.size), target: tgt > 0 ? money(tgt) : '',
    dll: !rr2.dllOff && Number(rr2.dll) > 0 ? money(rr2.dll) : '', max_loss: Number(rr2.maxLoss) > 0 ? money(rr2.maxLoss) : '', url: require('./auth').BASE() + '/app#account?acct=' + b.id };
}
// "Phase 2 is open" for an engine Phase 2 once the engine has opened it (server/pte/opening.js bells): the bell in c, and the 'phase2'
// email as a function for the caller to run after its commit. -> the send function, or null (no such Phase 2)
async function phase2Note(c, userId, id) {
  const b = await c.one('SELECT * FROM accounts WHERE id=$1', [id]); if (!b || !b.parent_id) return null;
  const a = await c.one('SELECT id, plan, size FROM accounts WHERE id=$1', [b.parent_id]); if (!a) return null;
  const cat = await catalog(); const tgt = R.rulesFor(cat, b).target;
  await notify(c, userId, `Your Phase 2 account ${id} is ready`, `It is open on SkyX now.${tgt > 0 ? ` Reach the ${money(tgt)} Phase 2 target to get funded.` : ''} Your rules are on the account page.`, 'account?acct=' + id);
  const vars = await phase2Vars(cat, a, b);
  return () => M('phase2', userId, vars);
}

// The order a two-step chain was bought with: the account's own order_id, else its Phase 1's (steps.root) or parent's
async function rootOrderId(c, a) {
  let x = a;
  for (let i = 0; x && i < 3; i++) {
    if (x.order_id) return x.order_id;
    const up = (x.steps && x.steps.root) || x.parent_id; if (!up || up === x.id) return null;
    x = await c.one('SELECT id, order_id, parent_id, steps FROM accounts WHERE id=$1', [up]);
  }
  return null;
}
// Why the order stops a Phase 2 from opening, or null. final: the money is back for good (refunded, a lost or accepted chargeback).
// Not final (a refund being sent, an open chargeback): the refund or the dispute may still go the other way (a refused refund puts
// the order back to paid, a won dispute unpauses), so Phase 1 is left passed and the sweep tries again later; the refund or the lost
// chargeback closes Phase 1 itself (it is one of accountsForOrder's accounts).
function phase2Stop(o) {
  if (!o) return null; const cb = (o.meta && o.meta.chargeback) || '';
  if (o.status === 'refunded') return { why: 'refunded', final: true, text: `order ${o.code} was refunded`, reason: 'Order refunded' };
  if (['lost', 'accepted'].includes(cb)) return { why: 'chargeback_' + cb, final: true, text: `order ${o.code} was charged back (${cb})`, reason: 'Chargeback' };
  if (o.status === 'refunding') return { why: 'refunding', final: false, text: `order ${o.code} is being refunded` };
  if (cb === 'open') return { why: 'chargeback_open', final: false, text: `order ${o.code} has an open chargeback` };
  return null;
}
// Phase 1 passed but its order's money went back: no Phase 2. Final: Phase 1 closes (here, and on SkyX after the commit,
// which tells the trader with the usual Account Closed bell and email). Not final: Phase 1 stays passed. Either way one audit row
// (account.phase2.blocked, once per account and reason) and one risk alert for staff.
async function phase2Blocked(c, a, ord, stop, opt) {
  const seen = await c.one("SELECT 1 FROM audit WHERE action='account.phase2.blocked' AND target=$1 AND meta->>'why'=$2 LIMIT 1", [a.id, stop.why]);
  if (stop.final) await c.q("UPDATE accounts SET phase='closed', closed_at=now(), breach_reason=$2 WHERE id=$1", [a.id, stop.reason]);
  if (!seen || stop.final) await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [opt.actor || null, 'account.phase2.blocked', a.id, { why: stop.why, order: ord.code, closed: stop.final, via: opt.why || 'pass' }]);
  const later = [];
  if (stop.final) later.push(() => require('./perpsw').close(a.id, { reason: stop.reason, key: 'phase2-blocked:' + a.id, actor: opt.actor || null }).catch((e) => require('./integrations').alert('risk', `:warning: Closing ${a.id} on SkyX failed after its order's money went back: ${e && e.message}. Close it by hand.`).catch(() => {})));
  if (!seen || stop.final) later.push(() => require('./integrations').alert('risk', `:warning: Phase 2 not opened for ${a.id}: ${stop.text}. ${stop.final ? 'Phase 1 is closed.' : 'Phase 1 stays passed; Phase 2 opens if the refund is refused or the dispute is won.'}`).catch(() => {}));
  // no after list: run once this call returns (the engine close waits for the caller's lock on Phase 1, never inside it)
  if (Array.isArray(opt.after)) opt.after.push(...later); else setImmediate(() => later.forEach((f) => Promise.resolve().then(f).catch((e) => console.error('phase2 blocked', a.id, e && e.message))));
  return { id: null, created: false, blocked: stop.why, closed: stop.final };
}

// "Your funded agreement is ready": once the evaluation is passed. No identity check here or at signing: verified KYC is needed
// before the first payout (requestPayout, and again at approval in reviewPayout).
// It quotes the funded account this evaluation will open, from its purchase snapshot (rules.fundedOf), not today's catalog.
async function agreementReady(c, a) {
  const cat = await catalog();
  if (isPhase1(cat, a)) { console.log(`[core] ${a.id} is Phase 1 of a 2-Step: no agreement email`); return; }
  M('agreement', a.user_id, Object.assign({ account: a.id, url: require('./auth').BASE() + '/app#account?acct=' + a.id }, require('./fills').agreementVars(cat, a)));
}
async function signAgreement(userId, accountId) {
  return db.tx(async (c) => {
    const a = await c.one('SELECT * FROM accounts WHERE id=$1 AND user_id=$2 FOR UPDATE', [accountId, userId]);
    if (a && isPhase1(await catalog(), a)) bad(PHASE1.agreement);
    if (!a || a.phase !== 'passed') bad('This account is not waiting for an agreement.');
    const steps = { ...(a.steps || {}), agreement: new Date().toISOString() };
    await c.q('UPDATE accounts SET steps=$2 WHERE id=$1', [a.id, steps]);
    await c.q("UPDATE users SET agreements = agreements || $2 WHERE id=$1", [userId, JSON.stringify({ funded: new Date().toISOString() })]);
    const cat = await catalog(); const ord = a.order_id ? await c.one('SELECT items FROM orders WHERE id=$1', [a.order_id]) : null; const fee = feesOf(cat, a, ord).activation;
    // the trader's signature is in the audit log (the account's History), with the funded account it opened or the fee still due
    if (!fee) { const id = await activateFunded(c, a.id, userId, null); await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [userId, 'account.agreement', a.id, { by: 'trader', funded: id }]); return { funded: id }; }
    if (!(a.steps && a.steps.agreement)) await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [userId, 'account.agreement', a.id, { by: 'trader', fee }]);
    if (!(a.steps && a.steps.agreement)) M('actfee', userId, { account: a.id, plan: await pName(a.plan), size: kLabel(a.size), fee: money(fee), url: require('./auth').BASE() + '/app#account?acct=' + a.id });
    // the bell too (the same words as the dashboard's Pay Activation Fee step), once, on the first signature
    if (!(a.steps && a.steps.agreement)) await notify(c, userId, `Pay the activation fee for ${a.id}`, `You signed the funded agreement. Pay the ${money(fee)} activation fee to open your funded account.`, 'account?acct=' + a.id);
    return { activation: fee };
  });
}

// Back office Fund (Platforms › Funded Handoff; POST /api/admin/accounts/:id/fund). Staff never skip a trader's step: a passed
// evaluation opens its funded account only when the Funded Trader Agreement is signed on this account AND the activation fee it was
// sold with (feesOf, as the dashboard and payments.createActivationOrder read it) is paid, or it has none.
// fundState: what is done and what is still missing. need: 'agreement' and/or 'fee'; opens: nothing is missing.
async function fundState(c, a) {
  const cat = await catalog(); if (isPhase1(cat, a)) bad(PHASE1.fund(true));
  const ord = a.order_id ? await c.one('SELECT items FROM orders WHERE id=$1', [a.order_id]) : null;
  const fee = feesOf(cat, a, ord).activation; const signed = (a.steps || {}).agreement || null;
  const paid = fee ? await c.one("SELECT id, code, meta FROM orders WHERE kind='activation' AND status='paid' AND user_id=$1 AND meta->>'account'=$2 ORDER BY id DESC LIMIT 1", [a.user_id, a.id]) : null;
  const need = [].concat(signed ? [] : ['agreement'], fee && !paid ? ['fee'] : []);
  return { account: a.id, phase: a.phase, fee, signed, paid: paid ? paid.code : null, paidId: paid ? paid.id : null, paidFulfilled: !!(paid && (paid.meta || {}).fulfilled), need, opens: !need.length };
}
// Fund: when both steps are done the funded account opens now, as usual (the Funded email and bell): activateFunded when no fee is
// due; when the fee was paid, ONLY through fulfilOrder on the paid activation order (after the lock is let go: it locks the order
// and is idempotent), so the checkout or the sweeper racing this click fulfils it once and the receipt, credits and commission follow
// whoever did (afterPaid, as payments.sweepUnfulfilled does). Otherwise nothing opens: the trader is asked again, in the bell and by
// email, for exactly what is missing (the Agreement email, or the Activation Fee Due email once signed), and the funded account opens
// on its own when they sign (and pay), as after every pass. The same ask is not sent twice within 15 minutes.
// Audited: account.fund (opened), account.fund_ask (asked) or account.fund_noop (already funded), with the staff member, the
// account and the reason.
async function staffFund(actorId, accountId, reason) {
  const a0 = await db.one('SELECT * FROM accounts WHERE id=$1', [accountId]); if (!a0) bad('Account not found', 404);
  if (isPhase1(await catalog(), a0)) bad(PHASE1.fund(true));
  if (a0.phase !== 'passed') { const kid = await db.one('SELECT id FROM accounts WHERE parent_id=$1', [a0.id]); bad(kid ? `This evaluation is already funded: ${kid.id}.` : 'Account has not passed.'); }
  // the per-trader funded cap (traderCaps.funded): checked before anything is asked or opened, in staff words (activateFunded checks again)
  if (!(await db.one('SELECT 1 FROM accounts WHERE parent_id=$1', [a0.id]))) await require('./payments').checkCaps(a0.user_id, [{ plan: a0.plan, size: a0.size, qty: 1, kind: 'funded' }], await catalog(), { staff: true });
  const AU = (c, action, id, meta) => c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actorId, action, id, meta]);
  const out = await db.tx(async (c) => {
    const a = await c.one('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [accountId]);
    const kid = await c.one('SELECT id FROM accounts WHERE parent_id=$1', [a.id]);
    const st = await fundState(c, a); const meta = { reason, fee: st.fee, signed: st.signed || undefined, paidOrder: st.paid || undefined };
    // funded meanwhile (the trader signed or paid): nothing to do, and the log says so
    if (kid) { await AU(c, 'account.fund_noop', a.id, Object.assign(meta, { funded: kid.id })); return { funded: kid.id, noop: true }; }
    if (a.phase !== 'passed') bad('This account is no longer waiting to be funded.');
    if (st.opens && st.paidId) { if (st.paidFulfilled) bad(`Activation order ${st.paid} is marked fulfilled but no funded account exists. Check the order before funding.`); return { order: st.paidId, meta, a }; }
    if (st.opens) { const fid = await activateFunded(c, a.id, a.user_id, null, { staff: true }); await AU(c, 'account.fund', a.id, Object.assign(meta, { funded: fid })); return { funded: fid }; }
    const last = await c.one("SELECT created_at FROM audit WHERE action='account.fund_ask' AND target=$1 AND meta->'waitingFor'=$2::jsonb AND created_at > now() - interval '15 minutes' ORDER BY id DESC LIMIT 1", [a.id, JSON.stringify(st.need)]);
    if (last) bad(`The trader was already asked at ${etTime(last.created_at)}. Nothing was sent again.`);
    await AU(c, 'account.fund_ask', a.id, Object.assign(meta, { waitingFor: st.need }));
    return { st, a };
  });
  if (out.funded) return { ok: true, funded: out.funded, already: out.noop || undefined };
  if (out.order) {
    const f = await fulfilOrder(out.order);
    // the receipt and staff alert never undo or hide that the account opened: a failure there is logged, and the audit row below is still written
    if (f && !f.already) { try { const P = require('./payments'); if (f.provider === 'none') await P.afterFree(f); else await P.afterPaid(f, f.provider, f.pay_method); } catch (e) { console.error('staffFund afterPaid', out.order, e.message); } }
    const kid = await db.one('SELECT id FROM accounts WHERE parent_id=$1', [out.a.id]); if (!kid) bad('The paid activation order did not open the funded account. Nothing changed.');
    await AU(db, 'account.fund', out.a.id, Object.assign(out.meta, { funded: kid.id, orderId: out.order, via: f && !f.already ? 'activation order, fulfilled by this click' : 'activation order, fulfilled by the payment' }));
    return { ok: true, funded: kid.id };
  }
  const { st, a } = out; const url = require('./auth').BASE() + '/app#account?acct=' + a.id; const fee = st.fee;
  if (st.need.includes('agreement')) {
    await notify(null, a.user_id, `Sign your funded agreement for ${a.id}`, fee ? `Sign the funded agreement and pay the ${money(fee)} activation fee to get your funded account.` : 'Sign the funded agreement to get your funded account.', 'account?acct=' + a.id);
    await agreementReady(null, a);
  } else {
    await notify(null, a.user_id, `Pay the activation fee for ${a.id}`, `You signed the funded agreement. Pay the ${money(fee)} activation fee to open your funded account.`, 'account?acct=' + a.id);
    M('actfee', a.user_id, { account: a.id, plan: await pName(a.plan), size: kLabel(a.size), fee: money(fee), url });
  }
  return { ok: true, waiting: st.need, fee };
}

// Payouts that still hold their gross out of the balance: in review, ready to send, or sent back by the provider
const OPEN_PAY = ['requested', 'approved', 'failed'];

// Finance > Settings > Wait 48 Hours After a Payout Method Changes (store.finance.settings.hold48, on unless an admin switched it off):
// the hours a newly added payout method waits before money can go to it. It is set on the method when it is added (unlock_at), so
// methods already waiting keep their wait when the setting changes.
async function methodHoldHours(c) { const fs = ((await (c || db).one("SELECT v FROM kv WHERE k='store.finance.settings'")) || {}).v || {}; return fs.hold48 === false ? 0 : 48; }
// Why money cannot go to this payout method right now, or '' when it can: a method still in its safety hold (unlock_at, set from
// methodHoldHours when the method was added, so the length follows Finance > Settings), a rail Finance no longer offers
// (Finance > Payout Rails, kv store.finance.rails) or USDC with crypto payouts switched off (settings.flags).
async function payoutMethodBlock(m, c) {
  const q = c || db;
  if (!m) return 'No payout method on file';
  if (new Date(m.unlock_at) > new Date()) return `Payout method still in its safety hold until ${new Date(m.unlock_at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })} UTC`;
  const off = ((await q.one("SELECT v FROM kv WHERE k='store.finance.rails'")) || {}).v || {};
  if (off[String(m.rail || '').toLowerCase()] === false) return `${m.rail} payouts are switched off`;
  if (/usdc/i.test(m.rail) && (((await q.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {}).cryptoPayouts === false) return 'USDC payouts are switched off';
  return '';
}

// Every account an order paid for, wherever the link is kept: the ids in meta.accounts / meta.account, accounts that carry the
// order in accounts.order_id, and the funded accounts that grew out of any of those (parent_id). Refunds and chargebacks both use it.
async function accountsForOrder(o, c) {
  const q = c || db;
  if (!o) return [];
  const bought = [].concat((o.meta && o.meta.accounts) || [], o.meta && o.meta.account ? [o.meta.account] : []).map(String);
  return q.all(`SELECT id, kind, phase, stage, plan, size FROM accounts WHERE user_id=$3 AND (id = ANY($1) OR parent_id = ANY($1) OR order_id=$2
    OR parent_id IN (SELECT id FROM accounts WHERE order_id=$2 AND user_id=$3)) ORDER BY created_at`, [bought, o.id, o.user_id]);
}
const kvv = async (c, k) => ((await c.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v;
// Why money cannot move on this account now: a dispute, a lost chargeback, a pause, or the account is closed.
// opt.closedOk (Mark Sent only): an account closed because the trader was banned or deleted (closeTrader) does not stop it. closeTrader
// leaves approved payouts to Finance because the money may already be on its way, so Finance must be able to record it as sent.
// Every other stop (dispute, chargeback, pause, breach, any other closure) still applies unless staff record a hand-sent payout
// (HAND_OK below), and batches and Rise sends still refuse.
const closedByUs = (a) => a.phase === 'closed' && a.breach_reason === CLOSED_BY_FS;
// A suspended or banned trader's payout is not approved, sent in a batch or by Rise, or retried (the owner of the account owns its
// payouts). Staff Mark Sent (opt.closedOk) skips this check: a USDC or wallet payout is sent by hand before it is marked, so refusing
// to record it would leave staff only Deny, which gives the gross back after the money already left (a double payment).
// SENT_LEFT: what a refused Mark Sent tells staff instead of "deny", since the money may already be gone.
const SENT_LEFT = "If the money already left, don't deny this payout (a denial gives the amount back to the trader's balance): leave it approved and tell the owner.";
// Record Hand-Sent Payout (owner-approved override): staff Mark Sent with { sentAlready: true, reason } (opt.handSent, at least 10
// characters) records a payout that was already sent by hand past these stops only. Approve, retry, batches, Rise and canSend never
// pass handSent, so they refuse exactly as before. The payout.pay entry keeps { override, overrides, reason }; Finance is alerted,
// and Compliance too when its hold was bypassed. Treated like an account closed with the trader: no points, no Discord post, no review.
// Not overridable: a staff pause of the account (sim.paused), a suspended or banned trader outside Mark Sent, and the daily limit.
const HAND_OK = ['breached', 'closed', 'dispute', 'chargeback', 'payouts_paused', 'compliance_hold', 'balance', 'risk_hold', 'month_cap'];
const HAND_MIN = 10;
const SENT_HAND = "If the money already left, don't deny this payout (a denial gives the amount back to the trader's balance): record it with Record Hand-Sent Payout and give the reason.";
// Every stop on this account, in the order the first one is reported: { k, msg (staff text before the tail), plain (anyone else) }
async function payStops(c, a, opt) {
  const os = await c.all("SELECT id, meta FROM orders WHERE user_id=$1 AND meta ? 'chargeback'", [a.user_id]);
  const staffSent = !!(opt && opt.closedOk); const markSent = staffSent && closedByUs(a);
  const u = await c.one('SELECT status FROM users WHERE id=$1', [a.user_id]); const ust = u && ['suspended', 'banned'].includes(u.status) ? u.status : '';
  const cb = R.cbFor(a, os); const sim = a.sim || {}; const out = [];
  const put = (k, msg, plain) => out.push({ k, msg, plain: plain || msg });
  // the same three as R.payoutStop (first match is what it returns), each listed so an override names every one it passes
  if (cb === 'lost') { const m = R.payoutStop({}, 'lost'); put('chargeback', m + '.', m); }
  if (cb === 'open' || sim.pausedFor) { const m = R.payoutStop({}, 'open'); put('dispute', m + '.', m); }
  // a dispute pause sets sim.paused and sim.pausedFor (payments.disputeOpened): that is the dispute stop above, not a staff pause
  if (sim.paused && !sim.pausedFor) { const m = R.payoutStop({ sim: { paused: true } }, ''); put('paused', m + '.', m); }
  if (['closed', 'breached'].includes(a.phase) && !markSent) { const m = `This account is ${a.phase}${a.breach_reason ? ' (' + a.breach_reason + ')' : ''}.`; put(a.phase, m, m + ' Deny the payout instead, if no money was sent for it.'); }
  if (ust && !staffSent) put('user', `This trader is ${ust}. Payouts can't be approved, sent or retried while the profile is ${ust}${ust === 'suspended' ? ': lift the suspension first' : ''}. If the money was already sent by hand, record it with Mark Sent; deny only a payout that was never sent.`);
  return out;
}
// What a stop tells staff on Mark Sent (never "deny"), or anyone else (plain)
const stopText = (s, staffSent) => (!staffSent || s.k === 'user' ? s.plain : `${s.msg} ${HAND_OK.includes(s.k) ? SENT_HAND : SENT_LEFT}`);
async function payStop(c, a, opt) { const s = (await payStops(c, a, opt))[0]; return s ? stopText(s, !!(opt && opt.closedOk)) : ''; }
// Staff never move their own payout forward: approve (either of two), send (Mark Sent, a batch, Rise), mark failed or retry.
// Deny and hold only stop money, so they stay open to them.
const SELF_PAY = "You can't act on your own payout.";
// While a Rise send is claimed (send_state 'sending'), its result is unknown ('unknown') or Rise has a reference for it (provider_ref
// on a payout not yet paid), the payout is never sent again, marked failed, retried or denied: the money may already have left.
const RISE_HELD = 'This payout may already be with Rise (a send was started or its result is unknown). Check it in Rise, then record Sent or Not Sent on the payout. It cannot be sent again, failed, retried or denied before that.';
const riseHeld = (p) => !!(p && (p.send_state || (p.provider_ref && p.status !== 'paid')));
function selfCheck(actorId, p) { if (actorId && p && Number(actorId) === Number(p.user_id)) bad(SELF_PAY, 403); }
const etDay = (d) => new Date(d || Date.now()).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
// The held gross is already out of accounts.balance, so the balance is what is left once the payout is paid. Paying must leave the
// rule's buffer above the max loss floor (after a payout the floor is at most the starting balance). The quote guarantees this at
// request time; if the trader lost money since, the payout is denied instead (which returns it) and they can ask again for less.
async function leaveStop(a, p) {
  const r = R.rulesFor(await catalog(), a); const buf = Number(r.buffer != null ? r.buffer : r.cushion || 0);
  const fl = r.ddType === 'static' ? Number(a.floor) : Math.min(Number(a.floor), Number(a.start_bal)); const left = round2(Number(a.balance));
  if (left >= fl + buf) return null;
  const m = `The account lost money after this payout was requested. Paying ${money(p.amount)} would leave ${money(left)}, ${left <= fl ? `at or under the max loss floor of ${money(fl)}` : `less than the ${money(buf)} buffer above the ${money(fl)} floor`}.`;
  return { k: 'balance', msg: m, plain: m + ' Deny the payout instead: the full amount goes back to the balance and the trader can request again.' };
}
async function leaveCheck(a, p) { const s = await leaveStop(a, p); if (s) bad(s.plain); }
// Checks before money is sent (Mark Sent, a batch, Rise): status, account, the Pause Payouts switch and Finance's daily limit.
// Returns the stops a Record Hand-Sent Payout passed (opt.handSent), or [] for an ordinary send.
async function sendCheck(c, p, a, opt) {
  if (p.status !== 'approved') bad('Approve the payout first.');
  // a Rise send claimed or with an unknown result (flows.riseSend): no batch, Rise or Mark Sent until Finance records what Rise did
  if (p.send_state || p.provider_ref) bad(RISE_HELD, 409);
  // Paper Trading Engine payouts (server/pte/payouts.js sendGate): the engine deducts the gross when it approves, so no batch, Rise
  // or Mark Sent until it confirmed the approval. Never passable by a Record Hand-Sent Payout. Other payouts: '' (two indexed reads).
  { const g = await require('./pte/payouts').sendGate(c, p); if (g) bad(g, 409); }
  const staffSent = !!(opt && opt.closedOk); const hs = staffSent && opt.handSent ? opt.handSent : null;
  const hand = !!(hs && String(hs.reason || '').trim().length >= HAND_MIN);
  const stops = await payStops(c, a, opt);
  { const lv = await leaveStop(a, p); if (lv) stops.push(lv); }
  // the monthly limit per person (monthStop); a Record Hand-Sent Payout may pass it, since the money may already have left
  { const ms = await monthStop(c, p); if (ms) stops.push(ms); }
  { const m = 'Payouts are paused in Risk, Platform Health. Turn Pause Payouts off to send.'; if (((await kvv(c, 'store.risk.switches')) || {}).payouts) stops.push({ k: 'payouts_paused', msg: m, plain: m }); }
  // Compliance holds stop sending too (approving already refuses them), so an approved payout cannot go out in a batch or by Mark Sent
  { const m = 'Payouts for this trader are held by Compliance.'; if (((await kvv(c, 'store.compliance.holds')) || []).includes(p.user_id)) stops.push({ k: 'compliance_hold', msg: m, plain: m }); }
  // A risk alert whose rule holds payouts opened on this trader after the approval (riskscan.blockFor): no batch, Rise or Mark Sent
  // until Risk decides the alert or releases this payout; a Record Hand-Sent Payout may pass it like the other holds
  { const blk = await require('./riskscan').blockFor(p.user_id, p.code); if (blk) { const m = `Risk alert ${blk.ids[blk.ids.length - 1]} is open on this trader, so their payouts are held. Decide the alert in Risk, Alerts, or release this payout's hold first.`; stops.push({ k: 'risk_hold', msg: m, plain: m }); } }
  const left = stops.filter((s) => !(hand && HAND_OK.includes(s.k)));
  if (left.length) {
    // staff Mark Sent where every stop may be passed: the back office offers Record Hand-Sent Payout (handSent on the error)
    const canHand = staffSent && stops.every((s) => HAND_OK.includes(s.k));
    const e = new HttpError(400, stopText(left[0], staffSent) + (canHand && hs && !hand ? ` To record it as hand-sent, give a reason of at least ${HAND_MIN} characters.` : ''));
    if (canHand) e.handSent = stops.map((s) => s.k);
    throw e;
  }
  // Finance's daily sending limit (Settings, Most Sent per Day). Not set: $50,000. 0 means no limit, as with Risk's approval cap.
  const dc = ((await kvv(c, 'store.finance.settings')) || {}).dailyCap; const cap = Number(dc == null || dc === '' ? 50000 : dc);
  if (cap > 0) { const sent = (await c.one("SELECT COALESCE(sum(amount),0)::float n FROM payouts WHERE status='paid' AND (paid_at AT TIME ZONE 'America/New_York')::date = $1::date", [etDay()])).n;
    if (sent + Number(p.amount) > cap) bad(`Sending this goes over the daily limit of ${money(cap)} (${money(sent)} sent today). Send it tomorrow or raise the limit in Finance Settings.`); }
  return hand ? stops.map((s) => s.k) : [];
}
// actorId: the person sending (a batch, Rise): their own payout is refused before any money moves
async function canSend(code, actorId) { return db.tx(async (c) => { const p = await c.one('SELECT * FROM payouts WHERE code=$1', [code]); if (!p) bad('Payout not found', 404); selfCheck(actorId, p); const a = await c.one('SELECT * FROM accounts WHERE id=$1', [p.account_id]); await sendCheck(c, p, a); return true; }); }
// Keep stored batches in step with their payouts
async function syncBatches(c, code) {
  const row = await c.one("SELECT v FROM kv WHERE k='store.batches' FOR UPDATE"); const list = (row && row.v) || []; let hit = null;
  for (const bt of list) { if (!(bt.codes || []).includes(code) || bt.status === 'waiting') continue; hit = hit || bt;
    const ps = await c.all('SELECT code, status FROM payouts WHERE code = ANY($1)', [bt.codes]); const n = (st) => ps.filter((x) => x.status === st).length;
    bt.sentN = n('paid'); bt.fail = n('failed'); const why = Object.fromEntries((bt.manual || []).map((m) => [m.code, m.why])); bt.manual = ps.filter((x) => x.status === 'approved').map((x) => ({ code: x.code, why: why[x.code] || 'Send by hand, then use Mark Sent with the transaction hash' }));
    const left = n('approved'); bt.status = !left && !bt.fail ? 'sent' : !bt.sentN && !bt.fail ? 'manual' : 'partial'; }
  if (hit) await c.q("UPDATE kv SET v=$1, updated_at=now() WHERE k='store.batches'", [JSON.stringify(list)]);
  return hit;
}
// Give a payout's held gross back to its account (a staff deny, or the trader cancelling) and keep stored batches in step.
// The caller holds the payout and account row locks and has already moved the payout out of OPEN_PAY.
// ta: the locked SkyX account (payRun): the gross goes back through the engine (key payout:<id>:release, once) and the
// bridge's mirror copies the balance to accounts.
async function releaseHold(c, p, ta, actorId) {
  if (ta) await require('./trade/bridge').releaseIn(c, ta, p, actorId);
  else await c.q('UPDATE accounts SET balance=balance+$2 WHERE id=$1', [p.account_id, p.gross]);
  await syncBatches(c, p.code);
}
// One transaction for a payout change on this account. A SkyX account locks its trade account first, then the account
// (engine.withFs: the engine's lock order), then the payout row inside fn; fn(c, ta) with ta null for any other account.
// After fn, still in its transaction, the trade account's payout lock is synced with the account's payouts (bridge.payLockSync):
// set while a payout is open, cleared once it is paid, denied or cancelled. o.actor is recorded on the lock's audit entry.
async function payRun(accountId, fn, o = {}) {
  const B = require('./trade/bridge'); const ta0 = accountId ? await B.tradeOf(accountId) : null;
  return ta0 ? B.withFs(accountId, async (c, ta) => { const r = await fn(c, ta); await B.payLockSync(c, ta, { actor: o.actor || null }); return r; }) : db.tx((c) => fn(c, null));
}

// The monthly payout limit per trader (owner, Dec 22 2026; trade/payquote.js monthCap, kv store.payouts.perps, default $20,000): the
// trader's share of every payout requested this UTC calendar month on any of their accounts (requested, approved, paid or failed;
// denied and cancelled give it back). Counted per person (risk review, Dec 23 2026): every sign-up that shares this login's identity
// check (identity.personMap, the same links as the per-person account caps) adds to it, so two logins cannot take the limit twice.
// o.at: the month of that time (default now); o.before: a payout row, counting only payouts requested before it (approval and send).
// -> { cap (0 = no limit), paid (the person's total), own (this login), linked (the other sign-ups), links [{ id, amount }], ids,
//      left, next ('YYYY-MM-DD', the 1st of the next month) }
async function monthPay(c, userId, o = {}) {
  const PQ = require('./trade/payquote'); const S = PQ.normalizeSettings(await kvv(c, PQ.KV_KEY)); const now = o.at ? new Date(o.at) : new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)); const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)); const next = to.toISOString().slice(0, 10);
  const uid = Number(userId); const ids = (await require('./identity').personMap([uid], c))[uid] || [uid];
  // "before" is compared in the database (row order on requested_at, then id): a JS Date keeps milliseconds only, requested_at keeps microseconds
  const bf = o.before ? [Number(o.before.id)] : null;
  const rows = await c.all(`SELECT user_id, COALESCE(sum(amount),0)::float n FROM payouts WHERE user_id = ANY($1::int[]) AND status = ANY($2) AND requested_at >= $3 AND requested_at < $4${bf ? ' AND (requested_at, id) < ((SELECT requested_at FROM payouts WHERE id = $5), $5)' : ''} GROUP BY user_id`, [ids, PQ.COUNTED, from, to].concat(bf || []));
  const own = round2(Number((rows.find((r) => Number(r.user_id) === uid) || {}).n) || 0);
  const links = rows.filter((r) => Number(r.user_id) !== uid && Number(r.n) > 0).map((r) => ({ id: Number(r.user_id), amount: round2(Number(r.n)) }));
  const linked = round2(links.reduce((s, x) => s + x.amount, 0)); const paid = round2(own + linked);
  const cap = Number(S.monthCap) || 0; return { cap, paid, own, linked, links, ids, left: cap > 0 ? Math.max(0, round2(cap - paid)) : Infinity, next };
}
// Approval and send (Mark Sent, a batch, Rise): a payout over the monthly limit with the payouts requested before it in its own UTC
// month, this login's and its linked sign-ups'. A request is checked when it is made, so this catches payouts made before the limit
// counted per person, or on two linked logins before they were linked. Staff text only (it names the linked sign-ups); null when fine.
async function monthStop(c, p) {
  const mp = await monthPay(c, p.user_id, { at: p.requested_at, before: p });
  if (!(mp.cap > 0) || round2(mp.paid + Number(p.amount)) <= mp.cap) return null;
  const mo = new Date(p.requested_at).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  let lk = '';
  if (mp.linked > 0) { const us = await c.all('SELECT id, tid FROM users WHERE id = ANY($1::int[])', [mp.links.map((x) => x.id)]); const tid = (id) => (us.find((u) => u.id === id) || {}).tid || 'user ' + id;
    lk = `, ${money2(mp.linked)} of it on linked sign-ups that share this trader's identity (${mp.links.map((x) => `${tid(x.id)}: ${money2(x.amount)}`).join(', ')})`; }
  const msg = `This payout goes over the monthly payout limit of ${money(mp.cap)} per trader: ${money2(mp.paid)} was already requested in ${mo} (UTC) before it${lk}.`;
  return { k: 'month_cap', msg, plain: msg + ' Deny the payout instead: the full amount goes back to the balance.', linked: mp.linked > 0, month: mp };
}
// one payout request per person at a time (the monthly limit adds up all their accounts and linked sign-ups): transaction advisory
// locks on this login and every sign-up that shares its identity, in id order, after the account locks, so it never waits on a row
// lock while holding them out of order (and two linked logins asking at the same moment are taken one after the other)
const PAY_LOCK = 73110;
// opt.code: the Two-Step for Payouts code (mfa.payCode), when the trader has it on
async function requestPayout(userId, accountId, amount, methodId, opt = {}) {
  // a request refused by the monthly limit while a linked sign-up's payouts count toward it (set below, audited after the rollback)
  let capHit = null;
  // engine (PTE) accounts: positions live on the engine (not in trade_positions), so they are read from it before the transaction (no
  // network call inside it) and the quote refuses with its usual sentence; an engine we cannot read refuses too (fail closed)
  if (!(await db.one('SELECT 1 FROM accounts WHERE id=$1 AND user_id=$2', [accountId, userId]))) bad('Account not found', 404);
  const enginePos = await require('./pte/payouts').openPositions(accountId);
  return payRun(accountId, async (c, ta) => {
    const cat = await catalog();
    const a = await c.one('SELECT * FROM accounts WHERE id=$1 AND user_id=$2 FOR UPDATE', [accountId, userId]);
    if (!a) bad('Account not found', 404);
    if (isPhase1(cat, a)) bad(PHASE1.payout);
    { const pids = ((await require('./identity').personMap([userId], c))[Number(userId)] || [Number(userId)]).map((x) => Number(x) | 0).sort((x, y) => x - y);
      for (const id of pids) await c.q('SELECT pg_advisory_xact_lock($1, $2)', [PAY_LOCK, id]); }
    // the monthly limit, read under the person's locks for every account (the perps quote below shows and applies it too)
    const mp = await monthPay(c, userId);
    // the trader is told the limit and the date only, never that another sign-up's payouts count toward it; staff see that in the
    // audit entry written after the rollback (payout.month_cap) and on the payout's evidence panel
    const linkedHit = (amt) => { if (mp.cap > 0 && mp.linked > 0) capHit = { account: a.id, amount: amt == null ? null : amt, cap: mp.cap, paid: mp.paid, own: mp.own, linked: mp.linked, links: mp.links, left: mp.left }; };
    const open = await c.all('SELECT status, gross FROM payouts WHERE account_id=$1 AND status = ANY($2)', [a.id, OPEN_PAY]);
    const os = await c.all("SELECT id, meta FROM orders WHERE user_id=$1 AND meta ? 'chargeback'", [userId]);
    // SkyX: the perps quote reads the trade account, its days and payouts, loaded here under the locks
    if (ta) await require('./trade/bridge').preload([a], { c });
    const qd = R.payoutQuote(cat, a, { enginePos: ta && ta.engine === 'pte' ? enginePos : 0, pending: open.some((x) => x.status !== 'failed'), failed: open.some((x) => x.status === 'failed'), held: open.reduce((s, x) => s + Number(x.gross), 0), stop: R.payoutStop(a, R.cbFor(a, os)) });
    if (!qd.ok) { const rb = qd.quote && Array.isArray(qd.quote.reasonsBlocked) ? qd.quote.reasonsBlocked : []; if (rb[0] && rb[0].code === 'monthly_cap') linkedHit(null); bad(qd.reasons[0]); }
    const given = amount != null && amount !== '';
    if (given && !Number.isFinite(Number(amount))) bad('Enter the amount as a number.');
    // payouts are whole dollars: a fractional amount is refused rather than rounded down without saying so
    if (given && !Number.isInteger(Number(amount))) bad('Enter a whole dollar amount.');
    const net = Math.floor(given ? Number(amount) : qd.max);
    if (net < qd.payoutMin) bad(`The minimum payout is $${qd.payoutMin}.`);
    if (net > qd.max) { if (qd.quote && qd.quote.limitBy === 'month') linkedHit(net); bad(`The most you can request right now is ${money(qd.max)}.`); }
    // the monthly limit, checked here for every account (futures accounts have no limit in their quote)
    if (mp.cap > 0 && net > mp.left) linkedHit(net);
    if (mp.cap > 0 && net > mp.left) bad(mp.left < qd.payoutMin ? `You have reached the limit of ${money(mp.cap)} requested per calendar month (UTC, all your accounts). Your next payout can be requested from ${mp.next}.` : `The most you can request this month is ${money(Math.floor(mp.left))}: at most ${money(mp.cap)} can be requested per calendar month (UTC, all your accounts).`);
    const m = Number.isInteger(methodId) ? await c.one('SELECT * FROM payout_methods WHERE id=$1 AND user_id=$2', [methodId, userId]) : null;
    // a method id that is not one of this trader's is "not found"; "add one first" only when the trader has none at all
    if (!m) bad((await c.one('SELECT 1 FROM payout_methods WHERE user_id=$1 LIMIT 1', [userId])) ? 'Payout method not found.' : 'Add a payout method first.');
    // the same checks as affiliate payouts: the safety hold after a method is added, a rail Finance switched off, USDC with crypto payouts off
    { const why = await payoutMethodBlock(m, c); if (why) bad(/safety hold/.test(why) ? why.replace(/^Payout method/, 'This payout method is') + '.' : why + ' right now. Pick another payout method.'); }
    // taken from the balance: the share divided by the split, rounded DOWN to the cent (never more than the quote allows). A split card
    // near its dollar limit (qd.splitCap) pays the normal split on the rest: the gross is raised to match, never above the quote's
    const sg = require('./packs_launch').splitGross(net, qd); const gross = sg.gross;
    // a payout can only be requested once the email and the identity are verified, so nothing waits in review for them (checked last, after the eligibility rules)
    const who = await c.one('SELECT verified, kyc_status FROM users WHERE id=$1', [userId]);
    if (!who || !who.verified) bad('Verify your email address before requesting a payout. Check your inbox or send a new link from Settings.', 403);
    if (who.kyc_status !== 'verified') bad(who.kyc_status === 'submitted' ? 'Your identity check is in review. You can request a payout once it is approved.' : 'Verify your identity before requesting a payout.', 403);
    // with the tax form provider connected, a W-9 or W-8BEN must be on file first (the same hold staff approval applies, flows.taxRequired)
    if (await require('./flows').taxRequired()) { const tx = await c.one('SELECT tax_status FROM users WHERE id=$1', [userId]); if (!tx || tx.tax_status !== 'on_file') bad('Put your tax form on file before requesting a payout. Fill it in from Settings, Tax Form.', 403); }
    // Two-Step for Payouts, checked last so a request refused for another reason does not use up the trader's code
    const twoStep = await require('./mfa').payCode(userId, opt.code, 'request a payout');
    // the code is taken only after every check has passed: a sequence number is never given back, so a refused request would leave a gap
    const code = 'PO-' + (await c.one("SELECT nextval('seq_payout') n")).n;
    const po = await c.one(`INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,method,rail,dest) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [code, a.id, userId, qd.number, gross, sg.split, net, m.label, m.rail, m.dest || null]);
    // pack cards on this payout: what a split card added (counted toward its limit once paid, packs_launch.onPayoutPaid) and a waiting
    // Priority Payout (a review target, never a first payout; it changes no check or hold)
    if (sg.extra > 0) await c.q('UPDATE payouts SET perks = perks || $2 WHERE id=$1', [po.id, JSON.stringify({ split: { card: (a.perks.splitCap || {}).card, extra: sg.extra, base: qd.splitCap.base, at: qd.splitCap.card } })]);
    const pri = await require('./packs_launch').onPayoutRequest(c, a, po, qd.number);
    // Hold the gross amount out of the account while in review. Until it is paid the held money still counts as in the account for
    // the max loss floor (sim.ingestTrade adds it back), so a hold never causes a breach; a denied payout returns it in full.
    // SkyX: the hold is an engine adjustment (key payout:<id>:hold; it moves the day's starting equity too, so it is not a
    // daily loss), and the payout keeps the balance right after it, the quote it was made on (with quote.day) and the Fee Back refund.
    let fee = 0; const cards = (a.perks && a.perks.fastTrack && Number(qd.number) === 1) ? ['Fast Track First Payout'] : [];
    if (pri) cards.push('Priority Payout'); if (sg.extra > 0) cards.push(`${(a.perks.splitCap || {}).name || 'Split card'} (+$${sg.extra})`);
    if (ta) {
      const h = await require('./trade/bridge').holdIn(c, ta, { id: po.id, code, gross }, userId);
      if (h.dup || h.breach) bad('This payout could not be held on the trading account. Nothing was requested; try again.', 409);
      fee = Number(qd.feeRefund) || 0;
      // a pack card that eased this payout's rules is named on it, for the payout reviewers (Risk › Payouts shows "Card: ...")
      if (cards.length && qd.quote && typeof qd.quote === 'object') qd.quote = Object.assign({}, qd.quote, { cards });
      await c.q('UPDATE payouts SET balance_after=$2, quote=$3, fee_refund=$4 WHERE id=$1', [po.id, h.balance, JSON.stringify(qd.quote || null), fee]);
    } else await c.q('UPDATE accounts SET balance=balance-$2 WHERE id=$1', [a.id, gross]);
    // SkyX: the account is locked until this payout is final (bridge.payLockSync; the quote already required no open
    // positions); its waiting orders are cancelled here, in the same transaction
    const lock = ta ? await require('./trade/bridge').payLockSync(c, ta, { actor: userId }) : null; const nc = lock ? lock.cancelled : 0;
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [userId, 'payout.request', code, { by: 'trader', account: a.id, gross: Number(gross), amount: net, split: qd.split, rail: m.rail, monthPaid: mp.paid, monthCap: mp.cap || undefined, monthLinked: mp.linked || undefined, monthLinks: mp.links.length ? mp.links : undefined, twoStep: twoStep || undefined, feeRefund: fee || undefined, trade: ta ? 'T' + ta.id : undefined, tradePaused: ta ? true : undefined, ordersCancelled: nc || undefined, cards: cards.length ? cards : undefined, priorityDue: pri ? pri.due : undefined, splitExtra: sg.extra || undefined }]);
    M('payreq', userId, { amount: money(net), account: a.id, time: utcTime(), fee_refund: fee || '', url: require('./auth').BASE() + '/app#payouts' });
    await notify(c, userId, `Payout ${code} requested`, `${money(net)} to ${m.label}. ${pri ? `Priority Payout: our target is to review it within ${pri.hours} hours (a target, not a guarantee).` : 'Reviewed in 1 to 2 business days.'}${ta ? ` Trading on ${a.id} is paused until the payout is sent or not approved, or you cancel the request${nc ? `; ${nc} waiting ${nc === 1 ? 'order was' : 'orders were'} cancelled` : ''}.` : ''}`, 'payouts');
    { const wu = await c.one('SELECT tid, email FROM users WHERE id=$1', [userId]); require('./integrations').alert('payout', `:hourglass: Payout ${code} requested: ${money(net)} from ${a.id} (${m.rail})`, { payout: code, status: 'requested', account: a.id, number: qd.number, gross: Number(gross), split: qd.split, amount: Number(net), currency: 'USD', rail: m.rail, user: wu ? { id: wu.tid, email: wu.email } : null }); }
    return { code, net, gross, tradePaused: !!ta, ordersCancelled: nc };
  }, { actor: userId }).catch(async (e) => {
    // refused by the monthly limit with a linked sign-up's payouts counted: kept for staff and the owner (the request itself rolled back)
    if (capHit && e instanceof HttpError) await audit(userId, 'payout.month_cap', capHit.account, Object.assign({ by: 'trader', refused: String(e.message || '').slice(0, 300) }, capHit)).catch((x) => console.error('payout.month_cap audit', x.message));
    throw e;
  });
}

// The trader takes back their own payout request while it waits for review: status requested and no approval given, not even
// the first of two (kv payout.firstok). The held gross goes back to the balance as a staff deny does (releaseHold). Once
// approved, sent or failed only staff can stop it. Another trader's payout, or a code that does not exist, is "not found".
// The trading engine refused a payout on an engine (PTE) account (server/pte/payouts.js refuse: the debit was refused, INVALID_ADJUSTMENT,
// INSUFFICIENT_MARGIN, TRADING_HALTED, ...; the older codes are kept for rows from the engine-payout flow).
// Nothing was taken off the engine account, so a request still waiting for review is cancelled here: the hold goes back, the pay lock
// lifts (payRun -> payLockSync, which tells the trader trading is open again) and the trader is told why in plain words. A payout
// staff already approved is left for staff to deny (the engine alert says so; approval of a refused payout is refused above).
const ENGINE_NO = { OPEN_POSITIONS: 'you had an open position when it reached the trading engine. Close all open positions, then request it again',
  OPEN_ORDERS: 'you had open orders when it reached the trading engine. Cancel them, then request it again', NO_PROFIT: 'the trading engine shows no profit to pay out on this account',
  PAYOUT_ABOVE_LIMIT: 'the amount is above what the trading engine allows on this account right now', PAYOUT_BELOW_MINIMUM: 'the amount is below the minimum payout',
  ACCOUNT_LOCKED: 'the account is not open for payouts on the trading engine', PAYOUTS_DISABLED: 'payouts are not switched on for this account on the trading engine',
  INVALID_ADJUSTMENT: 'the trading engine would not take it off your balance: it would have left your equity at or below the max loss line',
  INSUFFICIENT_MARGIN: 'the account did not have enough free margin on the trading engine', TRADING_HALTED: 'trading was halted on the platform at that moment. Request it again once trading is open',
  ACCOUNT_CLOSED: 'the account is closed on the trading engine', ACCOUNT_NOT_OPEN: 'the account is not open on the trading engine' };
async function engineRefused(code, engineCode) {
  const p0 = await db.one('SELECT account_id FROM payouts WHERE code=$1', [code]); if (!p0) return null;
  return payRun(p0.account_id, async (c, ta) => {
    if (!ta || ta.engine !== 'pte') return null;
    const p = await c.one('SELECT * FROM payouts WHERE code=$1 FOR UPDATE', [code]);
    if (!p || p.status !== 'requested') return null;
    const a = await c.one('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [p.account_id]);
    const why = ENGINE_NO[engineCode] || 'the trading engine did not accept it';
    await c.q("UPDATE payouts SET status='cancelled', cancelled_at=now(), note=$2 WHERE id=$1", [p.id, ('Refused by the trading engine (' + String(engineCode || 'unknown') + ')').slice(0, 300)]);
    await releaseHold(c, p, ta, null);
    await require('./packs_launch').onPayoutClosed(c, p);
    await c.q("UPDATE kv SET v = v - $1::text, updated_at=now() WHERE k IN ('store.risk.payhold', 'payout.firstok')", [p.code]);
    await notify(c, p.user_id, `Payout ${p.code} was cancelled`, `Your ${money(p.amount)} request on ${a.id} was cancelled because ${why}. Nothing was taken from your balance.`, 'payouts');
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [null, 'payout.engine_refused', p.code, { by: 'engine', account: a.id, engineCode: engineCode || null, gross: Number(p.gross), amount: Number(p.amount) }]);
    return p;
  }, { actor: null });
}
async function cancelPayout(userId, code) {
  const p0 = await db.one('SELECT account_id FROM payouts WHERE code=$1 AND user_id=$2', [code, userId]);
  if (!p0) bad('Payout not found', 404);
  const out = await payRun(p0.account_id, async (c, ta) => {
    const p = await c.one('SELECT * FROM payouts WHERE code=$1 AND user_id=$2 FOR UPDATE', [code, userId]);
    if (!p) bad('Payout not found', 404);
    // same lock order as reviewPayout: the payout, then its account (a SkyX account: trade account, account, payout; payRun)
    const a = await c.one('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [p.account_id]);
    const no = { cancelled: 'This payout request is already cancelled.', denied: 'This payout was not approved, and the amount already went back to your balance.', paid: 'This payout was already sent, so it cannot be cancelled.',
      approved: 'This payout is already approved, so it can no longer be cancelled. Contact support if you need to stop it.', failed: 'This payout was approved but could not be sent, so it can no longer be cancelled here. Contact support: we will send it again or return it to your balance.' };
    // engine (PTE) accounts: until the engine confirms, the trader sees an approved payout as In Review (trader.js engWait), so say that
    if (p.status === 'approved' && ta && ta.engine === 'pte') {
      const x = await c.one('SELECT status FROM pte_payouts WHERE payout_id=$1', [p.id]);
      if (!x || x.status !== 'approved') bad('Our team is already reviewing this payout, so it can no longer be cancelled. Contact support if you need to stop it.', 409);
    }
    if (p.status !== 'requested') bad(no[p.status] || 'This payout can no longer be cancelled.', 409);
    // a first approval of two is recorded outside the payout row; lock it so an approval and a cancel cannot cross
    const first = (((await c.one("SELECT v FROM kv WHERE k='payout.firstok' FOR UPDATE")) || {}).v || {})[p.code];
    if (first) bad('This payout already has its first approval, so it can no longer be cancelled. Contact support if you need to stop it.', 409);
    // a payout Risk put on hold is being checked: only staff can release or deny it
    if ((((await c.one("SELECT v FROM kv WHERE k='store.risk.payhold'")) || {}).v || {})[p.code]) bad('This payout is being checked by our team, so it cannot be cancelled right now. Contact support if you need to stop it.', 409);
    await c.q("UPDATE payouts SET status='cancelled', cancelled_at=now(), note='Cancelled by the trader' WHERE id=$1", [p.id]);
    await releaseHold(c, p, ta, userId);
    await require('./packs_launch').onPayoutClosed(c, p);
    // an engine account gets the amount back from the payout worker after this (server/pte/payouts.js giveBack, retried until it
    // lands), so it is not back yet; "Trading resumed on ..." (payouts.js) confirms it. Our own engine: back at once.
    await notify(c, userId, `Payout ${p.code} cancelled`, `Your ${money(p.amount)} request is cancelled. ${ta && ta.engine === 'pte' ? `${money2(p.gross)} is going back to the balance of ${a.id}. Trading opens again once it is back; we will tell you.` : `${money2(p.gross)} is back in the balance of ${a.id}.`}`, 'payouts');
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [userId, 'payout.cancel', p.code, { by: 'trader', account: a.id, gross: Number(p.gross), amount: Number(p.amount) }]);
    return p;
  }, { actor: userId });
  // Staff: the Risk queue and the back-office bell are built from payout status, so it drops out on their next load; Slack and
  // outgoing webhooks (payout.updated) hear about it once the cancel is committed
  { const wu = await db.one('SELECT tid, email FROM users WHERE id=$1', [userId]); require('./integrations').alert('payout', `:leftwards_arrow_with_hook: Payout ${out.code} cancelled by the trader: ${money(out.amount)} from ${out.account_id} back to the balance`, { payout: out.code, status: 'cancelled', account: out.account_id, number: out.number, gross: Number(out.gross), split: out.split, amount: Number(out.amount), currency: 'USD', rail: out.rail, user: wu ? { id: wu.tid, email: wu.email } : null }); }
  return { ok: true, code: out.code, returned: Number(out.gross) };
}

// opt: { tx } transaction hash or reference saved on a successful send; { sent: true } when the money already left (Rise);
// { closedOk: true } Mark Sent by staff, allowed on an account closeTrader closed (payStop);
// { closedOk: true, handSent: { reason } } Record Hand-Sent Payout: also past the stops in HAND_OK (sendCheck)
async function reviewPayout(actorId, code, action, note, batchId, opt = {}) {
  let after = null;
  const p0 = await db.one('SELECT account_id FROM payouts WHERE code=$1', [code]);
  if (!p0) bad('Payout not found', 404);
  const out = await payRun(p0.account_id, async (c, ta) => {
    const p = await c.one('SELECT * FROM payouts WHERE code=$1 FOR UPDATE', [code]);
    if (!p) bad('Payout not found', 404);
    // a Rise send (opt.sent) is checked before the money moves (flows.riseSend, canSend), so recording it is never refused here
    if (['approve', 'pay', 'retry', 'fail'].includes(action) && !opt.sent) selfCheck(actorId, p);
    const a = await c.one('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [p.account_id]);
    const cat = await catalog(); const url = require('./auth').BASE() + '/app#payouts';
    if (action === 'approve') {
      if (p.status !== 'requested') bad('Only requested payouts can be approved.');
      // engine (PTE) accounts: a payout the engine refused (or never got) took nothing off the account and can never be sent
      if (ta && ta.engine === 'pte') { const x = await c.one('SELECT status, last_error FROM pte_payouts WHERE payout_id=$1', [p.id]);
        if (!x) bad('This payout was never placed on the trading engine, so it cannot be approved. Deny it instead.', 409);
        if (x.status === 'failed' || x.status === 'rejected') bad(`The trading engine refused this payout${x.last_error ? ` (${x.last_error})` : ''}. Nothing was taken from the account, so it cannot be approved. Deny it instead.`, 409); }
      const u = await c.one('SELECT kyc_status FROM users WHERE id=$1', [p.user_id]);
      if (u.kyc_status !== 'verified') bad('Verify this trader\'s identity before approving.');
      const st = await payStop(c, a); if (st) bad(st);
      await leaveCheck(a, p);
      // the monthly limit per person, with the payouts requested before this one (monthStop)
      { const ms = await monthStop(c, p); if (ms) bad(ms.plain); }
      const who = await c.one('SELECT first, last FROM users WHERE id=$1', [actorId]);
      const approvers = (opt.first ? [opt.first] : []).concat([{ id: actorId, name: who ? `${who.first} ${who.last || ''}`.trim() : '', note: note || '', at: new Date().toISOString() }]);
      const notes = approvers.map((x) => x.note).filter(Boolean).join(' · ');
      await c.q("UPDATE payouts SET status='approved', approved_at=now(), reviewed_by=$2, note=$3, approvers=$4 WHERE id=$1", [p.id, actorId, notes, JSON.stringify(approvers)]);
      // engine (PTE) accounts: the trader hears "approved" only once the engine has approved and deducted it (server/pte/payouts.js tell)
      if (!(ta && ta.engine === 'pte')) {
        M('payok', p.user_id, { amount: money(p.amount), method: p.method, url, payout: p.code, fee_refund: Number(p.fee_refund) || '' });
        await notify(c, p.user_id, `Payout ${p.code} approved`, `${money(p.amount)} is being sent to ${p.method}.`, 'payouts');
      }
    } else if (action === 'pay') {
      let hand = [];
      if (!opt.sent) hand = await sendCheck(c, p, a, { closedOk: !!opt.closedOk, handSent: opt.closedOk ? opt.handSent : null }); else if (p.status !== 'approved') bad('Approve the payout first.');
      // a payout recorded on an account closed with the trader (banned or deleted): the account stays closed, no credits, no public post
      if (closedByUs(a)) opt.closedAccount = CLOSED_BY_FS;
      // a Record Hand-Sent Payout is treated the same way: no points, no Discord post (discord.postPayout reads the override), no review
      if (hand.length) opt.override = { override: hand[0], overrides: hand, reason: String(opt.handSent.reason).trim().slice(0, 500) };
      const shut = closedByUs(a) || !!opt.override;
      // the trader's profile status when it was sent (Mark Sent goes through for a suspended or banned trader), kept on the audit entry
      { const us = await c.one('SELECT status FROM users WHERE id=$1', [p.user_id]); if (us && us.status && us.status !== 'active') opt.userStatus = us.status; }
      const tx = opt.tx || null;
      await c.q("UPDATE payouts SET status='paid', paid_at=now(), batch=COALESCE($2, batch), tx_hash=CASE WHEN $4::boolean THEN tx_hash ELSE COALESCE($3::text, tx_hash) END, provider_ref=COALESCE(provider_ref, $3::text) WHERE id=$1", [p.id, batchId || null, tx, /rise/i.test(p.rail || '')]);
      const bt = await syncBatches(c, p.code); if (bt && !batchId) await c.q('UPDATE payouts SET batch=$2 WHERE id=$1', [p.id, bt.id]);
      const r = R.rulesFor(cat, a);
      const count = a.payout_count + 1;
      // SkyX (perps) accounts never go into review here: the engine keeps trading them, so a review phase written on
      // accounts alone would not stop anything (perps plans have no reviewAfter; this keeps an old or edited rule set from doing it)
      const phase = !shut && !ta && r.reviewAfter && count >= r.reviewAfter ? 'review' : a.phase;
      await c.q(`UPDATE accounts SET payout_count=$2, paid_total=paid_total+$3, floor=${r.ddType === 'static' ? 'floor' : 'LEAST(floor, start_bal)'}, cycle_profit_start=balance, cycle_win_days=0, cycle_best=0, cycle_scalp=0, last_payout_at=now(), phase=$4, perks = perks - 'payCons' - 'splitOnce' - 'fastTrack' WHERE id=$1`, [a.id, count, p.amount, phase]);
      // what a split card added to this payout counts toward its dollar limit; at the limit the account is back to its normal split
      await require('./packs_launch').onPayoutPaid(c, a, p);
      if (!shut) await points(c, p.user_id, 250, 'Payout ' + p.code);
      M('paysent', p.user_id, { amount: money(p.amount), method: p.method, ref: p.provider_ref || tx || p.code, url, fee_refund: Number(p.fee_refund) || '' });
      await notify(c, p.user_id, `Payout ${p.code} sent`, `${money(p.amount)} sent to ${p.method}.`, 'payouts');
      // The community post (server/discord.js) goes out a few seconds after this commits: the bot's payouts channel, or the old
      // channel webhook as plain text when no bot is set up. Never for an account closed with the trader.
      const I2 = require('./integrations'); const wu = await c.one('SELECT tid, email FROM users WHERE id=$1', [p.user_id]);
      if (opt.override) { const ov = opt.override; const by = await c.one('SELECT first, last FROM users WHERE id=$1', [actorId]); const who = by ? `${by.first} ${by.last || ''}`.trim() : 'Staff';
        const what = `${p.code} (${money(p.amount)}, ${wu ? wu.tid : 'trader'}, ${a.id})`;
        after = () => { I2.alert('finance', `:warning: Hand-sent payout recorded past a stop: ${what} by ${who}. Bypassed: ${ov.overrides.join(', ')}. Reason: ${ov.reason}`);
          if (ov.overrides.includes('compliance_hold')) I2.alert('compliance', `:rotating_light: Compliance hold bypassed: ${what} recorded as hand-sent by ${who}. Reason: ${ov.reason}`);
          if (ov.overrides.includes('risk_hold')) I2.alert('risk', `:rotating_light: Risk hold bypassed: ${what} recorded as hand-sent by ${who}. Reason: ${ov.reason}`); }; }
      { I2.alert('payout', `:white_check_mark: Payout ${p.code} sent: ${money(p.amount)}`, { payout: p.code, status: 'paid', account: a.id, number: p.number, gross: Number(p.gross), split: p.split, amount: Number(p.amount), currency: 'USD', rail: p.rail, method: p.method, ref: p.provider_ref || null, user: wu ? { id: wu.tid, email: wu.email } : null }); } if (!shut) require('./discord').payoutSoon(p.code);
    } else if (action === 'fail') {
      if (p.status !== 'approved') bad('Only payouts ready to send can be marked failed.');
      if (riseHeld(p)) bad(RISE_HELD, 409);
      // engine (PTE) payouts: only once the engine confirmed the approval, as Mark Sent (the trader was never told "Approved" before that)
      { const g = await require('./pte/payouts').sendGate(c, p); if (g) bad(g, 409); }
      const why = note || 'Sending failed';
      // The gross stays held: the payout is retried or denied (which returns it). New requests on the account wait until then.
      await c.q("UPDATE payouts SET status='failed', note=$2, tries=tries+1, failed_at=now() WHERE id=$1", [p.id, why]);
      await syncBatches(c, p.code);
      M('payfail', p.user_id, { amount: money(p.amount), method: p.method, reason: why, url, fee_refund: Number(p.fee_refund) || '' });
      await notify(c, p.user_id, `Payout ${p.code} could not be sent`, why + '. Check your payout details, then contact support.', 'payouts');
    } else if (action === 'retry') {
      if (p.status !== 'failed') bad('Only failed payouts can be retried.');
      if (riseHeld(p)) bad(RISE_HELD, 409);
      { const g = await require('./pte/payouts').sendGate(c, p); if (g) bad(g, 409); }
      const st = await payStop(c, a); if (st) bad(st);
      await leaveCheck(a, p);
      // the monthly limit per person, with the payouts requested before this one (monthStop)
      { const ms = await monthStop(c, p); if (ms) bad(ms.plain); }
      await c.q("UPDATE payouts SET status='approved' WHERE id=$1", [p.id]);
      await syncBatches(c, p.code);
      M('payretry', p.user_id, { amount: money(p.amount), method: p.method, url, fee_refund: Number(p.fee_refund) || '' });
      await notify(c, p.user_id, `Payout ${p.code} is being sent again`, `${money(p.amount)} to ${p.method}.`, 'payouts');
    } else if (action === 'deny') {
      if (!OPEN_PAY.includes(p.status)) bad('This payout can no longer be denied.');
      if (riseHeld(p)) bad(RISE_HELD, 409);
      if (opt.denyOnly && (!opt.denyOnly.includes(p.status) || p.provider_ref)) bad('This payout is approved or already with the payout provider. Finance decides it.');
      await c.q("UPDATE payouts SET status='denied', denied_at=now(), reviewed_by=$2, note=$3 WHERE id=$1", [p.id, actorId, note || '']);
      await releaseHold(c, p, ta, actorId);
      // a Priority Payout on it goes back to the account for the next request (not when the account is being closed)
      if (!opt.closing) await require('./packs_launch').onPayoutClosed(c, p);
      // opt.closing: a refund, chargeback or ban is closing this account, so the held profit does not go back to a balance the trader can use
      const back = !opt.closing && a.phase !== 'closed';
      M('paydeny', p.user_id, { amount: money2(p.amount), returned: back ? money2(p.gross) : '', account: a.id, reason: note || 'Support will contact you with details.', url });
      // engine accounts: the reversal is sent after this by the payout worker (as on cancel), so it is on its way, not back yet
      await notify(c, p.user_id, `Payout ${p.code} was not approved`, `${sentence(note) || 'Support will contact you with details.'}${back ? (ta && ta.engine === 'pte' ? ` ${money2(p.gross)} is going back to the balance of ${a.id}. Trading opens again once it is back; we will tell you.` : ` ${money2(p.gross)} is back in your balance.`) : ''}`, 'payouts');
    } else bad('Unknown action');
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actorId, 'payout.' + action, p.code, Object.assign({ note, tx: opt.tx || undefined, closedAccount: opt.closedAccount || undefined, userStatus: action === 'pay' ? opt.userStatus || undefined : undefined }, action === 'pay' && opt.override ? opt.override : {})]);
    return { ok: true, override: action === 'pay' && opt.override ? opt.override.overrides : undefined };
  }, { actor: actorId });
  // alerts only once the payout is recorded (a rolled-back send alerts no one)
  if (after) { try { after(); } catch (e) { console.error('hand-sent alert', e.message); } }
  return out;
}

// Finance's answer after checking Rise for a payout whose send was claimed or came back unknown (flows.riseSend):
//  sent: the money left. ref is Rise's payment reference (or the one already saved). The payout is recorded as paid exactly as a
//    Rise send is (reviewPayout 'pay', sent: true): the trader's email and bell, the account's payout count. A failed one (an older
//    send marked failed) is put back to approved first so it can be recorded.
//  not_sent: nothing left Rise. The claim and any reference are cleared; the payout stays approved (or failed), the gross stays held,
//    and Finance can send it again or deny it as usual.
// The two-person rule (over Risk's payoutTwo) is applied by the route (admin.js) before this runs. Audited as payout.rise.resolve.
async function riseResolve(actorId, code, outcome, ref, note, approvedBy) {
  if (!['sent', 'not_sent'].includes(outcome)) bad('Pick Sent or Not Sent.');
  const p0 = await db.one('SELECT account_id FROM payouts WHERE code=$1', [code]); if (!p0) bad('Payout not found', 404);
  const was = await payRun(p0.account_id, async (c) => {
    const p = await c.one('SELECT * FROM payouts WHERE code=$1 FOR UPDATE', [code]); if (!p) bad('Payout not found', 404);
    selfCheck(actorId, p);
    if (!['approved', 'failed'].includes(p.status) || !riseHeld(p)) bad('There is no Rise send waiting for a check on this payout.', 409);
    const w = { status: p.status, sendState: p.send_state || null, ref: p.provider_ref || null, note: p.send_note || null, at: p.send_at || null };
    if (outcome === 'sent') {
      const r2 = String(ref || '').trim() || p.provider_ref || ''; if (r2.length < 4 || /^\{/.test(r2)) bad('Add the Rise payment reference from the Rise dashboard.');
      await c.q("UPDATE payouts SET status='approved', provider_ref=$2, send_state='unknown' WHERE id=$1", [p.id, r2.slice(0, 200)]); w.newRef = r2.slice(0, 200);
    } else await c.q('UPDATE payouts SET provider_ref=NULL, send_state=NULL, send_at=NULL, send_note=NULL WHERE id=$1', [p.id]);
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actorId, 'payout.rise.resolve', p.code, { outcome, ref: w.newRef || undefined, note: note || undefined, was: w, second: approvedBy || undefined }]);
    return w;
  }, { actor: actorId });
  if (outcome === 'sent') {
    await reviewPayout(actorId, code, 'pay', note || 'Sent through Rise (confirmed in Rise by staff)', null, { sent: true, tx: was.newRef });
    await db.q("UPDATE payouts SET send_state=NULL, send_note=NULL WHERE code=$1 AND status='paid'", [code]);
  }
  return { ok: true, outcome, was };
}

module.exports = { readyNote, phase2Note, fundedNote, rootOrderId, engineRefused, RISE_HELD, riseHeld, riseResolve, planCovers, isPhase1, PHASE1, openPhase2, PERPS_NO_RESET, wDown, wUp, wholeTake, actNotes, addonOnSale, addonPct, addonAmt, feesOf, feesNow, agreementReady, fundState, staffFund, referralSettings, priceOf, normPromo, catalog, saveCatalog, planDef, sizeDef, kLabel, priceCart, promoFor, ordCode, createAccount, fulfilOrder, resetAccount, activateFunded, signAgreement, requestPayout, cancelPayout, reviewPayout, canSend, selfCheck, SELF_PAY, OPEN_PAY, closeTrader, changeOf, payoutMethodBlock, methodHoldHours, accountsForOrder, notify, points, audit, monthPay, monthStop, PAY_LOCK };
