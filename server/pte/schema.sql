-- Paper Trading Engine (PTE): the external engine new prop accounts can live on (plan: /tmp/team/pte/plan.md, sections 1 and 3).
-- Loaded by server/migrate.js after server/trade/schema.sql, as its own multi-statement query (Postgres runs it as one transaction).
-- Additive and idempotent: safe on every boot. Default engine 'fs', so every existing and new account behaves exactly as before
-- until server/pte/switch.js (kv pte.mode) starts opening accounts on PTE.
--
-- Locks: trade_accounts, trade_fills and accounts are written all day (orders, fills, purchases). Each change to them sits in a DO
-- block that checks the catalog first, so once applied a boot takes no lock on them at all (a bare ADD COLUMN IF NOT EXISTS takes
-- ACCESS EXCLUSIVE before it finds the column). The first time, lock_timeout makes it give up after 5 s instead of queueing every
-- write behind it while the old instance is still serving during a deploy; migrate.js then retries, and fails the boot if it
-- still cannot get the lock (Railway keeps the old instance serving). ADD COLUMN with a constant default changes no rows (PG 11+).
SET LOCAL lock_timeout = '5s';

-- trade_accounts: which engine the account lives on, and the PTE side of it.
--   engine      'fs' (server/trade/engine.js) | 'pte'. engine.js locked() refuses anything that is not 'fs'.
--   ext_id      the PTE accountId (server/pte/ids.js: 'fs-<accounts.id>'); NULL on 'fs' accounts.
--   ext_seq     the last PTE journal sequence applied by server/pte/ingest.js (the cursor), written in the same transaction as the
--               rows it produced.
--   ext_status  the last PTE status seen (ACTIVE | PAYOUT_REVIEW | PASSED | FAILED | CLOSED), for reconciliation and Back Office.
--   ext_cfg     the AccountConfig sent at creation (server/pte/config.js); PTE configs are immutable, so this is the record.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'trade_accounts' AND column_name = 'engine') THEN
    ALTER TABLE trade_accounts ADD COLUMN engine TEXT NOT NULL DEFAULT 'fs';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'trade_accounts' AND column_name = 'ext_id') THEN
    ALTER TABLE trade_accounts ADD COLUMN ext_id TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'trade_accounts' AND column_name = 'ext_seq') THEN
    ALTER TABLE trade_accounts ADD COLUMN ext_seq BIGINT NOT NULL DEFAULT 0;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'trade_accounts' AND column_name = 'ext_status') THEN
    ALTER TABLE trade_accounts ADD COLUMN ext_status TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'trade_accounts' AND column_name = 'ext_cfg') THEN
    ALTER TABLE trade_accounts ADD COLUMN ext_cfg JSONB;
  END IF;
  -- NOT VALID: checks every new or changed row without scanning the table (every existing row is 'fs' through the default)
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'trade_accounts_engine_ck' AND conrelid = 'trade_accounts'::regclass) THEN
    ALTER TABLE trade_accounts ADD CONSTRAINT trade_accounts_engine_ck CHECK (engine IN ('fs', 'pte')) NOT VALID;
  END IF;
  -- a PTE accountId belongs to one trade account; the ingester and the webhook find the row by it
  IF to_regclass('trade_accounts_ext_one') IS NULL THEN
    CREATE UNIQUE INDEX trade_accounts_ext_one ON trade_accounts(ext_id) WHERE ext_id IS NOT NULL;
  END IF;
  -- the PTE accounts (ingester follow list, reconciliation, provisioning) without reading every account
  IF to_regclass('trade_accounts_pte') IS NULL THEN
    CREATE INDEX trade_accounts_pte ON trade_accounts(id) WHERE engine <> 'fs';
  END IF;
END $$;

-- accounts: the engine a FundedSky account's journey is on (NULL: not decided, read as 'fs'). Phase 2 and funded accounts copy it
-- from the account they come from, so one journey stays on one engine.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'accounts' AND column_name = 'engine') THEN
    ALTER TABLE accounts ADD COLUMN engine TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'accounts_engine_ck' AND conrelid = 'accounts'::regclass) THEN
    ALTER TABLE accounts ADD CONSTRAINT accounts_engine_ck CHECK (engine IS NULL OR engine IN ('fs', 'pte')) NOT VALID;
  END IF;
END $$;

-- trade_fills: the PTE journal sequence of a mirrored FILLED / LIQUIDATED event (NULL for our engine's fills). Unique per account,
-- so an event applied twice (a replay after a reconnect, the webhook and the socket both) can never add a second fill row.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'trade_fills' AND column_name = 'ext_seq') THEN
    ALTER TABLE trade_fills ADD COLUMN ext_seq BIGINT;
  END IF;
  IF to_regclass('trade_fills_ext_one') IS NULL THEN
    CREATE UNIQUE INDEX trade_fills_ext_one ON trade_fills(acct_id, ext_seq) WHERE ext_seq IS NOT NULL;
  END IF;
