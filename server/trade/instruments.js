// SkyX: our own market ids and categories, built from Hyperliquid's market lists (server/trade/hl.js parseMeta).
//
// Ids are ours and never depend on another dex's list, so an id saved on an order always means the same market:
//   main dex (crypto perps)       BTC  -> BTC-PERP
//   HIP-3 dex "xyz" (trade.xyz)   xyz:NVDA -> XYZ-NVDA-PERP   (any later HIP-3 dex: <DEX>-<SYM>-PERP)
// What traders see is the label (BTC-USD, NVDA-USD) and the name.
//
// Categories: everything on the main dex is Crypto. On xyz, a symbol is a Stock, Commodity or Index only when it is on the lists
// below; anything else (FX pairs, new listings nobody has sorted yet) is left out of the screen and logged once, so a new market
// never shows up in the wrong place. Delisted markets (isDelisted in the meta) are hidden everywhere.
// Trending is not a list: the 12 markets with the most 24-hour volume across every category (feed.js).
'use strict';

const CATS = ['trending', 'crypto', 'stocks', 'commodities', 'indices'];
const CAT_NAME = { trending: 'Trending', crypto: 'Crypto', stocks: 'Stocks', commodities: 'Commodities', indices: 'Indices' };

// xyz symbols by category (edit here; a symbol on no list stays hidden)
const XYZ = {
  stocks: ['NVDA', 'TSLA', 'AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'AMD', 'NFLX', 'COIN', 'PLTR', 'HOOD', 'INTC', 'MSTR', 'ORCL', 'BABA', 'CRCL', 'MU', 'SNDK', 'TSM', 'LLY', 'AVGO', 'UBER', 'SHOP', 'RIVN', 'IBM', 'JPM', 'WMT', 'COST', 'DIS', 'SKHX', 'SMSN', 'XOM',
    // on the trading engine only (server/pte/classes.js), ETFs included: the catalog has no ETF category
    'BB', 'BE', 'BMNR', 'CBRS', 'CRWD', 'CRWV', 'CXMT', 'DELL', 'DRAM', 'EWY', 'EWZ', 'GLW', 'IREN', 'LITE', 'MRNA', 'MRVL', 'NBIS', 'NET', 'PANW', 'RKLB', 'SOFTBANK', 'SOXL', 'SPCX', 'UNITREE', 'ZHIPU'],
  commodities: ['GOLD', 'SILVER', 'CL', 'BRENTOIL', 'NATGAS', 'COPPER', 'PLATINUM', 'PALLADIUM', 'URANIUM', 'ALUMINIUM'],
  indices: ['XYZ100', 'SP500', 'SPX', 'US500', 'US30', 'JP225', 'KR200', 'DXY', 'VIX', 'EU50', 'UK100', 'DE40', 'HK50']
};
const XYZ_CAT = {}; for (const [c, L] of Object.entries(XYZ)) for (const s of L) XYZ_CAT[s] = c;

// Plain names for the list (a symbol without one shows its symbol)
const NAMES = {
  BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', XRP: 'XRP', DOGE: 'Dogecoin', BNB: 'BNB', ADA: 'Cardano', AVAX: 'Avalanche', LINK: 'Chainlink',
  LTC: 'Litecoin', DOT: 'Polkadot', SUI: 'Sui', HYPE: 'Hyperliquid', TRX: 'Tron', TON: 'Toncoin', NEAR: 'Near', APT: 'Aptos', ARB: 'Arbitrum',
  OP: 'Optimism', AAVE: 'Aave', UNI: 'Uniswap', ATOM: 'Cosmos', BCH: 'Bitcoin Cash', ETC: 'Ethereum Classic', FIL: 'Filecoin', INJ: 'Injective',
  SEI: 'Sei', TIA: 'Celestia', WLD: 'Worldcoin', ENA: 'Ethena', PEPE: 'Pepe', KPEPE: 'Pepe (1k)', KSHIB: 'Shiba Inu (1k)', KBONK: 'Bonk (1k)', WIF: 'dogwifhat', TAO: 'Bittensor', RENDER: 'Render',
  NVDA: 'Nvidia', TSLA: 'Tesla', AAPL: 'Apple', MSFT: 'Microsoft', GOOGL: 'Alphabet', AMZN: 'Amazon', META: 'Meta', AMD: 'AMD', NFLX: 'Netflix',
  COIN: 'Coinbase', PLTR: 'Palantir', HOOD: 'Robinhood', INTC: 'Intel', MSTR: 'Strategy', ORCL: 'Oracle', BABA: 'Alibaba', CRCL: 'Circle',
  MU: 'Micron', SNDK: 'Sandisk', TSM: 'TSMC', LLY: 'Eli Lilly', AVGO: 'Broadcom', UBER: 'Uber', SHOP: 'Shopify', RIVN: 'Rivian', IBM: 'IBM',
  JPM: 'JPMorgan', WMT: 'Walmart', COST: 'Costco', DIS: 'Disney', SKHX: 'SK Hynix', SMSN: 'Samsung', XOM: 'Exxon Mobil',
  GOLD: 'Gold', SILVER: 'Silver', CL: 'WTI Crude Oil', BRENTOIL: 'Brent Crude Oil', NATGAS: 'Natural Gas', COPPER: 'Copper', PLATINUM: 'Platinum',
  PALLADIUM: 'Palladium', URANIUM: 'Uranium', ALUMINIUM: 'Aluminium',
  XYZ100: 'US Tech 100', SPX: 'S&P 500', US500: 'US 500', US30: 'US 30', JP225: 'Japan 225', KR200: 'Korea 200', DXY: 'US Dollar Index', VIX: 'Volatility Index',
  EU50: 'Euro 50', UK100: 'UK 100', DE40: 'Germany 40', HK50: 'Hong Kong 50'
};

