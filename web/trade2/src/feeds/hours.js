/* Trading Hours tab: today in the trader's own time zone, one bar per exchange with a "now" line. All in the browser
   (hours-data.js); redrawn every 15 seconds. */

import { esc } from '../core/dom.js';
import { EXCHANGES, bars, statusAt, until } from './hours-data.js';

const two = (n) => String(n).padStart(2, '0');
const hm = (ms) => { const d = new Date(ms); return two(d.getHours()) + ':' + two(d.getMinutes()); };
function zoneName(now) {
  const p = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(new Date(now)).find((x) => x.type === 'timeZoneName');
  return p ? p.value : '';
}
const pc = (x) => (x * 100).toFixed(3) + '%';

export function hoursView(el, ctx) {
  function paint() {
    const now = ctx.now();
    const d = new Date(now);
    const from = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const to = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    const at = (now - from) / (to - from);
    const ticks = [];
    for (let h = 0; h < 24; h += 3) ticks.push('<span style="left:' + pc((new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).getTime() - from) / (to - from)) + '">' + two(h) + ':00</span>');
    const rows = EXCHANGES.map((ex) => {
      const s = statusAt(ex, now);
      const left = s.at == null ? '' : s.verb + ' in ' + until(s.at - now);
      const segs = bars(ex, from, to).map((b) => '<i class="fd-seg ' + (b.kind === 'open' ? 'open' : 'ext') + '" style="left:' + pc(b.left) + ';width:' + pc(b.width) + '" title="' + (b.kind === 'open' ? 'Open ' : 'Extended Hours ') + hm(b.start) + ' to ' + hm(b.end) + '"></i>').join('');
      const times = bars(ex, from, to).map((b) => (b.kind === 'open' ? 'open ' : 'extended hours ') + hm(b.start) + ' to ' + hm(b.end)).join(', ') || 'no trading today';
      return '<li class="fd-ex" data-ex="' + ex.id + '"><div class="fd-exn"><b>' + ex.name + '</b>' + (ex.note ? '<small>' + ex.note + (ex.holidayData === 'part' ? ' *' : '') + '</small>' : '') + '</div>'
        + '<div class="fd-track" role="img" aria-label="' + esc(ex.name + ' today: ' + times) + '">' + segs + '<i class="fd-now" style="left:' + pc(at) + '"></i></div>'
        + '<div class="fd-exs ' + s.state + '"><b>' + s.label + (s.holiday && s.state !== 'holiday' ? ' · Holiday Hours' : '') + '</b><span>' + left + (s.holiday ? ' · ' + esc(s.holiday) : '') + '</span></div></li>';
    }).join('');
    el.innerHTML = '<div class="fd-hhead"><span>Your Time: <b>' + hm(now) + '</b> ' + esc(zoneName(now)) + '</span><span class="fd-legend"><span><i class="open"></i>Open</span><span><i class="ext"></i>Extended Hours</span></span></div>'
      + '<div class="fd-axis" aria-hidden="true"><div>' + ticks.join('') + '</div></div>'
      + '<ul class="fd-exlist">' + rows + '</ul>'
      + '<p class="fd-note">These are the exchanges’ own hours. SkyX perpetual markets have their own status. * Only New Year and Christmas closures are shown for Tokyo, Hong Kong and Sydney; other local holidays are not. One-off closures are not shown.</p>';
  }
  paint();
  const timer = setInterval(() => { if (!document.hidden) paint(); }, 15000);
  const vis = () => { if (!document.hidden) paint(); };
  document.addEventListener('visibilitychange', vis);
  return () => { clearInterval(timer); document.removeEventListener('visibilitychange', vis); };
}
