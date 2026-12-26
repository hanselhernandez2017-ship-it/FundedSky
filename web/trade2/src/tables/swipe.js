/* Swipe a card left to reveal its actions (spec §10.5). iPhone rules, kept on purpose:
   - pointer events; the card has touch-action: pan-y, so a vertical drag always scrolls the page;
   - nothing moves until 8px of travel, then the axis locks: vertical = ignore the gesture, horizontal = drag the card;
   - once horizontal, a non-passive touchmove calls preventDefault, so iOS cannot start scrolling half-way through;
   - snaps open past 40% of the action width or faster than 0.3px/ms; one card open at a time; a tap elsewhere or any scroll
     closes it. No scroll-snap, no library, and the card's own buttons always do the same things.
   Markup: .tb-sw[data-key] > .tb-under (the actions) + .tb-card */

const LOCK = 8;

export function createSwipe(root) {
  let open = null;
  let g = null;
  let swallow = 0;

  const width = (wrap) => wrap.querySelector('.tb-under').offsetWidth;

  function setOpen(wrap, yes) {
    const card = wrap.querySelector('.tb-card');
    const under = wrap.querySelector('.tb-under');
    wrap.classList.remove('dragging');
    card.style.transform = yes ? 'translate3d(' + (-width(wrap)) + 'px,0,0)' : '';
    wrap.classList.toggle('open', yes);
    under.inert = !yes;
    if (yes) open = wrap;
    else if (open === wrap) open = null;
  }

  const close = () => { if (open) setOpen(open, false); };

  function down(e) {
    const card = e.target.closest('.tb-card');
    if (!card || !root.contains(card) || !e.isPrimary || e.button > 0) return;
    const wrap = card.parentElement;
    if (!wrap.querySelector('.tb-under').childElementCount) return;
    g = { id: e.pointerId, wrap, card, x: e.clientX, y: e.clientY, base: open === wrap ? -width(wrap) : 0, axis: null, tx: 0, trail: [[e.timeStamp, e.clientX]] };
    swallow = 0;
  }

  function lock(dx, dy) {
    if (Math.max(Math.abs(dx), Math.abs(dy)) < LOCK) return;
    if (Math.abs(dy) >= Math.abs(dx)) { g = null; return; }
    g.axis = 'x';
    if (open && open !== g.wrap) close();
    g.wrap.classList.add('dragging');
    try { g.card.setPointerCapture(g.id); } catch (e) { /* the pointer already ended */ }
  }

  function move(e) {
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x;
    if (!g.axis) lock(dx, e.clientY - g.y);
    if (!g || !g.axis) return;
    e.preventDefault();
    const w = width(g.wrap);
    let tx = g.base + dx;
    if (tx > 0) tx = 0;
    if (tx < -w) tx = -w + (tx + w) * 0.2;
    g.tx = tx;
    g.trail.push([e.timeStamp, e.clientX]);
    if (g.trail.length > 6) g.trail.shift();
    g.card.style.transform = 'translate3d(' + tx + 'px,0,0)';
  }

  function touchmove(e) {
    if (g && g.axis === 'x' && e.cancelable) e.preventDefault();
  }

  function up(e) {
    if (!g || e.pointerId !== g.id) return;
    const s = g;
    g = null;
    if (!s.axis) {
      if (s.base) { setOpen(s.wrap, false); swallow = Date.now() + 400; }
      return;
    }
    swallow = Date.now() + 400;
    const recent = s.trail.filter((p) => e.timeStamp - p[0] <= 100);
    const from = recent.length > 1 ? recent[0] : null;
    const v = from ? (e.clientX - from[1]) / Math.max(1, e.timeStamp - from[0]) : 0;
    const yes = v < -0.3 ? true : v > 0.3 ? false : -s.tx > width(s.wrap) * 0.4;
    setOpen(s.wrap, yes);
  }

  function cancel(e) {
    if (!g || e.pointerId !== g.id) return;
    const s = g;
    g = null;
    setOpen(s.wrap, !!s.base);
  }

  /* the click that follows a drag (or a tap that only closed the card) must not press the button under the finger */
  function click(e) {
    if (Date.now() < swallow && e.target.closest('.tb-card')) { e.preventDefault(); e.stopPropagation(); }
    swallow = 0;
  }

  const outside = (e) => { if (open && !open.contains(e.target)) close(); };
  const scrolled = () => { if (open && !g) close(); };

  root.addEventListener('pointerdown', down);
  root.addEventListener('pointermove', move);
  root.addEventListener('pointerup', up);
  root.addEventListener('pointercancel', cancel);
  root.addEventListener('touchmove', touchmove, { passive: false });
  root.addEventListener('click', click, true);
  document.addEventListener('pointerdown', outside, true);
  addEventListener('scroll', scrolled, { capture: true, passive: true });

  return {
    close,
    busy: () => !!(g || open),
    destroy() {
      root.removeEventListener('pointerdown', down);
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerup', up);
      root.removeEventListener('pointercancel', cancel);
      root.removeEventListener('touchmove', touchmove);
      root.removeEventListener('click', click, true);
      document.removeEventListener('pointerdown', outside, true);
      removeEventListener('scroll', scrolled, { capture: true });
    }
  };
}
