-- FundedSky schema. Idempotent: safe to run on every boot.
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  tid TEXT UNIQUE NOT NULL,
  email TEXT UNIQUE NOT NULL,
  pass_hash TEXT NOT NULL,
  first TEXT NOT NULL DEFAULT '',
  last TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'trader',          -- trader | admin | support | risk | finance
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active',         -- active | suspended | banned
  kyc_status TEXT NOT NULL DEFAULT 'none',       -- none | submitted | verified | rejected
  kyc JSONB NOT NULL DEFAULT '{}',
  points INTEGER NOT NULL DEFAULT 0,
  ref_code TEXT UNIQUE,
  referred_by INTEGER REFERENCES users(id),
  settings JSONB NOT NULL DEFAULT '{}',
  agreements JSONB NOT NULL DEFAULT '{}',
  stripe_customer TEXT,
  last_login TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ua TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS tokens (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                            -- verify | reset
  used BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS catalog (
  id INTEGER PRIMARY KEY,
  data JSONB NOT NULL,
  updated_by INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,                            -- evaluation | reset | activation | instant
  lines JSONB NOT NULL DEFAULT '[]',
  items JSONB NOT NULL DEFAULT '[]',
  subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount NUMERIC(12,2) NOT NULL DEFAULT 0,
  total NUMERIC(12,2) NOT NULL DEFAULT 0,
  promo TEXT,
  status TEXT NOT NULL DEFAULT 'pending',        -- pending | paid | refunded | failed | canceled
  pay_method TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT '',             -- stripe | test | points
  provider_ref TEXT,
  meta JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ,
  refunded_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  order_id INTEGER REFERENCES orders(id),
  parent_id TEXT,
  plan TEXT NOT NULL,                            -- essential | prime | instant
  size INTEGER NOT NULL,
  platform TEXT NOT NULL DEFAULT 'FundedSky Trade',  -- every account trades on our own platform (perps); older rows keep theirs
  kind TEXT NOT NULL,                            -- evaluation | funded
  phase TEXT NOT NULL,                           -- active | passed | breached | closed | review
  start_bal NUMERIC(14,2) NOT NULL,
  balance NUMERIC(14,2) NOT NULL,
  peak_eod NUMERIC(14,2) NOT NULL,
  floor NUMERIC(14,2) NOT NULL,
  today_pnl NUMERIC(14,2) NOT NULL DEFAULT 0,
  today_date DATE,
  halted_today BOOLEAN NOT NULL DEFAULT FALSE,
  days_traded INTEGER NOT NULL DEFAULT 0,
  best_day NUMERIC(14,2) NOT NULL DEFAULT 0,
  cycle_profit_start NUMERIC(14,2),
  cycle_best NUMERIC(14,2) NOT NULL DEFAULT 0,
  cycle_win_days INTEGER NOT NULL DEFAULT 0,
  payout_count INTEGER NOT NULL DEFAULT 0,
  paid_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  free_resets INTEGER NOT NULL DEFAULT 0,
  reset_count INTEGER NOT NULL DEFAULT 0,
  addons JSONB NOT NULL DEFAULT '[]',
  steps JSONB NOT NULL DEFAULT '{}',
  sim JSONB NOT NULL DEFAULT '{}',
  breach_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  passed_at TIMESTAMPTZ,
  funded_at TIMESTAMPTZ,
  breached_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS accounts_user ON accounts(user_id);

CREATE TABLE IF NOT EXISTS trades (
  id BIGSERIAL PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  ts TIMESTAMPTZ NOT NULL,
  day DATE NOT NULL,
  instrument TEXT NOT NULL,
  side TEXT NOT NULL,
  qty NUMERIC NOT NULL,                          -- contracts (futures) or coin size (perps)
  pnl NUMERIC(12,2) NOT NULL,
  hold_min INTEGER NOT NULL DEFAULT 0,
  tag TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS trades_acct_day ON trades(account_id, day);

CREATE TABLE IF NOT EXISTS days (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  pnl NUMERIC(12,2) NOT NULL DEFAULT 0,
  n_trades INTEGER NOT NULL DEFAULT 0,
  eod_balance NUMERIC(14,2) NOT NULL,
  floor NUMERIC(14,2) NOT NULL,
  closed BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (account_id, day)
);

CREATE TABLE IF NOT EXISTS payouts (
  id SERIAL PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  number INTEGER NOT NULL,
  gross NUMERIC(12,2) NOT NULL,
  split INTEGER NOT NULL,
  amount NUMERIC(12,2) NOT NULL,
  method TEXT NOT NULL DEFAULT '',
  rail TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'requested',      -- requested | approved | paid | failed | denied | cancelled
  batch TEXT,
  note TEXT NOT NULL DEFAULT '',
  reviewed_by INTEGER,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  denied_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS payout_methods (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rail TEXT NOT NULL,                            -- Rise | USDC | Bank
  label TEXT NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  unlock_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tickets (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  subject TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'General',
  channel TEXT NOT NULL DEFAULT 'Web',
  status TEXT NOT NULL DEFAULT 'open',           -- open | pending | solved
  priority TEXT NOT NULL DEFAULT 'normal',
  assignee INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ticket_msgs (
  id SERIAL PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author_id INTEGER REFERENCES users(id),
  staff BOOLEAN NOT NULL DEFAULT FALSE,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  go TEXT NOT NULL DEFAULT 'accounts',
  read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS points_log (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  delta INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS coupons (
  code TEXT PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  pct NUMERIC(5,2) NOT NULL DEFAULT 0,
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'discount',         -- discount | free_reset | free_eval
  used BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS outbox (
  id SERIAL PRIMARY KEY,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  template TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',         -- queued | sent | logged | failed
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit (
  id BIGSERIAL PRIMARY KEY,
  actor_id INTEGER,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  meta JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS kv (
  k TEXT PRIMARY KEY,
  v JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE SEQUENCE IF NOT EXISTS seq_order START 2301;
CREATE SEQUENCE IF NOT EXISTS seq_payout START 3401;
CREATE SEQUENCE IF NOT EXISTS seq_tid START 10401;
CREATE SEQUENCE IF NOT EXISTS seq_ticket START 4901;

CREATE TABLE IF NOT EXISTS integrations (
  id TEXT PRIMARY KEY,
  config JSONB NOT NULL DEFAULT '{}',
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'off',
  last_check TIMESTAMPTZ,
  last_error TEXT NOT NULL DEFAULT '',
  updated_by INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS webhook_log (
  id BIGSERIAL PRIMARY KEY,
  provider TEXT NOT NULL,
  event TEXT NOT NULL DEFAULT '',
  ok BOOLEAN NOT NULL DEFAULT TRUE,
  detail TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Incoming webhook events already handled (server/hooks.js once): a repeat or a replay of the same event id is handled once.
-- Kept 35 days (automations prune), longer than any provider retries or than the replay windows.
CREATE TABLE IF NOT EXISTS webhook_events (
  id BIGSERIAL PRIMARY KEY,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, event_id)
);
CREATE INDEX IF NOT EXISTS webhook_events_at ON webhook_events(created_at);
-- done: handled to the end. A claim that is not done and older than 10 minutes (the server stopped while handling it) can be taken again.
ALTER TABLE webhook_events ADD COLUMN IF NOT EXISTS done BOOLEAN NOT NULL DEFAULT FALSE;
-- Email suppression list (server/mail.js): one row per address, any letter case. Bounced blocks every email except security ones;
-- Complained and Unsubscribed block marketing only. Replaces the kv list store.emails.supp (moved over once by migrate.js).
CREATE TABLE IF NOT EXISTS email_suppressions (
  id BIGSERIAL PRIMARY KEY,
  email TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'Bounced',
  why TEXT NOT NULL DEFAULT '',
  src TEXT NOT NULL DEFAULT 'staff',
  d TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS email_suppressions_email ON email_suppressions(lower(email));
ALTER TABLE users ADD COLUMN IF NOT EXISTS kyc_ref TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tax_status TEXT NOT NULL DEFAULT 'none';
ALTER TABLE users ADD COLUMN IF NOT EXISTS tax_ref TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS rise_status TEXT NOT NULL DEFAULT 'none';
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS provider_ref TEXT;
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS tx_hash TEXT;
-- One on-chain transaction hash marks one payout (USDC Mark Sent, admin.js). Built only when no two rows already share a hash, so a
-- bad old row never stops start-up (index.js then warns at boot). Case-insensitive: 0xAB.. and 0xab.. are the same transaction.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'payouts_tx_hash_one')
     AND NOT EXISTS (SELECT 1 FROM payouts WHERE tx_hash ~* '^0x[0-9a-f]{64}$' GROUP BY lower(tx_hash) HAVING count(*) > 1) THEN
    CREATE UNIQUE INDEX payouts_tx_hash_one ON payouts (lower(tx_hash)) WHERE tx_hash ~* '^0x[0-9a-f]{64}$';
  END IF;
END $$;
-- Rise sends (flows.riseSend): send_state 'sending' is the claim taken before any money moves; 'unknown' means the send may have
-- gone through (an error after Rise prepared it, or Rise reported a duplicate). While set, no second send, retry, fail or deny:
-- Finance checks Rise and records Sent or Not Sent (admin.js /payouts/:code/rise-resolve). send_note keeps the error.
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS send_state TEXT;
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS send_at TIMESTAMPTZ;
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS send_note TEXT;
ALTER TABLE ticket_msgs ADD COLUMN IF NOT EXISTS internal BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS article_votes (user_id INT NOT NULL, title TEXT NOT NULL, vote TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (user_id, title));
CREATE TABLE IF NOT EXISTS error_log (id BIGSERIAL PRIMARY KEY, path TEXT NOT NULL DEFAULT '', msg TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS jobs_log (id BIGSERIAL PRIMARY KEY, job TEXT NOT NULL, ok BOOLEAN NOT NULL DEFAULT TRUE, detail TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now());
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS ext_id TEXT;
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS events JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS user_id INT;
CREATE INDEX IF NOT EXISTS outbox_ext ON outbox(ext_id);
CREATE INDEX IF NOT EXISTS outbox_tpl ON outbox(template, created_at);
CREATE TABLE IF NOT EXISTS visits (day DATE NOT NULL, src TEXT NOT NULL DEFAULT 'direct', camp TEXT NOT NULL DEFAULT '', country TEXT NOT NULL DEFAULT '', dev TEXT NOT NULL DEFAULT 'desktop', n INT NOT NULL DEFAULT 0, PRIMARY KEY (day, src, camp, country, dev));
CREATE TABLE IF NOT EXISTS pageviews (day DATE NOT NULL, path TEXT NOT NULL, n INT NOT NULL DEFAULT 0, PRIMARY KEY (day, path));
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS rs JSONB;
CREATE TABLE IF NOT EXISTS auto_sent (key TEXT PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now());
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS review BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS rating TEXT;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS rated_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_secret TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_on BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_backup JSONB;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS mfa BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_step BIGINT NOT NULL DEFAULT 0;
-- Full rule set support: scalping profit tracking and last trade time (inactivity)
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS scalp_profit NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS cycle_scalp NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS last_trade_at TIMESTAMPTZ;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS last_payout_at TIMESTAMPTZ;

-- Packs and credits. Credits are the one currency (users.points holds the balance, points_log is the ledger).
ALTER TABLE points_log ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT '';   -- earned | bought | spent | grant | refund | reward
ALTER TABLE points_log ADD COLUMN IF NOT EXISTS ref TEXT NOT NULL DEFAULT '';
ALTER TABLE points_log ADD COLUMN IF NOT EXISTS actor_id INTEGER;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS perks JSONB NOT NULL DEFAULT '{}';
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT '';
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
-- Reward and card codes: a one-use code is held by one order at a time (order_id) and used up when that order is paid.
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS order_id INTEGER;
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS meta JSONB NOT NULL DEFAULT '{}';   -- size (free account), resets (discount also works on resets), reward (catalog id)
-- Redemptions get their own ledger kind so the back office counts only real redemptions.
UPDATE points_log SET kind='redeem' WHERE kind='' AND delta < 0 AND label LIKE 'Redeemed %';
UPDATE points_log SET kind='chargeback' WHERE kind='refund' AND delta < 0 AND label LIKE 'Chargeback %';
-- A balance can never be below zero: bring old negative balances back to zero with a ledger line.
INSERT INTO points_log(user_id,label,delta,kind) SELECT id, 'Balance corrected to zero', -points, 'staff' FROM users WHERE points < 0;
UPDATE users SET points=0 WHERE points < 0;
CREATE TABLE IF NOT EXISTS user_packs (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pack TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  odds JSONB NOT NULL DEFAULT '[]',                -- odds the pack was sold with
  source TEXT NOT NULL DEFAULT 'bought',           -- bought | checkout | grant
  order_id INTEGER REFERENCES orders(id),
  price INTEGER NOT NULL DEFAULT 0,                -- credits paid
  status TEXT NOT NULL DEFAULT 'unopened',         -- unopened | opened | revoked
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  opened_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS user_packs_user ON user_packs(user_id);
CREATE TABLE IF NOT EXISTS user_cards (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  card TEXT NOT NULL,
  rarity TEXT NOT NULL,
  data JSONB NOT NULL DEFAULT '{}',                -- the card as it was drawn
  pack_id INTEGER REFERENCES user_packs(id),
  status TEXT NOT NULL DEFAULT 'ready',            -- ready | used | revoked
  used_on TEXT,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_cards_user ON user_cards(user_id);
ALTER TABLE user_cards ADD COLUMN IF NOT EXISTS coupon TEXT;                      -- the discount code of a card saved for checkout
-- Cards are drawn when a pack is opened but join the collection only when the trader flips them over: NULL = drawn, not revealed yet.
-- A pack draw stores NULL; anything else (a card granted by staff) is revealed from the start, and so is every card that existed before this column.
ALTER TABLE user_cards ADD COLUMN IF NOT EXISTS revealed_at TIMESTAMPTZ DEFAULT now();
CREATE INDEX IF NOT EXISTS user_cards_pack ON user_cards(pack_id);

-- Competitions: each registered trader gets a practice account for a live competition
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS comp TEXT;
-- Fees the account was sold with: { price, activation, reset } (NULL for accounts sold before this was kept)
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS fees JSONB;
CREATE INDEX IF NOT EXISTS accounts_comp ON accounts(comp) WHERE comp IS NOT NULL;
-- Payout destinations: the full wallet address is kept encrypted (Finance sends wallet payouts by hand); dest_hash matches the same
-- destination across traders without decrypting. Payouts copy the destination they were requested to.
ALTER TABLE payout_methods ADD COLUMN IF NOT EXISTS dest TEXT;
ALTER TABLE payout_methods ADD COLUMN IF NOT EXISTS dest_hash TEXT;
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS dest TEXT;
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS failed_at TIMESTAMPTZ;
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS approvers JSONB NOT NULL DEFAULT '[]';
-- status 'cancelled': the trader took the request back before any approval (core.cancelPayout); the held gross went back to the balance
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

-- Course credits: one ledger row per trader per course, ever (ref = 'course:<id>')
CREATE UNIQUE INDEX IF NOT EXISTS points_log_course_once ON points_log(user_id, ref) WHERE ref LIKE 'course:%';
-- Competition tier bonus: one ledger row per competition and trader (ref 'comptier:<competition id>')
CREATE UNIQUE INDEX IF NOT EXISTS points_log_comptier_once ON points_log(user_id, ref) WHERE ref LIKE 'comptier:%';
-- Competition rank history: the rank each ranked entrant held at the end of each day (Eastern Time)
CREATE TABLE IF NOT EXISTS comp_ranks (comp TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, day DATE NOT NULL, rk INTEGER NOT NULL, n INTEGER NOT NULL, pnl NUMERIC(14,2) NOT NULL DEFAULT 0, PRIMARY KEY (comp, user_id, day));
-- Free evaluation codes carry the account size they are for (NULL = $25K, the size of the rewards-store code)
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS size INTEGER;
-- A trade above the max position size keeps the limit it broke (NULL: within the limit)
ALTER TABLE trades ADD COLUMN IF NOT EXISTS over_limit INTEGER;

-- Lookups by trader. Every dashboard load reads these tables by user_id (and tickets' messages by ticket_id); without an index
-- each read scans the whole table, which gets slower with every trader who signs up.
CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id);
CREATE INDEX IF NOT EXISTS payouts_user ON payouts(user_id);
CREATE INDEX IF NOT EXISTS payouts_account ON payouts(account_id);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS points_log_user ON points_log(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tickets_user ON tickets(user_id);
CREATE INDEX IF NOT EXISTS ticket_msgs_ticket ON ticket_msgs(ticket_id);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS coupons_user ON coupons(user_id);
CREATE INDEX IF NOT EXISTS payout_methods_user ON payout_methods(user_id);
CREATE INDEX IF NOT EXISTS user_cards_status ON user_cards(user_id, status);
-- Support ticket attachments (server/files.js): the file itself is kept here, since the app's disk does not survive a deploy.
-- msg_id is NULL while an upload waits to be sent with a message. key is the random id used in /api/files/<key>.
CREATE TABLE IF NOT EXISTS ticket_files (
  id SERIAL PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
  msg_id INTEGER REFERENCES ticket_msgs(id) ON DELETE CASCADE,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ticket_files_ticket ON ticket_files(ticket_id);
CREATE INDEX IF NOT EXISTS ticket_files_owner ON ticket_files(owner_id) WHERE msg_id IS NULL;
-- fin5: attachment retention. solved_at = when a ticket was last solved (cleared when it is reopened); files on tickets
-- solved more than 6 months ago are emptied by the daily job (files.prune) and kept as a "removed" marker (removed_at).
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS solved_at TIMESTAMPTZ;
UPDATE tickets SET solved_at=updated_at WHERE status='solved' AND solved_at IS NULL;
CREATE OR REPLACE FUNCTION tickets_solved_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM 'solved' THEN NEW.solved_at := NULL;
  ELSIF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'solved' THEN NEW.solved_at := now();
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS tickets_solved_at ON tickets;
CREATE TRIGGER tickets_solved_at BEFORE INSERT OR UPDATE OF status ON tickets FOR EACH ROW EXECUTE FUNCTION tickets_solved_at();
ALTER TABLE ticket_files ADD COLUMN IF NOT EXISTS removed_at TIMESTAMPTZ;
-- fin5: a login with a backup code shows a one-time notice in the dashboard ("You used a backup code. N left.")
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS bknote BOOLEAN NOT NULL DEFAULT FALSE;
-- Crisp live chat in Support (server/crisp.js): each chat session is one ticket. Visitors who are not signed in have no user,
-- so a chat ticket keeps the name and email they gave. ext_id is Crisp's message fingerprint, so a message is never saved twice.
ALTER TABLE tickets ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS crisp_session TEXT;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS guest_name TEXT;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS guest_email TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS tickets_crisp ON tickets(crisp_session) WHERE crisp_session IS NOT NULL;
ALTER TABLE ticket_msgs ADD COLUMN IF NOT EXISTS ext_id TEXT;
ALTER TABLE ticket_msgs ADD COLUMN IF NOT EXISTS ext_by TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS ticket_msgs_ext ON ticket_msgs(ticket_id, ext_id) WHERE ext_id IS NOT NULL;
-- Intercom live chat in Support (server/intercom.js): each Intercom conversation is one ticket, found by its conversation id.
-- ext_id holds Intercom's part id ("src:<id>" for the opening message, "part:<id>" after), so a repeated webhook never adds a message twice.
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS intercom_conv TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS tickets_intercom ON tickets(intercom_conv) WHERE intercom_conv IS NOT NULL;
-- Journal history kept through resets: a reset moves the ended attempt's trades and days here (attempt 1 is the first try,
-- attempt 2 the try after the first reset...). Only the Journal reads these; rules, payouts and the live account stats read
-- trades and days, which hold the current attempt only.
CREATE TABLE IF NOT EXISTS trades_reset (
  id BIGINT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  day DATE NOT NULL,
  instrument TEXT NOT NULL,
  side TEXT NOT NULL,
  qty NUMERIC NOT NULL,
  pnl NUMERIC(12,2) NOT NULL,
  hold_min INTEGER NOT NULL DEFAULT 0,
  tag TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  archived_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trades_reset_acct_day ON trades_reset(account_id, day);
CREATE TABLE IF NOT EXISTS days_reset (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL,
  day DATE NOT NULL,
  pnl NUMERIC(12,2) NOT NULL DEFAULT 0,
  n_trades INTEGER NOT NULL DEFAULT 0,
  eod_balance NUMERIC(14,2) NOT NULL,
  floor NUMERIC(14,2) NOT NULL,
  closed BOOLEAN NOT NULL DEFAULT FALSE,
  archived_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, attempt, day)
);
-- Security fixes (Nov 29): an email confirmation code is for the address it was sent to (tokens.email); two-step login keeps
-- wrong codes per person in the database, so a new password login or a restart does not reset them (users.mfa_fails, mfa_locked_until).
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_fails INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_locked_until TIMESTAMPTZ;
-- When an evaluation was last reset (core.resetAccount): its current attempt, and its line on the Combined Balance chart, start here
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS reset_at TIMESTAMPTZ;
-- Per-account rule overrides set by Risk in the back office (server/rules.js overridden): { k: account kind, v: { rule: value } }, NULL = none
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS ovr JSONB;
-- Home page newsletter sign-ups (Back Office › Users can export them later)
CREATE TABLE IF NOT EXISTS newsletter (email TEXT PRIMARY KEY, src TEXT NOT NULL DEFAULT 'home', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), unsub_at TIMESTAMPTZ);

-- Indexes for production-size data (performance audit, Nov 2026): date-ordered lists and the queues the back office reads
CREATE INDEX IF NOT EXISTS trades_ts ON trades (ts);
CREATE INDEX IF NOT EXISTS accounts_created ON accounts (created_at DESC);
CREATE INDEX IF NOT EXISTS accounts_open ON accounts (phase) WHERE phase IN ('passed','review');
CREATE INDEX IF NOT EXISTS accounts_live ON accounts (kind, phase);
CREATE INDEX IF NOT EXISTS orders_created ON orders (created_at DESC);
CREATE INDEX IF NOT EXISTS orders_paid ON orders (paid_at) WHERE status = 'paid';
CREATE INDEX IF NOT EXISTS payouts_req ON payouts (requested_at DESC);
CREATE INDEX IF NOT EXISTS payouts_open ON payouts (status) WHERE status IN ('requested','approved','failed');
CREATE INDEX IF NOT EXISTS users_created ON users (created_at DESC);
CREATE INDEX IF NOT EXISTS users_referred ON users (referred_by) WHERE referred_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS users_kyc_queue ON users (id) WHERE kyc_status = 'submitted';
CREATE INDEX IF NOT EXISTS users_staff ON users (id) WHERE role <> 'trader';
-- One person behind several sign-ups (identity.js matchesFor / personMap: the monthly payout limit and the per-person caps look
-- sign-ups up by the date of birth the identity check read, on every payout request and quote)
CREATE INDEX IF NOT EXISTS users_kyc_dob ON users ((kyc->>'dob')) WHERE kyc->>'dob' IS NOT NULL;
CREATE INDEX IF NOT EXISTS sessions_seen ON sessions (seen_at);
-- Account lifecycle fixes (Nov 30). When a closed account was last reinstated: the inactivity clock restarts here (automations.js).
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS reinstated_at TIMESTAMPTZ;
-- Trades that do not count, kept for audit only: never in balances, days, the Journal, stats or risk checks.
-- reason 'reinstate': the breach-day trades a reinstatement undid (moved out of trades; trade_id is their old trades.id).
-- reason 'closed': a fill that arrived while the account was not trading (breached, closed or passed); phase says which.
-- reason 'review': a fill that arrived while a funded account was in review (trading is paused until Risk decides).
CREATE TABLE IF NOT EXISTS trades_void (
  id BIGSERIAL PRIMARY KEY,
  trade_id BIGINT,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  ts TIMESTAMPTZ NOT NULL,
  day DATE NOT NULL,
  instrument TEXT NOT NULL,
  side TEXT NOT NULL,
  qty NUMERIC NOT NULL,
  pnl NUMERIC(12,2) NOT NULL,
  hold_min INTEGER NOT NULL DEFAULT 0,
  tag TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  over_limit INTEGER,
  reason TEXT NOT NULL,
  phase TEXT,
  voided_by INTEGER,
  voided_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trades_void_acct ON trades_void(account_id, day);
-- Privacy data exports (server/dataexport.js, Dec 1). One row per "Copy of My Data" request (req_id is its DR- id). data holds
-- the JSON file until it is downloaded or expires (then NULL, with removed_at). token_hash is the SHA-256 of the one-time
-- download token minted when the trader presses Download; the token itself is never stored.
CREATE TABLE IF NOT EXISTS data_exports (
  id SERIAL PRIMARY KEY,
  req_id TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data BYTEA,
  size INTEGER NOT NULL DEFAULT 0,
  token_hash TEXT UNIQUE,
  created_by INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  downloaded_at TIMESTAMPTZ,
  removed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS data_exports_user ON data_exports(user_id, created_at DESC);
-- Hardening (Dec 1). Session tokens and one-time link tokens (reset, mfa, staffinv) are stored as their SHA-256 (hashed=true);
-- rows made before keep the raw token (hashed=false) and still work until auth.hashOld hashes them (shortly after boot, and in
-- every automations run). Email confirmation codes (kind verify) stay as they are.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS hashed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS hashed BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS tokens_expires ON tokens(expires_at);
CREATE INDEX IF NOT EXISTS error_log_at ON error_log(created_at);
CREATE INDEX IF NOT EXISTS webhook_log_at ON webhook_log(created_at);
CREATE INDEX IF NOT EXISTS outbox_at ON outbox(created_at);
-- Rate limits and decline caps that must survive a restart (server/guard.js): one fixed-window counter per key
CREATE TABLE IF NOT EXISTS rate_counts (k TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0, until TIMESTAMPTZ NOT NULL);
CREATE INDEX IF NOT EXISTS rate_counts_until ON rate_counts(until);
-- Email sends Resend could not take, retried by automations (mail.retryFailed): the message as posted, the retries made, the next try
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS retry JSONB;
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS retry_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS outbox_retry ON outbox(retry_at) WHERE retry_at IS NOT NULL;
-- Blog (server/blog.js, Dec 1). Articles for /blog, written in Back Office › Blog or imported with tools/blog/import.js.
-- body is markdown; it is turned into safe HTML when a page is served (raw HTML never reaches the page). category is one of the
-- names in kv 'blog.categories'. cover_url is an images.unsplash.com address only. read_min is worked out from the body on save.
-- published_at is set the first time a post is published and kept if it is taken down and published again.
CREATE TABLE IF NOT EXISTS blog_posts (
  id SERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  cover_url TEXT NOT NULL DEFAULT '',
  cover_credit TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT 'FundedSky Team',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  featured BOOLEAN NOT NULL DEFAULT false,
  seo_title TEXT NOT NULL DEFAULT '',
  seo_description TEXT NOT NULL DEFAULT '',
  read_min INTEGER NOT NULL DEFAULT 1,
  published_at TIMESTAMPTZ,
  created_by INTEGER,
  updated_by INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS blog_posts_pub ON blog_posts(status, published_at DESC);

-- Scheduled marketing email campaigns (server/campaigns.js; Back Office › Emails › Campaigns). send_at is a moment in time; staff
-- pick it in New York time. body: { headline, intro, offer: { title, text }, cta: { label, url }, fine }.
CREATE TABLE IF NOT EXISTS campaigns (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  preheader TEXT NOT NULL DEFAULT '',
  tpl TEXT NOT NULL DEFAULT 'standard',
  body JSONB NOT NULL DEFAULT '{}'::jsonb,
  send_at TIMESTAMPTZ,
  audience TEXT NOT NULL DEFAULT 'subscribers',
  promo TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'sending', 'sent', 'cancelled', 'failed', 'held')),
  hold_reason TEXT,
  note TEXT,
  last_error TEXT,
  stats JSONB NOT NULL DEFAULT '{}'::jsonb,
  claim TEXT,
  claim_at TIMESTAMPTZ,
  created_by INTEGER,
  updated_by INTEGER,
  scheduled_by INTEGER,
  cancelled_by INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  scheduled_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS campaigns_due ON campaigns(status, send_at);
-- One row per campaign and address (lowercased), written before the email is queued: nobody gets the same campaign twice
CREATE TABLE IF NOT EXISTS campaign_sends (
  campaign_id INTEGER NOT NULL,
  email TEXT NOT NULL,
  user_id INTEGER,
  outbox_id INTEGER,
  error TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, email)
);
-- Discord (server/discord.js): a trader's linked Discord account (OAuth2 identify + guilds.join; Discord's access token is used once
-- and never stored), whether payout and funding posts may name them, and the community roles last given to them by role sync
-- (keys of the role map: member, evaluation, funded), so the 15-minute check only calls Discord when something changed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_username TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_linked_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_share_wins BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_roles JSONB;
-- set when Discord says the linked account is not in the server: role sync skips them until they re-link, click I Agree to the
-- Rules, or the nightly check finds them back
ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_left_at TIMESTAMPTZ;
-- one FundedSky account per Discord account
CREATE UNIQUE INDEX IF NOT EXISTS users_discord_id ON users(discord_id) WHERE discord_id IS NOT NULL;

-- Discord bot phase 2 (server/discord.js and its plugins server/dc_*.js). Every table is written by one plugin; personal data in
-- them goes when a trader's data is deleted (discord.forget, each plugin's forget hook). Discord ids are TEXT (snowflakes).
-- Foreign keys to users never block a hard delete (demo purge): entries go with the user, every other link is set to NULL.
-- Giveaways (dc_giveaway): started by an admin; the prize is a free evaluation of $50K or less; at most 3 winners. The limits
-- across giveaways (2 live at once, 6 codes a month) are checked in code. The draw (crypto.randomInt) records the number of entries
-- and a SHA-256 of the entry list here and in the audit log; drawn once (auto_sent dc:gw:draw:<id>).
CREATE TABLE IF NOT EXISTS discord_giveaways (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  prize_kind TEXT NOT NULL DEFAULT 'free_eval' CHECK (prize_kind = 'free_eval'),
  prize_plan TEXT NOT NULL,
  prize_size INTEGER NOT NULL CHECK (prize_size > 0 AND prize_size <= 50000),
  winners INTEGER NOT NULL DEFAULT 1 CHECK (winners BETWEEN 1 AND 3),
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','live','drawn','cancelled')),
  channel_id TEXT,
  message_id TEXT,                               -- the post with the Enter button
  starts_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at TIMESTAMPTZ NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  drawn_at TIMESTAMPTZ,
  drawn_by INTEGER REFERENCES users(id) ON DELETE SET NULL,         -- NULL: drawn by the clock when it ended
  entry_count INTEGER,
  entries_sha256 TEXT,
  cancelled_at TIMESTAMPTZ,
  cancelled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  meta JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS discord_giveaways_status ON discord_giveaways(status, ends_at);
-- One entry per FundedSky account. place, coupon_code and dm_at are set for winners (coupon bound to the account, 30 days).
CREATE TABLE IF NOT EXISTS discord_giveaway_entries (
  giveaway_id INTEGER NOT NULL REFERENCES discord_giveaways(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  place INTEGER,
  coupon_code TEXT REFERENCES coupons(code) ON DELETE SET NULL,
  dm_at TIMESTAMPTZ,
  PRIMARY KEY (giveaway_id, user_id)
);
CREATE INDEX IF NOT EXISTS discord_giveaway_entries_user ON discord_giveaway_entries(user_id);
-- Tickets (discord.js writes the row when the thread opens; dc_live closes it and saves the transcript). transcript: up to 2,000
-- messages [{ id, at, author: { id, name, bot }, content, files: [file names] }] (attachments as names only). Kept 1 year after
-- closing (purge in dc_live), and deleted with the trader's personal data.
CREATE TABLE IF NOT EXISTS discord_tickets (
  thread_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  discord_id TEXT NOT NULL,                      -- who opened it
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,          -- their linked FundedSky account when it opened, if any
  name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ,
  closed_by TEXT,                                -- Discord id of whoever closed it
  transcript JSONB,
  msg_count INTEGER NOT NULL DEFAULT 0,
  truncated BOOLEAN NOT NULL DEFAULT FALSE       -- more than 2,000 messages: the first 2,000 were kept
);
CREATE INDEX IF NOT EXISTS discord_tickets_user ON discord_tickets(user_id);
CREATE INDEX IF NOT EXISTS discord_tickets_discord ON discord_tickets(discord_id);
CREATE INDEX IF NOT EXISTS discord_tickets_closed ON discord_tickets(closed_at) WHERE closed_at IS NOT NULL;
-- Scam protection flags for the Mod Log (dc_safety): impersonation of a staff name, a banned trader's Discord account, and so on.
-- dkey is discord.idKey(discord id), a keyed hash that survives a data deletion (discord_id and username are blanked then), so a
-- banned trader's Discord account can still be recognised. One flag per kind and account; a repeat updates seen_at.
CREATE TABLE IF NOT EXISTS discord_flags (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL,                            -- impersonation | banned_link
  dkey TEXT NOT NULL,
  discord_id TEXT,
  username TEXT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  detail JSONB NOT NULL DEFAULT '{}',            -- e.g. the staff name it looks like
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','dismissed','actioned')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  posted_at TIMESTAMPTZ,                         -- when it went to the Mod Log
  resolved_at TIMESTAMPTZ,
  resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS discord_flags_one ON discord_flags(kind, dkey);
CREATE INDEX IF NOT EXISTS discord_flags_open ON discord_flags(status, created_at);
-- Live sessions (dc_live): Discord scheduled events in the Live Trading Room Stage channel, created from the back office.
-- Reminders 24 hours and 15 minutes before are claimed with auto_sent keys that include starts_at, so a moved session is reminded again.
CREATE TABLE IF NOT EXISTS live_sessions (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  host TEXT NOT NULL DEFAULT '',
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ,
  channel_id TEXT,
  event_id TEXT,                                 -- Discord scheduled event id
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','live','done','cancelled')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at TIMESTAMPTZ,
  meta JSONB NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX IF NOT EXISTS live_sessions_event ON live_sessions(event_id) WHERE event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS live_sessions_starts ON live_sessions(status, starts_at);
-- Perps conversion (docs/plans/perps-conversion.md). Additive and idempotent; accounts sold before keep their stored values.
-- New accounts trade on FundedSky Trade. The default is changed only while it is still another one (no lock on every boot).
DO $$ BEGIN
  IF (SELECT column_default FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'accounts' AND column_name = 'platform') IS DISTINCT FROM '''FundedSky Trade''::text' THEN
    ALTER TABLE accounts ALTER COLUMN platform SET DEFAULT 'FundedSky Trade';
  END IF;
END $$;
-- A perps trading day (UTC) records the equity it opened and closed with: the daily loss line is measured from start_equity
-- (the higher of balance and equity at 00:00 UTC). NULL on futures days.
ALTER TABLE days ADD COLUMN IF NOT EXISTS start_equity NUMERIC(14,2);
ALTER TABLE days ADD COLUMN IF NOT EXISTS end_equity NUMERIC(14,2);
-- Perps payouts (server/trade/bridge.js): the account balance after the payout was taken out, the quote the request was made on
-- (with quote.day), and the evaluation fee refunded with it (Fee Back, paid on top of amount, never from the account).
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS balance_after NUMERIC(14,2);
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS quote JSONB;
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS fee_refund NUMERIC(12,2) NOT NULL DEFAULT 0;
-- Perps sizes are fractional (0.015 BTC): the CREATE TABLEs above make qty NUMERIC on a fresh install. An older database still
-- holding INTEGER qty on trades, trades_reset and trades_void is changed by server/migrate.js qtyNumeric(), outside this file's single
-- transaction, with a lock timeout (the change rewrites the table).
-- Two-step evaluations (docs/plans/two-step-plan.md): which phase an evaluation is (1, or 2 for a Phase 2 account opened when Phase 1
-- passed). Additive: a constant default adds no table rewrite, every existing row reads 1; skipped whole when the column exists.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS stage SMALLINT NOT NULL DEFAULT 1 CONSTRAINT accounts_stage_ck CHECK (stage IN (1, 2));
-- Packs launch lineup (server/packs_launch.js, Dec 2026). Additive columns, no defaults that rewrite a table.
-- user_cards.src: the pool a card was drawn from ('earned' or 'shop'; NULL on cards drawn before: read from the pack's source).
-- user_cards.origin: 'tradeup' for a card made by a trade-up; from_cards: the cards traded in for it; traded_to: on a card traded in,
-- the card it became (status 'traded'). A refund follows these links to take back what an order's cards turned into.
ALTER TABLE user_cards ADD COLUMN IF NOT EXISTS src TEXT;
ALTER TABLE user_cards ADD COLUMN IF NOT EXISTS origin TEXT;
ALTER TABLE user_cards ADD COLUMN IF NOT EXISTS from_cards INTEGER[];
ALTER TABLE user_cards ADD COLUMN IF NOT EXISTS traded_to INTEGER;
CREATE INDEX IF NOT EXISTS user_cards_month ON user_cards(card, created_at);
-- payouts.perks: what pack cards did to this payout ({ split: { card, extra }, priority: { card, hours } }); priority_due: the review
-- target of a Priority Payout card (a target shown to staff and the trader, never a hold override)
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS perks JSONB NOT NULL DEFAULT '{}';
ALTER TABLE payouts ADD COLUMN IF NOT EXISTS priority_due TIMESTAMPTZ;