END $$;

-- Webhook inbox (server/pte/hook.js). One row per delivered event, keyed by the signed body's eventId: a repeated delivery is a
-- duplicate (answered 200, nothing added). Journal events (sequence >= 1) are applied only by the ingester, in sequence; the inbox
-- row is the fast trigger and the backup. Sequence-0 events (platform TRADING_MODE_SET, RISK_FLAG, DAILY_REPORT, PING) are handled
-- from here directly. body is the verified JSON; the signature header is not stored.
CREATE TABLE IF NOT EXISTS pte_inbox (
  id BIGSERIAL PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  type TEXT,                                        -- columns as written by server/pte/hook.js (merged): a missing field is '' or NULL
  account_id TEXT,                                  -- PTE accountId; '' or NULL for platform events
  seq BIGINT,                                       -- journal sequence; 0 = outside the account journal, NULL = not readable
  body JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_at TIMESTAMPTZ,                              -- handled (applied, or already covered by the ingester's cursor)
  tries INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX IF NOT EXISTS pte_inbox_open ON pte_inbox(received_at) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS pte_inbox_acct ON pte_inbox(account_id, seq) WHERE account_id IS NOT NULL AND account_id <> '';

-- Provisioning queue (server/pte/provision.js). Written in the purchase transaction with the trade_accounts row (engine 'pte',
-- status 'provisioning'), sent after commit: no network call inside a transaction. body is the full CreateAccountRequest, sent
-- byte for byte the same on every retry so the engine replays (200) instead of refusing (409).
CREATE TABLE IF NOT EXISTS pte_provision (
  id BIGSERIAL PRIMARY KEY,
  acct_id BIGINT NOT NULL UNIQUE REFERENCES trade_accounts(id) ON DELETE CASCADE,
  ext_id TEXT NOT NULL UNIQUE,
  body JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'pending', 'done', 'failed')),  -- pending: 202, waiting for ACCOUNT_CREATED
  tries INTEGER NOT NULL DEFAULT 0,
  next_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  command_id TEXT,                                  -- from a 202
  last_error TEXT,                                  -- plain sentence with the engine's code; never a token or header
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pte_provision_due ON pte_provision(next_at) WHERE status IN ('queued', 'pending');
-- Read-back after the account is open (status 'done'): provision.js reads GET /v1/accounts/{id} and compares the engine's record
-- with body (alert only, never changes the account; owner Q2). A row stays due until verify is set, so a crash between the
-- activation and the read-back only delays it. pte_provision is written by provision.js alone (not a hot table).
--   verify          NULL: not read back yet | 'ok' | 'mismatch' (differs, or the engine holds a rule we did not send) | 'unread'
--                   (gave up after the retries; the nightly reconciliation still compares the config)
--   held            the engine's record at the read-back: { traderId, initialBalance, phase, config, readAt } (dashboard, Back Office)
--   verify_diff     { diffs: [{ field, sent, held }], extra: [{ field, held }], omitted: [field] }
ALTER TABLE pte_provision ADD COLUMN IF NOT EXISTS verify TEXT CHECK (verify IN ('ok', 'mismatch', 'unread'));
ALTER TABLE pte_provision ADD COLUMN IF NOT EXISTS verify_tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pte_provision ADD COLUMN IF NOT EXISTS verify_next_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE pte_provision ADD COLUMN IF NOT EXISTS verify_error TEXT;
ALTER TABLE pte_provision ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
ALTER TABLE pte_provision ADD COLUMN IF NOT EXISTS held JSONB;
ALTER TABLE pte_provision ADD COLUMN IF NOT EXISTS verify_diff JSONB;
CREATE INDEX IF NOT EXISTS pte_provision_verify_due ON pte_provision(verify_next_at) WHERE status = 'done' AND verify IS NULL;

-- Payouts sent to PTE (server/pte/payouts.js): one row per FundedSky payout on a PTE account. ext_payout_id 'fs-pay-<payouts.id>';
-- body is the exact request, so a retry repeats the same id and body (replayed: true) and never makes a second payout.
-- Eligibility and the money stay ours (payquote, ledger, Rise); this only tracks the engine's side (balance deduction, review).
CREATE TABLE IF NOT EXISTS pte_payouts (
  id BIGSERIAL PRIMARY KEY,
  payout_id INTEGER NOT NULL UNIQUE REFERENCES payouts(id),                -- like payouts -> accounts/users: a money record blocks deletes
  ext_payout_id TEXT NOT NULL UNIQUE,
  acct_id BIGINT NOT NULL REFERENCES trade_accounts(id),
  ext_acct TEXT NOT NULL,
  amount NUMERIC NOT NULL CHECK (amount > 0),       -- gross, as sent (profitShareRate "1")
  body JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'review', 'approved', 'rejected', 'failed')),
  reviewer_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT,
  ext_seq BIGINT,                                   -- journal sequence of PAYOUT_APPROVED / PAYOUT_REJECTED
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS pte_payouts_acct ON pte_payouts(acct_id, id DESC);
CREATE INDEX IF NOT EXISTS pte_payouts_open ON pte_payouts(updated_at) WHERE status IN ('sending', 'review');

