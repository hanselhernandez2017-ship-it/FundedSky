#!/usr/bin/env node
// Imports blog articles written as markdown files into blog_posts, published (server/blog.js does every check the back office does).
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_blog node tools/blog/import.js [file.md | folder ...] [--dry-run] [--draft]
// With no files it reads /tmp/team/blog/articles/*.md (README.md is skipped). DATABASE_URL is required, so it never writes to a
// database by accident. Each file starts with front-matter between --- lines:
//   title, slug, category, summary, cover, cover_credit, featured (true/false), seo_title, seo_description, author (optional)
// A post whose slug already exists is updated in place and keeps its first published date, so running it twice changes nothing.
// --dry-run checks every file and writes nothing. --draft saves them as drafts instead of publishing.
// Audit entries are written with no staff member (shown as System), like other scripts.
// The same articles also ship with the app in server/blog-seed and go in by themselves on a database whose blog never had a post
// (server/blog.js seed); this script is for adding or updating articles after that.
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run'); const DRAFT = args.includes('--draft');
const want = args.filter((a) => !a.startsWith('--'));
if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL to the database to import into, for example postgres://postgres@localhost:5433/fs_blog'); process.exit(2); }

// files: the ones named, every .md in a named folder (README.md skipped), or the default folder
const files = (BL) => (want.length ? want : ['/tmp/team/blog/articles']).flatMap((p) => (fs.existsSync(p) && fs.statSync(p).isDirectory() ? BL.mdFiles(p) : [p]));

(async () => {
  const db = require('../../server/db');
  const BL = require('../../server/blog');
  const ok = await db.one("SELECT to_regclass('public.blog_posts') AS t").catch((e) => { console.error('Cannot reach the database:', e.message); process.exit(2); });
  if (!ok || !ok.t) { console.error('This database has no blog_posts table yet. Start the new version of the app once (it creates the table), then import.'); process.exit(2); }
  const F = files(BL); if (!F.length) { console.error('No .md files found.'); process.exit(2); }
  let good = 0; let bad = 0;
  for (const f of F) {
    try {
      // the same reading of the file as the articles shipped with the app (server/blog.js fromFile)
      const b = BL.fromFile(fs.readFileSync(f, 'utf8'), DRAFT ? 'draft' : 'published'); const body = b.body;
      const slug = BL.slugify(b.slug || b.title || '');
      const cur = slug ? await db.one('SELECT id FROM blog_posts WHERE slug=$1', [slug]) : null;
      if (DRY) { const cats = await BL.cats(); const probs = []; if (!b.title) probs.push('no title'); if (!cats.includes(String(b.category || '').trim())) probs.push(`category "${b.category}" is not one of: ${cats.join(', ')}`); if (b.cover_url && !BL.unsplash(b.cover_url)) probs.push('cover is not an images.unsplash.com address'); if (!b.summary) probs.push('no summary');
        if (probs.length) throw new Error(probs.join('; ')); console.log(`ok   ${path.basename(f)} -> /blog/${slug} (${cur ? 'would update' : 'would add'}, ${BL.readMin(body)} min)`); good++; continue; }
      const row = await BL.save(cur ? cur.id : null, b, null);
      console.log(`${cur ? 'upd ' : 'new '} ${path.basename(f)} -> /blog/${row.slug} (${row.status}${row.featured ? ', featured' : ''}, ${row.read_min} min)`); good++;
    } catch (e) { bad++; console.error(`FAIL ${path.basename(f)}: ${e.message}`); }
  }
  console.log(`${good} ${DRY ? 'checked' : 'imported'}, ${bad} failed.`);
  await db.pool.end(); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
