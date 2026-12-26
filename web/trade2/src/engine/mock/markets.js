/* Mock market list: 32 markets across crypto, stocks, indices, metals and energy. Prices are SAMPLE starting points, not
   quotes; the mock walks them from here. dailyVol is the daily standard deviation of returns (0.025 = 2.5%), vol24 the
   24h volume in USD, oi the open interest in USD. Max leverage follows the live platform's classes (BTC/ETH 10x, top-10 coins 5x,
   other crypto 3x, stocks and indices 4x, metals and energy 8x). */

const M = (id, name, category, price, tick, sizeDecimals, maxLeverage, dailyVol, vol24, oi) =>
  ({ id, name, category, price, tick, sizeDecimals, maxLeverage, dailyVol, vol24, oi });

export const MARKETS = [
  M('BTC-USD', 'Bitcoin', 'crypto', 92462.0, 0.1, 4, 10, 0.025, 1.7e9, 2.9e9),
  M('ETH-USD', 'Ethereum', 'crypto', 3284.6, 0.1, 4, 10, 0.034, 8.12e8, 1.4e9),
  M('SOL-USD', 'Solana', 'crypto', 187.42, 0.01, 2, 5, 0.045, 2.64e8, 5.1e8),
  M('HYPE-USD', 'Hyperliquid', 'crypto', 31.874, 0.001, 2, 3, 0.06, 1.98e8, 4.2e8),
  M('XRP-USD', 'XRP', 'crypto', 2.184, 0.0001, 1, 5, 0.045, 1.51e8, 3.3e8),
  M('DOGE-USD', 'Dogecoin', 'crypto', 0.18452, 0.00001, 0, 5, 0.055, 9.8e7, 1.9e8),
  M('BNB-USD', 'BNB', 'crypto', 712.4, 0.01, 3, 5, 0.03, 6.1e7, 1.2e8),
  M('ADA-USD', 'Cardano', 'crypto', 0.7123, 0.0001, 0, 5, 0.05, 4.4e7, 9.1e7),
  M('AVAX-USD', 'Avalanche', 'crypto', 24.31, 0.001, 2, 3, 0.055, 3.9e7, 8.4e7),
  M('LINK-USD', 'Chainlink', 'crypto', 17.842, 0.001, 1, 3, 0.05, 3.6e7, 7.7e7),
  M('SUI-USD', 'Sui', 'crypto', 3.6412, 0.0001, 1, 3, 0.06, 5.2e7, 1.1e8),
  M('LTC-USD', 'Litecoin', 'crypto', 104.21, 0.01, 2, 3, 0.04, 2.8e7, 6.2e7),
  M('AAVE-USD', 'Aave', 'crypto', 284.12, 0.01, 2, 3, 0.055, 2.5e7, 5.8e7),
  M('TAO-USD', 'Bittensor', 'crypto', 412.3, 0.01, 3, 3, 0.065, 2.1e7, 4.9e7),
  M('NVDA-USD', 'Nvidia', 'stocks', 181.37, 0.01, 3, 4, 0.022, 9.6e7, 1.6e8),
  M('TSLA-USD', 'Tesla', 'stocks', 432.1, 0.01, 3, 4, 0.032, 7.1e7, 1.3e8),
  M('AAPL-USD', 'Apple', 'stocks', 254.8, 0.01, 3, 4, 0.015, 3.4e7, 7.2e7),
  M('MSFT-USD', 'Microsoft', 'stocks', 512.4, 0.01, 3, 4, 0.014, 2.9e7, 6.1e7),
  M('AMZN-USD', 'Amazon', 'stocks', 231.55, 0.01, 3, 4, 0.018, 2.6e7, 5.4e7),
  M('META-USD', 'Meta', 'stocks', 702.3, 0.01, 3, 4, 0.02, 2.3e7, 4.8e7),
  M('COIN-USD', 'Coinbase', 'stocks', 312.8, 0.01, 3, 4, 0.038, 1.9e7, 3.9e7),
  M('US500-USD', 'US 500', 'indices', 6712.3, 0.1, 3, 4, 0.009, 4.1e7, 8.8e7),
  M('XYZ100-USD', 'US Tech 100', 'indices', 24880.0, 0.1, 4, 4, 0.012, 2.9e7, 6.3e7),
  M('US30-USD', 'US 30', 'indices', 46210.0, 1, 4, 4, 0.008, 1.4e7, 3.1e7),
  M('DE40-USD', 'Germany 40', 'indices', 24112.0, 1, 4, 4, 0.01, 8.2e6, 1.9e7),
  M('GOLD-USD', 'Gold', 'metals', 4212.5, 0.1, 3, 8, 0.011, 5.8e7, 1.2e8),
  M('SILVER-USD', 'Silver', 'metals', 52.84, 0.001, 2, 8, 0.02, 2.2e7, 4.6e7),
  M('PLATINUM-USD', 'Platinum', 'metals', 1612.4, 0.1, 3, 8, 0.018, 6.4e6, 1.4e7),
  M('COPPER-USD', 'Copper', 'metals', 5.124, 0.0001, 1, 8, 0.016, 5.1e6, 1.2e7),
  M('CL-USD', 'WTI Crude Oil', 'energy', 63.42, 0.01, 2, 8, 0.024, 3.3e7, 6.8e7),
  M('BRENTOIL-USD', 'Brent Crude Oil', 'energy', 67.15, 0.01, 2, 8, 0.022, 1.6e7, 3.4e7),
  M('NATGAS-USD', 'Natural Gas', 'energy', 3.812, 0.001, 1, 8, 0.04, 9.1e6, 2.1e7)
];

/* The public Market object (see ENGINE.md). */
export function toMarket(s) {
  const priceDecimals = Math.max(0, Math.round(-Math.log10(s.tick)));
  const base = s.id.split('-')[0];
  return {
    id: s.id,
    base,
    quote: 'USD',
    name: s.name,
    category: s.category,
    tick: s.tick,
    priceDecimals,
    sizeStep: Math.pow(10, -s.sizeDecimals),
    sizeDecimals: s.sizeDecimals,
    minNotional: 10,
    maxLeverage: s.maxLeverage,
    takerFee: 0.00045,
    makerFee: 0.00015,
    maintenanceRate: 0.5 / s.maxLeverage,
    fundingIntervalH: 1,
    hours: '24/7',
    status: 'open',
    statusReason: ''
  };
}

/* Extra markets only in demo mode (?demo=1): a long symbol and name, a tiny price with 7 decimals, a 7-digit price. */
export const DEMO_MARKETS = [
  M('LONGNAMETOKEN-USD', 'Long Name Test Token Name For Layout Checks', 'crypto', 0.0004521, 0.0000001, 0, 3, 0.09, 4.1e6, 9e6),
  M('MEGAPRICE-USD', 'Seven Digit Price Test', 'indices', 1234567.0, 1, 5, 4, 0.01, 2.2e6, 5e6)
];
