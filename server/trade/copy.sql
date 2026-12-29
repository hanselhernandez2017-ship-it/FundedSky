-- SkyX copy trading (owner, Dec 29 2026; plan /tmp/team/copytrade/plan.md): one of a trader's own accounts leads, chosen accounts of the
-- same trader follow. Loaded by server/migrate.js copySchema() after the trade and engine schemas. Additive and idempotent: safe on
-- every boot. Groups and members are written only by server/trade/copygroups.js; actions and results by the fan-out (copyfan.js),
-- except a switch-off's stop job, queued by copygroups.js setOn in the switch-off's own transaction.
--
-- Locks: the first run creates tables whose foreign keys point at trade_accounts, which takes a SHARE ROW EXCLUSIVE lock on it (the
-- engine writes it all day). The whole file runs under lock_timeout 2 s (set_config local to this one implicit transaction), so a busy
-- trade_accounts gives up with 55P03 instead of queueing orders behind it; migrate.js tries again, then fails the boot so the old
-- instance keeps serving. Once applied, CREATE TABLE IF NOT EXISTS returns before it looks at a foreign key, and each index is made in
-- a DO block that checks the catalog first, so a boot takes no lock on any table.
SELECT set_config('lock_timeout', '2s', true);

-- A copy group: one leader account and its followers, all the same trader's (user_id) and all on one engine ('fs' our engine, 'pte' the
-- external engine; trade_accounts.engine). status: active (copies), paused (copies nothing; paused_reason says why: the leader cannot
-- trade, or the trader paused it), ended (for good; ended_at and ended_reason). A leader has at most one group that has not ended.
CREATE TABLE IF NOT EXISTS copy_groups (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  engine TEXT NOT NULL CHECK (engine IN ('fs', 'pte')),
  leader_acct BIGINT NOT NULL REFERENCES trade_accounts(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'ended')),
  paused_reason TEXT,
  ended_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  CONSTRAINT copy_groups_ended_ck CHECK ((status = 'ended') = (ended_at IS NOT NULL)),
  CONSTRAINT copy_groups_paused_ck CHECK (status <> 'paused' OR paused_reason IS NOT NULL)
);

-- Membership, one row per account per stay in a group (left_at set when it leaves or the group ends; joining again is a new row).
-- The leader has a row too (role 'leader', always on, scale 1), so ONE unique index (copy_members_live) keeps every account in at most
-- one live group in either role: an account that follows cannot lead another group, and a leader cannot follow, so chains (A copies B
-- copies C) are impossible. is_on: the follower copies (false: switched off by the trader, staff or the system, off_reason says why).
-- scale = follower start balance / leader start balance, rounded to 4 decimals and fixed when it joins (a 100K following a 50K is 2).
CREATE TABLE IF NOT EXISTS copy_members (
  id BIGSERIAL PRIMARY KEY,
  group_id BIGINT NOT NULL REFERENCES copy_groups(id) ON DELETE CASCADE,
  acct_id BIGINT NOT NULL REFERENCES trade_accounts(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('leader', 'follower')),
  is_on BOOLEAN NOT NULL DEFAULT true,
  scale NUMERIC(12, 4) NOT NULL CHECK (scale > 0),
  off_reason TEXT,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  left_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- the trader's choice when it left (remove, or the group ended; owner, Dec 29 2026): false "Keep Copied Positions Open" (default),
  -- true "Close Copied Positions At Market" (only positions opened by copying). The fan-out closes them and sets close_done_at.
  close_copied BOOLEAN NOT NULL DEFAULT false,
  close_done_at TIMESTAMPTZ,
  CONSTRAINT copy_members_leader_ck CHECK (role = 'follower' OR (is_on AND scale = 1)),
  CONSTRAINT copy_members_off_ck CHECK (is_on OR off_reason IS NOT NULL)
);

