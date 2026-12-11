-- Rollback for migrations/010_staff_pin_verification.sql.
-- Guarded: drops only what 010 created. staff_checkins.verification_id and
-- tasks.start/end_verification_id are dropped with their data (they are
-- references, not attendance facts — the attendance rows themselves stay).

BEGIN;

SET LOCAL search_path = public;

ALTER TABLE staff_checkins DROP COLUMN IF EXISTS verification_id;
ALTER TABLE tasks DROP COLUMN IF EXISTS start_verification_id;
ALTER TABLE tasks DROP COLUMN IF EXISTS end_verification_id;

DROP TABLE IF EXISTS staff_pin_attempts;
DROP TRIGGER IF EXISTS staff_verifications_invalidate_on_pin_change ON users;
DROP FUNCTION IF EXISTS staff_verifications_invalidate_on_pin_change();
DROP TRIGGER IF EXISTS staff_verifications_guard ON staff_verifications;
DROP FUNCTION IF EXISTS staff_verifications_guard();
DROP TABLE IF EXISTS staff_verifications;

ALTER TABLE users DROP COLUMN IF EXISTS staff_pin_locked_until;
ALTER TABLE users DROP COLUMN IF EXISTS staff_pin_failed_count;
ALTER TABLE users DROP COLUMN IF EXISTS staff_pin_set_at;
ALTER TABLE users DROP COLUMN IF EXISTS staff_pin_hash;

COMMIT;
