/* One way for any area to tell the trader something happened (fill, TP/SL hit, rule warning, price alert).
   Areas call notify(kind, data); the shell listens (shell/notify-ui.js) and shows the toast, plays the sound and,
   if allowed, a system notification. Kinds: 'fill' | 'tpsl' | 'rule' | 'alert' | 'liq' | 'info'.
   data: { title, body?, tone?: 'up'|'dn'|'wa'|'', market?, silent?: bool (toast only) }
   Also, all optional: key (a later one with the same key replaces the toast), sound: 'fill'|'tp'|'sl'|'alert'|'warning' (when
   the kind's own tone is not the right one). The shell already reports the engine's own events (fills, TP / SL, rules,
   liquidation), so areas do not notify() those again. */
export function notify(kind, data = {}) {
  try { window.dispatchEvent(new CustomEvent('t2:notify', { detail: { kind, ...data, at: Date.now() } })); } catch (e) { console.error(e); }
}

export function onNotify(fn) {
  const h = (e) => fn(e.detail);
  window.addEventListener('t2:notify', h);
  return () => window.removeEventListener('t2:notify', h);
}
