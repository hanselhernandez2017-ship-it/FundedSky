#!/usr/bin/env node
// Marketing board fixture (docs/plans/marketing-board.md): local test data for the Marketing board. LOCAL DATABASES ONLY.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node tools/dev/mk-fixture.js          add the fixture (once)
//   DATABASE_URL=... node tools/dev/mk-fixture.js --wipe                                           remove everything it made
//   DATABASE_URL=... node tools/dev/mk-fixture.js --reset                                          wipe, then add again
//
// What it makes, over the last 120 days (Eastern Time):
//   about 2,000 consented visitors (mk_visitors) and their touches (mk_touches) across meta, google, tiktok, x, affiliate, email,
//   organic and direct, with campaigns, ad sets, ads, creatives and click ids; fixture traders (users @mkfixture.local); paid
//   orders in the normal orders table (code MKF-O…, already fulfilled, no trading accounts); a few refunds and chargebacks
//   (kv dispute.*); the matching ledger rows in mk_events with the same ext_key syncLedger uses (so it skips them);
//   daily ad spend in mk_spend; three tracking links in mk_links. Some buyers have no visitor at all (no consent), a few
//   withdrew consent (no touches), and some use two browsers.
// Running it again does nothing while the fixture is present (kv mkfixture.state). It is deterministic (fixed seed);
// dates are relative to today.
//
// How it refuses to touch live (all must pass before it connects, then again once connected):
//   1. NODE_ENV must not be production, and no RAILWAY_* variable may be set (Railway sets them on every service).
//   2. DATABASE_URL must be set and point at localhost, 127.0.0.1, ::1 or a Unix socket under /tmp (also checked for a
//      host= parameter and PGHOST, which would override it).
//   3. Once connected: the server address must be loopback or a Unix socket (inet_server_addr), and the database name must be
//      the local naming, fs or fs_<lane>.
// Wiping removes only rows it can identify as fixture: users @mkfixture.local (and rows that point at them), orders MKF-O…,
// visitors whose vid starts with 0f1c7a5e, spend with account_id mkf-…, disputes with mkfixture: true, the links it made,
// and the mk_events, mk_credit and mk_outbox rows of those users and orders.
'use strict';
const { Client, types } = require('pg');
types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10)));

const VID_PREFIX = '0f1c7a5e';
const EMAIL_DOMAIN = 'mkfixture.local';
const SPEND_ACCOUNT = 'mkf-';
const DAYS = 120;
const VISITORS = 2000;

// ---------- refusing to run anywhere but a local database ----------
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1', '[::1]'];
const localHost = (h) => { const x = decodeURIComponent(String(h || '')); return LOCAL_HOSTS.includes(x) || x.startsWith('/tmp'); };
function guard() {
  const why = [];
  if (String(process.env.NODE_ENV || '').toLowerCase() === 'production') why.push('NODE_ENV is production');
  const rw = Object.keys(process.env).filter((k) => /^RAILWAY_/.test(k)); if (rw.length) why.push('Railway variables are set (' + rw[0] + '), so this looks like a deployed service');
  const url = process.env.DATABASE_URL;
  if (!url) why.push('DATABASE_URL is not set. Set it to the local or lane database, e.g. postgres://postgres@localhost:5433/fs_mk_track');
  else {
    let u = null; try { u = new URL(url); } catch (e) { why.push('DATABASE_URL cannot be read'); }
    if (u) {
      const host = u.hostname; const param = u.searchParams.get('host');
      if (param != null && !localHost(param)) why.push('DATABASE_URL has host=' + param + ', which is not local');
      if (host && !localHost(host)) why.push('DATABASE_URL points at ' + host + ', not localhost or /tmp');
      if (!host && param == null && !localHost(process.env.PGHOST || '')) why.push('DATABASE_URL has no host and PGHOST is not local');
      if (process.env.PGHOST && !localHost(process.env.PGHOST)) why.push('PGHOST is set to ' + process.env.PGHOST + ', not local');
    }
  }
  if (why.length) { console.error('mk-fixture refused: ' + why.join('; ') + '.\nThis tool only runs against a local database.'); process.exit(2); }
}
async function guardConnected(c) {
  const r = (await c.query('SELECT current_database() AS db, inet_server_addr()::text AS addr')).rows[0];
  const addrOk = r.addr == null || /^(127\.|::1)/.test(r.addr);
  const dbOk = /^fs(_[a-z0-9_]+)?$/.test(r.db);
  if (!addrOk || !dbOk) { console.error(`mk-fixture refused: connected to database "${r.db}" at ${r.addr || 'a socket'}; only local fs or fs_<lane> databases are allowed.`); await c.end(); process.exit(2); }
  return r.db;
}

