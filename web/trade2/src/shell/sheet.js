/* One sheet component for everything (spec §10.4, §6.3). Phone: a bottom sheet, height = content, at most 100dvh - 48px.
   Desktop: a centred dialog. Both trap focus, close on Escape and lock the page scroll. Sheets stack one level deep: a second
   sheet (leverage, confirm, TP / SL editor) opens on top with a darker backdrop.

   Gestures (iPhone-safe): drag to dismiss ONLY from the handle and the header (touch-action:none there), never from the body,
   so sliders and inputs never fight the sheet. Dismiss past 30% of the height or faster than 0.5px/ms; otherwise snap back.
   Keyboard: while an input is focused, visualViewport tells us the keyboard height; the sheet sits above it and the focused
   field is scrolled into view inside the body (overscroll-behavior: contain).

   openSheet(ctx, { title, mount, opts, body, onClose, wide, drop }) -> close()
     drop   an element: the sheet is a full-width drop-down under it (no header) instead of a bottom sheet
   In the landscape chart a phone sheet is a 360px panel on the right (spec §10.8). A route change closes every sheet.
     mount  a mount name (e.g. 'ticket') or a function (el, ctx, opts) -> cleanup; opts.close() closes the sheet
     body   HTML string instead of a mount */

import { esc, h, trapFocus } from '../core/dom.js';
import { ICON } from '../core/icons.js';

const stack = [];

/* iOS ignores overflow:hidden for touch scrolling: stop touch moves on the backdrop and on anything that cannot scroll. */
function guardTouch(e) {
  if (e.target.closest('input[type=range]')) return;
  const body = e.target.closest('.t2-sbody');
  if (body && body.scrollHeight > body.clientHeight + 1) return;
  if (e.cancelable) e.preventDefault();
}

export function closeSheets() {
  for (const s of [...stack].reverse()) s.close();
}
addEventListener('hashchange', closeSheets);

/* Back closes the top sheet instead of leaving the screen. The whole stack shares ONE history entry, pushed with the same
   address when the first sheet opens ({ t2sheet: 1 }), so the hash router never sees it:
   - Back (popstate at the same address) closes the top sheet; if a lower sheet is still open, the entry is pushed again.
   - Closing the last sheet any other way (X, Esc, swipe, a button) removes the entry with history.back() one task later,
     unless a new sheet opened in the meantime (it takes the entry over). That popstate is skipped.
   - A route change from inside a sheet replaces the entry (router.go and the link guard below), so no dead entry is left.
   - After a refresh the restored entry has no sheet; it is cleared at boot. */
let histUrl = null;
let skipPops = 0;
const ownEntry = () => !!(history.state && history.state.t2sheet);
function pushEntry() {
  try {
    history.pushState({ ...(history.state || {}), t2sheet: 1 }, '');
    histUrl = location.href;
  } catch (e) { histUrl = null; }
}
function dropEntryLater() {
  setTimeout(() => {
    if (stack.length || !ownEntry() || location.href !== histUrl) return;
    skipPops++;
    history.back();
  }, 0);
}
addEventListener('popstate', () => {
  if (skipPops) { skipPops--; return; }
  if (!stack.length || location.href !== histUrl) return;
  stack[stack.length - 1].close(true);
  if (stack.length) pushEntry();
});
if (ownEntry()) {
  try { history.replaceState(null, ''); } catch (e) { /* a frame with no address */ }
}

function watchViewport(on1) {
  const vv = window.visualViewport;
  if (!vv) return;
  const f = on1 ? 'addEventListener' : 'removeEventListener';
  vv[f]('resize', onViewport);
  vv[f]('scroll', onViewport);
}

function onViewport() {
  const top = stack[stack.length - 1];
  if (!top || !window.visualViewport) return;
  const vv = window.visualViewport;
  const kb = Math.max(0, innerHeight - vv.height - vv.offsetTop);
  top.sheet.style.setProperty('--kb', kb + 'px');
  top.sheet.classList.toggle('kb', kb > 0);
  const f = document.activeElement;
  if (kb && f && top.sheet.contains(f) && /^(INPUT|TEXTAREA|SELECT)$/.test(f.tagName)) f.scrollIntoView({ block: 'center' });
}

