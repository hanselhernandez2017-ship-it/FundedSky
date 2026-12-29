/* The bottom panel's three tabs that are not about the account: News, Economic Calendar and Trading Hours. They work signed
   out. tables/index.js owns the tab strip and calls show(tab) / hide(); each view draws inside the panel's body. */

import { newsView } from './news.js';
import { calendarView } from './calendar.js';
import { hoursView } from './hours.js';

export const FEED_TABS = [['news', 'News'], ['calendar', 'Economic Calendar'], ['hours', 'Trading Hours']];
export const FEED_PHONE_TABS = [['news', 'News'], ['calendar', 'Calendar'], ['hours', 'Hours']];
const VIEWS = { news: newsView, calendar: calendarView, hours: hoursView };
export const isFeed = (tab) => Object.prototype.hasOwnProperty.call(VIEWS, tab);

export function createFeed(body, ctx) {
  let tab = null;
  let off = null;
  function hide() {
    if (off) off();
    off = null;
    tab = null;
  }
  return {
    hide,
    show(next) {
      if (tab === next) return;
      hide();
      tab = next;
      body.innerHTML = '<div class="fd fd-' + next + '"></div>';
      body.scrollTop = 0;
      off = VIEWS[next](body.firstChild, ctx);
    }
  };
}

/* a tab strip too narrow for its tabs scrolls: fade the side with more, and keep the chosen tab in sight */
export function tabStrip(el) {
  const fade = () => {
    el.classList.toggle('fd-xl', el.scrollLeft > 1);
    el.classList.toggle('fd-xr', el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
  };
  el.addEventListener('scroll', fade, { passive: true });
  const ro = window.ResizeObserver ? new ResizeObserver(fade) : null;
  if (ro) ro.observe(el);
  return {
    reveal() {
      const b = el.querySelector('[aria-selected="true"]');
      if (b) {
        const a = b.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        if (a.left < r.left) el.scrollLeft -= r.left - a.left + 16;
        else if (a.right > r.right) el.scrollLeft += a.right - r.right + 16;
      }
      fade();
    },
    stop() { if (ro) ro.disconnect(); el.removeEventListener('scroll', fade); }
  };
}
