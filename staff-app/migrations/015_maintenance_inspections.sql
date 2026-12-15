-- Migration 015: the Aluminum & Glass Maintenance Inspection Form (ALU-F-11).
--
-- One inspection per completed task (task_tickets row). A row starts as a
-- 'draft' (autosaved while the technician and the customer fill the form in)
-- and becomes 'submitted' exactly once. A submitted row is immutable: a
-- trigger refuses every later UPDATE and every DELETE, so a report can never
-- be overwritten by reopening the form. Drafts are never listed as reports.
--
--   ticket_id   UNIQUE - at most one inspection per task; this is what makes
--               a double submit impossible (the second one finds the first).
--   task_id     the work session (tasks row) that completed the ticket, when
--               one exists - lets the Admin report link back to the task.
--   form        the typed answers (contract, client, location, request,
--               warranty, the 20 checklist results with findings, action,
--               notes) as JSON. Validated server-side before submitting.
--   contract_no, client, location, not_ok_count
--               copies of the answers the Admin list shows and filters on.
--   customer_signature / technician_signature
--               PNG data URLs, kept out of `form` so lists never load them.
--
-- Additive and idempotent: no existing table, column or trigger is touched.
-- Rollback: 015_maintenance_inspections_down.sql (drops the table and with it
-- every inspection report).

BEGIN;
SET LOCAL search_path = public;

CREATE TABLE IF NOT EXISTS maintenance_inspections (
  id                   SERIAL PRIMARY KEY,
  ticket_id            INTEGER NOT NULL UNIQUE REFERENCES task_tickets(id) ON DELETE RESTRICT,
  task_id              INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  staff_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  department_id        INTEGER REFERENCES departments(id) ON DELETE RESTRICT,
  status               TEXT NOT NULL DEFAULT 'draft'
                         CHECK (status IN ('draft', 'submitted')),
  form                 JSONB NOT NULL DEFAULT '{}'::jsonb,
  contract_no          TEXT,
  client               TEXT,
  location             TEXT,
  not_ok_count         INTEGER NOT NULL DEFAULT 0 CHECK (not_ok_count >= 0),
  customer_signature   TEXT,
  technician_signature TEXT,
  submitted_at         TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A submitted report always carries the customer's signature and its time.
  CONSTRAINT maintenance_inspections_submitted_complete CHECK (
    status <> 'submitted'
    OR (customer_signature IS NOT NULL AND submitted_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_maintenance_inspections_staff
  ON maintenance_inspections (staff_id, submitted_at DESC)
  WHERE status = 'submitted';
CREATE INDEX IF NOT EXISTS idx_maintenance_inspections_department
  ON maintenance_inspections (department_id, submitted_at DESC)
  WHERE status = 'submitted';

-- A submitted report is final: no edit, no delete, no way back to a draft.
CREATE OR REPLACE FUNCTION maintenance_inspections_protect_submitted()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'submitted' THEN
    RAISE EXCEPTION 'A submitted maintenance inspection report cannot be changed or deleted.'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS maintenance_inspections_protect_submitted ON maintenance_inspections;
CREATE TRIGGER maintenance_inspections_protect_submitted
  BEFORE UPDATE OR DELETE ON maintenance_inspections
  FOR EACH ROW EXECUTE FUNCTION maintenance_inspections_protect_submitted();

COMMIT;
