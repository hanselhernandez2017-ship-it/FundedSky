/* FundedSky Trade v2: the shared boot. Builds the store, theme and router around the engine it is given, merges every area's
   MOUNTS and mounts the shell. Used by main.js (preview: mock engine and demo states) and main-live.js (the live platform).
   Nothing here may import the mock or the demo states: the live build (scripts/build-trade2.js) refuses them. */

import { createStore } from './core/store.js';
import { createRouter } from './core/router.js';
import { bindTheme } from './core/theme.js';
import { createMounts } from './core/mounts.js';
import * as fmt from './core/format.js';
import { assertEngine } from './engine/adapter.js';
import { mountShell } from './shell/shell.js';
import { openSheet, openConfirm } from './shell/sheet.js';
import { siteBase } from './shell/links.js';
import { toast } from './shell/toast.js';
import { MOUNTS as chartMounts } from './chart/index.js';
import { MOUNTS as bookMounts } from './book/index.js';
import { MOUNTS as ticketMounts } from './ticket/index.js';
import { MOUNTS as tablesMounts } from './tables/index.js';
import { MOUNTS as marketsMounts } from './markets/index.js';
import * as marketsArea from './markets/index.js';
import { MOUNTS as accountsMounts } from './accounts/index.js';

async function start(setup) {
  const q = new URLSearchParams(location.search);
  const { engine, demo = false, demoUi = null, forced = {}, accountQ = q.get('account'), favs = ['BTC-USD', 'ETH-USD', 'SOL-USD'], extra = {}, pruneFavs = false } = setup(q);
  assertEngine(engine);

  const store = createStore({
    layout: 'desktop', theme: 'dark', screen: 'trade', market: engine.info.defaultMarket || 'BTC-USD',
    accountId: engine.info.defaultAccountId || null, accounts: [], markets: [], tf: '15m', phoneTab: 'chart',
    ticketSide: 'buy', ticketPrice: null, favs, panes: null, conn: null,
    session: { signedIn: false, user: null }, chartReload: 0, prefs: { orderLines: true, flash: true, sizeUnit: 'coin', oneClick: false, oneClickAcct: null, oneClickMax: 1, tradeKeys: false, sound: { on: true, fill: true, tpsl: true, rule: true, alert: true }, systemNotify: false },
    templates: [], alerts: [], tourDone: false
  }, ['accountId', 'tf', 'favs', 'panes', 'phoneTab', 'market', 'prefs', 'templates', 'alerts', 'tourDone']);
  bindTheme(store, q.get('theme'));

  const markets = await engine.getMarkets();
  const byId = new Map(markets.map((m) => [m.id, m]));
  /* the home market: the engine's default, else BTC-PERP, else the first it lists */
  const home = [engine.info.defaultMarket, 'BTC-PERP'].find((id) => byId.has(id)) || markets[0].id;
  if (!byId.has(store.get().market)) store.set({ market: home });
  /* live: saved stars for markets that are not listed are dropped; if none of them is listed, start with the usual ones */
  if (pruneFavs) {
    const saved = store.get().favs;
    let kept = saved.filter((id) => byId.has(id));
    if (saved.length && !kept.length) kept = favs.filter((id) => byId.has(id));
    if (kept.join() !== saved.join()) store.set({ favs: kept });
  }
  if (forced.market && byId.has(forced.market)) store.set({ market: forced.market });
  const session = await engine.getSession();
  const accounts = await engine.getAccounts();
  const accQ = forced.accountId || accountQ;
  let accountId = accQ && accounts.some((a) => a.id === accQ) ? accQ : store.get().accountId;
  if (!accounts.some((a) => a.id === accountId)) accountId = accounts.length ? (accounts.find((a) => a.id === engine.info.defaultAccountId) || accounts[0]).id : null;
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

  const router = createRouter(store, { knownMarket: (id) => byId.has(id), defaultMarket: home });

  const ctx = {
    engine, store, router, fmt,
    mounts: createMounts(chartMounts, bookMounts, ticketMounts, tablesMounts, marketsMounts, accountsMounts),
    market: (id) => byId.get(id || store.get().market),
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
  /* price alerts are watched from the start, whichever screen is open */
  if (marketsArea.startAlerts) marketsArea.startAlerts(ctx);

  engine.subscribe('accounts', {}, (list) => {
    const cur = store.get().accountId;
    const keep = list.some((a) => a.id === cur);
    store.set({ accounts: list, accountId: keep ? cur : list.length ? (list.find((a) => a.id === engine.info.defaultAccountId) || list[0]).id : null });
  });
  engine.subscribe('session', {}, (se) => store.set({ session: se }));
  engine.subscribe('status', {}, (st) => store.set({ conn: st }));

  await engine.connect();
  const layout = q.get('layout');
  if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]);
  mountShell(document.getElementById('t2'), ctx, { forceLayout: layout === 'phone' || layout === 'desktop' ? layout : null, demo });
  const l = document.getElementById('t2load');
  if (l) l.remove();
}

export function boot(setup, errorHtml = 'FundedSky Trade could not start. <a href="">Try Again</a>') {
  start(setup).catch((e) => {
    console.error(e);
    const l = document.getElementById('t2load');
    if (l) l.innerHTML = '<div role="alert">' + errorHtml + '</div>';
  });
}
