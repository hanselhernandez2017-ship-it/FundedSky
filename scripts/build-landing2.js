// Builds the home page (web/dist/home.html), the Packs page (web/dist/packs.html), the Competitions page (web/dist/competitions.html), the Affiliates page (web/dist/affiliates.html) and the blog (web/dist/blog.html, post.html) from the design file
// web/landing2/HeroT.dc.html, the same file the design canvas draws ("Landing (New)"). Copy it over from the canvas to update the site.
// The design reads the back office data from window.__LP when it is on the website (the server puts it into the page, server/landing.js),
// and falls back to its sample numbers on the canvas. This script only lifts the styles, the template and the logic out of the file,
// points the canvas images at /static/lp2 and adds what the website needs around it (analytics, live chat, the section highlight).
const fs = require('fs'); const path = require('path');

module.exports = function buildLanding2({ HEAD, out }) {
  const F = path.join(__dirname, '..', 'web', 'landing2', 'HeroT.dc.html');
  const src = fs.readFileSync(F, 'utf8');
  const helm = src.slice(src.indexOf('<helmet>') + 8, src.indexOf('</helmet>'));
  const css = (helm.match(/<style>([\s\S]*?)<\/style>/g) || []).map((x) => x.replace(/^<style>|<\/style>$/g, '')).join('\n');
  // canvas images (/_blob/<id>) are copied to web/runtime/lp2/<id>.webp
  const blob = (s) => s.replace(/\/_blob\/\{\{\s*([^}]+?)\s*\}\}/g, '/static/lp2/{{ $1 }}.webp').replace(/\/_blob\/([0-9a-f]{32})/g, (m, id) => '/static/lp2/' + id + (fs.existsSync(path.join(__dirname, '..', 'web', 'runtime', 'lp2', id + '.mp4')) ? '.mp4' : '.webp'));
  const tpl = blob(src.slice(src.indexOf('</helmet>') + 9, src.indexOf('</x-dc>')));
  const code = blob(/<script type="text\/x-dc" data-dc-script[^>]*>([\s\S]*?)<\/script>/.exec(src)[1]);
  // the certificates are drawn by the same certificate design the trader app uses
  const certReg = `if (window.DCR && window.FSCERT) window.DCR.COMP.Certificate = function (p) { var n = p.who || 'Alex Rivera'; return window.FSCERT.render({ kind: p.kind || 'payout', tone: p.tone || '', what: p.what, amount: p.amount, size: p.size, place: p.place, rank: p.rank, of: p.of, name: n, first: n.split(' ')[0], date: p.date || '', id: p.id || '', blank: p.id === 'blank' }, 'lp-' + (p.kind || 'payout') + (p.rank || '')); };`;
  // the blog article's body: HTML made safe on the server (server/blog.js render), put into the page as it is
  const blogReg = `if (window.DCR) window.DCR.COMP.BlogBody = function () { var b = window.__LP && window.__LP.blog; return (b && b.post && b.post.html) || ''; };`;
  const tail = `
// analytics: PostHog with the project key from the back office. It loads only after the visitor accepts analytics cookies (web/runtime/consent.js);
// Global Privacy Control keeps it off (Cookie Policy)
(function () { var ph = window.__LP && window.__LP.ph; if (!ph || !ph.key || navigator.globalPrivacyControl === true) return; var go = function () { if (window.__fsph) return; window.__fsph = 1; var s = document.createElement('script'); s.async = true; s.crossOrigin = 'anonymous';
  s.src = ph.host.replace('.i.posthog', '-assets.i.posthog') + '/static/array.js';
  s.onload = function () { if (window.posthog && window.posthog.init) window.posthog.init(ph.key, { api_host: ph.host, person_profiles: 'identified_only', capture_pageview: true, capture_pageleave: true }); };
  document.head.appendChild(s); };
  var yes = function () { return /(?:^|; )fs_consent=a1/.test(document.cookie); }; if (yes()) go(); else window.addEventListener('fs-consent', function () { if (yes()) go(); }); })();
// maintenance mode: the same message the checkout shows, as a banner above the page (text only, no markup)
(function () { var m = window.__LP && window.__LP.maint; if (!m || document.getElementById('fs-ann')) return; var LT = document.documentElement.dataset.theme === 'light'; var d = document.createElement('div'); d.id = 'fs-ann'; d.setAttribute('role', 'status');
  d.style.cssText = 'position:relative;z-index:60;font:500 13px "Mona Sans",system-ui;text-align:center;padding:9px 16px;border-bottom:1px solid ' + (LT ? '#E1E4E9' : '#26262A') + ';background:' + (LT ? '#FBF1DD' : '#3A2A10') + ';color:' + (LT ? '#8A5A00' : '#F2C46D');
  d.textContent = String(m); document.body.prepend(d); })();
// the logo and Home go to the very top of the page (offer banner included)
document.addEventListener('click', function (e) { var a = e.target.closest && e.target.closest('a[href="#top"]'); if (!a) return; e.preventDefault();
  var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches; window.scrollTo({ top: 0, behavior: still ? 'auto' : 'smooth' });
  try { history.replaceState(null, '', location.pathname + location.search); } catch (x) { /* old browser */ } });
// live chat: Intercom when it is on. Only our own Chat With Us button is drawn (web/runtime/fschat.js); Intercom's script loads when
// it is clicked. A signed-in trader gets a Messenger Security token from the server at that moment, never in this page.
(function () { var LP = window.__LP || {}; if (!LP.intercom || !window.FSCHAT) return; var go = function () { window.FSCHAT.mount(LP.intercom); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go(); })();
// otherwise Crisp, loaded after the page is up so it never slows the first paint (same identity rules as the dashboard)
(function () { var LP = window.__LP || {}; if (!LP.crisp || LP.intercom) return; var go = function () { window.$crisp = window.$crisp || []; window.CRISP_WEBSITE_ID = LP.crisp; var m = LP.chatMe;
    if (m) { window.$crisp.push(['set', 'session:data', [[['fs_uid', m.id], ['fs_sig', m.sig]]]]); if (m.email) window.$crisp.push(['set', 'user:email', [m.email]]); if (m.name) window.$crisp.push(['set', 'user:nickname', [m.name]]); }
    var s = document.createElement('script'); s.src = 'https://client.crisp.chat/l.js'; s.async = true; document.head.appendChild(s); };
  if (document.readyState === 'complete') setTimeout(go, 1200); else window.addEventListener('load', function () { setTimeout(go, 1200); }); })();`;
  const page = (file, title, desc, props) => {
    const head = HEAD(title, `<meta name="description" content="${desc}"><meta property="og:title" content="${title}"><meta property="og:description" content="${desc}"><meta property="og:type" content="website"><meta property="og:image" content="/static/og.png?v=6">`
      + '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Mona+Sans:wdth,wght@75..125,400..900&family=Geist+Mono:wght@400;500;600;700&family=Instrument+Serif:ital@1&display=swap">'
      + `<script>window.__LP=/*__LP_DATA__*/null;(function(){var t=(window.__LP&&window.__LP.theme)||null;try{t=fsCookieGet('fs_theme')||localStorage.getItem('fs_theme')||t}catch(e){}if(!t)t='dark';document.documentElement.dataset.theme=t})();</script>`
      + `<style>html,body{margin:0;background:#08080A}html[data-theme=light],html[data-theme=light] body{background:#F4F5F7}${css}</style>`);
    out(file, `${head}<body><div id="dc-root"></div><template id="dc-tpl">${tpl}</template>
<script src="/static/morphdom.js"></script><script src="/static/dc.js"></script><script src="/static/fschat.js"></script><script src="/static/consent.js" defer></script><script src="/static/wa.js" defer></script><script src="/static/packart.js"></script><script src="/static/sizeart.js"></script><script src="/static/cert.js"></script><script src="/static/sitebanner.js" defer></script><script src="/static/swipe.js" defer></script>
<script>
${certReg}
${blogReg}
${code}
DC.mount(Component, ${JSON.stringify(props)});
${file === 'home.html' ? '</script><script src="/static/welcome.js" defer></script><script>' : ''}
${tail}
</script></body></html>`);
  };
  page('home.html', 'FundedSky: Get Funded to Trade Perps. Keep 80% of the Profit.', 'Trade crypto perps and more on FundedSky Trade. Pass one evaluation with no time limit, then keep 80% of the profit. One-time payment, no monthly fees, payouts reviewed in 1 to 2 business days.', { page: 'home' });
  page('packs.html', 'FundedSky Packs: Open a Pack, Change Your Account', 'Free packs come with every multi-account order: checkout discounts, payout perks and collectible status cards. The odds for every pack are published.', { page: 'packs' });
  page('competitions.html', 'FundedSky Competitions: Trade for Free, Win a Funded Account', 'Free trading competitions with a practice account. See the live leaderboard, the prizes and past winners. The top traders win funded accounts.', { page: 'competitions' });
  // the blog list and the article page (server/index.js /blog routes); their titles and tags are set per page by server/seo.js
  page('blog.html', 'FundedSky Blog', 'Guides on perps evaluations, risk, trading psychology and payouts.', { page: 'blog' });
  page('post.html', 'FundedSky Blog', 'Guides on perps evaluations, risk, trading psychology and payouts.', { page: 'post' });
  page('affiliates.html', 'FundedSky Affiliates: Share FundedSky, Earn on Every Sale', 'Join the FundedSky affiliate program. Your buyers get a discount with your code, and you earn commission on every paid order, paid through Rise.', { page: 'affiliates' });
};