const ID_RE = /^[A-Z0-9]{1,20}(-[A-Z0-9]{1,20}){1,2}$/;
const symOf = (coin) => String(coin).split(':').pop();
const idOf = (dex, coin) => (dex ? dex.toUpperCase() + '-' : '') + symOf(coin).toUpperCase() + '-PERP';
const catOf = (dex, coin) => (dex ? XYZ_CAT[symOf(coin).toUpperCase()] || null : 'crypto');

// Hyperliquid prices: at most 5 significant figures and at most (6 - szDecimals) decimals (perps); whole numbers are always valid
const pxDecimals = (px, szDec) => { const p = Math.abs(+px); if (!(p > 0)) return Math.max(0, 6 - szDec); const intDigits = Math.floor(Math.log10(p)) + 1; return Math.max(0, Math.min(6 - szDec, 5 - intDigits)); };
const roundPx = (px, szDec) => { const d = pxDecimals(px, szDec); const f = 10 ** d; return Math.round(px * f) / f; };
const roundSz = (sz, szDec) => { const f = 10 ** szDec; return Math.floor(sz * f + 1e-9) / f; };
// the price step at this price (10^-pxDecimals; it changes as the price crosses a power of ten) and the size step (10^-szDec)
const tickOf = (px, szDec) => +(10 ** -pxDecimals(px, szDec)).toFixed(12);
const sizeStepOf = (szDec) => +(10 ** -szDec).toFixed(12);
// Trading hours: every market trades around the clock here (Hyperliquid's main dex and the HIP-3 xyz markets quote 24/7, stocks
// and indices included). Pauses come from the feed (stale prices) and the control board (status close_only / halted), not a clock.
const hoursOf = () => '24/7';

// Builds instruments from the parsed metas of each dex: [{ dex, assets: parseMeta(...) }]. levCap is our own leverage ceiling.
const warned = new Set();
const tableName = (id) => require('../pte/classes').nameOf(id);
function build(metas, levCap = 20) {
  const out = [];
  for (const { dex, assets } of metas) for (const a of assets || []) {
    if (!a || !a.coin || a.delisted) continue;
    const cat = catOf(dex, a.coin);
    if (!cat) { const k = dex ? a.coin : 'main:' + a.coin; if (!warned.has(k)) { warned.add(k); console.log('[trade] market not on a category list, hidden: ' + k); } continue; }
    const sym = symOf(a.coin); const id = idOf(dex, a.coin); if (!ID_RE.test(id)) continue;
    // a main-dex coin named like a stock, index or commodity (SPX, the SPX6900 coin) keeps its symbol, never that market's name
    // the engine's market table names its 131 markets (server/pte/classes.js: SPX-PERP is SPX6900); others as before
    const S = sym.toUpperCase(); const name = tableName(id) || (!dex && XYZ_CAT[S] ? sym : NAMES[S] || sym);
    out.push({ id, coin: a.coin, dex: dex || '', sym, label: sym + '-USD', name, cat, szDec: a.szDec, hlMaxLev: a.maxLev, maxLev: Math.max(1, Math.min(a.maxLev || 1, levCap)), onlyIsolated: !!a.onlyIsolated });
  }
  return out;
}

// Our own leverage ceiling for every market (TRADE_LEV_CAP, default 20): no instrument's maxLev is ever above it
const levCeiling = () => { const v = parseFloat(process.env.TRADE_LEV_CAP); return Number.isFinite(v) && v > 0 ? Math.floor(v) : 20; };
// The highest leverage any market of each rules leverage class allows (rules.levClass: btc_eth, top10, crypto, equity, metals_energy,
// fx), from an instrument list (feed.list()). A class with no market in the list (or no list: the feed is off or still loading) gets
// the ceiling. classOf(ins) -> class key. -> { btc_eth: 20, ... }
function classMaxLev(list, classOf, keys) {
  const ceil = levCeiling(); const out = {}; for (const k of keys) out[k] = 0;
  const seen = new Set();
  for (const i of Array.isArray(list) ? list : []) { const k = classOf(i); if (!(k in out)) continue; seen.add(k); const m = Math.min(ceil, Math.floor(+i.maxLev || 0)); if (m > out[k]) out[k] = m; }
  for (const k of keys) if (!seen.has(k) || !(out[k] > 0)) out[k] = ceil;
  return out;
}

module.exports = { CATS, CAT_NAME, XYZ, NAMES, ID_RE, idOf, catOf, symOf, pxDecimals, roundPx, roundSz, tickOf, sizeStepOf, hoursOf, build, levCeiling, classMaxLev };