-- The fan-out's outbox: one row per leader action that is copied (task 2, copyfan.js). Written as 'intent' before the leader's engine
-- call, 'ready' with the leader's answer (payload: what was asked, the leader's position before / after, what filled), 'done' once
-- every follower has a result. leader_cid: the browser's cid of the leader's request (a retried request is the same action);
-- leader_order_id: the leader's order (text: our engine's ids are numbers, the external engine's are its own), so a later modify or
-- cancel finds the follower orders copied from it through copy_results.
CREATE TABLE IF NOT EXISTS copy_actions (
  id BIGSERIAL PRIMARY KEY,
  group_id BIGINT NOT NULL REFERENCES copy_groups(id) ON DELETE CASCADE,
  leader_acct BIGINT NOT NULL REFERENCES trade_accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('order', 'modify', 'cancel', 'cancel_all', 'close', 'tpsl', 'leverage')),
  market TEXT,
  leader_cid TEXT,
  leader_order_id TEXT,
  payload JSONB NOT NULL DEFAULT '{}',
  state TEXT NOT NULL DEFAULT 'intent' CHECK (state IN ('intent', 'ready', 'done')),
  tries INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ready_at TIMESTAMPTZ,
  done_at TIMESTAMPTZ
);

-- What one follower did with one action. status: done (copied in full: filled, or the cancel / change / TP-SL applied), partial (part
-- filled or part sized), resting (a copied limit or stop order placed and waiting, nothing filled yet), skipped (refused: reason in the
-- trader's words, "Not enough margin", "Below minimum size"...), noop (nothing to do, e.g. Close on a follower with no copied
-- position), failed (our error or the engine not answering; reason says what).
-- follower_cid ('cp_' + 30 hex, copyfan.js) and follower_order_id link the follower's order to the leader's (modify, cancel, Cancel All
-- of copied orders only, and the risk scan's copy exemption). group_id is the action's, kept here for per-group counts.
CREATE TABLE IF NOT EXISTS copy_results (
  id BIGSERIAL PRIMARY KEY,
  action_id BIGINT NOT NULL REFERENCES copy_actions(id) ON DELETE CASCADE,
  group_id BIGINT NOT NULL REFERENCES copy_groups(id) ON DELETE CASCADE,
  follower_acct BIGINT NOT NULL REFERENCES trade_accounts(id) ON DELETE CASCADE,
  status TEXT NOT NULL CONSTRAINT copy_results_status_ck CHECK (status IN ('done', 'partial', 'resting', 'skipped', 'noop', 'failed')),
  code TEXT,
  reason TEXT,
  follower_cid TEXT,
  follower_order_id TEXT,
  size NUMERIC,
  filled NUMERIC,
  avg_px NUMERIC,
  latency_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT copy_results_one UNIQUE (action_id, follower_acct)
);

-- close_copied / close_done_at came after the first copy.sql (a database that already made copy_members gets them here). Checked in the
-- catalog first, so once they exist a boot takes no lock; NOT NULL DEFAULT false is a catalog-only change (no table rewrite).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'copy_members' AND column_name = 'close_copied') THEN
    ALTER TABLE copy_members ADD COLUMN close_copied BOOLEAN NOT NULL DEFAULT false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'copy_members' AND column_name = 'close_done_at') THEN
    ALTER TABLE copy_members ADD COLUMN close_done_at TIMESTAMPTZ;
  END IF;
END $$;

-- who switched a follower off (copy_members.off_by: 'trader' | 'staff' | 'system') and who paused a group (copy_groups.paused_by): what
-- FundedSky Support switched off or paused only staff switch back on or resume (copygroups.js setOn / resume). Added once.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'copy_members' AND column_name = 'off_by') THEN
    ALTER TABLE copy_members ADD COLUMN off_by TEXT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'copy_groups' AND column_name = 'paused_by') THEN
    ALTER TABLE copy_groups ADD COLUMN paused_by TEXT;
  END IF;
END $$;
-- copy_members.cancel_done_at: the fan-out ran a leaving follower's stop (its copied pending orders were cancelled), whatever the
-- positions choice, so the sweeper re-queues a 'keep' stop lost in a crash too (copygroups.js pendingCancels). Added once; the
-- members that left before it are marked done then (their stop ran with the code of that time), so none is replayed long after.
-- off_by also takes 'staff_cleared' (staff cleared the staff lock, copygroups.js staffClear); a staff stop sets 'staff' on every member.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'copy_members' AND column_name = 'cancel_done_at') THEN
    ALTER TABLE copy_members ADD COLUMN cancel_done_at TIMESTAMPTZ;
    UPDATE copy_members SET cancel_done_at = COALESCE(close_done_at, left_at) WHERE left_at IS NOT NULL;
  END IF;
