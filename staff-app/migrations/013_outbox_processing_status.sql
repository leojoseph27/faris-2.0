-- Migration 013: outbox delivery tracking for Hobby-plan delivery model.
--
-- Deliveries are attempted IMMEDIATELY after the admin action commits
-- (Next.js after()) — no frequent cron exists on Hobby. Status tracking
-- gains 'processing' (an atomic claim that prevents two concurrent senders
-- from double-delivering) and 'delivered' is renamed 'sent'.
--
-- Rollback: reverse the constraint change; statuses map back cleanly.

BEGIN;
SET LOCAL search_path = public;

ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_status_check;
UPDATE notification_outbox SET status = 'sent' WHERE status = 'delivered';
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_status_check
  CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'expired'));

COMMIT;
