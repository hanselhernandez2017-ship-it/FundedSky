/* What the News and Economic Calendar tabs share: read a public feed route, again every minute while the page is visible, and
   say loading, failed or the answer. A failed refresh keeps what is on screen. */

export function poll(url, done, everyMs) {
  let gone = false;
  let busy = false;
  let have = false;
  async function read() {
    if (gone || busy) return;
    busy = true;
    try {
      const r = await fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error(String(r.status));
      const data = await r.json();
      if (!gone) { have = true; done(data); }
    } catch (e) {
      console.warn(e);
      if (!gone && !have) done(null);
    }
    busy = false;
  }
  const timer = setInterval(() => { if (!document.hidden) read(); }, everyMs || 60000);
  const vis = () => { if (!document.hidden) read(); };
  document.addEventListener('visibilitychange', vis);
  read();
  return { read, stop() { gone = true; clearInterval(timer); document.removeEventListener('visibilitychange', vis); } };
}

export const skeleton = '<div class="fd-skel" role="status" aria-label="Loading">' + '<i></i>'.repeat(5) + '</div>';
export const empty = (title, hint) => '<div class="empty tb-empty"><b>' + title + '</b><span>' + hint + '</span></div>';
export const failed = (what) => '<div class="empty tb-empty" role="alert"><b>Couldn’t Load ' + what + '</b><button class="btn sm" data-fd="retry">Retry</button></div>';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const two = (n) => String(n).padStart(2, '0');
/* the trader's own time zone */
export const hhmm = (ms) => { const d = new Date(ms); return two(d.getHours()) + ':' + two(d.getMinutes()); };
export const dayKey = (ms) => { const d = new Date(ms); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); };
export const shortDay = (ms) => { const d = new Date(ms); return MON[d.getMonth()] + ' ' + d.getDate(); };
export function dayName(ms, now) {
  const d = new Date(now);
  const at = (n) => dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime());
  const k = dayKey(ms);
  const rel = k === at(0) ? 'Today, ' : k === at(1) ? 'Tomorrow, ' : k === at(-1) ? 'Yesterday, ' : '';
  return rel + WD[new Date(ms).getDay()] + ' ' + shortDay(ms);
}
