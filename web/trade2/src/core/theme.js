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

export function initialTheme(query) {
  if (query === 'light' || query === 'dark') return query;
  let t = null;
  try { t = readCookie('fs_theme') || localStorage.getItem('fs_theme'); } catch (e) { /* ignore */ }
  if (t === 'light' || t === 'dark') return t;
  return 'dark';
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
  const t = initialTheme(query);
  applyTheme(t, false);
  store.set({ theme: t });
  store.watch('theme', (s) => applyTheme(s.theme));
}

export function tokens(theme) {
  return TOKENS[theme || document.documentElement.dataset.theme] || TOKENS.dark;
}
