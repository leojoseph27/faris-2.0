-- Rollback of migration 016. Drops the template tables and the two columns of
-- maintenance_inspections. Reports answered with a template lose their
-- snapshot (their answers stay but cannot be drawn); take a backup first.
BEGIN;
SET LOCAL search_path = public;
ALTER TABLE maintenance_inspections DROP CONSTRAINT IF EXISTS maintenance_inspections_template_pair;
ALTER TABLE maintenance_inspections DROP COLUMN IF EXISTS template_snapshot;
ALTER TABLE maintenance_inspections DROP COLUMN IF EXISTS template_version_id;
DROP TRIGGER IF EXISTS departments_init_inspection_template ON departments;
DROP FUNCTION IF EXISTS departments_init_inspection_template();
DROP FUNCTION IF EXISTS ensure_inspection_template(INTEGER);
ALTER TABLE inspection_templates DROP CONSTRAINT IF EXISTS inspection_templates_active_version_fk;
DROP TRIGGER IF EXISTS inspection_template_versions_immutable ON inspection_template_versions;
DROP TABLE IF EXISTS inspection_template_versions;
DROP FUNCTION IF EXISTS inspection_template_versions_immutable();
DROP TABLE IF EXISTS inspection_templates;
DROP TABLE IF EXISTS inspection_template_default;
COMMIT;
