/* Small DOM helpers shared by every area. No framework: areas render HTML strings into their mount element and update the
   parts that change often (prices, sizes) in place, so inputs keep focus. */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);
}

/* One element from an HTML string. */
export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

/* Delegated listener: fn(event, matchedElement). Returns a function that removes it. */
export function on(root, type, sel, fn, opts) {
  const l = (e) => {
    const t = e.target && e.target.closest ? e.target.closest(sel) : null;
    if (t && root.contains(t)) fn(e, t);
  };
  root.addEventListener(type, l, opts);
  return () => root.removeEventListener(type, l, opts);
}

/* Runs fn at most once per animation frame with the latest arguments. */
export function rafThrottle(fn) {
  let queued = false;
  let args = null;
  return (...a) => {
    args = a;
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      fn(...args);
    });
  };
}

/* Sets textContent only when it changed (cheap to call on every tick). */
export function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

/* Collects cleanup functions; call .run() once to undo everything. */
export function cleanups() {
  const list = [];
  return {
    add(fn) { if (typeof fn === 'function') list.push(fn); return fn; },
    run() { while (list.length) { try { list.pop()(); } catch (e) { console.error(e); } } }
  };
}

/* Keeps keyboard focus inside el (dialogs and sheets). Returns a function that releases it. */
export function trapFocus(el) {
  const sel = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea,[tabindex]:not([tabindex="-1"])';
  const prev = document.activeElement;
  const key = (e) => {
    if (e.key !== 'Tab') return;
    const f = [...el.querySelectorAll(sel)].filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    const first = f[0];
    const last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  el.addEventListener('keydown', key);
  return () => {
    el.removeEventListener('keydown', key);
    const now = document.activeElement;
    /* only give focus back if nothing else (a newer sheet) has taken it */
    if (prev && prev.focus && (!now || now === document.body || el.contains(now))) prev.focus({ preventScroll: true });
  };
}
