// Live chat launcher for Intercom (served as /static/fschat.js on the website, checkout and trader dashboard; never the back office).
// Our own small "Chat With Us" button is drawn first. Intercom's script is fetched and booted only when the visitor clicks it,
// so Intercom sets no cookies and loads nothing until then.
// - Signed in: the Messenger boots with a Messenger Security JWT from GET /api/support/intercom-jwt (signed by the server).
// - Not signed in: it boots with no identity, and an identity left over from an earlier sign-in on this browser is cleared first.
// - FSCHAT.shutdown() on log out ends the Intercom session.
// While the Messenger is open the button stays (down chevron, closes it) except on phones, where the Messenger is full screen.
// The Messenger panel is lifted above the button with Intercom's vertical_padding/horizontal_padding.
// It also hides while any overlay (dialog, drawer, sheet, popover, menu, toast) is open, see overlayOpen().
// The button sits bottom-right and moves up above the cookie banner, checkout's sticky Pay bar and the dashboard's phone tab bar.
(function () {
  if (window.FSCHAT) return;
  var C = null, btn = null, note = null, booted = false, opening = false, shown = false, jwtAt = 0, failed = false;
  var MARK = 'fs_ic_uid';
  // a round chat bubble in the brand blue with Intercom's default message icon in white (owner's choice, Dec 2); Intercom itself still loads only on click
  var css = '.fschat{position:fixed;right:20px;bottom:20px;z-index:1800;display:flex;align-items:center;justify-content:center;width:56px;height:56px;padding:0;margin:0;border:0;border-radius:50%;background:#7CC4FF;color:#fff;--fsb:#7CC4FF;cursor:pointer;box-shadow:0 10px 28px -10px rgba(0,0,0,.7),0 0 0 1px rgba(255,255,255,.06);transition:transform .15s ease,opacity .15s ease}'
    + 'html[data-theme=light] .fschat{background:#1C84DE;--fsb:#1C84DE;box-shadow:0 10px 24px -12px rgba(16,18,22,.45)}'
    + '.fschat:hover{transform:scale(1.06)}.fschat:active{transform:scale(1)}'
    + '.fschat:focus-visible{outline:2px solid #7CC4FF;outline-offset:3px}html[data-theme=light] .fschat:focus-visible{outline-color:#1C84DE}'
    + '.fschat svg{flex:none;display:block}.fschat[aria-busy=true]{cursor:progress}.fschat[aria-busy=true] svg{animation:fschatP 1s ease-in-out infinite}'
    + '.fschat b{position:absolute;top:0;right:0;width:14px;height:14px;border-radius:50%;background:#F26D6D;border:2px solid #08080A;display:none}html[data-theme=light] .fschat b{border-color:#fff}.fschat.unread b{display:block}'
    + '.fschat.off{opacity:0;pointer-events:none;visibility:hidden}'
    + '.fschat .fsc-i{display:flex;align-items:center;justify-content:center;transition:opacity .2s ease,transform .2s ease}.fschat .fsc-x{position:absolute;inset:0;opacity:0;transform:rotate(-90deg) scale(.6)}'
    + '.fschat.open .fsc-c{opacity:0;transform:rotate(90deg) scale(.6)}.fschat.open .fsc-x{opacity:1;transform:none}.fschat.open b{display:none}'
    + '.fschat-note{position:fixed;right:20px;z-index:1800;max-width:260px;padding:10px 12px;border-radius:10px;background:#18181A;color:#F4F2F1;border:1px solid #26262A;font:500 13px/1.45 "Mona Sans",system-ui,sans-serif;box-shadow:0 10px 28px -12px rgba(0,0,0,.7)}'
    + 'html[data-theme=light] .fschat-note{background:#fff;color:#101216;border-color:#E1E4E9;box-shadow:0 10px 24px -12px rgba(16,18,22,.3)}'
    + '@media (max-width:600px){.fschat{right:16px;width:52px;height:52px}.fschat-note{right:16px}}'
    + '@keyframes fschatP{50%{opacity:.35}}@media (prefers-reduced-motion:reduce){.fschat,.fschat .fsc-i{transition:none}.fschat[aria-busy=true] svg{animation:none}}@media print{.fschat,.fschat-note{display:none}}';
  var ICON = '<svg width="28" height="28" viewBox="2 3 28 28" aria-hidden="true"><path fill="currentColor" d="M9 5h14a5 5 0 0 1 5 5v16.6c0 .9-1 1.4-1.7.8L22.6 24H9a5 5 0 0 1-5-5V10a5 5 0 0 1 5-5z"/><path d="M10.5 17.6c1.4 1.3 3.3 2 5.5 2s4.1-.7 5.5-2" stroke="var(--fsb)" stroke-width="1.9" stroke-linecap="round" fill="none"/></svg>';

  var CHEV = '<svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><path d="M7 11l7 7 7-7" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>';
  var lastPad = -1, lastTheme = '';
  // the site's current theme on every surface: <html data-theme> (website, checkout, dashboard) or <html class="lt"> (policy pages); none means dark
  function siteTheme() { var h = document.documentElement, t = h.getAttribute('data-theme'); if (t === 'light' || t === 'dark') return t; return h.classList.contains('lt') ? 'light' : 'dark'; }
  // keep our own button (it reads html[data-theme]) and the Messenger's theme_mode in step with the site
  function syncTheme() {
    var t = siteTheme(), h = document.documentElement;
    if (h.getAttribute('data-theme') !== t) h.setAttribute('data-theme', t);
    if (t === lastTheme) return; lastTheme = t;
    if (booted && typeof window.Intercom === 'function') { try { window.Intercom('update', { theme_mode: t }); } catch (e) { /* not ready */ } }
  }
  // Intercom's own cookies for this workspace (intercom-session-<app id>, intercom-device-id-<app id>), on this host and every parent domain
  function clearCookies(appId) {
    var names = ['intercom-session-' + appId, 'intercom-id-' + appId, 'intercom-device-id-' + appId];
    var parts = location.hostname.split('.'); var doms = [''];
    for (var i = 0; i < parts.length - 1; i++) doms.push('; domain=.' + parts.slice(i).join('.'));
    names.forEach(function (n) { doms.forEach(function (d) { document.cookie = n + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + d; }); });
  }
  function getMark() { try { return localStorage.getItem(MARK) || ''; } catch (e) { return ''; } }
  function setMark(v) { try { if (v) localStorage.setItem(MARK, v); else localStorage.removeItem(MARK); } catch (e) { /* private mode */ } }
  // The user_id inside the server's JWT (who the Messenger will be), to notice a different person on the same browser
  function uidOf(tok) { try { var p = tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'); return String(JSON.parse(atob(p + '==='.slice((p.length + 3) % 4))).user_id || ''); } catch (e) { return ''; } }

  function vis(el) { if (!el || !el.isConnected) return null; var s = getComputedStyle(el); if (s.display === 'none' || s.visibility === 'hidden') return null; var r = el.getBoundingClientRect(); return r.width && r.height ? r : null; }
  // ONE general rule for "something is open over the page": the bubble steps aside while any overlay is showing (modal, drawer, sheet,
  // popover, menu, search palette, toast, the mobile nav menu). On a phone any open overlay hides it; on larger screens only one that
  // covers the bubble's corner does. Overlays are found by role (dialog, alertdialog, aria-modal, menu), by the data-fs-overlay attribute
  // (put it on anything else that floats over the page), and by the dashboard's own classes. Nothing needs registering: the check runs on
  // every DOM change, so it also comes back by itself when the overlay closes (Escape, backdrop, route change). Code can also hold it
  // down explicitly with FSCHAT.hide(reason) and release it with FSCHAT.show(reason).
  var OVS = '[role=dialog],[role=alertdialog],[role=menu],[aria-modal=true],[data-fs-overlay],.fsbo .ov,.fsbo .more,.fsbo .palov,.fsbo .scrim,.fsbo .toast,.fsbo .pko,.fsw-bg,.menu-btn[aria-expanded=true]';
  var holds = {};
  function overlayOpen(phone, b, W, H) {
    for (var k in holds) if (holds[k]) return true;
    var size = phone ? 52 : 56, m = phone ? 16 : 20, me = { l: W - m - size - 4, r: W - m + 4, t: H - b - size - 4, b: H - b + 4 };
    var list = document.querySelectorAll(OVS);
    for (var i = 0; i < list.length; i++) { var el = list[i];
      if (el === btn || el === note || (btn && btn.contains(el)) || (el.closest && el.closest('.fsck, .fschat-note'))) continue;
      var r = vis(el); if (!r) continue;
      if (phone) return true;
      if (r.right > me.l && r.left < me.r && r.bottom > me.t && r.top < me.b) return true; }
    return false;
  }
  // Lift the button above anything along the bottom of the screen (cookie banner, checkout's Pay bar, the dashboard's tab bar on a
  // phone; they can sit on top of each other). On a phone the button waits until the cookie choice is made, and it also hides if it would end up high on the screen.
  function place() {
    if (!btn) return; var H = window.innerHeight, phone = window.innerWidth <= 600, b = phone ? 16 : 20, hide = false, BH = 44;
    var rs = [].slice.call(document.querySelectorAll('.fsck, .fs-bar, .bnav')).map(function (el) { var r = vis(el); if (r && phone && el.classList.contains('fsck')) hide = true; return r; }).filter(function (r) { return r && r.top < H; });
    for (var moved = true, n = 0; moved && n < 5; n++) { moved = false;
      rs.forEach(function (r) { if (r.bottom > H - b - BH - 8 && r.top < H - b + 4) { var nb = Math.round(H - r.top + 12); if (nb > b) { b = nb; moved = true; } } }); }
    if (b > H * 0.4) hide = true;
    if (!hide && overlayOpen(phone, b, window.innerWidth, H)) hide = true;
    if (btn.style.bottom !== b + 'px') btn.style.bottom = b + 'px';
    // on a phone the Messenger is full screen, so our button steps aside while it is open; on larger screens it stays as the close button
    btn.classList.toggle('off', hide || (shown && phone));
    btn.classList.toggle('open', shown);
    btn.setAttribute('aria-label', shown ? 'Close Chat' : 'Chat With Us'); btn.setAttribute('aria-expanded', shown ? 'true' : 'false');
    pad(b, phone);
    if (note) note.style.bottom = (b + 68) + 'px';
  }
  // Messenger offsets: with hide_default_launcher the panel sits vertical_padding above the screen bottom, so lift it over our button (button height + 16px gap)
  function pads(b, phone) { return { vertical_padding: b + (phone ? 52 : 56) + 16, horizontal_padding: phone ? 16 : 20 }; }
  function pad(b, phone) { if (!booted || typeof window.Intercom !== 'function') return; var p = pads(b, phone); if (p.vertical_padding === lastPad) return; lastPad = p.vertical_padding; try { window.Intercom('update', p); } catch (e) { /* not ready */ } }
  var raf = 0; function soon() { if (!raf) raf = requestAnimationFrame(function () { raf = 0; place(); }); }

  function say(msg) { if (!note) { note = document.createElement('div'); note.className = 'fschat-note'; note.setAttribute('role', 'status'); document.body.appendChild(note); }
    note.textContent = msg; place(); clearTimeout(say.t); say.t = setTimeout(function () { if (note) { note.remove(); note = null; } }, 7000); }
  function busy(on) { if (btn) btn.setAttribute('aria-busy', on ? 'true' : 'false'); }

  function token() {
    if (!C || !C.signedIn) return Promise.resolve(null);
    return fetch('/api/support/intercom-jwt', { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { return j && j.jwt ? j.jwt : null; }).catch(function () { return null; });
  }
  function loadWidget() {
    return new Promise(function (res, rej) { var s = document.createElement('script'); s.async = true; s.src = 'https://widget.intercom.io/widget/' + encodeURIComponent(C.appId); s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  function boot(tok) {
    var who = tok ? uidOf(tok) : '';
    // someone else was signed in to the chat on this browser (or nobody is now): start from a clean Intercom session
    if (getMark() && getMark() !== who) clearCookies(C.appId);
    setMark(who);
    var ic = function () { ic.c(arguments); }; ic.q = []; ic.c = function (a) { ic.q.push(a); }; window.Intercom = ic;
    var s = { api_base: C.apiBase, app_id: C.appId, hide_default_launcher: true, theme_mode: siteTheme() };
    lastTheme = s.theme_mode;
    var bt = btn ? parseInt(btn.style.bottom, 10) : 20, pp = pads(bt || 20, window.innerWidth <= 600); lastPad = pp.vertical_padding; s.vertical_padding = pp.vertical_padding; s.horizontal_padding = pp.horizontal_padding;
    if (tok) s.intercom_user_jwt = tok;
    window.Intercom('boot', s);
    window.Intercom('onShow', function () { shown = true; busy(false); place(); });
    window.Intercom('onHide', function () { shown = false; place(); if (btn) btn.focus({ preventScroll: true }); });
    window.Intercom('onUnreadCountChange', function (n) { if (btn) btn.classList.toggle('unread', n > 0); });
    window.Intercom('show');
    booted = true; jwtAt = Date.now();
    return loadWidget();
  }
  function open() {
    if (!C) return false;
    if (booted) {
      // the token lasts an hour: give the Messenger a fresh one before it runs out
      if (C.signedIn && Date.now() - jwtAt > 50 * 60000) token().then(function (t) { if (t) { jwtAt = Date.now(); window.Intercom('update', { intercom_user_jwt: t }); } window.Intercom('show'); });
      else window.Intercom('show');
      return true;
    }
    if (opening) return true; opening = true; busy(true);
    token().then(boot).then(function () {
      setTimeout(function () { if (!shown) { busy(false); } }, 8000);
    }).catch(function () {
      failed = true; booted = false; busy(false); try { delete window.Intercom; } catch (e) { window.Intercom = undefined; }
      say('Live chat could not load. Check your connection or ad blocker and try again.');
    }).then(function () { opening = false; });
    return true;
  }

  window.FSCHAT = {
    // cfg: { appId, apiBase, signedIn } from /api/public-config or the home page data. Draws the button once.
    mount: function (cfg) {
      if (!cfg || !cfg.appId || !/^[a-z0-9]{4,16}$/i.test(cfg.appId)) return false;
      C = { appId: cfg.appId, apiBase: cfg.apiBase || 'https://api-iam.intercom.io', signedIn: !!cfg.signedIn };
      // signed out (for example through a /logout link): an identity left from before is cleared before anyone opens the chat
      if (!C.signedIn && getMark()) { clearCookies(C.appId); setMark(''); }
      if (btn) return true;
      syncTheme();
      if (!document.getElementById('fschat-css')) { var st = document.createElement('style'); st.id = 'fschat-css'; st.textContent = css; document.head.appendChild(st); }
      btn = document.createElement('button'); btn.type = 'button'; btn.className = 'fschat'; btn.setAttribute('aria-label', 'Chat With Us'); btn.setAttribute('aria-busy', 'false');
      btn.innerHTML = '<span class="fsc-i fsc-c">' + ICON + '</span><span class="fsc-i fsc-x">' + CHEV + '</span><b aria-hidden="true"></b>';
      btn.addEventListener('click', function () { if (shown && booted && typeof window.Intercom === 'function') window.Intercom('hide'); else open(); });
      document.body.appendChild(btn);
      window.addEventListener('scroll', soon, { passive: true }); window.addEventListener('resize', soon);
      setInterval(place, 1000); place();
      if (window.MutationObserver) new MutationObserver(syncTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
      if (window.MutationObserver) new MutationObserver(function (ms) { for (var i = 0; i < ms.length; i++) { var t = ms[i].target; if (t !== btn && t !== note && !(btn && btn.contains(t))) { soon(); return; } } }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open', 'aria-expanded', 'aria-hidden'] });
      return true;
    },
    // where the button is not shown (chat switched off for this part of the site): still clear an identity left from before
    forget: function (cfg) { if (cfg && cfg.appId && !cfg.signedIn && getMark()) { clearCookies(cfg.appId); setMark(''); } },
    active: function () { return !!C; },
    open: open,
    // hold the button hidden for a reason (any string) and release it; it is hidden while at least one reason is held
    hide: function (why) { holds[why || 'x'] = true; place(); },
    show: function (why) { delete holds[why || 'x']; place(); },
    siteTheme: siteTheme,
    isOpen: function () { return shown; },
    failed: function () { return failed; },
    // on log out: end the Intercom session (and its cookies) so the next person on this browser starts fresh
    shutdown: function () {
      try { if (booted && typeof window.Intercom === 'function') window.Intercom('shutdown'); } catch (e) { /* not loaded */ }
      if (C) clearCookies(C.appId); setMark(''); booted = false; shown = false; lastPad = -1; place();
    }
  };
})();
