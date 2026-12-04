// Trader videos for the website's video wall, managed in Back Office > Content > Trader Videos.
// Kept in Postgres in 1 MB pieces: Railway's disk is wiped on every deploy, and a range request
// (what browsers send to play and seek a video) reads only the pieces it needs.
const db = require('./db');
const { bad } = require('./util');

const MAX = 60 * 1024 * 1024; // per video
const PIECE = 1024 * 1024;
const POSTER_MAX = 1024 * 1024;
const TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };
const PTYPES = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };

let ready = null;
const init = () => ready || (ready = db.q(`
CREATE TABLE IF NOT EXISTS trader_videos (
  id serial PRIMARY KEY, name text NOT NULL, caption text NOT NULL DEFAULT '', live boolean NOT NULL DEFAULT false,
  verified boolean NOT NULL DEFAULT false, ord int NOT NULL DEFAULT 0, mime text NOT NULL, size int NOT NULL,
  poster bytea, poster_mime text, ver int NOT NULL DEFAULT 1, created_by int,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS trader_video_pieces (
  video_id int NOT NULL REFERENCES trader_videos(id) ON DELETE CASCADE, n int NOT NULL, data bytea NOT NULL,
  PRIMARY KEY (video_id, n));`).catch((e) => { ready = null; throw e; }));

const txt = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const hdr = (req, k) => { try { return decodeURIComponent(req.get(k) || ''); } catch (e) { return ''; } };
const changed = () => { try { require('./landing').clear(); } catch (e) { /* not loaded */ } };
const ext = (m) => TYPES[m] || 'mp4';

async function list() {
  await init();
  return db.all(`SELECT id, name, caption, live, verified, ord, mime, size, ver, (poster IS NOT NULL) has_poster, created_at, updated_at
    FROM trader_videos ORDER BY ord, id`);
}

// What the website shows: live videos, in order
async function publicList() {
  const rows = (await list()).filter((v) => v.live);
  return rows.map((v) => ({ id: v.id, name: v.name, sub: v.caption, verified: v.verified,
    src: `/v/trader/${v.id}.${ext(v.mime)}?v=${v.ver}`, poster: v.has_poster ? `/v/trader/${v.id}.jpg?v=${v.ver}` : '' }));
}

