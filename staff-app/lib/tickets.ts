import { randomUUID } from "crypto";
import type { PoolClient } from "pg";
import { NextResponse } from "next/server";
import pool from "@/lib/db";
import {
  DEPARTMENT_MISMATCH_ERROR,
  canAccessDepartment,
  type AdminPayload,
  type DepartmentScope,
} from "@/lib/adminGuard";
import { TIME_RE, isIsoDate, resolveSchedule, type Queryable, type ScheduleInput } from "@/lib/kuwaitTime";
import { recordNotification, flushOutbox, type PushNotificationType } from "@/lib/push";
import { after } from "next/server";

/**
 * Staff push notifications for admin ticket actions.
 *
 * Notification rows are written INSIDE the same transaction as the ticket
 * change (history survives any push outage) and delivery is flushed after
 * commit — an assignment can never fail because push is unavailable, and a
 * retried request can never notify twice (request-id dedupe upstream, plus
 * a per-event dedupe key on the notification row).
 *
 * Payloads carry no private data: task number, date/time and type only.
 */

const KUWAIT_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kuwait",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function kuwaitSpan(start: Date, end: Date): string {
  return KUWAIT_FMT.format(start) + " – " +
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuwait", hour: "2-digit", minute: "2-digit", hour12: false }).format(end);
}

/** Queues a notification for ticket events; errors never affect the caller. */
async function queueTicketNotifications(
  c: Queryable,
  notifications: Array<{ userIds: number[]; type: PushNotificationType; title: string; body: string; eventId: number }>,
  ticketId: number,
): Promise<void> {
  // A failed statement aborts the whole Postgres transaction, so merely
  // catching the JS error would still roll back the admin action. Run the
  // recording inside a savepoint and roll back to it on failure.
  let savepoint = false;
  try {
    await c.query("SAVEPOINT faris_notifications");
    savepoint = true;
  } catch {
    // Not inside a transaction block: nothing to protect.
  }
  try {
    for (const n of notifications) {
      await recordNotification(c, {
        userIds: n.userIds,
        type: n.type,
        title: n.title,
        body: n.body,
        ticketId,
        dedupeKey: `event-${n.eventId}-${n.type}-${n.userIds.join(".")}`,
      });
    }
    if (savepoint) await c.query("RELEASE SAVEPOINT faris_notifications");
  } catch {
    // Notification recording must never break the admin action; the ticket
    // change has already been applied at this point in the transaction.
    if (savepoint) {
      await c.query("ROLLBACK TO SAVEPOINT faris_notifications").catch(() => undefined);
      await c.query("RELEASE SAVEPOINT faris_notifications").catch(() => undefined);
    }
  }
}

/**
 * Daily task tickets — rules shared by the Admin API and the staff app.
 *
 * A ticket is one assigned task for one member and one time slot on one
 * Kuwait calendar day. Everything that changes a ticket runs in a single
 * transaction with the member's row locked, and the database is the final
 * judge of every rule:
 *
 *   - no two active tickets for one member may overlap (exclusion constraint
 *     task_tickets_no_overlap — there is no application-only substitute; when
 *     it is missing, writes answer 503 overlap_protection_unavailable);
 *   - a number is unique per member and day and is never reused: it comes from
 *     a counter that only increases (task_ticket_counters);
 *   - history is append-only (task_ticket_events).
 *
 * Times are stored as instants; the calendar day is derived by the database
 * in Asia/Kuwait, never from the server's or the browser's timezone.
 */

export type TicketStatus =
  | "scheduled"
  | "in_progress"
  | "completed"
  | "delayed"
  | "overdue"
  | "cancelled";

export const TICKET_STATUSES: readonly TicketStatus[] = [
  "scheduled",
  "in_progress",
  "completed",
  "delayed",
  "overdue",
  "cancelled",
];

/** Statuses that occupy the member's time (and therefore their slot). */
export const OPEN_TICKET_STATUSES: readonly TicketStatus[] = [
  "scheduled",
  "in_progress",
  "delayed",
  "overdue",
];

/** Statuses in which the member may start the ticket (on its day). */
export const STARTABLE_TICKET_STATUSES: readonly TicketStatus[] = [
  "scheduled",
  "delayed",
  "overdue",
];

const OPEN_LIST = "'scheduled', 'in_progress', 'delayed', 'overdue'";
export const STARTABLE_LIST = "'scheduled', 'delayed', 'overdue'";

/**
 * The department a ticket belongs to. A ticket that has not started follows
 * its member; from the start on it stays with the department it was started
 * under, like every task.
 */
export const TICKET_DEPARTMENT_SQL =
  "COALESCE(CASE WHEN t.status IN ('scheduled', 'delayed', 'overdue') THEN u.department_id END, t.department_id)";

export class TicketError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "TicketError";
  }
}

export function ticketErrorResponse(e: unknown): NextResponse {
  if (e instanceof TicketError) {
    return NextResponse.json(
      { error: e.message, code: e.code, ...e.extra },
      { status: e.status },
    );
  }
  console.error("[tickets] unexpected failure:", e);
  return NextResponse.json(
    { error: "Something went wrong. Please try again.", code: "internal_error" },
    { status: 500 },
  );
}

/**
 * Derived status of a ticket that has not been started:
 *   start not arrived                        → scheduled
 *   start arrived, member on another task    → delayed
 *   end passed, member free                  → overdue
 *   otherwise (waiting to be started)        → scheduled
 * Nothing is ever started, cancelled or completed automatically.
 */
export function deriveStatus(
  startArrived: boolean,
  endPassed: boolean,
  memberBusy: boolean,
): "scheduled" | "delayed" | "overdue" {
  if (!startArrived) return "scheduled";
  if (memberBusy) return "delayed";
  return endPassed ? "overdue" : "scheduled";
}

