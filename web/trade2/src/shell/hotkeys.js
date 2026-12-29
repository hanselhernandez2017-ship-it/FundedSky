/* Keyboard shortcuts: the list of actions, their default keys, how a key press is read and what a new binding may be. No DOM
   and no imports, so tools/qa/trade2_pro_tools.test.js runs it in Node. Used by keys.js, trade-keys.js and shortcuts.js.
   A binding is text such as 'Shift+B', 'Shift+Alt+X', 'Ctrl+K' or '/'; '' is off. Ctrl also means ⌘ on a Mac.
   Only the trader's changes are kept (prefs.hotkeys = { actionId: binding }), so defaults stay defaults. */

/* [id, label, default, group]. group 'order' works only with Trading Hotkeys on and needs Shift or Alt. */
const LIST = [
  ['buy', 'Buy At Market, At The Ticket Size', 'Shift+B', 'order'],
  ['sell', 'Sell At Market, At The Ticket Size', 'Shift+S', 'order'],
  ['close', 'Close This Market\u2019s Position', 'Shift+C', 'order'],
  ['cancel', 'Cancel All Orders On This Market', 'Shift+X', 'order'],
  ['flatten', 'Close All: Cancel All Orders And Close All Positions (Always Asks)', 'Shift+Alt+A', 'order'],
  ['reverse', 'Reverse This Market\u2019s Position', '', 'order'],
  ['breakeven', 'Move This Market\u2019s Stop To Break-Even', '', 'order'],
  ['search', 'Search Markets', '/', 'view'],
  ['search2', 'Search Markets (Second Key)', 'Ctrl+K', 'view'],
  ['search3', 'Search Markets (Third Key)', 'Ctrl+/', 'view'],
  ['leverage', 'Open Leverage', 'Alt+L', 'view'],
  ['pnl', 'Hide Or Show P&L Values', 'Ctrl+H', 'view'],
  ['tf:1m', 'Chart Timeframe 1m', 'Shift+1', 'view'],
  ['tf:5m', 'Chart Timeframe 5m', 'Shift+2', 'view'],
  ['tf:15m', 'Chart Timeframe 15m', 'Shift+3', 'view'],
  ['tf:1h', 'Chart Timeframe 1h', 'Shift+4', 'view'],
  ['tf:4h', 'Chart Timeframe 4h', 'Shift+5', 'view'],
  ['tf:1d', 'Chart Timeframe 1D', '', 'view']
];
export const ACTIONS = LIST.map(([id, label, def, group]) => ({ id, label, def, group }));
export const action = (id) => ACTIONS.find((a) => a.id === id) || null;

const MODS = ['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock'];

/* the binding a key press stands for; '' while only modifiers are down. With Alt held a Mac types another character, so the
   physical key is read then; '/' and '?' are read as typed (some layouts need Shift for them). */
export function combo(e) {
  const key = String(e.key || '');
  const code = String(e.code || '');
  if (!key || MODS.includes(key) || (key === 'Dead' && !e.altKey)) return '';
  const phys = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(code);
  let base = key;
  let shift = !!e.shiftKey;
  if (e.altKey && phys) base = phys[1] || phys[2];
  else if (key === '/' || key === '?') shift = false;
  else if (/^[a-z]$/i.test(key)) base = key.toUpperCase();
  else if (/^Digit[0-9]$/.test(code)) base = code.slice(5);
  else if (key === ' ') base = 'Space';
  else if (key.length === 1) { base = key.toUpperCase(); if (!/[0-9]/.test(key)) shift = false; }
  return (e.ctrlKey || e.metaKey ? 'Ctrl+' : '') + (shift ? 'Shift+' : '') + (e.altKey ? 'Alt+' : '') + base;
}

export function parts(binding) {
  if (!binding) return [];
  const m = /^(Ctrl\+)?(Shift\+)?(Alt\+)?(.+)$/.exec(binding);
  return m.slice(1).filter(Boolean).map((x) => (x.length > 1 && x.endsWith('+') ? x.slice(0, -1) : x));
}

