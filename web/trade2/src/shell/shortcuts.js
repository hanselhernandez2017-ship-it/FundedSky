/* The Keyboard Shortcuts panel: every shortcut, with Change and Turn Off, conflicts shown in place. Opened by ?, the ⋯ menu and
   Trading Settings. The keys and their rules are in hotkeys.js. They are saved with the account when the engine can
   (engine.getHotkeys / saveHotkeys), and always on this device (prefs.hotkeys). */

import { esc, on } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { oneClickOn } from '../ticket/confirm.js';
import { ACTIONS, action, bindings, combo, parts, check, assign, sanitize } from './hotkeys.js';

let edits = 0;
const prefs = (ctx) => ctx.store.get().prefs || {};
const put = (ctx, map) => ctx.store.set({ prefs: { ...prefs(ctx), hotkeys: map } });

export function saveHotkeys(ctx, map) {
  edits++;
  const clean = sanitize(map);
  put(ctx, clean);
  if (!ctx.engine.saveHotkeys || !ctx.store.get().session.signedIn) return;
  const failed = () => ctx.toast({ title: 'Shortcuts Saved On This Device Only', body: 'They could not be saved to your account. Change one again later to retry.', tone: 'wa', key: 'hotkeys' });
  ctx.engine.saveHotkeys(clean).then((ok) => { if (!ok) failed(); }, failed);
}

/* signed in: the account's saved keys replace this device's (none saved: the defaults) */
export function loadHotkeys(ctx) {
  if (!ctx.engine.getHotkeys || !ctx.store.get().session.signedIn) return;
  const at = edits;
  ctx.engine.getHotkeys().then((map) => {
    if (map && at === edits) put(ctx, sanitize(map));
  }, (e) => console.warn(e));
}

export const kbd = (binding) => parts(binding).map((x) => '<kbd>' + esc(x) + '</kbd>').join('');

const FIXED = [
  [['A', 'Z'], 'Start Typing A Market Name'],
  [['1', '5', 'Enter'], 'Chart Timeframe: 1, 5, 15, 60, 240, 1D'],
  [['Esc'], 'Close The Top Menu, Dialog Or Sheet'],
  [['\u2191', '\u2193'], 'Resize The Tables Panel (Focus Its Edge)'],
  [['?'], 'Show This List']
];
const keyList = (list) => '<dl class="t2-keys">' + list.map(([k, l]) => '<dt>' + k.map((x) => '<kbd>' + x + '</kbd>').join('') + '</dt><dd>' + l + '</dd>').join('') + '</dl>';

const row = (a) => '<div class="t2-scrow" data-id="' + a.id + '"><span class="t2-scl">' + esc(a.label) + '</span><span class="t2-sck"><button type="button" class="t2-scbtn" data-rec></button><button type="button" class="t2-scoff" data-off title="Turn Off" aria-label="Turn off the shortcut for ' + esc(a.label) + '">' + ICON.close + '</button></span><div class="t2-scmsg" role="alert" hidden></div></div>';

function mountShortcuts(el, ctx) {
  let recording = null;
  /* { id, binding, text, replace } shown under one row */
  let problem = null;

  el.innerHTML = '<div class="t2-sc"><button type="button" class="t2-sw" role="switch" data-sctrade><span><b>Trading Hotkeys</b><span class="mu">Order keys work only while this is on</span></span><i aria-hidden="true"></i></button><p class="t2-mnote" data-scnote></p>'
    + '<h3 class="t2-keyh">Orders</h3>' + ACTIONS.filter((a) => a.group === 'order').map(row).join('')
    + '<h3 class="t2-keyh">Markets And Chart</h3>' + ACTIONS.filter((a) => a.group !== 'order').map(row).join('')
    + '<h3 class="t2-keyh">Fixed Keys</h3>' + keyList(FIXED)
    + '<div class="t2-scfoot"><p class="t2-mnote">No single key ever sends an order. Ctrl is \u2318 on a Mac.</p><button type="button" class="btn sm" data-screset>Reset To Defaults</button></div></div>';

  function paint() {
    const p = prefs(ctx);
    const map = bindings(p.hotkeys);
    el.querySelector('[data-sctrade]').setAttribute('aria-checked', String(!!p.tradeKeys));
    el.querySelector('[data-scnote]').textContent = !p.tradeKeys ? 'Trading Hotkeys are off, so the order keys below do nothing.' : oneClickOn(ctx) ? 'One-Click Trading is on: order keys send at once. Reverse, Close All, Flatten All and orders that need a check still ask.' : 'Order keys ask you to confirm before anything is sent.';
    for (const r of el.querySelectorAll('.t2-scrow')) {
      const id = r.dataset.id;
      const b = r.querySelector('[data-rec]');
      const value = map[id];
      const html = recording === id ? 'Press Keys\u2026' : value ? kbd(value) : '<span class="mu">Not Set</span>';
      if (b.dataset.html !== html) { b.dataset.html = html; b.innerHTML = html; }
      b.classList.toggle('on', recording === id);
      b.setAttribute('aria-label', (recording === id ? 'Press the new keys for ' : 'Change the shortcut for ') + action(id).label + (value && recording !== id ? ', now ' + parts(value).join(' ') : ''));
      r.querySelector('[data-off]').style.visibility = value ? 'visible' : 'hidden';
      const msg = r.querySelector('.t2-scmsg');
      const mine = problem && problem.id === id;
      msg.hidden = !mine;
      msg.innerHTML = mine ? '<span>' + esc(problem.text) + '</span>' + (problem.replace ? '<span class="t2-scact"><button type="button" class="btn sm" data-replace>Use It Here</button><button type="button" class="btn sm" data-keep>Keep As It Is</button></span>' : '') : '';
    }
  }

  function change(id, binding) {
    saveHotkeys(ctx, assign(prefs(ctx).hotkeys, id, binding));
    problem = null;
    paint();
  }

  function onKey(e) {
    if (!recording) return;
    if (e.key === 'Tab') { recording = null; paint(); return; }
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { recording = null; paint(); return; }
    const binding = combo(e);
    if (!binding || e.repeat) return;
    const id = recording;
    recording = null;
    const bad = check(prefs(ctx).hotkeys, id, binding);
    if (!bad) { change(id, binding); return; }
    problem = { id, binding, text: bad.text, replace: bad.type === 'used' };
    paint();
  }
  addEventListener('keydown', onKey, true);

  const rowOf = (b) => b.closest('.t2-scrow').dataset.id;
  const offs = [
    on(el, 'click', '[data-rec]', (e, b) => { const id = rowOf(b); recording = recording === id ? null : id; problem = null; b.focus(); paint(); }),
    on(el, 'click', '[data-off]', (e, b) => { recording = null; change(rowOf(b), ''); }),
    on(el, 'click', '[data-replace]', () => { if (problem) change(problem.id, problem.binding); }),
    on(el, 'click', '[data-keep]', () => { problem = null; paint(); }),
    on(el, 'click', '[data-screset]', () => { recording = null; problem = null; saveHotkeys(ctx, {}); paint(); }),
    on(el, 'click', '[data-sctrade]', () => ctx.store.set({ prefs: { ...prefs(ctx), tradeKeys: !prefs(ctx).tradeKeys } })),
    ctx.store.watch(['prefs', 'accountId'], paint)
  ];
  paint();
  return () => { removeEventListener('keydown', onKey, true); offs.forEach((f) => f()); };
}

export function openShortcuts(ctx) {
  return ctx.sheet({ title: 'Keyboard Shortcuts', mount: (el) => mountShortcuts(el, ctx) });
}
