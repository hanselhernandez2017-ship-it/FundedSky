// SkyX market table: every base the trading engine (PTE) lists, with its category, display name and our market id. Reviewed by
// hand (owner, Dec 28 2026: SkyX offers exactly the engine's pairs, one of each). Pure data, no requires.
//
//   base   the engine's Instrument.base (all live instruments are <BASE>USDT-PERP, quote USDT, PERPETUAL_LINEAR)
//   cat    crypto | stocks | indices | commodities (ETFs are on Stocks: the catalog has no ETF category)
//   sym    our symbol when it differs from the base (WTIOIL is our XYZ-CL, SKHY our XYZ-SKHX); our id is XYZ-<sym>-PERP for
//          stocks, indices and commodities (leverage class equity / metals_energy, tradfi fee class, the tab) and <sym>-PERP for crypto
//   name   what traders see; a crypto base whose project we could not confirm shows its symbol (listed as unsure in REVIEW)
//
// An engine base that is not here maps as crypto (the safe default: a coin never gets stock leverage by guesswork) and is logged
// once for review (server/pte/instruments.js). Every non-crypto sym must also be on trade/instruments.js XYZ under the same category
// (tools/qa/pte_pairs.test.js checks it).
'use strict';

const C = 'crypto', S = 'stocks', I = 'indices', M = 'commodities';
// [base, cat, name, sym?]
const ROWS = [
  // crypto (all on Hyperliquid's main dex too)
  ['AAVE', C, 'Aave'], ['ADA', C, 'Cardano'], ['AERO', C, 'Aerodrome'], ['ALGO', C, 'Algorand'], ['APT', C, 'Aptos'], ['ARB', C, 'Arbitrum'],
  ['ASTER', C, 'Aster'], ['ATOM', C, 'Cosmos'], ['AVAX', C, 'Avalanche'], ['AZTEC', C, 'Aztec'], ['BCH', C, 'Bitcoin Cash'], ['BERA', C, 'Berachain'],
  ['BNB', C, 'BNB'], ['BTC', C, 'Bitcoin'], ['CASHCAT', C, 'CASHCAT'], ['CC', C, 'Canton'], ['CHIP', C, 'CHIP'], ['CRV', C, 'Curve DAO'],
  ['DASH', C, 'Dash'], ['DOGE', C, 'Dogecoin'], ['DOT', C, 'Polkadot'], ['EIGEN', C, 'EigenLayer'], ['ENA', C, 'Ethena'], ['ETHFI', C, 'ether.fi'],
  ['ETH', C, 'Ethereum'], ['FARTCOIN', C, 'Fartcoin'], ['FET', C, 'ASI Alliance'], ['FIL', C, 'Filecoin'], ['GRAM', C, 'GRAM'], ['GRASS', C, 'Grass'],
  ['HBAR', C, 'Hedera'], ['HYPE', C, 'Hyperliquid'], ['ICP', C, 'Internet Computer'], ['INIT', C, 'Initia'], ['INJ', C, 'Injective'], ['JUP', C, 'Jupiter'],
  ['LDO', C, 'Lido DAO'], ['LINK', C, 'Chainlink'], ['LIT', C, 'Lighter'], ['LTC', C, 'Litecoin'], ['MEGA', C, 'MegaETH'], ['MET', C, 'Meteora'],
  ['MON', C, 'Monad'], ['MORPHO', C, 'Morpho'], ['NEAR', C, 'Near'], ['ONDO', C, 'Ondo'], ['OP', C, 'Optimism'], ['PENDLE', C, 'Pendle'],
  ['PENGU', C, 'Pudgy Penguins'], ['PONS', C, 'PONS'], ['PUMP', C, 'Pump.fun'], ['RENDER', C, 'Render'], ['SEI', C, 'Sei'], ['SOL', C, 'Solana'],
  // SPX is the SPX6900 memecoin (never the S&P 500, which the engine lists as SP500)
  ['SPX', C, 'SPX6900'], ['STRK', C, 'Starknet'], ['SUI', C, 'Sui'], ['TAO', C, 'Bittensor'], ['TIA', C, 'Celestia'], ['TRUMP', C, 'Official Trump'],
  ['TRX', C, 'Tron'], ['UNI', C, 'Uniswap'], ['USELESS', C, 'Useless Coin'], ['VVV', C, 'Venice Token'], ['WIF', C, 'dogwifhat'], ['WLD', C, 'Worldcoin'],
  ['WLFI', C, 'World Liberty Financial'], ['XLM', C, 'Stellar'], ['XPL', C, 'Plasma'], ['XRP', C, 'XRP'], ['ZEC', C, 'Zcash'], ['ZETA', C, 'ZetaChain'],
  ['ZRO', C, 'LayerZero'],
  // stocks (and ETFs)
  ['AAPL', S, 'Apple'], ['AMD', S, 'AMD'], ['AMZN', S, 'Amazon'], ['AVGO', S, 'Broadcom'], ['BABA', S, 'Alibaba'],
  // BB: BlackBerry (NYSE: BB). Not BounceBit: every crypto base the engine lists is also on Hyperliquid's main dex and BB is not. Unsure, see REVIEW.
  ['BB', S, 'BlackBerry'], ['BE', S, 'Bloom Energy'], ['BMNR', S, 'BitMine'], ['CBRS', S, 'Cerebras'], ['COIN', S, 'Coinbase'], ['COST', S, 'Costco'],
  ['CRCL', S, 'Circle'], ['CRWD', S, 'CrowdStrike'], ['CRWV', S, 'CoreWeave'], ['CXMT', S, 'CXMT'], ['DELL', S, 'Dell'], ['DRAM', S, 'DRAM'],
  ['EWY', S, 'iShares MSCI South Korea ETF'], ['EWZ', S, 'iShares MSCI Brazil ETF'], ['GLW', S, 'Corning'], ['GOOGL', S, 'Alphabet'], ['HOOD', S, 'Robinhood'],
  ['INTC', S, 'Intel'], ['IREN', S, 'IREN'], ['LITE', S, 'Lumentum'], ['META', S, 'Meta'], ['MRNA', S, 'Moderna'], ['MRVL', S, 'Marvell'],
  ['MSFT', S, 'Microsoft'], ['MSTR', S, 'Strategy'], ['MU', S, 'Micron'], ['NBIS', S, 'Nebius'], ['NET', S, 'Cloudflare'], ['NVDA', S, 'Nvidia'],
  ['ORCL', S, 'Oracle'], ['PANW', S, 'Palo Alto Networks'], ['PLTR', S, 'Palantir'], ['RKLB', S, 'Rocket Lab'], ['SKHY', S, 'SK Hynix', 'SKHX'],
  ['SMSN', S, 'Samsung'], ['SNDK', S, 'Sandisk'], ['SOFTBANK', S, 'SoftBank'], ['SOXL', S, 'Direxion Semiconductor Bull 3x ETF'], ['SPCX', S, 'SPCX'],
  ['TSLA', S, 'Tesla'], ['TSM', S, 'TSMC'], ['UNITREE', S, 'Unitree Robotics'], ['ZHIPU', S, 'Zhipu AI'],
  // indices
  ['SP500', I, 'S&P 500'], ['XYZ100', I, 'US Tech 100'], ['KR200', I, 'Korea 200'],
  // commodities (metals and energy)
  ['BRENTOIL', M, 'Brent Crude Oil'], ['COPPER', M, 'Copper'], ['GOLD', M, 'Gold'], ['NATGAS', M, 'Natural Gas'], ['PLATINUM', M, 'Platinum'],
  ['SILVER', M, 'Silver'], ['WTIOIL', M, 'WTI Crude Oil', 'CL']
];

