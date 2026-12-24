// Orders and payments. Stripe is the main card processor (card fields on our own page through Stripe.js,
// hosted Stripe Checkout for Apple Pay and Google Pay). TailoredPay is an optional backup. Confirmo takes crypto.
// With nothing connected, a built-in test mode accepts the 4242 4242 4242 4242 test card.
const db = require('./db');
const core = require('./core');
const R = require('./rules');
const { bad, clean, money2, usd, usdFor, longDate, round2, HttpError, bizDate } = require('./util');
const { BASE } = require('./auth');

const I = require('./integrations');
const PW = require('./perpsw');
const PC = require('./prodcheck');
let MODE = { card: PC.testAllowed() ? 'test' : 'off', stripe: false, crypto: false, live: false };
const stripeCache = {};
// STRIPE_BASE / CONFIRMO_BASE: stand-ins for tests on a laptop only (never used in production, like SUMSUB_BASE)
const DEV_ONLY = process.env.NODE_ENV !== 'production' && !process.env.RAILWAY_ENVIRONMENT_NAME && !process.env.RAILWAY_ENVIRONMENT && !process.env.RAILWAY_PROJECT_ID;
const STRIPE_BASE = DEV_ONLY && process.env.STRIPE_BASE ? new URL(process.env.STRIPE_BASE) : null;
const CONFIRMO_BASE = DEV_ONLY && process.env.CONFIRMO_BASE ? process.env.CONFIRMO_BASE.replace(/\/$/, '') : 'https://confirmo.net';
const stripeFor = (key) => stripeCache[key] || (stripeCache[key] = require('stripe')(key, Object.assign({ timeout: 20000, maxNetworkRetries: 1 }, STRIPE_BASE ? { host: STRIPE_BASE.hostname, port: STRIPE_BASE.port || undefined, protocol: STRIPE_BASE.protocol.replace(':', '') } : {})));
// a test key from the server settings is ignored in production too, as one saved in Settings is (integrations.cfg, prodcheck)
const envStripe = (k) => { const v = process.env[k] || ''; return v && PC.stripeTestKey(v) && PC.isProd() && !PC.testAllowed() ? '' : v; };
async function stripeClient() { const c = await I.cfg('stripe'); const key = (c && c.secretKey) || envStripe('STRIPE_SECRET_KEY'); if (!key) return null; return stripeFor(key); }
async function refreshMode() {
  const tp = await I.cfg('tailoredpay'); const st = await stripeClient(); const sc = (await I.cfg('stripe')) || {}; const cf = await I.cfg('confirmo');
  const tpOn = !!(tp && tp.securityKey && tp.tokenizationKey); const pk = sc.publishableKey || envStripe('STRIPE_PUBLISHABLE_KEY');
  // Stripe first. Without a publishable key Stripe still works through its hosted page. With no card processor, the built-in
  // test card only where test payments are allowed; elsewhere (production) 'off', so the payment page shows no card fields.
  const card = st ? (pk ? 'stripe' : 'stripe-hosted') : tpOn ? 'tailoredpay' : PC.testAllowed() ? 'test' : 'off';
  MODE = { card, stripe: !!st, stripePk: st ? pk : '', backup: card.startsWith('stripe') && tpOn ? 'tailoredpay' : card === 'tailoredpay' && st ? 'stripe' : '', crypto: !!(cf && cf.apiKey), live: !!(tpOn || st || cf), tokenizationKey: tpOn ? tp.tokenizationKey : '', gatewayUrl: tpOn ? tp.gatewayUrl : '' };
  return MODE;
}
setInterval(() => refreshMode().catch(() => {}), 15000).unref();
// The built-in test card (4242…) fulfils orders without taking money, so it is never a fallback in production: switching a
// processor off or losing a key must stop checkout, not give accounts away. It works when ALLOW_TEST_PAYMENTS=1, or on a
// development machine (not NODE_ENV=production and not on Railway) unless ALLOW_TEST_PAYMENTS=0.
const { isProd, testAllowed } = PC;
const enabled = () => MODE.live;
const mode = () => (MODE.live ? 'live' : MODE.card === 'test' ? 'test' : 'off');
const methods = () => MODE;

