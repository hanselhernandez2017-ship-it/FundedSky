/* Marketing board beacon. Served as /static/mk.js and loaded by consent.js only after the visitor allows analytics
   (FSCONSENT.onAnalytics), so nothing is sent before that choice. It sends this page's address and the referring address once;
   the server (server/mk_track.js) keeps the campaign details, the landing path and the referring host, and sets the fs_vid cookie.
   If the visitor turns analytics off on this page, it tells the server at once so the browser is forgotten. */
(function () {
  if (window.FSMK) return;
  var send = function (o) {
    try {
      var b = JSON.stringify(o);
      if (navigator.sendBeacon && navigator.sendBeacon('/api/mk/t', b)) return;
      fetch('/api/mk/t', { method: 'POST', body: b, headers: { 'Content-Type': 'text/plain' }, credentials: 'same-origin', keepalive: true }).catch(function () { /* offline */ });
    } catch (e) { /* never break the page */ }
  };
  window.FSMK = { sent: 0 };
  var page = function () {
    if (window.FSCONSENT && !window.FSCONSENT.analytics()) return;
    window.FSMK.sent++;
    send({ e: 'pv', u: String(location.href).slice(0, 2000), r: String(document.referrer || '').slice(0, 1000) });
  };
  page();
  window.addEventListener('fs-consent', function (ev) { if (ev && ev.detail === 'a0') send({ e: 'consent' }); });
})();
