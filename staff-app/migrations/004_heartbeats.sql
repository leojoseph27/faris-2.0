-- Ensure the public schema exists (some fresh Neon databases lack it).
CREATE SCHEMA IF NOT EXISTS public;
GRANT ALL ON SCHEMA public TO current_user;

-- Migration 004: device connectivity heartbeats.
-- Staff phones POST /api/tasks/[id]/heartbeat every 30 seconds while a
-- task is active. If nothing arrives for OFFLINE_THRESHOLD_SECS (120s)
-- the device is considered offline: the server records a permanent
-- went_offline event when the heartbeat expires and a came_online event
-- when the next heartbeat arrives. The task timer itself is untouched —
-- it keeps accruing from start_time regardless of connectivity.
--
-- Connectivity interruptions are informational: they record that the
-- device lost its internet connection, not that the staff member
-- stopped working.

-- Last heartbeat received from the device for this task. NULL until the
-- first heartbeat arrives — a task with no heartbeat yet is never
-- considered offline.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMPTZ;

-- Permanent connectivity log. An offline period is one went_offline row
-- followed (later) by one came_online row. duration_secs is measured
-- from offline_since to the reconnect heartbeat, never from when the
-- dashboard happened to detect the interruption. If the task ends while
-- the device is still offline the went_offline row is preserved
-- unclosed — task completion never synthesises a came_online event, and
-- heartbeats arriving after completion are rejected outright.
CREATE TABLE IF NOT EXISTS task_connectivity_events (
  id            SERIAL PRIMARY KEY,
  task_id       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  event         TEXT NOT NULL CHECK (event IN ('went_offline', 'came_online')),
  offline_since TIMESTAMPTZ,   -- went_offline: when the last heartbeat expired
  duration_secs INTEGER,       -- came_online: offline_since → reconnect heartbeat
  detected_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_connectivity_task ON task_connectivity_events(task_id);
