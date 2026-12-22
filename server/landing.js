// Home page (the landing page at /).
// Everything on it that is a number or a rule comes from the back office when the page is served: plans, prices,
// rules and caps (Catalog), the live promo (Catalog › Promos), bundles and add-ons, packs, cards and credits (Packs),
// affiliate tiers (Affiliates) and the feature switches (Settings › Features). The data goes into the page as JSON,
// so it shows at once with no loading state, and a change in the back office shows on the next visit (cached for 30 seconds).
const fs = require('fs');
const path = require('path');
const db = require('./db');
const core = require('./core');

const DIST = path.join(__dirname, '..', 'web', 'dist');
const TTL = 30 * 1000;
let cache = null; let cacheAt = 0; const HTML = {};

// promo dates are judged on the shared business date (New York), the same one the price check uses
const today = () => require('./util').bizDate();
const pctOf = (s) => parseFloat(String(s == null ? '' : s).replace(/[^0-9.]/g, '')) || 0;

// The promo the home page shows: the same one the trader dashboard shows (the first live percent-off promo)
function livePromo(cat) {
  const t = today();
  // the same filter as the trader dashboard's promo card (server/trader.js PROMOS, first one that is live)
  const p = (cat.promos || []).find((x) => x.active && Number(x.pct) > 0 && !(Number(x.total) === 1) && (!x.ends || x.ends >= t) && (!x.starts || x.starts <= t));
  if (!p) return null;
  const name = String(p.name || 'Offer');
  // the plans it covers and how they are named: the shared rule (web/runtime/plantext.js); an empty list is every plan on sale
  const PT = require('../web/runtime/plantext.js'); const plans = PT.ids(cat.plans, p.plans); const noun = PT.noun(cat.plans, p.plans);
  return { title: name, short: `${p.pct}% Off ${noun}`, code: String(p.code || '').toUpperCase(), pct: Number(p.pct), plans, names: PT.text(cat.plans, p.plans), noun, where: PT.where(cat.plans, p.plans), ends: p.ends || '', withBundles: !!p.withBundles,
    // the sizes it covers (empty is every size) and the smallest cart it needs, as core.priceCart checks them, so checkout only auto-applies it where it works
    sizes: (p.sizes || []).map(Number).filter((n) => n > 0), minCart: Number(p.minCart || 0) };
}

// Two example draws per pack for the demo opener on the home page, picked from the pack's own odds:
// only rarities the pack can give, weighted to its common end so the demo does not promise more than the odds do.
function demoDraws(pack, cards, RN) {
  const can = RN.map((r, i) => (Number(pack.odds[i]) > 0 ? r : null)).filter(Boolean);
  const pool = (r) => cards.filter((c) => c.r === r);
  const pick = (r, k) => { const L = pool(r); return L.length ? L[k % L.length].id : null; };
  const lo = can[0]; const mid = can[Math.min(1, can.length - 1)]; const hi = can[Math.min(2, can.length - 1)]; 
  const a = [pick(lo, 0), pick(lo, 1), pick(hi, 0)].filter(Boolean);
  const b = [pick(lo, 2), pick(mid, 0), pick(mid, 1)].filter(Boolean);
  return [a, b].filter((x) => x.length === 3);
}

async function packsData() {
  const P = require('./packs');
  if (!(await P.enabled())) return null;
  const cfg = await P.config();
  const nb = P.numbering(cfg);
  const cards = cfg.cards.filter((c) => c.active !== false).map(({ id, r, kind, big, name, desc, uses, fx }) => Object.assign({ id, r, kind, big, name, desc, uses, t: (fx || {}).t }, nb.by[id] ? { no: nb.by[id], of: nb.of } : {}));
  const packs = cfg.packs.filter((p) => p.on !== false).map((p) => ({ id: p.id, name: p.name, short: p.short, price: p.price, tag: p.tag, odds: p.odds.map(Number), g: p.g }));
  packs.forEach((p) => { p.draws = demoDraws(p, cards, P.RN); });
  return { RN: P.RN, packs: packs.filter((p) => p.draws.length), cards };
}

