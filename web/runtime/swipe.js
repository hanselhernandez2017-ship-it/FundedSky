/* Phone swipe rows: any element with data-swipe is a one-row, sideways-scrolling picker under 760px.
   This keeps the selected item in view (when picked, or on load only if it is fully hidden to the right) and drops the right-edge fade at the end of the row.
   Markup and selection state are not touched, so radio and tab semantics stay as they are. */
(function () {
  var mq = window.matchMedia('(max-width:760px)');
  var seen = new WeakMap();
  function sel(row) { return row.querySelector('[aria-checked="true"],[aria-pressed="true"],[aria-selected="true"]'); }
  function edge(row) { row.classList.toggle('sw-end', row.scrollLeft + row.clientWidth >= row.scrollWidth - 2); row.classList.toggle('sw-none', row.scrollWidth <= row.clientWidth + 2); }
  function pass() {
    var rows = document.querySelectorAll('[data-swipe]');
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (!row.__sw) { row.__sw = 1; row.addEventListener('scroll', function () { edge(this); }, { passive: true }); }
      if (!mq.matches) { edge(row); continue; }
      var it = sel(row), first = !seen.has(row);
      if (it && seen.get(row) !== it) {
        seen.set(row, it);
        var pad = parseFloat(getComputedStyle(row).paddingLeft) || 0, l = it.offsetLeft, r = l + it.offsetWidth;
        if (first ? l >= row.scrollLeft + row.clientWidth : (l < row.scrollLeft + pad || r > row.scrollLeft + row.clientWidth - pad)) row.scrollTo({ left: Math.max(0, l - pad), behavior: first ? 'auto' : 'smooth' });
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
