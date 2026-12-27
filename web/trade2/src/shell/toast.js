/* Toasts (spec §11): bottom-right on desktop above the footer, under the sticky header on phone. At most 3. A 3px side-colour
   bar, a Title Case title and a mono detail line. Polite live region; errors use an assertive one and stay until closed.
   toast({ title, body, tone: 'ok' | 'no' | 'wa' | 'sk' | '', ms, key, action: { label, onClick } }) -> dismiss(). A toast with the
   same key replaces the older one (used to aggregate partial fills into one toast). An action (Undo) is a button that runs once
   and closes the toast; such a toast stays 8s, and does not time out while the pointer or the focus is on it. */

import { esc } from '../core/dom.js';
import { ICON } from '../core/icons.js';

let host = null;
let hostErr = null;

function hosts() {
  if (!host) {
    host = document.createElement('div');
    host.className = 't2-toasts';
    host.setAttribute('aria-live', 'polite');
    hostErr = document.createElement('div');
    hostErr.className = 'sr';
    hostErr.setAttribute('aria-live', 'assertive');
    document.body.append(host, hostErr);
  }
}

export function toast({ title, body = '', tone = '', ms, key = '', action = null } = {}) {
  hosts();
  if (key) host.querySelectorAll('[data-key="' + CSS.escape(key) + '"]').forEach((x) => x.remove());
  const el = document.createElement('div');
  el.className = 't2-toast ' + tone;
  if (key) el.dataset.key = key;
  el.innerHTML = '<div><b>' + esc(title) + '</b>' + (body ? '<p class="num">' + esc(body) + '</p>' : '') + '</div>' + (action ? '<button type="button" class="t2-tact">' + esc(action.label) + '</button>' : '') + '<button type="button" class="t2-tx" aria-label="Dismiss">' + ICON.close + '</button>';
  host.prepend(el);
  const max = document.documentElement.classList.contains('t2-phone') ? 2 : 3;
  while (host.children.length > max) host.lastElementChild.remove();
  if (tone === 'no') hostErr.textContent = title + '. ' + body;
  const kill = () => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 150);
  };
  el.querySelector('.t2-tx').addEventListener('click', kill);
  let timer = null;
  const arm = () => { clearTimeout(timer); if (tone !== 'no') timer = setTimeout(kill, ms || (action ? 8000 : 4000)); };
  if (action) {
    el.querySelector('.t2-tact').addEventListener('click', () => { clearTimeout(timer); el.remove(); action.onClick(); }, { once: true });
    const hold = () => clearTimeout(timer);
    el.addEventListener('pointerenter', hold);
    el.addEventListener('focusin', hold);
    el.addEventListener('pointerleave', arm);
    el.addEventListener('focusout', arm);
  }
  arm();
  return kill;
}