// The video is the whole request body; name and caption come in X-Video-Name and X-Video-Caption
async function create(req) {
  await init();
  const mime = String(req.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!TYPES[mime]) bad('Upload an MP4, WebM or MOV video.');
  const body = req.body;
  if (!Buffer.isBuffer(body) || !body.length) bad('The video file is empty.');
  if (body.length > MAX) bad('That video is larger than 60 MB. Export it smaller and try again.', 413);
  const name = txt(hdr(req, 'x-video-name'), 60); if (!name) bad('Give the video a name.');
  const caption = txt(hdr(req, 'x-video-caption'), 80);
  return db.tx(async (c) => {
    const o = await c.one('SELECT COALESCE(max(ord), 0) + 1 n FROM trader_videos');
    const v = await c.one(`INSERT INTO trader_videos (name, caption, mime, size, ord, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [name, caption, mime, body.length, o.n, req.user && req.user.id]);
    for (let i = 0, n = 0; i < body.length; i += PIECE, n++) await c.q('INSERT INTO trader_video_pieces (video_id, n, data) VALUES ($1,$2,$3)', [v.id, n, body.subarray(i, i + PIECE)]);
    return { id: v.id };
  });
}

async function setPoster(id, req) {
  await init();
  const mime = String(req.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!PTYPES[mime]) bad('The cover must be a JPEG, WebP or PNG image.');
  if (!Buffer.isBuffer(req.body) || !req.body.length) bad('The cover image is empty.');
  if (req.body.length > POSTER_MAX) bad('The cover image is larger than 1 MB.');
  const r = await db.one('UPDATE trader_videos SET poster=$2, poster_mime=$3, ver=ver+1, updated_at=now() WHERE id=$1 RETURNING id', [+id, req.body, mime]);
  if (!r) bad('Video not found', 404); changed(); return { ok: true };
}

async function update(id, b) {
  await init();
  const cur = await db.one('SELECT * FROM trader_videos WHERE id=$1', [+id]); if (!cur) bad('Video not found', 404);
  const name = b.name === undefined ? cur.name : txt(b.name, 60); if (!name) bad('Give the video a name.');
  const caption = b.caption === undefined ? cur.caption : txt(b.caption, 80);
  const live = b.live === undefined ? cur.live : !!b.live;
  const verified = b.verified === undefined ? cur.verified : !!b.verified;
  await db.q('UPDATE trader_videos SET name=$2, caption=$3, live=$4, verified=$5, updated_at=now() WHERE id=$1', [+id, name, caption, live, verified]);
  changed(); return { ok: true };
}

async function order(ids) {
  await init();
  if (!Array.isArray(ids) || ids.some((x) => !Number.isInteger(+x))) bad('Send the videos in their new order.');
  await db.tx(async (c) => { for (let i = 0; i < ids.length; i++) await c.q('UPDATE trader_videos SET ord=$2 WHERE id=$1', [+ids[i], i + 1]); });
  changed(); return { ok: true };
}

async function remove(id) {
  await init();
  const r = await db.one('DELETE FROM trader_videos WHERE id=$1 RETURNING name', [+id]); if (!r) bad('Video not found', 404);
  changed(); return { ok: true, name: r.name };
}

// GET /v/trader/:id.:ext — the video (with range support) or, for .jpg, its cover. Hidden videos only for staff.
async function serve(req, res) {
  await init();
  const m = /^(\d{1,9})\.(mp4|webm|mov|jpg)$/.exec(req.params.file || ''); if (!m) return res.status(404).end();
  // hidden videos: only a staff session that passed two-step login from an allowed network (the same check as the back office)
  const staff = require('./auth').staffOk(req.user);
  const v = await db.one(`SELECT id, live, mime, size, poster_mime, ${m[2] === 'jpg' ? 'poster' : 'NULL poster'} FROM trader_videos WHERE id=$1`, [+m[1]]);
  if (!v || (!v.live && !staff)) return res.status(404).end();
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Cache-Control', v.live ? 'public, max-age=86400' : 'private, no-store');
  if (m[2] === 'jpg') { if (!v.poster) return res.status(404).end(); res.type(v.poster_mime || 'image/jpeg'); return res.end(v.poster); }
  const size = v.size; let start = 0; let end = size - 1; let part = false;
  const rg = /^bytes=(\d*)-(\d*)$/.exec(req.get('range') || '');
  if (rg && (rg[1] || rg[2])) {
    part = true;
    if (rg[1]) { start = +rg[1]; end = rg[2] ? Math.min(+rg[2], size - 1) : size - 1; } else { start = Math.max(0, size - +rg[2]); }
    if (start >= size || start > end) { res.set('Content-Range', `bytes */${size}`); return res.status(416).end(); }
    end = Math.min(end, start + 8 * PIECE - 1); // at most 8 MB per answer; the browser asks for the rest
  }
  res.set('Accept-Ranges', 'bytes'); res.type(v.mime);
  res.set('Content-Length', String(end - start + 1));
  if (part) { res.status(206); res.set('Content-Range', `bytes ${start}-${end}/${size}`); }
  if (req.method === 'HEAD') return res.end();
  const a = Math.floor(start / PIECE); const z = Math.floor(end / PIECE);
  for (let n = a; n <= z; n += 4) {
    const rows = await db.all('SELECT n, data FROM trader_video_pieces WHERE video_id=$1 AND n BETWEEN $2 AND $3 ORDER BY n', [v.id, n, Math.min(z, n + 3)]);
    for (const r of rows) {
      const off = r.n * PIECE; const s = Math.max(start, off) - off; const e = Math.min(end, off + r.data.length - 1) - off + 1;
      if (!res.write(r.data.subarray(s, e))) await new Promise((ok) => res.once('drain', ok));
    }
  }
  res.end();
}

module.exports = { MAX, POSTER_MAX, init, list, publicList, create, setPoster, update, order, remove, serve };
