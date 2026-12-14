-- Migration 014 rollback: remove the seven task detail columns.
-- WARNING: the area / street / building / floor / apartment / caller details entered since
-- the migration are lost. The Issue (task_tickets.description) is untouched.

BEGIN;
SET LOCAL search_path = public;

ALTER TABLE task_tickets
  DROP COLUMN IF EXISTS area,
  DROP COLUMN IF EXISTS street,
  DROP COLUMN IF EXISTS building,
  DROP COLUMN IF EXISTS floor,
  DROP COLUMN IF EXISTS apartment,
  DROP COLUMN IF EXISTS caller_name,
  DROP COLUMN IF EXISTS caller_phone;

COMMIT;
