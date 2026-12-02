# Web Analytics (Google Analytics-style, cookieless): Build Plan

Owner decision (Dec 1 2026): our own cookieless, Plausible-style analytics that counts every visitor without cookies or personal data (no consent needed), shown as a new **Traffic** group in Back Office › Analytics with Realtime + Overview, Acquisition, Pages + Paths, Audience + Tech.

## 1. Privacy model
- No new cookies, no localStorage, no fingerprint stored. Visitor id = `sha256(dailySalt + host + IP + UA)` truncated; session id = visitor id + 30-minute inactivity window. Raw IP and UA are never stored.
- Daily salt: random, kept in memory and kv `wa.salt` (`{day, salt}`), rotated at ET midnight; the previous day's salt is deleted. So visitors cannot be linked across days.
- New vs returning: "returning" only if the request already carries the existing first-party `fs_src` cookie with an `at` before today (no new storage).
- Country, region, city from an offline IP database (DB-IP Lite, CC BY 4.0, or another freely licensed one; credit it on the Credits page). Lookup at hit time; the IP is then discarded.
- Excluded: bots (UA list + no-JS), staff (signed-in staff session), admin host, local dev hosts on live, prefetch.
- Retention: raw hits 90 days; daily rollups 25 months. Nightly prune.

## 2. Tables (`server/wa_schema.sql`, new; additive, idempotent; loaded by one line in `server/migrate.js`)
- `wa_hits`: `id BIGSERIAL`, `at TIMESTAMPTZ`, `day DATE` (ET), `vid TEXT`, `sid TEXT`, `host TEXT` (root|app|checkout), `path TEXT` (no query), `title TEXT`, `ref_host TEXT`, `channel TEXT` (direct|organic|paid|social|email|referral|affiliate|ai), `source`, `medium`, `campaign`, `term`, `content` TEXT, `country`, `region`, `city`, `lang`, `device` (desktop|mobile|tablet), `browser`, `os`, `screen` (bucket e.g. "390", "768", "1280", "1440+"), `entry BOOL`, `dur_ms INT` (time on page, filled by ping/leave), `status INT` (200 or 404). Indexes `(day)`, `(sid, at)`, `(at)`.
- `wa_sessions`: `sid TEXT PK`, `vid`, `day`, `started_at`, `last_at`, `entry_path`, `exit_path`, `pages INT`, `dur_s INT`, `bounce BOOL` (1 page and < 10 s), `returning BOOL`, plus the first hit's channel/source/medium/campaign/term/country/region/city/lang/device/browser/os/screen/host. Index `(day)`.
- `wa_events`: `id BIGSERIAL`, `at`, `day`, `sid`, `name TEXT` (signup_start, checkout_start, purchase, cta_click, outbound, download …), `path`, `props JSONB` (small, no PII). Index `(day, name)`.
- `wa_daily` (rollup, optional if raw queries are fast enough): `day`, `dim TEXT`, `key TEXT`, `visitors`, `sessions`, `pageviews`, `bounces`, `dur_s`. PK `(day, dim, key)`.

## 3. Collector
- `POST /api/wa/e` (before the trader /api router, like `/api/mk/t`; JSON or text/plain ≤ 2 KB; 120/min per IP; always 204).
- Body: `{n: 'pageview'|'ping'|'leave'|<event>, u: full URL, r: referrer, t: title, w: screen width, l: language, d: ms on page (ping/leave), p: props}`.
- Server: bot/staff checks, hash ids, channel classification (reuse `srcOf` logic and `mk_track.classify` where useful: utm_*, click ids → paid, search engines → organic, chatgpt/perplexity/claude/gemini → ai), geo lookup, upsert session, insert hit, update previous hit's `dur_ms` and session `exit_path/last_at/pages/dur_s/bounce`.
- `web/runtime/wa.js` (new, small): loaded on every public, checkout and dashboard page (not admin). Sends pageview on load and on SPA route change, a ping every 15 s while visible (max 30 min), and `leave` with duration on pagehide via `sendBeacon`. Exposes `window.fswa(name, props)` for custom events; wire `signup_start`, `checkout_start`, `purchase` (on the confirmed page) and outbound link clicks. No cookies, no storage.
- 404s: the server's not-found handler records a hit with `status=404` (no script needed).