/** Binds query parameters in order and returns their placeholders. */
class Params {
  values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

/* ------------------------------------------------------------------ */
/* Shared queries                                                      */
/* ------------------------------------------------------------------ */

/** Search matches the Issue, the area / street / building / apartment and the caller's name. */
const SEARCH_TEXT_MATCH = (param: string) =>
  `(t.description ILIKE ${param} OR t.area ILIKE ${param} OR t.street ILIKE ${param} OR t.building ILIKE ${param} OR t.apartment ILIKE ${param} OR t.caller_name ILIKE ${param})`;

const TICKET_SELECT = `
  SELECT t.id, t.staff_id, u.name AS staff_name, t.department_id,
         ${TICKET_DEPARTMENT_SQL} AS effective_department_id,
         t.seq, t.description, t.area, t.street, t.building, t.floor, t.apartment, t.caller_name, t.caller_phone,
         t.scheduled_start, t.scheduled_end,
         t.scheduled_date::text AS scheduled_date,
         t.original_scheduled_start, t.original_scheduled_end,
         t.status, t.revision, t.cancellation_reason, t.created_at, t.updated_at,
         k.id AS task_id, k.task_number, k.start_time, k.end_time, k.ended_by_admin_id
  FROM task_tickets t
  JOIN users u ON u.id = t.staff_id
  LEFT JOIN tasks k ON k.ticket_id = t.id`;

/** Refuses a write when the overlap constraint is not in place (F4). */
export async function assertOverlapProtection(q: Queryable): Promise<void> {
  const res = await q.query(
    `SELECT 1
     FROM pg_constraint
     WHERE conname = 'task_tickets_no_overlap'
       AND conrelid = 'task_tickets'::regclass
       AND contype = 'x'
       AND convalidated`,
  );
  if (!res.rows.length) {
    throw new TicketError(
      503,
      "overlap_protection_unavailable",
      "Task assignment is unavailable: the database does not enforce the overlap rule. Run migration 009.",
    );
  }
}

/**
 * Evaluates every unsettled ticket whose time has come and records the
 * transitions in the history. One statement; `overdue` is final until an
 * Admin reschedules the ticket.
 */
export async function refreshTicketStatuses(q: Queryable): Promise<void> {
  await q.query(`
    WITH cand AS (
      SELECT t.id, t.status,
             (now() >= t.scheduled_start) AS start_arrived,
             (now() >= t.scheduled_end) AS end_passed,
             EXISTS (SELECT 1 FROM tasks k
                     WHERE k.labor_id = t.staff_id AND k.status = 'active'
                       AND k.ticket_id IS DISTINCT FROM t.id) AS member_busy
      FROM task_tickets t
      WHERE t.status IN ('scheduled', 'delayed')
        AND (t.status = 'delayed' OR t.scheduled_start <= now())
    ),
    desired AS (
      SELECT id, status AS old_status,
             CASE
               WHEN NOT start_arrived THEN 'scheduled'
               WHEN member_busy THEN 'delayed'
               WHEN end_passed THEN 'overdue'
               ELSE 'scheduled'
             END::text AS new_status
      FROM cand
    ),
    upd AS (
      UPDATE task_tickets t
      SET status = d.new_status
      FROM desired d
      WHERE t.id = d.id
        AND t.status IN ('scheduled', 'delayed')
        AND t.status <> d.new_status
      RETURNING t.id, t.status AS new_status, d.old_status
    )
    INSERT INTO task_ticket_events (ticket_id, event_type, actor_role, previous, next)
    SELECT id,
           CASE new_status
             WHEN 'delayed' THEN 'delayed'
             WHEN 'overdue' THEN 'overdue'
             ELSE 'delay_cleared'
           END,
           'system',
           jsonb_build_object('status', old_status),
           jsonb_build_object('status', new_status)
    FROM upd`);
}

export async function withTransaction<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

export async function loadTicket(q: Queryable, ticketId: number): Promise<Record<string, unknown> | null> {
  const res = await q.query(`${TICKET_SELECT} WHERE t.id = $1`, [ticketId]);
  return res.rows[0] ?? null;
}

/** One member's tickets for one Kuwait day, in schedule order. */
export async function staffTicketsForDay(q: Queryable, staffId: number, date: string): Promise<TicketView[]> {
  const res = await q.query(
    `${TICKET_SELECT} WHERE t.staff_id = $1 AND t.scheduled_date = $2::date ORDER BY t.scheduled_start, t.seq`,
    [staffId, date],
  );
  return res.rows.map(toTicketView);
}

export interface TicketTaskView {
  id: number;
  taskNumber: string | null;
  startTime: string;
  endTime: string | null;
  endedByAdmin: boolean;
}

export interface TicketView {
  id: number;
  staffId: number;
  staffName: string;
  /** Department stamped on the ticket. */
  departmentId: number;
  /** Department the ticket currently belongs to (an unstarted ticket follows its member). */
  effectiveDepartmentId: number | null;
  seq: number;
  /** The Issue. (Stored in the `description` column; also sent as `issue`.) */
  description: string;
  issue: string;
  /** Where and who. null: the task was assigned before these details existed. */
  area: string | null;
  street: string | null;
  building: string | null;
  floor: string | null;
  apartment: string | null;
  callerName: string | null;
  callerPhone: string | null;
  /** Kuwait calendar day, YYYY-MM-DD. */
  scheduledDate: string;
  scheduledStart: string;
  scheduledEnd: string;
  originalScheduledStart: string;
  originalScheduledEnd: string;
  status: TicketStatus;
  revision: number;
  cancellationReason: string | null;
  createdAt: string;
  updatedAt: string;
  task: TicketTaskView | null;
}

function iso(value: unknown): string {
  return new Date(value as string).toISOString();
}

function detail(v: unknown): string | null {
  return v == null || String(v).trim() === "" ? null : String(v);
}

export function toTicketView(r: Record<string, unknown>): TicketView {
  return {
    id: Number(r.id),
    staffId: Number(r.staff_id),
    staffName: String(r.staff_name ?? ""),
    departmentId: Number(r.department_id),
    effectiveDepartmentId:
      r.effective_department_id == null ? null : Number(r.effective_department_id),
    seq: Number(r.seq),
    description: String(r.description ?? ""),
    issue: String(r.description ?? ""),
    area: detail(r.area),
    street: detail(r.street),
    building: detail(r.building),
    floor: detail(r.floor),
    apartment: detail(r.apartment),
    callerName: detail(r.caller_name),
    callerPhone: detail(r.caller_phone),
    scheduledDate: String(r.scheduled_date).slice(0, 10),
    scheduledStart: iso(r.scheduled_start),
    scheduledEnd: iso(r.scheduled_end),
    originalScheduledStart: iso(r.original_scheduled_start),
    originalScheduledEnd: iso(r.original_scheduled_end),
    status: r.status as TicketStatus,
    revision: Number(r.revision),
    cancellationReason:
      r.cancellation_reason == null ? null : String(r.cancellation_reason),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    task:
      r.task_id == null
        ? null
        : {
            id: Number(r.task_id),
            taskNumber: r.task_number == null ? null : String(r.task_number),
            startTime: iso(r.start_time),
            endTime: r.end_time == null ? null : iso(r.end_time),
            endedByAdmin: r.ended_by_admin_id != null,
          },
  };
}

export function isTicketStatus(value: unknown): value is TicketStatus {
  return typeof value === "string" && (TICKET_STATUSES as readonly string[]).includes(value);
}

function badField(code: string, message: string): TicketError {
  return new TicketError(400, code, message);
}

/** Normalises and validates the schedule fields of a create or update body. */
function readSchedule(body: Record<string, unknown>): ScheduleInput | TicketError {
  const date = body.date;
  const startTime = body.startTime;
  if (!isIsoDate(date)) {
    return badField("invalid_date", "Choose a valid date.");
  }
  if (typeof startTime !== "string" || !TIME_RE.test(startTime.trim())) {
    return badField("invalid_start_time", "Choose a valid start time.");
  }
  const rawDuration = body.durationMinutes;
  const rawEnd = body.endTime;
  let durationMinutes: number | null = null;
  if (rawDuration != null && rawDuration !== "") {
    if (typeof rawDuration !== "number" || !Number.isInteger(rawDuration) || rawDuration < 1 || rawDuration > 1440) {
      return badField("invalid_duration", "The duration must be a whole number of minutes.");
    }
    durationMinutes = rawDuration;
  }
  let endTime: string | null = null;
  if (rawEnd != null && rawEnd !== "") {
    if (typeof rawEnd !== "string" || !TIME_RE.test(rawEnd.trim())) {
      return badField("invalid_end_time", "Choose a valid end time.");
    }
    endTime = rawEnd.trim();
  }
  if (durationMinutes == null && endTime == null) {
    return badField("schedule_incomplete", "Give a duration or an end time.");
  }
  return { date: date.trim(), startTime: startTime.trim(), durationMinutes, endTime };
}

type Resolved = NonNullable<Awaited<ReturnType<typeof resolveSchedule>>>;

/** Resolves and checks a schedule: one Kuwait day, end after start, duration and end time in agreement. */
async function checkedSchedule(
  q: Queryable,
  body: Record<string, unknown>,
): Promise<Resolved> {
  const input = readSchedule(body);
  if (input instanceof TicketError) throw input;
  let resolved: Awaited<ReturnType<typeof resolveSchedule>>;
  try {
    resolved = await resolveSchedule(q, input);
  } catch (e) {
    // The database refused to cast the value (cannot happen after isIsoDate,
    // but a 400 is still the right answer if it ever does).
    if ((e as { code?: string }).code === "22008") throw badField("invalid_date", "Choose a valid date.");
    throw e;
  }
  if (!resolved) throw badField("invalid_schedule", "Choose a valid date, start time and duration.");
  if (resolved.end.getTime() <= resolved.start.getTime()) {
    throw badField("end_before_start", "The end must be after the start.");
  }
  if (resolved.endFromTime && resolved.endFromTime.getTime() !== resolved.end.getTime()) {
    throw badField(
      "schedule_mismatch",
      "The end time does not match the duration.",
    );
  }
  if (!resolved.sameKuwaitDay) {
    throw badField("cross_midnight", "A task cannot cross midnight.");
  }
  return resolved;
}

interface MemberRow {
  id: number;
  name: string;
  role: string;
  removed_at: string | null;
  is_active: boolean;
  department_id: number | null;
  department_status: string | null;
}

/** Locks the member's row for the rest of the transaction (serialises numbering, overlap and starts). */
export async function lockMember(q: Queryable, userId: number): Promise<MemberRow | null> {
  const res = await q.query(
    `SELECT u.id, u.name, u.role, u.removed_at, u.is_active, u.department_id,
            d.status AS department_status
     FROM users u LEFT JOIN departments d ON d.id = u.department_id
     WHERE u.id = $1
     FOR UPDATE OF u`,
    [userId],
  );
  return (res.rows[0] as MemberRow | undefined) ?? null;
}

export function memberCanWork(m: MemberRow): boolean {
  return (
    m.role === "labor" &&
    m.removed_at == null &&
    m.is_active === true &&
    m.department_status === "active" &&
    m.department_id != null
  );
}

/** True while the member has a running task other than the one of `exceptTicketId`. */
export async function memberIsBusy(
  q: Queryable,
  staffId: number,
  exceptTicketId: number | null,
): Promise<boolean> {
  const res = await q.query(
    `SELECT 1 FROM tasks k
     WHERE k.labor_id = $1 AND k.status = 'active'
       AND ($2::int IS NULL OR k.ticket_id IS DISTINCT FROM $2::int)
     LIMIT 1`,
    [staffId, exceptTicketId],
  );
  return res.rows.length > 0;
}

type EventType =
  | "created"
  | "edited_description"
  | "edited_time"
  | "reassigned"
  | "rescheduled"
  | "cancelled"
  | "started"
  | "completed"
  | "delayed"
  | "overdue"
  | "delay_cleared";

/** Appends to the ticket's history (the table rejects any later change). */
export async function recordTicketEvent(
  q: Queryable,
  ticketId: number,
  eventType: EventType,
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  actor?: { id: number | null; role: string } | null,
): Promise<number> {
  const res = await q.query(
    `INSERT INTO task_ticket_events (ticket_id, event_type, actor_id, actor_role, previous, next)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
     RETURNING id`,
    [
      ticketId,
      eventType,
      actor?.id ?? null,
      actor?.role ?? "system",
      JSON.stringify(previous),
      JSON.stringify(next),
    ],
  );
  return Number(res.rows[0].id);
}

/**
 * Takes the next number for the member's day. Must be called with the
 * member's row locked. The counter only moves forward, so a number that a
 * ticket gives up (reassignment, reschedule) is never issued again.
 */
async function allocateSeq(q: Queryable, staffId: number, date: string): Promise<number> {
  const res = await q.query(
    `INSERT INTO task_ticket_counters AS c (staff_id, scheduled_date, last_seq)
     VALUES (
       $1, $2::date,
       GREATEST(
         coalesce((SELECT max(seq) FROM task_tickets
                   WHERE staff_id = $1 AND scheduled_date = $2::date), 0),
         coalesce((SELECT last_seq FROM task_ticket_counters
                   WHERE staff_id = $1 AND scheduled_date = $2::date), 0)
       ) + 1
     )
     ON CONFLICT (staff_id, scheduled_date)
     DO UPDATE SET last_seq = GREATEST(c.last_seq, EXCLUDED.last_seq - 1) + 1, updated_at = now()
     RETURNING last_seq`,
    [staffId, date],
  );
  return Number(res.rows[0].last_seq);
}

/** The number the next ticket for this member and day would receive. */
export async function peekNextSeq(q: Queryable, staffId: number, date: string): Promise<number> {
  const res = await q.query(
    `SELECT GREATEST(
             coalesce((SELECT max(seq) FROM task_tickets
                       WHERE staff_id = $1 AND scheduled_date = $2::date), 0),
             coalesce((SELECT last_seq FROM task_ticket_counters
                       WHERE staff_id = $1 AND scheduled_date = $2::date), 0)
           ) + 1 AS next_seq`,
    [staffId, date],
  );
  return Number(res.rows[0].next_seq);
}

/** The active ticket of the member that overlaps a slot, if any. */
async function overlappingTicket(
  q: Queryable,
  staffId: number,
  start: Date,
  end: Date,
  exceptTicketId: number | null,
): Promise<Record<string, unknown> | null> {
  const res = await q.query(
    `SELECT t.id, t.seq, t.description, t.status, t.scheduled_start, t.scheduled_end
     FROM task_tickets t
     WHERE t.staff_id = $1
       AND t.status IN (${OPEN_LIST})
       AND tstzrange(t.scheduled_start, t.scheduled_end, '[)') && tstzrange($2, $3, '[)')
       AND ($4::int IS NULL OR t.id <> $4::int)
     ORDER BY t.scheduled_start
     LIMIT 1`,
    [staffId, start, end, exceptTicketId],
  );
  return res.rows[0] ?? null;
}

function overlapError(conflict: Record<string, unknown> | null): TicketError {
  return new TicketError(
    409,
    "overlap",
    conflict
      ? `This time overlaps task #${conflict.seq} (${conflict.description}).`
      : "This time overlaps another task.",
    {
      conflict: conflict
        ? {
            id: Number(conflict.id),
            seq: Number(conflict.seq),
            description: String(conflict.description),
            status: conflict.status,
            scheduledStart: iso(conflict.scheduled_start),
            scheduledEnd: iso(conflict.scheduled_end),
          }
        : null,
    },
  );
}

/**
 * Runs one write inside a savepoint. When the database rejects it (overlap,
 * duplicate number) the savepoint is rolled back, so the surrounding
 * transaction stays usable and the conflicting ticket can still be read to
 * produce a helpful error.
 */
async function inSavepoint<T>(c: PoolClient, fn: () => Promise<T>): Promise<T> {
  await c.query("SAVEPOINT ticket_write");
  try {
    const result = await fn();
    await c.query("RELEASE SAVEPOINT ticket_write");
    return result;
  } catch (e) {
    await c.query("ROLLBACK TO SAVEPOINT ticket_write").catch(() => undefined);
    throw e;
  }
}

/** Maps a database rejection on a ticket write to a client error. */
async function mapWriteError(
  q: Queryable,
  e: unknown,
  staffId: number,
  start: Date,
  end: Date,
  exceptTicketId: number | null,
): Promise<never> {
  const err = e as { code?: string; constraint?: string };
  if (err.code === "23P01") {
    throw overlapError(await overlappingTicket(q, staffId, start, end, exceptTicketId));
  }
  if (err.code === "23514") {
    if (err.constraint === "task_tickets_same_kuwait_day") {
      throw badField("cross_midnight", "A task cannot cross midnight.");
    }
    if (err.constraint === "task_tickets_end_after_start") {
      throw badField("end_before_start", "The end must be after the start.");
    }
  }
  if (err.code === "23505" && err.constraint === "uq_task_tickets_staff_day_seq") {
    throw new TicketError(409, "number_conflict", "The task number was just taken. Please try again.");
  }
  if (err.code === "23505" && err.constraint === "task_tickets_request_id_key") {
    throw new ExistingRequestError();
  }
  if (err.code === "40P01" || err.code === "40001") {
    throw new TicketError(409, "conflict_retry", "Another change was saved at the same moment. Please try again.");
  }
  throw e;
}

class ExistingRequestError extends Error {}

/* ------------------------------------------------------------------ */
/* Admin: create, edit, cancel                                         */
/* ------------------------------------------------------------------ */

function requireStaffInScope(admin: AdminPayload, departmentId: number | null): void {
  if (!canAccessDepartment(admin, departmentId)) {
    throw new TicketError(403, "department_mismatch", DEPARTMENT_MISMATCH_ERROR);
  }
}

/* ------------------------------------------------------------------ */
/* Task details: Issue, Building, Floor, Apartment, Caller name / phone */
/* ------------------------------------------------------------------ */

export interface TicketDetails {
  issue: string;
  area: string | null;
  street: string | null;
  building: string | null;
  floor: string | null;
  apartment: string | null;
  callerName: string | null;
  callerPhone: string | null;
}

const DETAIL_FIELDS = [
  { key: "area", column: "area", code: "invalid_area", label: "the area", max: 120 },
  { key: "street", column: "street", code: "invalid_street", label: "the street", max: 120 },
  { key: "building", column: "building", code: "invalid_building", label: "the building", max: 120 },
  { key: "floor", column: "floor", code: "invalid_floor", label: "the floor", max: 40 },
  { key: "apartment", column: "apartment", code: "invalid_apartment", label: "the apartment", max: 40 },
  { key: "callerName", column: "caller_name", code: "invalid_caller_name", label: "the caller's name", max: 120 },
  { key: "callerPhone", column: "caller_phone", code: "invalid_caller_phone", label: "the caller's phone number", max: 30 },
] as const;

/** Digits, spaces and + - ( ) only, with 5 to 15 digits. */
export function validPhone(value: string): boolean {
  if (!/^\+?[0-9][0-9\s\-()]*$/.test(value)) return false;
  const digits = value.replace(/\D/g, "").length;
  return digits >= 5 && digits <= 15;
}

function readIssue(body: Record<string, unknown>): string | undefined {
  // `description` is the older name of the same field.
  const raw = body.issue !== undefined ? body.issue : body.description;
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !raw.trim()) throw badField("invalid_issue", "Describe the issue.");
  return raw.trim().slice(0, 2000);
}

