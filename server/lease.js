// Single-runner leases for background jobs, across app instances: a kv row { at, by } that the holder refreshes (a heartbeat)
// while it works. Another instance can take the lease only once `at` is older than `staleSec`, so a slow run keeps it and a
// crashed one gives it up after staleSec. The heartbeat stops after `maxSec`: a run stuck for that long loses the lease, and
// `lost` tells the run to stop at its next check.
// release(): deletes the row if it is still ours (the next run may start at once). release({ keep: true }) puts the run's start
// time back in `at`, so no instance starts again until staleSec after this run started (the feed uses this: one tick a minute in
// total, not one per instance; a tick longer than that lets the next one start as soon as it ends).
const crypto = require('crypto');
const db = require('./db');
const TAKE = `INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now(), 'by', $2::text)) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v, updated_at=now()
  WHERE (kv.v->>'at') IS NULL OR (kv.v->>'at')::timestamptz < now() - make_interval(secs => $3) RETURNING v->>'at' AS at`;
const BEAT = "UPDATE kv SET v = jsonb_set(v, '{at}', to_jsonb(now())), updated_at=now() WHERE k=$1 AND v->>'by' = $2 RETURNING k";
async function acquire(key, { staleSec, beatSec = Math.max(5, Math.floor(staleSec / 4)), maxSec = 3600 } = {}) {
  if (!(staleSec > 0)) throw new Error('lease: staleSec is required');
  const by = crypto.randomBytes(8).toString('hex');
  const got = await db.one(TAKE, [key, by, staleSec]);
  if (!got) return null;
  const L = { key, by, lost: false, started: Date.now(), at0: got.at };
  const give = (why) => { if (L.lost) return; L.lost = true; clearInterval(L.timer); console.error(`[lease] ${key}: ${why}`); };
  L.beat = async () => {
    if (L.lost) return false;
    if (Date.now() - L.started > maxSec * 1000) { give(`run longer than ${maxSec} s, lease left to go stale`); return false; }
    try { if (!(await db.one(BEAT, [key, by]))) give('lease taken over by another runner'); } catch (e) { console.error(`[lease] ${key} heartbeat`, e.message); }
    return !L.lost;
  };
  L.timer = setInterval(() => { L.beat(); }, beatSec * 1000); L.timer.unref();
  L.release = async ({ keep = false } = {}) => {
    clearInterval(L.timer); L.lost = true;
    if (keep) return db.q("UPDATE kv SET v = jsonb_set(v, '{at}', to_jsonb($3::text)), updated_at=now() WHERE k=$1 AND v->>'by' = $2", [key, by, L.at0]).then(() => {}).catch((e) => console.error(`[lease] ${key} release`, e.message));
    await db.q("DELETE FROM kv WHERE k=$1 AND v->>'by' = $2", [key, by]).catch((e) => console.error(`[lease] ${key} release`, e.message));
  };
  return L;
}
module.exports = { acquire };
