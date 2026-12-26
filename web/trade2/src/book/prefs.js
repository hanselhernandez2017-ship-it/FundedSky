/* Book-area settings, saved in localStorage "fs.t2.book" and shared by the book, the tape and the column's view buttons:
     unit 'coin' | 'usd' (null follows prefs.sizeUnit), view 'both' | 'bids' | 'asks', mode 'book' | 'depth',
     group { marketId: multiplier of the book tick }, zoom (depth chart, +/- percent around the mid) */

const KEY = 'fs.t2.book';
const subs = new Set();
let state = { unit: null, view: 'both', mode: 'book', group: {}, zoom: 1 };
try { state = { ...state, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch (e) { /* keep defaults */ }

export function bookPrefs() {
  return state;
}

export function setBookPrefs(patch) {
  state = { ...state, ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  for (const fn of [...subs]) fn(state, patch);
}

export function watchBookPrefs(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}