/** One detail from a body: undefined = not sent, null = sent empty. */
function readDetail(body: Record<string, unknown>, f: (typeof DETAIL_FIELDS)[number]): string | null | undefined {
  const raw = body[f.key];
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "string") throw badField(f.code, `Enter ${f.label}.`);
  const text = raw.trim();
  if (!text) return null;
  if (text.length > f.max) throw badField(f.code, `${f.label[0].toUpperCase()}${f.label.slice(1)} is too long.`);
  if (f.key === "callerPhone" && !validPhone(text)) {
    throw badField(f.code, "Enter a valid phone number (digits, +, spaces, - and brackets).");
  }
  return text;
}

/**
 * The details of a new task: all six are required.
 * An edit: the Issue is always required; the other five are required once
 * the task has them (or is given any of them). A task assigned before the
 * details existed can still be rescheduled or reassigned as it is.
 */
function resolveDetails(
  body: Record<string, unknown>,
  current: Partial<TicketDetails> | null,
): TicketDetails {
  const issue = readIssue(body) ?? current?.issue;
  if (!issue) throw badField("invalid_issue", "Describe the issue.");
  const out: Record<string, string | null> = {};
  let anyGiven = false;
  for (const f of DETAIL_FIELDS) {
    const sent = readDetail(body, f);
    const value = sent !== undefined ? sent : ((current as Record<string, string | null> | null)?.[f.key] ?? null);
    out[f.key] = value;
    if (value) anyGiven = true;
  }
  // A task that already has details can never lose them by blanking the fields.
  const hadDetails =
    current != null && DETAIL_FIELDS.some((f) => (current as Record<string, unknown>)[f.key]);
  if (current === null || anyGiven || hadDetails) {
    for (const f of DETAIL_FIELDS) {
      if (!out[f.key]) throw badField(f.code, `Enter ${f.label}.`);
    }
  }
  return { issue, ...(out as Omit<TicketDetails, "issue">) };
}