END $$;
-- copy_actions.kind 'stop': the job that runs when a follower leaves or the group stops (cancel its copied pending orders; with
-- 'close', close its copied positions; leader_cid 'stop-<member>'). It was a 'close' row before; those rows are renamed once, in the
-- same block, so a stop still waiting keeps its unique (leader_acct, kind, leader_cid) and is never queued twice.
-- copy_groups.ended_by: who stopped the group ('trader' | 'staff' | 'system'; NULL for groups stopped before it was kept).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'copy_actions_kind_ck') THEN
    ALTER TABLE copy_actions DROP CONSTRAINT IF EXISTS copy_actions_kind_check;
    ALTER TABLE copy_actions ADD CONSTRAINT copy_actions_kind_ck CHECK (kind IN ('order', 'modify', 'cancel', 'cancel_all', 'close', 'tpsl', 'leverage', 'stop'));
    UPDATE copy_actions SET kind = 'stop' WHERE kind = 'close' AND leader_cid LIKE 'stop-%';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'copy_groups' AND column_name = 'ended_by') THEN
    ALTER TABLE copy_groups ADD COLUMN ended_by TEXT;
  END IF;
END $$;
-- copy_results.code (task 2): the result's stable code for the trader's label (wording.md section 8, web/trade2/src/copy/reasons.js):
-- filled, partial, resting, done (copied); margin, too_small, position_limit, open_interest, risk_settings, rule, market_not_offered,
-- close_only, market_paused, payout, inactive, close_part, noop, failed; and late, paused, liquidity, skipped (the UI's fallback
-- label "Skipped"). reason is the sentence. Added once for older tables.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'copy_results' AND column_name = 'code') THEN
    ALTER TABLE copy_results ADD COLUMN code TEXT;
  END IF;
END $$;
-- copy_results.status gained 'resting' with the fan-out (task 2). A table made by the first copy.sql has the old unnamed CHECK
-- (copy_results_status_check): it is replaced once by the named one. Looked up by name in the catalog only (no lock once applied).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'copy_results_status_ck') THEN
    ALTER TABLE copy_results DROP CONSTRAINT IF EXISTS copy_results_status_check;
    ALTER TABLE copy_results ADD CONSTRAINT copy_results_status_ck CHECK (status IN ('done', 'partial', 'resting', 'skipped', 'noop', 'failed'));
  END IF;
END $$;

