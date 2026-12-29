// Builds web/dist from the design sources in web/src (trader app, reset checkout, back office)
// and web/pages (checkout and sign-in templates).
const fs = require('fs'); const path = require('path');
const SRC = path.join(__dirname, '..', 'web', 'src'); const PAGES = path.join(__dirname, '..', 'web', 'pages');
const DIST = path.join(__dirname, '..', 'web', 'dist'); const RT = path.join(__dirname, '..', 'web', 'runtime');
const rd = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');
fs.mkdirSync(path.join(DIST, 'static'), { recursive: true }); fs.mkdirSync(path.join(DIST, 'admin'), { recursive: true });
fs.copyFileSync(require.resolve('morphdom/dist/morphdom-umd.min.js'), path.join(DIST, 'static', 'morphdom.js'));
fs.copyFileSync(path.join(RT, 'dc.js'), path.join(DIST, 'static', 'dc.js'));
for (const f of fs.readdirSync(RT)) if (/\.(js|css|svg|png|ico|woff2)$/.test(f) && f !== 'dc.js') fs.copyFileSync(path.join(RT, f), path.join(DIST, 'static', f));
// the email images (web/runtime/mail, served from /static/mail/): the hero objects of the current design in h/ (tools/mail/hart.py);
// the J design's fields and cuts in j/, the E design's icons in e/ and the old header images, which emails already sent still load.
// Each folder one level deep, .jpg and .png only.
for (const sub of ['', 'e', 'j', 'h']) { const src = path.join(RT, 'mail', sub); const dst = path.join(DIST, 'static', 'mail', sub); if (!fs.existsSync(src)) continue;
  fs.mkdirSync(dst, { recursive: true }); for (const f of fs.readdirSync(src)) if (/\.(jpg|png)$/.test(f)) fs.copyFileSync(path.join(src, f), path.join(dst, f)); }
