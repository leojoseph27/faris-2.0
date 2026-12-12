-- Migration 012 rollback: drop the push notification tables.
-- Only additive objects are removed; no app data outside them is touched.

BEGIN;
SET LOCAL search_path = public;

DROP TABLE IF EXISTS notification_outbox;
DROP TABLE IF EXISTS staff_notifications;
DROP TABLE IF EXISTS push_subscriptions;

COMMIT;