-- Risk flags raised by PTE (GET /v1/risk/flags, RISK_FLAG events): shown in Back Office as 'Engine' alerts, never acted on alone.
-- Our riskscan stays the primary review.
CREATE TABLE IF NOT EXISTS pte_flags (
  id BIGSERIAL PRIMARY KEY,
  flag_id TEXT NOT NULL UNIQUE,
  ext_acct TEXT,
  acct_id BIGINT REFERENCES trade_accounts(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT '',
  data JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed', 'confirmed')),
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pte_flags_open ON pte_flags(created_at DESC) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS pte_flags_acct ON pte_flags(acct_id) WHERE acct_id IS NOT NULL;

-- Account controls our own code sends to PTE (server/pte/control.js): close, pause (CLOSE_ONLY) and unpause (OPEN) after a refund,
-- chargeback, dispute, ban or data deletion, inactivity, Phase 2 blocked, a pack reversal or the Users › Tools buttons. One row per
-- key (a repeat changes nothing). A failed send stays queued and is retried until the account reaches the state (never dropped);
-- reason is the trader-facing wording (the engine only gets a neutral one), never a staff member's typed reason.
CREATE TABLE IF NOT EXISTS pte_controls (
  id BIGSERIAL PRIMARY KEY,
  acct_id BIGINT NOT NULL REFERENCES trade_accounts(id) ON DELETE CASCADE,
  op TEXT NOT NULL CHECK (op IN ('close', 'pause', 'unpause')),
  key TEXT NOT NULL UNIQUE,
  reason TEXT NOT NULL,
  actor INTEGER,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'done', 'failed')),
  tries INTEGER NOT NULL DEFAULT 0,
  defers INTEGER NOT NULL DEFAULT 0,                -- waits while the engine account is not open yet (or a payout lock holds an unpause)
  sent_at TIMESTAMPTZ,                              -- the engine took it, or answered uncertainly (it may have acted)
  next_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE pte_controls ADD COLUMN IF NOT EXISTS defers INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pte_controls ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS pte_controls_due ON pte_controls(next_at) WHERE status = 'queued';

-- Staff rule changes on engine accounts (server/pte/rulesedit.js, Back Office › Trading Engine › Account Controls › Change Rules).
-- One row per previewed command: body is exactly what POST /v1/accounts/{id}/rules gets (requestId fs-rules-<id>, the engine's
-- neutral reason), so Apply and every retry after an uncertain answer send the same id and body (the engine replays, never twice).
-- reason is the staff member's own words (ours only; never sent). The RULES_* journal events move status on (rulesedit.onEvent).
--   status  previewed (the engine would accept it) | refused (the preview said no) | expired (not applied in time) | sending |
--           uncertain (sent, no clear answer: Apply again repeats it) | scheduled (next UTC day) | applied | rejected | cancelled
CREATE TABLE IF NOT EXISTS pte_rule_edits (
  id BIGSERIAL PRIMARY KEY,
  acct_id BIGINT NOT NULL REFERENCES trade_accounts(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL UNIQUE,
  op TEXT NOT NULL CHECK (op IN ('change', 'cancel', 'pause', 'resume', 'halt', 'unhalt')),
  body JSONB NOT NULL,
  before JSONB,                                     -- the engine's currentConfig when previewed
  changes JSONB NOT NULL DEFAULT '[]'::jsonb,       -- [{ n, from, to }] in staff words (audit, Back Office)
  reason TEXT NOT NULL,
  staff_id INTEGER,
  preview JSONB,                                    -- provision.previewRules answer
  status TEXT NOT NULL CHECK (status IN ('previewed', 'refused', 'expired', 'sending', 'uncertain', 'scheduled', 'applied', 'rejected', 'cancelled')),
  result JSONB,                                     -- { code, detail, automatic, seq, commandId }
  rules_version INTEGER,
  effective_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ,
  decided_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pte_rule_edits_acct ON pte_rule_edits(acct_id, id DESC);
-- the reason category staff picked (server/pte/rulesedit.js GROUNDS: legal, error, abuse; null for cancel, resume, reopen); the
-- trader's notice names it. reason stays the staff note (audit only)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'pte_rule_edits' AND column_name = 'category') THEN
    ALTER TABLE pte_rule_edits ADD COLUMN category TEXT CHECK (category IN ('legal', 'error', 'abuse'));
  END IF;
END $$;
