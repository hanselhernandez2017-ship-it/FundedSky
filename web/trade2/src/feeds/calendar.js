/* Economic Calendar tab: events from GET /api/trade/calendar (server/trade/econ.js), grouped by the trader's own date. */

import { esc, on } from '../core/dom.js';
import { poll, skeleton, empty, failed, hhmm, dayKey, dayName } from './load.js';

const IMPACT = { high: 'High', medium: 'Medium', low: 'Low' };
const dots = (level) => '<span class="fd-imp ' + level + '" role="img" aria-label="' + IMPACT[level] + ' impact" title="' + IMPACT[level] + ' Impact"><i></i><i></i><i></i></span>';
const val = (v) => (v ? esc(v) : '<span class="fa">\u2013</span>');

export function calendarView(el, ctx) {
  let job = null;
  let data = null;
  let earlier = false;

  function paint() {
    if (!data) return;
    const now = ctx.now();
    const today = dayKey(now);
    const all = (data.events || []).filter((e) => IMPACT[e.impact]);
    const shown = earlier ? all : all.filter((e) => dayKey(e.time) >= today);
    const past = all.length - all.filter((e) => dayKey(e.time) >= today).length;
    const next = shown.find((e) => e.time >= now);
    let group = 0;
    let html = '';
    for (const e of shown) {
      const k = dayKey(e.time);
      if (k !== group) {
        html += (group ? '</tbody>' : '') + '<tbody><tr class="fd-date"><th colspan="7" scope="colgroup">' + dayName(e.time, now) + '</th></tr>';
        group = k;
      }
      html += '<tr class="fd-ev' + (e.time < now ? ' past' : '') + (e === next ? ' next' : '') + '"><td class="fd-t num">' + hhmm(e.time) + '</td><td class="fd-i">' + dots(e.impact) + '</td><td class="fd-c"><b>' + val(e.currency) + '</b>' + (e.country ? '<small>' + esc(e.country) + '</small>' : '') + '</td><td class="fd-e">' + esc(e.event) + '</td>'
        + [['Actual', e.actual], ['Forecast', e.forecast], ['Previous', e.previous]].map(([l, v]) => '<td class="fd-v num" data-l="' + l + '">' + val(v) + '</td>').join('') + '</tr>';
    }
    const names = (data.providers || []).map((p) => p.name).join(', ');
    el.innerHTML = (past ? '<div class="fd-chips"><button type="button" class="tb-chip" data-fd="earlier" aria-pressed="' + earlier + '">Show Earlier</button></div>' : '')
      + (shown.length ? '<table class="fd-cal"><thead><tr><th>Time</th><th>Impact</th><th>Currency</th><th class="l">Event</th><th>Actual</th><th>Forecast</th><th>Previous</th></tr></thead>' + html + '</tbody></table>'
        + '<p class="fd-note">Times are in your time zone. Dates can change.' + (names ? ' Source: ' + esc(names) + '.' : '') + ' A dash means the figure is not available.</p>'
        : empty('No Events Scheduled', 'Upcoming economic releases show here.'));
  }

  function start() {
    if (job) job.stop();
    el.innerHTML = skeleton;
    job = poll('/api/trade/calendar', (d) => { if (!d) { el.innerHTML = failed('The Calendar'); return; } data = d; paint(); }, 60000);
  }

  const offs = [
    on(el, 'click', '[data-fd="earlier"]', () => { earlier = !earlier; paint(); const b = el.querySelector('[data-fd="earlier"]'); if (b) b.focus({ preventScroll: true }); }),
    on(el, 'click', '[data-fd="retry"]', start)
  ];
  start();
  return () => { job.stop(); offs.forEach((f) => f()); };
}
