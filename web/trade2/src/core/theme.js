/* Theme: dark or light, shared with the rest of FundedSky through the fs_theme cookie (and localStorage). A ?theme=light|dark
   query overrides it for screenshots. CSS uses the variables in core/base.css; canvas code (the chart) reads tokens() because a
   canvas cannot use CSS variables. Keep TOKENS equal to base.css. */

export const TOKENS = {
  dark: { bg: '#08080A', p1: '#111113', p2: '#18181A', p3: '#1F1F23', ln: '#26262A', ln2: '#1C1C20', tx: '#F4F2F1', t2: '#D4CFCD', mu: '#9C9693', fa: '#8A8582',
    sky: '#7CC4FF', skytx: '#7CC4FF', ok: '#5FD39B', no: '#F2777F', wa: '#F2C46D', okbar: 'rgba(95,211,155,.35)', nobar: 'rgba(242,119,127,.35)' },
  light: { bg: '#F4F5F7', p1: '#FFFFFF', p2: '#FFFFFF', p3: '#F4F5F7', ln: '#E1E4E9', ln2: '#ECEEF2', tx: '#101216', t2: '#2B2E34', mu: '#5E636C', fa: '#646A73',
    sky: '#1C84DE', skytx: '#1565AD', ok: '#0A7449', no: '#BF2A3B', wa: '#8F5E00', okbar: 'rgba(10,116,73,.3)', nobar: 'rgba(191,42,59,.3)' }
};

function readCookie(k) {
  const m = document.cookie.match(new RegExp('(?:^|; )' + k + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : null;
}

/* The saved choice: the cookie every FundedSky subdomain shares, then this origin's localStorage. null = none saved yet. */
function savedTheme() {
  let t = null;
  try { t = readCookie('fs_theme') || localStorage.getItem('fs_theme'); } catch (e) { /* ignore */ }
  return t === 'light' || t === 'dark' ? t : null;
}

/* System theme (prefs.themeSystem): follows the device's light / dark setting while it is on. */
const lightQuery = () => window.matchMedia('(prefers-color-scheme: light)');
export const systemTheme = () => (lightQuery().matches ? 'light' : 'dark');

/* The trader picked 'light', 'dark' or 'system'. */
export function chooseTheme(store, v) {
  const prefs = { ...(store.get().prefs || {}), themeSystem: v === 'system' };
  store.set({ prefs });
  store.set({ theme: v === 'system' ? systemTheme() : v });
}

export function initialTheme(query) {
  if (query === 'light' || query === 'dark') return query;
  return savedTheme() || 'dark';
}

/* Applies the theme to <html> and the theme-color meta, and saves it. */
export function applyTheme(t, save = true) {
  document.documentElement.dataset.theme = t;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', TOKENS[t].bg);
  if (!save) return;
  try { localStorage.setItem('fs_theme', t); } catch (e) { /* ignore */ }
  saveCookie(t);
}

/* The site's fsCookie (scripts/build-web.js), which trade2.html does not load: one fs_theme for every FundedSky subdomain. */
function saveCookie(t) {
  const host = location.hostname;
  const base = host.replace(/^(app|checkout|admin|trade|www)\./, '');
  const domain = base.indexOf('.') > 0 && !/(\.railway\.app|localhost)$/.test(base) && !/^[\d.]+$/.test(base) ? '; Domain=.' + base : '';
  try {
    if (domain) document.cookie = 'fs_theme=; Path=/; Max-Age=0';
    document.cookie = 'fs_theme=' + t + '; Path=/; Max-Age=31536000; SameSite=Lax' + domain + (location.protocol === 'https:' ? '; Secure' : '');
  } catch (e) { /* cookies off */ }
}

export function bindTheme(store, query) {
  const follows = () => !!(store.get().prefs || {}).themeSystem;
  const forcedByQuery = query === 'light' || query === 'dark';
  const t = follows() && !forcedByQuery ? systemTheme() : initialTheme(query);
  applyTheme(t, false);
  store.set({ theme: t });
  /* a ?theme= screenshot override holds until the theme is switched on the page */
  let forced = query === 'light' || query === 'dark';
  store.watch('theme', (s) => { forced = false; applyTheme(s.theme); });
  followSaved(store, () => forced, follows);
  const mq = lightQuery();
  const changed = () => { if (follows()) store.set({ theme: systemTheme() }); };
  if (mq.addEventListener) mq.addEventListener('change', changed);
  else mq.addListener(changed);
}

/* The theme can change while this page is not looking: on the dashboard (another subdomain, so no storage event), in another
   tab, or between leaving and returning with Back (the browser restores the old page as it was). Read the saved choice again
   each time the page is shown or focused; after a back/forward cache restore also repaint everything drawn on a canvas. */
function followSaved(store, isForced, follows) {
  const sync = () => {
    const t = isForced() ? null : follows() ? systemTheme() : savedTheme();
    if (t) store.set({ theme: t });
  };
  window.addEventListener('pageshow', (e) => {
    sync();
    if (!e.persisted) return;
    applyTheme(store.get().theme, false);
    store.set({ themeRev: (store.get().themeRev || 0) + 1 });
  });
  window.addEventListener('focus', sync);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
  window.addEventListener('storage', (e) => { if (e.key === 'fs_theme') sync(); });
  if (window.cookieStore && window.cookieStore.addEventListener) window.cookieStore.addEventListener('change', sync);
}

export function tokens(theme) {
  return TOKENS[theme || document.documentElement.dataset.theme] || TOKENS.dark;
}

/* The one source of chart canvas colours: the theme the page is showing now (<html data-theme>), never a value kept from
   earlier. sf is the chart surface: the page background on dark, white on light (Direction A: no panel boxes). */
export function themeColors() {
  const x = tokens();
  return { ...x, sf: x === TOKENS.dark ? x.bg : x.p1 };
}
