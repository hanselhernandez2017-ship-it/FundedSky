/* GET /api/trade/markets mapped to the ENGINE.md Market shape.

   TODO (server lane, add to marketRow in server/trade/api.js). Each is used as soon as the row carries it; until then:
     tick, pxDec   derived from the price with instruments.pxDecimals' rule (5 significant figures, at most 6 - szDec)
     sizeStep      10^-szDec
     minNotional   10 (engine DEF; kv trade.cfg can change it)
     takerFee      0.00045 (engine DEF takerBps; kv can change it)
     makerFee      0.00015 (engine DEF makerBps; kv can change it)
     mmr           1 / (2 x maxLev): WRONG where Hyperliquid's own maximum is above our cap (the engine uses 1 / (2 x hlMaxLev))
     hours         '24/7'
   TODO (tickers, all markets): mark, oracle, open interest, 24h high and low are only known for markets opened this visit. */

import { logoOf } from '../../core/coins.js';

const ENERGY = ['CL', 'BRENTOIL', 'NATGAS'];
const DEFAULTS = { minNotional: 10, takerFee: 0.00045, makerFee: 0.00015 };

export function categoryOf(row) {
  if (row.cat !== 'commodities') return row.cat;
  return ENERGY.includes(String(row.sym).toUpperCase()) ? 'energy' : 'metals';
}

export function priceDecimals(px, szDec) {
  const max = Math.max(0, 6 - szDec);
  if (!(px > 0)) return max;
  return Math.max(0, Math.min(max, 5 - (Math.floor(Math.log10(px)) + 1)));
}

export const marketStatusOf = (status, halted) => (halted || status === 'halted' ? 'halted' : status === 'close_only' ? 'close-only' : 'open');

export function statusReasonOf(status) {
  if (status === 'halted') return 'Trading in this market is paused.';
  return status === 'close-only' ? 'You can only close or reduce positions in this market.' : '';
}

export function toMarket(row) {
  const pd = row.pxDec != null ? row.pxDec : priceDecimals(row.mid || row.prev, row.szDec);
  const status = marketStatusOf(row.status, row.halted);
  return {
    id: row.id,
    base: row.sym,
    quote: 'USD',
    name: row.name,
    category: categoryOf(row),
    tick: row.tick != null ? row.tick : Number((10 ** -pd).toFixed(pd)),
    priceDecimals: pd,
    sizeStep: row.sizeStep != null ? row.sizeStep : Number((10 ** -row.szDec).toFixed(row.szDec)),
    sizeDecimals: row.szDec,
    minNotional: row.minNotional != null ? row.minNotional : DEFAULTS.minNotional,
    maxLeverage: row.maxLev,
    takerFee: row.takerFee != null ? row.takerFee : DEFAULTS.takerFee,
    makerFee: row.makerFee != null ? row.makerFee : DEFAULTS.makerFee,
    maintenanceRate: row.mmr != null ? row.mmr : 1 / (2 * Math.max(1, row.maxLev)),
    fundingIntervalH: 1,
    hours: row.hours || '24/7',
    status,
    statusReason: statusReasonOf(status),
    /* the trading engine's logo, through our own server only (core/coins.js); null when there is none */
    logo: logoOf(row.logo),
    /* old ids of this market (AAPL-PERP for XYZ-AAPL-PERP): boot.js moves what was saved under them */
    aka: Array.isArray(row.aka) ? row.aka.filter((x) => typeof x === 'string' && x).slice(0, 4) : []
  };
}
