// Blog: articles at /blog on the main domain, written in Back Office › Blog (or imported with tools/blog/import.js).
// Posts are rows in blog_posts (server/schema.sql). The body is markdown and is turned into HTML here when a page is served:
// raw HTML in the markdown never reaches the page (tags are dropped, the rest is escaped), links only go to http(s), mailto or
// our own paths, and pictures only come from Unsplash. Categories are a fixed list staff can edit (kv 'blog.categories').
// Public pages read a cached list of published posts (30 seconds; any change from the back office clears it at once).
// Covers: every post shows the branded cover made from its title and category (server/blogcover.js) unless the post is set to use its
// Unsplash photo instead. That choice is kv 'blog.coverPhoto', { "<post id>": true } for the posts that use their photo, so no column is needed.
const fs = require('fs');
const path = require('path');
const db = require('./db');
const { bad, clean } = require('./util');
const BC = require('./blogcover');

const DEF_CATS = ['Getting Started', 'Prop Firm Basics', 'Risk Management', 'Trading Psychology', 'Funded Trader Life', 'Payouts and Profit', 'FundedSky News'];
const PER = 9;
const AUTHOR = 'FundedSky Team';
// slugs that would clash with the blog's own addresses
const RESERVED = new Set(['category', 'page', 'feed', 'rss', 'search', 'tag', 'author', 'new', 'edit', 'admin', 'api']);

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slugify = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '');

// ---------- pictures: Unsplash only (the owner's rule), sized by Unsplash's own image service ----------
function unsplash(u) {
  let x; try { x = new URL(String(u || '').trim()); } catch (e) { return null; }
  if (x.protocol !== 'https:' || x.hostname !== 'images.unsplash.com' || x.username || x.password || x.port) return null;
  // Unsplash+ pictures (images.unsplash.com/premium_photo-…) are not under the free licence, so they are refused too
  if (/^\/premium/i.test(x.pathname)) return null;
  return x;
}
function sized(u, w, h) {
  const x = unsplash(u); if (!x) return '';
  x.searchParams.set('auto', 'format'); x.searchParams.set('fit', 'crop'); x.searchParams.set('q', '75'); x.searchParams.set('w', String(w));
  if (h) x.searchParams.set('h', String(h)); else x.searchParams.delete('h');
  return x.toString();
}