// ---------- deterministic random ----------
let seed = 20261201;
const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const wpick = (pairs) => { const tot = pairs.reduce((s, p) => s + p[1], 0); let x = rnd() * tot; for (const p of pairs) { x -= p[1]; if (x <= 0) return p[0]; } return pairs[pairs.length - 1][0]; };
const hex = (n) => { let s = ''; while (s.length < n) s += Math.floor(rnd() * 16).toString(16); return s; };
const b64 = (n) => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'; let s = ''; for (let i = 0; i < n; i++) s += A[Math.floor(rnd() * 64)]; return s; };
const etDay = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const r2 = (x) => Math.round(x * 100) / 100;
const MIN = 60000; const HOUR = 3600000; const DAY = 86400000;

// ---------- campaigns (fixture names and ids; q = how well the traffic converts, w = share of the platform's clicks) ----------
const ADS = {
  meta: { account: 'act_1001', cpc: 2.6, ctr: 0.011, campaigns: [
    { id: '120211000000001', name: 'Prospecting | Broad US | Evaluations', w: 5, adsets: [
      { id: '120211000000101', name: 'Broad 25-54', ads: [{ id: '120211000001001', name: 'UGC - Funded Trader Story v2', creative: 'ugc_funded_story_v2', q: 1.2 }, { id: '120211000001002', name: 'Static - 90% Profit Split', creative: 'static_90_split', q: 0.9 }] },
      { id: '120211000000102', name: 'Interest - Futures Trading', ads: [{ id: '120211000001003', name: 'Video - How the Evaluation Works', creative: 'video_eval_explainer', q: 1.0 }, { id: '120211000001004', name: 'Static - Old Promo', creative: 'static_old_promo', q: 0.1 }] }] },
    { id: '120211000000002', name: 'Retargeting | 14d Site Visitors', w: 2, adsets: [
      { id: '120211000000201', name: 'Visitors 14d - No Purchase', ads: [{ id: '120211000002001', name: 'Carousel - Plans and Prices', creative: 'carousel_plans', q: 1.6 }] }] },
    { id: '120211000000003', name: 'Lookalike 1% | Purchasers', w: 2, adsets: [
      { id: '120211000000301', name: 'LAL 1% Buyers US', ads: [{ id: '120211000003001', name: 'UGC - Payout Proof Explainer', creative: 'ugc_payout_explainer', q: 1.1 }] }] }] },
  google: { account: '123-456-7890', cpc: 4.2, ctr: 0.055, campaigns: [
    { id: '21000000001', name: 'Search | Brand', w: 3, cpc: 1.4, adsets: [
      { id: '150000000011', name: 'FundedSky Brand', term: ['fundedsky', 'funded sky', 'fundedsky futures'], ads: [{ id: '690000000101', name: 'RSA - Brand', creative: 'rsa_brand', q: 1.8 }] }] },
    { id: '21000000002', name: 'Search | Prop Firm Generic', w: 5, cpc: 6.5, adsets: [
      { id: '150000000021', name: 'Futures Prop Firm', term: ['futures prop firm', 'best futures prop firm', 'prop firm futures evaluation'], ads: [{ id: '690000000201', name: 'RSA - Prop Firm', creative: 'rsa_prop_firm', q: 1.0 }] },
      { id: '150000000022', name: 'Funded Trader Program', term: ['funded trader program', 'get funded trading futures'], ads: [{ id: '690000000202', name: 'RSA - Funded Trader', creative: 'rsa_funded_trader', q: 0.9 }] }] },
    { id: '21000000003', name: 'PMax | US', w: 2, cpc: 2.2, ctr: 0.015, adsets: [
      { id: '150000000031', name: 'All Assets', ads: [{ id: '690000000301', name: 'Asset Group - Main', creative: 'pmax_main', q: 0.7 }] }] }] },
  tiktok: { account: '7300000000001', cpc: 1.3, ctr: 0.009, campaigns: [
    { id: '1790000000001', name: 'Spark Ads | Trader Day In The Life', w: 3, adsets: [
      { id: '1790000000101', name: 'US 21-44 Interest Finance', ads: [{ id: '1790000001001', name: 'Spark - Morning Routine', creative: 'spark_morning_routine', q: 0.7 }, { id: '1790000001002', name: 'Spark - First Payout', creative: 'spark_first_payout', q: 0.8 }] }] },
    { id: '1790000000002', name: 'In-Feed | Black Friday Promo', w: 2, from: 12, adsets: [
      { id: '1790000000201', name: 'Broad US', ads: [{ id: '1790000002001', name: 'In-Feed - 50% Off', creative: 'infeed_bf_50', q: 1.0, refunds: 0.15 }] }] }] },
  x: { account: '18ce54d4x5t', cpc: 1.9, ctr: 0.006, campaigns: [
    { id: 'mkfx1', name: 'Promoted | Futures Traders', w: 1, adsets: [
      { id: 'mkfx11', name: 'Followers of Futures Accounts', ads: [{ id: 'mkfx111', name: 'Promoted Post - Evaluation Rules', creative: 'post_eval_rules', q: 0.8 }] }] }] },
};
const CLICK = { meta: () => ['fbclid', 'IwAR' + b64(50)], google: () => { const k = wpick([['gclid', 85], ['gbraid', 10], ['wbraid', 5]]); return [k, (k === 'gclid' ? 'Cj0KCQiA' : '0AAAAA') + b64(60)]; }, tiktok: () => ['ttclid', 'E.C.P.' + b64(40)], x: () => ['twclid', b64(25)] };
const SRC = { meta: () => [pick(['facebook', 'facebook', 'instagram']), 'paid_social'], google: () => ['google', 'cpc'], tiktok: () => ['tiktok', 'paid_social'], x: () => ['x', 'paid_social'] };
const AFF = [['MKFAFF-ALPHA', 'www.youtube.com'], ['MKFAFF-BRAVO', 'discord.com'], ['MKFAFF-CHARLIE', 'www.youtube.com'], ['MKFAFF-DELTA', 'twitter.com'], ['MKFAFF-ECHO', '']];
const EMAILS = ['Weekly Market Recap', 'Black Friday 2026', 'Evaluation Reminder', 'New Plans Launch'];
const LANDING = ['/', '/', '/', '/pricing', '/pricing', '/how-it-works', '/faq', '/blog'];
// signup chance and buy-after-signup chance by channel of the first touch
const SIGNUP = { meta: 0.16, google: 0.26, tiktok: 0.09, x: 0.11, affiliate: 0.32, email: 0.3, organic: 0.22, direct: 0.24 };
const BUY = { meta: 0.42, google: 0.55, tiktok: 0.3, x: 0.35, affiliate: 0.6, email: 0.5, organic: 0.5, direct: 0.5 };
const CHANNEL_W = [['meta', 26], ['google', 22], ['tiktok', 12], ['x', 5], ['affiliate', 8], ['email', 5], ['organic', 13], ['direct', 9]];
const PLANS = [['essential', 'Essential', [[25000, 99, 40], [50000, 149, 30], [100000, 239, 15], [150000, 329, 6]]], ['prime', 'Prime', [[25000, 149, 6], [50000, 219, 6], [100000, 339, 4], [150000, 449, 2]]], ['instant', 'Instant', [[25000, 349, 3], [50000, 499, 2]]]];
const COUNTRY = [['US', 45], ['GB', 10], ['CA', 8], ['IN', 7], ['AU', 5], ['DE', 5], ['NG', 5], ['BR', 5], ['PH', 5], ['ZA', 5]];
const LINKS = [['MKF Meta UGC Story', 'meta', '120211000001001'], ['MKF Google Brand', 'google', '690000000101'], ['MKF TikTok First Payout', 'tiktok', '1790000001002']];

