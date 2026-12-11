-- Migration 011: performance indexes for the Admin / Superadmin navigation.
--
-- Additive only: every statement is idempotent and the whole file runs in a
-- single transaction. No row is read or changed; only index definitions are
-- added, so existing data, constraints and behaviour are untouched.
--
-- Why these four:
--
--   idx_tasks_start_time            Superadmin Overview's 14-day chart scans
--                                   tasks by start_time range (lib/
--                                   dashboardStats.ts). Without it every
--                                   overview request is a full tasks scan.
--
--   idx_tasks_labor_start           "Last task" lookups: the overview's
--                                   staff-activity table and the
--                                   DISTINCT ON (labor_id) task-number query,
--                                   plus per-staff history ordering.
--
--   idx_task_tickets_open_start     refreshTicketStatuses() runs before EVERY
--                                   tickets list / summary / check-ins read
--                                   (lib/tickets.ts) and scans all
--                                   scheduled/delayed tickets whose start has
--                                   arrived. A partial index keeps that scan
--                                   proportional to OPEN tickets only, not the
--                                   whole history.
--
--   idx_task_tickets_department_date The Daily Tasks list and summary filter
--                                   by scheduled_date within a department
--                                   scope; the existing idx_task_tickets_day
--                                   leads with scheduled_date but gives the
--                                   planner no department fast path.
--
-- Rollback: DROP INDEX IF EXISTS <name>; for each, in any order.

BEGIN;

SET LOCAL search_path = public;

CREATE INDEX IF NOT EXISTS idx_tasks_start_time
  ON tasks (start_time);

CREATE INDEX IF NOT EXISTS idx_tasks_labor_start
  ON tasks (labor_id, start_time DESC);

CREATE INDEX IF NOT EXISTS idx_task_tickets_open_start
  ON task_tickets (scheduled_start)
  WHERE status IN ('scheduled', 'delayed');

CREATE INDEX IF NOT EXISTS idx_task_tickets_department_date
  ON task_tickets (department_id, scheduled_date);

COMMIT;
