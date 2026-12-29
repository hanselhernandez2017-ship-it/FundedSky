/* Asset logos. coinIcon(market | base, size?) returns an HTML string, first of:
   1. for crypto, the coin's logo from cryptocurrency-icons (CC0-1.0, owner approved 2026-12-26; SOL after the engine's);
   2. the trading engine's logo for the market (owner, Dec 28 2026), served by our own server at /api/trade/logo/<id>
      (server/pte/logos.js; the market list row's logo, remembered here by setLogo so a bare id finds it too);
   3. a drawn FundedSky glyph (stocks, indices, commodities and coins with neither).
   The top coins are inline (core/coins/logos.js, no wait). The others are files in web/trade2/coins, fetched from our own
   server only when a row shows them, and laid over the letter glyph, which stays visible until then or if the file fails. Every area shows asset logos through this one function. size in px (default 20); a caller's
   CSS may override it with --ci. The glyph colours come from core/coins.css, so they only paint inside the page. */
import { esc } from './dom.js';
import { LOGOS } from './coins/logos.js';

const text = (s, size, y) => '<text x="16" y="' + y + '" font-size="' + size + '" text-anchor="middle">' + esc(s) + '</text>';
const metal = (symbol) => text(symbol, 14, 18) + '<path d="M11.5 22h9l2 4h-13z"/>';
const DROP = 'M16 6.5c3.6 4.7 7 8.7 7 12.3a7 7 0 0 1-14 0c0-3.6 3.4-7.6 7-12.3z';
const FLAME = 'M17 5.500c.6 4-1.600 5.600-3.400 7.700-1.700 1.900-3.100 3.800-3.100 6.400a6.800 6.800 0 0 0 13.600.200c0-2.600-1.100-4.700-2.600-6.200-.200 1.700-.900 2.800-2.100 3.400.600-4.300-.400-8.400-2.400-11.500z';

/* base -> [tint class, drawing] */
const stock = (s) => ['stk', text(s, 14, 21)];
const index = (s) => ['idx', text(s, s.length > 2 ? 12.5 : 15, s.length > 2 ? 20.3 : 21.2)];
const GLYPHS = {
  AAPL: stock('AA'), AMZN: stock('AM'), COIN: stock('CO'), META: stock('ME'), MSFT: stock('MS'), NVDA: stock('NV'), TSLA: stock('TS'),
  US30: index('30'), US500: index('500'), XYZ100: index('100'), DE40: index('40'), MEGAPRICE: index('M'),
  GOLD: ['au', metal('Au')], SILVER: ['ag', metal('Ag')], PLATINUM: ['pt', metal('Pt')], COPPER: ['cu', metal('Cu')],
  CL: ['oil', '<path d="' + DROP + '"/>'],
  BRENTOIL: ['oil', '<path d="' + DROP + '"/><text class="cut" x="16" y="23" font-size="11" text-anchor="middle">B</text>'],
  NATGAS: ['gas', '<path d="' + FLAME + '"/>']
};

/* coins with a logo file, web/trade2/coins/<base in lower case>.svg. Only bases whose logo in the set is the SAME asset the
   perp market trades: the set reuses some tickers for older, unrelated coins (ACT, BEAM, BLZ, OMNI), so those stay glyphs. */
const FILES = new Set(('1INCH ALGO ANKR ANT APE ARDR ARK ATOM BAL BAND BAT BCH BNT BSV BTG BTT CHZ COMP CRV CVC DAI DASH DCR DENT DGB DOT ELF ENJ EOS ETC FIL FLUX FUN GAS GMT GNO GRT HOT ICP ICX IOST IOTX KMD KNC KSM LOOM LPT LRC LSK MANA MATIC MIOTA MKR MTL NANO NEO NMR OMG ONE ONT OXT PAXG POLY POWR QNT QTUM RAY REN REQ RLC RVN SAND SC SKL SNT SNX SOL STEEM STORJ STX SUSHI SYS THETA TRX TUSD UMA UNI USDC USDT VET WAVES WAX WBTC XEM XLM XMR XTZ XVG YFI ZEC ZEN ZIL ZRX').split(' '));
/* the set's version: in the address so browsers cache the files for good. Change it whenever a file changes */
const VER = '0.18.1';
/* the set's mark for these is recoloured, so the engine's logo wins when there is one and the file is only the fallback */
const ENGINE_FIRST = new Set(['SOL']);
const ALIAS = { POL: 'MATIC', IOTA: 'MIOTA', WAXP: 'WAX', XBT: 'BTC' };
/* "a thousand of" markets written with an upper case K (in market ids) */
const KILO = ['KPEPE', 'KSHIB', 'KBONK', 'KFLOKI', 'KLUNC', 'KDOGS', 'KNEIRO'];
const TINT = { stocks: 'stk', indices: 'idx', metals: 'ag', energy: 'oil' };

