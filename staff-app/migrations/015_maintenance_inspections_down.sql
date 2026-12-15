-- Migration 015 rollback: remove the Maintenance Inspection Form storage.
-- WARNING: every inspection report (drafts AND submitted reports, with their
-- signatures) is lost. Take a backup first if any report must be kept.

BEGIN;
SET LOCAL search_path = public;

DROP TRIGGER IF EXISTS maintenance_inspections_protect_submitted ON maintenance_inspections;
DROP TABLE IF EXISTS maintenance_inspections;
DROP FUNCTION IF EXISTS maintenance_inspections_protect_submitted();

COMMIT;
