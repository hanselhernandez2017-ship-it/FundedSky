/* One way for any area to tell the trader something happened (fill, TP/SL hit, rule warning, price alert).
   Areas call notify(kind, data); the shell listens (shell/notify-ui.js) and shows the toast, plays the sound and,
   if allowed, a system notification. Kinds: 'fill' | 'tpsl' | 'rule' | 'alert' | 'liq' | 'info'.
   data: { title, body?, tone?: 'up'|'dn'|'wa'|'', market?, silent?: bool } */
export function notify(kind, data = {}) {
  try { window.dispatchEvent(new CustomEvent('t2:notify', { detail: { kind, ...data, at: Date.now() } })); } catch (e) { console.error(e); }
}

export function onNotify(fn) {
  const h = (e) => fn(e.detail);
  window.addEventListener('t2:notify', h);
  return () => window.removeEventListener('t2:notify', h);
}
