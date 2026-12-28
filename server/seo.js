// Search and share tags for every page: title, description, canonical address, robots, Open Graph / Twitter cards
// (with the share image) and structured data. Every HTML page the server sends passes through apply(), so this is the
// one place they are set. Staff can change any page's title and description in Back Office > Analytics > SEO
// (stored in kv 'seo.pages'); the defaults below are used for anything left empty.
const db = require('./db');
const hosts = require('./hosts');

const BRAND = 'FundedSky';
// Public pages: what search engines show. Titles stay under 60 characters and descriptions under 160, so Google shows them whole.
const PAGES = {
  '/': { n: 'Home', title: 'Get Funded to Trade Perps: Prop Firm | FundedSky', desc: 'Pass a one-step evaluation on FundedSky X, no time limit, and get funded to trade perps. Keep 80% of the profit, or 90% with the add-on.',
    desc2: 'Pass a 1-Step or 2-Step evaluation on FundedSky X, no time limit, and get funded to trade perps. Keep 80% of the profit, or 90% with the add-on.' },
  '/checkout': { n: 'Choose Your Account', title: 'Buy a Perps Evaluation: Starter, Classic or Pro | FundedSky', desc: 'Pick your plan and account size, from 5K to 200K. See the price and the rules before you pay. One step, no time limit, no activation fee.',
    desc2: 'Pick your plan and account size, from 5K to 200K. See the price and the rules before you pay. 1-Step or 2-Step, no time limit, no activation fee.' },
  '/packs': { n: 'Packs', title: 'Card Packs: Discounts, Perks and Collectibles | FundedSky', desc: 'Free card packs with qualifying orders: checkout discounts, payout perks and collectible status cards. The odds for every pack are published.' },
  '/competitions': { n: 'Competitions', title: 'Free Perps Trading Competitions | FundedSky', desc: 'Join free FundedSky trading competitions on practice accounts. See the prizes, the rules and the live leaderboard.' },
  '/affiliates': { n: 'Affiliate Program', title: 'Affiliate Program: Earn Commission on Every Trader | FundedSky', desc: 'Share your FundedSky link, earn commission when traders you refer buy, and get paid at the minimum balance after a 30-day hold.' },
  '/rules': { n: 'Trading Rules', title: 'Trading Rules: Targets, Max Loss and Payouts | FundedSky', desc: 'The live rules for every FundedSky plan and account size: profit targets, static max loss, daily loss limits and payouts.' },
  '/leaderboard': { n: 'Competition Leaderboard', title: 'Trading Competition Leaderboard | FundedSky', desc: 'Live rankings for FundedSky trading competitions: who is leading, their return and profit, and the prizes.' },
  '/signup': { n: 'Sign Up', title: 'Create Your Account | FundedSky', desc: 'Sign up for FundedSky to buy an evaluation, follow your accounts and request payouts from one dashboard.' },
  '/login': { n: 'Log In', title: 'Log In | FundedSky', desc: 'Log in to your FundedSky dashboard to see your accounts, rules and payouts.' },
  '/terms': { n: 'Terms of Service', title: 'Terms of Service | FundedSky', desc: 'The terms that apply when you buy an evaluation or trade a funded account with FundedSky.' },
  '/privacy': { n: 'Privacy Policy', title: 'Privacy Policy | FundedSky', desc: 'What personal information FundedSky collects, why, who it is shared with, how long it is kept and your rights.' },
  '/refund-policy': { n: 'Refund Policy', title: 'Refund Policy | FundedSky', desc: 'When a FundedSky evaluation can be refunded and how to ask for a refund.' },
  '/risk-disclosure': { n: 'Risk Disclosure', title: 'Risk Disclosure | FundedSky', desc: 'The risks of trading perpetual contracts and the limits of simulated trading results on FundedSky.' },
  '/funded-trader-agreement': { n: 'Funded Trader Agreement', title: 'Funded Trader Agreement | FundedSky', desc: 'The agreement for FundedSky funded accounts: rules, payouts, identity checks, reviews and taxes.' },
  '/affiliate-terms': { n: 'Affiliate Terms', title: 'Affiliate Terms | FundedSky', desc: 'The terms of the FundedSky affiliate program: commission, payouts and how to promote FundedSky.' },
  '/cookies': { n: 'Cookie Policy', title: 'Cookie Policy | FundedSky', desc: 'The cookies FundedSky uses, what each one does, how long it lasts and how to control them.' },
  '/legal': { n: 'Legal', title: 'Legal Documents | FundedSky', desc: 'FundedSky Terms of Service, Privacy Policy, Refund Policy, Risk Disclosure and other agreements.' },
  '/blog': { n: 'Blog', title: 'Perps Prop Trading Blog: Guides and Tips | FundedSky', desc: 'Guides from FundedSky on passing a perps evaluation, managing risk, trading psychology, payouts and life as a funded trader.' },
  '/status': { n: 'System Status', title: 'System Status | FundedSky', desc: 'Live status of the FundedSky website, checkout, trader dashboard and payments.' }
};
// Pages search engines should leave out: private, one-time or behind a sign-in. They keep a plain title.
const PRIVATE = [
  [/^\/checkout\/payment$/, 'Payment'], [/^\/checkout\/confirmed$/, 'Order Confirmed'], [/^\/checkout\/credits$/, 'Buy With Credits'],
  [/^\/(forgot-password|reset-password)$/, 'Reset Your Password'], [/^\/reset$/, 'Reset Your Account'], [/^\/verify-email$/, 'Verify Your Email'], [/^\/finish-signup$/, 'Finish Setting Up'], [/^\/unsubscribe$/, 'Email Preferences'],
  [/^\/app(\/|$)/, 'Dashboard'], [/^\/trade(\/|$)/, 'Trade', 'FundedSky X'], [/^\/admin/, 'Back Office'], [/^\/cert\//, null]
];

// two: a 2-Step plan is on sale (Catalog), so the pages with a desc2 use it instead of their "one step" desc (read with the overrides)
let over = {}, overAt = 0, loading = null, two = false;
const twoOnSale = () => require('./core').catalog().then((c) => (c.plans || []).some((p) => p && p.active && p.kind !== 'funded' && require('./catalog').stepsOf(p.id, c) === 2)).catch(() => two);
function refresh() { if (loading || Date.now() - overAt < 30000) return; loading = Promise.all([db.one("SELECT v FROM kv WHERE k='seo.pages'"), twoOnSale()]).then(([r, t]) => { over = (r && r.v) || {}; two = !!t; overAt = Date.now(); }).catch(() => {}).finally(() => { loading = null; }); }
const clear = () => { overAt = 0; refresh(); };
async function overrides() { const r = await db.one("SELECT v FROM kv WHERE k='seo.pages'").catch(() => null); return (r && r.v) || {}; }

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// The address search engines should treat as the page's own: the main domain (or its subdomain, once those are on), no www
// The Host header is chosen by whoever sends the request, so it is used only when it is one of our own hosts (PUBLIC_URL's host,
// or BASE_DOMAIN and its subdomains); anything else gets PUBLIC_URL. A cache in front would otherwise keep a stranger's host in our tags.
function ownHost(host) { const h = String(host || '').toLowerCase(); if (!/^[a-z0-9.-]+(:\d+)?$/.test(h)) return false; let pub = ''; try { pub = new URL(require('./auth').BASE()).host.toLowerCase(); } catch (e) { /* no PUBLIC_URL */ }
  const name = h.split(':')[0]; const base = hosts.BASE(); return h === pub || h === 'www.' + pub || (!!base && (name === base || name.endsWith('.' + base))); }
function origin(req) { const raw = String(req.headers.host || ''); const h = raw.toLowerCase().replace(/^www\./, '').split(':')[0]; return (ownHost(raw) ? (req.protocol || 'https') + '://' + h + raw.replace(/^[^:]*/, '') : require('./auth').BASE()); }
function urlOf(req, p) { const base = hosts.BASE(); if (base) { const [kind, shown] = hosts.canonical(p); return hosts.urlFor(kind, shown, base); } return origin(req) + p; }

// What a path gets: { title, desc, index, name }
function meta(p) {
  const o = over[p] || {};
  const d = PAGES[p];
  if (d) return { name: d.n, title: (o.title || '').trim() || d.title, desc: (o.desc || '').trim() || (two && d.desc2) || d.desc, index: o.index !== false };
  const pr = PRIVATE.find((x) => x[0].test(p));
  if (pr) return { name: pr[1], title: pr[2] || (pr[1] ? `${pr[1]} | ${BRAND}` : null), desc: '', index: false };
  return null;
}

// extra: more nodes for the graph from the page itself (a blog article adds its BlogPosting); '#org' in them is this site's organization
function jsonLd(req, p, m, extra) {
  const site = origin(req).replace(/^http:\/\/(?!localhost)/, 'https://');
  const org = { '@type': 'Organization', '@id': site + '/#org', name: BRAND, url: site + '/', logo: site + '/static/icon-512.png' };
  const graph = [org];
  if (p === '/') graph.push({ '@type': 'WebSite', '@id': site + '/#site', name: BRAND, url: site + '/', publisher: { '@id': site + '/#org' } });
  graph.push({ '@type': 'WebPage', '@id': urlOf(req, p) + '#page', name: m.title, description: m.desc || undefined, url: urlOf(req, p), isPartOf: { '@id': site + '/#site' } });
  (extra || []).forEach((x) => graph.push(JSON.parse(JSON.stringify(x).replace(/"#org"/g, JSON.stringify(site + '/#org')).replace(/"#page"/g, JSON.stringify(urlOf(req, p) + '#page')))));
  return `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c')}</script>`;
}

// Rewrites the <head> of an HTML page: removes the tags this file owns and adds the right ones
function apply(req, res, html) {
  refresh();
  // A page that works out its own tags (the blog's categories, pages and articles) sets res.locals.seo:
  // { title, desc, path (the address to call its own), index, type ('article'), image (an absolute address, 1200x630 unless imageW and imageH say), imageAlt, ld (extra graph nodes) }
  const L = (res.locals && res.locals.seo) || null;
  const p = (L && L.path) || req.path || '/';
  const status = res.statusCode || 200;
  let m = status !== 200 ? { title: null, desc: '', index: false } : L ? { title: L.title, desc: L.desc || '', index: L.index !== false } : meta(p);
  if (!m) return html;
  // a description the page worked out from live data (the Packs page), unless staff wrote their own
  if (!L && status === 200 && res.locals && res.locals.seoDesc && !((over[p] || {}).desc || '').trim()) m = Object.assign({}, m, { desc: res.locals.seoDesc });
  let out = html;
  if (m.title) out = out.replace(/<title>[\s\S]*?<\/title>/i, '');
  // A certificate page stays out of search results but keeps the preview tags it wrote (its own title, text and picture), so a
  // shared certificate link shows a card on X, Facebook, LinkedIn, WhatsApp and Telegram
  const own = status === 200 && /^\/cert\//.test(p);
  if (own) out = out.replace(/<meta\s+name="robots"[^>]*>/gi, '');
  else out = out.replace(/<meta\s+(name|property)="(description|robots|og:[a-z_:]+|twitter:[a-z_:]+)"[^>]*>/gi, '').replace(/<link\s+rel="canonical"[^>]*>/gi, '');
  const img = L && L.image ? L.image : urlOf(req, '/static/og.png?v=6').replace(/^https?:\/\/(app|checkout|admin)\./, (x) => x.replace(/(app|checkout|admin)\./, ''));
  const tags = [];
  if (m.title) tags.push(`<title>${esc(m.title)}</title>`);
  if (!m.index) tags.push('<meta name="robots" content="noindex, nofollow">');
  else {
    const url = urlOf(req, p);
    tags.push(`<meta name="description" content="${esc(m.desc)}">`, `<link rel="canonical" href="${esc(url)}">`,
      `<meta property="og:type" content="${L && L.type === 'article' ? 'article' : 'website'}">`, `<meta property="og:site_name" content="${BRAND}">`, `<meta property="og:title" content="${esc(m.title)}">`, `<meta property="og:description" content="${esc(m.desc)}">`,
      `<meta property="og:url" content="${esc(url)}">`, `<meta property="og:image" content="${esc(img)}">`, `<meta property="og:image:width" content="${L && L.image && L.imageW ? +L.imageW : 1200}">`, `<meta property="og:image:height" content="${L && L.image && L.imageH ? +L.imageH : 630}">`,
      `<meta property="og:image:alt" content="${esc(L && L.image ? L.imageAlt || m.title : 'FundedSky: get funded to trade perps, keep up to 90% of the profit')}">`,
      '<meta name="twitter:card" content="summary_large_image">', `<meta name="twitter:title" content="${esc(m.title)}">`, `<meta name="twitter:description" content="${esc(m.desc)}">`, `<meta name="twitter:image" content="${esc(img)}">`,
      jsonLd(req, p, m, L && L.ld));
  }
  if (!/apple-touch-icon/.test(out)) tags.push('<link rel="apple-touch-icon" href="/static/apple-touch-icon.png?v=4">');
  return out.replace(/<head([^>]*)>/i, (h) => h + tags.join(''));
}

// Express middleware: every HTML page sent with res.send passes through apply()
function middleware(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  // A public page asked for with a trailing slash or capital letters (/terms/, /RULES): Express serves it anyway, so it goes to the
  // one clean address (301) and search engines see one page with its own tags. Only paths no host rewrote, and only known pages.
  { const raw = String(req.originalUrl || req.url || '').split('?')[0];
    if (raw.length > 1 && raw === req.path && !/^\/(api|static)(\/|$)/i.test(raw)) { const norm = raw.toLowerCase().replace(/\/+$/, '') || '/'; if (norm !== raw && PAGES[norm]) return res.redirect(301, norm + String(req.originalUrl || '').slice(raw.length)); } }
  const send = res.send;
  res.send = function (body) { if (typeof body === 'string' && /^\s*<!doctype html/i.test(body)) { try { body = apply(req, res, body); } catch (e) { console.error('seo', e.message); } } return send.call(this, body); };
  next();
}

// For the back office: every public page with its defaults and what staff changed
async function list() { const o = await overrides(); return Object.entries(PAGES).map(([path, d]) => ({ path, name: d.n, title: (o[path] && o[path].title) || '', desc: (o[path] && o[path].desc) || '', index: !(o[path] && o[path].index === false), defTitle: d.title, defDesc: (two && d.desc2) || d.desc })); }
async function save(path, v) {
  if (!PAGES[path]) require('./util').bad('Unknown page', 404);
  const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  const o = await overrides(); o[path] = { title: clean(v.title, 120), desc: clean(v.desc, 320), index: v.index !== false };
  if (!o[path].title && !o[path].desc && o[path].index) delete o[path];
  await db.q("INSERT INTO kv(k,v) VALUES('seo.pages',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify(o)]);
  clear(); return list();
}

module.exports = { ownHost, middleware, apply, meta, list, save, clear, PAGES, urlOf };
