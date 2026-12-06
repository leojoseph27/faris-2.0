CREATE SCHEMA IF NOT EXISTS public;

-- Soft staff removal (Admin → Settings → Staff Management → Remove).
--
-- users rows are never hard-deleted: tasks.labor_id cascades on delete, so
-- deleting a member would wipe every report they ever produced. Removing a
-- member instead stamps removed_at and clears their face embeddings — they
-- leave the staff list, can no longer pass face verification, and their
-- task history stays available to Admin reports.
ALTER TABLE users ADD COLUMN IF NOT EXISTS removed_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_users_removed ON users(removed_at);
