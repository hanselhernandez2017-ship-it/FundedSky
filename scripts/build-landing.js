// Builds the home page (web/dist/home.html) from web/landing: base.css plus one folder per section
// (section.html, section.css, section.js), the same files the design canvas uses.
// The page has no numbers of its own: the server puts the back office data into it when it is served (server/landing.js),
// and this file only maps that data onto the names the sections were written against (CAT, PROMO, PK, CARDS, RN, AFF_TIERS).
const fs = require('fs'); const path = require('path');

module.exports = function buildLanding({ HEAD, out }) {
  const L = path.join(__dirname, '..', 'web', 'landing');
  const dirs = fs.readdirSync(L).filter((d) => /^\d+-[a-z]+$/.test(d) && fs.statSync(path.join(L, d)).isDirectory()).sort();
  const secs = dirs.map((d) => { const rd = (f) => (fs.existsSync(path.join(L, d, f)) ? fs.readFileSync(path.join(L, d, f), 'utf8') : ''); return { id: d.split('-')[1], html: rd('section.html'), css: rd('section.css'), js: rd('section.js') }; });
  // Sections that only exist while a back office switch is on
  const NEEDS = { packs: 'flags.packs' };
  const css = fs.readFileSync(path.join(L, 'base.css'), 'utf8') + '\n' + secs.map((s) => s.css).join('\n');
  const body = '<div class="lp {{ themeCls }}">\n' + secs.map((s) => (NEEDS[s.id] ? `<sc-if value="{{ ${NEEDS[s.id]} }}">\n${s.html}\n</sc-if>` : s.html)).join('\n') + '\n</div>';
  const init = secs.map((s) => `Object.assign(st0, typeof INIT_${s.id} !== 'undefined' ? INIT_${s.id} : {});`).join(' ');
  const vals = secs.map((s) => (NEEDS[s.id] ? `s_${s.id}: ${NEEDS[s.id].replace('flags.', 'LP.flags.')} ? S_${s.id}(c) : {}` : `s_${s.id}: S_${s.id}(c)`)).join(', ');
  const js = `
var LP = window.__LP || {};
var CAT = LP.CAT;
var PROMO = LP.PROMO || null;
var RN = (LP.packs && LP.packs.RN) || ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Mythic'];
var PK = (LP.packs && LP.packs.packs) || [];
var CARDS = {}; ((LP.packs && LP.packs.cards) || []).forEach(function (cd) { CARDS[cd.id] = cd; });
var AFF_TIERS = LP.AFF_TIERS || [];
// the sample certificate in Payouts, drawn by the same certificate design the trader app uses
if (window.DCR && window.FSCERT) window.DCR.COMP.Certificate = function (p) { return window.FSCERT.render({ kind: p.kind || 'payout', tone: p.tone || '', what: p.what, amount: p.amount, size: p.size, name: 'Alex Rivera', first: 'Alex', date: new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }), id: 'CF-SAMPLE' }, 'lp-' + (p.kind || 'payout')); };
${secs.map((s) => s.js).join('\n')}
function lpPromoClosed() { return !!PROMO && !!window.fsCookieGet && fsCookieGet('fs_promo_x') === PROMO.code; }
function lpTheme0() { try { const c = window.fsCookieGet && fsCookieGet('fs_theme'); if (c === 'light' || c === 'dark') return c; } catch (e) { /* no cookie */ } if (LP.theme) return LP.theme; try { return localStorage.getItem('fs_theme') || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'); } catch (e) { return 'dark'; } }
function lpSaveTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('fs_theme', t); } catch (e) { /* private mode */ }
  if (window.fsCookie) fsCookie('fs_theme', t);
}
class Component extends DCLogic {
  constructor(p) { super(p); const st0 = {}; ${init} st0.lpTheme = lpTheme0(); this.state = st0; }
  renderVals() {
    const st = this.state; const light = st.lpTheme === 'light';
    const n = (v) => Number(v).toLocaleString('en-US');
    const K = (s) => (s >= 1e6 ? s / 1e6 + 'M' : s / 1000 + 'K');
    const fmt = (v) => (Number.isInteger(v) ? n(v) : Number(v).toFixed(2));
    const showPromo = !!PROMO;
    const off = (p, price) => (showPromo && PROMO.plans.includes(p.id) ? Math.round(price * (100 - PROMO.pct)) / 100 : price);
    const plans = CAT.plans.filter((p) => p.active);
    const sizes = plans[0].sizes.map((z) => z.size);
    const platSet = Array.from(new Set(plans.flatMap((p) => p.platforms)));
    const evs = plans.filter((p) => p.kind === 'evaluation'); const fromRaw = Math.min(...(evs.length ? evs : plans).flatMap((p) => p.sizes.map((z) => off(p, z.price))));
    const c = { CAT, PROMO, CARDS, PK, RN, AFF_TIERS, st, set: (o) => this.setState(o), light, img: (k) => '/static/lp/' + k + (light ? '-light' : '') + '.webp', n, K, fmt, off, plans, sizes, platSet, showPromo,
      FC: CAT.fundedCommon, EC: CAT.evalCommon, IC: CAT.instantCommon,
      // each plan's own rules for a size, the same numbers the rule engine uses (/api/catalog rules[plan][size]); .funded is the funded account
      R: (pid, size) => ((CAT.rules || {})[pid] || {})[size] || null, evalPlans: plans.filter((p) => p.kind === 'evaluation'),
      // credits a purchase earns for every $1 (Back Office › Packs › credit rules)
      earnRate: (CAT.credits && CAT.credits.earnPerDollar) || 1, fromPrice: fmt(fromRaw), me: LP.me || null, flags: LP.flags || {}, saveTheme: lpSaveTheme,
      promoClosed: lpPromoClosed(), dismissPromo: () => { if (window.fsCookie && PROMO) fsCookie('fs_promo_x', PROMO.code, 90 * 86400); } };
    return { themeCls: light ? 'light' : '', flags: LP.flags || {}, ${vals} };
  }
  componentDidUpdate() { document.documentElement.dataset.theme = this.state.lpTheme; }
}`;
  const desc = 'Trade a funded futures account. Pass one evaluation, or go Instant and skip it. Keep 90% of the profit, and 100% of your first payout on Prime.';
  const head = HEAD('Funded Sky: Trade Our Capital. Keep 90% of the Profit.', `<meta name="description" content="${desc}"><meta property="og:title" content="Funded Sky"><meta property="og:description" content="${desc}"><meta property="og:type" content="website">`
    + '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Mona+Sans:wdth,wght@75..125,400..900&family=Instrument+Serif:ital@1&display=swap">'
    + `<script>window.__LP=/*__LP_DATA__*/null;(function(){var t=(window.__LP&&window.__LP.theme)||'dark';try{t=fsCookieGet('fs_theme')||localStorage.getItem('fs_theme')||t}catch(e){}document.documentElement.dataset.theme=t})();</script>`
    + `<style>html,body{margin:0;background:#08080A}html[data-theme=light],html[data-theme=light] body{background:#F4F5F7}${css}</style>`);
  out('home.html', `${head}<body><div id="dc-root"></div><template id="dc-tpl">${body}</template>
<script src="/static/morphdom.js"></script><script src="/static/dc.js"></script><script src="/static/packart.js"></script><script src="/static/sizeart.js"></script><script src="/static/cert.js"></script>
<script>
${js}
DC.mount(Component, {});
// analytics: PostHog with the project key from the back office (page views, sources, clicks); same setup as the checkout and the dashboard
(function () { var ph = LP.ph; if (!ph || !ph.key || navigator.globalPrivacyControl === true) return; /* Global Privacy Control turns analytics off (Cookie Policy) */ var s = document.createElement('script'); s.async = true; s.crossOrigin = 'anonymous';
  s.src = ph.host.replace('.i.posthog', '-assets.i.posthog') + '/static/array.js';
  s.onload = function () { if (window.posthog && window.posthog.init) window.posthog.init(ph.key, { api_host: ph.host, person_profiles: 'identified_only', capture_pageview: true, capture_pageleave: true }); };
  document.head.appendChild(s); })();
// The logo and Home go to the very top of the page (offer banner included), not to the hero's anchor under the sticky bar
document.addEventListener('click', function (e) { var a = e.target.closest && e.target.closest('a[href="#top"]'); if (!a) return; e.preventDefault();
  var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches; window.scrollTo({ top: 0, behavior: still ? 'auto' : 'smooth' });
  try { history.replaceState(null, '', location.pathname + location.search); } catch (x) { /* old browser */ } });
// The nav shows which section is on screen: the last section whose top has passed a line a third of the way down, below the bar
(function () { var queued = false;
  function mark() { queued = false; var bar = document.querySelector('.x-hero .hd'); var line = (bar ? bar.getBoundingClientRect().bottom : 64) + window.innerHeight * 0.3;
    var bottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
    ['.x-hero .nav-a', '.x-hero .pn-a'].forEach(function (sel) { var links = [].slice.call(document.querySelectorAll(sel)).filter(function (l) { var h = l.getAttribute('href'); return h && h.charAt(0) === '#' && h.length > 1 && document.querySelector(h); });
      var best = null; links.forEach(function (l) { if (document.querySelector(l.getAttribute('href')).getBoundingClientRect().top <= line) best = l; });
      if (bottom && links.length) best = links[links.length - 1]; if (!best && links.length) best = links[0];
      links.forEach(function (l) { var on = l === best; l.classList.toggle('on', on); if (on) l.setAttribute('aria-current', 'location'); else l.removeAttribute('aria-current'); }); }); }
  var go = function () { if (!queued) { queued = true; requestAnimationFrame(mark); } };
  window.addEventListener('scroll', go, { passive: true }); window.addEventListener('resize', go); window.addEventListener('load', go); setInterval(mark, 1500); go(); })();
// Rows that scroll sideways on phones (packs, what can drop): dots follow the scroll, the edge fade and the swipe line go at the end
(function () { var SEL = '.pk-gallery,.pk-picker,.pr-pills,.ftabs,.x-how .tabs';
  function upd(el) { var h = el.nextElementSibling; var max = el.scrollWidth - el.clientWidth; if (!h || !h.classList.contains('pk-swipe')) { el.classList.toggle('at-end', max <= 4 || el.scrollLeft >= max - 4); return; }
    if (max <= 4) { h.classList.add('nofl'); el.classList.add('at-end'); return; } h.classList.remove('nofl');
    var r = el.scrollLeft / max, d = h.querySelectorAll('.sw-dots i'), k = Math.round(r * (d.length - 1));
    for (var i = 0; i < d.length; i++) d[i].classList.toggle('on', i === k); el.classList.toggle('at-end', r > 0.97); h.classList.toggle('done', r > 0.97); }
  var all = function () { var l = document.querySelectorAll(SEL); for (var i = 0; i < l.length; i++) upd(l[i]); };
  document.addEventListener('scroll', function (e) { var t = e.target; if (t && t.matches && t.matches(SEL)) upd(t); }, true);
  window.addEventListener('resize', all); window.addEventListener('load', all); setTimeout(all, 600); setInterval(all, 2000); })();
// live chat: Crisp, loaded after the page is up so it never slows the first paint. Same identity rules as the dashboard.
(function () { if (!LP.crisp) return; var go = function () { window.$crisp = window.$crisp || []; window.CRISP_WEBSITE_ID = LP.crisp; var m = LP.chatMe;
    if (m) { window.$crisp.push(['set', 'session:data', [[['fs_uid', m.id], ['fs_sig', m.sig]]]]); if (m.email) window.$crisp.push(['set', 'user:email', [m.email]]); if (m.name) window.$crisp.push(['set', 'user:nickname', [m.name]]); }
    var st = document.createElement('style'); st.textContent = '#crisp-chatbox div:has(> [role="dialog"][aria-modal="true"]){outline:1px solid #E1E4E9;outline-offset:-1px}@media (prefers-color-scheme: dark){#crisp-chatbox div:has(> [role="dialog"][aria-modal="true"]){outline-color:#34343B}}'; document.head.appendChild(st);
    var s = document.createElement('script'); s.src = 'https://client.crisp.chat/l.js'; s.async = true; document.head.appendChild(s); };
  if (document.readyState === 'complete') setTimeout(go, 1200); else window.addEventListener('load', function () { setTimeout(go, 1200); }); })();
</script></body></html>`);
};