export interface CreateTicketInput {
  staffId: unknown;
  issue?: unknown;
  /** Older name of `issue`. */
  description?: unknown;
  building: unknown;
  floor: unknown;
  apartment: unknown;
  callerName: unknown;
  callerPhone: unknown;
  requestId?: unknown;
  date: unknown;
  startTime: unknown;
  durationMinutes?: unknown;
  endTime?: unknown;
}

export async function createTicket(
  admin: AdminPayload,
  body: Record<string, unknown>,
): Promise<{ ticket: TicketView; created: boolean }> {
  const staffId = Number(body.staffId);
  if (!Number.isInteger(staffId) || staffId <= 0) throw badField("invalid_staff", "Choose a staff member.");
  const details = resolveDetails(body, null);
  const description = details.issue;
  let requestId: string | null = null;
  if (body.requestId != null) {
    if (typeof body.requestId !== "string" || body.requestId.trim().length < 8 || body.requestId.length > 128) {
      throw badField("invalid_request_id", "Invalid request id.");
    }
    requestId = body.requestId.trim();
  }

  const result = await withTransaction(async (c) => {
    await assertOverlapProtection(c);

    // Same request again (double click, retried submission): one ticket.
    if (requestId) {
      const dup = await c.query(`SELECT id FROM task_tickets WHERE request_id = $1`, [requestId]);
      if (dup.rows[0]) return { id: Number(dup.rows[0].id), created: false };
    }

    const resolved = await checkedSchedule(c, body);

    const member = await lockMember(c, staffId);
    if (!member) throw new TicketError(404, "staff_not_found", "Staff member not found.");
    requireStaffInScope(admin, member.department_id);
    if (!memberCanWork(member)) {
      throw new TicketError(409, "staff_unavailable", "Tasks cannot be assigned to this staff member right now.");
    }
    // The member's row is now locked: a twin of this request that was still
    // running at the first check has committed by now.
    if (requestId) {
      const twin = await c.query(`SELECT id FROM task_tickets WHERE request_id = $1`, [requestId]);
      if (twin.rows[0]) return { id: Number(twin.rows[0].id), created: false };
    }
    const departmentId = member.department_id as number;
    const date = String(body.date).trim();

    const conflict = await overlappingTicket(c, staffId, resolved.start, resolved.end, null);
    if (conflict) throw overlapError(conflict);

    const seq = await allocateSeq(c, staffId, date);
    const id = await inSavepoint(c, async () => {
      try {
        const ins = await c.query(
          `INSERT INTO task_tickets
             (staff_id, department_id, seq, description, building, floor, apartment, caller_name, caller_phone, area, street,
              scheduled_start, scheduled_end, original_scheduled_start, original_scheduled_end,
              status, request_id, created_by)
           VALUES ($1, $2, $3, $4, $9, $10, $11, $12, $13, $14, $15, $5, $6, $5, $6, 'scheduled', $7, $8)
           RETURNING id`,
          [
            staffId, departmentId, seq, description, resolved.start, resolved.end, requestId ?? randomUUID(), admin.sub,
            details.building, details.floor, details.apartment, details.callerName, details.callerPhone,
            details.area, details.street,
          ],
        );
        return Number(ins.rows[0].id);
      } catch (e) {
        return mapWriteError(c, e, staffId, resolved.start, resolved.end, null);
      }
    });

    const eventId = await recordTicketEvent(
      c,
      id,
      "created",
      {},
      {
        staffId,
        staffName: member.name,
        departmentId,
        seq,
        scheduledDate: date,
        scheduledStart: resolved.start.toISOString(),
        scheduledEnd: resolved.end.toISOString(),
        description,
        area: details.area,
        street: details.street,
        building: details.building,
        floor: details.floor,
        apartment: details.apartment,
        callerName: details.callerName,
        callerPhone: details.callerPhone,
        status: "scheduled",
      },
      { id: admin.sub, role: admin.role },
    );
    await queueTicketNotifications(
      c,
      [{
        userIds: [staffId],
        type: "task_assigned",
        title: "New Task Assigned",
        body: `Task #${seq} · ${kuwaitSpan(resolved.start, resolved.end)} (Kuwait)`,
        eventId,
      }],
      id,
    );
    return { id, created: true };
  }).catch(async (e: unknown) => {
    if (e instanceof ExistingRequestError && requestId) {
      const dup = await pool.query(`SELECT id FROM task_tickets WHERE request_id = $1`, [requestId]);
      if (dup.rows[0]) return { id: Number(dup.rows[0].id), created: false };
    }
    throw e;
  });

  // Delivery happens after commit and never blocks or fails the action.
  after(() => flushOutbox().catch(() => undefined));

  const ticket = await loadTicket(pool, result.id);
  if (!ticket) throw new TicketError(404, "ticket_not_found", "Ticket not found.");
  requireStaffInScope(admin, ticket.effective_department_id == null ? null : Number(ticket.effective_department_id));
  return { ticket: toTicketView(ticket), created: result.created };
}