// the home page's product screenshots (web/runtime/lp, a dark and a light version of each)
fs.mkdirSync(path.join(DIST, 'static', 'lp2'), { recursive: true }); for (const f of fs.readdirSync(path.join(RT, 'lp2'))) if (/\.(webp|mp4)$/.test(f)) fs.copyFileSync(path.join(RT, 'lp2', f), path.join(DIST, 'static', 'lp2', f));
fs.mkdirSync(path.join(DIST, 'static', 'lp'), { recursive: true }); for (const f of fs.readdirSync(path.join(RT, 'lp'))) if (/\.webp$/.test(f)) fs.copyFileSync(path.join(RT, 'lp', f), path.join(DIST, 'static', 'lp', f));
const FONT = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Mona+Sans:wdth,wght@100..125,400..700&family=Geist+Mono:wght@400;500&display=swap"><style>@font-face{font-family:"Flag Emoji";src:url(/static/flags.woff2) format("woff2");unicode-range:U+1F1E6-1F1FF,U+1F3F4,U+E0062-E007F;font-display:swap}#dial,#pdial,#dial option,#pdial option{font-family:"Flag Emoji","Mona Sans",system-ui,sans-serif!important}</style>';
// Flag Emoji font: Twemoji Country Flags (country-flag-emoji-polyfill, MIT); flag art from Twemoji, CC-BY 4.0. Windows has no flag emoji of its own.
// the trade host's own tab and app icons (SkyX Glass X, tools/brand/skyxmark.py); 16 and 32 are drawn simpler and heavier
const X_ICONS = [192, 48, 32, 16].map((n) => '<link rel="icon" type="image/png" sizes="' + n + 'x' + n + '" href="/static/x-' + (n === 192 ? 'icon-' : 'favicon-') + n + '.png?v=3">').join('') + '<link rel="apple-touch-icon" href="/static/x-apple-touch-icon.png?v=3">';
const FS_ICONS = /<link rel="icon"[^>]*>(<link rel="icon"[^>]*>)*/;
const HEAD = (title, extra = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>${title}</title><link rel="icon" type="image/png" sizes="192x192" href="/static/icon-192.png?v=4"><link rel="icon" type="image/png" sizes="16x16" href="/static/favicon-16.png?v=4"><link rel="icon" type="image/png" sizes="32x32" href="/static/favicon-32.png?v=4"><meta name="theme-color" content="#08080A" media="(prefers-color-scheme: dark)"><meta name="theme-color" content="#F4F5F7" media="(prefers-color-scheme: light)"><script>/* cookies the browser sets (theme, closed offer) are shared by every fundedsky.com subdomain */window.fsCookieGet=function(k){var m=document.cookie.match(new RegExp('(?:^|; )'+k+'=([^;]*)'));return m?decodeURIComponent(m[1]):null};window.fsCookie=function(k,v,a){var h=location.hostname,b=h.replace(/^(app|checkout|admin|trade|www)\./,''),d=b.indexOf('.')>0&&!/(\.railway\.app|localhost)$/.test(b)&&!/^[\d.]+$/.test(b)?'; Domain=.'+b:'';try{if(d)document.cookie=k+'=; Path=/; Max-Age=0';document.cookie=k+'='+encodeURIComponent(v)+'; Path=/; Max-Age='+(a==null?31536000:a)+'; SameSite=Lax'+d+(location.protocol==='https:'?'; Secure':'')}catch(e){}};(function(){try{if((document.cookie.match(/(?:^|; )fs_theme=/g)||[]).length>1)document.cookie='fs_theme=; Path=/; Max-Age=0'}catch(e){}})();</script>${FONT}${extra}</head>`;
// The certificate design (web/runtime/cert.js, also required by the server for /cert/:id) is copied to /static/cert.js above with the
// other runtime files and loaded by the trader app and the Back Office Rewards board. Its name is set in a serif italic and its
// headline in weights up to 800, so pages that draw certificates load these on top of the site fonts.
const CERT_FONT = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Mona+Sans:wdth,wght@100..125,400..800&family=Instrument+Serif:ital@1&display=swap">';
// The account-size badges (web/runtime/sizeart.js, /static/sizeart.js) are drawn in the browser as inline SVG: the trader app, the checkout
// pages that use <dc-import name="SizeBadge"> and the back office load it.
// Files under /static are cached by browsers for an hour, so every page asks for them with this build's stamp and a new deploy shows at once
const STAMP = Date.now().toString(36);
const out = (f, s) => { if (/\.html$/.test(f)) s = s.replace(/((?:src|href)="\/static\/[\w./-]+\.(?:js|css))"/g, `$1?v=${STAMP}"`); fs.writeFileSync(path.join(DIST, f), s); console.log('built', f, Math.round(s.length / 1024) + 'KB'); };

// ---------- trader app (one page, routes by path) ----------
{
  const css = ['tr.css', 'viz.css', 'tr_panel.css', 'tr_shell.css', 'tr_fix.css', 'tr_light.css', 'tr_packs.css', 'tr_art.css', 'tr_cert.css', 'tr_edu.css', 'tr_analytics.css'].map(rd).join('\n') + (fs.existsSync(path.join(SRC, 'tr_live.css')) ? rd('tr_live.css') : '');
  const js = ['viz.js', 'tr_data.js', 'tr_app.js', 'tr_art.js', 'tr_viz.js', 'tr_pages1.js', 'tr_analytics.js', 'tr_edu.js', 'tr_pages2.js', 'tr_pages4.js', 'tr_pages5.js', 'tr_pages6.js', 'tr_pages3.js'].map(rd).join('\n');
  const html = `${HEAD('FundedSky', `<style>html,body{margin:0;background:#08080A}html[data-theme=light],html[data-theme=light] body{background:#F6F5F3}${css}
.fsload{position:fixed;inset:0;display:grid;place-items:center;font:500 14px 'Mona Sans',system-ui;color:#9C9693}html[data-theme=light] .fsload{color:#5E636C}</style>${CERT_FONT}
<script>(function(){var t='dark';try{t=fsCookieGet('fs_theme')||localStorage.getItem('fs_theme')||'dark'}catch(e){}document.documentElement.dataset.theme=t;try{if(localStorage.getItem('fs_sb')==='c')document.documentElement.dataset.sb='c'}catch(e){}})();</script>`)}
<body><div class="fsbo" id="fsbo"></div><div class="fsload" id="fsload">Loading your dashboard…</div>
<script src="/static/fschat.js"></script><script src="/static/pay.js"></script><script src="/static/swipe.js" defer></script><script src="/static/morphdom.js"></script><script src="/static/packart.js"></script><script src="/static/cert.js"></script><script src="/static/sizeart.js"></script><script src="/static/share.js"></script><script src="/static/wa.js" defer></script>
<script>
(function () {
  var t = 'dark'; try { t = fsCookieGet('fs_theme') || localStorage.getItem('fs_theme') || 'dark'; } catch (e) {}
  document.documentElement.dataset.theme = t; fsCookie('fs_theme', t);
})();
function startTrader(root) {
${js}
}
(function () {
  var MOB = 860; // the same width the CSS switches to the phone layout at (tr_*.css max-width:860px)
  function pageOf() { var p = location.pathname.replace(/^\\/(app\\/?)?/, '').split('/')[0]; return p || 'accounts'; } // /app/journal, or /journal on app.fundedsky.com
  async function load() {
    var r = await fetch('/api/trader/boot', { credentials: 'same-origin' });
    if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search); return null; }
    if (!r.ok) throw new Error('boot ' + r.status);
    return r.json();
  }
  var mobileNow = null;
  function mount(keep) {
    var old = document.getElementById('fsbo'); var root = old.cloneNode(false); old.replaceWith(root);
    var p = pageOf(); var hasAcc = window.__FS.ACC.length || window.__FS.HIST.length;
    if (p === 'accounts' && !hasAcc) { root.dataset.page = 'empty'; root.dataset.newt = '1'; } else { root.dataset.page = p; delete root.dataset.newt; }
    mobileNow = innerWidth <= MOB; root.dataset.mobile = mobileNow ? '1' : '0';
    var th = document.documentElement.dataset.theme; root.dataset.theme = th; root.className = 'fsbo' + (th === 'light' ? ' light' : '');
    window.__FS_KEEP = keep || {};
    startTrader(root);
    var l = document.getElementById('fsload'); if (l) l.remove();
  }
  // a refresh after saving keeps the reader where they were on the page
  window.__FSrefresh = async function (keep) { var d = await load(); if (!d) return; var y = window.scrollY, pg = pageOf(); window.__FS = d; mount(keep); if (pageOf() === pg && y > 0) { window.scrollTo(0, y); requestAnimationFrame(function () { window.scrollTo(0, y); }); } };
  load().then(function (d) { if (!d) return; window.__FS = d; mount({}); FSPAY.boot({ email: d.ME.email, first: d.ME.first, last: d.ME.lastFull }); }).catch(function (e) { console.error(e); var l = document.getElementById('fsload'); if (l) l.innerHTML = 'Could not load your dashboard. <a href="" style="color:#7CC4FF">Try again</a>'; });
  var rt; addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(function () { if (window.__FS && (innerWidth <= MOB) !== mobileNow) mount(window.__FS_LAST_KEEP ? window.__FS_LAST_KEEP() : {}); }, 200); });
  // live data: refresh balances every 60 seconds while the tab is visible
  setInterval(function () { if (document.visibilityState === 'visible' && !document.querySelector('.drw, .pal, input:focus, textarea:focus')) window.__FSrefresh(window.__FS_LAST_KEEP && window.__FS_LAST_KEEP()); }, 60000);
})();
</script></body></html>`;
  out('app.html', html);
}

// ---------- SkyX (trade.<base>, web/trade) ----------
// One page for both themes (html[data-theme], from the fs_theme cookie like every other page). The chart library is TradingView
// Lightweight Charts, vendored unchanged in web/vendor/lightweight-charts (Apache-2.0): served as /static/lwc.js, with its NOTICE
// and LICENSE as /static/lwc-LICENSE.txt. The page's own CSP is set by the server (index.js TRADE_CSP).
{
  const TR = path.join(__dirname, '..', 'web', 'trade'); const VEN = path.join(__dirname, '..', 'web', 'vendor', 'lightweight-charts');
  fs.copyFileSync(path.join(VEN, 'lightweight-charts.standalone.production.js'), path.join(DIST, 'static', 'lwc.js'));
  fs.writeFileSync(path.join(DIST, 'static', 'lwc-LICENSE.txt'), fs.readFileSync(path.join(VEN, 'NOTICE'), 'utf8') + '\n\n' + fs.readFileSync(path.join(VEN, 'LICENSE'), 'utf8'));
  fs.copyFileSync(path.join(TR, 'trade.js'), path.join(DIST, 'static', 'trade.js')); fs.copyFileSync(path.join(TR, 'trade.css'), path.join(DIST, 'static', 'trade.css'));
  const theme = `<script>(function(){var t='dark';try{t=fsCookieGet('fs_theme')||localStorage.getItem('fs_theme')||'dark'}catch(e){}if(t!=='light')t='dark';document.documentElement.dataset.theme=t})();</script>`;
  out('trade.html', `${HEAD('SkyX', `${theme}<link rel="stylesheet" href="/static/trade.css"><style>html,body{background:#08080A}html[data-theme=light],html[data-theme=light] body{background:#F4F5F7}</style>`).replace(FS_ICONS, X_ICONS)}
<body><div id="trade"><noscript><p style="padding:24px;color:#9C9693;font:15px system-ui">SkyX needs JavaScript. Turn it on and reload the page.</p></noscript></div>
<script src="/static/lwc.js"></script><script src="/static/trade.js"></script></body></html>`);  // Coming Soon: what trade.<base> shows while the platform is off (production until TRADE_ON=1). __HOME__, __APP__ and
  // __CHECKOUT__ are filled in by the server with this site's own addresses.
  const SOON_CSS = `:root{--bg:#08080A;--p1:#111113;--ln:#26262A;--tx:#F4F2F1;--t2:#D4CFCD;--mu:#9C9693;--sky:#7CC4FF;--skytx:#7CC4FF;--pri:#F4F2F1;--prit:#08080A}html[data-theme=light]{--bg:#F4F5F7;--p1:#FFFFFF;--ln:#E1E4E9;--tx:#101216;--t2:#2B2E34;--mu:#5E636C;--sky:#1C84DE;--skytx:#1565AD;--pri:#101216;--prit:#FFFFFF}*{box-sizing:border-box}html,body{margin:0;min-height:100%;background:var(--bg);color:var(--tx);font:15px/1.55 "Mona Sans",system-ui,sans-serif}
.w{min-height:100vh;display:flex;flex-direction:column}.hd{display:flex;align-items:center;height:64px;padding:0 24px;border-bottom:1px solid var(--ln)}.logo{display:inline-flex;align-items:center;gap:14px;font-size:22px;font-weight:700;letter-spacing:-.045em;color:var(--tx);text-decoration:none}.logo .skx{width:32px;height:32px;border-radius:24%}.logo i{width:1px;height:20px;background:var(--ln)}.logo small{font-size:13px;font-weight:500;letter-spacing:-.01em;color:var(--mu)}
main{flex:1;display:grid;place-items:center;padding:48px 24px}.c{max-width:560px;text-align:center}.eb{font-size:13px;font-weight:500;color:var(--skytx);margin:0 0 12px}h1{margin:0 0 16px;font-size:44px;font-weight:600;letter-spacing:-.035em;line-height:1.04}h1 span{color:var(--sky)}p{margin:0 auto 28px;color:var(--t2);max-width:460px}.a{display:flex;gap:12px;justify-content:center;flex-wrap:wrap}.b{display:inline-flex;align-items:center;justify-content:center;height:48px;padding:0 22px;border-radius:6px;border:1px solid var(--ln);color:var(--tx);text-decoration:none;font-weight:600}.b.p{background:var(--pri);color:var(--prit);border-color:var(--pri)}.b:hover{opacity:.9}.b:focus-visible,.logo:focus-visible{outline:2px solid var(--sky);outline-offset:2px}
@media (max-width:767px){.logo .skx{width:22px;height:22px;border-radius:0}}
@media (max-width:600px){h1{font-size:34px}.a{flex-direction:column}.b{width:100%}}@media (prefers-reduced-motion:reduce){*{transition:none!important}}`;
  out('trade-soon.html', `${HEAD('SkyX Is Coming Soon', `${theme}<style>${SOON_CSS}</style>`).replace(FS_ICONS, X_ICONS)}
<body><div class="w"><header class="hd"><a class="logo" href="__HOME__" aria-label="SkyX by FundedSky, FundedSky home"><img class="skx" src="/static/x-word-48.png?v=2" srcset="/static/x-word-48.png?v=2 1x, /static/x-word-72.png?v=2 2x, /static/x-word-96.png?v=2 3x" alt=""><i></i><small>by FundedSky</small></a></header>
<main><div class="c"><p class="eb">SkyX</p><h1>Our Trading Platform Is <span>Coming Soon</span></h1><p>Live charts, an order book and a free practice account, all on FundedSky. It is not open yet. In the meantime, your dashboard and accounts work as usual.</p>
<div class="a"><a class="b p" href="__APP__">Go to Your Dashboard</a><a class="b" href="__CHECKOUT__">Get an Account</a></div></div></main></div></body></html>`);
}

// ---------- light versions for the checkout flow ----------
const { lighten } = require('./lighten');
const { SELECT_CSS } = require('./select-css');
// The checkout comes in a light and a dark file; the server picks one from the fs_theme cookie. If the file on screen is not the
// theme the visitor chose (an older copy from the browser's cache, or no cookie yet), save the choice and reload once.
const THEME_JS = (want) => `<script>(function(){var c=fsCookieGet('fs_theme'),t='dark';try{t=c||localStorage.getItem('fs_theme')||'dark'}catch(e){}document.documentElement.dataset.theme='${want}';if(c!==t)fsCookie('fs_theme',t);var k='fs_th_r';try{if(t!=='${want}'){if(!sessionStorage.getItem(k)){sessionStorage.setItem(k,'1');location.reload();}}else sessionStorage.removeItem(k)}catch(e){}})();</script>`;
// ---------- reset checkout ----------
{
  const css = rd('rs.css'); const js = rd('tr_data.js') + rd('rs_app.js');
  const RESET = (th) => `${HEAD('FundedSky: Reset Your Account', THEME_JS(th) + `<style>html,body{margin:0;background:#08080A}${css}${SELECT_CSS(th === 'light' ? '5E636C' : '9C9693')}</style>`)}<body><div class="rs" id="rsroot" data-mobile="0"></div><div id="fsload" style="position:fixed;inset:0;display:grid;place-items:center;font:500 14px system-ui;color:#9C9693">Loading…</div>
<script src="/static/morphdom.js"></script><script src="/static/pay.js"></script><script src="/static/wa.js" defer></script>
<script>
function startReset(root) {
${js}
}
(async function () {
  try {
    var r = await fetch('/api/trader/boot', { credentials: 'same-origin' });
    if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search); return; }
    if (!r.ok) throw new Error('boot ' + r.status);
    window.__FS = await r.json(); var root = document.getElementById('rsroot'); root.dataset.mobile = innerWidth <= 760 ? '1' : '0';
    document.getElementById('fsload').remove(); startReset(root);
  } catch (e) { console.error(e); var l = document.getElementById('fsload'); if (l) l.innerHTML = '<div role="alert" style="text-align:center">We could not load your account. <a href="" style="color:#7CC4FF">Try Again</a></div>'; }
})();
</script></body></html>`;
  out('reset.html', RESET('dark')); out('reset-light.html', lighten(RESET('light')));
}

// ---------- design-template pages (checkout and sign-in) ----------
// The reset-password and verify-email links carry a one-time token or code. LINK_JS, the first script on those pages, takes it out of
// the address bar (history.replaceState) and keeps it in window.__FSQ (DC.qs reads it) and in this tab's sessionStorage, so a reload
// or the log-in detour of Verify Email still has it. The page calls DC.linkDone() once the link is used or found bad, which clears both. Those pages also load no chat (fschat.js) or analytics (pay.js: PostHog), so
// no third party can see the link.
const LINKP = { 'ResetPassword.dc.html': 1, 'VerifyEmail.dc.html': 1 };
const LINK_JS = `<script>(function(){try{var u=new URL(location.href),p=u.searchParams,s={},n=0,K='fs_link:'+u.pathname;['token','code'].forEach(function(k){if(p.has(k)){s[k]=p.get(k);p.delete(k);n++}});if(n){var q=p.toString();history.replaceState(history.state,'',u.pathname+(q?'?'+q:'')+u.hash);try{sessionStorage.setItem(K,JSON.stringify(s))}catch(e){}}else{try{s=JSON.parse(sessionStorage.getItem(K)||'{}')||{}}catch(e){s={}}}window.__FSQ=s}catch(e){}})();</script>`;
const DCP = { 'Main.dc.html': 'checkout.html', 'Payment.dc.html': 'payment.html', 'PaymentLoggedIn.dc.html': 'payment-member.html', 'Confirmed.dc.html': 'confirmed.html', 'Credits.dc.html': 'credits.html', 'AdminPacks.dc.html': 'admin/packs.html', 'Login.dc.html': 'login.html', 'SignUp.dc.html': 'signup.html', 'ForgotPassword.dc.html': 'forgot.html', 'ResetPassword.dc.html': 'reset-password.html', 'VerifyEmail.dc.html': 'verify.html', 'FinishSignup.dc.html': 'finish-signup.html' };
// Checkout pages also get a light version that matches the trader's dashboard theme (chosen by the fs_theme cookie on the server).
const LIGHTP = { 'Credits.dc.html': 1, 'Main.dc.html': 1, 'Payment.dc.html': 1, 'PaymentLoggedIn.dc.html': 1, 'Confirmed.dc.html': 1, 'Login.dc.html': 1, 'SignUp.dc.html': 1, 'ForgotPassword.dc.html': 1, 'ResetPassword.dc.html': 1, 'VerifyEmail.dc.html': 1, 'FinishSignup.dc.html': 1 };
// The sign-in pages, with the showcase slide each one opens on
const AUTHP = { 'Login.dc.html': { start: 0 }, 'SignUp.dc.html': { start: 1, wide: true }, 'ForgotPassword.dc.html': { start: 2 }, 'ResetPassword.dc.html': { start: 3 }, 'VerifyEmail.dc.html': { start: 1 } , 'FinishSignup.dc.html': { start: 1 } };
// Back office Packs board (its page source is generated): the description under a name may wrap, so wide tables such as Cards show every column at 1440.
const ADMIN_PACKS_CSS = '.ap .card>table td:first-child .hint{white-space:normal;min-width:220px;max-width:340px}';
for (const [src0, dst0] of Object.entries(DCP).concat(Object.keys(LIGHTP).map((k) => [k + ':light', DCP[k].replace('.html', '-light.html')]))) {
  const lightV = src0.endsWith(':light'); const src = src0.replace(':light', ''); const dst = dst0;
  const s0 = fs.readFileSync(path.join(PAGES, src), 'utf8'); const s = lightV ? lighten(s0) : s0;
  const title = (s.match(/<title>([^<]*)<\/title>/) || [])[1] || 'FundedSky';
  const body = s.slice(s.indexOf('<x-dc>') + 6, s.indexOf('</x-dc>'));
  const helm = (body.match(/<helmet>([\s\S]*?)<\/helmet>/) || [])[1] || '';
  const tpl = body.replace(/<helmet>[\s\S]*?<\/helmet>/, '');
  const jsStart = s.indexOf('class Component'); const js = s.slice(jsStart, s.indexOf('</script>', jsStart));
  const helmNoFont = helm.replace(/<link[^>]+fonts\.googleapis[^>]+>/g, '');
  // Log In, Sign Up and the account screens: the form on one side, the sliding showcase (web/runtime/authart.js) on the other.
  // The showcase lives outside dc-root so the form's re-renders never touch it; on phones the page CSS hides it.
  const auth = AUTHP[src]; const root = auth ? `<div class="fs-auth${auth.wide ? ' wide' : ''}"><div id="dc-root"></div><aside id="fsart" data-start="${auth.start}" aria-hidden="true"></aside></div>` : '<div id="dc-root"></div>';
  out(dst, `${HEAD(title.replace(/^FundedSky( mobile)?( checkout)?:\s*/i, 'FundedSky: '), (LINKP[src] ? LINK_JS : '') + (LIGHTP[src] ? THEME_JS(lightV ? 'light' : 'dark') : '') + helmNoFont + `<style>${SELECT_CSS(lightV ? '5E636C' : '9C9693')}${src === 'AdminPacks.dc.html' ? ADMIN_PACKS_CSS : ''}</style>`)}<body>${root}${src.startsWith('Admin') ? `<script type="text/x-dc-tpl" id="dc-tpl">${tpl}</script>` : `<template id="dc-tpl">${tpl}</template>`}
<script src="/static/morphdom.js"></script><script src="/static/dc.js"></script>${src.startsWith('Admin') ? '' : '<script src="/static/site.js"></script>' + (LINKP[src] ? '' : '<script src="/static/fschat.js"></script><script src="/static/pay.js"></script>') + '<script src="/static/consent.js" defer></script><script src="/static/wa.js" defer></script>'}${['Main.dc.html'].includes(src) ? '<script src="/static/swipe.js" defer></script>' : ''}${['Main.dc.html', 'Payment.dc.html', 'PaymentLoggedIn.dc.html'].includes(src) ? '<script src="/static/promobar.js"></script>' : ''}${/dc-import/.test(tpl) ? '<script src="/static/packart.js"></script>' : ''}${/name="SizeBadge"/.test(tpl) ? '<script src="/static/sizeart.js"></script>' : ''}${auth ? '<script src="/static/packart.js"></script><script src="/static/sizeart.js"></script><script src="/static/cert.js"></script><script src="/static/authart.js" defer></script>' : ''}
<script>
${js}
DC.mount(Component, { mobileLinks: false });
</script></body></html>`);
}

// ---------- home page (the landing page at /) ----------
// the new design (web/landing2/HeroT.dc.html): the home page and the Packs page. The older section build (web/landing) is kept in
// scripts/build-landing.js for reference and is not built.
require('./build-landing2')({ HEAD, out });

// ---------- policy pages ---------- (the server renders these with the theme; these files are the dark fallback)
{ const PO = require('../server/policy'); for (const slug of Object.keys(PO.POL)) { const p = PO.builtIn(slug, 'support@fundedsky.com'); out(slug + '.html', PO.page(p)); } }

// ---------- 404 ----------
// one file for both themes and every host (scripts/build-404.js): the home page's header and footer around a not-found hero
require('./build-404')({ HEAD, out });

// ---------- back office ----------
if (fs.existsSync(path.join(__dirname, 'build-admin.js'))) require('./build-admin.js')({ SRC, DIST, HEAD, out, rd });

// ---------- Trade 2, live (web/trade2 from src/main-live.js) ----------
// web/dist/trade2.html and static/trade2.{js,css}. A separate process, so its exit code stops the build (a mock in the bundle).
require('child_process').execFileSync(process.execPath, [path.join(__dirname, 'build-trade2.js'), '--live'], { stdio: 'inherit' });
