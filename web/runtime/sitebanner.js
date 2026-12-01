/* Website announcements from Back Office > Content (Where: Website, or Dashboard and Website) on the public pages.
   The server already filters by who, start and end dates (GET /api/public-config). A visitor can close one; it stays closed
   for that announcement (localStorage fs_ann_x). On pages with the offer bar the announcement sits below it. */
(function () {
  if (window.__fsSiteBanner) return; window.__fsSiteBanner = 1;
  var KEY = 'fs_ann_x';
  function closed() { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { return []; } }
  function close(k) { try { var c = closed(); if (c.indexOf(k) < 0) c.push(k); localStorage.setItem(KEY, JSON.stringify(c.slice(-50))); } catch (e) {} }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function light() { return document.documentElement.dataset.theme === 'light' || document.documentElement.classList.contains('lt'); }
  function place(box) {
    var promo = document.querySelector('.x-hero-promo') || document.querySelector('.fspb');
    if (promo) { if (box.previousElementSibling !== promo || box.parentNode !== promo.parentNode) promo.parentNode.insertBefore(box, promo.nextSibling); return; }
    var root = document.getElementById('dc-root');
    if (root) { if (box.nextElementSibling !== root || box.parentNode !== root.parentNode) root.parentNode.insertBefore(box, root); return; }
    if (box.parentNode !== document.body || document.body.firstElementChild !== box) document.body.insertBefore(box, document.body.firstChild);
  }
  function show(list) {
    var x = closed();
    var items = list.filter(function (a) { return /website/i.test(String(a.where || '')) && x.indexOf(a.id + '|' + a.title) < 0; });
    if (!items.length) return;
    var LT = light();
    var box = document.createElement('div'); box.id = 'fs-site-ann'; box.setAttribute('role', 'region'); box.setAttribute('aria-label', 'Announcements');
    box.style.cssText = 'position:relative;z-index:61;font:500 13px/1.4 "Mona Sans",system-ui,sans-serif;text-align:center';
    box.innerHTML = items.map(function (m, i) {
      var wa = m.tone === 'wa';
      var bg = LT ? (wa ? '#FBF1DD' : '#E6F0FA') : (wa ? '#3A2A10' : '#13202E');
      var fg = LT ? (wa ? '#8A5A00' : '#1569B3') : (wa ? '#F2C46D' : '#A9D8FF');
      var link = m.link && /^(https:\/\/[^\s"<>]+|\/(?!\/)[^\s"<>]*)$/.test(m.link) ? ' <a href="' + esc(m.link) + '" style="color:inherit;text-decoration:underline">Learn More</a>' : '';
      return '<div data-i="' + i + '" style="position:relative;padding:9px 44px;background:' + bg + ';color:' + fg + ';border-bottom:1px solid ' + (LT ? '#E1E4E9' : '#26262A') + '"><b style="font-weight:650">' + esc(m.title) + '</b>' + (m.body ? ' · ' + esc(m.body) : '') + link
        + '<button type="button" aria-label="Dismiss announcement" style="position:absolute;right:12px;top:50%;transform:translateY(-50%);width:24px;height:24px;border:0;background:transparent;color:inherit;cursor:pointer;font-size:18px;line-height:1;padding:0">&times;</button></div>';
    }).join('');
    box.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('button'); if (!b) return;
      var row = b.parentNode; var m = items[+row.dataset.i]; close(m.id + '|' + m.title); row.remove(); if (!box.children.length) { if (mo) mo.disconnect(); box.remove(); }
    });
    place(box);
    var mo = window.MutationObserver ? new MutationObserver(function () { if (box.isConnected && box.parentNode && (!document.querySelector('.x-hero-promo') || box.previousElementSibling === document.querySelector('.x-hero-promo'))) return; if (box.children.length) place(box); }) : null;
    if (mo) { mo.observe(document.body, { childList: true, subtree: true }); setTimeout(function () { if (mo) mo.disconnect(); }, 8000); }
  }
  function go() { fetch('/api/public-config', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : {}; }).then(function (c) { show((c && c.announcements) || []); }).catch(function () {}); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
})();