async function insertOrder(user, kind, priced, meta, c) {
  const code = await core.ordCode(c);
  const o = await (c || db).one(`INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,promo,meta) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [code, user.id, kind, JSON.stringify(priced.lines), JSON.stringify(priced.items || []), priced.subtotal, priced.discount, priced.total, priced.promo || null, JSON.stringify(meta || {})]);
  return o;
}

// Per-trader caps (catalog traderCaps { eval, funded }): the most account size one trader may hold open at once, in dollars, on
// open (active, passed, review) accounts that are not competition accounts. A catalog without traderCaps has no caps.
// Counted per person: this login and every other sign-up that shares its identity check (identity.personIds: the same legal name
// and date of birth, or the same document), once the identity check links them.
// items: [{ plan, size, qty, kind? }] (kind 'funded' for an account that opens funded, such as a competition prize).
// o.staff: the wording for staff granting an account. q: a transaction client.
async function checkCaps(userId, items, cat, o = {}) {
  cat = cat || await core.catalog(); const C = cat.traderCaps; if (!C || typeof C !== 'object') return;
  const isF = (i) => i.kind === 'funded' || i.plan === 'instant' || (core.planDef(cat, i.plan) || {}).kind === 'funded';
  const add = { eval: 0, funded: 0 }; for (const i of items || []) { const n = Number(i.size) * (Number(i.qty) || 1); if (n > 0) add[isF(i) ? 'funded' : 'eval'] += n; }
  if (!add.eval && !add.funded) return;
  const ids = await require('./identity').personIds(userId, o.q); const many = ids.length > 1;
  const r = await (o.q || db).one("SELECT COALESCE(sum(size) FILTER (WHERE kind='funded'),0)::float f, COALESCE(sum(size) FILTER (WHERE kind<>'funded'),0)::float e FROM accounts WHERE user_id = ANY($1::int[]) AND phase IN ('active','passed','review') AND comp IS NULL", [ids]);
  const k = (v) => '$' + Number(v).toLocaleString('en-US');
  for (const [w, have, lbl] of [['eval', r.e, 'evaluation'], ['funded', r.f, 'funded']]) {
    const cap = Number(C[w]); if (!(cap > 0) || !add[w] || have + add[w] <= cap) continue;
    if (o.staff) bad(`This trader's open ${lbl} accounts total ${k(have)}${many ? `, counting ${ids.length - 1} other sign-up${ids.length > 2 ? 's' : ''} with the same identity` : ''}. With ${k(add[w])} more they would pass the ${k(cap)} per-trader cap, so nothing was created.`, 409);
    bad(`Your open ${lbl} accounts can total up to ${k(cap)} in account size${many ? ', counted across every sign-up with your identity' : ''}. You have ${k(have)} open, so ${k(add[w])} more would go over the cap.`, 409);
  }
}
// Limits and Restrictions from the catalog (back office): per trader, per plan, monthly caps and blocked countries
async function checkLimits(user, items) {
  const cat = await core.catalog(); await checkCaps(user.id, items, cat); const L = (cat.x || {}).limits; if (!L) return;
  const list = (v) => String(v || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const ctry = String(user.country || '').toLowerCase();
  if (ctry && list(L.blocked).includes(ctry)) bad(`FundedSky accounts are not available in ${user.country}.`, 403);
  // counted per person, as the caps are (every sign-up that shares this login's identity check)
  const mine = await db.all("SELECT plan, size, kind FROM accounts WHERE user_id = ANY($1::int[]) AND phase IN ('active','passed','review') AND comp IS NULL", [await require('./identity').personIds(user.id)]);
  const isF = (pid) => { const p = core.planDef(cat, pid); return pid === 'instant' || (p && p.kind === 'funded'); };
  const newEval = items.filter((i) => !isF(i.plan)).reduce((n, i) => n + i.qty, 0); const newF = items.filter((i) => isF(i.plan));
  const nEval = mine.filter((a) => a.kind === 'evaluation').length; const fund = mine.filter((a) => a.kind === 'funded');
  if (L.maxActive && newEval && nEval + newEval > +L.maxActive) bad(`You can have up to ${L.maxActive} active evaluations at a time. You have ${nEval}.`);
  if (L.maxFunded && newF.length && fund.length + newF.reduce((n, i) => n + i.qty, 0) > +L.maxFunded) bad(`You can have up to ${L.maxFunded} funded accounts at a time.`);
  if (L.maxFundedBalance && newF.length && fund.reduce((n, a) => n + Number(a.size), 0) + newF.reduce((n, i) => n + i.size * i.qty, 0) > +L.maxFundedBalance) bad(`Your funded accounts can total up to $${Number(L.maxFundedBalance).toLocaleString('en-US')}.`);
  // A limit set on a family's 1-Step plan (classic) counts the family's 2-Step plan (classic2) too, as promos and cards cover it
  // (core.planCovers): its countries, its per-trader count and its monthly cap. A limit set on classic2 counts classic2 only.
  for (const lid of Object.keys(L.plans || {})) {
    const l = L.plans[lid]; if (!l || typeof l !== 'object') continue; const cov = (pid) => core.planCovers(cat, lid, pid);
    const qty = items.filter((i) => cov(i.plan)).reduce((n, i) => n + i.qty, 0); if (!qty) continue;
    const fam = (cat.plans || []).filter((p) => p && cov(p.id)).map((p) => p.id); if (!fam.includes(lid)) fam.push(lid);
    const pn = (core.planDef(cat, lid) || {}).short || lid; const both = (cat.plans || []).filter((p) => p && p.active && cov(p.id)).length > 1 ? ' (1-Step and 2-Step together)' : '';
    if (ctry && list(l.countries).includes(ctry)) bad(`The ${pn} plan is not available in ${user.country}.`, 403);
    if (+l.perTrader && mine.filter((a) => cov(a.plan)).length + qty > +l.perTrader) bad(`You can have up to ${l.perTrader} active ${pn} account${+l.perTrader === 1 ? '' : 's'}${both}.`);
    if (+l.cap) { const sold = (await db.one("SELECT COALESCE(sum((it->>'qty')::int),0)::int n FROM orders o, jsonb_array_elements(o.items) it WHERE o.status='paid' AND o.kind IN ('evaluation','instant','mixed') AND it->>'plan' = ANY($1::text[]) AND o.paid_at >= date_trunc('month', now())", [fam])).n; if (sold + qty > +l.cap) bad(`The ${pn} plan is sold out for this month.`); }
  }
}
// Maintenance mode (Settings): every purchase and payment is refused with the maintenance message. Staff signed in through two-step
// login (auth.staffOk) still get through, as Settings › Maintenance Mode promises, so they can test checkout; each time is logged.
async function maintGuard(user, what) { const r = await db.one("SELECT v FROM kv WHERE k='settings.maint'"); if (!(r && r.v && r.v.on)) return;
  if (user && require('./auth').staffOk(user)) { await require('./core').audit(user.id, 'maint.staff_bypass', String(user.id), { what: what || 'purchase' }); return; }
  bad(String(r.v.msg || '').trim() || 'Purchases are paused for maintenance. Try again soon.', 503); }
// A one-use code (reward or card) belongs to one unpaid order at a time: coupons.order_id is set when an order is made with the
// code (or the code is added to it) and the code is used up when that order is paid. A newer order takes the code over: it comes
// off the older unpaid order, which is priced again without it, so the code can never discount two orders. That covers orders
// that were abandoned, expired or declined. An older order whose payment is already on its way is cancelled at the processor
// first; if that cannot be done it keeps the code and the new order is refused.
const holds = (o, code) => o && o.status === 'pending' && (o.meta || {}).coupon === code;
async function dropPending(o) {
  if (o.provider === 'stripe' && o.provider_ref) { const stripe = await stripeClient(); if (!stripe) return false;
    try { if (String(o.provider_ref).startsWith('pi_')) await stripe.paymentIntents.cancel(o.provider_ref); else await stripe.checkout.sessions.expire(o.provider_ref); }
    catch (e) { const x = String(o.provider_ref).startsWith('pi_') ? await stripe.paymentIntents.retrieve(o.provider_ref).catch(() => null) : await stripe.checkout.sessions.retrieve(o.provider_ref).catch(() => null); if (!x || !['canceled', 'expired'].includes(x.status)) return false; } }
  else if (o.provider === 'confirmo' && o.provider_ref && !['expired', 'error', 'blocked'].includes((o.meta || {}).cryptoStatus)) return false;
  return !!(await db.one("UPDATE orders SET status='canceled', meta = meta || $2 WHERE id=$1 AND status='pending' RETURNING id", [o.id, JSON.stringify({ canceledWhy: 'Its code was moved to a newer order' })]));
}
async function holdCoupon(user, o, code) {
  for (let i = 0; i < 4; i++) {
    if (await db.one("UPDATE coupons SET order_id=$3 WHERE code=$1 AND user_id=$2 AND used=false AND NOT (meta ? 'revoked') AND (order_id IS NULL OR order_id=$3) RETURNING code", [code, user.id, o.id])) return;
    const c = await db.one('SELECT used, order_id, meta FROM coupons WHERE code=$1 AND user_id=$2', [code, user.id]); if (c && (c.meta || {}).revoked) bad('That code was withdrawn.'); if (!c || c.used) break;
    const prev = await db.one('SELECT * FROM orders WHERE id=$1', [c.order_id]);
    if (prev && prev.status === 'paid' && (prev.meta || {}).coupon === code) break;
    if (holds(prev, code)) {
      if (prev.provider_ref && ['stripe', 'confirmo'].includes(prev.provider)) { // a payment was started on the older order
        if (!(await dropPending(prev))) { if ((await db.one('SELECT status FROM orders WHERE id=$1', [prev.id])).status === 'paid') break; bad(`This code is already on your order ${prev.code}, which is being paid. Finish that order first.`); } }
      else { // not being paid: the code comes off it and it is priced again without the code
        const x = await db.one("UPDATE orders SET meta = meta || '{\"coupon\":null}'::jsonb WHERE id=$1 AND status='pending' RETURNING *", [prev.id]); if (!x) continue; await freshen(user, x, false).catch(() => {}); }
    }
    await db.q('UPDATE coupons SET order_id=NULL WHERE code=$1 AND order_id=$2 AND used=false', [code, c.order_id]);
  }
  bad('That code has already been used.');
}
// Hold the order's code; if that fails the new order is cancelled. A card that was added automatically is left out instead (returns false).
async function holdOrCancel(user, o, code, auto) {
  try { await holdCoupon(user, o, code); return true; } catch (e) { await db.q("UPDATE orders SET status='canceled' WHERE id=$1 AND status='pending'", [o.id]); if (auto) return false; throw e; }
}
// The same cart sent twice (two tabs, a second Pay press before the page moved on) carries the same cartKey from the checkout page:
// it gets the order that cart already made instead of a second one, so it can never be charged twice. A new cart gets a new key.
const offTotal = (body, t) => body && body.total != null && body.total !== '' && Number.isFinite(Number(body.total)) && Math.abs(Number(body.total) - Number(t)) >= 0.005;
function createOrder(user, body, noCard) {
  const key = clean((body || {}).cartKey, 64);
  if (!key) return createOrderNow(user, body, noCard);
  return serial('cart:' + user.id, async () => {
    const prev = await db.one("SELECT id, code, status, total, provider_ref FROM orders WHERE user_id=$1 AND meta->>'cartKey'=$2 AND status IN ('pending','paid') AND created_at > now() - interval '1 day' ORDER BY id DESC LIMIT 1", [user.id, key]);
    if (prev && prev.status === 'paid') return { code: prev.code, total: Number(prev.total), paid: true };
    // the page sends the total it showed: an unpaid order for this cart at another total is not charged; it is cancelled and the cart is priced again (a payment already started on it is left alone)
    if (prev && offTotal(body, prev.total)) { if (prev.provider_ref) bad('This cart is already being paid in another tab. Finish or cancel that payment first.', 409); await cancelOrder(prev, 'Priced again: the page showed another total'); }
    else if (prev) return { code: prev.code, total: Number(prev.total), mode: mode() };
    return createOrderNow(user, body, noCard);
  });
}
async function createOrderNow(user, body, noCard) {
  await maintGuard(user, 'order');
  body = body || {};
  const priced = await core.priceCart(body.items, { promo: body.promo, coupon: body.coupon, userId: user.id, noCard });
  // the cart was changed (another tab) or priced differently since the page showed it: nothing is made or charged, the page shows the new total and asks again
  if (offTotal(body, priced.total)) { const e = new HttpError(409, `Your order is now ${usd(priced.total)}, not the ${usd(body.total)} shown. Check the total and press Pay to confirm.`); e.repriced = true; e.total = priced.total; throw e; }
  // one use per trader for promo codes marked "once"
  if (priced.promo) {
    const cat = await core.catalog(); const p = cat.promos.find((x) => x.code === priced.promo);
    if (p && p.once && (await db.one("SELECT 1 FROM orders WHERE user_id=$1 AND promo=$2 AND status='paid'", [user.id, p.code]))) bad('You have already used this code.');
  }
  await checkLimits(user, priced.items);
  const kind = priced.items.every((i) => i.plan === 'instant') ? 'instant' : priced.items.some((i) => i.plan === 'instant') ? 'mixed' : 'evaluation';
  const o = await insertOrder(user, kind, priced, { coupon: priced.coupon || undefined, affiliate: priced.affiliate || undefined, cartKey: clean(body.cartKey, 64) || undefined, firstOnly: !!priced.firstOnly });
  if (priced.coupon && !(await holdOrCancel(user, o, priced.coupon, priced.autoCard))) return createOrderNow(user, body, true);
  // The affiliate whose code was used is kept on the order; the buyer is tied to them only when the order is paid (core.fulfilOrder)
  if (Number(o.total) === 0) return finishFree(o);
  return { code: o.code, total: Number(o.total), mode: mode() };
}

// The account a reset is for, checked: the trader's own evaluation, active or breached
async function resetTarget(user, id) {
  const a = await db.one('SELECT * FROM accounts WHERE id=$1 AND user_id=$2', [clean(id, 40), user.id]);
  if (!a) bad('Account not found', 404);
  if (a.kind !== 'evaluation' || !['active', 'breached'].includes(a.phase)) bad('This account cannot be reset.');
  if (a.comp) bad('Competition accounts cannot be reset.');
  if (a.sim && a.sim.staffClosed) bad('This account was closed by FundedSky and cannot be reset. Contact support with questions.');
  // FundedSky Trade (perps) accounts have no resets
  await PW.refuseReset(a);
  return a;
}
// Price a reset on the server: the fee the account was sold with, the Free Reset add-on, reset promotions, add-ons and a reward code.
// The /reset summary, the order and the check at payment all use this, so the page always shows what is charged.
// Every discount leaves the reset at whole dollars, rounded down (core.wholeTake), as checkout does.
async function priceReset(user, a, body) {
  body = body || {};
  const cat = await core.catalog(); const ord = a.order_id ? await db.one('SELECT items FROM orders WHERE id=$1', [a.order_id]) : null; const fz = core.feesOf(cat, a, ord);
  // only while still for sale (core.addonOnSale): Free Reset and Daily Payouts are retired for new purchases since the 2027 lineup
  const addons = [...new Set(Array.isArray(body.addons) ? body.addons : [])].filter((x) => ['reset', 'daily'].includes(x) && cat.addons && core.addonOnSale(cat.addons[x]) && !(x === 'daily' && (a.addons || []).includes('daily'))
    // the Free Reset add-on is sold once per account (at purchase or on one reset): buying it on every reset would make each reset cost only the add-on
    && !(x === 'reset' && (a.free_resets > 0 || (a.addons || []).includes('reset'))));
  const lines = []; let subtotal = 0; let discount = 0;
  // Reset price: the one the account was sold with (Back Office › Resets and Fees at the time of sale)
  const base = fz.reset; const pn = (core.planDef(cat, a.plan) || {}).short || a.plan;
  lines.push({ label: `${core.kLabel(a.size)} ${pn} · Reset`, amount: base, kind: 'plan' }); subtotal += base;
  if (a.free_resets > 0) { lines.push({ label: 'Free Reset (your add-on)', amount: -base, kind: 'discount' }); discount += base; }
  // automatic promotions set to apply to resets (Back Office › Promotions › Applies To: Resets), unless resets of this size can't be discounted
  else if ((((((cat.x || {}).fees || {})[a.plan] || {})[a.size] || {}).resetDiscountable) !== false) { const today = bizDate(); const cap = Number(cat.maxPromoPct || 30);
    const best = (cat.autos || []).map(core.normPromo).filter((p) => p.lines.reset && p.active && !(p.starts && today < p.starts) && !(p.ends && today > p.ends) && (!p.plans.length || p.plans.includes(a.plan)) && (!p.sizes.length || p.sizes.includes(Number(a.size))) && ['percent', 'fixed'].includes(p.vtype))
      .map((p) => ({ p, off: Math.min(core.wholeTake(base, p.vtype === 'percent' ? base * Math.min(p.value, cap) / 100 : p.value, 0), p.maxOff ? Math.floor(p.maxOff) : Infinity) })).sort((x, y) => y.off - x.off)[0];
    if (best && best.off > 0) { lines.push({ label: best.p.name, amount: -best.off, kind: 'discount' }); discount += best.off; } }
  for (const ad of addons) { const def = cat.addons[ad]; const amt = core.addonAmt(def, a.plan, fz.price); lines.push({ label: def.name, amount: amt, kind: 'addon' }); subtotal += amt; }
  let code = clean(body.coupon, 40); let auto = false;
  // a "% off a reset" card saved by the trader comes off automatically. Checkout discount cards are kept for a checkout: they come off a reset only when the trader enters the code.
  if (!code && !body.noAuto && (await require('./packs').enabled())) { const cc = await db.one("SELECT code FROM coupons WHERE user_id=$1 AND used=false AND source='card' AND kind='reset_discount' AND (expires_at IS NULL OR expires_at > now()) ORDER BY pct DESC LIMIT 1", [user.id]); if (cc && subtotal - discount > 0) { code = cc.code; auto = true; } }
  if (code) {
    const c = await db.one('SELECT * FROM coupons WHERE upper(code)=upper($1) AND user_id=$2 AND used=false', [code, user.id]);
    if (!c) bad('That reward code is not valid.');
    if (c.expires_at ? new Date(c.expires_at) < new Date() : new Date(c.created_at) < new Date(Date.now() - 90 * 86400000)) bad('That code has expired.');
    // a discount code is for evaluations: it works on a reset only when it is a card, or its reward says it also covers resets
    const onResets = c.kind === 'reset_discount' || (c.kind === 'discount' && (c.source === 'card' || (c.meta || {}).resets));
    const d = c.kind === 'free_reset' ? Math.max(0, base - (a.free_resets > 0 ? base : 0)) : onResets ? core.wholeTake(round2(subtotal - discount), (subtotal - discount) * Number(c.pct) / 100, 0) : 0;
    if (!d) bad(c.kind === 'free_reset' ? 'Your Free Reset add-on already covers this reset. Keep the code for next time.' : c.kind === 'discount' || c.kind === 'free_eval' ? 'That code is for a new evaluation, not a reset.' : 'That code does not apply to resets.');
    lines.push({ label: c.label, amount: -d, kind: 'coupon' }); discount += d; code = c.code;
  }
  const priced = { lines, subtotal: round2(subtotal), discount: round2(discount), total: Math.max(0, round2(subtotal - discount)), items: [{ plan: a.plan, size: a.size, addons, qty: 1 }] };
  return { priced, meta: { account: a.id, addons, coupon: code || null, autoCoupon: auto, useFree: a.free_resets > 0, resetCount: a.reset_count || 0 } };
}
// What a reset would cost right now (the /reset page summary)
async function quoteReset(user, body) {
  body = body || {}; const a = await resetTarget(user, body.account); const { priced, meta } = await priceReset(user, a, body);
  return { account: a.id, lines: priced.lines, subtotal: priced.subtotal, discount: priced.discount, total: priced.total, addons: meta.addons, coupon: meta.coupon, autoCoupon: meta.autoCoupon, mode: mode() };
}
// A payment already started at the processor (a Stripe PaymentIntent or Checkout page, a Confirmo invoice) is stopped before the
// order's total changes or its code moves away, so the old amount can never be paid later. Returns false when it cannot be stopped
// (it was already paid or is being paid): the caller must then leave the order as it is.
async function stopPayment(o) {
  if (!o || !o.provider_ref || o.status !== 'pending') return true;
  if (o.provider === 'stripe') {
    const stripe = await stripeClient(); if (!stripe) return false; const isPi = String(o.provider_ref).startsWith('pi_');
    try { if (isPi) await stripe.paymentIntents.cancel(o.provider_ref); else await stripe.checkout.sessions.expire(o.provider_ref); }
    catch (e) { const x = isPi ? await stripe.paymentIntents.retrieve(o.provider_ref).catch(() => null) : await stripe.checkout.sessions.retrieve(o.provider_ref).catch(() => null); if (!x || !['canceled', 'expired'].includes(x.status)) return false; }
  } else if (o.provider === 'confirmo') { if (!['expired', 'error', 'blocked'].includes((o.meta || {}).cryptoStatus) && !(await confirmoEnded(o))) return false; }
  await db.q("UPDATE orders SET provider_ref=NULL WHERE id=$1 AND status='pending' AND provider_ref=$2", [o.id, o.provider_ref]); o.provider_ref = null;
  return true;
}
// A Confirmo invoice cannot be cancelled. Before giving up on stopping it, Confirmo is asked whether it has ended (a missed
// "expired" webhook would otherwise keep the trader from paying another way). Any doubt (no key, no answer) counts as still live.
async function confirmoEnded(o) {
  try {
    const c = await require('./hooks').stored('confirmo'); if (!c || !c.apiKey) return false;
    const r = await fetch(CONFIRMO_BASE + '/api/v3/invoices/' + encodeURIComponent(o.provider_ref), { headers: { Authorization: 'Bearer ' + c.apiKey, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) return false; const inv = await r.json();
    if (String(inv.id) !== String(o.provider_ref) || !['expired', 'error', 'blocked'].includes(inv.status)) return false;
    await db.q("UPDATE orders SET meta = meta || $2 WHERE id=$1 AND provider='confirmo' AND provider_ref=$3", [o.id, JSON.stringify({ cryptoStatus: inv.status }), String(inv.id)]);
    return true;
  } catch (e) { console.error('confirmo state', o.code, e && e.message); return false; }
}
// Cancelling an unpaid order: the payment started on it is stopped first where the processor allows it. The order is cancelled
// either way; a payment that still lands afterwards is not lost: settle() holds it for Finance (payReview) with an alert.
// An order held for review (meta.payReview) already has a payment on it: only Finance closes it (reviewOrder), never this.
const NOT_HELD = "NOT (COALESCE(meta, '{}'::jsonb) ? 'payReview')";
async function stopAndCancel(o, why, c) {
  const cur = await (c || db).one('SELECT * FROM orders WHERE id=$1', [o.id]); if (!cur || cur.status !== 'pending' || (cur.meta || {}).payReview) return;
  const stopped = cur.provider_ref ? await stopPayment(cur).catch((e) => { console.error('stop payment', cur.code, e && e.message); return false; }) : true;
  await (c || db).q("UPDATE orders SET status='canceled', meta = meta || $2 WHERE id=$1 AND status='pending' AND " + NOT_HELD, [cur.id, JSON.stringify(Object.assign(why ? { canceledWhy: why } : {}, stopped ? {} : { liveAtCancel: { provider: cur.provider, ref: cur.provider_ref } }))]);
}
async function saveRepriced(o, priced, meta) {
  // a new total: any payment already started at the old total is stopped first; if it cannot be, the order keeps its old price
  if (o.provider_ref && Math.abs(Number(priced.total) - Number(o.total)) >= 0.005 && !(await stopPayment(o))) return null;
  return db.one("UPDATE orders SET lines=$2, items=$3, subtotal=$4, discount=$5, total=$6, promo=$7, meta = meta || $8 WHERE id=$1 AND status='pending' AND " + NOT_HELD + " RETURNING *",
    [o.id, JSON.stringify(priced.lines), JSON.stringify(priced.items || []), priced.subtotal, priced.discount, priced.total, priced.promo || null, JSON.stringify(Object.assign({ pricedAt: new Date().toISOString() }, meta || {}))]);
}
async function createResetOrder(user, body) {
  await maintGuard(user, 'reset order');
  body = body || {};
  const a = await resetTarget(user, body.account);
  const { priced, meta } = await priceReset(user, a, body);
  // one pending reset order per account: pressing Pay again (after a decline, or with other add-ons) updates it instead of leaving extras behind.
  // An order held for review is left alone (Finance decides it), so it is neither repriced nor cancelled here.
  const open = await db.all("SELECT * FROM orders WHERE user_id=$1 AND kind='reset' AND status='pending' AND meta->>'account'=$2 AND " + NOT_HELD + " ORDER BY id DESC", [user.id, a.id]);
  let o = open[0] ? await saveRepriced(open[0], priced, meta) : null;
  for (const x of open.slice(1)) await stopAndCancel(x, 'Replaced by a newer reset order');
  if (!o) o = await insertOrder(user, 'reset', priced, meta);
  if (meta.coupon && !(await holdOrCancel(user, o, meta.coupon, meta.autoCoupon))) return createResetOrder(user, Object.assign({}, body, { noAuto: true }));
  if (Number(o.total) === 0) return finishFree(o);
  return { code: o.code, total: Number(o.total), mode: mode() };
}

async function createActivationOrder(user, body) {
  await maintGuard(user, 'activation order');
  const id = clean(body.account, 40);
  // One at a time per account, across servers: a transaction-scoped advisory lock, and every query below on that transaction's own
  // connection (no extra pool connections held), so two calls at once can never leave two payable orders
  return db.tx(async (c) => { await c.q('SELECT pg_advisory_xact_lock(hashtext($1))', ['activation:' + id]); return activationOrderLocked(c, user, id); });
}
async function activationOrderLocked(c, user, id) {
  const a = await c.one('SELECT * FROM accounts WHERE id=$1 AND user_id=$2', [id, user.id]);
  if (a && core.isPhase1(await core.catalog(), a)) bad(core.PHASE1.fund(false));
  if (!a || a.phase !== 'passed') bad('This account is not waiting for activation.');
  if (!(a.steps || {}).agreement) bad('Sign the funded agreement first.');
  const cat = await core.catalog(); const ord = a.order_id ? await c.one('SELECT items FROM orders WHERE id=$1', [a.order_id]) : null; const fee = core.feesOf(cat, a, ord).activation;
  if (!fee) bad('This account has no activation fee. Sign the agreement to get your funded account.');
  // the per-trader funded cap (traderCaps.funded) is checked before the trader pays, not only when the funded account opens
  await checkCaps(user.id, [{ plan: a.plan, size: a.size, qty: 1, kind: 'funded' }], cat, { q: c });
  // a payment already made (held for review, or paid and opening the funded account) is never asked for twice
  if (await c.one("SELECT 1 FROM orders WHERE user_id=$1 AND kind='activation' AND meta->>'account'=$2 AND (status='paid' OR (status='pending' AND NOT " + NOT_HELD + '))', [user.id, a.id])) bad('Your activation payment for this account has already arrived. Your funded account opens once it is confirmed. You do not need to pay again.', 409);
  // reuse a pending activation order only while it still charges the account's fee
  const existing = await c.one("SELECT * FROM orders WHERE user_id=$1 AND kind='activation' AND status='pending' AND meta->>'account'=$2 AND " + NOT_HELD + " ORDER BY id DESC LIMIT 1", [user.id, a.id]);
  if (existing && Number(existing.total) === fee) return { code: existing.code, total: Number(existing.total), mode: mode() };
  if (existing) for (const x of await c.all("SELECT * FROM orders WHERE user_id=$1 AND kind='activation' AND status='pending' AND meta->>'account'=$2 AND " + NOT_HELD, [user.id, a.id])) await stopAndCancel(x, 'Replaced by a new activation order', c);
  const priced = { lines: [{ label: `${core.kLabel(a.size)} ${(core.planDef(cat, a.plan) || {}).short || a.plan} · Activation Fee`, amount: fee, kind: 'plan' }], subtotal: fee, discount: 0, total: fee, items: [] };
  const o = await insertOrder(user, 'activation', priced, { account: a.id }, c);
  return { code: o.code, total: Number(o.total), mode: mode() };
}

// The account is reset: any other unpaid reset order for it is closed so it can never be charged later (one held for review
// already has a payment on it and stays for Finance)
async function closeOtherResets(o) { for (const x of await db.all("SELECT * FROM orders WHERE kind='reset' AND status='pending' AND user_id=$1 AND meta->>'account'=$2 AND id<>$3 AND " + NOT_HELD, [o.user_id, o.meta.account, o.id])) await stopAndCancel(x, 'Account already reset'); }
async function finishFree(o) {
  // a free order goes through the same locked checks as a paid one, so two free orders at once cannot both use a one-use code or one free reset
  const s = await settle(o, { provider: 'none', method: 'No charge', charged: { amount: 0, currency: 'usd' }, free: true });
  if (s && s.refuse) { await cancelOrder(o, s.refuse); bad(`${s.refuse.replace(/\.$/, '')}. This order was cancelled and you have not been charged. Start a new checkout.`, 409); }
  if (!s || !s.row) { const cur = await db.one('SELECT status, meta FROM orders WHERE id=$1', [o.id]); return { code: o.code, total: 0, paid: !!cur && cur.status === 'paid', accounts: (cur && cur.meta && cur.meta.accounts) || [] }; }
  const r = await core.fulfilOrder(o.id);
  // whoever fulfils it (this call, the sweeper or a staff Fund click) sends the receipt, so it goes once
  if (r && !r.already) await afterFree(r); else if (o.kind === 'reset') await closeOtherResets(o);
  return { code: o.code, total: 0, paid: true, accounts: r.accounts };
}
// What follows fulfilling a free order (provider 'none'): closing the account's other reset orders and the normal receipt, showing
// the discount and a $0.00 total. No staff alert, as before. The receipt never undoes or hides the order: a failure is only logged.
async function afterFree(o) {
  if (o.kind === 'reset') await closeOtherResets(o);
  try { await receiptMail(o, 'none', o.pay_method || 'No charge'); } catch (e) { console.error('free order receipt', o.code, e && e.message); }
}

// ---------- Marking an order paid ----------
// Every way an order becomes paid (Stripe step 2, the Stripe webhook, the confirmation page, Confirmo, TailoredPay, test mode, a free
// order) comes through here. In one transaction, with the order row, the trader's row and the order's promo code locked:
//  - the amount the processor actually took must be the order's total, in US dollars. A PaymentIntent made before the total changed
//    (a code moved to another order, a reprice) would otherwise pay the new order at the old price;
//  - the code limits are checked again against orders that are paid now: one use per trader, first order only, a total-use cap and
//    one-use reward codes. Orders are made and payments started before any of them is paid, so the checks at checkout are not enough;
//  - a reset paid with the account's Free Reset uses it up here, once.
// When something does not match, nothing is fulfilled and the discount is not given: the order is kept for Finance to review
// (meta.payReview, a Risk alert and a staff alert). A free order is refused instead, since nothing was charged.
// how: { provider, ref, method, fp, charged: { amount (cents), currency } or null, free, approved (staff approved a reviewed order) }
const upc = (s) => String(s || '').trim().toUpperCase();
// A first-order-only discount on an order made before orders recorded it (meta.firstOnly): the friend-referral line or a referral code line
const legacyFirst = (o) => !('firstOnly' in (o.meta || {})) && (o.lines || []).some((l) => l.kind === 'discount' && (/^Friend referral/i.test(l.label) || (!o.promo && /^Code \S+: \d+(\.\d+)?% off$/.test(l.label))));
async function codeProblems(c, o) {
  const why = []; const cat = await core.catalog(); const meta = o.meta || {};
  const others = (await c.one("SELECT count(*)::int n FROM orders WHERE user_id=$1 AND status='paid' AND id<>$2", [o.user_id, o.id])).n;
  if (o.promo) {
    const p = (cat.promos || []).find((x) => upc(x.code) === upc(o.promo));
    if (p) { const pr = core.normPromo(p);
      if (pr.total && (await c.one("SELECT count(*)::int n FROM orders WHERE upper(promo)=$1 AND status='paid' AND id<>$2", [pr.code, o.id])).n >= pr.total) why.push(`Promo code ${pr.code} was fully used before this payment finished`);
      if (pr.perTrader && (await c.one("SELECT count(*)::int n FROM orders WHERE user_id=$1 AND upper(promo)=$2 AND status='paid' AND id<>$3", [o.user_id, pr.code, o.id])).n >= pr.perTrader) why.push(`Promo code ${pr.code} was already used by this trader`);
      if (pr.first && others > 0) why.push(`Promo code ${pr.code} is for a first order, and this trader already has a paid order`); }
    // an email-list welcome code works once in all (server/maillist.js)
    else if (/^WELCOME-/.test(upc(o.promo)) && (await c.one("SELECT count(*)::int n FROM orders WHERE upper(promo)=$1 AND status IN ('paid','refunded') AND id<>$2", [upc(o.promo), o.id])).n) why.push(`Welcome code ${upc(o.promo)} was used on another order before this payment finished`);
  }
  if ((meta.firstOnly || legacyFirst(o)) && others > 0 && !why.some((x) => /first order/.test(x))) why.push('A first-order discount was on this order, and this trader already has a paid order');
  if (meta.coupon) {
    const k = await c.one('SELECT * FROM coupons WHERE code=$1 FOR UPDATE', [meta.coupon]);
    if (!k || k.user_id !== o.user_id) why.push(`Reward code ${meta.coupon} does not belong to this trader`);
    // withdrawn after the order was priced (a giveaway place drawn again, dc_giveaway.js): nothing is given for it
    else if ((k.meta || {}).revoked) why.push(`Reward code ${meta.coupon} was withdrawn`);
    else if ((k.used && k.order_id !== o.id) || (k.order_id && k.order_id !== o.id)) why.push(`Reward code ${meta.coupon} was already used or moved to another order`);
  }
  return why;
}
// The same payment: the same processor and the same reference
const samePay = (a, how) => !!a && String(a.provider || '') === String(how.provider || '') && String(a.ref || '') === String(how.ref || '');
// A successful charge for an order that is no longer waiting for one (already paid by another payment, cancelled, or held for
// review with another payment): never dropped. Called inside settle's transaction with the order row locked. Returns null for a
// repeat of a payment already recorded (the same event twice records it once).
//  - cancelled (or failed) with no payment recorded on it yet: the order goes back to pending under payReview, so Finance sees it in
//    the review queue and can approve it (fulfil) or refund it there;
//  - otherwise (paid, refunded, or already under review with another payment): kept in meta.extraPayments for Finance to refund.
async function extraPayment(c, cur, how) {
  const meta = cur.meta || {};
  if (['paid', 'refunded', 'refunding'].includes(cur.status) && samePay({ provider: cur.provider, ref: cur.provider_ref }, how)) return null;
  if (samePay(meta.payReview, how) || samePay((meta.reviewed || {}).was, how)) return null;
  const list = Array.isArray(meta.extraPayments) ? meta.extraPayments : [];
  if (list.some((x) => samePay(x, how))) return null;
  const ch = how.charged || {}; const cents = Number.isFinite(Number(ch.amount)) ? Number(ch.amount) : null;
  const at = new Date().toISOString(); const was = cur.status;
  const x = { provider: how.provider, ref: how.ref || null, amount: cents == null ? null : cents / 100, currency: String(ch.currency || '').toUpperCase() || null, method: how.method || '', at, orderStatus: was };
  if (Number(ch.refunded) > 0) x.refunded = Number(ch.refunded) / 100;
  if (['canceled', 'failed'].includes(was) && !meta.payReview && !meta.reviewed) {
    const why = [`This order was cancelled${meta.canceledWhy ? ' (' + String(meta.canceledWhy).replace(/\.$/, '') + ')' : ''} before this payment arrived. Approve it to fulfil the order as it is, or refund it`];
    if (cents != null && (cents !== Math.round(Number(cur.total) * 100) || String(ch.currency || '').toLowerCase() !== 'usd')) why.push(`${(cents / 100).toFixed(2)} ${String(ch.currency || '?').toUpperCase()} was charged, but the order total is ${money2(cur.total)}`);
    if (x.refunded) why.push(`${x.refunded.toFixed(2)} of this payment was already refunded at the processor`);
    const rv = { why: why.join('. ') + '.', provider: how.provider, ref: how.ref || null, charged: how.charged || null, method: how.method || '', fp: how.fp || null, at, afterCancel: true, was };
    await c.q("UPDATE orders SET status='pending', provider=$2, provider_ref=$3, meta = meta || $4 WHERE id=$1", [cur.id, how.provider, how.ref || null, JSON.stringify({ payReview: rv })]);
    return { extra: x, review: rv, row: null, cur };
  }
  await c.q('UPDATE orders SET meta = meta || $2 WHERE id=$1', [cur.id, JSON.stringify({ extraPayments: list.concat([x]) })]);
  return { extra: x, row: null, cur };
}
async function settle(o, how) {
  const out = await db.tx(async (c) => {
    const cur = await c.one('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [o.id]);
    if (!cur) return null;
    const meta = cur.meta || {};
    // a free order and a staff approval only ever act on a pending order; a charge on any other order is recorded, never dropped
    if (cur.status !== 'pending') return how.free || how.approved ? null : extraPayment(c, cur, how);
    if (meta.payReview && !how.approved) return samePay(meta.payReview, how) ? { held: true } : extraPayment(c, cur, how); // the held payment again changes nothing; another payment is recorded
    // Approve against a refund made in Stripe at the same moment (charge.refunded): whichever locks the row second sees the other.
    // Money already sent back is never approved into accounts; Finance closes the order with Refund instead.
    if (how.approved && meta.refundedAtProcessor) bad(`${money2(meta.refundedAtProcessor.amount)} of this payment was already refunded at the processor, so it cannot be approved. Use Refund to close the order.`, 409);
    // a held Stripe test-mode payment is never approved into accounts in production: no money came in (refund or cancel it instead)
    if (how.approved && how.provider === 'stripe' && isProd() && !testAllowed() && how.charged && how.charged.livemode === false) bad('This was a Stripe test-mode payment: no real money was taken, so it cannot be approved.', 409);
    await c.one('SELECT id FROM users WHERE id=$1 FOR UPDATE', [cur.user_id]);
    if (cur.promo) await c.q('SELECT pg_advisory_xact_lock(hashtext($1))', ['promo:' + upc(cur.promo)]);
    const why = [];
    if (!how.approved) {
      const want = Math.round(Number(cur.total) * 100);
      if (!how.charged || !Number.isFinite(Number(how.charged.amount))) why.push('The processor did not say how much it charged');
      else if (Number(how.charged.amount) !== want || String(how.charged.currency || '').toLowerCase() !== 'usd') why.push(`${(Number(how.charged.amount) / 100).toFixed(2)} ${String(how.charged.currency || '?').toUpperCase()} was charged, but the order total is ${money2(cur.total)}`);
      // the money already went back (a refund made before the success event was handled): nothing is opened, Finance decides
      if (how.charged && Number(how.charged.refunded) > 0) why.push(`${(Number(how.charged.refunded) / 100).toFixed(2)} of this payment was already refunded at the processor`);
      // a Stripe test-mode payment took no money: never fulfilled in production (test keys are refused there, this catches any other way in)
      if (how.provider === 'stripe' && isProd() && !testAllowed() && !(how.charged && how.charged.livemode === true)) why.push('Stripe says this payment was made in test mode (livemode is not true), so no real money was taken. Do not approve it');
      why.push(...(await codeProblems(c, cur)));
      // a card put on the Blocklist after a chargeback (server/disputes.js): the payment is held for a person instead of opening accounts
      { const bl = await require('./disputes').cardBlocked(c, how.fp); if (bl) why.push(`This card (${bl.value}) is on the Blocklist${bl.why ? ': ' + bl.why : ''}. Refund it unless you are sure`); }
    }
    // an activation fee paid for an account that is no longer waiting for it (another activation order was paid first, the funded
    // account is already open, or the evaluation was closed): nothing is opened; the payment is held for Finance to refund
    if (cur.kind === 'activation') { const acct = meta.account; const ac = await c.one('SELECT phase FROM accounts WHERE id=$1', [acct]);
      const kid = await c.one('SELECT id FROM accounts WHERE parent_id=$1', [acct]); const other = await c.one("SELECT code FROM orders WHERE kind='activation' AND status='paid' AND meta->>'account'=$1 AND id<>$2 LIMIT 1", [acct, cur.id]);
      if (!ac || ac.phase !== 'passed' || kid || other) why.push(`Account ${acct} is no longer waiting for its activation fee (${other ? 'activation order ' + other.code + ' was already paid' : kid ? 'its funded account ' + kid.id + ' is already open' : 'the evaluation is ' + (ac ? ac.phase : 'gone')}). Refund this payment`); }
    // the account's Free Reset is used once, here (two reset orders at once cannot both use it)
    if (cur.kind === 'reset' && meta.useFree && !(await c.one('UPDATE accounts SET free_resets=free_resets-1 WHERE id=$1 AND free_resets>0 RETURNING id', [meta.account])) && !how.approved) why.push(`The Free Reset on ${meta.account} was already used`);
    if (why.length) {
      if (how.free) return { refuse: why[0] };
      const rv = { why: why.join('. ') + '.', provider: how.provider, ref: how.ref || null, charged: how.charged || null, method: how.method || '', fp: how.fp || null, at: new Date().toISOString() };
      await c.q('UPDATE orders SET provider=$2, provider_ref=COALESCE($3, provider_ref), meta = meta || $4 WHERE id=$1', [cur.id, how.provider, how.ref || null, JSON.stringify({ payReview: rv })]);
      return { review: rv, row: null, cur };
    }
    const row = await c.one("UPDATE orders SET status='paid', paid_at=now(), provider=$2, provider_ref=$3, pay_method=$4, meta = (meta - 'payReview') || $5 WHERE id=$1 RETURNING *", [cur.id, how.provider, how.ref || null, how.method || '', JSON.stringify(Object.assign(how.fp ? { cardFp: how.fp } : {}, how.approved ? { reviewed: { by: how.approved, at: new Date().toISOString(), was: meta.payReview || null } } : {}))]);
    return { row };
  });
  if (out && out.review) {
    // staff hear about it at once; the order also shows as a Risk alert (server/riskscan.js) until someone decides
    const u = await db.one('SELECT tid, email FROM users WHERE id=$1', [o.user_id]).catch(() => null);
    I.alert('order', `:warning: Order ${o.code} was paid but held for review: ${out.review.why}`, { order: o.code, status: 'review', reason: out.review.why, provider: how.provider, providerRef: how.ref || null, afterCancel: !!out.review.afterCancel, user: u ? { id: u.tid, email: u.email } : null });
    await core.audit(null, 'order.payreview', o.code, out.review).catch(() => {});
    await core.notify(null, o.user_id, `We are checking your payment for ${o.code}`, out.review.afterCancel ? 'Your payment arrived after this order was cancelled. Our team is checking it and will email you soon. You do not need to pay again.' : 'Your payment arrived, but something on the order changed while it was being paid. Our team is checking it and will email you soon. You do not need to pay again.', 'billing').catch(() => {});
  }
  if (out && out.extra) {
    // Finance refunds it (or, for a cancelled order, decides it in the review queue); the audit row is what they search for later
    await core.audit(null, 'order.extra_payment', o.code, Object.assign({ held: !!out.review }, out.extra)).catch(() => {});
    if (!out.review) {
      const u = await db.one('SELECT tid, email FROM users WHERE id=$1', [o.user_id]).catch(() => null); const x = out.extra;
      const amt = x.amount == null ? 'An unknown amount' : `${x.amount.toFixed(2)} ${x.currency || ''}`.trim();
      I.alert('order', `:rotating_light: ${amt} was paid again on order ${o.code} (${x.orderStatus}) via ${x.provider}${x.ref ? ' (' + x.ref + ')' : ''}. The order already had its payment: refund this one.`, { order: o.code, status: 'extra_payment', orderStatus: x.orderStatus, provider: x.provider, providerRef: x.ref, amount: x.amount, currency: x.currency, user: u ? { id: u.tid, email: u.email } : null });
      await core.notify(null, o.user_id, `A second payment arrived for ${o.code}`, `We received another payment for order ${o.code}, which already had its payment. Our team will check it and send the extra payment back to your original payment method. You do not need to do anything.`, 'billing').catch(() => {});
    }
  }
  return out;
}

// The card's fingerprint from the processor, hashed: the same card on a referrer's and a buyer's order means a self-referral
const cardFp = (v) => (v ? require('crypto').createHash('sha256').update('card|' + v).digest('hex') : null);
const stripeFp = (pi) => { const ch = pi && pi.latest_charge && typeof pi.latest_charge === 'object' ? pi.latest_charge : null; const c = ch && ch.payment_method_details && ch.payment_method_details.card; return c && c.fingerprint ? cardFp('stripe|' + c.fingerprint) : null; };
// charged: what the processor says it took ({ amount in cents, currency }). Returns 'paid', 'review' (held for Finance), 'extra'
// (a payment on an order that already had one, recorded in meta.extraPayments) or null (a repeat of a payment already handled).
async function markPaid(o, provider, ref, method, fp, charged, approved) {
  const s = await settle(o, { provider, ref, method, fp, charged, approved });
  if (!s) return null; if (s.extra && !s.review) return 'extra'; if (!s.row) return 'review';
  o = s.row; // the order as it was locked and paid
  // settle has committed 'paid'; if the server stops before this line, sweepUnfulfilled (automations) finishes the order.
  // Whoever actually fulfils it (this call or the sweeper) sends the alert and the receipt, so they go once.
  const f = await core.fulfilOrder(o.id);
  if (f && !f.already) await afterPaid(o, provider, method);
  return 'paid';
}
// What follows a fulfilled payment: the staff alert, closing other reset orders for the account, and the receipt email
async function afterPaid(o, provider, method) {
  { const wu = await db.one('SELECT tid, email FROM users WHERE id=$1', [o.user_id]); const fo = await db.one('SELECT meta FROM orders WHERE id=$1', [o.id]);
    I.alert('order', `:moneybag: New order ${o.code}: $${Number(o.total).toFixed(2)} (${o.lines.filter((l) => l.kind === 'plan').map((l) => l.label).join(', ')}) via ${provider}`, { order: o.code, kind: o.kind, status: 'paid', currency: 'USD', subtotal: Number(o.subtotal), discount: Number(o.discount), total: Number(o.total), promo: o.promo || null, provider, method: method || null, lines: (o.lines || []).map((l) => ({ label: l.label, kind: l.kind || 'plan', amount: Number(l.amount) })), accounts: ((fo && fo.meta && fo.meta.accounts) || (o.meta && o.meta.account ? [o.meta.account] : [])), user: wu ? { id: wu.tid, email: wu.email } : null, paidAt: o.paid_at }); }
  if (o.kind === 'reset') await closeOtherResets(o); // (its Free Reset, if it used one, was used up in settle)
  await receiptMail(o, provider, method);
}
// The receipt email for a paid order (template 'order'). copy: sent again at the trader's request (Sky, server/finconn.js), so the
// last line says it is a copy instead of what happens next. Returns the outbox id; 'off' when Finance switched receipt emails off;
// nothing when nothing was queued (opt.report, an object, is told what happened to it: see mail.sendT).
async function receiptMail(o, provider, method, opt = {}) {
  const u = await db.one('SELECT email, first FROM users WHERE id=$1', [o.user_id]);
  { const cat = await core.catalog(); const it = (o.items || [])[0] || {}; const multi = (o.items || []).length > 1 || Number(it.qty) > 1 || o.kind === 'reset' || o.kind === 'activation'; const nm = o.kind === 'credits' ? '' : o.lines.filter((l) => l.kind === 'plan' || !l.kind).map((l) => l.label).join(', '); /* the order's name, as Billing shows it: "$25K Essential · Evaluation" */ const pl = nm || (it.plan || multi ? (multi ? o.lines.filter((l) => l.kind === 'plan' || !l.kind).map((l) => l.label).join(', ') || (o.lines[0] || {}).label || (o.kind === 'reset' ? 'Reset' : 'Activation Fee') : ((core.planDef(cat, it.plan) || {}).name || it.plan)) : (o.kind === 'reset' ? 'Reset' : o.kind === 'credits' ? (o.lines[0] || {}).label || 'Credits' : o.kind === 'activation' ? 'Activation Fee' : o.kind)); const adds = o.lines.filter((l) => l.kind === 'addon').map((l) => l.label);
    // Finance > Invoices and Receipts: the receipt email can be switched off
    const rcp = ((await db.one("SELECT v FROM kv WHERE k='store.finance.settings'")) || {}).v || {};
    if (rcp.receipts === false) return 'off';
    // accounts sold with an activation fee (Starter): the receipt says it is due only after passing, as checkout did
    const actTxt = ['evaluation', 'mixed'].includes(o.kind) ? [...new Set((o.items || []).filter((x) => Number(x.activation) > 0).map((x) => `${core.kLabel(x.size)} ${(core.planDef(cat, x.plan) || {}).short || x.plan}: ${usd(x.activation)}`))] : [];
    const actLine = actTxt.length ? ` A one-time activation fee is due only when you pass, before your funded account opens (${actTxt.join(', ')}).` : '';
    // what the discount was: the promo code, or else the order's own discount lines (a reward code, a Free Reset, bundle savings)
    const offWhat = o.promo || (o.lines || []).filter((l) => (l.kind === 'discount' || l.kind === 'coupon') && Number(l.amount) < 0).map((l) => l.label).join(', ');
    // whole-dollar orders read "$110", not "$110.00"; an older order with cents keeps them (util.usdFor)
    const m$ = usdFor([o.total, o.discount]);
    // the accounts this order opened, so the receipt can link straight to the first one on FundedSky Trade (they open with the order)
    let trade = null;
    if (!['credits', 'reset'].includes(o.kind)) {
      const ids = (await core.accountsForOrder(o)).filter((a) => a.phase === 'active').map((a) => a.id);
      if (ids.length) trade = await db.one('SELECT id FROM trade_accounts WHERE fs_account = ANY($1) ORDER BY id LIMIT 1', [ids]);
    }
    const opened = (one) => `${one} open. Open FundedSky Trade and sign in with your FundedSky account.`;
    const many = (o.items || []).length > 1 || Number(it.qty) > 1;
    const tradeVars = trade ? { cta: 'Open FundedSky Trade', trade_url: `${require('./trade/bridge').tradeUrl().replace(/\/$/, '')}/?acct=T${trade.id}` } : { cta: 'View Order' };
    return require('./mail').sendT('order', u.email, { first_name: u.first, order: o.code, plan: pl, size: it.size && !multi && !nm ? core.kLabel(it.size) : '', platform: multi ? '' : it.platform || '', addons: adds.join(', '), discount: Number(o.discount) > 0 ? `${offWhat ? offWhat + ' · ' : ''}−${m$(o.discount)}` : '', total: m$(o.total), paid_with: method || provider, next: opt.copy ? 'This is a copy of your receipt, sent again at your request.' : o.kind === 'credits' ? 'Your credits are in your balance now.' : o.kind === 'reset' ? 'Your account is back to its starting balance and ready to trade.' : (o.kind === 'activation' ? opened('Your funded account is') : many ? opened('Your accounts are') : o.kind === 'evaluation' ? opened('Your evaluation account is') : opened('Your account is')) + actLine, url: `${BASE()}/app#billing`, ...tradeVars }, Object.assign({ uid: o.user_id }, opt.report ? { report: opt.report } : {})); }
}
// Paid orders that were never fulfilled: settle commits 'paid' in one transaction and fulfilOrder runs in a second one, so a crash or
// restart between them leaves a paid order with no accounts (and the processor stops retrying once we answered). Run by automations:
// orders paid more than 2 minutes ago (time for the normal path to finish) and within 7 days. fulfilOrder locks the order row and
// skips an order that is already fulfilled, so a sweep racing the normal path fulfils it once. An order that keeps failing is tried
// up to 5 times, with a staff alert on the first failure.
async function sweepUnfulfilled() {
  const rows = await db.all(`SELECT id, code FROM orders WHERE status='paid' AND NOT (COALESCE(meta, '{}'::jsonb) ? 'fulfilled') AND NOT (COALESCE(meta, '{}'::jsonb) ? 'demo')
    AND provider IS DISTINCT FROM 'mock' AND paid_at < now() - interval '2 minutes' AND paid_at > now() - interval '7 days' AND COALESCE((meta->'fulfilFail'->>'n')::int, 0) < 5 ORDER BY paid_at LIMIT 50`);
  let n = 0;
  for (const r of rows) {
    try {
      const f = await core.fulfilOrder(r.id); if (!f || f.already) continue;
      await core.audit(null, 'order.fulfil_recovered', r.code, { accounts: f.accounts || [], paidAt: f.paid_at });
      // a free order (finishFree) has no staff alert; it gets its receipt and closes the account's other reset orders
      if (f.provider === 'none') await afterFree(f); else await afterPaid(f, f.provider, f.pay_method);
      n++;
    } catch (e) {
      const fail = await db.one("UPDATE orders SET meta = meta || jsonb_build_object('fulfilFail', jsonb_build_object('n', COALESCE((meta->'fulfilFail'->>'n')::int, 0) + 1, 'msg', $2::text, 'at', now())) WHERE id=$1 RETURNING (meta->'fulfilFail'->>'n')::int n", [r.id, String((e && e.message) || e).slice(0, 300)]).catch(() => null);
      console.error('fulfil sweep', r.code, e && e.message);
      await core.audit(null, 'order.fulfil_failed', r.code, { error: String((e && e.message) || e).slice(0, 300), attempt: fail ? fail.n : null }).catch(() => {});
      if (fail && fail.n === 1) I.alert('order', `:rotating_light: Order ${r.code} is paid but could not be fulfilled: ${String((e && e.message) || e).slice(0, 200)}. It is retried automatically; check it in Orders.`, { order: r.code, status: 'unfulfilled', reason: String((e && e.message) || e).slice(0, 300) });
    }
  }
  return n;
}

function stripeMethod(pi) {
  const ch = pi.latest_charge && typeof pi.latest_charge === 'object' ? pi.latest_charge : null; const c = ch && ch.payment_method_details && ch.payment_method_details.card;
  if (!c) return 'Card';
  const brand = { visa: 'Visa', mastercard: 'Mastercard', amex: 'Amex', discover: 'Discover' }[c.brand] || 'Card';
  return `${c.wallet ? ({ apple_pay: 'Apple Pay', google_pay: 'Google Pay' }[c.wallet.type] || brand) + ' · ' : ''}${brand} •••• ${c.last4}`;
}
// What Stripe actually took, for the amount check in settle: a PaymentIntent's amount received, or a Checkout page's total
const piRefunded = (pi) => { const ch = pi && pi.latest_charge && typeof pi.latest_charge === 'object' ? pi.latest_charge : null; return ch ? (ch.refunded ? Math.max(Number(ch.amount_refunded) || 0, Number(ch.amount) || 1) : Number(ch.amount_refunded) || 0) : 0; };
// livemode: Stripe's own flag (false for a test-mode payment, which took no money); settle holds anything else in production
const piCharged = (pi) => (pi ? Object.assign({ amount: pi.amount_received != null ? pi.amount_received : pi.amount, currency: pi.currency, livemode: pi.livemode === true }, piRefunded(pi) > 0 ? { refunded: piRefunded(pi) } : {}) : null);
const sessCharged = (s) => (s ? { amount: s.amount_total, currency: s.currency, livemode: s.livemode === true } : null);
// The decline reason as the trader reads it in the cardfail email. The processor's own text (Stripe's message, NMI's responsetext)
// can be technical or odd, so it only goes to staff (lastDecline, the alert); the trader gets one of these plain lines.
function declineText(raw) {
  const t = String(raw || '').toLowerCase();
  if (/expir/.test(t)) return 'Card expired';
  if (/insufficient|not enough|nsf|funds/.test(t)) return 'Not enough funds';
  if (/cvc|cvv|security code|avs|zip|postal|address|incorrect|invalid card|card number|mismatch|no match|did ?n.?t match|does ?n.?t match/.test(t)) return "Card details didn't match";
  return 'Declined by your bank';
}
// A card was declined: remember why and tell staff. eventId: the processor's id for this decline (a repeated webhook counts once).
// It counts toward the decline caps (server/guard.js); when this order reaches its cap, a payment started at Stripe is stopped,
// so its client secret cannot be used to try more cards without coming back through POST /orders/:code/pay.
// Only an order still waiting for its payment: a decline for an old attempt that arrives after the order was paid, cancelled or
// held for review is ignored (no email, no alert, no count). The Stripe webhook also reads the PaymentIntent again first (stripeEvent).
async function declined(o, reason, eventId) {
  if (!(await db.one("UPDATE orders SET meta = meta || $2 WHERE id=$1 AND status='pending' AND NOT (COALESCE(meta, '{}'::jsonb) ? 'payReview') RETURNING id", [o.id, JSON.stringify({ lastDecline: reason || 'Declined', declinedAt: new Date().toISOString() })]))) return false;
  try { const caps = await require('./guard').countDecline(o, eventId);
    if (caps.includes('o')) { const cur = await db.one('SELECT * FROM orders WHERE id=$1', [o.id]); if (cur && cur.provider === 'stripe') await stopPayment(cur).catch((e) => console.error('decline cap stop', o.code, e.message)); } }
  catch (e) { console.error('decline count', o.code, e.message); }
  const u = await db.one('SELECT email, tid FROM users WHERE id=$1', [o.user_id]); I.alert('decline', `:warning: Card declined on ${o.code} (${u ? u.tid : 'user ' + o.user_id}): ${reason || 'declined'}`, { order: o.code, kind: o.kind, total: Number(o.total), currency: 'USD', reason: reason || 'Declined', provider: o.provider || null, user: u ? { id: u.tid, email: u.email } : null });
  // The card-payment email (cardfail; payfail is the payout email), once per order. The flag is checked and set in one UPDATE, so the
  // processor's webhook and the payment page reporting the same decline send one email. mail.t skips demo traders and applies
  // the template's rules (required, suppression list, test mode).
  const first = await db.one("UPDATE orders SET meta = COALESCE(meta, '{}'::jsonb) || '{\"payfailSent\":true}'::jsonb WHERE id=$1 AND NOT (COALESCE(meta, '{}'::jsonb) ? 'payfailSent') RETURNING id", [o.id]);
  if (first) { const item = (o.lines || []).filter((l) => l.kind === 'plan' || !l.kind).map((l) => l.label).join(', ') || ((o.lines || [])[0] || {}).label || '';
    require('./mail').t('cardfail', o.user_id, { order: o.code, reason: declineText(reason), plan: item, size: '', amount: usd(o.total), url: require('./auth').BASE() + '/checkout/payment?order=' + o.code }); }
}

// ---------- Checks again when an order is opened or paid ----------
// An unpaid order can sit for hours or days. Before any charge the order is priced again with today's rules:
// one-use and first-order codes, reward codes, account limits, the credits daily cap, an account that was already reset,
// and prices or promotions that changed. If anything is different the order is updated (or cancelled) and the trader is told; nothing is charged at an old price.
const queue = new Map(); // one payment step at a time per trader, so two pending orders cannot both pass the checks
function serial(key, fn) { const run = (queue.get(key) || Promise.resolve()).then(fn); const tail = run.catch(() => {}); queue.set(key, tail); tail.then(() => { if (queue.get(key) === tail) queue.delete(key); }); return run; }
const EXPIRE_MS = 24 * 3600e3; // an unpaid order keeps its price for 24 hours; after that it is expired and priced again when reopened
const isStale = (o) => Date.now() - new Date((o.meta && o.meta.pricedAt) || o.created_at).getTime() > EXPIRE_MS;
const gone = (msg) => bad(msg, 409);
const cancelOrder = (o, why) => stopAndCancel(o, why);
const changedErr = (o, why, stale) => { const e = new HttpError(409, `${why ? why.replace(/[.\s]+$/, '') + '. ' : (stale ? 'This order was more than a day old, so it was priced again. ' : 'Prices changed after this order was made. ')}Your order is now ${usd(o.total)}. Check the total and pay again.`); e.repriced = true; e.total = Number(o.total); return e; };
// Account orders: price the same cart again. A code that no longer applies is taken off (the reason is kept for the message).
async function repriceCart(user, o) {
  const meta = o.meta || {}; const items = (o.items || []).map((i) => ({ plan: i.plan, size: i.size, platform: i.platform, addons: i.addons, qty: i.qty }));
  let p; let why = '';
  try { p = await core.priceCart(items, { promo: o.promo || undefined, userId: user.id }); }
  catch (e) { if (!(e instanceof HttpError) || e.status !== 400 || !o.promo) throw e; why = e.message; p = await core.priceCart(items, { userId: user.id }); }
  // only the reward code this order was made with counts (a card that would be picked automatically today is left for the next order)
  const auto = p.lines.filter((l) => l.kind === 'coupon'); if (auto.length) { p.lines = p.lines.filter((l) => l.kind !== 'coupon'); p.discount = round2(p.discount + auto.reduce((n, l) => n + Number(l.amount), 0)); }
  let coupon = meta.coupon || null;
  if (coupon) {
    const c = await db.one('SELECT * FROM coupons WHERE code=$1 AND user_id=$2', [coupon, user.id]);
    const taken = c && c.used && (await db.one("SELECT 1 FROM orders WHERE user_id=$1 AND status='paid' AND id<>$2 AND meta->>'coupon'=$3", [user.id, o.id, coupon]));
    const expired = c && (c.expires_at ? new Date(c.expires_at) < new Date() : new Date(c.created_at) < new Date(Date.now() - 90 * 86400000));
    const left = round2(p.subtotal - p.discount);
    // a code held by another unpaid order (it was moved there) no longer counts on this one
    const moved = c && !c.used && c.order_id && c.order_id !== o.id && (await db.one("SELECT 1 FROM orders WHERE id=$1 AND status='pending' AND meta->>'coupon'=$2", [c.order_id, coupon]));
    if (!c || taken || expired || moved) { why = why || (taken ? 'Your reward code was already used on another order' : expired ? 'Your reward code has expired' : moved ? 'Your reward code is now on another order' : 'Your reward code is no longer valid'); coupon = null; }
    // priced by the same code as checkout (core.priceCart), so the order and the first quote always agree
    else { try { p = await core.priceCart(items, { promo: why ? undefined : (o.promo || undefined), coupon, userId: user.id, anyUse: true }); } catch (e) { if (!(e instanceof HttpError) || e.status !== 400) throw e; why = why || e.message; coupon = null; } }
  }
  p.total = Math.max(0, round2(p.subtotal - p.discount));
  return { p, meta: { coupon, affiliate: p.affiliate || null, firstOnly: !!p.firstOnly }, why };
}
// Returns the order as it should be charged now. Throws 409 when it had to be cancelled, or (strict) when its total changed.
async function freshen(user, o, strict) {
  if (o.status !== 'pending') return o;
  const same = (p) => Math.abs(Number(p.total) - Number(o.total)) < 0.005;
  if (['evaluation', 'instant', 'mixed'].includes(o.kind)) {
    let r;
    try { r = await repriceCart(user, o); }
    catch (e) { if (!(e instanceof HttpError) || e.status !== 400) throw e; if (!strict) return o; await cancelOrder(o, e.message); gone(`This order can no longer be paid (${String(e.message).replace(/\.$/, '')}). You have not been charged. Start a new checkout.`); }
    if (strict) { try { await checkLimits(user, r.p.items); } catch (e) { if (e instanceof HttpError) e.message += ' You have not been charged.'; throw e; } }
    if (same(r.p) && !r.why) return o;
    const n = await saveRepriced(o, r.p, r.meta); if (!n) return o;
    if (strict) throw changedErr(n, r.why, isStale(o));
    n.note = `${r.why ? r.why.replace(/[.\s]+$/, '') + ', so the total was updated.' : isStale(o) ? 'This order was more than a day old, so the total was updated to today\'s price.' : 'Prices changed after this order was made, so the total was updated.'}`; return n;
  }
  if (o.kind === 'reset') {
    const a = await db.one('SELECT * FROM accounts WHERE id=$1 AND user_id=$2', [o.meta.account, user.id]);
    const again = a && o.meta.resetCount != null && Number(a.reset_count || 0) !== Number(o.meta.resetCount);
    const perps = !!a && await PW.isPerps(a);
    if (!a || a.kind !== 'evaluation' || !['active', 'breached'].includes(a.phase) || again || perps) {
      if (!strict) return o;
      await cancelOrder(o, again ? 'Account already reset' : perps ? 'FundedSky Trade accounts cannot be reset' : 'Account can no longer be reset');
      gone(again ? `${o.meta.account} was already reset after this order was made, so the order was cancelled. You have not been charged.` : perps ? PW.NO_RESET + ' The order was cancelled. You have not been charged.' : 'This account can no longer be reset, so the order was cancelled. You have not been charged.');
    }
    let r; let why = '';
    try { r = await priceReset(user, a, { addons: o.meta.addons, coupon: o.meta.coupon, noAuto: true }); }
    catch (e) { if (!(e instanceof HttpError) || e.status !== 400 || !o.meta.coupon) throw e; why = e.message === 'That reward code is not valid.' ? 'Your reward code was already used.' : e.message; r = await priceReset(user, a, { addons: o.meta.addons, noAuto: true }); }
    if (same(r.priced) && !why) return o;
    const n = await saveRepriced(o, r.priced, r.meta); if (!n) return o;
    if (strict) throw changedErr(n, why, isStale(o));
    n.note = why ? why.replace(/[.\s]+$/, '') + ', so the total was updated.' : 'The total was updated to today\'s price.'; return n;
  }
  if (!strict) return o;
  if (o.kind === 'activation') {
    const a = await db.one('SELECT phase FROM accounts WHERE id=$1 AND user_id=$2', [o.meta.account, user.id]);
    if (!a || a.phase !== 'passed') { await cancelOrder(o, 'Account not waiting for activation'); gone('This account is no longer waiting for activation, so the order was cancelled. You have not been charged.'); }
  }
  if (o.kind === 'credits') {
    const PK = require('./packs'); const cap = Number(((await PK.config()).rules || {}).dailyCap || 0); const fmt = (n) => Number(n).toLocaleString('en-US');
    if (cap) { const today = (await db.one("SELECT COALESCE(sum(delta),0)::int n FROM points_log WHERE user_id=$1 AND kind='bought' AND created_at >= date_trunc('day', now())", [user.id])).n;
      if (today + Number(o.meta.credits || 0) > cap) bad(`You can buy up to ${fmt(cap)} credits a day, and you have bought ${fmt(today)} today. You have not been charged. Try again tomorrow or pick a smaller amount.`); }
  }
  return o;
}
// A reward code from an email or the Rewards page, put on an unpaid account order (the checkout reminder link does this)
async function applyCode(user, code, body) {
  await maintGuard(user, 'code');
  return serial(user.id, async () => {
    const o = await db.one('SELECT * FROM orders WHERE code=$1 AND user_id=$2', [clean(code, 30), user.id]);
    if (!o) bad('Order not found', 404);
    if (o.status !== 'pending' || !['evaluation', 'instant', 'mixed'].includes(o.kind)) bad('A code can only be added to an unpaid account order.');
    const cp = await db.one('SELECT code FROM coupons WHERE upper(code)=upper($1) AND user_id=$2', [clean((body || {}).code, 40), user.id]);
    if (!cp) bad('That reward code is not valid.');
    if (o.meta && o.meta.coupon === cp.code) return { code: o.code, total: Number(o.total), applied: true };
    const items = (o.items || []).map((i) => ({ plan: i.plan, size: i.size, platform: i.platform, addons: i.addons, qty: i.qty }));
    let p; try { p = await core.priceCart(items, { promo: o.promo || undefined, coupon: cp.code, userId: user.id }); } catch (e) { if (!(e instanceof HttpError) || !o.promo || /reward|expired/i.test(e.message)) throw e; p = await core.priceCart(items, { coupon: cp.code, userId: user.id }); }
    // A payment already started on this order (at its old total) or on an order losing the code (at its discounted total) is
    // stopped first, so neither old amount can be paid later. One that cannot be stopped (it is being paid) keeps everything as it is.
    if (o.meta && o.meta.payReview) bad('A payment for this order is being checked by our team, so its code cannot change.', 409);
    const holders = await db.all("SELECT * FROM orders WHERE user_id=$1 AND status='pending' AND id<>$2 AND meta->>'coupon'=$3", [user.id, o.id, cp.code]);
    for (const x of holders) if (!(await stopPayment(x))) bad(`This code is on your order ${x.code}, which is being paid. Finish that order first.`, 409);
    if (!(await stopPayment(o))) bad('A payment for this order is already on its way, so its code cannot change now. Wait a minute and check your Billing page.', 409);
    // one order per code: it comes off any other unpaid order that carried it
    for (const x of holders) { await db.q("UPDATE orders SET meta = meta || '{\"coupon\":null}'::jsonb WHERE id=$1", [x.id]); x.meta.coupon = null; await freshen(user, x, false).catch(() => {}); }
    const n = await saveRepriced(o, p, { coupon: p.coupon || cp.code, affiliate: p.affiliate || null, firstOnly: !!p.firstOnly });
    if (n) await db.q('UPDATE coupons SET order_id=$2 WHERE code=$1 AND user_id=$3 AND used=false', [p.coupon || cp.code, o.id, user.id]); // this order holds the code now
    if (n && Number(n.total) === 0) return finishFree(n);
    return { code: o.code, total: Number((n || o).total), applied: true };
  });
}

// One payment at a time per trader. An order with a promo code that has a total-use limit also waits its turn behind every other
// order paying with that code, so the limit is checked against orders that have finished paying (two traders paying in the same
// moment could otherwise both get the last use).
// ctx.ip: the buyer's address as the server sees it (req.ip, behind the trusted proxy), for the gateway's fraud checks
function payOrder(user, code, body, ctx) { return serial(user.id, async () => {
  const o = await db.one("SELECT promo FROM orders WHERE code=$1 AND user_id=$2 AND status='pending'", [clean(code, 30), user.id]); const pc = o && o.promo ? String(o.promo).toUpperCase() : '';
  const capped = pc && ((await core.catalog()).promos || []).some((p) => String(p.code || '').toUpperCase() === pc && Number(p.total) > 0);
  return capped ? serial('promo:' + pc, () => payOrderNow(user, code, body || {}, ctx || {})) : payOrderNow(user, code, body || {}, ctx || {}); }); }
// One live payment per order: a payment already started on it (a Stripe PaymentIntent or Checkout page, a Confirmo invoice) is
// stopped before another one starts, so the trader cannot pay twice. One that cannot be stopped (it is being paid, or a crypto
// invoice is still open) refuses the new one.
async function startFresh(o) {
  if (!o.provider_ref || (await stopPayment(o))) return;
  if (o.provider === 'confirmo') bad('You started a crypto payment for this order. Finish it, or wait for its invoice to expire (about 15 minutes) before paying another way.', 409);
  bad('A payment for this order is already on its way. Wait a minute and check your Billing page before paying again.', 409);
}
async function payOrderNow(user, code, body, ctx = {}) {
  await maintGuard(user, 'payment');
  await refreshMode();
  let o = await db.one('SELECT * FROM orders WHERE code=$1 AND user_id=$2', [clean(code, 30), user.id]);
  if (!o) bad('Order not found', 404);
  if (o.status === 'paid') return { paid: true, code: o.code };
  if (o.status !== 'pending') bad(o.status === 'canceled' ? `This order was cancelled${o.meta && o.meta.canceledWhy ? ' (' + String(o.meta.canceledWhy).toLowerCase() + ')' : ''}. You have not been charged.` : 'This order can no longer be paid.', 409);
  if (o.meta && o.meta.payReview) bad('A payment for this order arrived and our team is checking it. You do not need to pay again; we will email you.', 409);
  await require('./packs').payGuard(o); // Packs switched off: a credits order is cancelled instead of charged
  const method = body.method || 'card';
  // Stripe step 2 (the bank already approved the payment) only records it; every other step is checked before anything is charged
  if (!body.paymentIntent) { o = await freshen(user, o, true); if (Number(o.total) === 0) { const r = await finishFree(o); return { paid: true, code: r.code }; } }
  const total = Number(o.total);
  // Crypto through Confirmo
  if (method === 'crypto') {
    const c = await I.cfg('confirmo'); if (!c) bad('Crypto checkout is not available right now. Use a card.');
    // the invoice already open for this order at this total is shown again instead of a second one
    if (o.provider === 'confirmo' && o.provider_ref && o.meta && o.meta.cryptoUrl && Math.abs(Number(o.meta.cryptoTotal) - total) < 0.005 && !(await stopPayment(o))) return { redirect: o.meta.cryptoUrl };
    await startFresh(o);
    const r = await fetch(CONFIRMO_BASE + '/api/v3/invoices', { method: 'POST', headers: { Authorization: 'Bearer ' + c.apiKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ invoice: { amount: total, currencyFrom: 'USD' }, settlement: { currency: c.settlement || null }, product: { name: `FundedSky ${o.code}`, description: o.lines.map((l) => l.label).join(', ').slice(0, 200) }, reference: o.code, customerEmail: user.email, notifyUrl: `${BASE()}/api/hooks/confirmo`, returnUrl: `${BASE()}/checkout/confirmed?order=${o.code}` }), signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => ({})); if (!r.ok || !j.url) bad('Crypto checkout failed to start: ' + (j.message || r.status));
    // a new invoice: an expired or failed earlier one no longer describes this order (recheckConfirmo skips orders marked cryptoStatus)
    await db.q("UPDATE orders SET provider='confirmo', provider_ref=$2, meta = (meta - 'cryptoStatus') || $3 WHERE id=$1", [o.id, j.id, JSON.stringify({ cryptoUrl: j.url, cryptoTotal: total })]);
    return { redirect: j.url };
  }
  // Cards through TailoredPay (NMI gateway) with a Collect.js token
  if ((MODE.card === 'tailoredpay' && method === 'card') || (method === 'tailoredpay' && MODE.tokenizationKey)) {
    if (!body.token) bad('Card details are missing. Enter your card again.');
    await startFresh(o);
    const c = await I.cfg('tailoredpay');
    const u = await db.one('SELECT * FROM users WHERE id=$1', [user.id]);
    const r = await I.nmi(c, { type: 'sale', amount: total.toFixed(2), currency: 'USD', payment_token: body.token, orderid: o.code, order_description: o.lines.map((l) => l.label).join(', ').slice(0, 250), email: u.email, first_name: u.first, last_name: u.last, country: u.country, ipaddress: require('./auth').normIp(ctx.ip) || '', descriptor: c.descriptor || '' });
    if (r.response === '1') { return (await markPaid(o, 'tailoredpay', r.transactionid, `Card ${r.cc_number ? '•••• ' + String(r.cc_number).slice(-4) : ''}`.trim(), r.cc_number ? cardFp('nmi|' + r.cc_number + '|' + (r.cc_exp || '')) : null, { amount: Math.round(total * 100), currency: 'usd' })) === 'review' ? { pending: true, review: true, code: o.code } : { paid: true, code: o.code }; }
    await declined(o, r.responsetext || 'Declined', r.transactionid ? 'nmi:' + r.transactionid : null);
    const e = new Error((r.response === '2' ? 'Your card was declined: ' : 'The payment could not be processed: ') + (r.responsetext || 'try another card') + (MODE.card === 'tailoredpay' && MODE.stripe ? '. You can also try again with the other card option on this page.' : '')); e.status = 402; e.fallback = MODE.card === 'tailoredpay' && MODE.stripe; throw e;
  }
  const stripe = await stripeClient();
  // Stripe card fields on our page: step 1 makes a PaymentIntent, the browser confirms it (with 3-D Secure when the bank asks),
  // step 2 checks it here. The webhook marks it paid too, so a closed tab still completes the order.
  if (stripe && MODE.card === 'stripe' && method === 'card') {
    if (body.paymentIntent) {
      const pi = await stripe.paymentIntents.retrieve(clean(body.paymentIntent, 80), { expand: ['latest_charge'] });
      if (!pi.metadata || pi.metadata.order !== o.code) bad('This payment does not match the order.');
      // the amount Stripe took must be this order's total (settle checks it with the order locked)
      if (pi.status === 'succeeded') { return (await markPaid(o, 'stripe', pi.id, stripeMethod(pi), stripeFp(pi), piCharged(pi))) === 'review' ? { pending: true, review: true, code: o.code } : { paid: true, code: o.code }; }
      if (pi.status === 'processing') return { pending: true, code: o.code };
      bad('The payment was not completed. Try again or use another card.', 402);
    }
    const sc = (await I.cfg('stripe')) || {}; const u = await db.one('SELECT * FROM users WHERE id=$1', [user.id]);
    const amount = Math.round(total * 100);
    let pi = o.provider === 'stripe' && String(o.provider_ref || '').startsWith('pi_') ? await stripe.paymentIntents.retrieve(o.provider_ref, { expand: ['latest_charge'] }).catch(() => null) : null;
    if (pi && pi.status === 'succeeded') { return (await markPaid(o, 'stripe', pi.id, stripeMethod(pi), stripeFp(pi), piCharged(pi))) === 'review' ? { pending: true, review: true, code: o.code } : { paid: true, code: o.code }; }
    if (!pi || !['requires_payment_method', 'requires_confirmation', 'requires_action'].includes(pi.status) || pi.amount !== amount) {
      // the PaymentIntent, Checkout page or crypto invoice already started on this order is stopped first (startFresh)
      await startFresh(o);
      pi = await stripe.paymentIntents.create({ amount, currency: 'usd', payment_method_types: ['card'], receipt_email: u.email, description: `FundedSky ${o.code}: ` + o.lines.map((l) => l.label).join(', ').slice(0, 300),
        metadata: { order: o.code, user: String(user.id) }, statement_descriptor_suffix: sc.descriptor ? String(sc.descriptor).slice(0, 22) : undefined }, { idempotencyKey: `${o.code}-${amount}-${Date.now() >> 16}` });
      await db.q('UPDATE orders SET provider_ref=$2, provider=$3 WHERE id=$1', [o.id, pi.id, 'stripe']);
    }
    return { clientSecret: pi.client_secret, name: `${u.first || ''} ${u.last || ''}`.trim(), email: u.email };
  }
  // Stripe's hosted page: Apple Pay and Google Pay, the backup choice, or the main card flow when no publishable key is set
  if (stripe && (MODE.card === 'stripe-hosted' || method === 'stripe' || method === 'apple')) {
    await startFresh(o);
    const sess = await stripe.checkout.sessions.create({
      mode: 'payment', customer_email: user.email, client_reference_id: o.code,
      line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: Math.round(total * 100), product_data: { name: `FundedSky ${o.code}`, description: o.lines.map((l) => l.label).join(', ').slice(0, 300) } } }],
      payment_intent_data: { metadata: { order: o.code } },
      metadata: { order: o.code }, success_url: `${BASE()}/checkout/confirmed?order=${o.code}&session_id={CHECKOUT_SESSION_ID}`, cancel_url: `${BASE()}/checkout/payment?order=${o.code}&canceled=1`
    });
    await db.q('UPDATE orders SET provider_ref=$2, provider=$3 WHERE id=$1', [o.id, sess.id, 'stripe']);
    return { redirect: sess.url };
  }
  if (method === 'apple') bad(MODE.live ? 'Apple Pay is not available right now. Use a card.' : 'Apple Pay is not available in test mode. Use the test card.');
  if (MODE.live) bad('Card payments are not available right now. Try crypto, or contact support.');
  // Built-in test mode: only while no payment provider is connected, and only where test payments are allowed (testAllowed)
  if (!testAllowed()) { console.error(`[payments] checkout refused for ${o.code}: no payment processor is connected and test payments are off`); bad('Payments are not available right now. You have not been charged. Please try again later or contact support.', 503); }
  const num = String(body.card || '').replace(/\D/g, '');
  if (num === '4000000000000002') { await declined(o, 'Declined by the bank (test card)'); const e = new Error('Your card was declined: try another card.'); e.status = 402; throw e; }
  if (num !== '4242424242424242') bad('Test mode: use the test card 4242 4242 4242 4242 with any future date and a 3 or 4 digit CVC.');
  const ex = /^(\d{2})\s*\/\s*(\d{2})$/.exec(String(body.exp || '').trim()); if (!ex || +ex[1] < 1 || +ex[1] > 12) bad('Enter the expiry as MM / YY.');
  { const now = new Date(); if (2000 + +ex[2] < now.getFullYear() || (2000 + +ex[2] === now.getFullYear() && +ex[1] < now.getMonth() + 1)) bad('That card has expired. Use a future expiry date.'); }
  if (!/^\d{3,4}$/.test(String(body.cvc || '').trim())) bad('Enter the 3 or 4 digit CVC from the back of the card.'); // a card processor refuses a short CVC, so test mode does too
  // test mode "charges" the total the order had when the card was checked
  if ((await markPaid(o, 'test', 'test_' + Date.now(), 'Test Card •••• 4242', null, { amount: Math.round(total * 100), currency: 'usd' })) === 'review') return { pending: true, review: true, code: o.code };
  return { paid: true, code: o.code };
}

// A paid order's 2-Step evaluations and their two profit targets (dollars), from the rules each account was sold with (its snapshot):
// the confirmation page says Phase 1, then Phase 2. One-step accounts are not listed.
async function twoStepTargets(o) {
  const ids = ((o.meta && o.meta.accounts) || []).filter((x) => typeof x === 'string'); if (!ids.length) return [];
  const cat = await core.catalog(); const out = [];
  for (const a of await db.all('SELECT * FROM accounts WHERE id = ANY($1::text[]) AND user_id=$2 ORDER BY id', [ids, o.user_id])) {
    if (a.kind !== 'evaluation' || Number(a.stage || 1) !== 1 || !R.isTwoStep(cat, a)) continue;
    const t1 = Number(R.rulesFor(cat, a).target) || 0; const t2 = Number(R.rulesFor(cat, Object.assign({}, a, { stage: 2 })).target) || 0;
    if (t1 > 0 && t2 > 0) out.push({ account: a.id, size: a.size, t1, t2 });
  }
  return out;
}
async function getOrder(user, code, sessionId) {
  let o = await db.one('SELECT * FROM orders WHERE code=$1 AND user_id=$2', [clean(code, 30), user.id]);
  if (!o) bad('Order not found', 404);
  const stripe = o.provider === 'stripe' ? await stripeClient() : null;
  if (o.status === 'pending' && stripe && (sessionId || o.provider_ref)) {
    const ref = sessionId || o.provider_ref;
    if (String(ref).startsWith('pi_')) { const pi = await stripe.paymentIntents.retrieve(ref, { expand: ['latest_charge'] }).catch(() => null); if (pi && pi.status === 'succeeded' && pi.metadata && pi.metadata.order === o.code) { await markPaid(o, 'stripe', pi.id, stripeMethod(pi), stripeFp(pi), piCharged(pi)); o = await db.one('SELECT * FROM orders WHERE id=$1', [o.id]); } }
    else { const s = await stripe.checkout.sessions.retrieve(ref).catch(() => null);
      if (s && s.payment_status === 'paid' && s.metadata && s.metadata.order === o.code) { await markPaid(o, 'stripe', s.payment_intent || s.id, 'Card', null, sessCharged(s)); o = await db.one('SELECT * FROM orders WHERE id=$1', [o.id]); } }
  }
  // opened again before any payment was started: show today's total (a stale code, a price change, or an order more than a day old)
  let note = ''; if (o.status === 'pending' && !sessionId && !o.provider_ref) { const n = await serial(user.id, async () => freshen(user, await db.one('SELECT * FROM orders WHERE id=$1', [o.id]), false)).catch(() => null); if (n) { note = n.note || ''; o = n; } }
  // an account order that is still waiting for payment shows the free packs it will earn, like the cart summary did (shown only, never stored)
  const freeLine = !['paid', 'refunded', 'canceled'].includes(o.status) && !['reset', 'activation', 'credits'].includes(o.kind) ? await require('./packs').ladderLine(o.items, Number(o.total)).catch(() => null) : null;
  return { note: note || undefined, canceledWhy: o.status === 'canceled' ? (o.meta && o.meta.canceledWhy) || '' : undefined, code: o.code, kind: o.kind, status: o.status, provider: o.provider, lines: freeLine ? o.lines.concat([freeLine]) : o.lines, items: o.items, act: core.actNotes(await core.catalog(), o.items, o.kind), subtotal: Number(o.subtotal), discount: Number(o.discount), total: Number(o.total), accounts: (o.meta && o.meta.accounts) || [], twoStep: o.status === 'paid' && ['evaluation', 'mixed'].includes(o.kind) ? await twoStepTargets(o).catch((e) => { console.error('order 2-step targets', e.message); return []; }) : [], account: o.meta && o.meta.account, credits: (o.meta && (o.meta.creditsAdded || o.meta.credits)) || 0, packs: (o.meta && o.meta.packsGranted && o.meta.packsGranted.label) || '', balance: (await db.one('SELECT points FROM users WHERE id=$1', [user.id])).points, mode: mode(), email: user.email };
}

async function hookLog(provider, event, ok, detail) { await db.q('INSERT INTO webhook_log(provider,event,ok,detail) VALUES($1,$2,$3,$4)', [provider, event || '', ok, String(detail || '').slice(0, 500)]).catch(() => {}); }
// Stripe. Checked with the saved signing secret even while Stripe is switched off in Settings (a payment can still complete), each
// event id is handled once (webhook_events), and an answer of 2xx means it was handled. A success that arrives after the payment
// was already refunded (events out of order) is held for review instead of opening accounts (settle).
async function webhook(req, res) {
  const H = require('./hooks');
  const c = (await H.stored('stripe')) || {}; const secret = c.webhookSecret || process.env.STRIPE_WEBHOOK_SECRET; const key = c.secretKey || process.env.STRIPE_SECRET_KEY;
  if (!key || !secret) { await H.refused('stripe', req, 'not configured'); return res.status(400).send('webhook not configured'); }
  const stripe = stripeFor(key);
  let ev;
  try { ev = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], secret); } catch (e) { await H.refused('stripe', req, 'bad signature'); return res.status(400).send('bad signature'); }
  try {
    const r = await H.once('stripe', ev.id, () => stripeEvent(stripe, ev));
    if (r.busy) return H.busy(res, 'stripe', ev.id);
    await H.log('stripe', r.repeat ? 'repeat ignored' : ev.type, true, JSON.stringify({ event: ev.id, object: (ev.data && ev.data.object && ev.data.object.id) || null }));
    res.json({ received: true });
  } catch (e) { console.error('webhook', ev.type, e && e.message); await H.log('stripe', ev.type, false, String((e && e.message) || e).slice(0, 200)); res.status(500).send('error'); }
}
// A success event for the payment that already paid this order (Stripe sends checkout.session.completed and
// payment_intent.succeeded for one payment): nothing to read again. Any other success reaches settle, which records a payment
// on an order that is no longer pending instead of dropping it.
const paidBy = (o, ref) => !!o && o.status !== 'pending' && o.provider === 'stripe' && !!ref && o.provider_ref === ref;
const idOf = (x) => (x && typeof x === 'object' ? x.id : x) || null;
async function stripeEvent(stripe, ev) {
  if (ev.type === 'checkout.session.completed' && ev.data.object.payment_status === 'paid') {
    const s = ev.data.object; const o = await db.one('SELECT * FROM orders WHERE code=$1', [s.metadata && s.metadata.order]);
    if (o && !paidBy(o, idOf(s.payment_intent))) {
      // the payment behind the page, as Stripe has it now: a refund made in the meantime holds the order for review
      const pi = s.payment_intent ? await stripe.paymentIntents.retrieve(idOf(s.payment_intent), { expand: ['latest_charge'] }) : null;
      const ch = sessCharged(s); if (ch && pi && piRefunded(pi) > 0) ch.refunded = piRefunded(pi);
      await markPaid(o, 'stripe', (pi && pi.id) || idOf(s.payment_intent) || s.id, pi ? stripeMethod(pi) : 'Card', pi ? stripeFp(pi) : null, ch);
    }
  }
  if (ev.type === 'payment_intent.succeeded') {
    const pi = ev.data.object; const o = pi.metadata && pi.metadata.order ? await db.one('SELECT * FROM orders WHERE code=$1', [pi.metadata.order]) : null;
    // read again from Stripe (a failure answers 500 and Stripe retries): its current state, with the charge and any refund on it
    if (o && !paidBy(o, pi.id)) { const full = await stripe.paymentIntents.retrieve(pi.id, { expand: ['latest_charge'] }); if (full.status === 'succeeded') await markPaid(o, 'stripe', pi.id, stripeMethod(full), stripeFp(full), piCharged(full)); }
  }
  if (ev.type === 'payment_intent.payment_failed') {
    const pi = ev.data.object; const err = (pi.last_payment_error && pi.last_payment_error.message) || 'Declined';
    const o = pi.metadata && pi.metadata.order ? await db.one('SELECT o.*, u.email FROM orders o JOIN users u ON u.id=o.user_id WHERE o.code=$1', [pi.metadata.order]) : null;
    // only while the order still waits for its payment, and only when Stripe still says this PaymentIntent did not succeed
    // (failure events can arrive late, after a retry on the same PaymentIntent went through)
    if (o && o.status === 'pending' && !(o.meta || {}).payReview) {
      const now = await stripe.paymentIntents.retrieve(pi.id);
      if (!['succeeded', 'processing'].includes(now.status)) await declined(o, err, ev.id);
    }
  }
  if (ev.type === 'charge.refunded') await chargeRefunded(stripe, ev.data.object);
  if (ev.type === 'charge.dispute.created') { const d = ev.data.object; await recordDispute('stripe', idOf(d.payment_intent) || idOf(d.charge), Number(d.amount) / 100, d.reason, d.id); }
  if (ev.type === 'charge.dispute.closed') await stripeDisputeClosed(ev.data.object);
}
// A refund made in Stripe (full or part), read again from Stripe so events out of order cannot record an old amount:
//  - the payment that paid the order: in full, the order is refunded as staff would (refund with external); in part, the amount is
//    recorded (meta.processorRefunded) with an alert and an audit row, and nothing is closed: Finance decides what else changes;
//  - a payment held for review (pending, meta.payReview): recorded as meta.refundedAtProcessor, so Approve is refused (reviewOrder)
//    and Refund does not send it again;
//  - an extra payment (meta.extraPayments): that entry is marked refunded.
// Each records only a larger amount than the one already recorded, so a repeated event changes nothing.
const REFUND_STALE_MIN = 10; // a refund claim older than this never finished (the server stopped): it can be taken again
const staleRefunding = (o) => !!o && o.status === 'refunding' && Date.now() - new Date(((o.meta || {}).refunding || {}).at || 0).getTime() > REFUND_STALE_MIN * 60000;
async function chargeRefunded(stripe, evCh, again) {
  const piId = idOf(evCh.payment_intent); if (!piId) return;
  const ch = await stripe.charges.retrieve(evCh.id);
  const cents = Number(ch.amount_refunded) || 0; const full = !!ch.refunded || (cents > 0 && cents >= Number(ch.amount)); if (!(cents > 0)) return;
  const o = await db.one("SELECT * FROM orders WHERE (provider='stripe' AND provider_ref=$1) OR (meta->'payReview'->>'provider'='stripe' AND meta->'payReview'->>'ref'=$1) OR (COALESCE(meta->'extraPayments','[]'::jsonb) @> $2::jsonb) ORDER BY id DESC LIMIT 1", [piId, JSON.stringify([{ provider: 'stripe', ref: piId }])]);
  if (!o) return;
  const amt = cents / 100; const at = new Date().toISOString(); const u = await db.one('SELECT tid, email FROM users WHERE id=$1', [o.user_id]).catch(() => null); const who = u ? { id: u.tid, email: u.email } : null;
  const extra = ((o.meta || {}).extraPayments || []).some((x) => x && x.provider === 'stripe' && x.ref === piId);
  if (extra) {
    const done = await db.tx(async (c) => { const cur = await c.one('SELECT meta FROM orders WHERE id=$1 FOR UPDATE', [o.id]); const list = ((cur.meta || {}).extraPayments || []).map((x) => Object.assign({}, x)); const x = list.find((y) => y && y.provider === 'stripe' && y.ref === piId);
      if (!x || Number(x.refunded || 0) >= amt) return null; Object.assign(x, { refunded: amt, refundedAt: at, refundedFull: full }); await c.q('UPDATE orders SET meta = meta || $2 WHERE id=$1', [o.id, JSON.stringify({ extraPayments: list })]); return x; });
    if (done) await core.audit(null, 'order.extra_payment_refunded', o.code, { provider: 'stripe', ref: piId, refunded: amt, full, charge: ch.id });
    return;
  }
  if (o.status === 'paid' || staleRefunding(o)) {
    if (full) return refund(null, o.code, 'Refunded at the payment processor', { external: true });
    const r = await db.one("UPDATE orders SET meta = meta || jsonb_build_object('processorRefunded', $2::jsonb) WHERE id=$1 AND status='paid' AND COALESCE((meta->'processorRefunded'->>'cents')::int, 0) < $3 RETURNING id", [o.id, JSON.stringify({ cents, amount: amt, at, charge: ch.id }), cents]);
    if (!r) return;
    await core.audit(null, 'order.partial_refund', o.code, { amount: amt, total: Number(o.total), charge: ch.id, via: 'stripe' });
    I.alert('order', `:warning: ${money2(amt)} of order ${o.code} (${money2(o.total)}) was refunded in Stripe. The order stays paid and its accounts stay open: decide in Finance whether anything else should change.`, { order: o.code, status: 'partial_refund', refunded: amt, total: Number(o.total), provider: 'stripe', providerRef: piId, user: who });
    return;
  }
  // our own refund is still being sent: Stripe is asked to send this event again later (it is handled once that refund is recorded)
  if (o.status === 'refunding') throw new Error(`order ${o.code} is being refunded; retry later`);
  if (o.status === 'pending' && samePay((o.meta || {}).payReview, { provider: 'stripe', ref: piId })) {
    const r = await db.one("UPDATE orders SET meta = jsonb_set(meta || jsonb_build_object('refundedAtProcessor', $2::jsonb), '{payReview,charged}', (CASE WHEN jsonb_typeof(meta->'payReview'->'charged') = 'object' THEN meta->'payReview'->'charged' ELSE '{}'::jsonb END) || jsonb_build_object('refunded', $3::int)) WHERE id=$1 AND status='pending' AND COALESCE((meta->'refundedAtProcessor'->>'cents')::int, 0) < $3 RETURNING id", [o.id, JSON.stringify({ cents, amount: amt, full, at, charge: ch.id }), cents]);
    if (!r) {
      // Finance approved it between the read above and this update: the order is paid now, so the refund is handled as for a paid order
      const now = await db.one('SELECT status FROM orders WHERE id=$1', [o.id]);
      if (now && now.status !== 'pending' && !again) return chargeRefunded(stripe, evCh, true);
      return;
    }
    await core.audit(null, 'order.review_refunded', o.code, { amount: amt, full, charge: ch.id, via: 'stripe' });
    I.alert('order', `:information_source: Order ${o.code} is held for review, and ${money2(amt)} of its payment was refunded in Stripe${full ? ' (all of it)' : ''}. It can no longer be approved; close it with Refund.`, { order: o.code, status: 'review_refunded', refunded: amt, full, provider: 'stripe', providerRef: piId, user: who });
  }
}
// What a Confirmo invoice (from its webhook, or read back from Confirmo by recheckConfirmo) changes on its order: the order whose code
// is the invoice's reference (set by us when checkout started; an older invoice for the same order still counts, since the trader may
// have paid it), else the Confirmo order saved with this invoice id.
async function confirmoApply(inv, via) {
  if (!inv || !inv.id) return { skipped: 'no invoice' };
  const o = await db.one("SELECT * FROM orders WHERE code=$1 OR (provider='confirmo' AND provider_ref=$2) ORDER BY (code=$1) DESC LIMIT 1", [String(inv.reference || ''), String(inv.id)]);
  if (!o) return { skipped: 'no order' };
  // the amount the invoice was for (merchantAmount, in the order's currency) must be the order total; settle checks it
  const ma = inv.merchantAmount || null; const charged = ma && ma.amount != null && Number.isFinite(Number(ma.amount)) ? { amount: Math.round(Number(ma.amount) * 100), currency: ma.currency } : null;
  if (inv.status === 'paid') { const r = await markPaid(o, 'confirmo', inv.id, 'Crypto', null, charged); if (r && via === 'recheck') await core.audit(null, 'order.crypto_recheck', o.code, { invoice: inv.id, result: r }); return { order: o.code, result: r }; }
  // only the order's current invoice marks it (an older invoice expiring says nothing about the one the trader is paying now)
  if (['expired', 'error', 'blocked'].includes(inv.status) && o.status === 'pending') await db.q("UPDATE orders SET meta = meta || $2 WHERE id=$1 AND provider='confirmo' AND provider_ref=$3", [o.id, JSON.stringify({ cryptoStatus: inv.status }), String(inv.id)]);
  return { order: o.code, status: inv.status };
}
async function confirmoHook(req, res) {
  const H = require('./hooks');
  // checked with the saved password even while Confirmo is switched off in Settings (an invoice can be paid late)
  const c = await H.stored('confirmo');
  if (!c || !c.callbackPassword) { await H.refused('confirmo', req, 'not configured'); return res.status(400).send('not configured'); }
  const raw = req.body.toString('utf8'); const sig = String(req.headers['bp-signature'] || '').toLowerCase();
  const exp = require('crypto').createHash('sha256').update(raw + c.callbackPassword, 'utf8').digest('hex');
  // compared in constant time, so the signature cannot be guessed a character at a time from response timings
  if (!/^[a-f0-9]{64}$/.test(sig) || !H.same(sig, exp)) { await H.refused('confirmo', req, 'bad signature'); return res.status(400).send('bad signature'); }
  let inv; try { inv = JSON.parse(raw); } catch (e) { return res.status(400).send('not json'); }
  const r = await confirmoApply(inv, 'hook');
  await H.log('confirmo', String((inv && inv.status) || ''), true, JSON.stringify({ invoice: (inv && inv.id) || null, order: r.order || null, skipped: r.skipped }));
  res.json({ ok: true });
}
// Crypto orders still waiting: Confirmo is asked for each invoice and a paid one is settled through the same path as the webhook
// (settle checks the amount, with the order locked). Covers a webhook that was missed, refused or sent while the server was down.
// Run by automations every 15 minutes: orders started 10 minutes to 7 days ago, at most 30 a run. Uses the saved API key even
// while Confirmo is switched off, as money may already have been paid.
async function recheckConfirmo() {
  const c = await require('./hooks').stored('confirmo'); if (!c || !c.apiKey) return 0;
  const rows = await db.all(`SELECT id, code, provider_ref FROM orders WHERE status='pending' AND provider='confirmo' AND provider_ref IS NOT NULL AND NOT (COALESCE(meta,'{}'::jsonb) ? 'payReview')
    AND NOT (COALESCE(meta,'{}'::jsonb) ? 'cryptoStatus') AND created_at < now() - interval '10 minutes' AND created_at > now() - interval '7 days' ORDER BY created_at LIMIT 30`);
  let n = 0;
  for (const o of rows) {
    try {
      const r = await fetch(CONFIRMO_BASE + '/api/v3/invoices/' + encodeURIComponent(o.provider_ref), { headers: { Authorization: 'Bearer ' + c.apiKey, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) { console.error('confirmo recheck', o.code, r.status); continue; }
      const inv = await r.json();
      // only the invoice this order was made for
      if (String(inv.id) !== String(o.provider_ref) || String(inv.reference) !== String(o.code)) { console.error('confirmo recheck', o.code, 'invoice does not match the order'); continue; }
      const out = await confirmoApply(inv, 'recheck'); if (out.result) n++;
    } catch (e) { console.error('confirmo recheck', o.code, e && e.message); }
  }
  return n;
}
// A dispute was saved as kv dispute.<id> on a paid order: the order is marked (meta.chargeback 'open', which stops refunds and payouts,
// payments.refundPreview and rules.cbFor), and with Disputes > Settings the trader's accounts are paused and the trader is told.
// Used by staff logging a chargeback (admin.js POST /disputes) and by the processor webhook (recordDispute).
async function disputeOpened(o, id) {
  await db.q("UPDATE orders SET meta = meta || jsonb_build_object('chargeback','open','dispute',$2::text) WHERE id=$1", [o.id, id]);
  // Disputes > Settings: pause the trader's accounts until the dispute ends
  const ds = ((await db.one("SELECT v FROM kv WHERE k='store.disputes.settings'")) || {}).v || {};
  if (ds.cbPause !== false) { const ids = (await db.all("UPDATE accounts SET sim = sim || jsonb_build_object('paused', true, 'pausedFor', $2::text) WHERE user_id=$1 AND phase IN ('active','passed','review') AND (sim->>'paused') IS NULL RETURNING id", [o.user_id, id])).map((x) => x.id);
    await db.q("UPDATE kv SET v = v || jsonb_build_object('paused', $2::jsonb) WHERE k=$1", ['dispute.' + id, JSON.stringify(ids)]);
    // FundedSky Trade (perps) accounts are paused in the engine too (new exposure refused, closing allowed), once per dispute (key)
    const ptm = await PW.tradeMap(ids);
    for (const aid of ptm.keys()) { try { await PW.pause(aid, { reason: 'Payment dispute under review', key: 'dispute:' + id + ':' + aid }); } catch (e) { console.error('dispute pause', id, aid, e && e.message); I.alert('dispute', `:warning: Dispute ${id}: FundedSky Trade account ${aid} could not be paused (${(e && e.message) || e}). Pause it by hand.`, { dispute: id, account: aid }); } }
    // the trader is told once: FundedSky Trade accounts by the outbox ('paused': bell and email), the others by this bell
    const fut = ids.filter((x) => !ptm.has(x));
    if (fut.length) await core.notify(null, o.user_id, 'Your accounts are paused', `Your bank told us the payment for order ${o.code} was disputed. Trading and payouts on ${fut.join(', ')} are paused while it is reviewed. Contact support if this was a mistake.`, 'accounts'); }
  // Disputes > Settings > Build Evidence Packs Automatically: the pack is built and saved on the dispute now (server/disputes.js)
  await require('./disputes').onOpened(id);
  if (ds.cbEmail) { const u = await db.one('SELECT email, first FROM users WHERE id=$1', [o.user_id]); if (u) require('./mail').send(u.email, 'About a payment dispute on your FundedSky order', `Hi ${u.first},\n\nYour bank told us you disputed the payment for order ${o.code}. While the dispute is reviewed, your accounts are paused.\n\nIf this was a mistake, ask your bank to cancel the dispute and reply to this email so we can help.\n\nFundedSky`, 'notice').catch(() => {}); }
}

async function recordDispute(provider, ref, amount, reason, id) {
  // the order paid through this processor with exactly this reference (a missing reference matches nothing)
  ref = String(ref || '').trim(); if (!id) return;
  const o = ref ? await db.one('SELECT * FROM orders WHERE provider=$1 AND provider_ref=$2 ORDER BY id DESC LIMIT 1', [provider, ref]) : null;
  // A chargeback on an order whose money already went back (a refund, or a refund after a payment review) is still recorded, since the
  // bank opened it, but flagged: staff contest it with the refund proof, closing it settles nothing again (admin.js PUT /disputes),
  // and the Ledger leaves its amount out so the money is not counted twice (only the dispute fee is real)
  const refundedAt = o && (o.status === 'refunded' ? o.refunded_at || new Date() : o.meta && o.meta.reviewed && o.meta.reviewed.action === 'refund' ? o.meta.reviewed.at || new Date() : null);
  const v = { id, provider, order: o ? o.code : null, user: o ? o.user_id : null, amount, reason, status: 'open', opened: new Date().toISOString() };
  if (refundedAt) Object.assign(v, { afterRefund: true, refundedAt: new Date(refundedAt).toISOString() });
  const du = o ? await db.one('SELECT tid, email FROM users WHERE id=$1', [o.user_id]) : null;
  // Staff may have logged this chargeback by hand before the processor's event came in: the processor's id is added to that dispute
  // instead of opening a second one (which would count the money and the fee twice). Done once; a repeat finds processorId and stops.
  if (await db.one("SELECT 1 FROM kv WHERE k LIKE 'dispute.%' AND v->>'processorId'=$1", [String(id)])) return;
  if (o && o.status === 'paid' && o.meta && o.meta.dispute && o.meta.dispute !== id) {
    const linked = await db.one("UPDATE kv SET v = v || jsonb_build_object('processorId', $2::text, 'processorReason', $3::text) WHERE k=$1 AND v->>'status' <> 'won' AND NOT (v ? 'processorId') RETURNING k", ['dispute.' + o.meta.dispute, String(id), String(reason || '')]);
    if (linked) { await core.audit(null, 'dispute.linked', o.meta.dispute, { order: o.code, provider, processorId: id, amount: Number(amount) }); I.alert('dispute', `:rotating_light: Chargeback confirmed by ${provider}: ${o.code} for $${amount} (${reason}), already logged as ${o.meta.dispute}`, { dispute: o.meta.dispute, provider, providerRef: ref, order: o.code, amount: Number(amount), currency: 'USD', reason: reason || null, status: 'open', user: du ? { id: du.tid, email: du.email } : null }); return; }
  }
  // the same webhook sent again keeps the dispute as staff left it (status, evidence) and raises no second alert
  const isNew = await db.one('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO NOTHING RETURNING k', ['dispute.' + id, JSON.stringify(v)]);
  if (!isNew) return;
  // on a paid order the chargeback has the same effects as one staff log: order marked, refunds and payouts stopped, accounts paused, trader told
  if (o && o.status === 'paid') { await disputeOpened(o, id); await core.audit(null, 'dispute.open', id, { order: o.code, provider, via: 'webhook' }); }
  if (refundedAt) {
    await require('./disputes').onOpened(id);
    await db.q("UPDATE orders SET meta = meta || jsonb_build_object('disputeAfterRefund', $2::text) WHERE id=$1", [o.id, id]);
    await core.audit(null, 'dispute.after_refund', id, { order: o.code, provider, amount: Number(amount), reason: reason || null, refundedAt: v.refundedAt });
  }
  const txt = refundedAt ? `:warning: Chargeback on an already-refunded order: ${o.code} for $${amount} (${reason}). Contest it with the refund proof; nothing else changes.` : `:rotating_light: Chargeback opened: ${o ? o.code : ref} for $${amount} (${reason})`;
  I.alert('dispute', txt, { dispute: id, provider, providerRef: ref, order: o ? o.code : null, amount: Number(amount), currency: 'USD', reason: reason || null, status: 'open', afterRefund: !!refundedAt, user: du ? { id: du.tid, email: du.email } : null });
}

// The processor closed a dispute (Stripe charge.dispute.closed): won, lost, or an inquiry closed without a chargeback
// (warning_closed, kept as won: no money was taken). Found by its own id (kv dispute.<id>) or, when staff logged it by hand first,
// by processorId (recordDispute). A dispute whose opening event never arrived is recorded first, then closed. The close itself is
// disputeClosed, the same one staff use (admin.js PUT /disputes/:id), so a staff close and this event settle it once between them.
async function stripeDisputeClosed(d) {
  const outcome = { won: 'won', warning_closed: 'won', lost: 'lost' }[d.status]; if (!outcome) return;
  const find = () => db.one("SELECT k FROM kv WHERE k=$1 OR (k LIKE 'dispute.%' AND v->>'processorId'=$2) ORDER BY (k=$1) DESC LIMIT 1", ['dispute.' + d.id, String(d.id)]);
  let row = await find();
  if (!row) { await recordDispute('stripe', idOf(d.payment_intent) || idOf(d.charge), Number(d.amount) / 100, d.reason, d.id); row = await find(); }
  if (!row) return;
  const id = row.k.slice('dispute.'.length); const ps = String(d.status);
  const r = await disputeClosed(id, outcome, null, { via: 'stripe', processorId: String(d.id), processorStatus: ps });
  if (!r.already) return;
  // already decided here (by staff, or by this event before): the processor's result is kept next to it, and a different result is raised
  const cur = r.v || {}; if (cur.processorStatus === ps) return;
  await db.q("UPDATE kv SET v = v || jsonb_build_object('processorStatus', $2::text), updated_at=now() WHERE k=$1", [row.k, ps]);
  if ((cur.status === 'won') !== (outcome === 'won')) {
    await core.audit(null, 'dispute.processor_result', id, { status: cur.status, processor: outcome, processorStatus: ps, order: cur.order || null });
    I.alert('dispute', `:warning: Dispute ${id}${cur.order ? ' on ' + cur.order : ''} is closed here as ${cur.status}, but Stripe says ${outcome}. Check it.`, { dispute: id, order: cur.order || null, status: cur.status, processor: outcome });
  }
}
// Closing a dispute as won, lost or accepted happens once, for staff (admin.js PUT /disputes/:id) and for the processor's event
// (stripeDisputeClosed). The dispute's kv row is locked FOR UPDATE, and the status, the order's chargeback mark, the accounts that open
// again (reinstated_at restarts the inactivity clock, automations.js) or close, and the credits taken back (with the user row locked)
// are written in that one transaction. A second close waits for the lock, then finds the dispute decided and gets { already, status, v }
// back with nothing settled again. After the commit, only the call that decided it denies the open payouts, tells the trader, undoes
// the order's packs, takes back the referrer's reward or affiliate commission and runs the Blocklist; each step has its own try/catch,
// a failed one is alerted and listed in the audit entry (settleErrors). An order already refunded settles nothing again.
// info: { via ('staff' or 'stripe'), processorId, processorStatus, edit(v): notes and evidence to save with the close (staff) }
const DECIDED = ['won', 'lost', 'accepted'];
async function disputeClosed(id, outcome, actorId, info = {}) {
  if (!DECIDED.includes(outcome)) bad('A dispute closes as won, lost or accepted.');
  const k = 'dispute.' + id; const via = info.via || 'staff';
  const res = await db.tx(async (c) => {
    const row = await c.one('SELECT v FROM kv WHERE k=$1 FOR UPDATE', [k]); if (!row) return { missing: true };
    if (DECIDED.includes(row.v.status)) return { already: true, status: row.v.status, v: row.v };
    const v = { ...row.v };
    if (typeof info.edit === 'function') info.edit(v);
    Object.assign(v, { status: outcome, closed: new Date().toISOString(), closedVia: via }, info.processorStatus ? { processorStatus: info.processorStatus } : {});
    const out = { v, o: null, settle: false, all: [], closed: [], took: 0, short: 0, unpaused: [], perpsClose: [] };
    // Paused accounts open again. The inactivity clock restarts now (reinstated_at), so the paused days never count.
    // (FundedSky Trade accounts are unpaused or closed in the engine after the commit, below.)
    // the order is locked before any account (same order as core.openPhase2: order, then accounts)
    const o = v.order ? await c.one('SELECT * FROM orders WHERE code=$1 FOR UPDATE', [v.order]) : null; out.o = o;
    for (const aid of v.paused || []) if (await c.one("UPDATE accounts SET sim = sim - 'paused' - 'pausedFor', reinstated_at = CASE WHEN sim ? 'paused' THEN now() ELSE reinstated_at END WHERE id=$1 AND sim->>'pausedFor'=$2 RETURNING id", [aid, v.id || id])) out.unpaused.push(aid);
    if (o) {
      await c.q("UPDATE orders SET meta = meta || jsonb_build_object('chargeback', $2::text) WHERE id=$1", [o.id, outcome]);
      // a chargeback on an order that was already refunded: the refund closed its accounts, denied its payouts and took back its
      // credits, so nothing is settled a second time (recordDispute flags it as afterRefund)
      if (v.afterRefund || o.status === 'refunded') { /* already settled by the refund */ }
      else if (outcome !== 'won') {
        // Close what the order bought and the funded accounts that came from it (their open payouts are denied after the commit)
        const fam = await core.accountsForOrder(o, c); out.all = fam.map((x) => x.id);
        // FundedSky Trade (perps) accounts close through the engine after the commit (never by a write here). Only the ones still
        // open: an evaluation already closed (it passed and its funded account opened) gets no second closure email.
        out.perpsClose = [...(await PW.tradeMap(fam.filter((x) => ['active', 'passed', 'review'].includes(x.phase)).map((x) => x.id), c)).keys()];
        out.closed = out.all.length ? (await c.all("UPDATE accounts SET phase='closed', closed_at=now(), breach_reason='Chargeback' WHERE id = ANY($1) AND NOT (id = ANY($2)) AND phase IN ('active','passed','review') RETURNING id", [out.all, out.perpsClose])).map((x) => x.id) : [];
        // Take back exactly the credits the order earned (meta.earned, or the old 1 per $1 for orders from before), as refund() does
        const earned = o.kind === 'credits' ? 0 : (o.meta && o.meta.earned != null ? Number(o.meta.earned) : Math.floor(Number(o.total)));
        if (earned > 0 && o.status === 'paid') { const u0 = await c.one('SELECT points FROM users WHERE id=$1 FOR UPDATE', [o.user_id]); const take = Math.min(earned, Math.max(0, u0 ? u0.points : 0)); if (take > 0) await core.points(c, o.user_id, -take, 'Chargeback ' + o.code, 'chargeback'); out.took = take; out.short = earned - take; }
        out.settle = true;
      // FundedSky Trade accounts are told by the outbox ('unpaused') once they are unpaused after the commit; this bell is for the others
      } else if ((v.paused || []).length && (await PW.tradeMap(v.paused, c)).size < v.paused.length) await core.notify(c, o.user_id, 'Your accounts are open again', `The dispute on order ${o.code} is closed. Trading and payouts are back on.`, 'accounts');
    }
    await c.q('UPDATE kv SET v=$2, updated_at=now() WHERE k=$1', [k, JSON.stringify(v)]);
    return out;
  });
  if (res.missing || res.already) return res;
  // After the commit. Only the call that decided the dispute gets here, so each step below runs once.
  const { v, o } = res; let pk = {}; const errs = []; const denied = []; const notDenied = [];
  const step = async (name, fn) => { try { await fn(); } catch (e) { errs.push(name); console.error('dispute ' + (v.id || id) + ' ' + name, e); } };
  // FundedSky Trade (perps): lost or accepted closes the order's accounts in the engine (once per dispute: the key); every other
  // account the dispute paused is unpaused there
  for (const aid of res.perpsClose) await step('close ' + aid, async () => { const r = await PW.close(aid, { reason: 'Chargeback', key: 'chargeback:' + (v.id || id) + ':' + aid, actor: actorId }); if (r && r.status === 'closed' && !r.already) res.closed.push(aid); });
  for (const aid of (await PW.tradeMap(res.unpaused)).keys()) if (!res.perpsClose.includes(aid)) await step('unpause ' + aid, () => PW.unpause(aid, { reason: 'Payment dispute closed', key: 'dispute:' + (v.id || id) + ':' + aid + ':end', actor: actorId }));
  if (res.settle) {
    let pays = [];
    await step('payout lookup', async () => { pays = res.all.length ? await db.all('SELECT code FROM payouts WHERE account_id = ANY($1) AND status = ANY($2)', [res.all, core.OPEN_PAY]) : []; });
    for (const p of pays) await step('deny payout ' + p.code, async () => { try { await core.reviewPayout(actorId, p.code, 'deny', `Not paid: the payment for order ${o.code} was charged back`, null, { closing: true }); denied.push(p.code); } catch (e) { notDenied.push(p.code); throw e; } });
    // FundedSky Trade accounts closed in the engine are told by the outbox ('closed': bell and acctclosed email); this bell is for the others
    const fc = res.closed.filter((x) => !res.perpsClose.includes(x));
    if (fc.length) await step('notify', () => core.notify(null, o.user_id, fc.length > 1 ? 'Accounts closed after a chargeback' : 'Account closed after a chargeback', `The payment for order ${o.code} was charged back, so ${fc.join(', ')} ${fc.length > 1 ? 'are' : 'is'} closed. Contact support if you think this is a mistake.`, 'accounts'));
    // a charged-back credits order: the credits come out, and packs opened with them are undone where every card is still unused
    // (an account order: its unopened free packs and unused cards go, and what used cards gave is undone or listed for review)
    if (o.status === 'paid') await step('packs', async () => { pk = (await require('./packs').onRefund(o, { external: true, chargeback: true })) || {}; });
    // the referrer's reward or the affiliate's commission is taken back, and the chargeback counts toward the affiliate's refund-rate pause
    await step('affiliates', () => require('./affiliates').onRefund(o, core));
  }
  // Disputes > Settings > Block the Card: a lost or accepted chargeback puts the card, the email and the latest public IP on the Blocklist
  if (outcome !== 'won') await step('blocklist', async () => { try { v.blocked = await require('./disputes').blockAfter(v, actorId); } catch (e) { v.blocked = { failed: true }; throw e; } finally { await db.q("UPDATE kv SET v = v || jsonb_build_object('blocked', $2::jsonb), updated_at=now() WHERE k=$1", [k, JSON.stringify(v.blocked || null)]); } });
  const did = v.id || id; const tag = via === 'staff' ? '' : ` (${via})`;
  if (errs.length) await Promise.resolve(I.alert('dispute', `:warning: Dispute ${did}${o ? ' on ' + o.code : ''} closed as ${outcome}${tag}, but some steps failed: ${errs.join(', ')}.${notDenied.length ? ` Payouts not denied, deny them by hand: ${notDenied.join(', ')}.` : ''}`, { dispute: did, order: o ? o.code : null, status: outcome, via, settleErrors: errs, payoutsNotDenied: notDenied })).catch(() => {});
  // the processor's result: staff did not press anything, so Finance hears about it
  if (via !== 'staff') await Promise.resolve(I.alert('dispute', `${outcome === 'won' ? ':white_check_mark: Chargeback won' : ':x: Chargeback lost'}: ${v.order || did} for $${v.amount}${tag}${res.closed.length ? '. Closed ' + res.closed.join(', ') : ''}`, { dispute: did, order: v.order || null, amount: Number(v.amount), currency: 'USD', status: outcome, via, closed: res.closed })).catch(() => {});
  // one audit action for every close (Disputes and the night suite read dispute.update), written last, always
  await core.audit(actorId, 'dispute.update', did, Object.assign({ status: outcome, via }, via !== 'staff' ? { processorId: info.processorId || null, processorStatus: info.processorStatus || null } : {}, res.settle ? { order: o.code, closed: res.closed, denied, credits: res.took + (Number(pk.credits) || 0), creditsShort: res.short || undefined } : {}, v.afterRefund ? { afterRefund: true } : {}, errs.length ? { settleErrors: errs } : {}, notDenied.length ? { payoutsNotDenied: notDenied } : {})).catch((e) => console.error('dispute audit', did, e && e.message));
  return { status: outcome, v, closed: res.closed, denied, credits: res.took + (Number(pk.credits) || 0), blocked: v.blocked || null, settleErrors: errs.length ? errs : undefined };
}
// What a refund of this order would do, for the Finance drawer and for the checks in refund()
// Money already sent back in part at the processor (a part refund made in Stripe, chargeRefunded): a later refund sends only the rest
const procRefunded = (o) => Math.max(0, Number((((o && o.meta) || {}).processorRefunded || {}).amount) || 0);
async function refundPreview(code) {
  const o = await db.one('SELECT * FROM orders WHERE code=$1', [clean(code, 30)]);
  if (!o) bad('Order not found', 404);
  const prior = procRefunded(o);
  const out = { code: o.code, total: Number(o.total), refundable: round2(Math.max(0, Number(o.total) - prior)), processorRefunded: prior || undefined, kind: o.kind, blocked: '', accounts: [], payouts: [], paidOut: [], warn: [], needConfirm: false };
  const cbk = o.meta && o.meta.chargeback; const dsp = (o.meta && o.meta.dispute) || '';
  // a refund claim that never finished (the server stopped while it was sent) is shown and refunded like a paid order again
  const paid = o.status === 'paid' || staleRefunding(o);
  if (o.status === 'refunding' && !paid) out.blocked = 'This order is being refunded right now. Check it again in a minute.';
  else if (!paid) out.blocked = 'Only paid orders can be refunded';
  else if (!(Number(o.total) > 0)) out.blocked = 'This order was free, so there is nothing to refund';
  else if (cbk && cbk !== 'won') out.blocked = ['lost', 'accepted'].includes(cbk) ? `Order ${o.code} was charged back${dsp ? ' (' + dsp + ')' : ''}, so the bank already returned this money. It cannot be refunded as well.` : `Order ${o.code} has an open chargeback${dsp ? ' (' + dsp + ')' : ''}. Settle it in Disputes first: a refund now would pay the money back twice.`;
  if (!paid) return out;
  // trades so far: futures trades, or FundedSky Trade fills for a perps account
  const n = async (id) => (await db.one('SELECT ((SELECT count(*) FROM trades WHERE account_id=$1) + (SELECT count(*) FROM trade_fills f JOIN trade_accounts t ON t.id=f.acct_id WHERE t.fs_account=$1))::int n', [id])).n;
  if (o.kind === 'reset') {
    // A reset refund gives back the fee only. The account was bought with another order and stays open.
    const a = o.meta && o.meta.account ? await db.one('SELECT id, phase FROM accounts WHERE id=$1 AND user_id=$2', [o.meta.account, o.user_id]) : null;
    out.reset = a ? { id: a.id, phase: a.phase, trades: await n(a.id) } : null;
    if (out.reset && out.reset.trades > 0) { out.needConfirm = true; out.warn.push(`The reset was already used: ${a.id} has ${out.reset.trades} ${out.reset.trades === 1 ? 'trade' : 'trades'} since it. The account stays open and keeps its fresh balance.`); }
  } else {
    // Accounts this order opened (meta or accounts.order_id), and the funded accounts that grew out of them (core.accountsForOrder)
    const fam = await core.accountsForOrder(o); const rows = fam.filter((a) => ['active', 'passed', 'review'].includes(a.phase));
    for (const a of rows) out.accounts.push({ id: a.id, funded: a.kind === 'funded', phase: a.phase, trades: await n(a.id) });
    // Money already sent on any account of this order (Phase 1, Phase 2, funded; closed ones too): a refund does not get it back
    out.paidOut = fam.length ? (await db.all("SELECT code, account_id, (amount + COALESCE(fee_refund, 0))::float amount FROM payouts WHERE account_id = ANY($1) AND status='paid' ORDER BY paid_at, id", [fam.map((x) => x.id)])).map((x) => ({ code: x.code, account: x.account_id, amount: x.amount })) : [];
    out.payouts = out.accounts.length ? (await db.all('SELECT code, account_id, amount::float amount FROM payouts WHERE account_id = ANY($1) AND status = ANY($2)', [out.accounts.map((x) => x.id), core.OPEN_PAY])).map((x) => ({ code: x.code, account: x.account_id, amount: x.amount })) : [];
    const traded = out.accounts.filter((x) => x.trades > 0);
    if (traded.length) { out.needConfirm = true; out.warn.push(`${traded.length === 1 ? 'An account from this order has' : traded.length + ' accounts from this order have'} already traded.`); }
    if (out.accounts.some((x) => x.funded)) { out.needConfirm = true; out.warn.push('A funded account will be closed.'); }
    if (out.payouts.length) { out.needConfirm = true; out.warn.push(`${out.payouts.length === 1 ? 'An open payout request' : out.payouts.length + ' open payout requests'} will be denied.`); }
    if (out.paidOut.length) { const tot = out.paidOut.reduce((t, x) => t + x.amount, 0); const usd = (v) => '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); out.needConfirm = true;
      out.warn.push(`${usd(tot)} was already paid out on this order's accounts (${out.paidOut.map((x) => `${x.code} ${usd(x.amount)} on ${x.account}`).join(', ')}). The refund does not get that money back.`); }
  }
  // Free packs from this order whose cards were already used: the refund undoes what it can (packs.js reverseUsed), staff confirm first
  { const g = o.meta && o.meta.packsGranted; const ids = (g && g.packs) || [];
    const usedC = ids.length ? await db.all("SELECT x.card, x.data->>'name' nm, x.used_on FROM user_cards x LEFT JOIN coupons k ON k.code=x.coupon WHERE x.pack_id = ANY($1) AND x.status='used' AND NOT (x.coupon IS NOT NULL AND k.used = false)", [ids]) : [];
    // cards from these packs traded up: the card each trade-up chain ended in, when that one was used (packs_launch.tradedEnds), is undone the same way
    if (ids.length) { const PKL = require('./packs_launch'); const PK = require('./packs'); const tr = await db.all("SELECT x.*, k.used AS coupon_used FROM user_cards x LEFT JOIN coupons k ON k.code=x.coupon WHERE x.pack_id = ANY($1) AND x.status='traded'", [ids]);
      if (tr.length) (await PKL.tradedEnds(db, tr)).filter((e) => e.status === 'used' && !PK.takeable(e)).forEach((e) => usedC.push({ card: e.card, nm: ((e.data || {}).name || e.card) + ' (from a trade-up)', used_on: e.used_on })); }
    if (usedC.length) { out.needConfirm = true; out.usedCards = usedC.map((x) => ({ card: x.nm || x.card, on: x.used_on })); out.warn.push(`${usedC.length === 1 ? 'A card' : usedC.length + ' cards'} from this order's free packs ${usedC.length === 1 ? 'was' : 'were'} already used (${[...new Set(usedC.map((x) => x.nm || x.card))].join(', ')}). Free accounts opened with them are closed and balance boosts taken back; anything else is listed in Risk for review.`); } }
  // Credits orders: what was spent, what can go back as money, and whether what the spent credits bought can be taken back (packs.js)
  // Credits this order earned that the trader has already spent (on packs or rewards) cannot be taken back by the refund: say so first
  if (o.kind !== 'credits') { const earned = o.meta && o.meta.earned != null ? Number(o.meta.earned) : Math.floor(Number(o.total)); const u0 = earned > 0 ? await db.one('SELECT points FROM users WHERE id=$1', [o.user_id]) : null;
    const short = u0 ? Math.max(0, earned - Math.max(0, Number(u0.points) || 0)) : 0;
    if (short > 0) { out.needConfirm = true; out.creditsShort = short; out.warn.push(`This order earned ${earned.toLocaleString('en-US')} credits and the trader has already spent ${short.toLocaleString('en-US')} of them, so those cannot be taken back. Check their Packs and Rewards history before refunding in full.`); } }
  if (o.kind === 'credits' && Number(o.total) > 0) { const ri = await require('./packs').refundInfo(o); out.credits = ri;
    if (ri && ri.spent) { out.needConfirm = true; out.warn.push(`${ri.msg}. ${ri.refundable > 0 ? 'Only the unspent share goes back' : 'Nothing can go back'} unless you take back what the credits bought.`); if (ri.block) out.warn.push(ri.block); } }
  const days = Math.floor((Date.now() - new Date(o.paid_at || o.created_at)) / 86400000);
  if (days > 14) out.warn.push(`This order was paid ${days} days ago, outside the 14 days in the refund policy.`);
  return out;
}

async function refund(actorId, code, note, opt = {}) {
  let o = await db.one('SELECT * FROM orders WHERE code=$1', [clean(code, 30)]);
  if (!o) bad('Order not found', 404);
  const pv = await refundPreview(o.code); const wasPaid = o.status === 'paid' || staleRefunding(o);
  // Money the processor already sent back is recorded whatever the state; staff refunds follow the checks
  if (pv.blocked && !(opt.external && wasPaid)) bad(pv.blocked);
  if (pv.needConfirm && !opt.confirm && !opt.external) bad(pv.warn.join(' ') + ' Open the order in Finance, check what the refund will do and confirm it there.');
  // Credits orders (packs.js): only the unspent share of the credits goes back as money, unless staff take back what the spent credits bought.
  // From here on o.total is the amount being refunded; o.fullTotal is set when that is less than the order total.
  if (wasPaid && o.kind === 'credits' && Number(o.total) > 0) { const cr = await require('./packs').refundPlan(o, opt); o = Object.assign({}, o, { refundPlan: cr }, cr.amount < Number(o.total) ? { total: cr.amount, fullTotal: Number(o.total) } : {}); }
  // Part of the payment already went back at the processor: this refund sends only what is left (and says that amount to the
  // trader); the Stripe call names the amount. A full refund at the processor (external) also records only the rest as this refund.
  const prior = wasPaid ? procRefunded(o) : 0;
  if (prior > 0) { const full = Number(o.fullTotal || o.total); const left = round2(Math.max(0, full - prior)); if (left < Number(o.total)) o = Object.assign({}, o, { total: left, fullTotal: full }); }
  // A part refund with nothing left must never reach the processor: Stripe takes no amount as "refund everything" and the
  // gateway gets 0.00. A refund the processor already made (external) is only recorded, so it still goes on.
  if (!opt.external && o.fullTotal && !(Number(o.total) > 0)) bad('Nothing left to refund');
  // Two refunds at once (two clicks, two staff, a staff refund and the processor's event) cannot both go on: the order is claimed
  // first (status 'refunding'). A processor that refuses or fails gives the claim back (status 'paid' again); a claim that never
  // finished (the server stopped) can be taken again after REFUND_STALE_MIN minutes, and Stripe's idempotency key then returns the
  // refund already made instead of a second one. Stripe keeps the answer to a key, errors included, so after an error Stripe
  // answered (a refusal) the next try uses a new key (meta.refundTry); after no answer (a timeout) it keeps the same key.
  const claim = await db.one("UPDATE orders SET status='refunding', meta = meta || jsonb_build_object('refunding', jsonb_build_object('at', now(), 'by', $2::int, 'external', $3::boolean)) WHERE id=$1 AND (status='paid' OR (status='refunding' AND (meta->'refunding'->>'at')::timestamptz < now() - make_interval(mins => $4::int))) RETURNING id, meta", [o.id, actorId || null, !!opt.external, REFUND_STALE_MIN]);
  if (!claim) bad('This order is already being refunded, or is no longer paid. Check it again in a minute.', 409);
  let already = '';
  try {
    if (opt.external) { /* already refunded at the processor */ } else if (o.provider === 'stripe' && o.provider_ref) {
      const stripe = await stripeClient(); if (!stripe) bad('Stripe is not connected, so this refund cannot be sent.');
      const pi = o.provider_ref.startsWith('cs_') ? idOf((await stripe.checkout.sessions.retrieve(o.provider_ref)).payment_intent) : o.provider_ref;
      const part = o.fullTotal ? Math.round(Number(o.total) * 100) : 0;
      const tries = Number((claim.meta || {}).refundTry) || 0;
      await stripe.refunds.create(Object.assign({ payment_intent: pi }, part ? { amount: part } : {}), { idempotencyKey: 'refund-' + o.code + (part ? '-' + part : '') + (tries ? '-t' + tries : '') })
        .catch((e) => { if (e && e.code === 'charge_already_refunded') already = 'Already refunded in Stripe'; else throw e; });
    } else if (o.provider === 'tailoredpay' && o.provider_ref) {
      const c = await I.cfg('tailoredpay'); if (!c) bad('TailoredPay is not connected, so this refund cannot be sent.');
      const r = await I.nmi(c, { type: 'refund', transactionid: o.provider_ref, amount: Number(o.total).toFixed(2) });
      if (r.response !== '1' && o.fullTotal) bad('The gateway refused the part refund: ' + (r.responsetext || 'try again after the payment settles'));
      if (r.response !== '1') { const v = await I.nmi(c, { type: 'void', transactionid: o.provider_ref }); if (v.response !== '1') bad('The gateway refused the refund: ' + (r.responsetext || v.responsetext)); }
    }
  } catch (e) {
    const answered = !!(e && (e.statusCode || e instanceof HttpError));
    // only this call's own claim is given back (matched on its refunding.at), never a newer claim taken after this one went stale
    await db.q("UPDATE orders SET status='paid', meta = (meta - 'refunding') || jsonb_build_object('refundTry', COALESCE((meta->>'refundTry')::int, 0) + $2::int) WHERE id=$1 AND status='refunding' AND meta->'refunding'->>'at' = $3", [o.id, answered ? 1 : 0, String(((claim.meta || {}).refunding || {}).at || '')]).catch((x) => console.error('refund give back', o.code, x && x.message));
    await core.audit(actorId, 'order.refund_failed', o.code, { error: String((e && e.message) || e).slice(0, 300), provider: o.provider }).catch(() => {});
    throw e;
  }
  const reason = note || ''; const staffOnly = o.provider === 'confirmo' && !opt.external ? 'Crypto refund: send it manually from Confirmo' : already;
  const done = await db.one("UPDATE orders SET status='refunded', refunded_at=now(), meta = (meta - 'refunding') || $2 WHERE id=$1 AND status='refunding' RETURNING id", [o.id, JSON.stringify({ refundReason: reason, refundNote: [reason, staffOnly].filter(Boolean).join(' · ') })]);
  if (!done) bad('Only paid orders can be refunded.');
  // Take back the credits this order earned, and the referrer's bonus if this was a referred trader's first purchase
  let took = 0; let creditsShort = 0;
  // take back exactly the credits the order earned (meta.earned), or the old 1-per-$1 for orders from before
  const earned = o.kind === 'credits' ? 0 : (o.meta && o.meta.earned != null ? Number(o.meta.earned) : Math.floor(Number(o.fullTotal || o.total))); if (earned > 0) { const u0 = await db.one('SELECT points FROM users WHERE id=$1', [o.user_id]); const take = Math.min(earned, Math.max(0, u0 ? u0.points : 0)); if (take > 0) { await core.points(null, o.user_id, -take, 'Refund ' + o.code, 'refund'); took += take; } if (earned > take) creditsShort = earned - take; }
  // Packs: bought credits come back out, free packs from this order that are still unopened are removed with unused cards from them
  const pk = (await require('./packs').onRefund(o).catch((e) => { console.error('packs refund', require('./util').errLine(e)); return {}; })) || {};
  took += Number(pk.credits) || 0;
  // the referrer's reward or the affiliate's commission for this order is taken back (server/affiliates.js)
  await require('./affiliates').onRefund(o, core).catch((e) => console.error('affiliate refund', require('./util').errLine(e)));
  // Accounts that opened from this order after the preview was read (a 2-Step Phase 2 whose Phase 1 passed meanwhile, or a funded
  // account): read again now the order is refunded. core.openPhase2 locks the order, so a Phase 2 opened before the claim is here,
  // and one asked for after it sees the refund and does not open.
  if (o.kind !== 'reset') {
    const seen = new Set(pv.accounts.map((x) => x.id));
    const late = (await core.accountsForOrder(o)).filter((a) => ['active', 'passed', 'review'].includes(a.phase) && !seen.has(a.id));
    for (const a of late) pv.accounts.push({ id: a.id, funded: a.kind === 'funded', phase: a.phase, late: true });
    if (late.length) pv.payouts = pv.payouts.concat((await db.all('SELECT code, account_id, amount::float amount FROM payouts WHERE account_id = ANY($1) AND status = ANY($2)', [late.map((x) => x.id), core.OPEN_PAY])).map((x) => ({ code: x.code, account: x.account_id, amount: x.amount })));
  }
  // Open payouts on the accounts being closed are denied first (the trader is told), then the accounts close.
  // A reset order closes nothing: its account was bought with another order.
  const denied = [];
  for (const p of pv.payouts) { try { await core.reviewPayout(actorId, p.code, 'deny', `Not paid: order ${o.code} was refunded and ${p.account} is closed`, null, { closing: true }); denied.push(p.code); } catch (e) { console.error('refund payout', p.code, e.message); } }
  // FundedSky Trade (perps) accounts close through the engine (once per order: the key). The money already went back, so a close
  // the engine refuses (no live price on a market it holds) is alerted to staff instead of failing the refund.
  const ptm = await PW.tradeMap(pv.accounts.map((x) => x.id));
  const closed = pv.accounts.length ? (await db.all("UPDATE accounts SET phase='closed', closed_at=now(), breach_reason='Order refunded' WHERE id = ANY($1) AND NOT (id = ANY($2)) AND phase IN ('active','passed','review') RETURNING id", [pv.accounts.map((x) => x.id), [...ptm.keys()]])).map((x) => x.id) : [];
  for (const aid of ptm.keys()) { try { const r = await PW.close(aid, { reason: 'Order refunded', key: 'refund:' + o.code + ':' + aid, actor: actorId }); if (r && r.status === 'closed' && !r.already && !r.dup) closed.push(aid); } catch (e) { console.error('refund close', o.code, aid, e && e.message); await core.audit(actorId, 'order.refund_close_failed', o.code, { account: aid, error: String((e && e.message) || e).slice(0, 200) }).catch(() => {}); I.alert('refund', `:warning: Refund ${o.code}: FundedSky Trade account ${aid} could not be closed (${(e && e.message) || e}). Close it by hand.`, { order: o.code, account: aid }); } }
  // What the trader lost with the refund, in plain words: shown on their Billing row and receipt, and to staff in the order drawer
  const nn = (v, one, many) => `${Number(v).toLocaleString('en-US')} ${v === 1 ? one : many}`;
  const tookTxt = [closed.length ? `${closed.join(', ')} closed` : '', denied.length ? `${nn(denied.length, 'payout request', 'payout requests')} not paid (${denied.join(', ')})` : '', took ? `${nn(took, 'credit', 'credits')} taken back` : '', pk.packs ? `${nn(pk.packs, 'unopened pack', 'unopened packs')} removed` : '', pk.cards ? `${nn(pk.cards, 'unused card', 'unused cards')} removed` : '', pk.note || '', pk.reversed || '', pk.cardBack ? `${String(pk.cardBack).replace(/^Card: /, '')} card saved for your next ${/reset/i.test(pk.cardBack) ? 'reset' : 'checkout'} again` : ''].filter(Boolean).join(' · ');
  await db.q("UPDATE orders SET meta = meta || $2 WHERE id=$1", [o.id, JSON.stringify(Object.assign({ refundTook: tookTxt, refundClosed: closed, refundNote: [reason, staffOnly, tookTxt].filter(Boolean).join(' · ') }, prior > 0 ? { refundAmount: Number(o.total) } : {}))]);
  // what the refund closed, said as it is: an evaluation, a funded account (an activation fee), an Instant account, or nothing
  const closedLine = await (async () => { if (!closed.length) return ''; const rows = await db.all('SELECT id, kind, plan, parent_id FROM accounts WHERE id = ANY($1) ORDER BY id', [closed]);
    const word = (x) => (x.plan === 'instant' ? 'Instant account' : x.kind === 'funded' ? 'funded account' : 'evaluation account'); const kinds = [...new Set(rows.map(word))];
    return kinds.length === 1 ? `The ${kinds[0]}${rows.length > 1 ? 's' : ''} on this order (${rows.map((x) => x.id).join(', ')}) ${rows.length > 1 ? 'are' : 'is'} closed.` : `These accounts on this order are closed: ${rows.map((x) => `${x.id} (${word(x)})`).join(', ')}.`; })().catch(() => '');
  require('./mail').t('refund', o.user_id, { amount: usd(o.total), order: o.code, paid_with: o.pay_method || 'Original payment method', closed_line: closedLine, url: `${BASE()}/app#billing` });
  await core.notify(null, o.user_id, `Refund for ${o.code}`, `${usd(o.total)} is on its way back to your original payment method.${o.kind === 'reset' && pv.reset ? ` Your account ${pv.reset.id} stays open.` : ''}${tookTxt ? ' With this refund: ' + tookTxt + '.' : ''}`, 'billing');
  await core.audit(actorId, 'order.refund', o.code, { note: reason, amount: Number(o.total), processorRefunded: prior || undefined, closed, denied, credits: took, creditsShort: creditsShort || undefined, confirmed: !!opt.confirm });
  return { ok: true, closed, denied, credits: took };
}

// Finance decides an order that was paid but held for review (settle): approve fulfils it as it is; refund sends the money back
// through the processor (Stripe or TailoredPay; a crypto payment is sent back by hand from Confirmo) and cancels the order.
async function reviewOrder(actorId, code, action, note) {
  const o = await db.one('SELECT * FROM orders WHERE code=$1', [clean(code, 30)]); if (!o) bad('Order not found', 404);
  const rv = o.meta && o.meta.payReview; if (o.status !== 'pending' || !rv) bad('This order is not waiting for a payment review.');
  if (action === 'approve') {
    // the payment as the processor has it now: money already sent back (or disputed) is never approved into accounts
    const ra = o.meta && o.meta.refundedAtProcessor; if (ra) bad(`${money2(ra.amount)} of this payment was already refunded at the processor, so it cannot be approved. Use Refund to close the order.`);
    if (rv.provider === 'stripe' && rv.ref) {
      const stripe = await stripeClient(); if (!stripe) bad('Stripe is not connected, so this payment cannot be checked again before approving.');
      const piId = String(rv.ref).startsWith('cs_') ? idOf((await stripe.checkout.sessions.retrieve(rv.ref)).payment_intent) : rv.ref;
      const pi = piId ? await stripe.paymentIntents.retrieve(piId, { expand: ['latest_charge'] }) : null;
      if (!pi || pi.status !== 'succeeded') bad(`Stripe says this payment is ${pi ? pi.status.replace(/_/g, ' ') : 'missing'}, so it cannot be approved.`);
      const back = piRefunded(pi); const lc = pi.latest_charge && typeof pi.latest_charge === 'object' ? pi.latest_charge : null;
      if (back > 0) { await db.q("UPDATE orders SET meta = meta || jsonb_build_object('refundedAtProcessor', $2::jsonb) WHERE id=$1 AND status='pending'", [o.id, JSON.stringify({ cents: back, amount: back / 100, full: !!(lc && lc.refunded), at: new Date().toISOString(), charge: lc ? lc.id : null, seenBy: 'approve' })]);
        await core.audit(actorId, 'order.review_refunded', o.code, { amount: back / 100, via: 'approve check' }); bad(`${money2(back / 100)} of this payment was already refunded in Stripe, so it cannot be approved. Use Refund to close the order.`); }
      if (lc && lc.disputed) bad('This payment is disputed in Stripe, so it cannot be approved. Settle the dispute first.');
    }
    const r = await markPaid(o, rv.provider, rv.ref, rv.method, rv.fp || null, rv.charged, actorId); await core.audit(actorId, 'order.review.approve', o.code, { why: rv.why, note: clean(note, 300) }); return { ok: r === 'paid', status: r }; }
  if (action !== 'refund') bad('Choose approve or refund.');
  let manual = '';
  if (rv.provider === 'stripe' && rv.ref) { const stripe = await stripeClient(); if (!stripe) bad('Stripe is not connected, so this refund cannot be sent.'); const pi = String(rv.ref).startsWith('cs_') ? (await stripe.checkout.sessions.retrieve(rv.ref)).payment_intent : rv.ref; if (rv.charged && Number(rv.charged.refunded) >= Number(rv.charged.amount) && Number(rv.charged.amount) > 0) manual = 'Already refunded in Stripe before the payment was recorded'; else await stripe.refunds.create({ payment_intent: idOf(pi) }, { idempotencyKey: 'review-refund-' + o.code + '-' + idOf(pi) + '-' + (Date.now() >> 16) }).catch((e) => { if (e && e.code === 'charge_already_refunded') manual = 'Already refunded in Stripe'; else throw e; }); }
  else if (rv.provider === 'tailoredpay' && rv.ref) { const c = await I.cfg('tailoredpay'); if (!c) bad('TailoredPay is not connected, so this refund cannot be sent.'); const r = await I.nmi(c, { type: 'refund', transactionid: rv.ref }); if (r.response !== '1') { const v = await I.nmi(c, { type: 'void', transactionid: rv.ref }); if (v.response !== '1') bad('The gateway refused the refund: ' + (r.responsetext || v.responsetext)); } }
  else if (rv.provider !== 'test') manual = 'Send the crypto refund by hand from Confirmo';
  await db.q("UPDATE orders SET status='canceled', meta = meta || $2 WHERE id=$1 AND status='pending'", [o.id, JSON.stringify({ canceledWhy: 'Payment refunded after review', reviewed: { by: actorId, at: new Date().toISOString(), action: 'refund', note: clean(note, 300), manual } })]);
  await core.notify(null, o.user_id, `Your payment for ${o.code} was refunded`, 'The order changed while it was being paid, so we sent the money back to your original payment method. Start a new checkout to buy again.', 'billing');
  await core.audit(actorId, 'order.review.refund', o.code, { why: rv.why, manual }); return { ok: true, manual: manual || undefined };
}

// The receipt (or, before payment, the invoice) a trader opens from Billing › Receipt and staff open from the back office.
// A printable page in the site's style: the wordmark, the total and its status, who paid and how, every line with the same
// badges the Billing table uses, then the company details. Print or Save as PDF prints the page without its buttons.
async function receipt(user, code) {
  // Staff can open any receipt only from a finished back-office sign-in (two-step login, allowed network, not suspended)
  const staff = ['admin', 'finance', 'support'].includes(user.role) && require('./auth').staffOk(user);
  const o = await db.one('SELECT * FROM orders WHERE code=$1 AND (user_id=$2 OR $3)', [clean(code, 30), user.id, staff]);
  if (!o) throw new Error('nf');
  const u = await db.one('SELECT * FROM users WHERE id=$1', [o.user_id]);
  const co = await require('./mail').company();
  return receiptHtml({ o, u, co, staff: staff && o.user_id !== user.id });
}
function receiptHtml({ o, u, co, staff }) {
  const e = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // the minus sign goes in front of the dollar sign; a whole-dollar order has no ".00" anywhere, an older one with cents keeps them on every line (util.usdFor)
  // money sent back: a part refund made at the processor (the order stays paid), and our own refund (only the rest after such a part)
  const pr = procRefunded(o); const prAt = pr ? ((o.meta || {}).processorRefunded || {}).at : null;
  const rAmt = o.meta && o.meta.refundAmount != null ? Number(o.meta.refundAmount) : round2(Number(o.total) - pr);
  const m$ = usdFor([o.total, o.subtotal, o.discount, pr, rAmt].concat((Array.isArray(o.lines) ? o.lines : []).map((l) => l.amount)));
  const m = (v) => (Number(v) < 0 ? '−' : '') + m$(Math.abs(Number(v) || 0));
  const SZ = require('../web/runtime/sizeart.js');
  const lines = Array.isArray(o.lines) ? o.lines : [];
  const pos = lines.filter((l) => !(Number(l.amount) < 0)), neg = lines.filter((l) => Number(l.amount) < 0);
  const st = o.status === 'refunded' ? 'refunded' : o.status === 'paid' || o.status === 'refunding' ? 'paid' : 'due';
  const doc = st === 'due' ? 'Invoice' : 'Receipt';
  const when = st === 'due' ? longDate(o.created_at) : longDate(o.paid_at || o.created_at);
  // each line's badge: the account size (as in Billing), or the credits coin, the reset arrow, the activation bolt, an add-on's symbol
  const icon = (l, i) => { const t = String(l.label || ''); const key = 'rc' + i; const sz = (/\$(\d+(?:\.\d+)?)K\b/.exec(t) || [])[1];
    const plan = /\bPrime\b/.test(t) ? 'prime' : /\bEssential\b/.test(t) ? 'essential' : /\bInstant\b/.test(t) ? 'instant' : '';
    if (l.kind === 'addon') return SZ.kindBadge(/daily/i.test(t) ? 'daily' : /reset/i.test(t) ? 'reset' : 'addon', { px: 36, theme: 'light', key });
    if (/credits/i.test(t) || o.kind === 'credits') return SZ.kindBadge('credits', { px: 36, theme: 'light', key });
    if (/·\s*Reset\b/.test(t) || o.kind === 'reset') return SZ.kindBadge('reset', { px: 36, theme: 'light', size: sz ? Number(sz) * 1000 : 0, key });
    if (/Activation/i.test(t) || o.kind === 'activation') return SZ.kindBadge('activation', { px: 36, theme: 'light', size: sz ? Number(sz) * 1000 : 0, key });
    if (sz) return SZ.sizeBadge(Number(sz) * 1000, { px: 36, theme: 'light', plan, key });
    return '<i class="ni"></i>'; };
  // "$50K Prime · Evaluation × 3" reads as the item, then "Evaluation · 3 accounts" under it
  const parts = (t) => { const q = (/ × (\d+)$/.exec(t) || [])[1]; const base = q ? t.replace(/ × \d+$/, '') : t; const pm = /^(.*?)\s*\(([^)]+)\)$/.exec(base); const [a, ...b] = (pm ? pm[1] : base).split(' · ');
    return { name: a, sub: [pm ? pm[2].charAt(0).toUpperCase() + pm[2].slice(1) : '', b.join(' · '), q ? q + (/Credits/.test(t) ? '' : ' accounts') : ''].filter(Boolean).join(' · ') }; };
  const item = (l, i) => { const p = parts(String(l.label || '')); return `<tr><td class="it">${icon(l, i)}<span><b>${e(p.name)}</b>${p.sub ? `<small>${e(p.sub)}</small>` : ''}</span></td><td class="am">${m(l.amount)}</td></tr>`; };
  // a discount's detail (core.priceCart line note, e.g. the bundle held to the total cap) goes small under its label
  const off = (l) => `<tr class="off"><td>${e(l.label)}${l.note ? `<small>${e(l.note)}</small>` : ''}</td><td class="am">${m(l.amount)}</td></tr>`;
  const sub = pos.reduce((t, l) => t + Number(l.amount), 0);
  const pill = st === 'paid' ? '<span class="pill ok">Paid</span>' : st === 'refunded' ? '<span class="pill rf">Refunded</span>' : '<span class="pill due">Not Paid</span>';
  const lead = st === 'paid' ? `Paid on ${e(when)}${o.pay_method ? ` with ${e(o.pay_method)}` : ''}.${pr ? ` ${m(pr)} of it was refunded${prAt ? ' on ' + e(longDate(prAt)) : ''}.` : ''}` : st === 'refunded' ? `Paid on ${e(when)}, refunded on ${e(longDate(o.refunded_at))}.${o.meta && o.meta.refundTook ? ` With this refund: ${e(o.meta.refundTook)}.` : ''}` : 'This order has not been paid yet. No money was taken.';
  const meta = [[doc + ' Number', `<span class="mono">${e(o.code)}</span>`], [st === 'due' ? 'Created' : 'Date Paid', e(when)], ['Payment Method', e(o.pay_method || (st === 'due' ? 'Not paid yet' : '—'))], ['Billed To', `${e([u.first, u.last].filter(Boolean).join(' '))}<small class="em">${e(u.email).replace('@', '@<wbr>')}</small>`]];
  // an evaluation sold with an activation fee (Starter): the fee due later is said under the items, never in the total
  const actN = st === 'refunded' ? [] : core.actNotes({ plans: [] }, o.items, o.kind);
  const coLines = [co.legal, co.address, co.taxId ? 'Tax number ' + co.taxId : ''].filter(Boolean).map(e);
  const FONTS = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Mona+Sans:wdth,wght@100..125,400..800&family=Geist+Mono:wght@400;500&display=swap">';
  const CSS = `*{box-sizing:border-box}html,body{margin:0;background:#F1F2F4;color:#111316}body{font:15px/1.5 "Mona Sans",system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;padding:28px 20px 56px}
.wrap{max-width:760px;margin:0 auto}.bar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 16px}
.bar a,.bar button{display:inline-flex;align-items:center;gap:8px;height:40px;padding:0 16px;border-radius:8px;font:600 14px/1 inherit;text-decoration:none;cursor:pointer}
.bar .bk{color:#3C4047;padding-left:4px}.bar .bk:hover{color:#111316}.bar .pr{border:0;background:#101216;color:#fff}.bar .pr:hover{background:#2B2E34}.bar>div{display:flex;align-items:center;gap:8px}.bar .pay{background:#1C84DE;color:#fff}.bar .pay:hover{background:#1569B3}
.bar a:focus-visible,.bar button:focus-visible{outline:2px solid #1C84DE;outline-offset:2px}
.doc{background:#fff;border:1px solid #E3E5E9;border-radius:16px;box-shadow:0 1px 2px rgba(16,18,22,.04),0 12px 32px -18px rgba(16,18,22,.18);overflow:hidden}
.hd{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:26px 36px;border-bottom:1px solid #EDEEF1}
.wm{display:inline-flex;align-items:center;gap:8px;font-weight:700;font-size:21px;letter-spacing:-.03em;color:#111316}.wm i{font-style:normal;font-size:1em;font-weight:650;background:#7CC4FF;color:#08080A;padding:.02em .31em .34em .25em;border-radius:.26em;letter-spacing:-.03em;line-height:.86;margin-left:-.07em;position:relative;top:.09em}
.hd .dt{text-align:right;font-size:13px;color:#5E636C}.hd .dt b{display:block;font-size:15px;font-weight:600;color:#111316}
.hero{padding:30px 36px 26px}.hero .row{display:flex;align-items:center;gap:14px;flex-wrap:wrap}.hero h1{margin:0;font-size:44px;line-height:1.05;font-weight:700;letter-spacing:-.035em;font-variant-numeric:tabular-nums}
.hero p{margin:10px 0 0;color:#3C4047;max-width:56ch}
.pill{display:inline-flex;align-items:center;gap:7px;height:28px;padding:0 12px;border-radius:999px;font-size:13px;font-weight:600}.pill::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}
.pill.ok{background:#E6F6EE;color:#0E7A4F}.pill.rf{background:#EEF0F3;color:#4A4F57}.pill.due{background:#FFF3DC;color:#9A5B00}
.meta{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:18px 24px;margin:0 36px;padding:20px 0;border-top:1px solid #EDEEF1;border-bottom:1px solid #EDEEF1}
.meta div{min-width:0}.meta span{display:block;font-size:12.5px;color:#6B7079;margin-bottom:4px}.meta b{display:block;font-size:14.5px;font-weight:600;overflow-wrap:anywhere}.meta small{display:block;font-size:13px;font-weight:400;color:#5E636C;overflow-wrap:anywhere}.meta small.em{word-break:normal;overflow-wrap:anywhere}
.act{display:flex;gap:10px;align-items:baseline;margin:14px 36px 0;padding:10px 14px;border:1px solid #E3E5E9;border-left:3px solid #1C84DE;border-radius:8px;font-size:13.5px;color:#3C4047}.act b{flex:none;font-family:"Geist Mono",ui-monospace,Menlo,monospace;font-weight:500;color:#1565AD}
.mono{font-family:"Geist Mono",ui-monospace,Menlo,monospace;font-weight:500;letter-spacing:-.01em}.meta b .mono{color:#111316;font-size:14px}
table{width:calc(100% - 72px);margin:8px 36px 0;border-collapse:collapse}th{font-size:12.5px;font-weight:500;color:#6B7079;text-align:left;padding:14px 0 8px}th:last-child{text-align:right}
td{padding:14px 0;border-top:1px solid #F0F1F3;vertical-align:middle}td.am{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;font-weight:500}
.it{display:flex;align-items:center;gap:14px}.it>svg,.it .ni{flex:none;width:36px;height:36px}.it .ni{border-radius:9px;background:#F1F2F4}.it b{display:block;font-weight:600}.it small{display:block;color:#6B7079;font-size:13px}
tr.off td{color:#0E7A4F;padding:9px 0;border-top:0}.off small{display:block;color:#6B7079;font-size:12px;line-height:16px}tr.off td:first-child{padding-left:50px}
tr.sum td{color:#3C4047;border-top:1px solid #E3E5E9}tr.tot td{font-size:19px;font-weight:700;border-top:1.5px solid #111316;padding:16px 0}tr.rfd td{color:#4A4F57;border-top:0;padding-top:0}
.ft{display:grid;grid-template-columns:1.2fr 1fr;gap:20px 32px;margin:26px 36px 0;padding:22px 0 28px;border-top:1px solid #EDEEF1;font-size:13.5px;color:#4A4F57}
.ft b{display:block;color:#111316;font-weight:600;margin-bottom:4px}.ft a{color:#1569B3}.fine{margin:0;padding:16px 36px 22px;background:#FAFAFB;border-top:1px solid #EDEEF1;font-size:12.5px;color:#6B7079}
@media (max-width:640px){body{padding:16px 12px 40px}.hd,.hero{padding-left:20px;padding-right:20px}.meta{grid-template-columns:1fr 1fr;margin:0 20px}table{width:calc(100% - 40px);margin:8px 20px 0}.ft{grid-template-columns:1fr;margin:22px 20px 0}.fine{padding:14px 20px 18px}.hero h1{font-size:36px}tr.off td:first-child{padding-left:0}.hd{flex-wrap:wrap}.hd .dt{text-align:left}.bar .bk .xl{display:none}}
@media print{html,body{background:#fff}body{padding:0}.bar{display:none}.doc{border:0;box-shadow:none;border-radius:0}@page{margin:14mm}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${doc} ${e(o.code)} · FundedSky</title><link rel="icon" type="image/png" sizes="192x192" href="/static/icon-192.png?v=4"><link rel="icon" type="image/png" sizes="16x16" href="/static/favicon-16.png?v=4"><link rel="icon" type="image/png" sizes="32x32" href="/static/favicon-32.png?v=4">${FONTS}<style>${CSS}</style></head>
<body><div class="wrap"><div class="bar">${staff ? '<span></span>' : `<a class="bk" href="/app/billing"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg><span>Back<span class="xl"> to Billing</span></span></a>`}<div>${st === 'due' && !staff ? `<a class="pay" href="/checkout/payment?order=${encodeURIComponent(o.code)}">Pay Now</a>` : ''}<button class="pr" type="button" onclick="window.print()"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 9V3h10v6M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2M7 14h10v7H7z"/></svg>Print or Save PDF</button></div></div>
<main class="doc">
<div class="hd"><span class="wm">fundedsky<i>perps</i></span><div class="dt"><b>${doc}</b><span class="mono">${e(o.code)}</span></div></div>
<section class="hero"><div class="row"><h1>${m(o.total)}</h1>${pill}</div><p>${lead}</p></section>
<div class="meta">${meta.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('')}</div>
<table><thead><tr><th>Item</th><th>Amount</th></tr></thead><tbody>${pos.map(item).join('')}
${neg.length ? `<tr class="sum"><td>Subtotal</td><td class="am">${m(sub)}</td></tr>${neg.map(off).join('')}` : ''}
<tr class="tot"><td>${st === 'due' ? 'Total Due' : 'Total Paid'}</td><td class="am">${m(o.total)}</td></tr>${pr && st !== 'due' ? `<tr class="rfd"><td>Refunded${prAt ? ' ' + e(longDate(prAt)) : ''}</td><td class="am">${m(-pr)}</td></tr>` : ''}${st === 'refunded' ? `<tr class="rfd"><td>Refunded ${e(longDate(o.refunded_at))}</td><td class="am">${m(-rAmt)}</td></tr>` : ''}</tbody></table>
${actN.map((x) => `<p class="act"><b>${e(x.fee)}</b><span>${e(x.txt)}</span></p>`).join('')}
<div class="ft"><div><b>${e(co.legal || co.brand)}</b>${coLines.filter((x) => x !== e(co.legal)).join('<br>') || e(co.brand)}</div><div><b>Questions About This ${doc}?</b>Email <a href="mailto:${e(co.support)}">${e(co.support)}</a> with the ${doc.toLowerCase()} number.</div></div>
<p class="fine">Evaluations and funded accounts are simulated trading accounts. Fees are not deposits and are not traded.</p>
</main></div></body></html>`;
}

module.exports = { disputeClosed, recheckConfirmo, afterPaid, afterFree, receiptMail, declineText, testAllowed, reviewOrder, checkLimits, checkCaps, maintGuard, enabled, mode, methods, refreshMode, confirmoHook, hookLog, recordDispute, disputeOpened, createOrder, createResetOrder, quoteReset, applyCode, createActivationOrder, payOrder, getOrder, webhook, refund, refundPreview, receipt, receiptHtml, markPaid, sweepUnfulfilled };
