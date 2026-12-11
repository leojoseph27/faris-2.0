-- Migration 010: staff four-digit PIN + two-step (PIN → face) verification.
--
-- Additive only: every statement is idempotent and the whole file runs in a
-- single transaction. No existing row is changed and no plaintext PIN is ever
-- stored — only a bcrypt hash with per-user salt (users.staff_pin_hash).
--
--   users (+)                    staff_pin_hash / staff_pin_set_at / lockout
--   staff_verifications          combined PIN+face verification authorizations
--                                (single-use, purpose- and task-bound, with the
--                                face evidence photo path)
--   staff_pin_attempts           audit of PIN attempts (no PIN material stored)
--   staff_checkins (+)           verification_id → the authorization used
--   tasks (+)                    start_verification_id / end_verification_id
--
-- Rollback: migrations/010_staff_pin_verification_down.sql.

BEGIN;

SET LOCAL search_path = public;

-- ---------------------------------------------------------------------------
-- users — staff PIN credential (admins keep password_hash; this is staff-only)
-- ---------------------------------------------------------------------------
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_pin_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_pin_set_at TIMESTAMPTZ;
-- Escalating lockout state, enforced server-side on every PIN check.
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_pin_failed_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_pin_locked_until TIMESTAMPTZ;

-- ---------------------------------------------------------------------------
-- staff_verifications — combined two-step authorizations
-- ---------------------------------------------------------------------------
-- One row per successful PIN+face pair. The raw token exists only in the HTTP
-- response of /api/face/verify; this table stores its SHA-256 hash. pin_ok is
-- always true for rows created by the normal flow (the /api/face/verify route
-- refuses to issue one without a valid, matching, single-use PIN step token).
-- purpose end_task additionally binds task_id; consumption is atomic
-- (SELECT ... FOR UPDATE → used_at = now()), so replays and double submits
-- cannot succeed.
CREATE TABLE IF NOT EXISTS staff_verifications (
  id            SERIAL PRIMARY KEY,
  token_hash    TEXT NOT NULL UNIQUE,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  purpose       TEXT NOT NULL CHECK (purpose IN
                  ('check_in', 'task_start', 'end_task', 'pin_enroll', 'pin_reset')),
  task_id       INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  pin_ok        BOOLEAN NOT NULL DEFAULT FALSE,
  face_ok       BOOLEAN NOT NULL DEFAULT FALSE,
  evidence_path TEXT,
  expires_at    TIMESTAMPTZ NOT NULL,
  used_at       TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A consumed authorization is always fully verified: the face step must
  -- be followed by the PIN step (or be an enrollment/reset proof consumed
  -- by the PIN-setting routes) before anything can spend it.
  CONSTRAINT staff_verifications_pair_check
    CHECK (used_at IS NULL OR (pin_ok IS TRUE AND face_ok IS TRUE))
);
CREATE INDEX IF NOT EXISTS idx_staff_verifications_user
  ON staff_verifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_staff_verifications_purpose
  ON staff_verifications (purpose, created_at DESC);

-- History is immutable apart from three controlled writes:
--   1. the FACE step creating the identification row (at INSERT; the frame
--      is saved as evidence immediately);
--   2. the PIN step completing the face-only row (pin_ok false→true and a
--      fresh combined token hash) — only while unused;
--   3. the one-time consumption write (used_at).
CREATE OR REPLACE FUNCTION staff_verifications_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'staff_verifications rows are never deleted';
  END IF;
  IF (NEW.user_id, NEW.purpose) IS DISTINCT FROM
     (OLD.user_id, OLD.purpose) THEN
    RAISE EXCEPTION 'staff_verifications rows are immutable';
  END IF;
  -- task_id may only be cleared by the FK's ON DELETE SET NULL (the task
  -- row itself was deleted); a swap or re-bind is forbidden.
  IF NEW.task_id IS DISTINCT FROM OLD.task_id AND NEW.task_id IS NOT NULL THEN
    RAISE EXCEPTION 'staff_verifications task_id can only be cleared, never re-bound';
  END IF;
  IF NEW.face_ok IS FALSE AND OLD.face_ok IS TRUE THEN
    RAISE EXCEPTION 'staff_verifications face_ok can only be set, never cleared';
  END IF;
  IF NEW.pin_ok IS TRUE AND OLD.pin_ok IS FALSE THEN
    NULL; -- the PIN step completing a face-only row is expected
  END IF;
  IF NEW.pin_ok IS DISTINCT FROM OLD.pin_ok AND NEW.pin_ok IS FALSE THEN
    RAISE EXCEPTION 'staff_verifications pin_ok can only be set, never cleared';
  END IF;
  IF NEW.evidence_path IS DISTINCT FROM OLD.evidence_path THEN
    RAISE EXCEPTION 'staff_verifications evidence is set once at creation';
  END IF;
  IF NEW.token_hash IS DISTINCT FROM OLD.token_hash AND OLD.used_at IS NOT NULL THEN
    RAISE EXCEPTION 'staff_verifications token may not change after consumption';
  END IF;
  IF OLD.used_at IS NOT NULL AND (NEW.used_at IS DISTINCT FROM OLD.used_at) THEN
    RAISE EXCEPTION 'staff_verifications consumption can be written once';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS staff_verifications_guard ON staff_verifications;
CREATE TRIGGER staff_verifications_guard
  BEFORE UPDATE OR DELETE ON staff_verifications
  FOR EACH ROW EXECUTE FUNCTION staff_verifications_guard();

-- PIN changes and resets invalidate every outstanding authorization.
CREATE OR REPLACE FUNCTION staff_verifications_invalidate_on_pin_change()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.staff_pin_hash IS DISTINCT FROM NEW.staff_pin_hash THEN
    UPDATE staff_verifications SET used_at = now()
      WHERE user_id = NEW.id AND used_at IS NULL;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS staff_verifications_invalidate_on_pin_change ON users;
CREATE TRIGGER staff_verifications_invalidate_on_pin_change
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION staff_verifications_invalidate_on_pin_change();

-- ---------------------------------------------------------------------------
-- staff_pin_attempts — audit of PIN activity (no PIN material, ever)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS staff_pin_attempts (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  attempt    TEXT NOT NULL CHECK (attempt IN
               ('success', 'failed', 'locked_out', 'enroll', 'change', 'reset_self', 'reset_admin')),
  actor_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  department_id  INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_staff_pin_attempts_user
  ON staff_pin_attempts (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Link consumed authorizations to the records they authorized
-- ---------------------------------------------------------------------------
ALTER TABLE staff_checkins ADD COLUMN IF NOT EXISTS verification_id INTEGER
  REFERENCES staff_verifications(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS start_verification_id INTEGER
  REFERENCES staff_verifications(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS end_verification_id INTEGER
  REFERENCES staff_verifications(id) ON DELETE SET NULL;

COMMIT;
