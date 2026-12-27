/* Sizing helpers shared by the ticket, the chart and the tables. Pure functions: no DOM, no engine calls.
   Account rules come from the engine (ENGINE.md, Account.rules). Practice accounts have rules: null. */

/* Round a size down to the market's step. */
export function floorStep(size, step) {
  if (!(size > 0)) return 0;
  if (!(step > 0)) return size;
  return Math.floor(size / step + 1e-9) * step;
}

/* Size that loses riskUsd if price goes from entry to stop. null when it can't be worked out. */
export function sizeForRisk({ riskUsd, entry, stop, step }) {
  const d = Math.abs(entry - stop);
  if (!(riskUsd > 0) || !(d > 0)) return null;
  return floorStep(riskUsd / d, step);
}

/* Dollars the trader can still lose before the nearer of Daily Loss and Max Loss. null for practice accounts. */
export function lossRoom(account) {
  const r = account && account.rules;
  if (!r) return null;
  const left = [r.dailyLoss && r.dailyLoss.left, r.maxLoss && r.maxLoss.left].filter((v) => typeof v === 'number');
  return left.length ? Math.max(0, Math.min(...left)) : null;
}

/* Biggest size whose loss at the stop stays inside lossRoom, with a safety buffer (default 90% of the room) for
   slippage and fees. Needs a stop: without one any size could breach, so it returns null. */
export function ruleSafeSize({ account, entry, stop, step, buffer = 0.9 }) {
  const room = lossRoom(account);
  if (room == null || stop == null) return null;
  return sizeForRisk({ riskUsd: room * buffer, entry, stop, step });
}
