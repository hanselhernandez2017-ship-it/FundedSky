/* Mount registry. The shell's HTML has empty slots like <section data-mount="chart" data-variant="phone">; mountSlots() finds
   them and calls the area's mount function:

     mount(el, ctx, opts) -> cleanup function (or nothing)
       el    the slot element; the area owns its innerHTML and classes it adds
       ctx   { engine, store, router, fmt, sheet, toast, market(id), account(), mounts, links }
       opts  { variant } from data-variant ('' on desktop, 'phone', 'page', ...), plus any data-* on the slot

   Each area's index.js exports MOUNTS = { name: fn }. main.js merges them, so a lane only edits its own folder.
   A slot whose name has no mount yet shows a dashed placeholder with its name. */

import { esc } from './dom.js';

export function createMounts(...groups) {
  const all = Object.assign({}, ...groups);
  return {
    names: () => Object.keys(all),
    has: (n) => typeof all[n] === 'function',
    run(name, el, ctx, opts) {
      const fn = all[name];
      if (typeof fn !== 'function') {
        el.innerHTML = '<div class="stub">' + esc(name) + ' (not built yet)</div>';
        return () => { el.innerHTML = ''; };
      }
      try {
        const r = fn(el, ctx, opts || {});
        return typeof r === 'function' ? r : (r && typeof r.destroy === 'function' ? () => r.destroy() : () => {});
      } catch (e) {
        console.error('mount ' + name + ' failed', e);
        el.innerHTML = '<div class="stub">' + esc(name) + ' could not load</div>';
        return () => {};
      }
    }
  };
}

/* Mounts every [data-mount] inside root (not nested inside another slot; filter(el) can skip more). Returns one cleanup for all of them. */
export function mountSlots(root, ctx, filter = null) {
  const slots = [...root.querySelectorAll('[data-mount]')].filter((el) => {
    const outer = el.parentElement.closest('[data-mount]');
    return (!outer || outer === root || !root.contains(outer)) && (!filter || filter(el));
  });
  const undo = [];
  for (const el of slots) {
    el.dataset.mounted = '1';
    const opts = { ...el.dataset };
    delete opts.mount;
    delete opts.mounted;
    opts.variant = el.dataset.variant || '';
    undo.push(ctx.mounts.run(el.dataset.mount, el, ctx, opts));
  }
  return () => {
    while (undo.length) {
      try { undo.pop()(); } catch (e) { console.error(e); }
    }
    for (const el of slots) delete el.dataset.mounted;
  };
}