async function affTiers() {
  const raw = ((await db.one("SELECT v FROM kv WHERE k='store.affiliates.tiers'")) || {}).v;
  const T = raw && raw.length ? raw : [['Bronze', 'Starting tier', '10%', '5%', '$0'], ['Silver', '100+ sales in 90 days', '12%', '8%', '$0'], ['Gold', '250+ sales in 90 days', '15%', '10%', '$0']];
  // the fifth column (a tier bonus) is not sent: nothing pays one, so the page must not promise it
  return T.map((r) => [String(r[0]), String(r[1] || ''), pctOf(r[2]), pctOf(r[3]), '']);
}

// Competitions for the home page section and the /competitions page: every competition with its top 50, prizes, winners
// and clock. Only what the public /leaderboard page already shows (Back Office › Competitions › Leaderboard settings decide names and countries).
async function compsAll() {
  const C = require('./comps'); const d = await C.forPublic(); if (!d || !d.comps || !d.comps.length) return null;
  const L = await C.list(); const at = new Map(L.map((c) => [c.id, c]));
  const comps = d.comps.map((c) => { const raw = at.get(c.id) || {}; return { id: c.id, n: c.n, st: c.st, start: c.start, end: c.end, startAt: raw.startAt || '', endAt: raw.endAt || '', size: c.size, prize: c.prize, rule: c.rule || '',
    prizes: c.prizes || [], entrants: c.total && c.total.entrants ? c.total.entrants : 0, ranked: c.total && c.total.ranked ? c.total.ranked : 0, clock: raw.startAt ? C.clockOf(raw) : null,
    lb: (c.lb || []).slice(0, 50).map((x) => ({ rank: x.rank, name: x.name, country: x.country, pct: x.pct, pnl: x.pnl })), winners: c.winners || [] }; });
  return { comps, rules: d.rules || [] };
}
// Standing rule 3 (owner, Dec 1): mock data is shown untagged while checkout is off (testing); once a live payment processor is on
// and mock records remain, every section built from them carries the Sample tag (numbers, leaderboards, certificates, affiliates).
async function mockSample() { const mock = (await db.one("SELECT count(*)::int n FROM users WHERE email LIKE '%@mock.fundedsky.test'")).n; return mock > 0 && require('./payments').enabled(); }
// "Competitions, by the Numbers": totals from the same competition records (held = live plus ended, entries = entrants summed, prizes = places in ended ones).
// Tagged as sample on the same rule as the home page numbers.
async function compStats(all) {
  if (!all) return null; const L = all.comps; const ended = L.filter((x) => x.st !== 'live' && x.st !== 'running' && x.st !== 'upcoming'); const live = L.filter((x) => x.st === 'live' || x.st === 'running');
  const held = ended.concat(live); if (!held.length) return null;
  const pz = ended.reduce((a, x) => a.concat(x.prizes || []), []);
  return { held: held.length, ended: ended.length, live: live.length, entries: held.reduce((t, x) => t + (x.entrants || 0), 0), prizes: pz.length, funded: pz.filter((x) => x.type === 'funded').length, sample: await mockSample() };
}
// The one the home page shows: the live one, else the next one, else the last one that finished.
function compPick(all) {
  if (!all) return null; const L = all.comps;
  return L.find((x) => x.st === 'live' || x.st === 'running') || L.find((x) => x.st === 'upcoming') || L.filter((x) => x.st === 'ended' || x.st === 'done').slice(-1)[0] || null;
}

