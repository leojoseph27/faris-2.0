-- Migration 014: the structured details of a task assignment.
--
-- A task is now assigned with an Issue, an Area, a Street, a Building, a Floor,
-- an Apartment and the Caller's name and phone. The Issue IS the existing `description`
-- column (same meaning, same NOT NULL rule), so every existing task keeps
-- its text as its Issue and nothing has to be copied or rewritten. Only the
-- seven new details are added, all nullable: tasks assigned before this
-- migration simply have no details yet and are shown with the Issue alone.
--
-- Additive and idempotent: no existing column, row, constraint or trigger is
-- changed, and it can be applied more than once.
--
-- Rollback: 014_task_ticket_details_down.sql (drops the seven columns - the
-- details entered since this migration would be lost).

BEGIN;
SET LOCAL search_path = public;

ALTER TABLE task_tickets
  ADD COLUMN IF NOT EXISTS area         TEXT,
  ADD COLUMN IF NOT EXISTS street       TEXT,
  ADD COLUMN IF NOT EXISTS building     TEXT,
  ADD COLUMN IF NOT EXISTS floor        TEXT,
  ADD COLUMN IF NOT EXISTS apartment    TEXT,
  ADD COLUMN IF NOT EXISTS caller_name  TEXT,
  ADD COLUMN IF NOT EXISTS caller_phone TEXT;

COMMIT;
