/* Quiet text chips that open a short list (price grouping and view, size unit). */

import { esc, on } from '../core/dom.js';
import { ICON } from '../core/icons.js';

/* groups: [[title, [[value, label, pressed]]]] */
export function menuHtml(key, label, text, groups) {
  return '<div class="bk-menu"><button type="button" class="bk-chip" aria-expanded="false" aria-label="' + esc(label + ': ' + text) + '" title="' + esc(label) + '"><span>' + esc(text) + '</span>' + ICON.chev + '</button>'
    + '<div class="bk-pop" role="group" aria-label="' + esc(label) + '" hidden>' + groups.map(([title, items]) => '<span class="bk-pt">' + esc(title) + '</span>'
      + items.map(([value, name, pressed]) => '<button type="button" data-pick="' + key + '" data-val="' + esc(value) + '" aria-pressed="' + !!pressed + '">' + esc(name) + '</button>').join('')).join('') + '</div></div>';
}

/* Opens and closes the menus inside root and calls onPick(key, value). Returns a cleanup. */
export function bindMenus(root, onPick) {
  const close = (keep) => root.querySelectorAll('.bk-menu').forEach((m) => {
    if (m === keep) return;
    m.lastElementChild.hidden = true;
    m.firstElementChild.setAttribute('aria-expanded', 'false');
  });
  const outside = (e) => close(e.target.closest ? e.target.closest('.bk-menu') : null);
  const key = (e) => {
    const open = e.key === 'Escape' && root.querySelector('.bk-chip[aria-expanded=true]');
    if (!open) return;
    e.stopPropagation();
    close();
    open.focus();
  };
  document.addEventListener('pointerdown', outside, true);
  root.addEventListener('keydown', key);
  const offs = [
    on(root, 'click', '.bk-chip', (e, b) => {
      const pop = b.nextElementSibling;
      close(b.parentElement);
      pop.hidden = !pop.hidden;
      b.setAttribute('aria-expanded', String(!pop.hidden));
    }),
    on(root, 'click', '[data-pick]', (e, b) => { close(); onPick(b.dataset.pick, b.dataset.val); })
  ];
  return () => { document.removeEventListener('pointerdown', outside, true); root.removeEventListener('keydown', key); offs.forEach((f) => f()); };
}