-- Indexes, each made only when the catalog does not have it yet (no lock on a boot once applied)
DO $$
DECLARE ix TEXT[];
BEGIN
  FOREACH ix SLICE 1 IN ARRAY ARRAY[
    -- one group that has not ended per leader; a trader's groups newest first
    ARRAY['copy_groups_leader_live', 'CREATE UNIQUE INDEX copy_groups_leader_live ON copy_groups(leader_acct) WHERE status <> ''ended'''],
    ARRAY['copy_groups_user', 'CREATE INDEX copy_groups_user ON copy_groups(user_id, id DESC)'],
    ARRAY['copy_groups_open', 'CREATE INDEX copy_groups_open ON copy_groups(id) WHERE status <> ''ended'''],
    -- every account in at most one live group, in either role (no chains); one live leader row per group
    ARRAY['copy_members_live', 'CREATE UNIQUE INDEX copy_members_live ON copy_members(acct_id) WHERE left_at IS NULL'],
    ARRAY['copy_members_one_leader', 'CREATE UNIQUE INDEX copy_members_one_leader ON copy_members(group_id) WHERE role = ''leader'' AND left_at IS NULL'],
    ARRAY['copy_members_group', 'CREATE INDEX copy_members_group ON copy_members(group_id, id)'],
    -- an account's stays over time (the risk scan asks "were these two in the same group at that time")
    -- close requests the fan-out has not done yet (also after a restart)
    ARRAY['copy_members_close', 'CREATE INDEX copy_members_close ON copy_members(id) WHERE close_copied AND close_done_at IS NULL'],
    ARRAY['copy_members_cancel', 'CREATE INDEX copy_members_cancel ON copy_members(id) WHERE role = ''follower'' AND left_at IS NOT NULL AND NOT close_copied AND cancel_done_at IS NULL'],
    ARRAY['copy_members_acct', 'CREATE INDEX copy_members_acct ON copy_members(acct_id, joined_at DESC)'],
    -- the worker's queue per group in outbox order, a group's activity newest first, a retried leader request, a leader order's copies
    ARRAY['copy_actions_todo', 'CREATE INDEX copy_actions_todo ON copy_actions(group_id, id) WHERE state <> ''done'''],
    ARRAY['copy_actions_group', 'CREATE INDEX copy_actions_group ON copy_actions(group_id, id DESC)'],
    ARRAY['copy_actions_cid', 'CREATE UNIQUE INDEX copy_actions_cid ON copy_actions(leader_acct, kind, leader_cid) WHERE leader_cid IS NOT NULL'],
    ARRAY['copy_actions_order', 'CREATE INDEX copy_actions_order ON copy_actions(leader_acct, leader_order_id) WHERE leader_order_id IS NOT NULL'],
    ARRAY['copy_actions_time', 'CREATE INDEX copy_actions_time ON copy_actions(created_at)'],
    -- a follower's copied orders (modify, cancel, Cancel All), its results over time (risk exemption), a group's results over time
    ARRAY['copy_results_order', 'CREATE INDEX copy_results_order ON copy_results(follower_acct, follower_order_id) WHERE follower_order_id IS NOT NULL'],
    ARRAY['copy_results_cid', 'CREATE INDEX copy_results_cid ON copy_results(follower_acct, follower_cid) WHERE follower_cid IS NOT NULL'],
    ARRAY['copy_results_acct', 'CREATE INDEX copy_results_acct ON copy_results(follower_acct, created_at DESC)'],
    ARRAY['copy_results_group', 'CREATE INDEX copy_results_group ON copy_results(group_id, created_at DESC)']
  ] LOOP
    IF to_regclass(ix[1]) IS NULL THEN EXECUTE ix[2]; END IF;
  END LOOP;
END $$;

-- Copied fills (task 2; Risk reads it, task 3): every fill on a follower that came from an order the fan-out placed, with the action, group
-- and leader it copied. Our engine's fills find their order through order_id (trade_orders.cid); engine (PTE) fills carry the order's
-- clientOrderId in trade_fills.cid (server/pte/ingest.js). A copied order's cid is 'cp_' + 30 hex; its TP / SL legs add '~tp' / '~sl'
-- (our engine) or ':tp' / ':sl' (the external engine); a flip whose new side was refused retries its closing part as '<cid>-c', and the
-- closes made when copying stops are '<cid>-' + 10 hex of the market (one per market). copy_results.follower_cid holds the base: the cid up to the
-- first '-', '~' or ':' (the 30 hex never contain one). Fills of orders the trader placed by hand never match. Made once (checked in the catalog), so a boot takes no lock.
DO $$
BEGIN
  IF to_regclass('copy_fills') IS NULL THEN
    CREATE VIEW copy_fills AS
      SELECT f.id AS fill_id, f.acct_id, f.market, f.side, f.sz, f.px, f.kind AS fill_kind, f.created_at,
        r.id AS result_id, r.action_id, r.group_id, ca.leader_acct, ca.kind AS action_kind
      FROM trade_fills f
      LEFT JOIN trade_orders o ON o.id = f.order_id
      JOIN copy_results r ON r.follower_acct = f.acct_id AND r.follower_cid = regexp_replace(COALESCE(o.cid, f.cid), '[~:-].*$', '')
      JOIN copy_actions ca ON ca.id = r.action_id
      WHERE COALESCE(o.cid, f.cid) LIKE 'cp\_%';
  END IF;
END $$;
