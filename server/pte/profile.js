'use strict';
// The engine's EVALUATION_V1 trading profile (Roman's Platform API v1, Dec 31 2026: evaluation-v1.csv and the guide's "Optional
// evaluation settings"). Pure data, no requires.
// The profile is a fixed preset on the engine: per-market fees by fee group, and a leverage cap per program group. We send it on
// every new engine account (server/pte/config.js). This copy is only for checking the profile against our own rules (fees per class,
// leverage per class) and for building feePolicy overrides when the Back Office fees differ from the profile.
//
//   FEES     fee group -> { taker, maker } as exact decimal strings (fraction of notional)
//   GROUPS   leverage group -> { max: program cap, cls: our leverage class (rules.lev key) }
//   ROWS     engine base -> { id, fee, group, instrumentMax }   (every engine instrument is <BASE>USDT-PERP)
// tools/qa/pte_config.test.js checks this file against the CSV (tools/qa/fixtures/pte-evaluation-v1.csv), our market table
// (server/pte/classes.js) and our class caps.

const VERSION = 'EVALUATION_V1';
const FEES = Object.freeze({ CRYPTO: Object.freeze({ taker: '0.00045', maker: '0.00015' }), NON_CRYPTO: Object.freeze({ taker: '0.0002', maker: '0.00005' }) });
const GROUPS = Object.freeze({
  BTC_ETH: Object.freeze({ max: 10, cls: 'btc_eth' }), CRYPTO_5X: Object.freeze({ max: 5, cls: 'top10' }), CRYPTO_OTHER: Object.freeze({ max: 3, cls: 'crypto' }),
  EQUITY_INDEX: Object.freeze({ max: 4, cls: 'equity' }), ETF: Object.freeze({ max: 4, cls: 'equity' }), METALS_ENERGY: Object.freeze({ max: 8, cls: 'metals_energy' })
});
// The account-wide maxLeverage the profile requires (guide: "EVALUATION_V1 requires maxLeverage: 10")
const MAX_LEVERAGE = 10;
// <base>:<fee group C|N><leverage group B|5|O|E|F|M><instrument max>, from evaluation-v1.csv (131 rows)
const PACKED =
  'AAPL:NE5 AAVE:CO3 ADA:C53 AERO:CO2 ALGO:CO3 AMD:NE3 AMZN:NE5 APT:CO2 ARB:CO2 ASTER:CO2 ATOM:CO2 AVAX:CO2 AVGO:NE3 ' +
  'AZTEC:CO3 BABA:NE3 BB:NE3 BCH:CO3 BERA:CO2 BE:NE3 BMNR:NE3 BNB:C58 BRENTOIL:NM10 BTC:CB10 CASHCAT:CO2 CBRS:NE3 CC:CO2 ' +
  'CHIP:CO2 COIN:NE2 COPPER:NM5 COST:NE3 CRCL:NE3 CRV:CO3 CRWD:NE3 CRWV:NE2 CXMT:NE3 DASH:CO2 DELL:NE3 DOGE:C53 DOT:CO2 ' +
  'DRAM:NF3 EIGEN:CO2 ENA:CO3 ETHFI:CO2 ETH:CB10 EWY:NF3 EWZ:NF3 FARTCOIN:CO3 FET:CO3 FIL:CO2 GLW:NE3 GOLD:NM20 GOOGL:NE4 ' +
  'GRAM:CO2 GRASS:CO2 HBAR:CO3 HOOD:NE3 HYPE:C55 ICP:CO2 INIT:CO2 INJ:CO2 INTC:NE3 IREN:NE3 JUP:CO2 KR200:NE3 LDO:CO2 ' +
  'LINK:C53 LITE:NE3 LIT:CO3 LTC:CO3 MEGA:CO2 META:NE4 MET:CO2 MON:CO3 MORPHO:CO2 MRNA:NE3 MRVL:NE3 MSFT:NE5 MSTR:NE3 ' +
  'MU:NE3 NATGAS:NM5 NBIS:NE3 NEAR:CO5 NET:NE3 NVDA:NE4 ONDO:CO3 OP:CO2 ORCL:NE3 PANW:NE3 PENDLE:CO2 PENGU:CO2 PLATINUM:NM5 ' +
  'PLTR:NE3 PONS:CO3 PUMP:CO3 RENDER:CO2 RKLB:NE3 SEI:CO2 SILVER:NM8 SKHY:NE3 SMSN:NE3 SNDK:NE3 SOFTBANK:NE3 SOL:C55 ' +
  'SOXL:NF2 SP500:NE20 SPCX:NE3 SPX:CO2 STRK:CO5 SUI:CO3 TAO:CO3 TIA:CO2 TRUMP:CO3 TRX:C53 TSLA:NE3 TSM:NE3 UNITREE:NE3 ' +
  'UNI:CO3 USELESS:CO2 VVV:CO3 WIF:CO2 WLD:CO3 WLFI:CO3 WTIOIL:NM10 XLM:CO3 XPL:CO3 XRP:C58 XYZ100:NE30 ZEC:CO3 ZETA:CO3 ' +
  'ZHIPU:NE3 ZRO:CO3';
const G = { B: 'BTC_ETH', 5: 'CRYPTO_5X', O: 'CRYPTO_OTHER', E: 'EQUITY_INDEX', F: 'ETF', M: 'METALS_ENERGY' };
const ROWS = Object.freeze(Object.fromEntries(PACKED.split(' ').map((x) => {
  const [base, v] = x.split(':');
  return [base, Object.freeze({ id: base + 'USDT-PERP', fee: v[0] === 'C' ? 'CRYPTO' : 'NON_CRYPTO', group: G[v[1]], instrumentMax: Number(v.slice(2)) })];
})));
// every engine id in the profile
const ids = () => Object.values(ROWS).map((r) => r.id);
// the row of an engine id ('AAPLUSDT-PERP'), or null
const ofId = (id) => { const m = /^([A-Z0-9]+)USDT-PERP$/.exec(String(id || '')); return (m && ROWS[m[1]]) || null; };

module.exports = { VERSION, FEES, GROUPS, MAX_LEVERAGE, ROWS, ids, ofId };
