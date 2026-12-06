-- Ensure the public schema exists (some fresh Neon databases lack it).
CREATE SCHEMA IF NOT EXISTS public;
GRANT ALL ON SCHEMA public TO current_user;

-- Migration 009: daily task tickets, staff check-ins and face-verification
-- tokens.
--
-- Additive only: every statement is idempotent and the whole file runs in a
-- single transaction, so a failure anywhere leaves the database exactly as it
-- was. No existing row is changed. tasks.ended_by_admin_id (migration 008) is
-- not touched.
--
--   task_tickets               one assigned task per staff member and time slot
--   task_ticket_counters       per member + Kuwait day: the highest number ever
--                              issued (only increases, so a number is never
--                              reused after a reassignment or reschedule)
--   task_ticket_events         append-only assignment history
--   staff_checkins             check-in history (append-only apart from the
--                              one-time sign-out fields)
--   staff_face_verifications   single-use, purpose-bound face-verification tokens
--   tasks.ticket_id            links an execution to its ticket (NULL for
--                              every task that predates tickets; never backfilled)
--
-- OVERLAP PROTECTION IS A DATABASE CONSTRAINT. task_tickets_no_overlap is a
-- GiST exclusion constraint over (staff_id, scheduled range) and needs the
-- btree_gist extension. If the extension cannot be installed the migration
-- stops below and nothing is applied — there is deliberately no
-- application-only substitute. The constraint's range is EMPTY for every
-- status other than scheduled / in_progress / delayed / overdue, so cancelled
-- and completed tickets keep their history and number but never block a new
-- assignment. The constraint is enforced on INSERT and UPDATE alike: turning a
-- cancelled ticket back into an active one is checked like a new ticket.
--
-- Rollback: migrations/009_task_tickets_down.sql (guarded; see that file).

BEGIN;

SET LOCAL search_path = public;

