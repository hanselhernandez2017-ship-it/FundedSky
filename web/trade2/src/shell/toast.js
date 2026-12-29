/* Toasts (spec §11): bottom-right on desktop above the footer, under the sticky header on phone. At most 3. A 3px side-colour
   bar, a Title Case title and a detail line with its figures in mono. Polite live region; errors use an assertive one, stay 8s and are
   cleared by an account switch (clearErrors), so one is never read as being about the next account.
   toast({ title, body, tone: 'ok' | 'no' | 'wa' | 'sk' | '', ms, key, action: { label, onClick } }) -> dismiss(). A toast with the
   same key replaces the older one (used to aggregate partial fills into one toast). lines: [{ name, text, tone: 'ok' | 'wa' }] per account (Copy
   Trading results); link: { label, onClick }, a text button under them. An action (Undo) is a button that runs once
   and closes the toast; such a toast stays 8s. Neither it nor an error times out while the pointer or the focus is on it. */

import { scrub } from '../core/format.js';
import { esc } from '../core/dom.js';
import { ICON } from '../core/icons.js';

let host = null;
let hostErr = null;
let watch = 0;
let squeezed = null;

function unsqueeze() {
  if (squeezed) squeezed.style.maxHeight = '';
  squeezed = null;
}

/* Phone: the toasts keep off an open bottom sheet (above it; a tall sheet is made shorter while they show, and only when
   that would leave too little of it they sit under its header) and of the rule banner under the sticky header. Re-checked while a toast is up: sheets grow and the page scrolls. */
function place() {
  if (!host) return;
  if (!host.firstChild) { clearInterval(watch); watch = 0; host.style.top = ''; unsqueeze(); return; }
  if (!watch) watch = setInterval(place, 250);
  const root = document.documentElement.classList;
  let top = '';
  if (root.contains('t2-phone') && !root.contains('t2-landon')) {
    host.style.top = '';
    const base = parseFloat(getComputedStyle(host).top) || 0;
    const high = host.offsetHeight;
    const sheet = [...document.querySelectorAll('.t2-scrim[data-open="1"] .t2-sheet.bottom')].pop();
    if (squeezed && squeezed !== sheet) unsqueeze();
    if (sheet) {
      const room = innerHeight - (parseFloat(getComputedStyle(sheet).bottom) || 0) - high - 8;
      const short = sheet.offsetHeight > room;
      if (short && room >= 280) { squeezed = sheet; sheet.style.maxHeight = room + 'px'; }
      const at = innerHeight - (parseFloat(getComputedStyle(sheet).bottom) || 0) - sheet.offsetHeight;
      const above = Math.min(base, at - high - 4);
      top = (above >= 4 ? above : at + sheet.querySelector('.t2-drag').offsetHeight + 4) + 'px';
    } else {
      const banner = document.querySelector('.ac-bslot.ph:not([hidden]) .ac-banner');
      const r = banner && banner.getBoundingClientRect();
      if (r && r.height && r.bottom > base - 4 && r.top < base + high + 4) top = r.bottom + 4 + 'px';
    }
  }
  host.style.top = top;
}

function hosts() {
  if (!host) {
    host = document.createElement('div');
    host.className = 't2-toasts';
    host.setAttribute('aria-live', 'polite');
    hostErr = document.createElement('div');
    hostErr.className = 'sr';
    hostErr.setAttribute('aria-live', 'assertive');
    document.body.append(host, hostErr);
    new MutationObserver(place).observe(host, { childList: true });
    addEventListener('scroll', place, { passive: true });
    addEventListener('resize', place);
    addEventListener('t2:sheet', place);
  }
}

/* Refusals and warnings belong to the account they were raised on. Keyed notices (rules, fills, alerts) name theirs and stay. */
export function clearErrors() {
  if (host) host.querySelectorAll('.t2-toast.no:not([data-key]), .t2-toast.wa:not([data-key])').forEach((x) => x.remove());
}

/* a sentence stays in the UI font; only its figures are mono (the text is split first, so escaping adds no digits to wrap) */
const detail = (s) => String(s).split(/((?<![A-Za-z0-9])[+\u2212-]?\$?\d+(?:[.,]\d+)*%?(?![A-Za-z0-9]))/).map((x, i) => (i % 2 ? '<span class="num">' + esc(x) + '</span>' : esc(x))).join('');

export function toast({ title, body = '', tone = '', ms, key = '', action = null, lines = null, note = '', link = null } = {}) {
  title = scrub(title);
  body = scrub(body);
  note = scrub(note);
  hosts();
  if (key) host.querySelectorAll('[data-key="' + CSS.escape(key) + '"]').forEach((x) => x.remove());
  const el = document.createElement('div');
  el.className = 't2-toast ' + tone;
  if (key) el.dataset.key = key;
  const rows = lines && lines.length ? '<ul class="t2-tlines">' + lines.map((l) => '<li class="' + (l.tone || '') + '"><i aria-hidden="true"></i><span class="num">' + esc(l.name) + '</span><span>' + detail(l.text) + '</span></li>').join('') + '</ul>' : '';
  el.innerHTML = '<div><b>' + esc(title) + '</b>' + (body ? '<p>' + detail(body) + '</p>' : '') + rows + (note ? '<p>' + esc(note) + '</p>' : '') + (link ? '<button type="button" class="t2-tlink">' + esc(link.label) + '</button>' : '') + '</div>' + (action ? '<button type="button" class="t2-tact">' + esc(action.label) + '</button>' : '') + '<button type="button" class="t2-tx" aria-label="Dismiss">' + ICON.close + '</button>';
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
  const arm = () => { clearTimeout(timer); timer = setTimeout(kill, ms || (action || link || lines || tone === 'no' ? 8000 : 4000)); };
  if (link) el.querySelector('.t2-tlink').addEventListener('click', () => { el.remove(); link.onClick(); }, { once: true });
  if (action) {
    el.querySelector('.t2-tact').addEventListener('click', () => { clearTimeout(timer); el.remove(); action.onClick(); }, { once: true });
  }
  if (action || link || tone === 'no') {
    const hold = () => clearTimeout(timer);
    el.addEventListener('pointerenter', hold);
    el.addEventListener('focusin', hold);
    el.addEventListener('pointerleave', arm);
    el.addEventListener('focusout', arm);
  }
  arm();
  return kill;
}