// "By the Numbers": real totals for the home page. Demo, mock and test users (@demo/@mock.fundedsky.test) and competition accounts are left out.
// The owner wants the totals shown as they are (MIN all zero); the section needs at least 3 of them.
// Back Office › Settings › flags.homeStats = false hides it. Cached for 5 minutes.
const MIN = { paid: 0, payouts: 0, funded: 0, traders: 0, countries: 2 };
let statsCache = null; let statsAt = 0;
async function statsData() {
  if (statsCache && Date.now() - statsAt < 5 * 60 * 1000) return statsCache.v;
  // The owner wants the back office totals, mock data included, untagged while the site is in testing (checkout off).
  // Once a payment processor is connected and mock data is still counted, the "Sample Numbers" tag comes back on its own (standing rule 3).
  // Demo and QA test users stay out.
  const real = (a) => `(${a}.email LIKE '%@mock.fundedsky.test' OR (${a}.email NOT LIKE '%.test' AND ${a}.email NOT LIKE '%@example.com' AND ${a}.email NOT LIKE '%.example'))`;
  const r = await db.one(`SELECT
    (SELECT count(*) FROM users u WHERE u.role='trader' AND ${real('u')})::int AS traders,
    (SELECT count(DISTINCT u.country) FROM users u WHERE u.role='trader' AND u.country<>'' AND ${real('u')})::int AS countries,
    (SELECT count(*) FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.comp IS NULL AND (a.kind='funded' OR a.funded_at IS NOT NULL) AND ${real('u')})::int AS funded,
    (SELECT count(*) FROM payouts p JOIN users u ON u.id=p.user_id WHERE p.status='paid' AND ${real('u')})::int AS payouts,
    (SELECT coalesce(sum(p.amount),0) FROM payouts p JOIN users u ON u.id=p.user_id WHERE p.status='paid' AND ${real('u')})::float AS paid,
    (SELECT count(*) FROM payouts p JOIN users u ON u.id=p.user_id WHERE p.approved_at IS NOT NULL AND p.requested_at > now() - interval '90 days' AND ${real('u')})::int AS reviewed,
    (SELECT extract(epoch FROM avg(p.approved_at - p.requested_at)) / 3600 FROM payouts p JOIN users u ON u.id=p.user_id WHERE p.approved_at IS NOT NULL AND p.requested_at > now() - interval '90 days' AND ${real('u')})::float AS review_h`);
  // the affiliate program from its own records: approved partners, and the commission actually paid out to them
  const affL = (((await db.one("SELECT v FROM kv WHERE k='list.affiliates'")) || {}).v || []).filter((x) => x && x.user && ['active', 'approved'].includes(x.status));
  const affP = (((await db.one("SELECT v FROM kv WHERE k='store.affiliate.payments'")) || {}).v || []).filter((x) => x && Number(x.amount) > 0 && (!x.status || x.status === 'sent'));
  const aff = { partners: affL.length, paid: Math.round(affP.reduce((t, x) => t + Number(x.amount), 0)), payments: affP.length };
  const v = { aff, sample: await mockSample(), traders: r.traders, countries: r.countries, funded: r.funded, payouts: r.payouts, paid: Math.round(r.paid), reviewH: r.reviewed >= 1 && r.review_h != null ? Math.round(r.review_h * 10) / 10 : null, min: MIN };
  statsCache = { v }; statsAt = Date.now(); return v;
}

// Certificates for the home page carousel: the ones staff featured (kv certs.featured, plain certificate IDs) and the top three
// places of the competitions that ended most recently (already public on the leaderboard). Newest first, cached for 5 minutes.
let certCache = null; let certAt = 0;
async function certsData() {
  if (certCache && Date.now() - certAt < 5 * 60 * 1000) return certCache;
  const C = require('./certs'); const keys = (((await db.one("SELECT v FROM kv WHERE k='certs.featured'")) || {}).v || []).map((x) => String(x).replace(/^mock:/, ''));
  const W = ((await db.one("SELECT v FROM kv WHERE k='store.competitions.winners'")) || {}).v || {};
  const comps = await require('./comps').list().catch(() => []); const ended = comps.filter((c) => c.st === 'ended' && W[c.id]).sort((a, b) => String(b.endAt).localeCompare(String(a.endAt))).slice(0, 3);
  ended.forEach((c) => (W[c.id] || []).filter((w) => w && w.pos <= 3).forEach((w) => keys.push(C.compCertId(c.id, w.pos))));
  const out = [];
  for (const k of [...new Set(keys)].slice(0, 40)) { const c = await C.find(k).catch(() => null); if (!c || !c.d) continue; const d = c.d;
    out.push({ t: c.ts || new Date(c.when || 0).getTime() || 0, kind: d.kind, tone: d.tone || '', name: d.name, what: d.what || '', amount: d.amount || '', size: d.size || '', place: d.place || '', rank: d.rank || '', of: d.of || '', date: d.date || '', id: d.id || c.id }); }
  certCache = out.sort((a, b) => b.t - a.t).slice(0, 16).map(({ t, ...x }) => x); certAt = Date.now(); return certCache;
}

