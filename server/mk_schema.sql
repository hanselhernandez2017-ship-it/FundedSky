-- Marketing board tables (docs/plans/marketing-board.md, section 2.1). Loaded by server/migrate.js right after schema.sql.
-- Additive and idempotent: safe to run on every boot. Nothing here changes or reads an existing table.
-- Every "day" column holds the Eastern Time date of its row: (at AT TIME ZONE 'America/New_York')::date, set by the writer.
-- Person-level rows exist only for visitors who accepted analytics cookies (fs_consent=a1, no GPC). No IP or user agent is kept here.

-- One row per browser (fs_vid cookie, 32 hex). user_id is filled when that browser signs in.
CREATE TABLE IF NOT EXISTS mk_visitors (
  vid TEXT PRIMARY KEY,
  user_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
  first_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  consent TEXT DEFAULT 'a1',
  withdrawn_at TIMESTAMPTZ,
  dev TEXT,
  country TEXT
);
CREATE INDEX IF NOT EXISTS mk_visitors_user ON mk_visitors (user_id);

-- Arrivals: kind 'click' (came with campaign or click-id parameters) or 'visit' (at most one per vid per ET day).
-- landing is a path only (never a query string).
CREATE TABLE IF NOT EXISTS mk_touches (
  id BIGSERIAL PRIMARY KEY,
  vid TEXT NOT NULL,
  user_id INT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  day DATE,
  kind TEXT,                                     -- click | visit
  platform TEXT,                                 -- meta | google | tiktok | x | affiliate | email | organic | referral | direct
  source TEXT,
  medium TEXT,
  campaign TEXT,
  adset TEXT,
  ad TEXT,
  creative TEXT,
  term TEXT,
  campaign_id TEXT DEFAULT '',
  adset_id TEXT DEFAULT '',
  ad_id TEXT DEFAULT '',
  click_id TEXT,
  click_kind TEXT,                               -- fbclid | gclid | gbraid | wbraid | ttclid | twclid
  aff_code TEXT,
  link_id INT,
  landing TEXT,
  ref_host TEXT
);
CREATE INDEX IF NOT EXISTS mk_touches_vid_at ON mk_touches (vid, at);
CREATE INDEX IF NOT EXISTS mk_touches_user_at ON mk_touches (user_id, at);
CREATE INDEX IF NOT EXISTS mk_touches_day ON mk_touches (day);
CREATE INDEX IF NOT EXISTS mk_touches_platform_day ON mk_touches (platform, day);
-- At most one 'visit' per browser per ET day (the beacon inserts with ON CONFLICT DO NOTHING). Made once: any duplicates from
-- before the index existed are removed first, keeping the earliest.
DO $$ BEGIN
  IF to_regclass('mk_touches_visit_day') IS NULL THEN
    DELETE FROM mk_touches a USING mk_touches b WHERE a.kind = 'visit' AND b.kind = 'visit' AND a.vid = b.vid AND a.day = b.day AND a.id > b.id;
    CREATE UNIQUE INDEX IF NOT EXISTS mk_touches_visit_day ON mk_touches (vid, day) WHERE kind = 'visit';
  END IF;
END $$;

-- Money and sign-up ledger, read from orders and kv dispute.* by mk_track.syncLedger(). ext_key makes every copy happen once:
-- 'signup:<uid>', 'purchase:<code>', 'refund:<code>', 'cb:<disputeId>', 'cbwon:<disputeId>'.
-- amount: purchase +, refund and chargeback -, chargeback_won +.
CREATE TABLE IF NOT EXISTS mk_events (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL,                            -- signup | purchase | refund | chargeback | chargeback_won
  user_id INT,
  order_code TEXT,
  amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  at TIMESTAMPTZ NOT NULL,
  day DATE,
  first_purchase BOOL,
  ext_key TEXT UNIQUE,
  meta JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS mk_events_user_at ON mk_events (user_id, at);
CREATE INDEX IF NOT EXISTS mk_events_day ON mk_events (day);
CREATE INDEX IF NOT EXISTS mk_events_order ON mk_events (order_code);

-- Credit for each event under each attribution model. touch_id 0 = unattributed. Dimensions are copied from the touch.
CREATE TABLE IF NOT EXISTS mk_credit (
  event_id BIGINT NOT NULL,
  model TEXT NOT NULL,                           -- first | last | linear | decay | position
  touch_id BIGINT NOT NULL DEFAULT 0,
  weight NUMERIC(8,6),
  amount NUMERIC(12,2),
  day DATE,
  platform TEXT,
  source TEXT,
  campaign TEXT,
  campaign_id TEXT,
  adset_id TEXT,
  ad_id TEXT,
  creative TEXT,
  is_new BOOL,
  PRIMARY KEY (event_id, model, touch_id)
);
CREATE INDEX IF NOT EXISTS mk_credit_model_day ON mk_credit (model, day);

-- Ad spend by ET day and ad, from the platform APIs (src 'api') or a CSV import (src 'csv')
CREATE TABLE IF NOT EXISTS mk_spend (
  day DATE NOT NULL,
  platform TEXT NOT NULL,
  account_id TEXT,
  campaign_id TEXT NOT NULL DEFAULT '',
  adset_id TEXT NOT NULL DEFAULT '',
  ad_id TEXT NOT NULL DEFAULT '',
  campaign TEXT,
  adset TEXT,
  ad TEXT,
  creative TEXT,
  spend NUMERIC(12,2),
  impressions BIGINT,
  clicks BIGINT,
  currency TEXT DEFAULT 'USD',
  src TEXT,                                      -- api | csv
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (day, platform, campaign_id, adset_id, ad_id)
);

-- Tracking links made in the link builder (deleted_at set instead of deleting, so old touches keep their link)
CREATE TABLE IF NOT EXISTS mk_links (
  id SERIAL PRIMARY KEY,
  name TEXT,
  platform TEXT,
  base TEXT,
  url TEXT,
  utm JSONB,
  created_by INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

-- Conversions queued for the ad platforms. payload holds hashed identifiers only (never keys, IP or raw email or phone).
CREATE TABLE IF NOT EXISTS mk_outbox (
  id BIGSERIAL PRIMARY KEY,
  platform TEXT NOT NULL,
  event_kind TEXT,
  event_id TEXT NOT NULL,
  mk_event_id BIGINT,
  payload JSONB,
  status TEXT NOT NULL DEFAULT 'queued',         -- queued | sent | failed | dead | skipped
  attempts INT NOT NULL DEFAULT 0,
  next_at TIMESTAMPTZ DEFAULT now(),
  sent_at TIMESTAMPTZ,
  last_error TEXT,
  response_code INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (platform, event_id)
);
CREATE INDEX IF NOT EXISTS mk_outbox_status_next ON mk_outbox (status, next_at);

-- kv keys used by the board (no rows are created here): mk.settings, mk.cursor, mk.insights (cache), mk.running (worker lock)
