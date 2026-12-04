/* Cookieless web analytics (server/wa_track.js). Served as /static/wa.js on every public, checkout and dashboard page (never
   the back office). It sets no cookie and uses no storage. It sends to /api/wa/e:
   - a page view on load and on each in-app route change (path changes only),
   - a ping every 15 s while the page is visible (30 minutes at most per page) and a leave when it is hidden or left,
     each with the visible time on the page,
   - custom events: window.fswa(name, props). Built in: signup_start (first use of the sign-up form), checkout_start (the
     checkout or payment page) and outbound (a link to another site, its host only). purchase is sent by the order confirmed page
     itself (web/pages/Confirmed.dc.html) once the order shows as paid. A page that runs before this script can queue calls in
     window.fswaQ ([[name, props], ...]); they are sent when this script starts.
   Every message is kept under 1500 bytes (the title and referrer are dropped first; anything still larger is not sent).
   Only marketing parameters stay in the address it sends (utm_*, click ids, ref); anything else in the query is left out.
   Not sent: automated browsers (navigator.webdriver), pages marked <meta name="fs-wa" content="off"> (errors; the server counts
   404s itself) and pages still being prerendered (sent once they are shown). */
(function () {
  if (window.fswa) return;
  var d = document, n = navigator, L = location, W = window;
  var off = !!(n.webdriver || W._phantom || W.__nightmare || W.Cypress || W.callPhantom) || !!d.querySelector('meta[name="fs-wa"][content="off"]');
  var KEEP = /^(utm_[a-z]+|gclid|gbraid|wbraid|fbclid|ttclid|twclid|msclkid|ref|fs_l|fs_c|fs_as|fs_ad)$/;
  var PING_MS = 15000, PING_MAX = 30 * 60 * 1000;
  function addr() {
    var q = [];
    try { new URL(L.href).searchParams.forEach(function (v, k) { if (KEEP.test(k)) q.push(encodeURIComponent(k) + '=' + encodeURIComponent(v).slice(0, 300)); }); } catch (e) { /* old browser */ }
    return (L.origin + L.pathname).slice(0, 1500) + (q.length ? '?' + q.join('&') : '');
  }
  function size(s) { try { return new TextEncoder().encode(s).length; } catch (e) { return s.length * 3; } }
  function send(o) {
    if (off) return;
    try {
      var b = JSON.stringify(o);
      if (size(b) > 1500) { delete o.t; delete o.r; b = JSON.stringify(o); if (size(b) > 1500) return; }
      if (n.sendBeacon && n.sendBeacon('/api/wa/e', b)) return;
      fetch('/api/wa/e', { method: 'POST', body: b, headers: { 'Content-Type': 'text/plain' }, credentials: 'same-origin', keepalive: true }).catch(function () { /* offline */ });
    } catch (e) { /* never break the page */ }
  }
  /* time on the current page: visible milliseconds only */
  var cur = null;
  function visibleMs() { if (!cur) return 0; return cur.ms + (cur.since ? Date.now() - cur.since : 0); }
  function leave() { if (!cur) return; var ms = visibleMs(); if (ms === cur.sentMs) return; cur.sentMs = ms; send({ n: 'leave', u: cur.u, d: Math.min(ms, PING_MAX) }); }
  function ref() { try { var r = d.referrer ? new URL(d.referrer) : null; return r ? r.origin + '/' : ''; } catch (e) { return ''; } }
  function view(prevHref) {
    var u = addr();
    cur = { u: u, path: L.pathname, ms: 0, since: d.visibilityState === 'visible' ? Date.now() : 0, sentMs: -1, t0: Date.now() };
    send({ n: 'pageview', u: u, r: prevHref ? L.origin + '/' : ref(), t: String(d.title || '').slice(0, 200), w: (W.screen && screen.width) || W.innerWidth || 0, l: n.language || '' });
    builtIn();
  }
  setInterval(function () {
    if (!cur || d.visibilityState !== 'visible' || Date.now() - cur.t0 > PING_MAX) return;
    var ms = visibleMs(); if (ms - Math.max(0, cur.sentMs) < PING_MS - 500) return; cur.sentMs = ms; send({ n: 'ping', u: cur.u, d: ms });
  }, PING_MS);
  d.addEventListener('visibilitychange', function () {
    if (!cur) return;
    if (d.visibilityState === 'visible') { if (!cur.since) cur.since = Date.now(); }
    else { if (cur.since) { cur.ms += Date.now() - cur.since; cur.since = 0; } leave(); }
  });
  W.addEventListener('pagehide', function () { if (cur && cur.since) { cur.ms += Date.now() - cur.since; cur.since = Date.now(); } leave(); });
  /* in-app route changes (the dashboard and checkout change the path without loading a page) */
  function changed() {
    if (!cur || L.pathname === cur.path) return;
    var was = cur.u; if (cur.since) { cur.ms += Date.now() - cur.since; cur.since = Date.now(); } leave(); view(was);
  }
  ['pushState', 'replaceState'].forEach(function (k) {
    var f = history[k]; if (typeof f !== 'function') return;
    history[k] = function () { var r = f.apply(this, arguments); setTimeout(changed, 0); return r; };
  });
  W.addEventListener('popstate', function () { setTimeout(changed, 0); });
  /* custom events */
  W.fswa = function (name, props) {
    if (typeof name !== 'string' || !/^[a-z][a-z0-9_]{1,39}$/.test(name)) return;
    send({ n: name, u: addr(), p: props && typeof props === 'object' ? props : undefined });
  };
  var base = L.hostname.replace(/^(www|app|checkout|admin|trade)\./, '');
  function ours(h) { h = String(h || '').toLowerCase(); return h === base || h.slice(-(base.length + 1)) === '.' + base; }
  var p0 = function () { return L.pathname.replace(/\/+$/, '') || '/'; };
  var signupSeen = false;
  function builtIn() {
    var p = p0(), h = L.hostname;
    var ck = /^checkout\./.test(h) ? p : (p.indexOf('/checkout') === 0 ? p.slice(9) || '/' : null);
    if (ck === '/' || ck === '/payment') W.fswa('checkout_start');
  }
  /* the first use of the sign-up form */
  function signupUse(ev) {
    if (signupSeen || p0() !== '/signup') return;
    var t = ev.target; if (!t || !t.closest || !t.closest('input,select,textarea,button')) return;
    if (t.closest('header,nav,footer,.fsck')) return;
    signupSeen = true; W.fswa('signup_start');
  }
  d.addEventListener('focusin', signupUse, true);
  d.addEventListener('pointerdown', signupUse, true);
  /* links to other sites: the host only */
  d.addEventListener('click', function (ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null; if (!a) return;
    var u; try { u = new URL(a.href, L.href); } catch (e) { return; }
    if (!/^https?:$/.test(u.protocol) || ours(u.hostname)) return;
    W.fswa('outbound', { host: u.hostname.replace(/^www\./, '').slice(0, 100) });
  }, true);
  function start() {
    if (!off) view('');
    var q = W.fswaQ; W.fswaQ = { push: function (x) { if (x && x.length) W.fswa(x[0], x[1]); } };
    if (q && q.length) q.forEach(function (x) { if (x && x.length) W.fswa(x[0], x[1]); });
  }
  if (d.prerendering) d.addEventListener('prerenderingchange', start, { once: true }); else start();
})();