// ---------- markdown to safe HTML ----------
// Links: web addresses, email, our own paths and in-page anchors. Anything else (javascript:, data:, //host) is dropped.
function safeUrl(u) {
  const s = String(u || '').trim();
  if (/^https?:\/\/[^\s"'<>\\]+$/i.test(s) || /^mailto:[^\s"'<>\\]+$/i.test(s) || /^\/(?![\/\\])[^\s"'<>\\]*$/.test(s) || /^#[\w-]+$/.test(s)) return s;
  return null;
}
const OWN = /^https?:\/\/([a-z0-9-]+\.)*fundedsky\.(com|localhost)(:\d+)?(\/|$)/i;
const stripTags = (t) => t.replace(/<!--[\s\S]*?(-->|$)/g, '').replace(/<\/?[a-zA-Z][^>]*>?/g, '');

function inline(src) {
  const keep = [];
  const put = (h) => '\u0000' + (keep.push(h) - 1) + '\u0000';
  let t = String(src);
  // code spans keep their text exactly (escaped)
  t = t.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (m, f, c) => put('<code>' + esc(c.trim()) + '</code>'));
  // <https://…> autolinks, before tags are dropped
  t = t.replace(/<(https?:\/\/[^\s<>"]+)>/gi, (m, u) => { const s = safeUrl(u); return s ? put(`<a href="${esc(s)}"${OWN.test(s) ? '' : ' target="_blank" rel="noopener noreferrer"'}>${esc(s)}</a>`) : ''; });
  // raw HTML never reaches the page
  t = t.replace(/<(script|style|iframe|object|embed|template|noscript|svg|math)\b[\s\S]*?(<\/\1\s*>|$)/gi, '');
  t = stripTags(t);
  // pictures: Unsplash only; anything else shows its alt text
  t = t.replace(/!\[([^\]]*)\]\(\s*<?((?:[^()\s<>]|\([^()\s<>]*\))+)>?(?:\s+"[^"]*")?\s*\)/g, (m, alt, u) => { const s = sized(u, 1400); return s ? put(`<img class="bp-img" src="${esc(s)}" alt="${esc(alt)}" loading="lazy" decoding="async">`) : esc(alt); });
  // links
  t = t.replace(/\[([^\]]+)\]\(\s*<?((?:[^()\s<>]|\([^()\s<>]*\))+)>?(?:\s+"[^"]*")?\s*\)/g, (m, txt, u) => { const s = safeUrl(u); const inner = emph(esc(txt)); if (!s) return put(inner); return put(`<a href="${esc(s)}"${/^https?:/i.test(s) && !OWN.test(s) ? ' target="_blank" rel="noopener noreferrer"' : ''}>${inner}</a>`); });
  // an HTML entity someone typed (&mdash;, &#8217;) stays an entity: it is plain text either way
  t = emph(esc(t).replace(/&amp;(#\d{1,6}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,15});/gi, '&$1;')).replace(/ {2,}\n|\\\n/g, '<br>').replace(/\n/g, ' ');
  for (let k = 0; k < 4 && /\u0000\d+\u0000/.test(t); k++) t = t.replace(/\u0000(\d+)\u0000/g, (m, i) => keep[+i] || '');
  return t;
}
// bold, italic and strike-through on text that is already escaped
function emph(t) {
  return t.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>').replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/(^|[^*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, '$1<em>$2</em>').replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
}

const RX = {
  fence: /^ {0,3}(`{3,}|~{3,})/, head: /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/, hr: /^ {0,3}([-*_])(\s*\1){2,}\s*$/, quote: /^ {0,3}>/,
  li: /^( {0,3})([-*+]|\d{1,9}[.)])\s+/, tsep: /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
};
const isTable = (a, b) => a != null && b != null && a.includes('|') && RX.tsep.test(b);
const blockStart = (l, next) => RX.fence.test(l) || RX.head.test(l) || RX.hr.test(l) || RX.quote.test(l) || RX.li.test(l) || isTable(l, next);
const cells = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

function blocks(src, depth, ids) {
  const L = String(src).split('\n'); const out = []; let i = 0;
  while (i < L.length) {
    const l = L[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = RX.fence.exec(l))) { const f = m[1]; const code = []; i++; while (i < L.length && !(L[i].trim().startsWith(f[0].repeat(f.length)) && !L[i].trim().slice(f.length).trim())) code.push(L[i++]); i++; out.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>'); continue; }
    if ((m = RX.head.exec(l))) {
      const n = m[1].length; const tag = n <= 2 ? 'h2' : n === 3 ? 'h3' : 'h4'; const html = inline(m[2]);
      let id = slugify(html.replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/g, '')) || 'section'; const base = id; let k = 2; while (ids.has(id)) id = base + '-' + k++; ids.add(id);
      out.push(`<${tag} id="${id}">${html}</${tag}>`); i++; continue;
    }
    if (RX.hr.test(l)) { out.push('<hr>'); i++; continue; }
    if (RX.quote.test(l)) { const q = []; while (i < L.length && L[i].trim() && (RX.quote.test(L[i]) || (q.length && !blockStart(L[i], L[i + 1])))) q.push(L[i++].replace(/^ {0,3}> ?/, '')); out.push('<blockquote>' + (depth < 4 ? blocks(q.join('\n'), depth + 1, ids) : '<p>' + inline(q.join('\n')) + '</p>') + '</blockquote>'); continue; }
    if (isTable(l, L[i + 1])) {
      const head = cells(l); const al = cells(L[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : '')); i += 2; const rows = [];
      while (i < L.length && L[i].trim() && L[i].includes('|')) rows.push(cells(L[i++]));
      const td = (t, c, j) => `<${t}${al[j] ? ` style="text-align:${al[j]}"` : ''}>${inline(c || '')}</${t}>`;
      out.push(`<div class="bp-tw"><table><thead><tr>${head.map((c, j) => td('th', c, j)).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((x, j) => td('td', r[j], j)).join('')}</tr>`).join('')}</tbody></table></div>`); continue;
    }
    if ((m = RX.li.exec(l))) {
      const ord = /\d/.test(m[2]); const ind = m[1].length; const start = ord ? parseInt(m[2], 10) : 1; const items = []; let cur = null; let gap = false;
      while (i < L.length) {
        const x = L[i]; const mm = RX.li.exec(x);
        if (!x.trim()) { gap = true; i++; continue; }
        if (mm && mm[1].length <= ind + 1 && /\d/.test(mm[2]) === ord) { cur = [x.slice(mm[0].length)]; items.push(cur); gap = false; i++; continue; }
        const lead = x.length - x.trimStart().length;
        if (cur && (lead >= ind + 2 || (!gap && !blockStart(x, L[i + 1])))) { cur.push(gap ? '\n' + x.slice(Math.min(lead, ind + 4)) : x.slice(Math.min(lead, ind + 4))); gap = false; i++; continue; }
        break;
      }
      // a tight item is its text plus any nested list under it; an item with blank lines inside is laid out as paragraphs
      const li = (it) => { const body = it.join('\n'); if (depth >= 4) return inline(body); if (/\n\s*\n/.test(body)) return blocks(body, depth + 1, ids); const k = it.findIndex((x, j) => j > 0 && blockStart(x.trim())); return k < 0 ? inline(body) : inline(it.slice(0, k).join('\n')) + blocks(it.slice(k).join('\n'), depth + 1, ids); };
      out.push(ord ? `<ol${start !== 1 ? ` start="${start}"` : ''}>${items.map((it) => `<li>${li(it)}</li>`).join('')}</ol>` : `<ul>${items.map((it) => `<li>${li(it)}</li>`).join('')}</ul>`); continue;
    }
    const p = [l]; i++;
    while (i < L.length && L[i].trim() && !blockStart(L[i], L[i + 1])) p.push(L[i++]);
    out.push('<p>' + inline(p.join('\n')) + '</p>');
  }
  return out.join('\n');
}
// The body of an article as HTML: safe to put straight into the page
function render(mdSrc) { return blocks(String(mdSrc || '').replace(/\u0000/g, '').replace(/\r\n?/g, '\n').replace(/\t/g, '    '), 0, new Set()); }
// Minutes to read, at about 225 words a minute
function readMin(mdSrc) { const words = String(mdSrc || '').replace(/```[\s\S]*?```/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\]\([^)]*\)/g, ']').replace(/[#>*_`~|[\]-]/g, ' ').split(/\s+/).filter(Boolean).length; return Math.max(1, Math.round(words / 225)); }

// ---------- categories ----------
// c: a transaction's client (the boot seed); the shared pool otherwise
async function cats(c) {
  const r = await (c || db).one("SELECT v FROM kv WHERE k='blog.categories'").catch(() => null);
  const L = r && Array.isArray(r.v) ? r.v.map((x) => clean(x, 40)).filter(Boolean) : [];
  return L.length ? L : DEF_CATS.slice();
}
async function saveCats(list, actor) {
  if (!Array.isArray(list)) bad('Send the list of categories.');
  const L = []; for (const x of list) { const n = clean(x, 40).replace(/\s+/g, ' '); if (!n) continue; if (!slugify(n)) bad(`"${n}" needs letters or numbers.`); if (L.some((y) => slugify(y) === slugify(n))) bad(`"${n}" is in the list twice.`); L.push(n); }
  if (!L.length) bad('Keep at least one category.'); if (L.length > 30) bad('Keep it to 30 categories or fewer.');
  const was = await cats();
  const used = await db.all("SELECT category, count(*)::int n FROM blog_posts GROUP BY category");
  const gone = used.filter((u) => u.n && !L.includes(u.category));
  if (gone.length) bad(`${gone.map((g) => `"${g.category}" is used by ${g.n} ${g.n === 1 ? 'post' : 'posts'}`).join('; ')}. Move ${gone.reduce((t, g) => t + g.n, 0) === 1 ? 'it' : 'them'} to another category first.`);
  await db.q("INSERT INTO kv(k,v) VALUES('blog.categories',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify(L)]);
  await require('./core').audit(actor, 'blog.categories', 'categories', { was, now: L });
  clear(); return L;
}

// ---------- posts (back office) ----------
const COLS = 'id, slug, title, summary, body, category, cover_url, cover_credit, author, status, featured, seo_title, seo_description, read_min, published_at, created_at, updated_at, created_by, updated_by';
async function listAll() {
  const ids = await photoIds();
  return (await db.all(`SELECT ${COLS} FROM blog_posts ORDER BY COALESCE(published_at, updated_at) DESC, id DESC`)).map((r) => { withStyle(r, ids); r.cover_thumb = usesPhoto(r) ? sized(r.cover_url, 192, 108) : BC.url(coverOf(r), 'svg'); return r; });
}
const pid = (id) => { const n = parseInt(id, 10); if (!/^\d{1,9}$/.test(String(id)) || !n) bad('Post not found', 404); return n; };

// ---------- futures to perps swap ----------
// Seed articles carry era: futures (written before the perps conversion) or era: perps (new, shipped as drafts). Nothing is deleted.
// swapToPerps(by) takes the published futures articles down to drafts and publishes the perps drafts, once, and records it in
// kv 'blog.swap.perps'. It runs at boot only when the environment variable BLOG_SWAP_PERPS=1 (the owner's deploy-time choice);
// otherwise staff do the same by hand in Back Office > Blog, or run it later: node -e "require('./server/blog').swapToPerps('manual')".
// by is a label ('boot', 'manual') kept in the kv record and the audit meta; the audit actor and updated_by are NULL (system change),
// or staffId when a staff member runs it. All or nothing: one transaction; every perps draft is checked as a publish first, and if any
// fails nothing changes and the kv row is not written, so the next boot tries again. Once the kv row exists a rerun does nothing.
// Pass dry = true to see what would change.
const eraOf = (era) => mdFiles(SEED_DIR).map((f) => { try { const x = fromFile(fs.readFileSync(f, 'utf8')); return { slug: slugify(x.slug && String(x.slug).trim() ? x.slug : x.title), era: x.era }; } catch (e) { return null; } }).filter((x) => x && x.era === era).map((x) => x.slug);
async function swapToPerps(by, dry, staffId) {
  const label = typeof by === 'string' && by ? by.slice(0, 40) : 'manual';
  const actor = Number.isInteger(staffId) && staffId > 0 ? staffId : null;
  const old = eraOf('futures'); const neu = eraOf('perps');
  const r = await db.tx(async (c) => {
    // one swap at a time (two servers booting at once)
    await c.q("SELECT pg_advisory_xact_lock(hashtext('blog.swap.perps'))");
    const done = await c.one("SELECT v FROM kv WHERE k='blog.swap.perps'");
    if (done && !dry) return { already: true, at: done.v && done.v.at, unpublish: [], publish: [], failed: [] };
    const rows = await c.all(`SELECT ${COLS} FROM blog_posts WHERE slug = ANY($1) ORDER BY id FOR UPDATE`, [old.concat(neu)]);
    const down = rows.filter((x) => old.includes(x.slug) && x.status === 'published'); const up = rows.filter((x) => neu.includes(x.slug) && x.status === 'draft');
    const ids = await photoIds(c); const failed = [];
    for (const x of up) { try { await checked(withStyle(Object.assign({}, x), ids), x.id, true, c); } catch (e) { failed.push(x.slug + ': ' + e.message); } }
    const res = { unpublish: down.map((x) => x.slug), publish: up.map((x) => x.slug), failed };
    if (dry || failed.length) return Object.assign(res, failed.length ? { unpublish: [], publish: [] } : {});
    for (const x of up) {
      await c.q("UPDATE blog_posts SET status='published', published_at=COALESCE(published_at, now()), updated_by=$2, updated_at=now() WHERE id=$1", [x.id, actor]);
      await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actor, 'blog.publish', x.slug, { id: x.id, title: x.title, swap: 'perps', by: label }]);
    }
    for (const x of down) {
      await c.q("UPDATE blog_posts SET status='draft', updated_by=$2, updated_at=now() WHERE id=$1", [x.id, actor]);
      await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actor, 'blog.unpublish', x.slug, { id: x.id, title: x.title, swap: 'perps', by: label }]);
    }
    await c.q("INSERT INTO kv(k,v) VALUES('blog.swap.perps',$1)", [JSON.stringify({ at: new Date().toISOString(), by: label, actor, unpublished: res.unpublish, published: res.publish })]);
    return res;
  });
  if (!dry && !r.already && !r.failed.length) clear();
  return r;
}
async function maybeSwap() {
  if (process.env.BLOG_SWAP_PERPS !== '1') return null;
  if (await db.one("SELECT 1 FROM kv WHERE k='blog.swap.perps'")) return null;
  const r = await swapToPerps('boot');
  if (r.failed.length) console.error('Blog: futures to perps swap NOT done (nothing changed, will retry next boot):', JSON.stringify(r.failed));
  else console.log('Blog: futures to perps swap', JSON.stringify(r));
  return r;
}
// [CONFIRM: …] notes left in a draft for facts the owner has to check; a post with any of them cannot be published
const confirms = (t) => (String(t || '').match(/\[CONFIRM/gi) || []).length;
// the posts that use their photo as the cover (kv 'blog.coverPhoto'); every other post uses the branded cover
async function photoIds(c) { const r = await (c || db).one("SELECT v FROM kv WHERE k='blog.coverPhoto'").catch(() => null); return new Set(r && r.v && typeof r.v === 'object' ? Object.keys(r.v).filter((k) => r.v[k] === true) : []); }
const setPhoto = (id, on, c) => (on ? (c || db).q("INSERT INTO kv(k,v) VALUES('blog.coverPhoto', jsonb_build_object($1::text, true)) ON CONFLICT (k) DO UPDATE SET v = kv.v || jsonb_build_object($1::text, true), updated_at=now()", [String(id)])
  : (c || db).q("UPDATE kv SET v = v - $1::text, updated_at=now() WHERE k='blog.coverPhoto' AND v ? $1::text", [String(id)]));
const withStyle = (row, ids) => Object.assign(row, { cover_style: ids.has(String(row.id)) && row.cover_url ? 'photo' : 'brand', confirms: confirms(row.body) });

// Checks a post from the editor or the import and gives back the row to save (throws a plain-English 400 when something is wrong)
async function checked(b, id, publishing, c) {
  const C = await cats(c);
  const title = clean(b.title, 140).replace(/\s+/g, ' '); if (!title) bad('Add a title.');
  const raw = b.slug != null && String(b.slug).trim() ? b.slug : title; const slug = slugify(raw);
  if (!slug) bad('The address (slug) needs letters or numbers.'); if (RESERVED.has(slug)) bad(`"${slug}" is reserved for the blog itself. Pick another address.`);
  const dup = await (c || db).one('SELECT id, title FROM blog_posts WHERE slug=$1 AND id<>$2', [slug, id || 0]); if (dup) bad(`The address /blog/${slug} is already used by "${dup.title}". Change the slug.`);
  const summary = clean(b.summary, 320).replace(/\s+/g, ' ');
  const body = typeof b.body === 'string' ? b.body.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '') : ''; if (body.length > 100000) bad('The article is longer than 100,000 characters. Split it into two posts.');
  const category = clean(b.category, 40); if (!C.includes(category)) bad('Pick a category from the list.');
  const cover = clean(b.cover_url, 1000); if (cover && !unsplash(cover)) bad(/images\.unsplash\.com\/premium/i.test(cover) ? 'That is an Unsplash+ photo, which is not under the free licence. Pick a free Unsplash photo.' : 'The cover must be an Unsplash image address that starts with https://images.unsplash.com/.');
  const credit = clean(b.cover_credit, 140).replace(/\s+/g, ' '); if (cover && !credit) bad('Add the photo credit, like "Photo by Jane Doe on Unsplash".');
  const author = clean(b.author, 80).replace(/\s+/g, ' ') || AUTHOR;
  const seoT = clean(b.seo_title, 70).replace(/\s+/g, ' '); const seoD = clean(b.seo_description, 170).replace(/\s+/g, ' ');
  if (publishing) { if (!summary) bad('Add a summary before publishing. It shows on the blog cards and in search results.'); if (body.trim().length < 50) bad('Write the article before publishing.');
    const open = confirms([title, summary, body, seoT, seoD].join('\n')); if (open) bad(`The article still has ${open === 1 ? 'a [CONFIRM: …] note' : open + ' [CONFIRM: …] notes'} for facts to check. Resolve ${open === 1 ? 'it' : 'them'} and take the note${open === 1 ? '' : 's'} out before publishing.`); }
  // cover: the branded cover unless the post picks its photo (which then needs the Unsplash address above)
  const photo = b.cover_style === 'photo'; if (photo && !cover) bad('Add the Unsplash photo address, or pick Branded Cover.');
  return { slug, title, summary, body, category, cover_url: cover ? unsplash(cover).toString() : '', cover_credit: cover ? credit : '', author, featured: !!b.featured, seo_title: seoT, seo_description: seoD, read_min: readMin(body), cover_style: photo ? 'photo' : 'brand' };
}

// Create (id null) or update a post. b.status 'published' publishes it in the same save; 'draft' takes it down.
// b.was: the updated_at the editor opened, so two people editing at once never overwrite each other without knowing.
async function save(id, b, actor) {
  b = b || {}; const want = b.status === 'published' ? 'published' : b.status === 'draft' ? 'draft' : null;
  const cur = id ? await db.one(`SELECT ${COLS} FROM blog_posts WHERE id=$1`, [pid(id)]) : null; if (id && !cur) bad('Post not found', 404);
  if (cur && b.was && new Date(b.was).getTime() !== new Date(cur.updated_at).getTime()) bad('Someone else saved this post after you opened it. Copy your changes, reload, and edit again.', 409);
  // an update that leaves the slug out keeps the post's address (only the editor's slug field changes it)
  if (cur && (b.slug == null || !String(b.slug).trim())) b = Object.assign({}, b, { slug: cur.slug });
  // the cover choice: an update that leaves it out keeps the post's choice; a new post gets the branded cover
  const ids = await photoIds(); if (cur) withStyle(cur, ids);
  if (b.cover_style !== 'photo' && b.cover_style !== 'brand') b = Object.assign({}, b, { cover_style: cur ? cur.cover_style : 'brand' });
  const status = want || (cur ? cur.status : 'draft');
  const v = await checked(b, cur && cur.id, status === 'published');
  const vals = [v.slug, v.title, v.summary, v.body, v.category, v.cover_url, v.cover_credit, v.author, status, v.featured, v.seo_title, v.seo_description, v.read_min, actor || null];
  let row;
  if (!cur) row = await db.one(`INSERT INTO blog_posts(slug,title,summary,body,category,cover_url,cover_credit,author,status,featured,seo_title,seo_description,read_min,created_by,updated_by,published_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14,CASE WHEN $9='published' THEN now() END) RETURNING ${COLS}`, vals);
  else row = await db.one(`UPDATE blog_posts SET slug=$1,title=$2,summary=$3,body=$4,category=$5,cover_url=$6,cover_credit=$7,author=$8,status=$9,featured=$10,seo_title=$11,seo_description=$12,read_min=$13,updated_by=$14,
    published_at=CASE WHEN $9='published' THEN COALESCE(published_at, now()) ELSE published_at END, updated_at=now() WHERE id=$15 RETURNING ${COLS}`, vals.concat([cur.id]));
  if (!cur) await markSeeded({ at: new Date().toISOString(), by: 'first post', id: row.id });
  if ((cur ? cur.cover_style : 'brand') !== v.cover_style) await setPhoto(row.id, v.cover_style === 'photo');
  withStyle(row, new Set(v.cover_style === 'photo' ? [String(row.id)] : []));
  const core = require('./core');
  const changed = cur ? Object.keys(v).filter((k) => k !== 'read_min' && String(cur[k]) !== String(v[k])) : [];
  if (!cur) await core.audit(actor, 'blog.create', row.slug, { id: row.id, title: row.title, status });
  else if (changed.length) await core.audit(actor, 'blog.update', row.slug, { id: row.id, fields: changed, was: changed.includes('slug') ? cur.slug : undefined });
  if (cur && cur.status !== status) await core.audit(actor, status === 'published' ? 'blog.publish' : 'blog.unpublish', row.slug, { id: row.id, title: row.title });
  if (!cur && status === 'published') await core.audit(actor, 'blog.publish', row.slug, { id: row.id, title: row.title });
  clear(); return row;
}
async function setStatus(id, status, actor) {
  const cur = await db.one(`SELECT ${COLS} FROM blog_posts WHERE id=$1`, [pid(id)]); if (!cur) bad('Post not found', 404);
  withStyle(cur, await photoIds());
  if (cur.status === status) return cur;
  return save(cur.id, Object.assign({}, cur, { status, was: null }), actor);
}
async function remove(id, actor) {
  const row = await db.one('DELETE FROM blog_posts WHERE id=$1 RETURNING id, slug, title, status', [pid(id)]); if (!row) bad('Post not found', 404);
  await setPhoto(row.id, false);
  await require('./core').audit(actor, 'blog.delete', row.slug, { id: row.id, title: row.title, status: row.status });
  clear(); return { ok: true };
}
// The last blog changes for the board's Activity list
async function activity() {
  return db.all("SELECT a.action, a.target, a.meta, a.created_at at, COALESCE(NULLIF(trim(concat(u.first,' ',u.last)),''), 'System') AS by FROM audit a LEFT JOIN users u ON u.id=a.actor_id WHERE a.action LIKE 'blog.%' ORDER BY a.id DESC LIMIT 100");
}

// ---------- articles as markdown files: tools/blog/import.js and the boot seed ----------
// Front-matter between --- lines (title, slug, category, summary, cover, cover_credit, featured, seo_title, seo_description, author, era),
// era is 'futures' for the articles written before the perps conversion and 'perps' for the new ones (see swapToPerps below),
// then the article. Gives the fields save() and checked() take.
function fromFile(text, status) {
  const t = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(t); if (!m) bad('No front-matter: the file must start with a --- block.');
  const fm = {};
  m[1].split('\n').forEach((line) => { const k = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line); if (!k) return; let v = k[2].trim();
    if (v.length > 1 && v.startsWith('"') && v.endsWith('"')) { try { v = JSON.parse(v); } catch (e) { v = v.slice(1, -1); } } else if (v.length > 1 && v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1).replace(/''/g, "'");
    fm[k[1].toLowerCase()] = v; });
  return { title: fm.title, slug: fm.slug, category: fm.category, summary: fm.summary, body: m[2].replace(/^\n+/, ''), cover_url: fm.cover || fm.cover_url || '', cover_credit: fm.cover_credit || '', author: fm.author || '', featured: /^(true|yes|1)$/i.test(fm.featured || ''), seo_title: fm.seo_title || '', seo_description: fm.seo_description || '', era: fm.era || '', status: status || 'published' };
}
const mdFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md').sort().map((f) => path.join(dir, f)) : []);

// The articles shipped with the app (server/blog-seed/*.md) go in once, published, the first time the app starts on a database whose
// blog has never had a post. kv 'blog.seeded' remembers it: once it is set (by this seed, by finding posts already there, or by the
// first post anyone writes) the seed never runs again, so deleting every post does not bring these back.
// One transaction under a lock: two servers starting together seed once, and a file that fails the checks adds nothing at all.
// Only the launch articles (LAUNCH) are published this way; every other file arrives as a draft through seedDrafts().
const SEED_DIR = path.join(__dirname, 'blog-seed');
const LAUNCH = ['building-a-funded-trader-career', 'consistency-rule-one-big-day', 'daily-stop-plan-before-you-trade', 'drawdown-and-daily-loss-limits-explained', 'first-week-with-a-new-evaluation', 'how-fundedsky-payouts-work',
  'pass-your-evaluation-step-by-step', 'planning-withdrawals-and-taxes', 'position-sizing-that-protects-profit', 'stop-revenge-trading-after-a-loss', 'trading-under-pressure-near-the-target', 'what-is-a-prop-firm-evaluation'];
// the slugs of every seed file that has ever gone into this database (kv 'blog.seed.imported'), so a deleted one never comes back
const imported = async (c) => { const r = await c.one("SELECT v FROM kv WHERE k='blog.seed.imported'"); return r && Array.isArray(r.v) ? r.v : null; };
const markImported = (list, c) => c.q("INSERT INTO kv(k,v) VALUES('blog.seed.imported',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify([...new Set(list)].sort())]);
const seedSlug = (f) => { try { const x = fromFile(fs.readFileSync(f, 'utf8')); return slugify(x.slug && String(x.slug).trim() ? x.slug : x.title); } catch (e) { return ''; } };
const markSeeded = (why, c) => (c || db).q("INSERT INTO kv(k,v) VALUES('blog.seeded',$1) ON CONFLICT (k) DO NOTHING", [JSON.stringify(why)]);
async function seed() {
  const files = mdFiles(SEED_DIR); if (!files.length) return 0;
  const done = await db.tx(async (c) => {
    await c.q("SELECT pg_advisory_xact_lock(hashtext('fundedsky.blog.seed'))");
    if (await c.one("SELECT 1 FROM kv WHERE k='blog.seeded'")) return [];
    const n = (await c.one('SELECT count(*)::int n FROM blog_posts')).n;
    if (n) { await markSeeded({ at: new Date().toISOString(), skipped: 'posts were already there', posts: n }, c); return []; }
    const slugs = [];
    for (const f of files) {
      if (!LAUNCH.includes(seedSlug(f))) continue;
      let v; try { v = await checked(fromFile(fs.readFileSync(f, 'utf8'), 'published'), null, true, c); } catch (e) { throw new Error(`${path.basename(f)}: ${e.message}`); }
      if (slugs.includes(v.slug)) throw new Error(`${path.basename(f)}: the slug ${v.slug} is used by two files`);
      await c.q(`INSERT INTO blog_posts(slug,title,summary,body,category,cover_url,cover_credit,author,status,featured,seo_title,seo_description,read_min,published_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'published',$9,$10,$11,$12,now())`, [v.slug, v.title, v.summary, v.body, v.category, v.cover_url, v.cover_credit, v.author, v.featured, v.seo_title, v.seo_description, v.read_min]);
      slugs.push(v.slug);
    }
    await markSeeded({ at: new Date().toISOString(), seeded: slugs.length }, c);
    await markImported(((await imported(c)) || []).concat(slugs), c);
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['blog.seed', 'blog-seed', { posts: slugs.length, slugs }]);
    return slugs;
  });
  if (done.length) { clear(); console.log(`Blog: added the ${done.length} articles shipped with the app (server/blog-seed)`); }
  return done.length;
}
// Seed files added after the first seed go in once each, as drafts the owner reviews and publishes in Back Office › Blog. Never
// published here, and never again once imported: kv 'blog.seed.imported' lists every slug that went in, so a deleted draft stays deleted.
// The first time this runs, the launch articles and every seed slug already in the blog count as imported.
// A file that fails the checks is skipped (and logged) and tried again on the next start; the others still go in.
async function seedDrafts() {
  const files = mdFiles(SEED_DIR); if (!files.length) return [];
  const done = await db.tx(async (c) => {
    await c.q("SELECT pg_advisory_xact_lock(hashtext('fundedsky.blog.seed'))");
    // a database whose blog was never seeded and has no posts gets the launch articles from seed() first
    if (!(await c.one("SELECT 1 FROM kv WHERE k='blog.seeded'"))) return [];
    const have = new Set((await c.all('SELECT slug FROM blog_posts')).map((r) => r.slug));
    let list = await imported(c);
    if (!list) { list = LAUNCH.concat(files.map(seedSlug).filter((s) => s && have.has(s))); await markImported(list, c); }
    const added = [];
    for (const f of files) {
      const s = seedSlug(f); if (!s || list.includes(s) || added.includes(s)) continue;
      if (have.has(s)) { list.push(s); continue; }
      let v; try { v = await checked(fromFile(fs.readFileSync(f, 'utf8'), 'draft'), null, false, c); } catch (e) { console.error(`Blog seed draft skipped, ${path.basename(f)}: ${e.message}`); continue; }
      if (v.slug !== s) continue;
      const row = await c.one(`INSERT INTO blog_posts(slug,title,summary,body,category,cover_url,cover_credit,author,status,featured,seo_title,seo_description,read_min)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'draft',$9,$10,$11,$12) RETURNING id`, [v.slug, v.title, v.summary, v.body, v.category, v.cover_url, v.cover_credit, v.author, v.featured, v.seo_title, v.seo_description, v.read_min]);
      await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['blog.seed', v.slug, { id: row.id, title: v.title, status: 'draft', confirms: confirms(v.body) }]);
      added.push(s); list.push(s);
    }
    await markImported(list, c);
    return added;
  });
  if (done.length) { clear(); console.log(`Blog: added ${done.length} new seed ${done.length === 1 ? 'article' : 'articles'} as drafts (${done.join(', ')})`); }
  await maybeSwap().catch((e) => console.error('Blog swap failed:', e.message));
  // posts with futures rules or old payout wording, once the swap has run (server/contentaudit.js)
  try { const r = await require('./contentaudit').blog(); if (r) console.log(`Blog copy audit: ${r.unpublished.length} unpublished, ${r.updated.length} updated, ${r.kept.length} kept`); } catch (e) { console.error('Blog copy audit failed:', e.message); }
  // then every futures-era post still published goes to draft, whether or not the swap ran (server/contentaudit.js futuresDown)
  try { const r = await require('./contentaudit').futuresDown(); if (r) console.log(`Blog futures takedown: ${r.unpublished.length} unpublished${r.edited.length ? ' (edited by staff: ' + r.edited.join(', ') + ')' : ''}`); } catch (e) { console.error('Blog futures takedown failed:', e.message); }
  return done;
}
// One-time fix (kv 'mig.blog.winday25k'): the payouts article said a 25K winning day needs $150; the rule (plans2026.js WIN_DAY) is $100.
// Changes that one table row only, and only while the article still has it; the edit is in the audit log as a system change.
const WIN25 = { slug: 'how-fundedsky-payouts-work', was: '| 25K | $150 |', now: '| 25K | $100 |' };
async function fixWinDay25k() {
  const n = await db.tx(async (c) => {
    await c.q("SELECT pg_advisory_xact_lock(hashtext('fundedsky.blog.winday25k'))");
    if (await c.one("SELECT 1 FROM kv WHERE k='mig.blog.winday25k'")) return -1;
    const r = await c.one('SELECT id, slug, body FROM blog_posts WHERE slug=$1', [WIN25.slug]);
    const lines = r ? r.body.split('\n') : []; let hits = 0;
    const out = lines.map((l) => (l.trim() === WIN25.was ? (hits++, l.replace(WIN25.was, WIN25.now)) : l));
    if (hits) {
      await c.q('UPDATE blog_posts SET body=$1, updated_at=now() WHERE id=$2', [out.join('\n'), r.id]);
      await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['blog.update', r.slug, { id: r.id, fields: ['body'], fix: 'Winning-day minimum for 25K: $150 to $100 (the payout rule)', from: WIN25.was, to: WIN25.now, rows: hits }]);
    }
    await c.q("INSERT INTO kv(k,v) VALUES('mig.blog.winday25k',$1) ON CONFLICT (k) DO NOTHING", [JSON.stringify({ at: new Date().toISOString(), fixed: hits })]);
    return hits;
  });
  if (n > 0) { clear(); console.log('Blog: fixed the 25K winning-day minimum in ' + WIN25.slug); }
  return n;
}

// ---------- public data ----------
let pubCache = null; let pubAt = 0;
function clear() { pubCache = null; pubAt = 0; try { require('./landing').clear(); } catch (e) { /* landing not loaded */ } }
async function published() {
  if (pubCache && Date.now() - pubAt < 30000) return pubCache;
  const rows = await db.all("SELECT id, slug, title, summary, body, category, cover_url, cover_credit, author, featured, seo_title, seo_description, read_min, published_at, updated_at FROM blog_posts WHERE status='published' AND published_at IS NOT NULL ORDER BY published_at DESC, id DESC");
  const ids = await photoIds(); rows.forEach((r) => withStyle(r, ids));
  pubCache = rows; pubAt = Date.now(); return rows;
}
// A published article's HTML, made once per cached list (the list, and so this, is dropped on every save, publish or delete).
// A draft (staff preview) is rendered fresh each time.
const htmlOf = (r) => (r._html != null ? r._html : (r._html = render(r.body)));
const dateTxt = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
const catHref = (c) => '/blog/category/' + slugify(c);
// One post as the cards and the article page show it (text only: the template escapes it)
// The cover is the branded one (an SVG made from the title and category) unless the post uses its photo; gen tells the page which.
const coverOf = (r) => ({ slug: r.slug, title: r.title, cat: r.category });
const usesPhoto = (r) => r.cover_style === 'photo' && !!unsplash(r.cover_url);
function card(r) {
  const photo = usesPhoto(r); const gen = photo ? '' : BC.url(coverOf(r), 'svg');
  return { slug: r.slug, href: '/blog/' + r.slug, title: r.title, summary: r.summary, cat: r.category, catHref: catHref(r.category), date: dateTxt(r.published_at || r.updated_at), iso: new Date(r.published_at || r.updated_at).toISOString(),
    read: r.read_min + ' min read', img: photo ? sized(r.cover_url, 800, 450) : gen, imgL: photo ? sized(r.cover_url, 1600, 840) : gen, hasImg: true, gen: !photo, credit: photo ? r.cover_credit || '' : '' };
}
// the picture for share cards (og:image): the photo at 1200x630, or the branded cover as a 1600x900 PNG (a path on the main domain)
const shareImg = (r) => (usesPhoto(r) ? { url: sized(r.cover_url, 1200, 630), w: 1200, h: 630 } : { url: BC.url(coverOf(r), 'png'), w: BC.W, h: BC.H });
// /blog/cover/<slug>.svg|png: a published post's cover; a draft's only for signed-in staff (its preview page shows it). null: 404.
async function coverPost(slug, staff) {
  const s = String(slug || ''); if (!/^[a-z0-9-]{1,80}$/.test(s)) return null;
  const r = (await published()).find((x) => x.slug === s); if (r) return Object.assign(coverOf(r), { draft: false });
  if (!staff) return null;
  const d = await db.one('SELECT slug, title, category FROM blog_posts WHERE slug=$1', [s]); return d ? Object.assign(coverOf(d), { draft: true }) : null;
}
async function catList(rows) {
  const C = await cats(); return C.map((name) => ({ name, slug: slugify(name), href: catHref(name), n: rows.filter((r) => r.category === name).length }));
}
// /blog and /blog/category/<slug>: null when the category or page does not exist (the route answers 404)
async function indexData(o) {
  const rows = await published(); const C = await catList(rows);
  const cat = o.cat ? C.find((c) => c.slug === o.cat) : null; if (o.cat && !cat) return null;
  const sort = o.sort === 'oldest' ? 'oldest' : 'newest';
  let list = cat ? rows.filter((r) => r.category === cat.name) : rows.slice();
  // the lead post: the newest featured one, else the newest (on the main blog page only); the grid leaves it out
  const feat = !cat && rows.length ? (rows.find((r) => r.featured) || rows[0]) : null;
  if (feat) list = list.filter((r) => r.id !== feat.id);
  if (sort === 'oldest') list.reverse();
  const pages = Math.max(1, Math.ceil(list.length / PER)); const page = Math.max(1, parseInt(o.page, 10) || 1);
  if (page > pages || !/^\d{0,6}$/.test(String(o.page == null ? '' : o.page))) return null;
  return { kind: 'index', has: rows.length > 0, total: list.length, cats: C.filter((c) => c.n > 0), cat: cat ? { name: cat.name, slug: cat.slug, href: cat.href, n: cat.n } : null,
    feat: feat && page === 1 ? card(feat) : null, posts: list.slice((page - 1) * PER, page * PER).map(card), page, pages, sort, per: PER };
}
// /blog/<slug>: published posts for everyone; drafts only for signed-in staff (a preview, never indexed)
// the h2 headings of an article (their ids come from render) for the On This Page list
function tocOf(html) { const o = []; String(html || '').replace(/<h2 id="([^"]+)">(.*?)<\/h2>/g, (m, id, t) => { o.push({ id, text: t.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"') }); return m; }); return o; }
async function postData(slug, staff) {
  const s = slugify(slug); if (!s || s !== String(slug).toLowerCase()) return null;
  const rows = await published(); let r = rows.find((x) => x.slug === s); let draft = false;
  if (!r && staff) { r = await db.one("SELECT * FROM blog_posts WHERE slug=$1", [s]); draft = !!r; if (r) withStyle(r, await photoIds()); }
  if (!r) return null;
  const others = rows.filter((x) => x.id !== r.id);
  const related = others.filter((x) => x.category === r.category).concat(others.filter((x) => x.category !== r.category)).slice(0, 3).map(card);
  const C = await catList(rows);
  const same = others.filter((x) => x.category === r.category); const relIds = new Set(others.filter((x) => x.category === r.category).concat(others.filter((x) => x.category !== r.category)).slice(0, 3).map((x) => x.id)); const pool = others.filter((x) => !relIds.has(x.id)); const sameP = pool.filter((x) => x.category === r.category); const more = sameP.length >= 3 ? sameP.slice(0, 4) : sameP.concat(pool.filter((x) => x.category !== r.category)).slice(0, 4);
  return { kind: 'post', moreH: sameP.length >= 3 ? 'More in ' + r.category : 'Latest Articles', more: more.map(card), has: rows.length > 0, draft, cats: C.filter((c) => c.n > 0), post: Object.assign(card(r), { html: draft ? render(r.body) : htmlOf(r), toc: tocOf(draft ? render(r.body) : htmlOf(r)), author: r.author || AUTHOR, updated: r.updated_at && r.published_at && new Date(r.updated_at) - new Date(r.published_at) > 864e5 ? dateTxt(r.updated_at) : '', updatedIso: new Date(r.updated_at).toISOString(), seoTitle: r.seo_title, seoDesc: r.seo_description, share: shareImg(r) }), related };
}
// For the home page: are there posts at all, and the five newest (one featured, four in the list, as the original design)
async function homeData() { const rows = await published(); return { has: rows.length > 0, latest: rows.slice(0, 5).map(card) }; }
// For the sitemap: the blog, its categories with posts, and every published post
async function sitemap() { const rows = await published(); if (!rows.length) return []; const C = await catList(rows);
  return [{ path: '/blog', mod: rows[0].updated_at }].concat(C.filter((c) => c.n).map((c) => ({ path: c.href, mod: rows.find((r) => r.category === c.name).updated_at })), rows.map((r) => ({ path: '/blog/' + r.slug, mod: r.updated_at }))); }

// A plain copy of the page for visitors and crawlers without JavaScript (the designed page draws over it)
function noscript(d) {
  if (!d) return '';
  const li = (c) => `<li><a href="${esc(c.href)}">${esc(c.title)}</a> <small>${esc(c.cat)} · ${esc(c.date)}</small><br>${esc(c.summary)}</li>`;
  if (d.kind === 'post') { const p = d.post; return `<article><p><a href="/blog">Blog</a> · <a href="${esc(p.catHref)}">${esc(p.cat)}</a></p><h1>${esc(p.title)}</h1><p>${esc(p.date)} · ${esc(p.read)} · ${esc(p.author)}</p>${p.html}<p>${esc(DISCLAIMER)}</p></article>${d.related.length ? `<h2>Related Articles</h2><ul>${d.related.map(li).join('')}</ul>` : ''}`; }
  return `<h1>${esc(d.cat ? d.cat.name : 'FundedSky Blog')}</h1><ul>${(d.feat ? [d.feat] : []).concat(d.posts).map(li).join('')}</ul>${d.page < d.pages ? `<p><a href="?page=${d.page + 1}">Older Articles</a></p>` : ''}`;
}
const DISCLAIMER = 'FundedSky accounts trade in a simulated environment with simulated funds. Trading perpetual futures carries a high risk of loss, and past or simulated results do not guarantee future results. This article is for education only and is not investment advice.';

module.exports = { eraSlugs: (era) => eraOf(era), fromFile, mdFiles, seed, seedDrafts, swapToPerps, maybeSwap, fixWinDay25k, coverPost, confirms, LAUNCH, SEED_DIR, DEF_CATS, PER, AUTHOR, DISCLAIMER, slugify, unsplash, sized, render, readMin, cats, saveCats, listAll, save, setStatus, remove, activity, published, indexData, postData, homeData, sitemap, noscript, card, clear };