-- F4: required for the exclusion constraint (scalar equality under GiST).
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------------------
-- task_tickets
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS task_tickets (
  id                       SERIAL PRIMARY KEY,
  staff_id                 INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  department_id            INTEGER NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  seq                      INTEGER NOT NULL CHECK (seq > 0),
  description              TEXT NOT NULL CHECK (btrim(description) <> ''),
  scheduled_start          TIMESTAMPTZ NOT NULL,
  scheduled_end            TIMESTAMPTZ NOT NULL,
  -- The Kuwait calendar day of the assignment, derived in the database from
  -- the stored instant so no server or browser timezone can shift it.
  scheduled_date           DATE GENERATED ALWAYS AS
                             ((scheduled_start AT TIME ZONE 'Asia/Kuwait')::date) STORED,
  -- The schedule as first assigned; never changed by a reschedule.
  original_scheduled_start TIMESTAMPTZ NOT NULL,
  original_scheduled_end   TIMESTAMPTZ NOT NULL,
  status                   TEXT NOT NULL DEFAULT 'scheduled'
                             CHECK (status IN ('scheduled', 'in_progress', 'completed',
                                               'delayed', 'overdue', 'cancelled')),
  revision                 INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  -- Idempotency key of the creating request (one ticket per key).
  request_id               TEXT NOT NULL UNIQUE,
  created_by               INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by               INTEGER REFERENCES users(id) ON DELETE SET NULL,
  cancelled_by             INTEGER REFERENCES users(id) ON DELETE SET NULL,
  cancellation_reason      TEXT,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT task_tickets_end_after_start CHECK (scheduled_end > scheduled_start),
  -- No cross-midnight assignments: both ends fall on the same Kuwait day.
  CONSTRAINT task_tickets_same_kuwait_day CHECK (
    (scheduled_start AT TIME ZONE 'Asia/Kuwait')::date
      = (scheduled_end AT TIME ZONE 'Asia/Kuwait')::date
  ),
  -- One active assignment per member per moment (half-open intervals, so
  -- back-to-back tasks are allowed).
  CONSTRAINT task_tickets_no_overlap EXCLUDE USING gist (
    staff_id WITH =,
    (tstzrange(
      scheduled_start,
      CASE
        WHEN status IN ('scheduled', 'in_progress', 'delayed', 'overdue') THEN scheduled_end
        ELSE scheduled_start
      END,
      '[)'
    )) WITH &&
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_task_tickets_staff_day_seq
  ON task_tickets (staff_id, scheduled_date, seq);
CREATE INDEX IF NOT EXISTS idx_task_tickets_day
  ON task_tickets (scheduled_date, staff_id, scheduled_start);
CREATE INDEX IF NOT EXISTS idx_task_tickets_staff_open
  ON task_tickets (staff_id, scheduled_start)
  WHERE status IN ('scheduled', 'in_progress', 'delayed', 'overdue');
CREATE INDEX IF NOT EXISTS idx_task_tickets_department_status
  ON task_tickets (department_id, status);

-- ---------------------------------------------------------------------------
-- task_ticket_counters — numbering that can only move forward
-- ---------------------------------------------------------------------------
-- next number for (member, day) = last_seq + 1. The counter is never
-- decremented: when a ticket leaves a schedule its old number is not handed
-- out again. Seeded from existing rows on first use (see lib/tickets.ts).
CREATE TABLE IF NOT EXISTS task_ticket_counters (
  staff_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  scheduled_date  DATE NOT NULL,
  last_seq        INTEGER NOT NULL CHECK (last_seq > 0),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_id, scheduled_date)
);

-- ---------------------------------------------------------------------------
-- task_ticket_events — append-only assignment history
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS task_ticket_events (
  id          SERIAL PRIMARY KEY,
  ticket_id   INTEGER NOT NULL REFERENCES task_tickets(id) ON DELETE RESTRICT,
  event_type  TEXT NOT NULL CHECK (event_type IN (
                'created', 'edited_description', 'edited_time', 'reassigned',
                'rescheduled', 'cancelled', 'started', 'completed',
                'delayed', 'overdue', 'delay_cleared')),
  actor_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_role  TEXT,
  previous    JSONB NOT NULL DEFAULT '{}'::jsonb,
  next        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_task_ticket_events_ticket
  ON task_ticket_events (ticket_id, id);

-- History is never edited or deleted.
CREATE OR REPLACE FUNCTION task_ticket_events_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'task_ticket_events is append-only: % is not allowed', TG_OP;
END $$;
DROP TRIGGER IF EXISTS task_ticket_events_append_only ON task_ticket_events;
CREATE TRIGGER task_ticket_events_append_only
  BEFORE UPDATE OR DELETE ON task_ticket_events
  FOR EACH ROW EXECUTE FUNCTION task_ticket_events_append_only();

-- ---------------------------------------------------------------------------
-- staff_checkins — check-in history
-- ---------------------------------------------------------------------------
-- A row is written once at check-in. The only later write is the one-time
-- sign-out (signed_out_at + signout_reason). location is the check-in fix and
-- is never copied to or from tasks.start_location.
CREATE TABLE IF NOT EXISTS staff_checkins (
  id                 SERIAL PRIMARY KEY,
  user_id            INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  checked_in_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  location           JSONB NOT NULL,
  session_expires_at TIMESTAMPTZ NOT NULL,
  signed_out_at      TIMESTAMPTZ,
  signout_reason     TEXT CHECK (signout_reason IN (
                       'signout', 'account_switch', 'session_expired',
                       'reauthenticated', 'account_removed', 'department_archived')),
  CONSTRAINT staff_checkins_signout_pair CHECK (
    (signed_out_at IS NULL) = (signout_reason IS NULL)),
  CONSTRAINT staff_checkins_expiry_after_checkin CHECK (session_expires_at > checked_in_at)
);
-- One open check-in per member: a new check-in always closes the previous
-- one first (reason reauthenticated / account_switch), so "checked in" has
-- exactly one meaning in the Admin view.
CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_checkins_one_open
  ON staff_checkins (user_id) WHERE signed_out_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_staff_checkins_user_time
  ON staff_checkins (user_id, checked_in_at DESC);

-- History is immutable: rows are never deleted, the check-in facts never
-- change, and the sign-out can be written exactly once.
CREATE OR REPLACE FUNCTION staff_checkins_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'staff_checkins rows are never deleted';
  END IF;
  IF (NEW.id, NEW.user_id, NEW.checked_in_at, NEW.location, NEW.session_expires_at)
       IS DISTINCT FROM
     (OLD.id, OLD.user_id, OLD.checked_in_at, OLD.location, OLD.session_expires_at) THEN
    RAISE EXCEPTION 'staff_checkins history is immutable';
  END IF;
  IF OLD.signed_out_at IS NOT NULL
     AND (NEW.signed_out_at, NEW.signout_reason)
           IS DISTINCT FROM (OLD.signed_out_at, OLD.signout_reason) THEN
    RAISE EXCEPTION 'staff_checkins sign-out can be written once';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS staff_checkins_guard ON staff_checkins;
CREATE TRIGGER staff_checkins_guard
  BEFORE UPDATE OR DELETE ON staff_checkins
  FOR EACH ROW EXECUTE FUNCTION staff_checkins_guard();

-- ---------------------------------------------------------------------------
-- staff_face_verifications — single-use, purpose-bound tokens
-- ---------------------------------------------------------------------------
-- Only the SHA-256 hash of a token is stored. A token is bound to one member
-- and one operation (check_in or task_start), expires after 10 minutes, and is
-- consumed atomically on first use (used_at).
CREATE TABLE IF NOT EXISTS staff_face_verifications (
  id          SERIAL PRIMARY KEY,
  token_hash  TEXT NOT NULL UNIQUE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  purpose     TEXT NOT NULL CHECK (purpose IN ('check_in', 'task_start')),
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_staff_face_verifications_user
  ON staff_face_verifications (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- tasks — link an execution to its ticket
-- ---------------------------------------------------------------------------
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS
  ticket_id INTEGER REFERENCES task_tickets(id) ON DELETE RESTRICT;

ALTER TABLE tasks
  DROP CONSTRAINT IF EXISTS tasks_ticket_number_required;
ALTER TABLE tasks
  ADD CONSTRAINT tasks_ticket_number_required
  CHECK (ticket_id IS NULL OR (task_number IS NOT NULL AND btrim(task_number) <> ''));

-- One active execution per member at the database level.
CREATE UNIQUE INDEX IF NOT EXISTS uq_tasks_one_active_per_labor
  ON tasks (labor_id) WHERE status = 'active';

-- A ticket is executed at most once (a retry or re-authentication after a
-- lost response can never create a second task for it).
CREATE UNIQUE INDEX IF NOT EXISTS uq_tasks_one_execution_per_ticket
  ON tasks (ticket_id) WHERE ticket_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Idempotent media uploads (a retried upload after a lost response must not
-- create a second row)
-- ---------------------------------------------------------------------------
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS client_upload_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_attachments_client_upload
  ON attachments (task_id, client_upload_id) WHERE client_upload_id IS NOT NULL;
ALTER TABLE audio_logs ADD COLUMN IF NOT EXISTS client_upload_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_audio_logs_client_upload
  ON audio_logs (task_id, client_upload_id) WHERE client_upload_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Lookups used to authorise access to a stored file
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_attachments_file_path ON attachments (file_path);
CREATE INDEX IF NOT EXISTS idx_attachments_optimized_path ON attachments (optimized_path);
CREATE INDEX IF NOT EXISTS idx_audio_logs_audio_file_path ON audio_logs (audio_file_path);
CREATE INDEX IF NOT EXISTS idx_users_photo_path ON users (photo_path);
CREATE INDEX IF NOT EXISTS idx_users_face_images ON users USING gin (face_images);

COMMIT;
