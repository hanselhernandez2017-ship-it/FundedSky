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
