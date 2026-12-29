-- FundedSky Trade (trade.fundedsky.com): simulated perpetuals. Loaded by server/migrate.js after schema.sql.
-- Additive and idempotent: safe on every boot. Reads and changes no existing table (users is only referenced).
-- Money and sizes are NUMERIC (read as JS numbers by server/db.js). Every change to an account runs in one transaction that
-- first locks its trade_accounts row (engine.js), so two orders at once can never spend the same margin.

-- One row per trading account. kind 'practice' (one per user, $50,000 simulated, resettable), or a prop account: 'eval', 'funded'
-- or 'comp', with fs_account (accounts.id of the FundedSky account it trades, at most one trade account each) and rules (the
-- snapshot from rules.snapshotForTrade: start, target, daily loss, max loss, leverage table...); engine.js asks policy.js before
-- every order and after every fill.
CREATE TABLE IF NOT EXISTS trade_accounts (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'practice',            -- practice | eval | funded | comp
  fs_account TEXT,                                  -- accounts.id this trades; null for practice
  status TEXT NOT NULL DEFAULT 'active',            -- active | liquidated | closed | breached | passed | paused (no CHECK: kept open for new states)
  start_balance NUMERIC NOT NULL,
  balance NUMERIC NOT NULL,                         -- cash: start + realized P&L - fees + funding
  lev JSONB NOT NULL DEFAULT '{}',                  -- leverage chosen per market { "BTC-PERP": 10 }
  rules JSONB NOT NULL DEFAULT '{}',                -- prop rules snapshot (rules.snapshotForTrade); {} for practice
  epoch INTEGER NOT NULL DEFAULT 1,                 -- +1 on every reset; orders, fills and funding keep the epoch they belong to
  resets INTEGER NOT NULL DEFAULT 0,
  liquidated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS trade_accounts_practice_one ON trade_accounts(user_id) WHERE kind = 'practice';
CREATE INDEX IF NOT EXISTS trade_accounts_user ON trade_accounts(user_id);
-- Prop accounts (perps conversion). day_start_equity: the higher of balance and equity at the start of the UTC day (day_start_at),
-- the base of the daily loss line. high_water: the highest equity seen. hedge_route: reserved for copying to Hyperliquid (paused).
-- breached_at / passed_at / paused_at / closed_at (+ closed_reason) record the status changes; staff changes are in audit.
ALTER TABLE trade_accounts ADD COLUMN IF NOT EXISTS day_start_equity NUMERIC;
ALTER TABLE trade_accounts ADD COLUMN IF NOT EXISTS day_start_at TIMESTAMPTZ;
ALTER TABLE trade_accounts ADD COLUMN IF NOT EXISTS high_water NUMERIC;
ALTER TABLE trade_accounts ADD COLUMN IF NOT EXISTS hedge_route TEXT;
ALTER TABLE trade_accounts ADD COLUMN IF NOT EXISTS breached_at TIMESTAMPTZ;
ALTER TABLE trade_accounts ADD COLUMN IF NOT EXISTS passed_at TIMESTAMPTZ;
ALTER TABLE trade_accounts ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ;
ALTER TABLE trade_accounts ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
ALTER TABLE trade_accounts ADD COLUMN IF NOT EXISTS closed_reason TEXT;
-- Payout lock (owner, Dec 22 2026): the code of the payout on this account that is still open (requested, approved or failed, which
-- includes a Rise send that is claimed or unknown), or NULL. While set, the account can only cancel orders and reduce or close
-- positions (engine.js gateIn, api.js gate). Written only by bridge.payLockSync inside the payout's own transaction (core.payRun),
-- and resynced from the payouts table at boot and nightly (bridge.payLockSweep).
ALTER TABLE trade_accounts ADD COLUMN IF NOT EXISTS pay_lock TEXT;
-- One trade account per FundedSky account: a repeated purchase webhook can never open a second one
CREATE UNIQUE INDEX IF NOT EXISTS trade_accounts_fs_one ON trade_accounts(fs_account) WHERE fs_account IS NOT NULL;

-- Orders. cid is the browser's own id for the order: the same cid twice on one account is the same order (a double click, a
-- retried request), never a second one. type: market | limit | tp | sl. TP and SL are reduce-only triggers on the mark price;
-- ones placed with an entry order wait (status 'waiting') until that order fills and close the whole position (sz null).
CREATE TABLE IF NOT EXISTS trade_orders (
  id BIGSERIAL PRIMARY KEY,
  acct_id BIGINT NOT NULL REFERENCES trade_accounts(id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL DEFAULT 1,
  cid TEXT NOT NULL,
  market TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  type TEXT NOT NULL CHECK (type IN ('market', 'limit', 'tp', 'sl')),
  px NUMERIC,                                       -- limit price
  trigger_px NUMERIC,                               -- tp / sl
  trigger_dir TEXT CHECK (trigger_dir IN ('above', 'below')),
  sz NUMERIC,                                       -- null: the whole position (tp / sl)
  filled_sz NUMERIC NOT NULL DEFAULT 0,
  avg_px NUMERIC,
  lev INTEGER,
  reduce_only BOOLEAN NOT NULL DEFAULT FALSE,
  parent_id BIGINT REFERENCES trade_orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'open',              -- open | waiting | filled | cancelled | rejected
  reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (acct_id, cid)
);
-- Trailing stop (engine.js header "trailing stop"): a stop loss row (type 'sl') whose trigger_px the engine moves. trail_by 'px' (trail_val is
-- a price distance) or 'pct' (trail_val is a percent of the mark); trail_act: optional activation price (the trigger stays at its starting
-- level until the mark reaches it); trail_base: the price the starting trigger was measured from (the mark when set on a position, the first
-- fill's price for an entry order's leg; NULL while that leg waits for its entry); trail_ext: the best mark since it started trailing
-- (highest for a long, lowest for a short; NULL before activation). NULL trail_by: an ordinary order.
-- Take profit levels ("brackets", engine.js header "tp levels"): up to 3 sized take profit legs of one entry order. leg_no 1-3 (TP1 nearest),
-- leg_pct the share of the entry (percent; the last level takes the rest), sz re-sized from the entry's filled size on each of its fills.
-- on_fill (TP1 only): what its first fill does to the position's stop loss: { be: true } break-even, { trail: { by, value } } trailing, or both.
-- Chase (engine.js header "chase"): a limit order (type 'limit') that rests at the best bid (buy) / best ask (sell) and is moved to the new best
-- as the book runs away from it. chase: { max (percent from its first price), ttl (seconds), from (first price), until (ms epoch), n (moves) }.
-- NULL: an ordinary order.
-- trade_orders is written all day: each column is added in a DO block that checks the catalog first, so once applied a boot takes no lock
-- on it (a bare ADD COLUMN IF NOT EXISTS takes ACCESS EXCLUSIVE before it finds the column). The first time, lock_timeout gives up after
-- 5 s instead of queueing every order behind it (55P03; migrate.js tradeSchema() tries the whole file again, then fails the boot so the
-- old instance keeps serving), and is put back to what it was for the rest of this file. Nullable columns change no rows; the CHECK is
-- NOT VALID (no scan under the lock; every existing row is NULL).
DO $$
DECLARE c TEXT; was TEXT := current_setting('lock_timeout');
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  FOREACH c IN ARRAY ARRAY['trail_by TEXT', 'trail_val NUMERIC', 'trail_act NUMERIC', 'trail_base NUMERIC', 'trail_ext NUMERIC', 'leg_no SMALLINT', 'leg_pct NUMERIC', 'on_fill JSONB', 'chase JSONB'] LOOP
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'trade_orders' AND column_name = split_part(c, ' ', 1)) THEN
      EXECUTE 'ALTER TABLE trade_orders ADD COLUMN ' || c;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'trade_orders_trail_by_ck' AND conrelid = 'trade_orders'::regclass) THEN
    ALTER TABLE trade_orders ADD CONSTRAINT trade_orders_trail_by_ck CHECK (trail_by IS NULL OR trail_by IN ('px', 'pct')) NOT VALID;
  END IF;
  PERFORM set_config('lock_timeout', was, true);
