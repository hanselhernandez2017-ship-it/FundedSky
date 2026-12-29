/* UI state store. One plain object; set() merges a patch and tells subscribers what changed.
   Fast-moving market data (ticks, book, candles) is NOT kept here: areas subscribe to the engine for that.

   Keys used by the shell and areas (add new keys in your area's README section, prefix area-private ones):
     layout      'desktop' | 'phone'            set by the shell from the window width
     theme       'dark' | 'light'               set by core/theme.js
     themeRev    counter, bumps when the page is shown again from the back/forward cache: canvases repaint
     screen      'trade' | 'markets' | 'portfolio' | 'account'   set by the router (phone screens; desktop is always trade)
     session     { signedIn, user }              set by main.js from engine 'session'
     market      market id, e.g. 'BTC-USD'      set by the router
     accountId   selected account id            set by accounts
     accounts    Account[] (latest snapshot)    set by main.js from engine 'accounts'
     markets     Market[] (static list)         set by main.js at boot, and again when the account's engine changes
     feed        counter, bumps with that change: areas rebuild what shows a market
     tf          chart timeframe '1m'..'1d'     chart
     phoneTab    'chart' | 'book' | 'trades' | 'info'   shell (phone)
     panes       { tbh } desktop splitter sizes  shell (saved)
     ticketSide  'buy' | 'sell'                 ticket
     ticketPrice number | null                  book sets it when a level is pressed; ticket reads and clears it
     favs        market ids starred              markets
     conn        engine status object           main.js
     prefs       { orderLines, flash, sizeUnit, tif, oneClick, oneClickAcct, oneClickMax, tradeKeys, sound:{on,fill,tpsl,rule,alert},
                   systemNotify, chartSize }  (saved). One-Click is on only while oneClick is true AND oneClickAcct is the account on
                   screen: change it through ticket/confirm.js setOneClick (one-time confirm), never by setting prefs.oneClick.
                   oneClickMax: largest One-Click opening order as a share of the starting balance (0.1-1, default 1).
                   chartSize { [market]: size } the chart's own Buy / Sell size when the ticket has none.
     templates   [{ id, name, side?, sizeMode:'usd'|'coin'|'risk', size, leverage?, tpPct?, slPct?, type }]  ticket (saved)
     alerts      [{ id, market, kind:'above'|'below'|'pnl-above'|'pnl-below', value, note?, createdAt, firedAt? }]  alerts (saved)
     tourDone    bool, the first-trade guide was finished or skipped            shell (saved)
     ticketSize  { market, accountId, side, size (base units), reduceOnly, tp, sl } | null   ticket publishes; hotkeys and the
                 chart's Buy / Sell read it through ticket/confirm.js ticketPreset (tp / sl belong to `side` only)
   Shared helpers: core/notify.js (notify(kind,data): toast, sound, system notice), core/risk.js (risk sizing). */

/* Saved keys live in localStorage as "fs.t2.<key>" (spec §13), one entry per key, JSON. */
export function createStore(initial, persistKeys = [], prefix = 'fs.t2.') {
  let state = { ...initial };
  const subs = new Set();
  for (const k of persistKeys) {
    try {
      const raw = localStorage.getItem(prefix + k);
      if (raw != null) state[k] = JSON.parse(raw);
    } catch (e) { /* private mode or bad JSON: keep the default */ }
  }

  function persist(keys) {
    for (const k of keys) {
      try { localStorage.setItem(prefix + k, JSON.stringify(state[k])); } catch (e) { /* ignore */ }
    }
  }

  return {
    get() { return state; },
    set(patch) {
      const p = typeof patch === 'function' ? patch(state) : patch;
      const changed = Object.keys(p).filter((k) => state[k] !== p[k]);
      if (!changed.length) return;
      const prev = state;
      state = { ...state, ...p };
      const save = changed.filter((k) => persistKeys.includes(k));
      if (save.length) persist(save);
      for (const fn of [...subs]) {
        try { fn(state, prev, changed); } catch (e) { console.error(e); }
      }
    },
    /* fn(state, prev, changedKeys) on every change. Returns unsubscribe. */
    sub(fn) { subs.add(fn); return () => subs.delete(fn); },
    /* fn(state) when any of keys changed; runs once now if now=true. Returns unsubscribe. */
    watch(keys, fn, now = false) {
      const ks = Array.isArray(keys) ? keys : [keys];
      if (now) fn(state, state);
      return this.sub((s, prev, changed) => { if (changed.some((k) => ks.includes(k))) fn(s, prev); });
    }
  };
}
