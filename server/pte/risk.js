'use strict';
// The engine's v1 risk snapshot (Roman's Platform API v1, guide "Daily resets, risk and default rules"; openapi RiskSnapshot), read the
// same way on an account read (GET /v1/accounts/{id} -> risk, server/pte/live.js) and on each journal event (top-level risk,
// server/pte/ingest.js trackLine). Decimal strings -> numbers; a field we cannot read is null ("treat a missing value as unavailable").
//
// of(r) -> null when r is not a snapshot (risk null before activation on an older account, or an older event without one), else
//   { seq, asOfUs, max, daily, base, sod, sob, peakEq, peakClosed, locked, tradingDays, state, reasons, historyComplete, trackingSinceUs,
//     tradingDay, quality, rulesVersion }
//   max, daily   maxLossLevel, dailyLossLevel: the absolute equity lines the engine enforces (touching one breaches). null = disabled
//   base         dailyLossBase: the working day base, the higher of the adjusted day-opening balance and equity; it moves with a payout
//                or a correction (our rule, the same as rules.dayStartEquity). When absent: max(sob, sod)
//   sod, sob     startOfDayEquity, startOfDayBalance: fixed for the day, before corrections and payouts
//   peakEq, peakClosed  reporting peaks (peakEquity can be null until valued); historyComplete false: they cover only the time from
//                trackingSinceUs (a migrated account), so a higher peak of ours from before then still counts
//   locked       trailingLocked: true / false, null when the engine does not say
// newer(r, stored) -> true when r should replace stored: the guide replaces the whole snapshot when its sequence is newer
// stored(r) -> the compact copy ingest keeps on the trade account (rules.risk): the lines and peaks we show and mirror, without the
//   values that move on every mark (peakEquity, target progress, asOfUs), so a stream of marks does not rewrite the row

const num = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const int = (v) => (Number.isSafeInteger(Number(v)) && v !== null && v !== '' && typeof v !== 'boolean' ? Number(v) : null);
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n || 40) : null);

function of(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const sod = num(r.startOfDayEquity); const sob = num(r.startOfDayBalance);
  const both = [sod, sob].filter((x) => x !== null);
  const b = num(r.dailyLossBase);
  return {
    seq: int(r.sequence), asOfUs: int(r.asOfUs),
    max: num(r.maxLossLevel), daily: num(r.dailyLossLevel), base: b !== null ? b : both.length ? Math.max(...both) : null, sod, sob,
    peakEq: num(r.peakEquity), peakClosed: num(r.peakClosedBalance), locked: typeof r.trailingLocked === 'boolean' ? r.trailingLocked : null,
    tradingDays: int(r.tradingDays), state: str(r.tradingState, 20),
    reasons: Array.isArray(r.reasons) ? r.reasons.filter((x) => typeof x === 'string').slice(0, 10).map((x) => x.slice(0, 60)) : [],
    historyComplete: typeof r.historyComplete === 'boolean' ? r.historyComplete : null, trackingSinceUs: int(r.trackingSinceUs),
    tradingDay: int(r.tradingDay), quality: str(r.startOfDayQuality, 20), rulesVersion: int(r.rulesVersion)
  };
}

function newer(r, stored) {
  if (!r) return false;
  if (!stored || typeof stored !== 'object') return true;
  const a = int(r.seq); const b = int(stored.seq);
  return a === null || b === null || a > b;
}

function stored(r) {
  if (!r) return null;
  return { seq: r.seq, max: r.max, daily: r.daily, base: r.base, peakClosed: r.peakClosed, locked: r.locked, state: r.state, historyComplete: r.historyComplete, trackingSinceUs: r.trackingSinceUs, quality: r.quality };
}

module.exports = { of, newer, stored };