// ---------- building the data in memory ----------
function build(now) {
  const start = now - DAYS * DAY;
  const at = (dBack) => Math.min(now - 2 * MIN, now - dBack * DAY - Math.floor(rnd() * DAY));
  const adList = {}; Object.entries(ADS).forEach(([p, cfg]) => { adList[p] = []; cfg.campaigns.forEach((c) => c.adsets.forEach((s) => s.ads.forEach((a) => adList[p].push({ c, s, a, w: c.w / c.adsets.length / s.ads.length })))); });
  const visitors = []; const touches = []; const people = []; let uN = 0; let oN = 0; let dN = 0;
  const visitDays = new Set();
  // one touch on channel ch at time t for visitor v
  const touch = (v, ch, t) => {
    const T = { vid: v.vid, at: t, kind: 'click', platform: ch, source: '', medium: '', campaign: '', adset: '', ad: '', creative: '', term: '', campaign_id: '', adset_id: '', ad_id: '', click_id: null, click_kind: null, aff_code: null, link_id: null, landing: pick(LANDING), ref_host: null, q: 1 };
    if (ADS[ch]) {
      const dBack = (now - t) / DAY; const live = adList[ch].filter((x) => !x.c.from || dBack <= x.c.from);
      const x = wpick(live.map((y) => [y, y.w])); const [src, med] = SRC[ch](); const [ck, cid] = CLICK[ch]();
      Object.assign(T, { source: src, medium: med, campaign: x.c.name, adset: x.s.name, ad: x.a.name, creative: x.a.creative, campaign_id: x.c.id, adset_id: x.s.id, ad_id: x.a.id, click_id: cid, click_kind: ck, q: x.a.q, refunds: x.a.refunds, term: x.s.term ? pick(x.s.term) : '' });
      if (ch === 'x' && rnd() < 0.3) { T.click_id = null; T.click_kind = null; }
      const li = LINKS.findIndex((l) => l[2] === x.a.id); if (li >= 0 && rnd() < 0.6) T.link = li;
      T.landing = ch === 'google' && x.c.name.includes('Brand') ? '/' : T.landing;
    } else if (ch === 'affiliate') { const [code, host] = pick(AFF); Object.assign(T, { source: 'affiliate', medium: 'referral', aff_code: code, ref_host: host || null, landing: '/' }); }
    else if (ch === 'email') Object.assign(T, { source: 'newsletter', medium: 'email', campaign: pick(EMAILS) });
    else if (ch === 'organic') { const s = wpick([['google', 70], ['bing', 12], ['duckduckgo', 6], ['youtube', 12]]); Object.assign(T, { kind: 'visit', source: s, medium: 'organic', ref_host: s === 'youtube' ? 'www.youtube.com' : s === 'duckduckgo' ? 'duckduckgo.com' : 'www.' + s + '.com' }); }
    else { Object.assign(T, { kind: 'visit', source: 'direct', medium: '', landing: rnd() < 0.7 ? '/' : T.landing }); }
    if (T.kind === 'visit') { const k = v.vid + etDay(t); if (visitDays.has(k)) return null; visitDays.add(k); }
    touches.push(T); return T;
  };
  for (let i = 0; i < VISITORS; i++) {
    // more traffic in recent weeks, and a Black Friday bump (Nov 27, 2026)
    let dBack = Math.floor(Math.pow(rnd(), 1.25) * DAYS); if (rnd() < 0.06) dBack = Math.max(0, Math.round((now - Date.parse('2026-11-27T17:00:00Z')) / DAY) + Math.floor(rnd() * 4) - 1);
    const t0 = at(Math.min(DAYS - 1, Math.max(0, dBack)));
    const v = { vid: VID_PREFIX + hex(24), first_at: t0, last_at: t0, consent: 'a1', withdrawn_at: null, dev: wpick([['mobile', 62], ['desktop', 33], ['tablet', 5]]), country: wpick(COUNTRY), user: null };
    visitors.push(v);
    const ch0 = wpick(CHANNEL_W); const first = touch(v, ch0, t0); if (!first) continue;
    const vt = [first]; let t = t0; let n = 0; while (rnd() < 0.5 && n < 6) { n++; t += Math.floor((0.05 + rnd() * 4) * DAY); if (t > now - 2 * MIN) break; const ch = rnd() < 0.45 ? ch0 : rnd() < 0.4 ? 'direct' : wpick(CHANNEL_W); const x = touch(v, ch, t); if (x) vt.push(x); }
    v.last_at = vt[vt.length - 1].at;
    // sign-up: on one of the visitor's touches, quality from the ad it came through
    const qual = vt.reduce((m, x) => Math.max(m, x.q || 1), 0.1);
    if (rnd() < SIGNUP[ch0] * Math.min(1.8, qual)) {
      const k = Math.min(vt.length - 1, Math.floor(rnd() * Math.min(2, vt.length))); const sAt = Math.min(now - MIN, vt[k].at + Math.floor((2 + rnd() * 18) * MIN));
      const p = { n: ++uN, at: sAt, country: v.country, vids: [v], orders: [], ch0, refunds: vt.some((x) => x.refunds) ? 0.15 : ch0 === 'tiktok' ? 0.1 : 0.04 };
      v.user = p; people.push(p);
      // a few withdraw consent later: their touches are gone, the visitor row stays
      if (rnd() < 0.02) { v.consent = 'a0'; v.withdrawn_at = Math.min(now - MIN, sAt + Math.floor(rnd() * 10 * DAY)); }
      // a second browser (phone and laptop) for some
      if (rnd() < 0.12) { const t2 = Math.min(now - MIN, sAt + Math.floor((0.5 + rnd() * 6) * DAY)); const v2 = { vid: VID_PREFIX + hex(24), first_at: t2, last_at: t2, consent: 'a1', withdrawn_at: null, dev: v.dev === 'mobile' ? 'desktop' : 'mobile', country: v.country, user: p }; visitors.push(v2); p.vids.push(v2); touch(v2, rnd() < 0.5 ? 'email' : 'direct', t2); }
      if (rnd() < BUY[ch0] * Math.min(1.5, qual)) {
        // first order in the same session, or on a later visit (adding a direct visit when there is none)
        let oAt; const later = vt.filter((x) => x.at > sAt);
        if (rnd() < 0.5 || !later.length) { oAt = sAt + Math.floor((4 + rnd() * 40) * MIN); if (rnd() < 0.4 && !later.length) { const tv = sAt + Math.floor((0.3 + rnd() * 10) * DAY); if (tv < now - 5 * MIN) { const x = touch(v, 'direct', tv); if (x) { oAt = tv + Math.floor((3 + rnd() * 20) * MIN); v.last_at = tv; } } } }
        else oAt = pick(later).at + Math.floor((3 + rnd() * 25) * MIN);
        if (oAt < now - MIN) p.orders.push(order(++oN, oAt));
        // some buy again 3 to 40 days later, often after an email
        if (p.orders.length && rnd() < 0.25) { const t3 = p.orders[0].at + Math.floor((3 + rnd() * 37) * DAY); if (t3 < now - 10 * MIN) { if (rnd() < 0.6) touch(v, rnd() < 0.6 ? 'email' : 'direct', t3 - Math.floor(rnd() * 10) * MIN); p.orders.push(order(++oN, t3)); } }
      }
    }
  }
  // buyers with no visitor at all (they never accepted analytics cookies): their orders are unattributed
  for (let i = 0; i < 45; i++) { const sAt = at(Math.floor(rnd() * DAYS)); const p = { n: ++uN, at: sAt, country: wpick(COUNTRY), vids: [], orders: [], refunds: 0.04 }; people.push(p); if (rnd() < 0.7) { const oAt = sAt + Math.floor((5 + rnd() * 60) * MIN); if (oAt < now - MIN) p.orders.push(order(++oN, oAt)); } }
  // refunds and chargebacks
  for (const p of people) for (const o of p.orders) {
    const age = now - o.at;
    if (age > 2 * DAY && rnd() < p.refunds) { o.status = 'refunded'; o.refunded_at = Math.min(now - MIN, o.at + Math.floor((1 + rnd() * 12) * DAY)); }
    else if (age > 10 * DAY && rnd() < 0.02 + (p.ch0 === 'tiktok' ? 0.03 : 0)) { const opened = o.at + Math.floor((7 + rnd() * 30) * DAY); if (opened < now - DAY) { const status = ['lost', 'won', 'open'][dN % 3]; o.dispute = { id: 'dp_mkf_' + String(++dN).padStart(4, '0'), opened, status, closed: status === 'open' ? null : Math.min(now - MIN, opened + Math.floor((10 + rnd() * 30) * DAY)) }; } }
  }
  // withdrawn visitors keep their row but none of their touches; last_at is the latest touch kept
  const gone = new Set(visitors.filter((v) => v.withdrawn_at).map((v) => v.vid)); const kept = touches.filter((x) => !gone.has(x.vid));
  const last = new Map(); kept.forEach((x) => { if (!(last.get(x.vid) > x.at)) last.set(x.vid, x.at); }); visitors.forEach((v) => { if (last.has(v.vid)) v.last_at = last.get(v.vid); });
  return { start, visitors, touches: kept, people };
  function order(n, oAt) {
    const pl = wpick(PLANS.map((x) => [x, x[2].reduce((s, z) => s + z[2], 0)])); const z = wpick(pl[2].map((x) => [x, x[2]]));
    const qty = rnd() < 0.08 ? 2 : 1; const sub = z[1] * qty; const promo = rnd() < 0.3 ? wpick([['MKFSAVE20', 20], ['MKFBF50', 50]]) : null;
    const disc = r2(sub * (qty === 2 ? 0.1 : 0) + (promo ? sub * (promo === 'MKFBF50' ? 0.5 : 0.2) : 0));
    const label = `$${z[0] / 1000}K ${pl[1]} · ${pl[0] === 'instant' ? 'Instant Funding' : 'Evaluation'}${qty > 1 ? ' × ' + qty : ''}`;
    return { code: 'MKF-O' + String(n).padStart(5, '0'), at: oAt, status: 'paid', refunded_at: null, kind: pl[0] === 'instant' ? 'instant' : 'evaluation', subtotal: sub, discount: disc, total: r2(sub - disc), promo,
      lines: [{ kind: 'plan', label, amount: sub }].concat(disc ? [{ kind: 'discount', label: promo ? 'Promo ' + promo : 'Buy 2 Accounts: 10% off', amount: -disc }] : []),
      items: [{ qty, plan: pl[0], size: z[0], unit: z[1], addons: [], platform: 'Tradovate', activation: 0 }] };
  }
}

