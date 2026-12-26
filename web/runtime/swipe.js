/* Phone swipe rows: any element with data-swipe is a one-row, sideways-scrolling picker under 760px.
   On load, when the selection changes and when the row's width changes, this scrolls the row (never the page) so the selected item sits
   in the middle (as far as the row allows), and drops the right-edge fade at the end of the row. A trader's own swipe is left alone.
   Markup and selection state are not touched, so radio and tab semantics stay as they are. */
(function () {
  var mq = window.matchMedia('(max-width:760px)');
  var calm = window.matchMedia('(prefers-reduced-motion:reduce)');
  var seen = new WeakMap();
  function sel(row) { return row.querySelector('[aria-checked="true"],[aria-pressed="true"],[aria-selected="true"]'); }
  function edge(row) { row.classList.toggle('sw-end', row.scrollLeft + row.clientWidth >= row.scrollWidth - 2); row.classList.toggle('sw-none', row.scrollWidth <= row.clientWidth + 2); }
  function pass() {
    var rows = document.querySelectorAll('[data-swipe]');
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (!row.__sw) { row.__sw = 1; row.addEventListener('scroll', function () { edge(this); }, { passive: true }); }
      if (!mq.matches) { edge(row); continue; }
      var it = sel(row), was = seen.get(row), w = row.clientWidth;
      if (it && w && (!was || was.it !== it || was.w !== w)) {
        seen.set(row, { it: it, w: w });
        var to = Math.max(0, Math.min(row.scrollWidth - w, it.offsetLeft + it.offsetWidth / 2 - w / 2));
        row.scrollTo({ left: to, behavior: !was || was.w !== w || calm.matches ? 'auto' : 'smooth' });
      } else if (!it) seen.delete(row);
      edge(row);
    }
  }
  var busy = 0;
  function later() { if (busy) return; busy = 1; requestAnimationFrame(function () { busy = 0; pass(); }); }
  new MutationObserver(later).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-checked', 'aria-pressed', 'aria-selected', 'class', 'data-swipe'] });
  window.addEventListener('resize', later); window.addEventListener('load', later);
  if (mq.addEventListener) mq.addEventListener('change', later);
  later();
})();

/* Public pages only (.lp): the "Swipe ..." hint under a row shows only while that row has something to scroll, and tapping a
   half-hidden item brings it to the middle. */
(function () {
  var ROWS = '.st2-grid,.hw2-steps,.ce2-strip,.vw2-track,.px-shelf,.px-kg,.px-cards .tabs,.cx-wg,.cx-spot,.cx-gcl,.cx-wyg,.cx-pgrid,.cx-chg,.cx-cards,.cx-tabs,.af-tg,.bx-chips';
  var calm = window.matchMedia('(prefers-reduced-motion:reduce)');
  function scrolls(el) { var o = getComputedStyle(el).overflowX; return (o === 'auto' || o === 'scroll') && el.scrollWidth > el.clientWidth + 2; }
  function hints() {
    var all = document.querySelectorAll('.lp .cx-swipe');
    for (var i = 0; i < all.length; i++) {
      var h = all[i], p = h.previousElementSibling;
      while (p && !p.offsetHeight) p = p.previousElementSibling;
      var row = p && (p.matches(ROWS) ? p : p.querySelector(ROWS)), on = !!row && scrolls(row);
      h.classList.toggle('sw-off', !on); h.classList.toggle('sw-on', on);
    }
  }
  /* the blog's current category starts in view (once per page, a later swipe is left alone) */
  function current() {
    var row = document.querySelector('.lp .bx-chips');
    if (!row || row.__cur || !scrolls(row)) return;
    var it = row.querySelector('.on'); if (!it) return;
    row.__cur = 1;
    var r = row.getBoundingClientRect(), b = it.getBoundingClientRect();
    row.scrollLeft += (b.left + b.width / 2) - (r.left + r.width / 2);
  }
  var busy = 0;
  function later() { if (busy) return; busy = 1; requestAnimationFrame(function () { busy = 0; hints(); current(); }); }
  new MutationObserver(later).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  window.addEventListener('resize', later); window.addEventListener('load', later);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(later);
  later();
  document.addEventListener('click', function (e) {
    var t = e.target, row = t && t.closest && t.closest(ROWS);
    if (!row || !row.closest('.lp') || !scrolls(row)) return;
    var box = row.matches('.ce2-strip') ? row.firstElementChild : row, it = t;
    while (it && it.parentElement !== box) it = it.parentElement;
    if (!it) return;
    var r = row.getBoundingClientRect(), b = it.getBoundingClientRect();
    if (b.left >= r.left + 8 && b.right <= r.right - 8) return;
    var to = row.scrollLeft + (b.left + b.width / 2) - (r.left + r.width / 2);
    row.scrollTo({ left: Math.max(0, to), behavior: calm.matches ? 'auto' : 'smooth' });
  }, true);
})();

