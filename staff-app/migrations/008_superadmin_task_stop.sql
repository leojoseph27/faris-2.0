-- Ensure the public schema exists (some fresh Neon databases lack it).
CREATE SCHEMA IF NOT EXISTS public;
GRANT ALL ON SCHEMA public TO current_user;

-- Migration 008: Superadmin task stop.
-- The Superadmin can end a staff member's running task from its report
-- (POST /api/admin/tasks/[id]/stop). The task keeps the usual 'completed'
-- status and gets its end_time at the moment of the stop, so every
-- duration, statistic and report treats it like any other finished task.
--
-- This column records that the task was ended remotely, and by whom. It
-- stays NULL when the staff member ended the task from the device, which
-- is the only other way a task ever ends. The staff member's device can
-- no longer record under the task afterwards: its own end request, and
-- any further photo/video/audio upload, are refused once the task has
-- ended, so the stop can never be overwritten.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS ended_by_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
