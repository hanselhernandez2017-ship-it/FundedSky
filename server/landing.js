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

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const pctOf = (s) => parseFloat(String(s == null ? '' : s).replace(/[^0-9.]/g, '')) || 0;

// The promo the home page shows: the same one the trader dashboard shows (the first live percent-off promo)
function livePromo(cat) {
  const t = today();
  // the same filter as the trader dashboard's promo card (server/trader.js PROMOS, first one that is live)
  const p = (cat.promos || []).find((x) => x.active && Number(x.pct) > 0 && !(Number(x.total) === 1) && (!x.ends || x.ends >= t) && (!x.starts || x.starts <= t));
  if (!p) return null;
  const name = String(p.name || 'Offer');
  return { title: name, short: `${p.pct}% Off Evaluations`, code: String(p.code || '').toUpperCase(), pct: Number(p.pct), plans: (p.plans && p.plans.length ? p.plans : cat.plans.filter((x) => x.kind === 'evaluation').map((x) => x.id)), ends: p.ends || '', withBundles: !!p.withBundles };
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
  const cards = cfg.cards.filter((c) => c.active !== false).map(({ id, r, kind, big, name, desc, uses }) => ({ id, r, kind, big, name, desc, uses }));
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

// The competition the home page shows: the live one, else the next one, else the last one that finished.
// Only what the public /leaderboard page already shows (Back Office › Competitions › Leaderboard settings decide names and countries).
async function compData() {
  const d = await require('./comps').forPublic(); if (!d || !d.comps || !d.comps.length) return null;
  const c = d.comps.find((x) => x.st === 'live' || x.st === 'running') || d.comps.find((x) => x.st === 'upcoming') || d.comps.filter((x) => x.st === 'ended' || x.st === 'done').slice(-1)[0];
  if (!c) return null;
  return { n: c.n, st: c.st, start: c.start, end: c.end, size: c.size, prize: c.prize, prizes: (c.prizes || []).slice(0, 3),
    entrants: c.total && c.total.entrants ? c.total.entrants : 0,
    lb: (c.lb || []).slice(0, 5).map((x) => ({ rank: x.rank, name: x.name, country: x.country, pct: x.pct, pnl: x.pnl })) };
}

async function build(publicCatalog) {
  const cat = await core.catalog();
  const pub = await publicCatalog();
  const flags = ((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {};
  const pk = await packsData().catch(() => null);
  const comp = flags.competitions === false ? null : await compData().catch(() => null);
  const CAT = { plans: pub.plans, evalRules: pub.evalRules, evalCommon: pub.evalCommon, fundedCommon: pub.fundedCommon, fundedCaps: pub.fundedCaps, instantRules: pub.instantRules, instantCommon: pub.instantCommon, instantCaps: pub.instantCaps, addons: pub.addons || {}, bundles: pub.bundles || [], packLadder: pub.packLadder || null, credits: pub.credits || null, rules: pub.rules, resetPct: pub.resetPct };
  // analytics: the PostHog project key from Back Office › Settings › Integrations (a public key, the same one the checkout uses)
  const ph = await require('./integrations').cfg('posthog').catch(() => null);
  // live chat: the Crisp website ID (public), unless chat on the website is switched off in Support settings
  const cr = await require('./integrations').cfg('crisp').catch(() => null); const sp = await require('./support').publicInfo().catch(() => ({}));
  return { CAT, PROMO: livePromo(cat), packs: pk, comp, AFF_TIERS: await affTiers(), flags: { packs: !!pk, rewards: flags.rewards !== false && !!pk }, crisp: cr && cr.websiteId && sp.chatCheckout !== false ? cr.websiteId : '', ph: ph && /^phc_/.test(ph.projectKey || '') ? { key: ph.projectKey, host: ph.host || 'https://us.i.posthog.com' } : null, at: Date.now() };
}

async function data(publicCatalog) {
  if (cache && Date.now() - cacheAt < TTL) return cache;
  cache = await build(publicCatalog); cacheAt = Date.now(); return cache;
}
function clear() { cache = null; }

// JSON that is safe inside a <script> element
const inScript = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

// file: home.html (the home page) or packs.html (the Packs page); both are built from the same design (scripts/build-landing2.js)
async function page(req, res, publicCatalog, user, file) {
  file = file || 'home.html'; let H = HTML[file];
  if (!H || Date.now() - H.at > 60000) { H = HTML[file] = { html: fs.readFileSync(path.join(DIST, file), 'utf8'), at: Date.now() }; }
  const html = H.html;
  const d = await data(publicCatalog);
  // the theme the visitor chose last (the same fs_theme cookie the checkout and the trader app use); none yet means the browser decides
  const m = /(?:^|;\s*)fs_theme=(light|dark)/.exec(req.headers.cookie || ''); const theme = m ? m[1] : null;
  const me = user ? { first: user.first || '' } : null;
  // signed in: who this is for the chat, signed by the server (see server/crisp.js), so the chat links to the trader in Support
  const chatMe = user && d.crisp ? Object.assign({ email: user.email || '', name: `${user.first || ''} ${user.last || ''}`.trim() }, require('./crisp').identity(user)) : null;
  let out = html.replace('/*__LP_DATA__*/null', inScript(Object.assign({}, d, { me, theme, chatMe })));
  if (theme) out = out.replace('<html lang="en"', `<html lang="en" data-theme="${theme}"`);
  res.setHeader('Vary', 'Cookie'); res.setHeader('Cache-Control', 'private, max-age=0');
  res.type('html').send(out);
}

module.exports = { data, clear, page, livePromo, demoDraws };
