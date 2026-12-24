/* Cookie choice banner for the public site, checkout and sign-in pages (not the dashboard). Served as /static/consent.js.
   The choice lives in the cookie fs_consent on the parent domain for 6 months: a1 = analytics allowed, a0 = essential only.
   Analytics (PostHog) loads only after a1. Global Privacy Control always forces analytics off.
   window.FSCONSENT: get() -> 'a1' | 'a0' | '', analytics() -> bool, open() reopens the settings, onAnalytics(fn) runs fn once analytics is allowed. */
(function () {
  if (window.FSCONSENT) return;
  var K = 'fs_consent', AGE = 15552000;
  var gpc = function () { return navigator.globalPrivacyControl === true; };
  var read = function () { var m = document.cookie.match(new RegExp('(?:^|; )' + K + '=([^;]*)')); return m && /^a[01]$/.test(m[1]) ? m[1] : ''; };
  var write = function (v) {
    try {
      var h = location.hostname, b = h.replace(/^(app|checkout|admin|trade|www)\./, ''), d = b.indexOf('.') > 0 && !/(\.railway\.app)$/.test(b) && !/^[\d.]+$/.test(b) ? '; Domain=.' + b : '';
      if (d) document.cookie = K + '=; Path=/; Max-Age=0';
      document.cookie = K + '=' + v + '; Path=/; Max-Age=' + AGE + '; SameSite=Lax' + d + (location.protocol === 'https:' ? '; Secure' : '');
    } catch (e) { /* cookies off */ }
  };
  var okA = function () { return !gpc() && read() === 'a1'; };
  var waiting = [];
  var fire = function () { if (!okA()) return; var w = waiting; waiting = []; w.forEach(function (f) { try { f(); } catch (e) { /* one listener failing must not stop the rest */ } }); };
  var CSS = '.fsck{--bg:#101114;--ln:#26272C;--tx:#F4F2F1;--mu:#9C9693;--sky:#7CC4FF;--btn:#fff;--btx:#111113;position:fixed;left:0;right:0;bottom:0;z-index:1900;width:100%;box-sizing:border-box;padding:18px 0;border-radius:0;border-width:1px 0 0;border-style:solid;border-color:var(--ln);background:var(--bg);color:var(--tx);font:14px/1.5 "Mona Sans",system-ui,sans-serif;box-shadow:0 -16px 48px -20px rgba(0,0,0,.6);animation:fsckUp .25s ease-out}'
    + 'html.lt .fsck,html[data-theme=light] .fsck{--bg:#fff;--ln:#E1E4E9;--tx:#101216;--mu:#5E636C;--sky:#1C84DE;--btn:#101216;--btx:#fff;box-shadow:0 -16px 48px -24px rgba(16,18,22,.3)}'
    + '.fsck *{box-sizing:border-box}.fsck h2{margin:0 0 4px;font-size:16px;line-height:1.3;font-weight:700;letter-spacing:-.01em;color:var(--tx)}.fsck p{margin:0;color:var(--mu);font-size:13.5px}.fsck a{color:var(--sky)}'
    + '.fsck-i{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:32px;align-items:center;max-width:1400px;margin:0 auto;padding:0 68px;box-sizing:border-box}.fsck-i>*{grid-column:1}.fsck-i>.fsck-r{grid-column:2;grid-row:1 / span 6;margin-top:0;align-self:center}.fsck-r{display:flex;gap:8px;margin-top:14px;flex-wrap:wrap}.fsck button{font:inherit;font-size:14px;font-weight:600;height:44px;padding:0 14px;border-radius:10px;cursor:pointer;border:1px solid var(--ln);background:none;color:var(--tx)}'
    + '.fsck button.p{background:var(--btn);color:var(--btx);border-color:var(--btn);flex:1}.fsck button.s{border:0;color:var(--mu);text-decoration:underline;text-underline-offset:3px;padding:0 6px}.fsck button:focus-visible,.fsck input:focus-visible{outline:2px solid var(--sky);outline-offset:2px}'
    /* while the banner is open the page gets that much extra room at the end, so the last lines can be scrolled clear of it; under a sticky Pay or Continue bar the room goes above the bar, where the banner sits */
    + 'html.fsck-pad body{padding-bottom:var(--fsck-pad)}html.fsck-pad.fsck-bar body{padding-bottom:0}html.fsck-pad.fsck-bar .fs-bar{margin-top:var(--fsck-pad)}'
    + '.fsck-o{display:flex;gap:12px;align-items:flex-start;margin-top:12px;padding:12px;border:1px solid var(--ln);border-radius:10px}.fsck-o b{display:block;font-size:14px;color:var(--tx)}.fsck-o span{display:block;font-size:13px;color:var(--mu)}.fsck-o input{width:20px;height:20px;margin:2px 0 0;flex:none;accent-color:var(--sky)}.fsck-o input:disabled{opacity:.6}'
    + '.fsck-g{position:absolute;left:50%;top:6px;width:36px;height:4px;margin-left:-18px;border-radius:2px;background:var(--ln);display:none}'
    + '@keyframes fsckUp{from{opacity:0;transform:translateY(14px)}}'
    + '@media (max-width:1100px){.fsck-i{padding:0 40px}}@media (max-width:720px){.fsck-i{padding:0}.fsck{border-radius:18px 18px 0 0;padding:20px 20px calc(16px + env(safe-area-inset-bottom));max-height:80vh;overflow:auto}.fsck.lift{padding-bottom:16px}.fsck-g{display:block}.fsck-i{display:block}.fsck-i>.fsck-r{margin-top:14px}.fsck-r button.p{flex:1 1 100%}.fsck-r button.n{flex:1}'
    + '}'
    + '@media (prefers-reduced-motion:reduce){.fsck{animation:none}}';
  var el = null, last = null, tick = 0;
  /* phone: a sticky Pay or Continue bar (.fs-bar) sits at the bottom of checkout pages; keep the banner directly above it, measured live */
  function lift() {
    if (!el) return; var n = 0, b = null;
    if (innerWidth <= 720) { b = document.querySelector('.fs-bar'); if (b && b.offsetHeight > 0) { var r = b.getBoundingClientRect(); if (r.top < innerHeight && r.bottom > 0) n = Math.max(0, Math.round(innerHeight - r.top)); } }
    el.style.bottom = n ? n + 'px' : ''; el.classList.toggle('lift', n > 0);
    try { var h = document.documentElement, pad = el.offsetHeight + 'px'; if (h.style.getPropertyValue('--fsck-pad') !== pad) h.style.setProperty('--fsck-pad', pad); h.classList.add('fsck-pad'); h.classList.toggle('fsck-bar', !!(b && b.offsetHeight > 0)); } catch (e) { /* old browser */ }
    /* the space the banner takes at the bottom of the screen, as --fsck-h on <html>: open panels (the phone menu) pad by it so nothing ends up under the banner */
    try { document.documentElement.style.setProperty('--fsck-h', Math.max(0, Math.round(innerHeight - el.getBoundingClientRect().top)) + 'px'); } catch (e) { /* old browser */ }
  }
  addEventListener('resize', lift); addEventListener('scroll', lift, { passive: true });
  var esc = function (e) { if (e.key === 'Escape' && el) { e.preventDefault(); close(false); } };
  function close(refocus) {
    if (!el) return; el.remove(); el = null; clearInterval(tick); document.removeEventListener('keydown', esc); try { document.documentElement.style.removeProperty('--fsck-h'); document.documentElement.style.removeProperty('--fsck-pad'); document.documentElement.classList.remove('fsck-pad', 'fsck-bar'); } catch (e) { /* old browser */ }
    if (refocus && last && last.focus) { try { last.focus(); } catch (e) { /* gone */ } }
  }
  /* landing referrer and query of this tab, kept in sessionStorage (tab-only, no cookie) so a later Accept can still credit the first touch */
  function land() { var o = { ref: document.referrer || '', qs: location.search || '' }; try { var k = 'fs_land', v = sessionStorage.getItem(k); if (v) return JSON.parse(v); sessionStorage.setItem(k, JSON.stringify(o)); } catch (e) { /* storage off */ } return o; }
  try { land(); } catch (e) { /* ignore */ }
  function choose(v) { var first = v === 'a1' && read() !== 'a1' && !gpc(); write(v); if (first) { try { fetch('/api/attr', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(land()) }).catch(function () { /* offline */ }); } catch (e) { /* old browser */ } } close(true); try { window.dispatchEvent(new CustomEvent('fs-consent', { detail: v })); } catch (e) { /* old browser */ } fire(); }
  /* phone: drag the card away to close it (the choice stays open and is asked again on the next page) */
  function swipe(card, dir) {
    var g = null, calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    card.addEventListener('touchstart', function (ev) { g = null; if (innerWidth > 720 || ev.touches.length !== 1 || ev.target.closest('button,a,input')) return; var t = ev.touches[0]; g = { y: t.clientY, dy: 0, on: false }; }, { passive: true });
    card.addEventListener('touchmove', function (ev) { if (!g) return; var d = (ev.touches[0].clientY - g.y) * dir; if (!g.on) { if (d <= 8) return; g.on = true; card.style.transition = 'none'; } if (ev.cancelable) ev.preventDefault(); g.dy = Math.max(0, d); card.style.transform = 'translateY(' + (g.dy * dir) + 'px)'; }, { passive: false });
    var end = function (cancel) { var w = g; g = null; if (!w || !w.on) return;
      if (!cancel && w.dy > 70) { if (calm) { dismiss(); return; } card.style.transition = 'transform .2s ease-out'; card.style.transform = 'translateY(' + (dir * (card.offsetHeight + 40)) + 'px)'; setTimeout(dismiss, 200); return; }
      card.style.transition = calm ? '' : 'transform .2s ease-out'; card.style.transform = ''; };
    card.addEventListener('touchend', function () { end(false); }); card.addEventListener('touchcancel', function () { end(true); });
  }
  function dismiss() { try { sessionStorage.setItem('fs_consent_x', '1'); } catch (e) { /* storage off */ } close(false); }
  function draw(settings) {
    close(false);
    if (!document.getElementById('fsck-css')) { var st = document.createElement('style'); st.id = 'fsck-css'; st.textContent = CSS; document.head.appendChild(st); }
    var cur = read(), g = gpc();
    var d = document.createElement('div'); d.className = 'fsck'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-labelledby', 'fsck-h'); d.setAttribute('aria-label', 'Cookie choices');
    var body = settings
      ? '<h2 id="fsck-h" tabindex="-1">Cookie Settings</h2><p>Essential cookies keep you signed in and your cart working. Analytics cookies help us see which pages are used so we can improve the site.</p>'
        + '<div class="fsck-o"><input type="checkbox" checked disabled id="fsck-e"><label for="fsck-e"><b>Essential</b><span>Always on. Sign-in, cart, theme and security.</span></label></div>'
        + '<div class="fsck-o"><input type="checkbox" id="fsck-a"' + (cur === 'a1' && !g ? ' checked' : '') + (g ? ' disabled' : '') + '><label for="fsck-a"><b>Analytics</b><span>' + (g ? 'Off. Your browser sends Global Privacy Control, so we do not use analytics.' : 'Anonymous page and usage statistics (PostHog).') + '</span></label></div>'
        + '<div class="fsck-r"><button type="button" class="p" data-a="save">Save Choices</button></div>'
      : '<h2 id="fsck-h" tabindex="-1">Your Cookie Choices</h2><p>We use essential cookies to run the site. With your OK we also use analytics cookies to improve it. See the <a href="/cookies">Cookie Policy</a>.' + (g ? ' Your browser sends Global Privacy Control, so analytics stay off.' : '') + '</p>'
        + '<div class="fsck-r"><button type="button" class="p" data-a="yes">Accept</button><button type="button" class="n" data-a="no">Reject Non-Essential</button><button type="button" class="s" data-a="set">Settings</button></div>';
    d.innerHTML = '<span class="fsck-g" aria-hidden="true"></span><div class="fsck-i">' + body + '</div>';
    d.addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-a]'); if (!b) return; var a = b.getAttribute('data-a');
      if (a === 'yes') choose(g ? 'a0' : 'a1'); else if (a === 'no') choose('a0'); else if (a === 'set') draw(true);
      else if (a === 'save') { var c = d.querySelector('#fsck-a'); choose(c && c.checked && !g ? 'a1' : 'a0'); }
    });
    // first in the page, so a keyboard user reaches the choice before the page's own links (it is fixed on screen either way)
    document.body.insertBefore(d, document.body.firstChild); el = d; clearInterval(tick); tick = setInterval(lift, 400); document.addEventListener('keydown', esc); swipe(d, 1); lift(); setTimeout(lift, 120);
    if (settings) setTimeout(function () { var h = d.querySelector('#fsck-h'); if (h) h.focus({ preventScroll: true }); }, 30);
  }
  window.FSCONSENT = {
    get: read, analytics: okA,
    open: function () { last = document.activeElement; draw(true); },
    onAnalytics: function (fn) { if (okA()) { try { fn(); } catch (e) { /* ignore */ } } else waiting.push(fn); }
  };
  /* Marketing board beacon (/static/mk.js, server/mk_track.js): loads only once analytics is allowed, with this script's build stamp */
  var ver = (document.currentScript && document.currentScript.src.split('?')[1]) || '';
  window.FSCONSENT.onAnalytics(function () {
    if (document.querySelector('script[data-fs-mk]')) return;
    var s = document.createElement('script'); s.src = '/static/mk.js' + (ver ? '?' + ver : ''); s.async = true; s.setAttribute('data-fs-mk', '1'); (document.head || document.documentElement).appendChild(s);
  });
  var start = function () {
    var skip = false; try { skip = sessionStorage.getItem('fs_consent_x') === '1'; } catch (e) { /* storage off */ }
    if (!read() && !skip && !document.querySelector('.fsck')) draw(false);
    document.addEventListener('click', function (ev) { var a = ev.target.closest && ev.target.closest('a[href="#cookies"],[data-fs-cookies]'); if (!a) return; ev.preventDefault(); window.FSCONSENT.open(); });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