/** Loads a ticket for an Admin: 404 when it does not exist, 403 when it is another department's. */
async function loadTicketForAdmin(
  q: Queryable,
  admin: AdminPayload,
  ticketId: number,
  lock: boolean,
): Promise<Record<string, unknown>> {
  const res = await q.query(`${TICKET_SELECT} WHERE t.id = $1${lock ? " FOR UPDATE OF t" : ""}`, [ticketId]);
  const row = res.rows[0];
  if (!row) throw new TicketError(404, "ticket_not_found", "Ticket not found.");
  const departmentId = row.effective_department_id == null ? null : Number(row.effective_department_id);
  if (!canAccessDepartment(admin, departmentId)) {
    throw new TicketError(403, "department_mismatch", DEPARTMENT_MISMATCH_ERROR);
  }
  return row;
}

export async function getTicket(admin: AdminPayload, ticketId: number): Promise<TicketView> {
  const row = await loadTicketForAdmin(pool, admin, ticketId, false);
  return toTicketView(row);
}

function assignmentSnapshot(row: Record<string, unknown>): Record<string, unknown> {
  return {
    staffId: Number(row.staff_id),
    staffName: String(row.staff_name ?? ""),
    departmentId: Number(row.department_id),
    seq: Number(row.seq),
    scheduledDate: String(row.scheduled_date).slice(0, 10),
    scheduledStart: iso(row.scheduled_start),
    scheduledEnd: iso(row.scheduled_end),
    description: String(row.description ?? ""),
    area: detail(row.area),
    street: detail(row.street),
    building: detail(row.building),
    floor: detail(row.floor),
    apartment: detail(row.apartment),
    callerName: detail(row.caller_name),
    callerPhone: detail(row.caller_phone),
  };
}