## 4. Admin API (`/api/admin/wa/*`; roles: admin, support, risk, finance — same as Analytics)
All ranges are ET `YYYY-MM-DD`, inclusive; `compare=prev` adds the previous equal-length period. Every list endpoint takes optional filters `f_<dim>=<value>` (dims: channel, source, medium, campaign, path, entry, country, city, device, browser, os, lang, host) and `limit` (default 50).
- `GET /realtime` → `{now:{visitors}, perMinute:[{m, visitors}] (30 min), pages:[{path, visitors}], sources:[{source, visitors}], countries:[{country, visitors}], feed:[{at, path, country, device, source}] (last 20, no ids)}`
- `GET /overview?from&to&compare&interval=hour|day|week|month` → `{totals:{visitors, sessions, pageviews, viewsPerSession, bounceRate, avgDuration, newVisitors, returningVisitors}, prev:{same keys}|null, series:[{t, visitors, sessions, pageviews, bounceRate, avgDuration}], prevSeries:[...]|null, events:[{name, count, visitors}]}`
- `GET /acquisition?from&to&by=channel|source|medium|campaign|referrer|term` → `{rows:[{key, visitors, sessions, bounceRate, avgDuration, pagesPerSession, conversions:{signup, checkout, purchase}}], totals}`
- `GET /pages?from&to&by=page|entry|exit|notfound` → `{rows:[{path, title, visitors, pageviews, avgTime, bounceRate (entry only), exits (exit only), count (notfound)}], totals}`
- `GET /paths?from&to&path=/x` → `{path, before:[{path, sessions}], after:[{path|'(exit)', sessions}]}`
- `GET /audience?from&to&by=country|region|city|lang|newret` → `{rows:[{key, visitors, sessions, bounceRate, avgDuration}], totals}`
- `GET /tech?from&to&by=device|browser|os|screen` → same shape as audience.
- `GET /events?from&to&name` → `{rows:[{name, count, visitors, byDay:[{d, count}]}]}`

## 5. UI (`web/admin/pages/analytics.js` + `analytics.css`)
New nav group **Traffic** with tabs: Realtime, Traffic Overview, Acquisition, Pages, Audience, Technology. GA-style: KPI cards with change vs previous period, line chart with compare, sortable tables with share bars, a filter bar (click any row value to filter the whole section; chips to remove), date range + compare picker, world map (reuse VZ map) for Audience, page-flow view (before → page → after) for Paths, CSV export. Deep links `#traffic-overview?from&to&f_channel=organic`. Empty states while no data. Search terms: show Search Console queries if the SEO tab's Search Console connection exists, else a "Connect Search Console" note.

## 6. Lanes
- **wa-core** (senior-dev, reviewer): schema, migrate line, collector + geo + channels, wa.js + page includes, 404 hook, aggregation module `server/wa.js` with the §4 routes, nightly prune and rollup, Credits entry for the IP database.
- **wa-ui** (developer, self-check + qa): Traffic tabs in analytics.js/css against §4 using Playwright route mocks first, then the real API after wa-core merges.

## 7. Checks
- No cookie or storage set by wa.js; no raw IP/UA in any wa_* row; salt rotates and the old one is gone.
- Bots, staff and admin host excluded. A visitor across two pages = 1 visitor, 1 session, 2 pageviews; 31 minutes idle = new session; bounce rule correct; time on page from pings.
- Totals match between overview and breakdowns. Queries < 500 ms on 1M hits (scratch, local only).
- UI: both themes, 1440 and 390, deep links, refresh, Back, roles.
