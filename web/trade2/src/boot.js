/* SkyX v2: the shared boot. Builds the store, theme and router around the engine it is given, merges every area's
   MOUNTS and mounts the shell. Used by main.js (preview: mock engine and demo states) and main-live.js (the live platform).
   Nothing here may import the mock or the demo states: the live build (scripts/build-trade2.js) refuses them. */

import { createStore } from './core/store.js';
import { createRouter } from './core/router.js';
import { bindTheme } from './core/theme.js';
import { createMounts } from './core/mounts.js';
import * as fmt from './core/format.js';
import { setHidden } from './core/format.js';
import { assertEngine } from './engine/adapter.js';
import { mountShell } from './shell/shell.js';
import { openSheet, openConfirm } from './shell/sheet.js';
import { siteBase } from './shell/links.js';
import { toast } from './shell/toast.js';
import { MOUNTS as copyMounts, startCopy } from './copy/index.js';
import { MOUNTS as chartMounts } from './chart/index.js';
import { MOUNTS as bookMounts } from './book/index.js';
import { MOUNTS as ticketMounts } from './ticket/index.js';
import { MOUNTS as tablesMounts } from './tables/index.js';
import { MOUNTS as marketsMounts } from './markets/index.js';
import * as marketsArea from './markets/index.js';
import { MOUNTS as accountsMounts } from './accounts/index.js';

/* the browser tab: "SkyX · BTC-USD 92,430" (name first, as on the brand sheet), following the chosen market's last price */
function tabTitle(ctx) {
  let unsub = () => {};
  const watch = () => {
    unsub();
    const m = ctx.market();
    if (!m) return;
    unsub = ctx.engine.subscribe('ticker', { market: m.id }, (t) => {
      if (!t || !Number.isFinite(t.last)) return;
      const shown = t.last >= 1000 ? fmt.num(t.last, 0) : fmt.price(t.last, m);
      const title = 'SkyX \u00b7 ' + fmt.pairName(m.id) + ' ' + shown;
      if (document.title !== title) document.title = title;
    });
  };
  watch();
  ctx.store.watch(['market', 'feed'], watch);
}

/* Old ids of a market (the server's aka: the trading engine's AAPL-PERP is XYZ-AAPL-PERP since Dec 28 2026) -> Map(old -> current).
   An id that is itself listed is never an old id. */
function aliasMap(markets, into = new Map()) {
  const ids = new Set(markets.map((m) => m.id));
  for (const m of markets) for (const a of m.aka || []) if (!ids.has(a)) into.set(a, m.id);
  return into;
}
/* What was saved under an old id moves to the current one: the market on screen, stars, price alerts and the chart's own size
   (drawings move when the chart loads them, chart/ui.js loadDrawings). Running it again changes nothing. */
function adoptAliases(store, alias) {
  if (!alias.size) return;
  const to = (id) => alias.get(id) || id;
  const s = store.get(); const patch = {};
  if (alias.has(s.market)) patch.market = to(s.market);
  const favs = Array.isArray(s.favs) ? s.favs : [];
  if (favs.some((id) => alias.has(id))) patch.favs = [...new Set(favs.map(to))];
  const alerts = Array.isArray(s.alerts) ? s.alerts : [];
  if (alerts.some((a) => a && alias.has(a.market))) patch.alerts = alerts.map((a) => (a && alias.has(a.market) ? { ...a, market: to(a.market) } : a));
  const cs = s.prefs && s.prefs.chartSize;
  if (cs && typeof cs === 'object' && Object.keys(cs).some((k) => alias.has(k))) {
    /* a size saved under the current id wins over the old one */
    const n = {};
    for (const [k, v] of Object.entries(cs)) { const t = to(k); if (t === k || !(t in n)) n[t] = v; }
    patch.prefs = { ...s.prefs, chartSize: n };
  }
  if (Object.keys(patch).length) store.set(patch);
}