/**
 * Edits a ticket. The description and the time keep the number; a new member
 * or a new day takes the next number of that schedule, and the complete
 * previous assignment is written to the history first. The previous number
 * is never issued again.
 */
export async function updateTicket(
  admin: AdminPayload,
  ticketId: number,
  body: Record<string, unknown>,
): Promise<TicketView> {
  const expectedRevision = Number(body.expectedRevision);
  if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
    throw badField("revision_required", "The ticket must be reloaded before it can be edited.");
  }
  const scheduleKeys = ["staffId", "date", "startTime", "durationMinutes", "endTime"];
  const hasSchedule = scheduleKeys.some((k) => body[k] !== undefined);

  const id = await withTransaction(async (c) => {
    await assertOverlapProtection(c);
    const cur = await loadTicketForAdmin(c, admin, ticketId, false);
    if ((cur.status as string) === "in_progress" || (cur.status as string) === "completed") {
      throw new TicketError(409, "not_editable", "A task that has started can no longer be edited.");
    }
    if ((cur.status as string) === "cancelled") {
      throw new TicketError(409, "ticket_cancelled", "A cancelled task can no longer be edited.");
    }
    if (Number(cur.revision) !== expectedRevision) {
      throw new TicketError(409, "stale_revision", "This task was changed. Reload it and try again.", {
        current: { revision: Number(cur.revision), status: cur.status },
      });
    }

    // The Issue and the details (building, floor, apartment, caller): sent
    // fields replace the current ones; see resolveDetails for what is required.
    const currentDetails: TicketDetails = {
      issue: String(cur.description),
      area: detail(cur.area),
      street: detail(cur.street),
      building: detail(cur.building),
      floor: detail(cur.floor),
      apartment: detail(cur.apartment),
      callerName: detail(cur.caller_name),
      callerPhone: detail(cur.caller_phone),
    };
    const nextDetails = resolveDetails(body, currentDetails);
    const description = nextDetails.issue;
    const descriptionChanged = (Object.keys(currentDetails) as Array<keyof TicketDetails>).some(
      (k) => nextDetails[k] !== currentDetails[k],
    );

    let nextStaffId = Number(cur.staff_id);
    let nextDate = String(cur.scheduled_date).slice(0, 10);
    let nextStart = new Date(cur.scheduled_start as string);
    let nextEnd = new Date(cur.scheduled_end as string);
    let newMember: MemberRow | null = null;
    let scheduleChanged = false;
    let members = new Map<number, MemberRow>();

    if (hasSchedule) {
      // A schedule change always carries the complete new schedule.
      const staffRaw = Number(body.staffId);
      if (!Number.isInteger(staffRaw) || staffRaw <= 0) throw badField("invalid_staff", "Choose a staff member.");
      if (body.date === undefined || body.startTime === undefined) {
        throw badField("schedule_incomplete", "Give the date, the start time and a duration or end time.");
      }
      const resolved = await checkedSchedule(c, body);
      const memberIds = Array.from(new Set([Number(cur.staff_id), staffRaw])).sort((a, b) => a - b);
      const locked = await c.query(
        `SELECT u.id, u.name, u.role, u.removed_at, u.is_active, u.department_id,
                d.status AS department_status
         FROM users u LEFT JOIN departments d ON d.id = u.department_id
         WHERE u.id = ANY($1::int[])
         ORDER BY u.id
         FOR UPDATE OF u`,
        [memberIds],
      );
      members = new Map(locked.rows.map((m) => [Number(m.id), m as MemberRow]));
      newMember = members.get(staffRaw) ?? null;
      if (!newMember) throw new TicketError(404, "staff_not_found", "Staff member not found.");
      requireStaffInScope(admin, newMember.department_id);
      if (!memberCanWork(newMember)) {
        throw new TicketError(409, "staff_unavailable", "Tasks cannot be assigned to this staff member right now.");
      }
      nextStaffId = staffRaw;
      nextDate = String(body.date).trim();
      nextStart = resolved.start;
      nextEnd = resolved.end;
      scheduleChanged =
        nextStaffId !== Number(cur.staff_id) ||
        nextDate !== String(cur.scheduled_date).slice(0, 10) ||
        nextStart.getTime() !== new Date(cur.scheduled_start as string).getTime() ||
        nextEnd.getTime() !== new Date(cur.scheduled_end as string).getTime();
    }

    if (!scheduleChanged && !descriptionChanged) {
      return ticketId; // nothing to record
    }

    // Lock the ticket only after the member rows, always in that order.
    const lockedCur = await loadTicketForAdmin(c, admin, ticketId, true);
    if (Number(lockedCur.revision) !== expectedRevision) {
      throw new TicketError(409, "stale_revision", "This task was changed. Reload it and try again.", {
        current: { revision: Number(lockedCur.revision), status: lockedCur.status },
      });
    }

    const previous = assignmentSnapshot(lockedCur);
    const memberChanged = nextStaffId !== Number(lockedCur.staff_id);
    const dayChanged = nextDate !== String(lockedCur.scheduled_date).slice(0, 10);
    let seq = Number(lockedCur.seq);
    if (memberChanged || dayChanged) seq = await allocateSeq(c, nextStaffId, nextDate);

    let status = String(lockedCur.status);
    if (scheduleChanged) {
      const busy = await memberIsBusy(c, nextStaffId, ticketId);
      const now = Date.now();
      status = deriveStatus(nextStart.getTime() <= now, nextEnd.getTime() <= now, busy);
    }

    const conflict = await overlappingTicket(c, nextStaffId, nextStart, nextEnd, ticketId);
    if (conflict) throw overlapError(conflict);

    // An unstarted ticket belongs to the member's current department.
    const currentMember = members.get(Number(lockedCur.staff_id));
    const departmentId =
      memberChanged && newMember
        ? (newMember.department_id as number)
        : currentMember?.department_id ?? Number(lockedCur.department_id);

    await inSavepoint(c, async () => {
      try {
        await c.query(
          `UPDATE task_tickets
           SET staff_id = $2, department_id = $3, seq = $4, description = $5,
               scheduled_start = $6, scheduled_end = $7, status = $8,
               building = $10, floor = $11, apartment = $12, caller_name = $13, caller_phone = $14,
               area = $15, street = $16,
               revision = revision + 1, updated_by = $9, updated_at = now()
           WHERE id = $1`,
          [
            ticketId, nextStaffId, departmentId, seq, description, nextStart, nextEnd, status, admin.sub,
            nextDetails.building, nextDetails.floor, nextDetails.apartment, nextDetails.callerName, nextDetails.callerPhone,
            nextDetails.area, nextDetails.street,
          ],
        );
      } catch (e) {
        return mapWriteError(c, e, nextStaffId, nextStart, nextEnd, ticketId);
      }
    });

    const next = {
      ...previous,
      staffId: nextStaffId,
      staffName: memberChanged && newMember ? newMember.name : previous.staffName,
      departmentId,
      seq,
      scheduledDate: nextDate,
      scheduledStart: nextStart.toISOString(),
      scheduledEnd: nextEnd.toISOString(),
      description,
      area: nextDetails.area,
      street: nextDetails.street,
      building: nextDetails.building,
      floor: nextDetails.floor,
      apartment: nextDetails.apartment,
      callerName: nextDetails.callerName,
      callerPhone: nextDetails.callerPhone,
      status,
    };
    const actor = { id: admin.sub, role: admin.role };
    const notifications: Array<{ userIds: number[]; type: PushNotificationType; title: string; body: string; eventId: number }> = [];
    const span = kuwaitSpan(nextStart, nextEnd);
    if (scheduleChanged && (memberChanged || dayChanged)) {
      const eventId = await recordTicketEvent(c, ticketId, memberChanged ? "reassigned" : "rescheduled", previous, next, actor);
      if (memberChanged) {
        // The new member learns about the task; the previous one learns it
        // is no longer theirs. Unrelated staff are never notified.
        notifications.push({
          userIds: [nextStaffId],
          type: "task_assigned",
          title: "New Task Assigned",
          body: `Task #${seq} · ${span} (Kuwait)`,
          eventId,
        });
        notifications.push({
          userIds: [Number(lockedCur.staff_id)],
          type: "task_reassigned_removed",
          title: "Task Assignment Updated",
          body: `Task #${previous.seq} is no longer assigned to you`,
          eventId,
        });
      } else {
        notifications.push({
          userIds: [nextStaffId],
          type: "task_rescheduled",
          title: "Task Rescheduled",
          body: `Task #${seq} · now ${span} (Kuwait)`,
          eventId,
        });
      }
    } else if (scheduleChanged) {
      // Same member, same day: only the time moved.
      const eventId = await recordTicketEvent(c, ticketId, "edited_time", previous, next, actor);
      notifications.push({
        userIds: [nextStaffId],
        type: "task_time_updated",
        title: "Task Time Updated",
        body: `Task #${seq} · now ${span} (Kuwait)`,
        eventId,
      });
    }
    if (descriptionChanged) {
      const eventId = await recordTicketEvent(
        c,
        ticketId,
        "edited_description",
        {
          description: String(lockedCur.description),
          area: detail(lockedCur.area),
          street: detail(lockedCur.street),
          building: detail(lockedCur.building),
          floor: detail(lockedCur.floor),
          apartment: detail(lockedCur.apartment),
          callerName: detail(lockedCur.caller_name),
          callerPhone: detail(lockedCur.caller_phone),
        },
        {
          description,
          area: nextDetails.area,
          street: nextDetails.street,
          building: nextDetails.building,
          floor: nextDetails.floor,
          apartment: nextDetails.apartment,
          callerName: nextDetails.callerName,
          callerPhone: nextDetails.callerPhone,
        },
        actor,
      );
      notifications.push({
        userIds: [nextStaffId],
        type: "task_details_updated",
        title: "Task Details Updated",
        body: `Task #${seq} — the task instructions were updated`,
        eventId,
      });
    }
    await queueTicketNotifications(c, notifications, ticketId);
    return ticketId;
  });

  after(() => flushOutbox().catch(() => undefined));

  return getTicket(admin, id);
}

