// Subdomains. One app serves every host; BASE_DOMAIN (for example fundedsky.com) switches this on.
//   fundedsky.com            home page, rules, FAQ, legal pages, credits (/attributions), status, leaderboard, certificates, blog (/blog, /blog/<slug>)
//   app.fundedsky.com        trader dashboard at clean paths (/journal, /payouts), plus log in, sign up and password pages
//   checkout.fundedsky.com   checkout at clean paths (/, /payment, /confirmed, /credits)
//   admin.fundedsky.com      back office at clean paths (/users, /payouts)
//   trade.fundedsky.com      FundedSky Trade, the web trading platform (/ and /<MARKET-ID>; server/trade, web/trade), path /trade inside
// Inside the app every page keeps its old path (/app/journal, /checkout/payment, /admin/users): a request on a subdomain is
// rewritten to that path before the routes see it, and a page asked for on the wrong host (an old link, an email, a Stripe
// return) is redirected to the right one. /api and /static answer on every host, so webhooks and fetches never move.
// Cookies the server sets are shared by every subdomain (Domain=.fundedsky.com), so a sign-in on one is a sign-in on all.
const BASE = () => String(process.env.BASE_DOMAIN || '').trim().toLowerCase().replace(/^\.+|\/.*$/g, '');
const SUBS = { app: 'app', checkout: 'checkout', admin: 'admin', trade: 'trade' };
// pages that live on app.<base> under their own path (sign-in and account pages)
const AUTH = new Set(['/login', '/signup', '/forgot-password', '/reset-password', '/verify-email', '/finish-signup', '/logout', '/reset']);
const PASS = /^\/(api|static)(\/|$)|^\/favicon\.ico$|^\/robots\.txt$|^\/sitemap\.xml$/;

function hostOf(req) { return String(req.headers.host || '').toLowerCase().split(':')[0].replace(/\.+$/, ''); }
// which part of the site a host is: 'root', 'app', 'checkout', 'admin', 'trade', 'www', or null for any other host (Railway's own address)
function kindOf(host, base) {
  if (!base) return null; if (host === base) return 'root'; if (host === 'www.' + base) return 'www';
  if (host.endsWith('.' + base)) { const sub = host.slice(0, -base.length - 1); return SUBS[sub] || null; }
  return null;
}
// pages that live on the main domain, whichever host links to them
const ROOT = /^\/(terms|privacy|refund-policy|risk-disclosure|funded-trader-agreement|affiliate-terms|cookies|cookie-policy|legal|staff-invite|rules|faq|help|status|leaderboard|unsubscribe|packs|competitions|affiliates|blog|attributions)$|^\/cert\/|^\/blog\//;
// on app.<base> and admin.<base> these names are their own boards (dashboard pages, back office boards), not the public pages of the same name
const APP_OWN = /^\/(packs|competitions|affiliates)$/;
// on admin.<base> only: /blog (and /blog/) is the Blog board (Back Office › Blog). The dashboard has no blog, so app.<base>/blog goes to the public blog.
const ADMIN_OWN = /^\/blog\/?$/;
// a path that already names its part of the site (an old link, or a link from another part)
const known = (p, kind) => (((kind === 'app' || kind === 'admin') && APP_OWN.test(p)) || (kind === 'admin' && ADMIN_OWN.test(p)) ? false : p === '/app' || p.startsWith('/app/') || p === '/checkout' || p.startsWith('/checkout/') || p === '/admin' || p.startsWith('/admin/') || p === '/admin-2fa' || p === '/trade' || p.startsWith('/trade/') || AUTH.has(p) || ROOT.test(p));
// the path the routes know, from the host and the path asked for
function internal(kind, p) {
  if (kind === 'root' || kind === 'www' || known(p, kind)) return p;
  const pre = kind === 'app' ? '/app' : kind === 'checkout' ? '/checkout' : kind === 'admin' ? '/admin' : kind === 'trade' ? '/trade' : '';
  return p === '/' ? pre : pre + p;
}
// where a known path belongs: [part of the site, the path shown there]
function canonical(ip) {
  if (ip === '/app' || ip.startsWith('/app/')) return ['app', ip.slice(4) || '/'];
  if (AUTH.has(ip)) return ['app', ip];
  if (ip === '/checkout' || ip.startsWith('/checkout/')) return ['checkout', ip.slice(9) || '/'];
  if (ip === '/admin-2fa') return ['admin', '/admin-2fa'];
  if (ip === '/admin' || ip.startsWith('/admin/')) return ['admin', ip.slice(6) || '/'];
  if (ip === '/trade' || ip.startsWith('/trade/')) return ['trade', ip.slice(6) || '/'];
  return ['root', ip];
}
// Dev lanes only (tools/dev/lane.sh): DEV_HOST_PORT adds the lane's port to the addresses built here, so a redirect from
// fundedsky.localhost:8101 stays on :8101. Ignored in production and on Railway; production never sets it.
const DEV_PORT = () => { const p = String(process.env.DEV_HOST_PORT || '').trim(); const prod = process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID); return !prod && /^\d{2,5}$/.test(p) ? ':' + p : ''; };
const hostFor = (kind, base) => (kind === 'root' ? base : kind + '.' + base) + DEV_PORT();
const scheme = () => (/^http:/.test(process.env.PUBLIC_URL || '') ? 'http://' : 'https://');
const urlFor = (kind, path, base) => scheme() + hostFor(kind, base || BASE()) + path;