/* Home page plan cards under 760px: a sideways row with one dot per plan. The recommended plan is in view on load, a dot or a tap on a
   half-hidden card brings that card in (that tap doesn't follow the card's button), and a trader's own swipe is left alone. */
(function () {
  var mq = window.matchMedia('(max-width:760px)');
  var calm = window.matchMedia('(prefers-reduced-motion:reduce)');
  var at = 0, width = 0, busy = 0;
  function row() { return document.querySelector('.lp .pc2-grid'); }
  function cards(r) { return r.querySelectorAll(':scope > .pc2-a'); }
  function spot(r, c) { return Math.max(0, Math.min(r.scrollWidth - r.clientWidth, c.offsetLeft - (parseFloat(getComputedStyle(r).paddingLeft) || 0))); }
  function go(r, i, now) { var c = cards(r)[i]; if (c) r.scrollTo({ left: spot(r, c), behavior: now || calm.matches ? 'auto' : 'smooth' }); }
  function mark(r) {
    var list = cards(r), best = 0, gap = Infinity;
    for (var i = 0; i < list.length; i++) { var d = Math.abs(spot(r, list[i]) - r.scrollLeft); if (d < gap) { gap = d; best = i; } }
    at = best;
    var box = r.parentNode.querySelector('.pc2-dots'); if (!box) return;
    box.classList.toggle('off', r.scrollWidth <= r.clientWidth + 2);
    var dots = box.querySelectorAll('button');
    for (var j = 0; j < dots.length; j++) {
      if (j === best) { if (dots[j].getAttribute('aria-current') !== 'true') dots[j].setAttribute('aria-current', 'true'); }
      else if (dots[j].hasAttribute('aria-current')) dots[j].removeAttribute('aria-current');
    }
  }
  function pass() {
    var r = row(); if (!r) return;
    if (!mq.matches) { width = 0; return; }
    var w = r.clientWidth; if (!w) return;
    if (!r.__pc) {
      r.__pc = 1; var list = cards(r), rec = 0;
      for (var i = 0; i < list.length; i++) if (list[i].classList.contains('rec')) { rec = i; break; }
      if (!list.length) { r.__pc = 0; return; }
      go(r, rec, true);
      r.addEventListener('scroll', function () { mark(this); }, { passive: true });
    } else if (width !== w) go(r, at, true);
    width = w; mark(r);
  }
  function later() { if (busy) return; busy = 1; requestAnimationFrame(function () { busy = 0; pass(); }); }
  new MutationObserver(later).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-checked', 'aria-current', 'class'] });
  window.addEventListener('resize', later); window.addEventListener('load', later);
  if (mq.addEventListener) mq.addEventListener('change', later);
  later();
  document.addEventListener('click', function (e) {
    var r = row(), t = e.target; if (!r || !mq.matches || !t || !t.closest) return;
    var dot = t.closest('.pc2-dots button');
    if (dot) { go(r, Array.prototype.indexOf.call(dot.parentNode.querySelectorAll('button'), dot)); return; }
    var c = t.closest('.pc2-a'); if (!c || c.parentNode !== r || e.detail === 0) return;
    var a = r.getBoundingClientRect(), b = c.getBoundingClientRect();
    if (b.left >= a.left + 8 && b.right <= a.right - 8) return;
    e.preventDefault(); go(r, Array.prototype.indexOf.call(cards(r), c));
  }, true);
})();