export async function cancelTicket(
  admin: AdminPayload,
  ticketId: number,
  reason: unknown,
): Promise<TicketView> {
  if (reason != null && typeof reason !== "string") throw badField("invalid_reason", "The reason must be text.");
  const trimmed = typeof reason === "string" ? reason.trim().slice(0, 500) : "";

  await withTransaction(async (c) => {
    await assertOverlapProtection(c);
    const cur = await loadTicketForAdmin(c, admin, ticketId, true);
    const status = String(cur.status);
    if (status === "cancelled") return; // already cancelled: nothing to record
    if (status === "in_progress" || status === "completed") {
      throw new TicketError(409, "not_cancellable", "A task that has started can no longer be cancelled.");
    }
    await c.query(
      `UPDATE task_tickets
       SET status = 'cancelled', cancellation_reason = $2, cancelled_by = $3,
           revision = revision + 1, updated_by = $3, updated_at = now()
       WHERE id = $1`,
      [ticketId, trimmed || null, admin.sub],
    );
    const eventId = await recordTicketEvent(
      c,
      ticketId,
      "cancelled",
      { status },
      { status: "cancelled", reason: trimmed || null },
      { id: admin.sub, role: admin.role },
    );
    // Only the member whose task it was is notified.
    await queueTicketNotifications(
      c,
      [{
        userIds: [Number(cur.staff_id)],
        type: "task_cancelled",
        title: "Task Cancelled",
        body: `Task #${Number(cur.seq)} on ${String(cur.scheduled_date).slice(0, 10)} was cancelled`,
        eventId,
      }],
      ticketId,
    );
  });
  after(() => flushOutbox().catch(() => undefined));
  return getTicket(admin, ticketId);
}

/* ------------------------------------------------------------------ */
/* Admin: reads                                                        */
/* ------------------------------------------------------------------ */

export interface TicketFilter {
  scope: DepartmentScope;
  date?: string | null;
  staffId?: number | null;
  /** One status, or "open" for the four statuses that occupy the member's time. */
  status?: string | null;
  search?: string | null;
  limit?: number;
}