// Cookies set by the server are shared by every subdomain. A cookie being cleared (Max-Age=0) is cleared both ways,
// so the one-host cookies set before subdomains existed go too.
function shareCookies(req, res, next) {
  const base = BASE(); if (!base || !kindOf(hostOf(req), base)) return next();
  const dom = '; Domain=.' + base;
  const fix = (v) => [].concat(v).flatMap((c) => (/;\s*Domain=/i.test(c) ? [c] : /Max-Age=0\b/i.test(c) ? [c + dom, c] : [c + dom]));
  const set = res.setHeader.bind(res);
  res.setHeader = (k, v) => set(k, String(k).toLowerCase() === 'set-cookie' ? fix(v) : v);
  next();
}

// A trader signed in before subdomains existed has a cookie for fundedsky.com alone; give it to every subdomain once.
// (Sign-ins since then set fs_dom=1 with the cookie, in auth.setCookie, so they never come here.)
// The new cookie keeps the persistence of the sign-in: staff and "Keep Me Logged In" sessions last for the time left, and a
// trader session made without it (SESS_H.short hours from created_at) stays a session cookie that ends with the browser.
async function upgradeSession(req, res, next) {
  const base = BASE(); if (!base || !req.sess || /(?:^|;\s*)fs_dom=1/.test(req.headers.cookie || '')) return next();
  if (!kindOf(hostOf(req), base)) return next();
  try {
    const r = await require('./db').one('SELECT EXTRACT(EPOCH FROM (expires_at - now()))::int AS left, EXTRACT(EPOCH FROM (expires_at - created_at))::int AS life FROM sessions WHERE token=$1', [req.sess]);
    const left = r && r.left > 0 ? r.left : 0;
    if (left) {
      const auth = require('./auth');
      const keep = auth.STAFF.includes(req.user && req.user.role) || r.life > auth.SESS_H.short * 3600;
      res.append('Set-Cookie', auth.sessCookies(req.sessTok, keep ? left : 0));
    }
  } catch (e) { /* the trader signs in again on the subdomain */ }
  next();
}

// Sends a page to its subdomain, or rewrites the path so the routes find it
function route(req, res, next) {
  const base = BASE();
  // www.fundedsky.com always sends page views to fundedsky.com, even before BASE_DOMAIN is set: the sign-in cookie belongs to
  // fundedsky.com, so on www a signed-in trader would look signed out (and see Log In) on every page
  { const h = hostOf(req); const apex = h.replace(/^www\./, '');
    if (h !== apex && (apex === 'fundedsky.com' || apex === base) && (req.method === 'GET' || req.method === 'HEAD') && !PASS.test(req.path)) return res.redirect(301, 'https://' + apex + req.originalUrl); }
  // /home is the public home page from any subdomain (the logo on checkout pages, where / is the checkout itself)
  // (not on admin.<base>, where /home is the back office's own home board)
  if (req.path === '/home' && (req.method === 'GET' || req.method === 'HEAD') && !(base && kindOf(hostOf(req), base) === 'admin')) return res.redirect(302, base ? urlFor('root', '/', base) : '/');
  if (!base) return next();
  const kind = kindOf(hostOf(req), base);
  // a subdomain of ours that is none of our parts (a typo, an old or future name) sends page views to the home page instead of
  // serving pages under a host whose cookie is the shared one
  if (!kind) { const h = hostOf(req); if (h.endsWith('.' + base) && (req.method === 'GET' || req.method === 'HEAD') && !PASS.test(req.path)) return res.redirect(302, urlFor('root', '/', base)); return next(); }
  const q = req.url.indexOf('?') >= 0 ? req.url.slice(req.url.indexOf('?')) : '';
  // www sends page views to the main domain; API calls and webhooks (POSTs lose their body on a redirect) are served as they are
  if (kind === 'www' && (req.method === 'GET' || req.method === 'HEAD') && !PASS.test(req.path)) return res.redirect(301, urlFor('root', req.path, base) + q);
  if (kind === 'www') return next();
  if (PASS.test(req.path)) return next();
  if (req.method !== 'GET' && req.method !== 'HEAD') { const ip0 = internal(kind, req.path); if (ip0 !== req.path) req.url = ip0 + q; return next(); }
  const ip = internal(kind, req.path); const [want, shown] = canonical(ip);
  if (want !== kind || shown !== req.path) return res.redirect(302, urlFor(want, shown, base) + q);
  if (ip !== req.path) req.url = ip + q;
  next();
}

// The back office API (/api/admin/*) answers only on admin.<base>. The session cookie is shared by every subdomain, so without
// this a script running on the public site, app. or checkout. could call the back office with a staff member's sign-in.
// Allowed as before: no BASE_DOMAIN (one host serves everything), outside production a host that is not ours by name (Railway's
// own address, whose cookie is its own; refused in production), and the read-only CSV export with an API key (Bearer fsk_..., no cookie involved), which
// scripts may already call on fundedsky.com.
function adminApiOnly(req, res, next) {
  const base = BASE(); if (!base) return next();
  const h = hostOf(req); const kind = kindOf(h, base);
  // A host that is ours by name but not one of our parts (an unknown or future subdomain of the base) is refused too: its
  // cookie is the shared one, so it must not reach the back office.
  // In production only admin.<base> itself: Railway's own *.up.railway.app address (not ours by name) is refused too (audit L2)
  const foreignOk = !require('./prodcheck').isProd();
  if (kind === 'admin' || (foreignOk && !kind && h !== base && !h.endsWith('.' + base))) return next();
  if (req.method === 'GET' && req.path.startsWith('/export/') && /^Bearer fsk_[A-Za-z0-9]+$/.test(req.headers.authorization || '')) return next();
  res.set('Cache-Control', 'no-store');
  return res.status(403).json({ error: 'The back office only works on ' + hostFor('admin', base) + '.' });
}

module.exports = { BASE, kindOf, internal, canonical, urlFor, shareCookies, upgradeSession, route, adminApiOnly, AUTH };
