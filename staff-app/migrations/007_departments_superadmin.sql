CREATE SCHEMA IF NOT EXISTS public;

-- Migration 007: departments, Superadmin role, audit log.
--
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