export interface TicketPage {
  tickets: TicketView[];
  kuwaitDate: string;
  serverTime: string;
}

function scoped(q: Params, scope: DepartmentScope): string {
  if (scope.all) return "";
  return ` AND ${TICKET_DEPARTMENT_SQL} = ${q.add(scope.departmentId)}`;
}

export async function listTickets(filter: TicketFilter): Promise<TicketPage> {
  await refreshTicketStatuses(pool);
  const q = new Params();
  let where = " WHERE TRUE";
  if (filter.date) {
    if (!isIsoDate(filter.date)) throw badField("invalid_date", "Choose a valid date.");
    where += ` AND t.scheduled_date = ${q.add(filter.date)}::date`;
  }
  if (filter.staffId) {
    where += ` AND t.staff_id = ${q.add(filter.staffId)}`;
  }
  if (filter.status) {
    where +=
      filter.status === "open"
        ? ` AND t.status IN (${OPEN_LIST})`
        : ` AND t.status = ${q.add(filter.status)}`;
  }
  if (filter.search) {
    const term = filter.search.trim().slice(0, 100);
    if (/^\d{1,6}$/.test(term)) {
      const p = q.add(Number(term));
      const like = q.add(`%${term.replace(/[\\%_]/g, "\\$&")}%`);
      where += ` AND (t.seq = ${p} OR ${SEARCH_TEXT_MATCH(like)})`;
    } else if (term) {
      where += ` AND ${SEARCH_TEXT_MATCH(q.add(`%${term.replace(/[\\%_]/g, "\\$&")}%`))}`;
    }
  }
  where += scoped(q, filter.scope);
  const limit = Math.min(Math.max(filter.limit ?? 500, 1), 1000);
  // The two reads are independent: send them together (one round trip).
  const [res, now] = await Promise.all([
    pool.query(
      `${TICKET_SELECT}${where} ORDER BY t.scheduled_start, t.seq, t.id LIMIT ${q.add(limit)}`,
      q.values,
    ),
    pool.query(`SELECT (now() AT TIME ZONE 'Asia/Kuwait')::date::text AS day, now() AS now`),
  ]);
  return {
    tickets: res.rows.map(toTicketView),
    kuwaitDate: String(now.rows[0].day),
    serverTime: new Date(now.rows[0].now as string).toISOString(),
  };
}

export interface TicketSummary {
  kuwaitDate: string;
  scheduled: number;
  inProgress: number;
  delayed: number;
  overdue: number;
  /** delayed + overdue */
  needsAttention: number;
}

export async function ticketSummary(scope: DepartmentScope, date?: string | null): Promise<TicketSummary> {
  await refreshTicketStatuses(pool);
  const q = new Params();
  let where = " WHERE TRUE";
  if (date) {
    if (!isIsoDate(date)) throw badField("invalid_date", "Choose a valid date.");
    where += ` AND t.scheduled_date = ${q.add(date)}::date`;
  }
  where += scoped(q, scope);
  // Independent reads, sent together (one round trip instead of two).
  const [res, today] = await Promise.all([
    pool.query(
      `SELECT t.status, count(*)::int AS n
       FROM task_tickets t JOIN users u ON u.id = t.staff_id${where}
       GROUP BY t.status`,
      q.values,
    ),
    pool.query(`SELECT (now() AT TIME ZONE 'Asia/Kuwait')::date::text AS day`),
  ]);
  const counts: Record<string, number> = {};
  for (const r of res.rows) counts[String(r.status)] = Number(r.n);
  const delayed = counts.delayed ?? 0;
  const overdue = counts.overdue ?? 0;
  return {
    kuwaitDate: String(today.rows[0].day),
    scheduled: counts.scheduled ?? 0,
    inProgress: counts.in_progress ?? 0,
    delayed,
    overdue,
    needsAttention: delayed + overdue,
  };
}

export interface StaffSchedule {
  date: string;
  staff: { id: number; name: string; departmentId: number | null };
  tickets: TicketView[];
  nextSeq: number;
}

/** One member's day — the timeline behind the assignment dialog. */
export async function scheduleFor(admin: AdminPayload, staffId: number, date: string): Promise<StaffSchedule> {
  if (!isIsoDate(date)) throw badField("invalid_date", "Choose a valid date.");
  await refreshTicketStatuses(pool);
  const member = await pool.query(
    `SELECT u.id, u.name, u.department_id, d.name AS department_name
     FROM users u LEFT JOIN departments d ON d.id = u.department_id
     WHERE u.id = $1`,
    [staffId],
  );
  const m = member.rows[0];
  if (!m) throw new TicketError(404, "staff_not_found", "Staff member not found.");
  requireStaffInScope(admin, m.department_id == null ? null : Number(m.department_id));
  const res = await pool.query(
    `${TICKET_SELECT} WHERE t.staff_id = $1 AND t.scheduled_date = $2::date ORDER BY t.scheduled_start, t.seq`,
    [staffId, date],
  );
  const [next, day] = await Promise.all([
    peekNextSeq(pool, staffId, date),
    pool.query(`SELECT (now() AT TIME ZONE 'Asia/Kuwait')::date::text AS day`),
  ]);
  return {
    date,
    staff: { id: Number(m.id), name: String(m.name), departmentId: m.department_id == null ? null : Number(m.department_id) },
    tickets: res.rows.map(toTicketView),
    nextSeq: next,
  };
}

export interface TicketEventView {
  id: number;
  eventType: string;
  actorId: number | null;
  actorName: string | null;
  actorRole: string | null;
  previous: Record<string, unknown>;
  next: Record<string, unknown>;
  createdAt: string;
}

export async function ticketHistory(admin: AdminPayload, ticketId: number): Promise<TicketEventView[]> {
  await loadTicketForAdmin(pool, admin, ticketId, false);
  const res = await pool.query(
    `SELECT e.id, e.event_type, e.actor_id, a.name AS actor_name, e.actor_role,
            e.previous, e.next, e.created_at
     FROM task_ticket_events e LEFT JOIN users a ON a.id = e.actor_id
     WHERE e.ticket_id = $1
     ORDER BY e.id`,
    [ticketId],
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    eventType: String(r.event_type),
    actorId: r.actor_id == null ? null : Number(r.actor_id),
    actorName: r.actor_name == null ? null : String(r.actor_name),
    actorRole: r.actor_role == null ? null : String(r.actor_role),
    previous: (r.previous ?? {}) as Record<string, unknown>,
    next: (r.next ?? {}) as Record<string, unknown>,
    createdAt: iso(r.created_at),
  }));
}