async function build(publicCatalog) {
  const cat = await core.catalog();
  const pub = await publicCatalog();
  const flags = ((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {};
  const pk = await packsData().catch(() => null);
  const compsD = flags.competitions === false ? null : await compsAll().catch((e) => { console.error('landing comps', require('./util').errLine(e)); return null; });
  const cstats = await compStats(compsD).catch(() => null);
  const comp0 = compPick(compsD); const comp = comp0 ? Object.assign({}, comp0, { prizes: comp0.prizes.slice(0, 3), lb: comp0.lb.slice(0, 7) }) : null;
  const stats = flags.homeStats === false ? null : await statsData().catch(() => null);
  const certs = await certsData().catch((e) => { console.error('home certs', e.message); return []; });
  const videos = await require('./videos').publicList().catch((e) => { console.error('home videos', e.message); return []; });
  // the blog: whether it has posts (the Blog link in the nav and footer) and the three newest for the home page section
  // the community section: the Discord invite and the social links (server/community.js, the same as GET /api/community)
  const community = await require('./community').data().catch((e) => { console.error('home community', e.message); return null; });
  const blogHome = await require('./blog').homeData().catch((e) => { console.error('home blog', e.message); return { has: false, latest: [] }; });
  // The plans section (web/landing2/HeroT.dc.html): each plan's family and step count, and Phase 2 of the 2-Step plans that are on
  // sale (a Draft plan is not in pub.plans, so nothing about it reaches the page)
  const RR = require('./rules'); const C = require('./catalog');
  const plans = pub.plans.map((p) => Object.assign({}, p, { family: C.familyOf(p.id, cat), steps: C.stepsOf(p.id, cat) }));
  const phase2 = {}; plans.filter((p) => p.steps === 2).forEach((p) => { phase2[p.id] = {}; p.sizes.forEach((z) => { const r = RR.rulesFor(cat, { plan: p.id, size: z.size, kind: 'evaluation', stage: 2, payout_count: 0 }); phase2[p.id][z.size] = { target: r.target, dll: r.dllOff ? 0 : r.dll, maxLoss: r.maxLoss }; }); });
  const sold = plans.find((p) => p.kind === 'evaluation' && p.sizes.length);
  const fr = sold ? RR.rulesFor(cat, { plan: sold.id, size: sold.sizes[0].size, kind: 'funded', payout_count: 0 }) : {};
  const planMeta = { lev: (fr.lev || {}).btc_eth || C.LEV.btc_eth, capFirstN: fr.capFirstN || C.PAYOUT.capFirstN };
  const CAT = { plans, phase2, planMeta, evalRules: pub.evalRules, evalCommon: pub.evalCommon, fundedCommon: pub.fundedCommon, fundedCaps: pub.fundedCaps, instantRules: pub.instantRules, instantCommon: pub.instantCommon, instantCaps: pub.instantCaps, addons: pub.addons || {}, bundles: pub.bundles || [], bundleMode: pub.bundleMode, bundleLadder: pub.bundleLadder, maxDiscountPct: pub.maxDiscountPct, packLadder: pub.packLadder || null, credits: pub.credits || null, rules: pub.rules, resetPct: pub.resetPct };
  // analytics: the PostHog project key from Back Office › Settings › Integrations (a public key, the same one the checkout uses)
  const ph = await require('./integrations').cfg('posthog').catch(() => null);
  // maintenance mode (Settings): the same message the checkout shows, as a banner on the public pages
  const mt = ((await db.one("SELECT v FROM kv WHERE k='settings.maint'")) || {}).v || {};
  // live chat, unless chat on the website is switched off in Support settings: Intercom's app ID and region (public values) when
  // Intercom is on (its Messenger loads only when the visitor clicks Chat With Us), otherwise the Crisp website ID (public)
  const ic = await require('./intercom').messenger().catch(() => null);
  const cr = ic ? null : await require('./integrations').cfg('crisp').catch(() => null); const sp = await require('./support').publicInfo().catch(() => ({}));
  return { CAT, sample: await mockSample().catch(() => true), PROMO: livePromo(cat), packs: pk, comp, comps: compsD, cstats, stats, certs, videos, blogHome, community, AFF_TIERS: await affTiers(), AFF_MIN: await require('./affiliates').settings().then((x) => Number(x.minPayout) || 100).catch(() => 100), maint: mt.on ? (String(mt.msg || '').trim() || 'Purchases are paused for maintenance. Please try again soon.') : '', flags: { packs: !!pk, rewards: flags.rewards !== false && !!pk, competitions: flags.competitions !== false, affiliates: flags.affiliates !== false }, co: await require('./policy').coInfoFresh().catch(() => ({})), crisp: cr && cr.websiteId && sp.chatCheckout !== false ? cr.websiteId : '', intercom: ic && sp.chatCheckout !== false ? { appId: ic.appId, apiBase: ic.apiBase, secure: ic.secure } : null, ph: ph && /^phc_/.test(ph.projectKey || '') ? { key: ph.projectKey, host: ph.host || 'https://us.i.posthog.com' } : null, at: Date.now() };
}

// One rebuild at a time: when the cache runs out, the first request rebuilds it and everyone else gets the previous copy meanwhile
// (under load 50 requests at once used to start 47 rebuilds). After clear() the next request waits for fresh data.
let building = null; let gen = 0;
async function data(publicCatalog) {
  if (cache && Date.now() - cacheAt < TTL) return cache;
  if (!building) { const g = gen; building = build(publicCatalog).then((v) => { if (g === gen) { cache = v; cacheAt = Date.now(); } return v; }).finally(() => { building = null; }); }
  if (cache) { building.catch((e) => console.error('landing rebuild', e.message)); return cache; }
  return building;
}
function clear() { gen++; cache = null; certCache = null; statsCache = null; }

// JSON that is safe inside a <script> element
const inScript = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

// file: home.html (the home page), packs.html, competitions.html, affiliates.html, blog.html or post.html; all are built from the
// same design (scripts/build-landing2.js). extra: more data for this page only (the blog's posts); noscript: a plain copy of the
// page's text for visitors and crawlers without JavaScript (HTML the caller made safe).
async function page(req, res, publicCatalog, user, file, extra, noscript) {
  file = file || 'home.html'; let H = HTML[file];
  if (!H || Date.now() - H.at > 60000) { H = HTML[file] = { html: fs.readFileSync(path.join(DIST, file), 'utf8'), at: Date.now() }; }
  const html = H.html;
  const d = await data(publicCatalog);
  // the theme the visitor chose last (the same fs_theme cookie the checkout and the trader app use); none yet means the browser decides
  const m = /(?:^|;\s*)fs_theme=(light|dark)/.exec(req.headers.cookie || ''); const theme = m ? m[1] : null;
  const me = user ? { first: user.first || '' } : null;
  // signed in: who this is for the chat, signed by the server (see server/crisp.js), so the chat links to the trader in Support
  const chatMe = user && d.crisp ? Object.assign({ email: user.email || '', name: `${user.first || ''} ${user.last || ''}`.trim() }, require('./crisp').identity(user)) : null;
    // staff preview: signed in as anyone other than a trader, the page also shows the sections that still hold mock-up content
  // (video wall, press logos, blog, newsletter). Visitors and traders never see them.
  const preview = !!(user && user.role && user.role !== 'trader');
  // Intercom: the page only says whether to ask for a Messenger Security token (GET /api/support/intercom-jwt) when the chat opens
  const intercom = d.intercom ? { appId: d.intercom.appId, apiBase: d.intercom.apiBase, signedIn: !!(user && d.intercom.secure) } : null;
  let out = html.replace('/*__LP_DATA__*/null', inScript(Object.assign({}, d, extra || {}, { me, theme, chatMe, preview, intercom })));
  if (noscript) out = out.replace('<div id="dc-root"></div>', () => '<div id="dc-root"></div><noscript>' + noscript + '</noscript>');
  if (theme) out = out.replace('<html lang="en"', `<html lang="en" data-theme="${theme}"`);
  res.setHeader('Vary', 'Cookie'); res.setHeader('Cache-Control', res.locals && res.locals.noStore ? 'private, no-store' : 'private, max-age=0');
  res.type('html').send(out);
}

module.exports = { data, clear, page, livePromo, demoDraws };