async function start(setup) {
  const q = new URLSearchParams(location.search);
  const { engine, demo = false, demoUi = null, forced = {}, accountQ = q.get('account'), favs = ['BTC-USD', 'ETH-USD', 'SOL-USD'], extra = {}, pruneFavs = false } = setup(q);
  assertEngine(engine);

  const store = createStore({
    layout: 'desktop', theme: 'dark', screen: 'trade', market: engine.info.defaultMarket || 'BTC-USD',
    accountId: engine.info.defaultAccountId || null, accounts: [], markets: [], tf: '15m', phoneTab: 'chart',
    ticketSide: 'buy', ticketPrice: null, favs, panes: null, conn: null,
    session: { signedIn: false, user: null }, folio: { section: 'analytics', tab: 'overview', range: 'all' }, chartReload: 0, prefs: { orderLines: true, flash: true, sizeUnit: 'coin', oneClick: false, oneClickAcct: null, oneClickMax: 1, tradeKeys: false, sound: { on: true, fill: true, tpsl: true, rule: true, alert: true }, systemNotify: false,
      hidePnl: false, themeSystem: false, skipCancelConfirm: false, skipReverseConfirm: false, persistSize: false, persistPct: false, meters: { target: true, drawdown: true, daily: true } },
    templates: [], alerts: [], tourDone: false
  }, ['accountId', 'tf', 'favs', 'panes', 'phoneTab', 'market', 'prefs', 'templates', 'alerts', 'tourDone']);
  /* prefs saved before a setting existed: the rule meters start on */
  const saved = store.get().prefs || {};
  store.set({ prefs: { ...saved, meters: { target: true, drawdown: true, daily: true, ...(saved.meters || {}) } } });
  /* Hide P&L Values: set before any area draws, and on a change give the accounts a new list so every figure repaints */
  setHidden(store.get().prefs.hidePnl);
  store.watch('prefs', (s, prev) => {
    if (!!(s.prefs || {}).hidePnl === !!(prev.prefs || {}).hidePnl) return;
    setHidden(s.prefs.hidePnl);
    store.set({ accounts: s.accounts.slice() });
  });
  bindTheme(store, q.get('theme'));

  const session = await engine.getSession();
  const accounts = await engine.getAccounts();
  /* a link names an account by its SkyX id (T123 or 123) or its FundedSky one (FS-25K-1234) */
  const findAccount = (list, raw) => {
    const k = String(raw || '').toUpperCase();
    const a = list.find((x) => x.id === k || x.id === 'T' + k || (x.fsAccount && String(x.fsAccount.id).toUpperCase() === k));
    return a ? a.id : null;
  };
  const linked = forced.accountId || accountQ;
  const accQ = findAccount(accounts, linked) || linked;
  const unknown = (raw) => { if (raw && session.signedIn && !findAccount(accounts, raw)) toast({ title: 'Account Not Found', body: 'That trading account is not on your login.', tone: 'wa' }); };
  let accountId = accQ && accounts.some((a) => a.id === accQ) ? accQ : store.get().accountId;
  if (!accounts.some((a) => a.id === accountId)) accountId = accounts.length ? (accounts.find((a) => a.id === engine.info.defaultAccountId) || accounts[0]).id : null;
  /* the account's own engine can have its own markets (engine.useAccount), so the account is chosen before they are read */
  if (engine.useAccount) await engine.useAccount(accountId);
  const markets = await engine.getMarkets();
  /* byId keeps every market seen; listed: the ones the current source has */
  const byId = new Map(markets.map((m) => [m.id, m]));
  let listed = new Set(byId.keys());
  const alias = aliasMap(markets);
  const aliasOf = (id) => (listed.has(id) ? id : alias.get(id) || id);
  adoptAliases(store, alias);
  /* the home market: the engine's default, else BTC-PERP, else the first it lists */
  const home = [engine.info.defaultMarket, 'BTC-PERP'].map(aliasOf).find((id) => byId.has(id)) || markets[0].id;
  if (!byId.has(store.get().market)) store.set({ market: home });
  /* live: saved stars for markets that are not listed are dropped; if none of them is listed, start with the usual ones */
  if (pruneFavs) {
    const saved = store.get().favs;
    let kept = saved.filter((id) => byId.has(id));
    if (saved.length && !kept.length) kept = favs.filter((id) => byId.has(id));
    if (kept.join() !== saved.join()) store.set({ favs: kept });
  }
  if (forced.market && byId.has(forced.market)) store.set({ market: forced.market });
  store.set({ markets, accounts, accountId, session });
  /* ?acct= picks the account once: it is saved, then leaves the address, so a later switch survives a refresh. Signed out it
     stays, for the way back from the sign-in page. */
  if (accQ && accountId === accQ) {
    try {
      localStorage.setItem('fs.t2.accountId', JSON.stringify(accountId));
      const u = new URL(location.href);
      u.searchParams.delete('acct');
      u.searchParams.delete('account');
      history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    } catch (e) { /* private mode: the address keeps the account */ }
  }
  if (forced.market && location.hash.indexOf('#/trade/') === 0) location.hash = '#/trade/' + forced.market;

  const router = createRouter(store, { knownMarket: (id) => listed.has(id), defaultMarket: home, aliasOf,
    pickAccount: (raw) => { unknown(raw); return findAccount(store.get().accounts, raw); } });
  if (linked && !forced.accountId) unknown(linked);

  /* A market an account still holds that the list leaves out (SkyX no longer offers it, Dec 28 2026: positions and orders can
     still be closed and cancelled). Until its row is read once (engine.getMarket), a stand-in from its id keeps the tables,
     closing and alerts working; the row then replaces it (store heldAt repaints the tables). It never joins `listed`, so it is
     in no list, search, picker, star or link. */
  const heldRead = new Set();
  function heldMarket(id) {
    if (typeof id !== 'string' || !/^([A-Z0-9]+-)?[A-Za-z0-9]+-PERP$/.test(id)) return undefined;
    if (engine.getMarket && !heldRead.has(id)) {
      heldRead.add(id);
      engine.getMarket(id).then((m) => {
        if (!m) { setTimeout(() => heldRead.delete(id), 30000); return; }
        if (byId.has(id)) return;
        byId.set(id, { ...m, listed: false });
        store.set({ heldAt: Date.now() });
      }).catch(() => setTimeout(() => heldRead.delete(id), 30000));
    }
    const p = id.split('-');
    const base = p.length > 2 ? p[1] : p[0];
    return { id, base, quote: 'USD', name: base, category: p.length > 2 ? 'stocks' : 'crypto', tick: 0.0001, priceDecimals: 4, sizeStep: 0.0001, sizeDecimals: 4,
      minNotional: 10, maxLeverage: 1, takerFee: 0.00045, makerFee: 0.00015, maintenanceRate: 0.5, fundingIntervalH: 1, hours: '24/7',
      status: 'close-only', statusReason: 'This market is no longer offered. You can still close your position.', logo: null, aka: [], listed: false };
  }

  const ctx = {
    engine, store, router, fmt,
    mounts: createMounts(chartMounts, bookMounts, ticketMounts, tablesMounts, marketsMounts, accountsMounts, copyMounts),
    market: (id) => { const k = id || store.get().market; return byId.get(k) || heldMarket(k); },
    /* true for a market the current list has (false for one only held: see heldMarket) */
    listed: (id) => listed.has(id),
    account: (id) => store.get().accounts.find((a) => a.id === (id || store.get().accountId)) || null,
    sheet: (o) => openSheet(ctx, o),
    confirm: (o) => openConfirm(ctx, o),
    now: () => (engine.debug && engine.debug.now ? engine.debug.now() : Date.now()),
    /* Sign In: the FundedSky sign-in page on a FundedSky host; in the preview the mock signs in at once. */
    signIn() {
      const app = siteBase('app');
      if (app && !engine.info.simulated) { location.href = app + '/login?next=' + encodeURIComponent(location.href); return; }
      if (engine.debug && engine.debug.setSession) { engine.debug.setSession(true); toast({ title: 'Signed In (Preview)', body: 'The preview signs you in without a password.', tone: 'ok' }); }
    },
    toast,
    demo: demoUi,
    ...extra
  };
  window.__T2 = ctx;
  /* html.t2-pte while the selected account is on the trading engine (the footer's disclosure line follows it) */
  store.watch(['accountId', 'accounts'], (s) => { const a = (s.accounts || []).find((x) => x.id === s.accountId); document.documentElement.classList.toggle('t2-pte', !!a && a.engine === 'pte'); }, true);
  /* price alerts are watched from the start, whichever screen is open */
  if (marketsArea.startAlerts) marketsArea.startAlerts(ctx);
  startCopy(ctx);

  engine.subscribe('accounts', {}, (list) => {
    const cur = store.get().accountId;
    const keep = list.some((a) => a.id === cur);
    store.set({ accounts: list, accountId: keep ? cur : list.length ? (list.find((a) => a.id === engine.info.defaultAccountId) || list[0]).id : null });
  });
  engine.subscribe('session', {}, (se) => store.set({ session: se }));
  /* an account switch (or its first list row) can move the markets to another engine: read them again, then rebuild */
  if (engine.useAccount) {
    let feed = 0;
    store.watch(['accountId', 'accounts'], async (s) => {
      try {
        if (!(await engine.useAccount(s.accountId))) return;
        const next = await engine.getMarkets();
        if (!next.length) return;
        for (const m of next) byId.set(m.id, m);
        listed = new Set(next.map((m) => m.id));
        aliasMap(next, alias);
        adoptAliases(store, alias);
        store.set({ markets: next, feed: ++feed, chartReload: Date.now() });
        const cur = store.get();
        if (listed.has(cur.market)) return;
        const to = listed.has(home) ? home : next[0].id;
        if (cur.screen === 'trade') router.go('trade', to); else store.set({ market: to });
      } catch (e) { console.warn('[t2] markets', e.message); }
    });
  }
  engine.subscribe('status', {}, (st) => store.set({ conn: st }));

  await engine.connect();
  tabTitle(ctx);
  const layout = q.get('layout');
  if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]);
  mountShell(document.getElementById('t2'), ctx, { forceLayout: layout === 'phone' || layout === 'desktop' ? layout : null, demo });
  const l = document.getElementById('t2load');
  if (l) l.remove();
}

export function boot(setup, errorHtml = 'SkyX could not start. <a href="">Try Again</a>') {
  start(setup).catch((e) => {
    console.error(e);
    const l = document.getElementById('t2load');
    if (l) l.innerHTML = '<div role="alert">' + (typeof errorHtml === 'function' ? errorHtml() : errorHtml) + '</div>';
  });
}