// ---------- writing ----------
const COLS_T = ['vid', 'user_id', 'at', 'kind', 'platform', 'source', 'medium', 'campaign', 'adset', 'ad', 'creative', 'term', 'campaign_id', 'adset_id', 'ad_id', 'click_id', 'click_kind', 'aff_code', 'link_id', 'landing', 'ref_host'];
async function insertRows(c, table, cols, rows, extra) {
  for (let i = 0; i < rows.length; i += 500) {
    const part = rows.slice(i, i + 500).map((r) => { const o = {}; cols.forEach((k) => { o[k] = r[k] === undefined ? null : r[k]; }); return o; });
    await c.query(`INSERT INTO ${table} (${cols.join(',')}${extra ? ',' + extra[0] : ''}) SELECT ${cols.join(',')}${extra ? ',' + extra[1] : ''} FROM json_populate_recordset(null::${table}, $1) ON CONFLICT DO NOTHING`, [JSON.stringify(part)]);
  }
}
const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());

async function seedAll(c) {
  const now = Date.now(); const D = build(now);
  await c.query('BEGIN');
  try {
    // traders
    const urows = D.people.map((p) => ({ tid: 'MKF-U' + String(p.n).padStart(4, '0'), email: 'mkf' + String(p.n).padStart(4, '0') + '@' + EMAIL_DOMAIN, country: p.country, last: 'User ' + String(p.n).padStart(4, '0'), at: iso(p.at) }));
    const ids = new Map();
    for (let i = 0; i < urows.length; i += 500) {
      const res = await c.query(`INSERT INTO users (tid, email, pass_hash, first, last, country, role, verified, settings, created_at, last_login)
        SELECT tid, email, '!mkfixture-no-login', 'Fixture', last, country, 'trader', true, '{"mkfixture":true}'::jsonb, at::timestamptz, at::timestamptz
        FROM json_to_recordset($1) AS x(tid text, email text, country text, last text, at text) ON CONFLICT DO NOTHING RETURNING id, tid`, [JSON.stringify(urows.slice(i, i + 500))]);
      res.rows.forEach((r) => ids.set(r.tid, r.id));
    }
    D.people.forEach((p) => { p.tid = 'MKF-U' + String(p.n).padStart(4, '0'); p.id = ids.get(p.tid); });
    if (D.people.some((p) => !p.id)) throw new Error('some fixture traders already exist without the fixture marker. Run with --wipe first.');
    // tracking links (made by nobody: created_by is empty)
    const linkIds = [];
    for (const [name, platform, adId] of LINKS) {
      const x = []; Object.values(ADS[platform].campaigns).forEach((cp) => cp.adsets.forEach((s) => s.ads.forEach((a) => { if (a.id === adId) x.push({ cp, s, a }); })));
      const { cp, s, a } = x[0]; const utm = { utm_source: platform, utm_medium: platform === 'google' ? 'cpc' : 'paid_social', utm_campaign: cp.name, utm_content: a.name };
      const url = 'https://fundedsky.com/?' + new URLSearchParams(Object.assign({}, utm, { fs_c: cp.id, fs_as: s.id, fs_ad: a.id })).toString();
      linkIds.push((await c.query('INSERT INTO mk_links (name, platform, base, url, utm, created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [name, platform, 'https://fundedsky.com/', url, utm, iso(now - 110 * DAY)])).rows[0].id);
    }
    // visitors and touches
    const vrows = D.visitors.map((v) => ({ vid: v.vid, user_id: v.user ? v.user.id : null, first_at: iso(v.first_at), last_at: iso(v.last_at), consent: v.consent, withdrawn_at: iso(v.withdrawn_at), dev: v.dev, country: v.country }));
    await insertRows(c, 'mk_visitors', ['vid', 'user_id', 'first_at', 'last_at', 'consent', 'withdrawn_at', 'dev', 'country'], vrows);
    const vUser = new Map(D.visitors.map((v) => [v.vid, v.user ? v.user.id : null]));
    const trows = D.touches.map((x) => Object.assign({}, x, { user_id: vUser.get(x.vid), at: iso(x.at), link_id: x.link != null ? linkIds[x.link] : null }));
    await insertRows(c, 'mk_touches', COLS_T, trows, ['day', "(at AT TIME ZONE 'America/New_York')::date"]);
    // orders: paid by card, already fulfilled (so the unfulfilled-order sweep leaves them alone), no trading accounts
    const orows = []; const disputes = []; const events = [];
    for (const p of D.people) {
      events.push({ kind: 'signup', user_id: p.id, order_code: null, amount: 0, at: iso(p.at), first_purchase: null, ext_key: 'signup:' + p.id, meta: { mkfixture: true } });
      p.orders.sort((a, b) => a.at - b.at).forEach((o, i) => {
        const meta = { mkfixture: true, fulfilled: true, accounts: [], comm: { aff: null }, affiliate: null, firstOnly: false };
        if (o.status === 'refunded') Object.assign(meta, { refundReason: 'Requested by customer', refundNote: 'Requested by customer' });
        if (o.dispute) meta.dispute = o.dispute.id;
        orows.push({ code: o.code, user_id: p.id, kind: o.kind, lines: o.lines, items: o.items, subtotal: o.subtotal, discount: o.discount, total: o.total, promo: o.promo, status: o.status, pay_method: 'Card', provider: 'stripe', provider_ref: 'pi_mkfixture_' + o.code.slice(5), meta, created_at: iso(o.at - 2 * MIN), paid_at: iso(o.at), refunded_at: iso(o.refunded_at) });
        events.push({ kind: 'purchase', user_id: p.id, order_code: o.code, amount: o.total, at: iso(o.at), first_purchase: i === 0, ext_key: 'purchase:' + o.code, meta: { mkfixture: true } });
        if (o.status === 'refunded') events.push({ kind: 'refund', user_id: p.id, order_code: o.code, amount: -o.total, at: iso(o.refunded_at), first_purchase: null, ext_key: 'refund:' + o.code, meta: { mkfixture: true } });
        if (o.dispute) { const d = o.dispute;
          disputes.push({ id: d.id, provider: 'stripe', order: o.code, user: p.id, amount: o.total, reason: 'Fraudulent', status: d.status, opened: iso(d.opened), due: null, evidence: [], closed: iso(d.closed) || undefined, mkfixture: true });
          events.push({ kind: 'chargeback', user_id: p.id, order_code: o.code, amount: -o.total, at: iso(d.opened), first_purchase: null, ext_key: 'cb:' + d.id, meta: { mkfixture: true } });
          if (d.status === 'won') events.push({ kind: 'chargeback_won', user_id: p.id, order_code: o.code, amount: o.total, at: iso(d.closed), first_purchase: null, ext_key: 'cbwon:' + d.id, meta: { mkfixture: true } }); }
      });
    }
    await insertRows(c, 'orders', ['code', 'user_id', 'kind', 'lines', 'items', 'subtotal', 'discount', 'total', 'promo', 'status', 'pay_method', 'provider', 'provider_ref', 'meta', 'created_at', 'paid_at', 'refunded_at'], orows);
    for (const d of disputes) await c.query('INSERT INTO kv (k, v) VALUES ($1, $2) ON CONFLICT (k) DO NOTHING', ['dispute.' + d.id, JSON.stringify(d)]);
    // the ledger rows syncLedger would make from those orders and disputes (same ext_key, so it skips them)
    await insertRows(c, 'mk_events', ['kind', 'user_id', 'order_code', 'amount', 'at', 'first_purchase', 'ext_key', 'meta'], events, ['day', "(at AT TIME ZONE 'America/New_York')::date"]);
    // daily spend per ad: reported clicks are more than the tracked ones (not everyone accepts cookies), and an ad keeps a
    // little spend on days nobody tracked clicked it
    const spend = new Map(); const firstDay = etDay(D.start);
    for (const x of D.touches) { if (!ADS[x.platform] || x.kind !== 'click') continue; const k = [etDay(x.at), x.platform, x.campaign_id, x.adset_id, x.ad_id].join('|'); spend.set(k, (spend.get(k) || 0) + 1); }
    const srows = [];
    for (let d = 0; d < DAYS; d++) {
      const day = etDay(now - d * DAY); if (day < firstDay) continue;
      for (const [p, cfg] of Object.entries(ADS)) for (const cp of cfg.campaigns) { if (cp.from && d > cp.from) continue; for (const s of cp.adsets) for (const a of s.ads) {
        const tracked = spend.get([day, p, cp.id, s.id, a.id].join('|')) || 0; if (!tracked && rnd() < 0.35) continue;
        // the Black Friday days and one runaway day on Meta prospecting give the spike check something to find
        const spike = (p === 'meta' && cp.id === '120211000000001' && d === 9) ? 3.2 : 1;
        const clicks = Math.max(1, Math.round((tracked / (0.55 + rnd() * 0.15) + rnd() * 2) * spike)); const cpc = (cp.cpc || cfg.cpc) * (0.8 + rnd() * 0.4);
        srows.push({ day, platform: p, account_id: SPEND_ACCOUNT + p + '-' + cfg.account, campaign_id: cp.id, adset_id: s.id, ad_id: a.id, campaign: cp.name, adset: s.name, ad: a.name, creative: a.creative, spend: r2(clicks * cpc), impressions: Math.round(clicks / ((cp.ctr || cfg.ctr) * (0.8 + rnd() * 0.4))), clicks, currency: 'USD', src: p === 'x' ? 'csv' : 'api' });
      } }
    }
    await insertRows(c, 'mk_spend', ['day', 'platform', 'account_id', 'campaign_id', 'adset_id', 'ad_id', 'campaign', 'adset', 'ad', 'creative', 'spend', 'impressions', 'clicks', 'currency', 'src'], srows);
    const state = { at: new Date(now).toISOString(), users: D.people.length, visitors: D.visitors.length, touches: trows.length, orders: orows.length, disputes: disputes.length, events: events.length, spendRows: srows.length, links: linkIds };
    await c.query("INSERT INTO kv (k, v) VALUES ('mkfixture.state', $1)", [JSON.stringify(state)]);
    await c.query('COMMIT');
    const tot = orows.reduce((s, o) => s + o.total, 0); const sp = srows.reduce((s, r) => s + r.spend, 0);
    console.log(`mk-fixture added: ${state.users} traders, ${state.visitors} visitors, ${state.touches} touches, ${state.orders} orders ($${tot.toFixed(2)}), ${orows.filter((o) => o.status === 'refunded').length} refunds, ${state.disputes} chargebacks, ${state.events} ledger rows, ${state.spendRows} spend rows ($${sp.toFixed(2)}), ${linkIds.length} links`);
  } catch (e) { await c.query('ROLLBACK'); throw e; }
}

async function wipe(c) {
  await c.query('BEGIN');
  try {
    const users = (await c.query("SELECT id FROM users WHERE (email LIKE $1 OR tid LIKE 'MKF-U%') AND settings->>'mkfixture' = 'true'", ['%@' + EMAIL_DOMAIN])).rows.map((r) => r.id);
    const ev = (await c.query("SELECT id FROM mk_events WHERE user_id = ANY($1) OR order_code LIKE 'MKF-O%' OR meta->>'mkfixture' = 'true'", [users])).rows.map((r) => r.id);
    const st = ((await c.query("SELECT v FROM kv WHERE k='mkfixture.state'")).rows[0] || {}).v || {};
    const n = {};
    const del = async (label, sql, args) => { n[label] = (n[label] || 0) + (await c.query(sql, args)).rowCount; };
    await del('mk_credit', 'DELETE FROM mk_credit WHERE event_id = ANY($1)', [ev]);
    await del('mk_outbox', "DELETE FROM mk_outbox WHERE mk_event_id = ANY($1) OR event_id LIKE 'fs\\_%\\_MKF-%'", [ev]);
    await del('mk_events', 'DELETE FROM mk_events WHERE id = ANY($1)', [ev]);
    await del('mk_touches', 'DELETE FROM mk_touches WHERE vid LIKE $1 OR user_id = ANY($2)', [VID_PREFIX + '%', users]);
    await del('mk_visitors', 'DELETE FROM mk_visitors WHERE vid LIKE $1 OR user_id = ANY($2)', [VID_PREFIX + '%', users]);
    await del('mk_spend', 'DELETE FROM mk_spend WHERE account_id LIKE $1', [SPEND_ACCOUNT + '%']);
    await del('mk_links', "DELETE FROM mk_links WHERE id = ANY($1) OR (name LIKE 'MKF %' AND created_by IS NULL)", [(st.links || []).map(Number)]);
    await del('disputes', "DELETE FROM kv WHERE k LIKE 'dispute.%' AND v->>'mkfixture' = 'true'");
    await del('emails', 'DELETE FROM outbox WHERE user_id = ANY($1) OR to_email LIKE $2', [users, '%@' + EMAIL_DOMAIN]);
    await del('orders', 'DELETE FROM orders WHERE user_id = ANY($1)', [users]);
    // anything else the local server made for these traders while the fixture was in (rows that point at users without cascading)
    const fks = (await c.query(`SELECT conrelid::regclass::text AS t, a.attname AS col FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY(k.conkey)
      WHERE k.confrelid = 'users'::regclass AND k.contype = 'f' AND k.confdeltype IN ('a', 'r') AND k.conrelid <> 'users'::regclass`)).rows;
    for (const f of fks) await del(f.t, `DELETE FROM ${f.t} WHERE ${f.col} = ANY($1)`, [users]);
    await c.query('UPDATE users SET referred_by = NULL WHERE referred_by = ANY($1)', [users]);
    await del('users', 'DELETE FROM users WHERE id = ANY($1)', [users]);
    await del('state', "DELETE FROM kv WHERE k = 'mkfixture.state'");
    await c.query('COMMIT');
    const done = Object.entries(n).filter(([, v]) => v).map(([k, v]) => k + ' ' + v).join(', ');
    console.log(done ? 'mk-fixture wiped: ' + done : 'mk-fixture wiped: nothing to remove');
  } catch (e) { await c.query('ROLLBACK'); throw e; }
}

async function main() {
  guard();
  const args = process.argv.slice(2); const unknown = args.filter((a) => !['--wipe', '--reset'].includes(a));
  if (unknown.length) { console.error('Unknown option ' + unknown[0] + '. Use no option, --wipe or --reset.'); process.exit(1); }
  const c = new Client({ connectionString: process.env.DATABASE_URL, ssl: false });
  await c.connect();
  try {
    const db = await guardConnected(c);
    if (!(await c.query("SELECT to_regclass('mk_touches') AS t")).rows[0].t) { console.error(`The marketing tables are not in "${db}" yet. Start the server once (it creates them), then run this again.`); process.exitCode = 1; return; }
    if (args.includes('--wipe') || args.includes('--reset')) await wipe(c);
    if (args.includes('--wipe')) return;
    const st = (await c.query("SELECT v FROM kv WHERE k='mkfixture.state'")).rows[0];
    if (st) { console.log(`mk-fixture is already in "${db}" (added ${st.v.at}). Nothing to do. Use --reset to make it again, or --wipe to remove it.`); return; }
    await seedAll(c);
  } finally { await c.end(); }
}
main().catch((e) => { console.error('mk-fixture failed:', e.message); process.exit(1); });
