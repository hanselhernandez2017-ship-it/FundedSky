/* Desktop tables splitter (spec §3.1, P1): drag or use the arrow keys to set the tables height (--tbh, 180-480px, default 252).
   Saved in the store key 'panes'. Double-click resets. Areas that need to redraw on resize listen for the 't2:resize' event. */

const MIN = 180;
const MAX = 480;
const DEF = 252;

export function initResize(main, store) {
  const hdl = main && main.querySelector('[data-resize="tbh"]');
  if (!hdl) return () => {};
  const get = () => ((store.get().panes || {}).tbh) || (innerHeight < 820 ? MIN + 20 : DEF);
  const apply = (v) => main.style.setProperty('--tbh', v + 'px');
  const set = (v) => {
    const c = Math.max(MIN, Math.min(MAX, Math.round(v)));
    apply(c);
    store.set({ panes: { ...(store.get().panes || {}), tbh: c } });
    dispatchEvent(new Event('t2:resize'));
  };
  apply(get());
  let start = null;
  const down = (e) => { start = { y: e.clientY, v: get() }; hdl.setPointerCapture(e.pointerId); hdl.classList.add('on'); };
  const move = (e) => { if (start) set(start.v - (e.clientY - start.y)); };
  const up = () => { start = null; hdl.classList.remove('on'); };
  const key = (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    set(get() + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 40 : 10));
  };
  const reset = () => set(DEF);
  const ev = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up], ['keydown', key], ['dblclick', reset]];
  ev.forEach(([t, f]) => hdl.addEventListener(t, f));
  return () => ev.forEach(([t, f]) => hdl.removeEventListener(t, f));
}
