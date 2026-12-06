-- Rollback of migration 009 (DEVELOPMENT ONLY).
--
-- Removes exactly the objects 009 created, in reverse order, and nothing
-- else: migration 008 and tasks.ended_by_admin_id are not touched. Task rows
-- are never deleted — 009 only added a nullable link column to tasks, so the
-- rollback drops that column and the tasks stay as they were. The btree_gist
-- extension is left installed (009 cannot know whether it existed before).
--
-- GUARD: the script refuses to run while any ticket-related row exists,
-- because dropping the tables would destroy assignment and check-in history:
--
--   ERROR: rollback refused: N ticket-related row(s) exist ...
--
-- A human who has decided the data may be lost must confirm explicitly by
-- setting the custom option before running the file:
--
--   psql:   SET tickets.allow_data_loss = 'on';  \i 009_task_tickets_down.sql
--   helper: scripts/migrate-preflight.mjs --rollback --allow-data-loss
--
-- This rollback is never applied to production automatically.

BEGIN;

SET LOCAL search_path = public;

DO $$
DECLARE
  n bigint;
BEGIN
  SELECT
      (SELECT count(*) FROM task_tickets)
    + (SELECT count(*) FROM task_ticket_events)
    + (SELECT count(*) FROM task_ticket_counters)
    + (SELECT count(*) FROM staff_checkins)
    + (SELECT count(*) FROM staff_face_verifications)
    + (SELECT count(*) FROM tasks WHERE ticket_id IS NOT NULL)
    INTO n;
  IF n > 0 AND coalesce(current_setting('tickets.allow_data_loss', true), 'off') <> 'on' THEN
    RAISE EXCEPTION
      'rollback refused: % ticket-related row(s) exist. Re-run with tickets.allow_data_loss = on to confirm the loss.',
      n;
  END IF;
END $$;

DROP INDEX IF EXISTS idx_users_face_images;
DROP INDEX IF EXISTS idx_users_photo_path;
DROP INDEX IF EXISTS idx_audio_logs_audio_file_path;
DROP INDEX IF EXISTS idx_attachments_optimized_path;
DROP INDEX IF EXISTS idx_attachments_file_path;

DROP INDEX IF EXISTS uq_audio_logs_client_upload;
ALTER TABLE audio_logs DROP COLUMN IF EXISTS client_upload_id;
DROP INDEX IF EXISTS uq_attachments_client_upload;
ALTER TABLE attachments DROP COLUMN IF EXISTS client_upload_id;

DROP INDEX IF EXISTS uq_tasks_one_execution_per_ticket;
DROP INDEX IF EXISTS uq_tasks_one_active_per_labor;
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_ticket_number_required;
ALTER TABLE tasks DROP COLUMN IF EXISTS ticket_id;

DROP TABLE IF EXISTS staff_face_verifications;

DROP INDEX IF EXISTS uq_staff_checkins_one_open;
DROP TRIGGER IF EXISTS staff_checkins_guard ON staff_checkins;
DROP FUNCTION IF EXISTS staff_checkins_guard();
DROP TABLE IF EXISTS staff_checkins;

DROP TRIGGER IF EXISTS task_ticket_events_append_only ON task_ticket_events;
DROP FUNCTION IF EXISTS task_ticket_events_append_only();
DROP TABLE IF EXISTS task_ticket_events;

DROP TABLE IF EXISTS task_ticket_counters;

DROP TABLE IF EXISTS task_tickets;

COMMIT;
