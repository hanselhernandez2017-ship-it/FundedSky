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
      while (p && (!p.offsetHeight || p.classList.contains('sw-dots'))) p = p.previousElementSibling;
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

/* Dots under a sideways row, one look everywhere (the checkout's shape: 6px dots 6px apart, the one in view an 18px pill in brand blue
   #7CC4FF dark / #1C84DE light; the other dots #636369 / #878D96, at least 3:1 on the page and card backgrounds so they read as controls):
   home plans and steps, checkout bundles and free packs, dashboard account cards. Markup: an empty
   <div class="sw-dots" data-dots="Step" role="group" aria-label="Steps"></div> straight after the row (on dc pages also an id and data-keep,
   so a repaint leaves the filled-in dots alone). This adds one button per item (named by the item's data-dot, else "Step 2 of 3"), shows the
   dots only while the row has something to scroll (so desktop is unchanged), marks the item in view while swiping, and a tap on a dot
   brings its item in where the row snaps. Each dot is a 24px-tall button with no gap between them, so the strip has no dead spots; the strip
   is positioned so it sits above a row whose bottom padding reaches under it (the home plans). */
(function () {
  var calm = window.matchMedia('(prefers-reduced-motion:reduce)');
  var LT = 'html[data-theme=light] .sw-dots>button,.lp.light .sw-dots>button,.fsbo.light .sw-dots>button';
  var CSS = '.sw-dots{position:relative;display:none;justify-content:center;align-items:center;flex-wrap:nowrap}.sw-dots.sw-on{display:flex}'
    + '.sw-dots>button{all:unset;box-sizing:content-box;display:block;width:auto;height:auto;min-width:0;min-height:0;padding:9px 3px;margin:0;border:0;background:none;cursor:pointer;-webkit-tap-highlight-color:transparent}'
    + '.sw-dots>button::before{content:"";display:block;width:6px;height:6px;border-radius:3px;background:#636369;transition:width .2s,background .2s}'
    + '.sw-dots>button[aria-current="true"]::before{width:18px;background:#7CC4FF}'
    + '.sw-dots>button:focus-visible{outline:2px solid #7CC4FF;outline-offset:-2px;border-radius:6px}'
    + LT.replace(/>button/g, '>button::before') + '{background:#878D96}'
    + LT.replace(/>button/g, '>button[aria-current="true"]::before') + '{background:#1C84DE}'
    + LT.replace(/>button/g, '>button:focus-visible') + '{outline-color:#1C84DE}'
    + '@media (prefers-reduced-motion:reduce){.sw-dots>button::before{transition:none}}';
  function css() { if (document.getElementById('sw-dots-css')) return; var st = document.createElement('style'); st.id = 'sw-dots-css'; st.textContent = CSS; (document.head || document.documentElement).appendChild(st); }
  function items(r) { var out = [], k = r.children; for (var i = 0; i < k.length; i++) if (k[i].offsetWidth) out.push(k[i]); return out; }
  function scrolls(r) { var o = getComputedStyle(r).overflowX; return (o === 'auto' || o === 'scroll') && r.scrollWidth > r.clientWidth + 2; }
  /* where the row's scroll sits when item c is in its snap place (start, center or end, inside the row's scroll padding) */
  function spot(r, c) {
    var a = r.getBoundingClientRect(), b = c.getBoundingClientRect(), cs = getComputedStyle(r), al = String(getComputedStyle(c).scrollSnapAlign || '').split(' ').pop();
    var pl = parseFloat(cs.scrollPaddingLeft) || 0, pr = parseFloat(cs.scrollPaddingRight) || 0, x0 = a.left + r.clientLeft, to;
    if (al === 'center') to = r.scrollLeft + b.left + b.width / 2 - (x0 + pl + (r.clientWidth - pl - pr) / 2);
    else if (al === 'end') to = r.scrollLeft + b.right - (x0 + r.clientWidth - pr);
    else to = r.scrollLeft + b.left - x0 - pl;
    return Math.max(0, Math.min(r.scrollWidth - r.clientWidth, Math.round(to)));
  }
  function go(r, c, now) { if (c) r.scrollTo({ left: spot(r, c), behavior: now || calm.matches ? 'auto' : 'smooth' }); }
  function inView(r, list) {
    var max = r.scrollWidth - r.clientWidth, best = 0, gap = Infinity;
    if (r.scrollLeft <= 2) return 0;
    if (r.scrollLeft >= max - 2) return list.length - 1;
    for (var i = 0; i < list.length; i++) { var d = Math.abs(spot(r, list[i]) - r.scrollLeft); if (d < gap) { gap = d; best = i; } }
    return best;
  }
  function names(box, list) { var noun = box.getAttribute('data-dots') || 'Item', out = []; for (var i = 0; i < list.length; i++) out.push('Show ' + (list[i].getAttribute('data-dot') || noun + ' ' + (i + 1) + ' of ' + list.length)); return out; }
  function current(box, i) {
    var k = box.children;
    for (var j = 0; j < k.length; j++) {
      if (j === i) { if (k[j].getAttribute('aria-current') !== 'true') k[j].setAttribute('aria-current', 'true'); }
      else if (k[j].hasAttribute('aria-current')) k[j].removeAttribute('aria-current');
    }
  }
  function mark(box, r) {
    var list = items(r), on = list.length > 1 && scrolls(r);
    box.classList.toggle('sw-on', on);
    if (!on) { box.__w = 0; return; }
    var lab = names(box, list), sig = lab.join('|');
    if (box.__sig !== sig || box.children.length !== list.length) {
      box.__sig = sig;
      while (box.firstChild) box.removeChild(box.firstChild);
      for (var i = 0; i < lab.length; i++) { var b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-label', lab[i]); box.appendChild(b); }
    }
    /* the row changed width (a phone turned): put the same item back in its place */
    var w = r.clientWidth;
    if (box.__w && box.__w !== w && box.__i != null) go(r, list[Math.min(box.__i, list.length - 1)], true);
    box.__w = w; box.__i = inView(r, list); current(box, box.__i);
  }
  function pass() {
    var all = document.querySelectorAll('.sw-dots'); if (all.length) css();
    for (var i = 0; i < all.length; i++) { var r = all[i].previousElementSibling; if (r) mark(all[i], r); }
  }
  var busy = 0;
  function later() { if (busy) return; busy = 1; requestAnimationFrame(function () { busy = 0; pass(); }); }
  new MutationObserver(later).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  window.addEventListener('resize', later); window.addEventListener('load', later);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(later);
  document.addEventListener('scroll', function (e) { var n = e.target && e.target.nextElementSibling; if (n && n.classList && n.classList.contains('sw-dots')) later(); }, { capture: true, passive: true });
  /* a tap on a dot, or anywhere on the strip (the nearest dot), brings that item in */
  document.addEventListener('click', function (e) {
    var t = e.target, box = t && t.closest && t.closest('.sw-dots'); if (!box) return;
    var r = box.previousElementSibling; if (!r) return;
    var list = items(r), k = box.children, i = Array.prototype.indexOf.call(k, t.closest('button'));
    if (i < 0) { var gap = Infinity; for (var j = 0; j < k.length; j++) { var b = k[j].getBoundingClientRect(), d = Math.abs(b.left + b.width / 2 - e.clientX); if (d < gap) { gap = d; i = j; } } }
    if (i < 0 || !list[i]) return;
    box.__i = i; current(box, i); go(r, list[i]);
  });
  window.FSSW = { go: go };
  later();
})();

/* Home page plan cards under 760px: the recommended plan is in view on load, and a tap on a half-hidden card brings that card in (that tap
   doesn't follow the card's button). A swipe is left alone; the dots are the shared ones above. */
(function () {
  var mq = window.matchMedia('(max-width:760px)');
  var busy = 0;
  function row() { return document.querySelector('.lp .pc2-grid'); }
  function cards(r) { return r.querySelectorAll(':scope > .pc2-a'); }
  function pass() {
    var r = row(); if (!r || r.__pc || !mq.matches || !r.clientWidth || !window.FSSW) return;
    var list = cards(r); if (!list.length) return;
    r.__pc = 1;
    for (var i = 0; i < list.length; i++) if (list[i].classList.contains('rec')) { window.FSSW.go(r, list[i], true); break; }
  }
  function later() { if (busy) return; busy = 1; requestAnimationFrame(function () { busy = 0; pass(); }); }
  new MutationObserver(later).observe(document.documentElement, { subtree: true, childList: true });
  window.addEventListener('load', later);
  if (mq.addEventListener) mq.addEventListener('change', later);
  later();
  document.addEventListener('click', function (e) {
    var r = row(), t = e.target; if (!r || !mq.matches || !t || !t.closest || !window.FSSW) return;
    var c = t.closest('.pc2-a'); if (!c || c.parentNode !== r || e.detail === 0) return;
    var a = r.getBoundingClientRect(), b = c.getBoundingClientRect();
    if (b.left >= a.left + 8 && b.right <= a.right - 8) return;
    e.preventDefault(); window.FSSW.go(r, c);
  }, true);
})();

/* Phone carousels with data-follow (the Packs page pack picker): once a swipe has settled, the item nearest the middle of the row is selected,
   as if tapped. It waits until scrolling stops, so the page is never redrawn under a moving finger (iPhone Safari). */
(function () {
  var mq = window.matchMedia('(max-width:760px)');
  function settle(row) {
    if (!mq.matches) return;
    var a = row.getBoundingClientRect(), mid = a.left + row.clientWidth / 2, best = null, gap = Infinity, k = row.children;
    for (var i = 0; i < k.length; i++) { var b = k[i].getBoundingClientRect(); if (!b.width) continue; var d = Math.abs(b.left + b.width / 2 - mid); if (d < gap) { gap = d; best = k[i]; } }
    if (best && best.getAttribute('aria-checked') !== 'true' && gap < best.getBoundingClientRect().width / 2) best.click();
  }
  function hook(row) {
    if (row.__fw) return; row.__fw = 1;
    var t = 0;
    row.addEventListener('scroll', function () { clearTimeout(t); t = setTimeout(function () { settle(row); }, 140); }, { passive: true });
    row.addEventListener('scrollend', function () { clearTimeout(t); settle(row); }, { passive: true });
  }
  function pass() { var rows = document.querySelectorAll('[data-follow]'); for (var i = 0; i < rows.length; i++) hook(rows[i]); }
  new MutationObserver(pass).observe(document.documentElement, { subtree: true, childList: true });
  pass();
})();
