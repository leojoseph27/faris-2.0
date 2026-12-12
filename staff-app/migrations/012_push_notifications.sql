-- Migration 012: push notification infrastructure.
--
-- Three additive tables:
--
--   push_subscriptions   one row per device/browser subscription, bound to
--                        the staff account that created it. Endpoints are
--                        unique — a re-subscribe upserts, never duplicates.
--
--   staff_notifications  persistent in-app notification history, per staff
--                        member. Written in the SAME transaction as the
--                        admin action that caused it, so history is kept
--                        even when push delivery fails or the device is
--                        offline. dedupe_key gives idempotency for retried
--                        API requests.
--
--   notification_outbox  one delivery row per (notification, subscription).
--                        The authoritative sender inserts here and flushes
--                        after commit; the cron retries pending rows with
--                        backoff. 404/410 responses delete the dead
--                        subscription and mark the delivery expired.
--
-- Rollback: migrations/012_push_notifications_down.sql.

BEGIN;

SET LOCAL search_path = public;

-- ---------------------------------------------------------------------------
-- push_subscriptions
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint    TEXT NOT NULL,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  user_agent  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_push_subscriptions_endpoint
  ON push_subscriptions (endpoint);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user
  ON push_subscriptions (user_id);

-- ---------------------------------------------------------------------------
-- staff_notifications — persistent history (per staff member)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS staff_notifications (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  ticket_id   INTEGER REFERENCES task_tickets(id) ON DELETE SET NULL,
  dedupe_key  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at     TIMESTAMPTZ
);
-- Idempotency: one notification per dedupe key (per member). Retried admin
-- API requests (same request_id) therefore cannot create duplicates.
CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_notifications_dedupe
  ON staff_notifications (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_staff_notifications_user_recent
  ON staff_notifications (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- notification_outbox — reliable Web Push delivery
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notification_outbox (
  id               SERIAL PRIMARY KEY,
  notification_id  INTEGER NOT NULL REFERENCES staff_notifications(id) ON DELETE CASCADE,
  subscription_id  INTEGER NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
  payload          JSONB NOT NULL,
  status           TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'delivered', 'failed', 'expired')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error       TEXT,
  delivered_at     TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (notification_id, subscription_id)
);
CREATE INDEX IF NOT EXISTS idx_notification_outbox_pending
  ON notification_outbox (next_attempt_at)
  WHERE status = 'pending';

COMMIT;
