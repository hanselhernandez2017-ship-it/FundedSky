-- Web analytics tables (docs/plans/web-analytics.md, section 2). Loaded by server/migrate.js right after mk_schema.sql.
-- Additive and idempotent: safe to run on every boot. Nothing here changes or reads an existing table.
-- Cookieless: vid is sha256(daily salt + site + IP + user agent), cut to 24 hex characters; the salt changes at ET midnight and the
-- old one is deleted, so a vid can never be linked to another day. sid is a vid's visit (30 minutes without a hit ends it).
-- No IP address, user agent, query string or full referrer is ever kept. Every "day" column is the Eastern Time date of its row.

-- One row per page view (status 200, sent by web/runtime/wa.js) or per page not found (status 404, recorded by the server).
-- host: root | app | checkout. path: the path the server routes know (/app/journal, /checkout/payment), never a query string.
-- dur_ms: time on the page, from the page's own pings and leave beacon (or the next page view when neither came).
CREATE TABLE IF NOT EXISTS wa_hits (
  id BIGSERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  day DATE NOT NULL,
  vid TEXT NOT NULL,
  sid TEXT NOT NULL,
  host TEXT NOT NULL,
  path TEXT NOT NULL,
  title TEXT,
  ref_host TEXT,
  channel TEXT NOT NULL,                         -- direct | organic | paid | social | email | referral | affiliate | ai
  source TEXT,
  medium TEXT,
  campaign TEXT,
  term TEXT,
  content TEXT,
  country TEXT,
  region TEXT,
  city TEXT,
  lang TEXT,
  device TEXT,                                   -- desktop | mobile | tablet
  browser TEXT,
  os TEXT,
  screen TEXT,                                   -- 390 | 768 | 1280 | 1440+
  entry BOOLEAN NOT NULL DEFAULT false,
  dur_ms INT,
  status INT NOT NULL DEFAULT 200
);
CREATE INDEX IF NOT EXISTS wa_hits_day ON wa_hits (day);
CREATE INDEX IF NOT EXISTS wa_hits_sid_at ON wa_hits (sid, at);
CREATE INDEX IF NOT EXISTS wa_hits_at ON wa_hits (at);
-- the page filter (f_path) and the page-flow report look up the visits that saw one page
CREATE INDEX IF NOT EXISTS wa_hits_path_day ON wa_hits (path, day);

-- One row per visit. The first hit's traffic source, place and device are copied here, so reports by those read only this table.
-- bounce: one page and under 10 seconds. is_returning: the browser already had the fs_src cookie from an earlier day.
CREATE TABLE IF NOT EXISTS wa_sessions (
  sid TEXT PRIMARY KEY,
  vid TEXT NOT NULL,
  day DATE NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  entry_path TEXT,
  exit_path TEXT,
  pages INT NOT NULL DEFAULT 1,
  dur_s INT NOT NULL DEFAULT 0,
  bounce BOOLEAN NOT NULL DEFAULT true,
  is_returning BOOLEAN NOT NULL DEFAULT false,   -- the plan's "returning" (a reserved word in SQL)
  host TEXT,
  ref_host TEXT,
  channel TEXT,
  source TEXT,
  medium TEXT,
  campaign TEXT,
  term TEXT,
  content TEXT,
  country TEXT,
  region TEXT,
  city TEXT,
  lang TEXT,
  device TEXT,
  browser TEXT,
  os TEXT,
  screen TEXT
);
CREATE INDEX IF NOT EXISTS wa_sessions_day ON wa_sessions (day);
-- the collector finds a visitor's open visit by vid (newest first)
CREATE INDEX IF NOT EXISTS wa_sessions_vid_last ON wa_sessions (vid, last_at DESC);

-- Custom events: signup_start, checkout_start, purchase, outbound, and any name a page sends with window.fswa(name, props).
-- props is small and never holds personal data (the collector keeps short plain values only).
CREATE TABLE IF NOT EXISTS wa_events (
  id BIGSERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  day DATE NOT NULL,
  sid TEXT,
  vid TEXT,
  name TEXT NOT NULL,
  path TEXT,
  props JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS wa_events_day_name ON wa_events (day, name);
CREATE INDEX IF NOT EXISTS wa_events_sid ON wa_events (sid);

-- Daily totals, made each night for the day before (server/wa_track.js rollup) and kept 25 months, after the raw hits (90 days)
-- are gone. Visitors add up across days because a vid never outlives its day. dim '' key '' is the day's total (and marks the
-- day as rolled up). Other dims: channel, source, medium, campaign, referrer, term, country, region, city, lang, device, browser,
-- os, screen, host, newret, entry, exit (visits); page, notfound (per path), event (per name).
-- Session dims: bounces and dur_s are session sums. page: sessions = visits that saw it, bounces = views with a time, dur_s = time on page.
-- region and city keys are 'CC|name'.
CREATE TABLE IF NOT EXISTS wa_daily (
  day DATE NOT NULL,
  dim TEXT NOT NULL,
  key TEXT NOT NULL,
  visitors INT NOT NULL DEFAULT 0,
  sessions INT NOT NULL DEFAULT 0,
  pageviews INT NOT NULL DEFAULT 0,
  bounces INT NOT NULL DEFAULT 0,
  dur_s BIGINT NOT NULL DEFAULT 0,
  signups INT NOT NULL DEFAULT 0,                -- session dims: signup_start, checkout_start and purchase events in those visits
  checkouts INT NOT NULL DEFAULT 0,
  purchases INT NOT NULL DEFAULT 0,
  PRIMARY KEY (day, dim, key)
);