END $$;
CREATE INDEX IF NOT EXISTS trade_orders_open ON trade_orders(market) WHERE status IN ('open', 'waiting');
CREATE INDEX IF NOT EXISTS trade_orders_acct ON trade_orders(acct_id, id DESC);

-- Every fill: the audit trail of executions. Rows are added, never changed (the trigger below refuses an UPDATE).
-- book_px is the best price on our book snapshot when it filled; slip_bps how far the average was from it.
CREATE TABLE IF NOT EXISTS trade_fills (
  id BIGSERIAL PRIMARY KEY,
  acct_id BIGINT NOT NULL REFERENCES trade_accounts(id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL DEFAULT 1,
  order_id BIGINT REFERENCES trade_orders(id) ON DELETE CASCADE,  -- orders are only ever deleted with their account
  market TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  px NUMERIC NOT NULL,
  sz NUMERIC NOT NULL CHECK (sz > 0),
  fee NUMERIC NOT NULL DEFAULT 0,
  liquidity TEXT NOT NULL DEFAULT 'taker',          -- taker | maker
  kind TEXT NOT NULL DEFAULT 'trade',               -- trade | tp | sl | liquidation | close
  realized NUMERIC NOT NULL DEFAULT 0,
  mark_px NUMERIC,
  book_px NUMERIC,
  slip_bps NUMERIC,
  balance_after NUMERIC,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trade_fills_acct ON trade_fills(acct_id, id DESC);
-- The position before the fill (signed size: > 0 long, < 0 short, 0 flat; entry price, NULL when flat) and the leverage
-- (a reducing, closing or flipping fill: the closed position's; otherwise the one it opened or added at). Written by engine fill();
-- rows from before these columns have NULLs (history then derives Open / Close from realized and sends no entry, size closed or leverage).
ALTER TABLE trade_fills ADD COLUMN IF NOT EXISTS pos_before NUMERIC;
ALTER TABLE trade_fills ADD COLUMN IF NOT EXISTS entry_before NUMERIC;
ALTER TABLE trade_fills ADD COLUMN IF NOT EXISTS lev INTEGER;
-- cid: the engine's clientOrderId of the order behind a fill on an engine (PTE) account (server/pte/ingest.js; those fills have no
-- order_id, their orders live on the engine). Our own fills leave it NULL (their order is order_id). Copy Trading tags copied fills
-- through it: a cid starting 'cp_' was placed by the fan-out (server/trade/copyfan.js; view copy_fills in copy.sql). Added in a DO
-- block that checks the catalog first (trade_fills is written all day: no lock once applied), under lock_timeout 5 s the first time.
DO $$
DECLARE was TEXT := current_setting('lock_timeout');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'trade_fills' AND column_name = 'cid') THEN
    PERFORM set_config('lock_timeout', '5s', true);
    ALTER TABLE trade_fills ADD COLUMN cid TEXT;
    PERFORM set_config('lock_timeout', was, true);
  END IF;
END $$;
-- By time: the risk scan reads the last 7 days of fills, and the payout evidence looks for other accounts' fills seconds apart
CREATE INDEX IF NOT EXISTS trade_fills_time ON trade_fills(created_at);
CREATE OR REPLACE FUNCTION trade_fills_no_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'trade_fills rows cannot be changed'; END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trade_fills_ro' AND tgrelid = 'trade_fills'::regclass) THEN
    CREATE TRIGGER trade_fills_ro BEFORE UPDATE ON trade_fills FOR EACH ROW EXECUTE FUNCTION trade_fills_no_update();
  END IF;
END $$;

-- Open positions, net per market (sz > 0 long, < 0 short). A position that goes flat is deleted; its history is in trade_fills.
-- Cross margin (v1): every position draws on the whole account equity; margin = |sz| x mark / lev.
CREATE TABLE IF NOT EXISTS trade_positions (
  acct_id BIGINT NOT NULL REFERENCES trade_accounts(id) ON DELETE CASCADE,
  market TEXT NOT NULL,
  sz NUMERIC NOT NULL,
  entry_px NUMERIC NOT NULL,
  lev INTEGER NOT NULL,
  realized NUMERIC NOT NULL DEFAULT 0,
  funding NUMERIC NOT NULL DEFAULT 0,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (acct_id, market)
);
CREATE INDEX IF NOT EXISTS trade_positions_market ON trade_positions(market);

-- Hourly funding, once per account, market and hour (the unique key makes a rerun of the same hour do nothing)
CREATE TABLE IF NOT EXISTS trade_funding (
  id BIGSERIAL PRIMARY KEY,
  acct_id BIGINT NOT NULL REFERENCES trade_accounts(id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL DEFAULT 1,
  market TEXT NOT NULL,
  hour TIMESTAMPTZ NOT NULL,
  rate NUMERIC NOT NULL,
  oracle_px NUMERIC NOT NULL,
  sz NUMERIC NOT NULL,
  amount NUMERIC NOT NULL,                          -- added to the balance (negative: paid)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (acct_id, market, hour)
);
CREATE INDEX IF NOT EXISTS trade_funding_acct ON trade_funding(acct_id, id DESC);

-- One row per prop account and UTC day (the trading day of perps accounts; weekends included). start_equity is the day's
-- starting equity (the daily loss base), end_equity the equity at the roll; realized, fees and funding are that day's totals
-- (fees as a positive cost, funding as added to the balance), trades the fills and volume their notional. Payout quotes
-- (trade/payquote.js) read profitable days and the best day from here.
CREATE TABLE IF NOT EXISTS trade_days (
  acct_id BIGINT NOT NULL REFERENCES trade_accounts(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  start_equity NUMERIC NOT NULL,
  end_equity NUMERIC,
  realized NUMERIC NOT NULL DEFAULT 0,
  fees NUMERIC NOT NULL DEFAULT 0,
  funding NUMERIC NOT NULL DEFAULT 0,
  trades INTEGER NOT NULL DEFAULT 0,
  volume NUMERIC NOT NULL DEFAULT 0,
  PRIMARY KEY (acct_id, day)
);

-- Outbox of prop account events, written in the same transaction as the change (engine.js) and delivered once by the bridge's
-- worker (emails, bell, Discord, mirror into accounts/days). key makes each event unique (a retried check never writes it twice);
-- tries / last_error / done_at track delivery. Kinds: opened, day_closed, breached, passed, adjusted, paused, unpaused,
-- reinstated, closed, rules_changed (each also has an audit row).
CREATE TABLE IF NOT EXISTS trade_events (
  id BIGSERIAL PRIMARY KEY,
  acct_id BIGINT NOT NULL REFERENCES trade_accounts(id) ON DELETE CASCADE,
  fs_account TEXT,
  kind TEXT NOT NULL,
  key TEXT,
  data JSONB NOT NULL DEFAULT '{}',
  tries INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  done_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS trade_events_key ON trade_events(key) WHERE key IS NOT NULL;
CREATE INDEX IF NOT EXISTS trade_events_todo ON trade_events(id) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS trade_events_acct ON trade_events(acct_id, id DESC);

-- Personal risk controls (server/trade/personal.js; docs/company/personal-risk.md): one row per trade account, made when the trader
-- first uses Risk Settings. Settings in force (loss_limit, profit_lock in dollars; max_trades), a loosening waiting for the next
-- 00:00 UTC (pending { lossLimit|profitLock|maxTrades: value or null to remove }, pending_at), the UTC day the row is on (day; the
-- day's hits, staff releases and a close still owed end with it), Practice's day start balance (day_base for epoch base_epoch), a
-- control's lock until 00:00 UTC (lock_until, lock_why loss | profit | trades), Lock Me Out (out_until, out_close: also close
-- positions), flat (positions still to close after a hit: halted market or thin book), hit { loss|profit|trades: details },
-- released { control: true } (staff release for a platform error, until 00:00 UTC). A personal hit never changes the account's status.
-- Max Trades Per Day counts today's fills per account (personal.js countTrades)
CREATE TABLE IF NOT EXISTS trade_personal (
  acct_id BIGINT PRIMARY KEY REFERENCES trade_accounts(id) ON DELETE CASCADE,
  loss_limit NUMERIC,
  profit_lock NUMERIC,
  max_trades INTEGER,
  pending JSONB NOT NULL DEFAULT '{}',
  pending_at TIMESTAMPTZ,
  day DATE,
  day_base NUMERIC,
  base_epoch INTEGER,
  lock_until TIMESTAMPTZ,
  lock_why TEXT,
  out_until TIMESTAMPTZ,
  out_close BOOLEAN NOT NULL DEFAULT false,
  flat BOOLEAN NOT NULL DEFAULT false,
  hit JSONB,
  released JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