// Bases whose company or project we could not confirm from the engine's data (it sends no names): shown as listed, for review
const REVIEW = {
  BB: 'BlackBerry assumed (stock); could be the BounceBit coin. Check the engine icon or ask the engine team.',
  CBRS: 'Cerebras Systems assumed (its Nasdaq ticker); confirm.',
  CXMT: 'ChangXin Memory Technologies (pre-IPO) assumed; shown as CXMT.',
  DRAM: 'Unknown: likely a memory-chip ETF or basket; shown as DRAM on Stocks.',
  SPCX: 'Unknown: possibly SpaceX (pre-IPO) or the SPCX ETF; shown as SPCX on Stocks.',
  UNITREE: 'Unitree Robotics (pre-IPO) assumed.',
  ZHIPU: 'Zhipu AI assumed.',
  CASHCAT: 'Crypto, project name not confirmed; shown as its symbol.',
  CHIP: 'Crypto (Hyperliquid main dex), project name not confirmed; shown as its symbol.',
  GRAM: 'Crypto (Hyperliquid main dex), project name not confirmed; shown as its symbol.',
  PONS: 'Crypto (Hyperliquid main dex), project name not confirmed; shown as its symbol.'
};

const BY_BASE = {}; const BY_ID = {};
for (const [base, cat, name, sym0] of ROWS) {
  const sym = sym0 || base; const id = (cat === C ? '' : 'XYZ-') + sym + '-PERP';
  const row = Object.freeze({ base, cat, name, sym, id });
  BY_BASE[base] = row; BY_ID[id] = row;
}
const up = (s) => String(s == null ? '' : s).trim().toUpperCase();
// the row for an engine base ('AAPL', 'WTIOIL'), or null when the base is not in the table
const ofBase = (b) => BY_BASE[up(b)] || null;
// the row for one of our ids ('XYZ-CL-PERP', 'SPX-PERP'), or null
const ofId = (id) => BY_ID[up(id)] || null;
// our display name for one of our ids, or null when the table does not know it
const nameOf = (id) => { const r = ofId(id); return r ? r.name : null; };
// our ids of every base in the table: the offered list when the engine's own list has never been read
const ids = () => Object.keys(BY_ID);

module.exports = { ROWS: Object.freeze(ROWS.map((r) => ofBase(r[0]))), REVIEW, ofBase, ofId, nameOf, ids };
