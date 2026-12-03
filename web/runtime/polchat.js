// Chat button for the server-rendered legal and policy pages (Terms, Privacy, Refund Policy, ...): the same Chat With Us button as the rest of the website.
// Reads the public config; follows the Support setting for chat on the website. Intercom's own script still loads only when the button is clicked.
(function () {
  function go(c) {
    // these pages mark light with class lt; the chat button's own CSS reads data-theme
    var h = document.documentElement; if (!h.dataset.theme) h.dataset.theme = h.classList.contains('lt') ? 'light' : 'dark';
    var sp = (c && c.support) || {}; var ok = sp.chatCheckout !== false;
    if (c && c.intercom && window.FSCHAT) { if (ok) window.FSCHAT.mount(c.intercom); else window.FSCHAT.forget(c.intercom); return; }
    if (c && c.crisp && ok) { window.$crisp = window.$crisp || []; window.CRISP_WEBSITE_ID = c.crisp; var s = document.createElement('script'); s.src = 'https://client.crisp.chat/l.js'; s.async = true; document.head.appendChild(s); }
  }
  function start() { fetch('/api/public-config', { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(go).catch(function () { /* no chat */ }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