/* the coin behind a market's base: kPEPE and 1000PEPE are PEPE */
export function coinBase(raw) {
  const s = String(raw);
  const k = /^k[A-Z]{3,}/.test(s) || KILO.includes(s.toUpperCase());
  return (k ? s.slice(1) : s).toUpperCase().replace(/^(?:1000000|10000|1000|1M(?=BABY))(?=[A-Z])/, '');
}

const own = (o, k) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);

/* engine logos by market id, from the market list (engine/live/channels.js). Only our own route is accepted. */
const LOGO_RE = /^\/api\/trade\/logo\/[A-Za-z0-9-]{1,60}\?v=[0-9a-f]{6,40}$/;
const EXT = new Map();
/* addresses that loaded (a redrawn row starts with its glyph hidden, no flash) or failed (not asked for again this visit) */
const LOADED = new Set();
const FAILED = new Set();
export const logoOf = (v) => (typeof v === 'string' && LOGO_RE.test(v) ? v : null);
export function setLogo(id, url) {
  const u = logoOf(url);
  if (u) EXT.set(String(id), u);
  else EXT.delete(String(id));
}
/* An engine logo lies over its glyph like a logo file; once it has loaded the glyph is hidden behind a plain disc (logos with a
   transparent background), and one that fails is removed so the glyph shows. One listener for the whole page (load and error do
   not bubble, so it listens in the capture phase). */
if (typeof document !== 'undefined' && document.addEventListener) {
  const on = (ok) => (e) => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.classList.contains('ext') || !img.parentNode || !img.parentNode.classList) return;
    const src = img.getAttribute('src');
    if (ok) { LOADED.add(src); img.parentNode.classList.add('ld'); }
    else { FAILED.add(src); img.remove(); }
  };
  document.addEventListener('load', on(true), true);
  document.addEventListener('error', on(false), true);
}

export function coinIcon(m, size = 20) {
  const obj = m && typeof m === 'object' ? m : null;
  const id = typeof m === 'string' ? m : (obj && obj.id) || '';
  const raw = String(typeof m === 'string' ? m.replace(/^[A-Z0-9]+-(?=[A-Za-z0-9]+-PERP$)|-(?:USD|PERP)$/g, '') : (obj && obj.base) || '?');
  const base = raw.toUpperCase();
  const coin = coinBase(raw);
  /* a dex-prefixed id (XYZ-NVDA-PERP) or a stock, index, metal or energy market never takes a coin's logo */
  const crypto = !/^[A-Z0-9]+-[A-Z0-9]+-PERP$/.test(id) && (!obj || !obj.category || obj.category === 'crypto');
  let cls = '';
  let svg = crypto ? own(LOGOS, coin) : null;
  if (!svg) {
    const g = own(GLYPHS, coin) || [(obj && own(TINT, obj.category)) || 'cry', text(coin.slice(0, 2), 13, 20.6)];
    cls = ' g ci-' + g[0];
    svg = '<svg viewBox="0 0 32 32" focusable="false"><circle cx="16" cy="16" r="16"/>' + g[1] + '</svg>';
    const file = own(ALIAS, coin) || coin;
    let ext = logoOf(obj && obj.logo) || EXT.get(id) || null;
    if (FAILED.has(ext)) ext = null;
    if (crypto && FILES.has(file) && !(ext && ENGINE_FIRST.has(file))) svg += '<img src="/static/coins/' + file.toLowerCase() + '.svg?v=' + VER + '" alt="" loading="lazy" decoding="async">';
    else if (ext) {
      svg += '<img class="ext" src="' + esc(ext) + '" alt="" loading="lazy" decoding="async">';
      if (LOADED.has(ext)) cls += ' ld';
    }
  }
  return '<span class="coin-ic' + cls + '" style="width:var(--ci,' + size + 'px);height:var(--ci,' + size + 'px)" data-coin="' + esc(base) + '" aria-hidden="true">' + svg + '</span>';
}
