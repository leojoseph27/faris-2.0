-- Ensure the public schema exists (some fresh Neon databases lack it).
CREATE SCHEMA IF NOT EXISTS public;
GRANT ALL ON SCHEMA public TO current_user;

-- Migration 005: task number.
-- The staff app asks for a task number (entered by the staff member,
-- never generated) after face verification and start-location capture,
-- and before the task starts / the timer begins. Stored on the task so
-- admin reports can show it.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS task_number TEXT;
