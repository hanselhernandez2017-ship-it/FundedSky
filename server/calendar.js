// FundedSky Trade market calendar. Perpetual markets run 24 hours a day, 7 days a week, so there are no market holidays, no early
// closes and no "market closed" days. What the calendar knows instead (all in UTC):
//   - funding: perpetuals settle funding every hour, on the hour (FUNDING_HOURS = 1). fundingTimes and nextFunding give the moments.
//   - the trading day: it starts at 00:00 UTC (day start equity and the daily loss line reset then). dayStart and nextDayStart.
//   - optional macro events: dates staff list in Back Office > Content > News (see dc_content.js). Nothing is kept here.
// holidays(), calendar() and holidayShut() stay as stubs that say "nothing is ever shut", because older callers (the simulator and
// the trader app's hours popup) still ask. They return an empty list and false, so they never block or delay anything.
const FUNDING_HOURS = 1;
const HOUR = 3600e3;
const DAY = 864e5;
const asDate = (x) => (x instanceof Date ? x : new Date(x == null ? Date.now() : x));
// 'YYYY-MM-DD' (UTC) for a moment
const dayOf = (now = new Date()) => asDate(now).toISOString().slice(0, 10);
// The funding moments in the hour range [from, to]: every FUNDING_HOURS on the hour, UTC
function fundingTimes(from, to) {
  const f = asDate(from).getTime(); const t = asDate(to).getTime(); const step = FUNDING_HOURS * HOUR; const out = [];
  for (let x = Math.ceil(f / step) * step; x <= t && out.length < 1000; x += step) out.push(new Date(x));
  return out;
}
// The next funding moment strictly after now
const nextFunding = (now = new Date()) => { const step = FUNDING_HOURS * HOUR; return new Date((Math.floor(asDate(now).getTime() / step) + 1) * step); };
// 00:00 UTC of the day that holds the moment, and of the next day
const dayStart = (now = new Date()) => new Date(Math.floor(asDate(now).getTime() / DAY) * DAY);
const nextDayStart = (now = new Date()) => new Date(dayStart(now).getTime() + DAY);
// Markets never close for a holiday
const holidays = () => [];
const calendar = () => [];
const holidayShut = () => false;
module.exports = { FUNDING_HOURS, holidays, calendar, holidayShut, fundingTimes, nextFunding, dayStart, nextDayStart, dayOf };
