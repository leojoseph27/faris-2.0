-- Ensure the public schema exists (some fresh Neon databases lack it).
CREATE SCHEMA IF NOT EXISTS public;
GRANT ALL ON SCHEMA public TO current_user;

-- BLK Users — labor activity monitoring system
-- Local PostgreSQL schema. Run against the `thirdeye` database.

CREATE TABLE IF NOT EXISTS users (
  id             SERIAL PRIMARY KEY,
  name           TEXT NOT NULL,
  role           TEXT NOT NULL DEFAULT 'labor' CHECK (role IN ('labor', 'manager')),
  face_embedding JSONB,
  photo_path     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tasks (
  id             SERIAL PRIMARY KEY,
  labor_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
  start_location JSONB NOT NULL,            -- { "lat": number, "lng": number }
  end_location   JSONB,                     -- { "lat": number, "lng": number }
  start_time     TIMESTAMPTZ NOT NULL DEFAULT now(),
  end_time       TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS attachments (
  id        SERIAL PRIMARY KEY,
  task_id   INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,                  -- relative path under /public/uploads
  file_type TEXT NOT NULL,                  -- photo | video
  timestamp TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audio_logs (
  id                  SERIAL PRIMARY KEY,
  task_id             INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  audio_file_path     TEXT NOT NULL,
  raw_transcript      TEXT NOT NULL DEFAULT '',
  english_translation TEXT NOT NULL DEFAULT '',
  arabic_translation  TEXT NOT NULL DEFAULT '',
  timestamp           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tasks_labor ON tasks(labor_id);
CREATE INDEX IF NOT EXISTS idx_attachments_task ON attachments(task_id);
CREATE INDEX IF NOT EXISTS idx_audio_logs_task ON audio_logs(task_id);

-- Consolidated AI-generated report per task (English + Arabic versions).
CREATE TABLE IF NOT EXISTS ai_reports (
  id         SERIAL PRIMARY KEY,
  task_id    INTEGER NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
  report_en  JSONB NOT NULL,
  report_ar  JSONB NOT NULL,
  status     TEXT NOT NULL DEFAULT 'completed',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Migration 002: multi-image face registration + media durations.
ALTER TABLE users ADD COLUMN IF NOT EXISTS face_images JSONB;
ALTER TABLE users ADD COLUMN IF NOT EXISTS face_embeddings JSONB;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS duration_secs INTEGER;
ALTER TABLE audio_logs ADD COLUMN IF NOT EXISTS duration_secs INTEGER;

-- Cache for Nominatim reverse-geocoding results (negative results too).
CREATE TABLE IF NOT EXISTS geocode_cache (
  cache_key TEXT PRIMARY KEY,
  address   TEXT,
  resolved_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Migration 003: admin authentication & RBAC.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users
  ADD CONSTRAINT users_role_check CHECK (role IN ('labor', 'manager', 'admin'));
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS email TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS password_hash TEXT,
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

-- Duplicate-name protection: staff names are unique case-insensitively
-- (trimmed). Partial to role 'labor' so Admin accounts are unaffected,
-- and applied to ALL labor rows — removed staff keep their row, so a
-- removed member's name stays reserved for their historical reports.
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_name_ci_labor
  ON users (lower(btrim(name)))
  WHERE role = 'labor';

-- Lossless WebP derivative of the photo original (gallery display only).
-- NULL when optimisation produced no meaningful reduction or the format
-- is not optimisable (e.g. HEIC). The original file_path is canonical
-- and is what reports/admin exports use.
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS optimized_path TEXT;

-- Per-recording Gemini audio-processing results. One row per audio_log;
-- UNIQUE(audio_log_id) prevents duplicate processing jobs. Stages are
-- resumable: existing transcriptions/translations are never recomputed.
CREATE TABLE IF NOT EXISTS audio_processing (
  id                 SERIAL PRIMARY KEY,
  audio_log_id       INTEGER NOT NULL UNIQUE REFERENCES audio_logs(id) ON DELETE CASCADE,
  task_id            INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  status             TEXT NOT NULL DEFAULT 'pending',
  stage              TEXT,
  original_transcript TEXT,
  detected_language  TEXT,
  language_confidence NUMERIC,
  multi_language     BOOLEAN,
  transcript_en      TEXT,
  transcript_ar      TEXT,
  report_en          JSONB,
  report_ar          JSONB,
  mock               BOOLEAN NOT NULL DEFAULT FALSE,
  error              TEXT,
  model_transcribe   TEXT,
  model_text         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audio_processing_task ON audio_processing(task_id);

-- Per-recording Gemini audio-processing results. One row per audio_log;
-- UNIQUE(audio_log_id) prevents duplicate processing jobs. Stages are
-- resumable: existing transcriptions/translations are never recomputed.
CREATE TABLE IF NOT EXISTS audio_processing (
  id                 SERIAL PRIMARY KEY,
  audio_log_id       INTEGER NOT NULL UNIQUE REFERENCES audio_logs(id) ON DELETE CASCADE,
  task_id            INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  status             TEXT NOT NULL DEFAULT 'pending',
  stage              TEXT,
  original_transcript TEXT,
  detected_language  TEXT,
  language_confidence NUMERIC,
  multi_language     BOOLEAN,
  transcript_en      TEXT,
  transcript_ar      TEXT,
  report_en          JSONB,
  report_ar          JSONB,
  mock               BOOLEAN NOT NULL DEFAULT FALSE,
  error              TEXT,
  model_transcribe   TEXT,
  model_text         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audio_processing_task ON audio_processing(task_id);

-- Admin session invalidation: bumped on every password change; JWTs
-- carrying an older version are rejected by the admin API routes.
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_token_version INTEGER NOT NULL DEFAULT 0;

-- Which STT engine produced the transcript: cloudflare-whisper or gemini.
ALTER TABLE audio_processing ADD COLUMN IF NOT EXISTS stt_provider TEXT;

-- Migration 004: device connectivity heartbeats. Staff phones heartbeat
-- every 30s while a task is active; after 120s of silence the device is
-- offline. went_offline is recorded on expiry detection, came_online on
-- the reconnect heartbeat (duration measured offline_since → reconnect).
-- Informational only — the task timer is independent of connectivity.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS task_connectivity_events (
  id            SERIAL PRIMARY KEY,
  task_id       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  event         TEXT NOT NULL CHECK (event IN ('went_offline', 'came_online')),
  offline_since TIMESTAMPTZ,
  duration_secs INTEGER,
  detected_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_connectivity_task ON task_connectivity_events(task_id);

-- Soft staff removal (Admin → Settings → Staff Management → Remove).
-- Members are stamped removed_at and their face is cleared; rows are never
-- deleted because tasks.labor_id cascades on delete (see 005_staff_removal.sql).
ALTER TABLE users ADD COLUMN IF NOT EXISTS removed_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_users_removed ON users(removed_at);

-- Migration 007: departments, Superadmin role, audit log.
-- Mirrors migrations/007_departments_superadmin.sql (idempotent, additive).
-- departments is soft-archived (status), never hard-deleted; FKs are RESTRICT
-- so a department with members or tasks can never be dropped. tasks.department_id
-- is stamped at task start so reports stay with the department they were made in.

-- Adds the organisation hierarchy on top of the existing single-Admin model:
--   - departments            one row per department (soft-archived, never deleted)
--   - users.department_id    Admin and Staff membership (NULL for the Superadmin)
--   - users.is_active        Admin accounts can be deactivated by the Superadmin
--   - tasks.department_id    the department a task was started under; stamped
--                            at start so a report stays with the department it
--                            was produced in even if the member is moved later
--   - role 'superadmin'      organisation-wide management role
--   - audit_logs             Superadmin administrative actions (no secrets)
--
-- Everything here is additive and idempotent — the file can be re-run safely.
-- Existing rows are backfilled: one initial department is created and every
-- existing Admin/Staff account is placed in it; existing tasks are stamped
-- with their member's department. No row is deleted or rewritten.
--
-- FK actions are RESTRICT: a department that still has members or tasks can
-- never be hard-deleted, which protects historical reports at the database
-- level. Departments are archived instead (status = 'archived').

CREATE TABLE IF NOT EXISTS departments (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  archived_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Department names are unique case-insensitively (trimmed). Archived
-- departments keep their name reserved so historical reports always point
-- at exactly one department.
CREATE UNIQUE INDEX IF NOT EXISTS uq_departments_name_ci
  ON departments (lower(btrim(name)));

ALTER TABLE users ADD COLUMN IF NOT EXISTS department_id INTEGER REFERENCES departments(id) ON DELETE RESTRICT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;
CREATE INDEX IF NOT EXISTS idx_users_department ON users(department_id);

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS department_id INTEGER REFERENCES departments(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_tasks_department ON tasks(department_id);

-- Migration 008: Superadmin task stop. A task the Superadmin ended from
-- its report (POST /api/admin/tasks/[id]/stop) keeps the 'completed'
-- status and is stamped with its end time like any other finished task;
-- this records that it was ended remotely and by whom. NULL when the
-- staff member ended the task from the device.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS ended_by_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

-- Allow the Superadmin role alongside labor/manager/admin.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users
  ADD CONSTRAINT users_role_check
  CHECK (role IN ('labor', 'manager', 'admin', 'superadmin'));

-- Administrative audit trail. `details` holds the change specifics; it must
-- never contain passwords, hashes or session tokens.
CREATE TABLE IF NOT EXISTS audit_logs (
  id           SERIAL PRIMARY KEY,
  actor_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_email  TEXT NOT NULL,
  actor_role   TEXT NOT NULL,
  action       TEXT NOT NULL,
  target_type  TEXT NOT NULL,
  target_id    INTEGER,
  target_label TEXT,
  details      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs (action);

-- ------------------------------------------------------------------
-- Backfill
-- ------------------------------------------------------------------

-- One initial department for the accounts that already exist.
INSERT INTO departments (name, description)
VALUES ('Head Office',
        'Initial department created by the migration. Existing accounts and reports were placed here.')
ON CONFLICT (lower(btrim(name))) DO NOTHING;

-- Existing Admins and Staff (and any legacy managers) join it. The
-- Superadmin is organisation-wide and stays without a department.
UPDATE users u
   SET department_id = d.id
  FROM departments d
 WHERE lower(btrim(d.name)) = 'head office'
   AND u.department_id IS NULL
   AND u.role IN ('labor', 'manager', 'admin');

-- Existing tasks are stamped with their member's department.
UPDATE tasks t
   SET department_id = u.department_id
  FROM users u
 WHERE u.id = t.labor_id
   AND t.department_id IS NULL;
