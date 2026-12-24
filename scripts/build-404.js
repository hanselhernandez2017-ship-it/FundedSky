// Builds the 404 page (web/dist/404.html): the home page's own header, footer and styles (web/landing2/HeroT.dc.html, the same file
// build-landing2.js uses) around a "page not found" hero (web/landing2/notfound.css). One static file serves every host (fundedsky.,
// app., checkout., admin.), so every link is absolute; on the local copy a small script points them at the local hosts.
// The menu cannot know whether the visitor is signed in (the session cookie is not readable by the page), so it shows "Dashboard".
const fs = require('fs'); const path = require('path');

module.exports = function build404({ HEAD, out }) {
  const root = path.join(__dirname, '..', 'web', 'landing2');
  const src = fs.readFileSync(path.join(root, 'HeroT.dc.html'), 'utf8');
  const helm = src.slice(src.indexOf('<helmet>') + 8, src.indexOf('</helmet>'));
  const css = (helm.match(/<style>([\s\S]*?)<\/style>/g) || []).map((x) => x.replace(/^<style>|<\/style>$/g, '')).join('\n');
  const nfCss = fs.readFileSync(path.join(root, 'notfound.css'), 'utf8');
  const SITE = 'https://fundedsky.com'; const APP = 'https://app.fundedsky.com/'; const HELP = 'https://help.fundedsky.com/en/'; const MAIL = 'mailto:support@fundedsky.com';
  const absol = (h) => h.replace(/href="#top"/g, `href="${SITE}/"`).replace(/href="\/(?!\/)([^"]*)"/g, (m, p) => `href="${SITE}/${p}"`);
  // the footer comes straight from the home page's template; the few {{ values }} it uses are filled in here
  const a = src.indexOf('<footer class="ft2">'); let ftr = src.slice(a, src.indexOf('</footer>', a) + 9);
  ftr = ftr.replace(/ · \{\{ photoCredit \}\}/, '').replace(/<\/?sc-if[^>]*>/g, '')
    .replace(/ onClick="\{\{ u\.chat \}\}"/g, '').replace(/ onClick="\{\{ u\.cookies \}\}"/g, ' data-fs-cookies')
    .replace(/\{\{ u\.home \}\}/g, `${SITE}/`).replace(/\{\{ u\.plans \}\}/g, `${SITE}/#plans`)
    .replace(/\{\{ u\.(packs|competitions|affiliates|blog) \}\}/g, `${SITE}/$1`)
    .replace(/\{\{ lv\.split \}\}/g, '80').replace(/\{\{ lv\.ftAddon \}\}/g, ' (90% with the add-on)').replace(/\{\{ co\.name \}\}/g, 'Funded Sky LLC').replace(/\{\{ co\.year \}\}/g, String(new Date().getFullYear()))
    .replace(' target="_blank" rel="noopener"', '').replace('href="#top">Back to Top', 'href="#nf-top">Back to Top');
  ftr = absol(ftr);
  if (/\{\{|<sc-/.test(ftr)) throw new Error('404 footer: the home page footer changed, update scripts/build-404.js');
  const NAV = [['Home', `${SITE}/`], ['How It Works', `${SITE}/#how`], ['Pricing', `${SITE}/#plans`], ['Packs', `${SITE}/packs`], ['Competitions', `${SITE}/competitions`], ['Affiliates', `${SITE}/affiliates`], ['Blog', `${SITE}/blog`], ['FAQ', `${SITE}/#faq`]];
  const SUN = '<svg class="thm-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"></path></svg>';
  const MOON = '<svg class="thm-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"></path></svg>';
  const hdr = `<section class="x-hero x-hero-bar no-promo" aria-label="Site header">
<header class="hd"><div class="hd-in">
<a class="logo" href="${SITE}/"><b>fundedsky</b><i>perps</i></a>
<nav class="nav" aria-label="Main">${NAV.map(([l, h]) => `<a class="nav-a" href="${h}" aria-current="false">${l}</a>`).join('')}</nav>
<div class="hd-r">
<button type="button" class="thm" role="switch" aria-checked="false" aria-label="Light mode" title="Switch to light mode"><span class="nf-sun">${SUN}</span><span class="nf-moon">${MOON}</span></button>
<a class="login" href="${APP}">Dashboard</a>
<a class="btn pri getf" href="${SITE}/#plans">Get Funded</a>
<button type="button" class="menu-btn" aria-label="Open menu" aria-expanded="false" aria-controls="x-hero-panel"><span class="mb-l" aria-hidden="true"></span><span class="mb-l" aria-hidden="true"></span></button>
</div></div></header>
<nav class="panel" id="x-hero-panel" aria-label="Menu" hidden><div class="pn-list">${NAV.map(([l, h]) => `<a class="pn-a" href="${h}">${l}</a>`).join('')}<a class="pn-a" href="${APP}">Dashboard</a></div><a class="btn pri pn-cta" href="${SITE}/#plans"><span class="bl">Get Funded</span></a></nav>
</section>`;
  const ARROW = '<svg class="nf-ar" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const ic = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const CARDS = [
    [ic('<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/>'), 'Pricing', 'Compare plans and account sizes.', `${SITE}/#plans`],
    [ic('<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>'), 'Your Dashboard', 'Accounts, payouts and billing.', APP],
    [ic('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.2a2.6 2.6 0 0 1 5 .9c0 1.7-2.5 2.4-2.5 4"/><path d="M12 17.2h.01"/>'), 'Help Center', 'Answers on rules, payouts and setup.', HELP],
    [ic('<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5"/>'), 'Blog', 'Guides on evaluations and risk.', `${SITE}/blog`],
  ];
  const main = `<section class="nf nfA" aria-labelledby="nf-h"><div class="nfA-bg" aria-hidden="true"></div><div class="ht-wrap">
<div class="nfA-hero">
<div class="nfA-num" aria-hidden="true">404</div>
<span class="ht-pill">Page Not Found</span>
<h1 class="ht-h" id="nf-h">This Page <em>Doesn't Exist.</em></h1>
<p class="nf-lead">There's nothing at <code class="nf-path" data-nf-path>this address</code>. The link may be old, or the address may have a typo.</p>
<div class="nf-ctas"><a class="btn pri glow" href="${SITE}/">Back to Home</a><a class="btn" href="${MAIL}">Contact Support</a></div>
</div>
<nav class="nfA-cards" aria-label="Popular destinations">
${CARDS.map(([i, t, d, u]) => `<a class="nfA-c" href="${u}"><span class="nf-ic">${i}</span><b>${t}</b><small>${d}</small>${ARROW}</a>`).join('')}
</nav></div></section>`;
  const js = `(function(){
var lp=document.querySelector('.lp'),root=document.documentElement;
/* theme: the same order as every other page (cookie, then this browser's saved choice, then dark) */
var t='dark';try{t=fsCookieGet('fs_theme')||localStorage.getItem('fs_theme')||'dark'}catch(e){}if(t!=='light')t='dark';
var b=document.querySelector('.thm');
function sync(){var l=t==='light';lp.classList.toggle('light',l);root.dataset.theme=l?'light':'dark';b.setAttribute('aria-checked',l?'true':'false');b.title=l?'Switch to dark mode':'Switch to light mode'}
sync();
b.addEventListener('click',function(){t=t==='light'?'dark':'light';sync();try{localStorage.setItem('fs_theme',t)}catch(e){}if(window.fsCookie)fsCookie('fs_theme',t)});
/* on the local copy (fundedsky.localhost) the links stay on the local hosts and port */
var h=location.hostname,base=h.replace(/^(app|checkout|admin|trade|www)\\./,'');
if(/(^|\\.)localhost$/.test(base)){var pt=location.port?':'+location.port:'';document.querySelectorAll('a[href^="https://fundedsky.com"],a[href^="https://app.fundedsky.com"]').forEach(function(a){a.setAttribute('href',a.getAttribute('href').replace(/^https:\\/\\/(app\\.)?fundedsky\\.com/,function(m,p){return location.protocol+'//'+(p||'')+base+pt}))})}
/* the address that was not found: text only, never markup, cut at 80 characters */
var p=location.host+location.pathname;if(p.length>80)p=p.slice(0,79)+'\\u2026';
document.querySelectorAll('[data-nf-path]').forEach(function(e){e.textContent=p});
/* phone menu */
var mb=document.querySelector('.menu-btn'),pn=document.getElementById('x-hero-panel'),bar=document.querySelector('.x-hero-bar');
function menu(o){pn.hidden=!o;bar.classList.toggle('menu-on',o);mb.classList.toggle('is-open',o);mb.setAttribute('aria-expanded',o?'true':'false');mb.setAttribute('aria-label',o?'Close menu':'Open menu');root.style.overflow=o?'hidden':''}
mb.addEventListener('click',function(){menu(pn.hidden)});
document.addEventListener('keydown',function(e){if(e.key==='Escape'&&!pn.hidden){menu(false);mb.focus()}});
document.addEventListener('click',function(e){if(pn.hidden)return;if(e.target.closest&&e.target.closest('#x-hero-panel a'))menu(false);else if(!e.target.closest('#x-hero-panel,.menu-btn,header')){e.preventDefault();e.stopPropagation();menu(false)}},true);
matchMedia('(min-width:761px)').addEventListener('change',function(m){if(m.matches&&!pn.hidden)menu(false)});
})();`;
  const head = HEAD('FundedSky: Page Not Found', '<meta name="robots" content="noindex"><meta name="fs-wa" content="off">'
    + '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Mona+Sans:wdth,wght@75..125,400..900&family=Geist+Mono:wght@400;500;600;700&display=swap">'
    + `<script>(function(){var t=null;try{t=fsCookieGet('fs_theme')||localStorage.getItem('fs_theme')}catch(e){}document.documentElement.dataset.theme=t==='light'?'light':'dark'})();</script>`
    + `<style>html,body{margin:0;background:#08080A}html[data-theme=light],html[data-theme=light] body{background:#F4F5F7}${css}\n${nfCss}</style>`);
  out('404.html', `${head}<body><div class="lp" id="nf-top"><a class="sk-link" href="#main">Skip to Content</a>
${hdr}
<main id="main">${main}</main>
${ftr}
</div>
<script src="/static/consent.js" defer></script>
<script>${js}</script></body></html>`);
};