export function openSheet(ctx, { title = '', mount = null, opts = {}, body = '', onClose = null, wide = false, drop = null } = {}) {
  const phone = ctx.store.get().layout === 'phone';
  const level = stack.length;
  const side = !drop && phone && document.documentElement.classList.contains('t2-landon');
  const id = 'sh' + Math.random().toString(36).slice(2, 8);
  const wrap = h('<div class="t2-scrim' + (level ? ' l2' : '') + '" data-open="0"><div class="t2-sheet ' + (drop ? 'drop' : side ? 'side' : phone ? 'bottom' : 'dialog') + (wide ? ' wide' : '') + '" role="dialog" aria-modal="true" aria-labelledby="' + id + '">'
    + '<div class="t2-drag">' + (phone && !side && !drop ? '<div class="t2-grab" aria-hidden="true"><span></span></div>' : '')
    + '<div class="t2-shead"><h2 id="' + id + '">' + esc(title).replace(/[A-Z0-9]+-USD/g, '<span class="t2-nw">$&</span>') + '</h2><span class="t2-shx" data-shx></span><button class="t2-x" data-close aria-label="Close">' + ICON.close + '</button></div></div>'
    + '<div class="t2-sbody"></div></div></div>');
  const sheet = wrap.firstElementChild;
  const bodyEl = sheet.querySelector('.t2-sbody');
  /* a drop-down hangs under its anchor, which stays clear of the backdrop (a tap on it closes too) */
  if (drop) {
    wrap.classList.add('drop');
    wrap.style.setProperty('--drop', Math.round(drop.getBoundingClientRect().bottom) + 'px');
  }
  document.body.appendChild(wrap);
  document.documentElement.classList.add('t2-locked');

  let closed = false;
  let cleanup = () => {};
  const entry = { sheet, close: (fromBack) => close(fromBack) };
  if (!stack.length && !(ownEntry() && location.href === histUrl)) pushEntry();
  stack.push(entry);
  if (stack.length === 1) watchViewport(true);
  if (phone) wrap.addEventListener('touchmove', guardTouch, { passive: false });
  const mopts = { variant: 'sheet', ...opts, close: () => close(), headerSlot: sheet.querySelector('[data-shx]') };
  if (typeof mount === 'string') cleanup = ctx.mounts.run(mount, bodyEl, ctx, mopts);
  else if (typeof mount === 'function') cleanup = mount(bodyEl, ctx, mopts) || (() => {});
  else bodyEl.innerHTML = body;
  const release = trapFocus(sheet);
  requestAnimationFrame(() => {
    wrap.dataset.open = '1';
    dispatchEvent(new Event('t2:sheet'));
    const f = sheet.querySelector('[autofocus]') || sheet.querySelector('.t2-x');
    if (f) f.focus({ preventScroll: true });
  });

  function close(fromBack) {
    if (closed) return;
    closed = true;
    wrap.dataset.open = '0';
    dispatchEvent(new Event('t2:sheet'));
    document.removeEventListener('keydown', onKey, true);
    const i = stack.indexOf(entry);
    if (i >= 0) stack.splice(i, 1);
    if (!stack.length) watchViewport(false);
    if (!stack.length && fromBack !== true) dropEntryLater();
    if (document.activeElement && sheet.contains(document.activeElement)) document.activeElement.blur();
    const done = () => {
      try { cleanup(); } catch (e) { console.error(e); }
      wrap.remove();
      if (!stack.length) document.documentElement.classList.remove('t2-locked');
      release();
      if (onClose) onClose();
    };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) done(); else setTimeout(done, 200);
  }
  function onKey(e) {
    if (e.key === 'Escape' && stack[stack.length - 1] === entry) { e.stopPropagation(); e.preventDefault(); close(); }
  }
  document.addEventListener('keydown', onKey, true);
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap || e.target.closest('.t2-x')) close();
    /* a link to another screen replaces the sheet's history entry, so Back from that screen returns to the trade screen */
    const a = e.target.closest('a[href^="#/"]');
    if (a && !e.defaultPrevented && ownEntry() && location.href === histUrl) {
      e.preventDefault();
      location.replace(a.getAttribute('href'));
    }
  });
  sheet.addEventListener('focusin', () => setTimeout(onViewport, 300));
  sheet.addEventListener('focusout', () => setTimeout(onViewport, 100));

  if (phone && !side && !drop) {
    const drag = sheet.querySelector('.t2-drag');
    let y0 = null;
    let t0 = 0;
    let dy = 0;
    drag.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button,a,input,select')) return;
      y0 = e.clientY;
      t0 = performance.now();
      dy = 0;
      drag.setPointerCapture(e.pointerId);
      sheet.style.transition = 'none';
    });
    drag.addEventListener('pointermove', (e) => {
      if (y0 == null) return;
      dy = Math.max(0, e.clientY - y0);
      sheet.style.transform = 'translate3d(0,' + dy + 'px,0)';
    });
    const end = () => {
      if (y0 == null) return;
      y0 = null;
      const v = dy / Math.max(1, performance.now() - t0);
      sheet.style.transition = '';
      sheet.style.transform = '';
      if (dy > sheet.offsetHeight * 0.3 || v > 0.5) close();
    };
    drag.addEventListener('pointerup', end);
    drag.addEventListener('pointercancel', end);
  }
  return close;
}

/* Confirm dialog / sheet: Enter confirms, Esc cancels, focus starts on the confirm button.
   confirm(ctx, { title, body, yes, no, tone: 'buy' | 'sell' | 'no' | '', onYes }) */
export function openConfirm(ctx, { title, body = '', yes = 'Confirm', no = 'Cancel', tone = '', onYes } = {}) {
  const cls = tone === 'buy' ? 'buy' : tone === 'sell' || tone === 'no' ? 'sell' : 'pri';
  return openSheet(ctx, {
    title,
    mount: (el, c, o) => {
      el.innerHTML = '<div class="t2-confirm"><div class="t2-cbody">' + body + '</div><div class="t2-cbtn"><button class="btn" data-no>' + esc(no) + '</button><button class="btn ' + cls + '" data-yes autofocus>' + esc(yes) + '</button></div></div>';
      const y = el.querySelector('[data-yes]');
      const key = (e) => { if (e.key === 'Enter' && document.activeElement && el.contains(document.activeElement) && document.activeElement.tagName !== 'BUTTON') { e.preventDefault(); y.click(); } };
      el.addEventListener('keydown', key);
      el.querySelector('[data-no]').addEventListener('click', () => o.close());
      y.addEventListener('click', () => { o.close(); if (onYes) onYes(); });
      return () => el.removeEventListener('keydown', key);
    }
  });
}
