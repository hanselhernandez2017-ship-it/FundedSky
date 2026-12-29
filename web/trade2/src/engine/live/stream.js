/* THE one server-sent events stream of this tab (GET /api/trade/stream?m=&iv=&acct=). The server allows 8 per address, so
   nothing else may open an EventSource. The stream carries one market, one timeframe and one account; changing any of them
   closes it and opens a new one (changes made in the same turn are batched).

   createStream()
     open() / close()
     focus({ market, iv })      which market and timeframe the q / book / trades / candle events are for
     setAccount(id)             whose `acct` events arrive (server id '123' or 'T123'; null: none)
     on(event, cb) -> off       hello, mids, q, book, trades, candle, status, acct, marks, signedout: cb(data, market, iv)
                                (mids: the markets whose mid moved, 4 times a second, the whole list on connect; marks: the
                                account's held markets whose mark moved, up to 10 times a second), copy (Copy Trading results for a leader action)
                                'conn': cb({ state, since, reason }) on every connection change
     conn() · focused() · account() (the server id the stream carries) */

const EVENTS = ['hello', 'mids', 'q', 'book', 'trades', 'candle', 'status', 'acct', 'marks', 'copy', 'signedout'];
const BACKOFF = [1000, 2000, 4000, 8000, 15000, 30000];
/* mids arrive at least every second, so this long without any event means the connection is dead */
const SILENT_MS = 20000;
/* after this many failures in a row the state reads 'down' instead of 'reconnecting' (retries go on) */
const DOWN_AFTER = 5;

export function createStream() {
  const listeners = new Map();
  let es = null;
  let wanted = false;
  let market = null;
  let iv = '15m';
  let acct = null;
  let fails = 0;
  let lastAt = 0;
  let retry = null;
  let watchdog = null;
  let pending = false;
  let conn = { state: 'connecting', since: Date.now(), reason: '' };

  function fire(ev, ...args) {
    for (const cb of listeners.get(ev) || []) {
      try { cb(...args); } catch (e) { console.error(e); }
    }
  }
  function setConn(state, reason = '') {
    if (conn.state === state && conn.reason === reason) return;
    conn = { state, since: Date.now(), reason };
    fire('conn', conn);
  }
  function drop() {
    if (es) es.close();
    es = null;
    clearTimeout(retry);
    retry = null;
  }
  function failed() {
    drop();
    if (!wanted) return;
    fails++;
    setConn(fails >= DOWN_AFTER ? 'down' : 'reconnecting', 'Live prices are not connected. Retrying.');
    /* a little jitter so every tab does not come back in the same instant */
    retry = setTimeout(connect, BACKOFF[Math.min(fails, BACKOFF.length) - 1] * (1 + Math.random() * 0.3));
  }
  function connect() {
    drop();
    if (!wanted) return;
    const q = [];
    if (market) q.push('m=' + encodeURIComponent(market));
    q.push('iv=' + encodeURIComponent(iv));
    if (acct) q.push('acct=' + encodeURIComponent(acct));
    const mine = new EventSource('/api/trade/stream?' + q.join('&'), { withCredentials: true });
    const m = market;
    const tf = iv;
    es = mine;
    lastAt = Date.now();
    /* the market the server says this stream carries (hello). It never swaps in another market, but if it ever did, or a market
       is not available on this account (hello market null), market events are dropped rather than shown under the asked name */
    let carried;
    const MARKET_EV = { q: 1, book: 1, trades: 1, candle: 1 };
    for (const ev of EVENTS) {
      mine.addEventListener(ev, (msg) => {
        /* events of a replaced stream belong to the old market: ignore them */
        if (es !== mine) return;
        lastAt = Date.now();
        let data;
        try { data = JSON.parse(msg.data); } catch (e) { return; }
        if (ev === 'hello') {
          fails = 0;
          carried = data.market || null;
          setConn('live');
        }
        if (MARKET_EV[ev] && (carried === undefined || (m && carried !== m))) return;
        /* with no market asked for, the server picks one and says which in hello */
        fire(ev, data, m || (ev === 'hello' ? data.market : carried || null), tf);
      });
    }
    mine.onerror = () => { if (es === mine) failed(); };
  }
  function reopen() {
    if (pending || !wanted) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      if (wanted) connect();
    }, 0);
  }

  return {
    open() {
      if (wanted) return;
      wanted = true;
      setConn('connecting');
      watchdog = setInterval(() => { if (es && Date.now() - lastAt > SILENT_MS) failed(); }, 5000);
      reopen();
    },
    close() {
      wanted = false;
      clearInterval(watchdog);
      drop();
      setConn('down', 'Disconnected');
    },
    focus(f) {
      const m = f.market || market;
      const tf = f.iv || iv;
      if (m === market && tf === iv) return;
      market = m;
      iv = tf;
      reopen();
    },
    setAccount(id) {
      const a = id || null;
      if (a === acct) return;
      acct = a;
      reopen();
    },
    on(ev, cb) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(cb);
      return () => listeners.get(ev).delete(cb);
    },
    conn: () => conn,
    /* ms since the last event, or null before the first stream */
    age: () => (es && lastAt ? Date.now() - lastAt : null),
    focused: () => ({ market, iv }),
    account: () => (acct ? String(acct).replace(/^T/i, '') : null)
  };
}