/* keys the app, the chart or the browser already use */
const RESERVED = {
  '?': 'it opens this list', Escape: 'it closes dialogs', Enter: 'it confirms', Tab: 'it moves between buttons', Space: 'it presses buttons',
  Delete: 'the chart uses it', Backspace: 'the chart uses it', F5: 'the browser uses it', F11: 'the browser uses it', F12: 'the browser uses it',
  'Ctrl+Z': 'the chart uses it', 'Ctrl+Shift+Z': 'the chart uses it', 'Ctrl+Y': 'the chart uses it'
};
for (const k of ['T', 'H', 'F', 'R']) { RESERVED['Alt+' + k] = 'the chart uses it'; RESERVED['Shift+Alt+' + k] = 'the chart uses it'; }
for (const k of ['A', 'C', 'F', 'L', 'N', 'P', 'Q', 'R', 'S', 'T', 'V', 'W', 'X']) RESERVED['Ctrl+' + k] = 'the browser uses it';
for (const k of ['C', 'I', 'J', 'N', 'R', 'T', 'W']) RESERVED['Ctrl+Shift+' + k] = 'the browser uses it';

export function reserved(binding) {
  if (/^(Ctrl\+)?(Shift\+)?(Alt\+)?Arrow/.test(binding)) return 'the chart uses it';
  if (/^[0-9]$/.test(binding)) return 'numbers type a chart timeframe';
  return Object.prototype.hasOwnProperty.call(RESERVED, binding) ? RESERVED[binding] : '';
}

export const VALID = /^(Ctrl\+)?(Shift\+)?(Alt\+)?(F[0-9]{1,2}|Home|End|PageUp|PageDown|Insert|Space|[^+\s]|\+)$/;
const needsModifier = (a, binding) => a.group === 'order' && !/(^|\+)(Shift|Alt)\+/.test(binding);
/* whether a saved binding may be used at all */
const usable = (a, b) => b === '' || (typeof b === 'string' && VALID.test(b) && !reserved(b) && !needsModifier(a, b));

/* saved changes, cleaned: unknown actions and unusable keys are dropped */
export function sanitize(saved) {
  const out = {};
  if (!saved || typeof saved !== 'object') return out;
  for (const a of ACTIONS) if (Object.prototype.hasOwnProperty.call(saved, a.id) && usable(a, saved[a.id])) out[a.id] = saved[a.id];
  return out;
}

/* { actionId: binding } with the trader's changes on top. A changed key wins over another action's default, and a key can
   only belong to one action. */
export function bindings(saved) {
  const mine = sanitize(saved);
  const out = {};
  const used = new Set();
  const take = (a, b) => { out[a.id] = b && !used.has(b) ? b : ''; if (b) used.add(b); };
  for (const a of ACTIONS) if (a.id in mine) take(a, mine[a.id]);
  for (const a of ACTIONS) if (!(a.id in mine)) take(a, a.def);
  return out;
}

export function actionFor(map, binding) {
  if (!binding) return null;
  return ACTIONS.find((a) => map[a.id] === binding) || null;
}

/* can `id` take `binding`? -> null, or { type: 'modifier' | 'reserved' | 'used', with?, text } */
export function check(saved, id, binding) {
  const a = action(id);
  const why = reserved(binding);
  if (why) return { type: 'reserved', text: parts(binding).join(' + ') + ' can\u2019t be used: ' + why + '.' };
  if (needsModifier(a, binding)) return { type: 'modifier', text: 'Order keys need Shift or Alt, so a single key never sends an order.' };
  if (!VALID.test(binding)) return { type: 'reserved', text: 'That key can\u2019t be used.' };
  const other = actionFor(bindings(saved), binding);
  if (other && other.id !== id) return { type: 'used', with: other.id, text: parts(binding).join(' + ') + ' is already used by \u201c' + other.label + '\u201d.' };
  return null;
}

/* the changes to save after `id` takes `binding`; an action that had it is turned off */
export function assign(saved, id, binding) {
  const out = sanitize(saved);
  const other = actionFor(bindings(out), binding);
  if (other && other.id !== id) out[other.id] = '';
  if (action(id).def === binding) delete out[id];
  else out[id] = binding;
  /* drop entries that equal their default */
  for (const a of ACTIONS) if (out[a.id] === a.def) delete out[a.id];
  return out;
}
