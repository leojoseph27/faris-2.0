import pool from "@/lib/db";
import type { DepartmentScope } from "@/lib/adminGuard";
import { greetingFor, kuwaitToday, type Greeting, type Queryable } from "@/lib/kuwaitTime";
import { consumeVerification } from "@/lib/staffPin";
import {
  STARTABLE_LIST,
  TicketError,
  loadTicket,
  lockMember,
  memberCanWork,
  memberIsBusy,
  recordTicketEvent,
  refreshTicketStatuses,
  staffTicketsForDay,
  toTicketView,
  withTransaction,
  type TicketView,
} from "@/lib/tickets";

/**
 * The staff side of task tickets: check-in, session, start and end.
 *
 * Every function here is called only after lib/staffAuth has resolved the
 * member from the httpOnly session cookie — the browser never names the
 * member. Check-in and task start additionally need a single-use
 * face-verification token for exactly that operation (lib/faceTokens).
 */

export interface SessionMember {
  userId: number;
  checkinId: number;
}

export interface Location {
  lat: number;
  lng: number;
  accuracy?: number;
}

/** A GPS fix: finite numbers in range, stored to six decimals (about 0.1 m). */
export function parseLocation(value: unknown): Location | null {
  if (!value || typeof value !== "object") return null;
  const { lat, lng, accuracy } = value as Record<string, unknown>;
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const out: Location = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
  if (typeof accuracy === "number" && Number.isFinite(accuracy) && accuracy >= 0) {
    out.accuracy = Math.round(accuracy);
  }
  return out;
}

function tokenError(code: string, action: string): TicketError {
  if (code === "used") {
    return new TicketError(400, "token_used", `This verification was already used. Verify again to ${action}.`);
  }
  if (code === "expired") {
    return new TicketError(400, "token_expired", `The verification expired. Verify again to ${action}.`);
  }
  if (code === "member") {
    return new TicketError(403, "token_member", "This verification does not belong to the signed-in member.");
  }
  if (code === "purpose") {
    return new TicketError(403, "token_purpose", "This verification is for a different action.");
  }
  if (code === "task") {
    return new TicketError(403, "token_task", "This verification is bound to a different task.");
  }
  if (code === "pin_missing" || code === "face_missing") {
    return new TicketError(403, "pin_missing", "Enter your PIN and verify your face first.");
  }
  return new TicketError(400, "token_invalid", `Enter your PIN and verify your face to ${action}.`);
}

/* ------------------------------------------------------------------ */
/* Check-in and session                                                */
/* ------------------------------------------------------------------ */

export interface CheckInResult {
  userId: number;
  checkinId: number;
  name: string;
  departmentId: number | null;
  checkedInAt: string;
  expiresAt: string;
}

/**
 * Records a check-in. Only a valid, unused "check_in" token of the member
 * and a location fix can create the row; anything else leaves no record.
 * A member has one open check-in: an earlier one (any device) is closed as
 * "reauthenticated", and a different member's session on this device is
 * closed as "account_switch".
 */
export async function checkIn(input: {
  token: unknown;
  location: unknown;
  /** The session this device held before the check-in, if it was still valid. */
  previous: { userId: number; checkinId: number } | null;
}): Promise<CheckInResult> {
  const location = parseLocation(input.location);
  if (!location) {
    throw new TicketError(400, "location_required", "A location fix is required to check in.");
  }
  return withTransaction(async (c) => {
    // Two-step identity: a combined PIN+face authorization (PIN step first,
    // then the face match of the same member). A face-only or legacy token
    // is refused — check-in is a sensitive action.
    const token = await consumeVerification(c, input.token, "check_in");
    if (!token.ok) throw tokenError(token.code, "check in");

    const member = await lockMember(c, token.userId);
    if (!member || !memberCanWork(member)) {
      throw new TicketError(401, "account_unavailable", "This account cannot use the staff app.");
    }
    await c.query(
      `UPDATE staff_checkins SET signed_out_at = now(), signout_reason = 'reauthenticated'
       WHERE user_id = $1 AND signed_out_at IS NULL`,
      [member.id],
    );
    if (input.previous && input.previous.userId !== member.id) {
      await c.query(
        `UPDATE staff_checkins SET signed_out_at = now(), signout_reason = 'account_switch'
         WHERE id = $1 AND user_id = $2 AND signed_out_at IS NULL`,
        [input.previous.checkinId, input.previous.userId],
      );
    }
    const res = await c.query(
      `INSERT INTO staff_checkins (user_id, location, session_expires_at, verification_id)
       VALUES ($1, $2::jsonb, now() + interval '24 hours', $3)
       RETURNING id, checked_in_at, session_expires_at`,
      [member.id, JSON.stringify(location), token.verificationId],
    );
    const row = res.rows[0];
    return {
      userId: member.id,
      checkinId: Number(row.id),
      name: member.name,
      departmentId: member.department_id,
      checkedInAt: new Date(row.checked_in_at as string).toISOString(),
      expiresAt: new Date(row.session_expires_at as string).toISOString(),
    };
  });
}

export interface StaffSessionView {
  user: { id: number; name: string; departmentId: number | null };
  checkin: { id: number; checkedInAt: string; expiresAt: string };
  /** By the clock in Kuwait. */
  greeting: Greeting;
  /** Today in Kuwait, YYYY-MM-DD. */
  kuwaitDate: string;
  serverTime: string;
  /** The member's running task, or the most recently started one, if any. */
  lastTask: {
    id: number;
    status: "active" | "completed";
    taskNumber: string | null;
    startedAt: string;
    endedAt: string | null;
    endedByAdmin: boolean;
    ticketId: number | null;
  } | null;
  /** The member's tickets for today in Kuwait, in schedule order. */
  tickets: TicketView[];
}

/** Everything the staff app needs to rebuild its screen after a reload. */
export async function staffSessionView(staff: SessionMember): Promise<StaffSessionView> {
  await refreshTicketStatuses(pool);
  const [user, checkin, last, todayRes] = await Promise.all([
    pool.query(`SELECT id, name, department_id FROM users WHERE id = $1`, [staff.userId]),
    pool.query(
      `SELECT id, checked_in_at, session_expires_at FROM staff_checkins WHERE id = $1`,
      [staff.checkinId],
    ),
    pool.query(
      `SELECT k.id, k.status, k.task_number, k.start_time, k.end_time, k.ended_by_admin_id, k.ticket_id
       FROM tasks k WHERE k.labor_id = $1
       ORDER BY (k.status = 'active') DESC, k.start_time DESC, k.id DESC
       LIMIT 1`,
      [staff.userId],
    ),
    kuwaitToday(pool),
  ]);
  const u = user.rows[0];
  const c = checkin.rows[0];
  if (!u || !c) throw new TicketError(401, "invalid_session", "Your session is no longer valid.");
  const views = await staffTicketsForDay(pool, staff.userId, todayRes);
  const t = last.rows[0];
  const now = new Date();
  return {
    user: { id: Number(u.id), name: String(u.name), departmentId: u.department_id == null ? null : Number(u.department_id) },
    checkin: {
      id: Number(c.id),
      checkedInAt: new Date(c.checked_in_at as string).toISOString(),
      expiresAt: new Date(c.session_expires_at as string).toISOString(),
    },
    greeting: greetingFor(now),
    kuwaitDate: todayRes,
    serverTime: now.toISOString(),
    lastTask: t
      ? {
          id: Number(t.id),
          status: t.status === "active" ? "active" : "completed",
          taskNumber: t.task_number == null ? null : String(t.task_number),
          startedAt: new Date(t.start_time as string).toISOString(),
          endedAt: t.end_time == null ? null : new Date(t.end_time as string).toISOString(),
          endedByAdmin: t.ended_by_admin_id != null,
          ticketId: t.ticket_id == null ? null : Number(t.ticket_id),
        }
      : null,
    tickets: views,
  };
}

/** Closes the session. Refused while a task is running — end it first. */
export async function signOutStaff(staff: SessionMember): Promise<void> {
  await withTransaction(async (c) => {
    const member = await lockMember(c, staff.userId);
    if (member && (await memberIsBusy(c, staff.userId, null))) {
      throw new TicketError(409, "task_active", "End the running task before signing out.");
    }
    await c.query(
      `UPDATE staff_checkins SET signed_out_at = now(), signout_reason = 'signout'
       WHERE id = $1 AND user_id = $2 AND signed_out_at IS NULL`,
      [staff.checkinId, staff.userId],
    );
  });
}

/* ------------------------------------------------------------------ */
/* Start and end                                                       */
/* ------------------------------------------------------------------ */

/**
 * Starts a ticket: one transaction, in this order —
 *   1. lock the member's row;
 *   2. the ticket is the member's, unstarted, on its own Kuwait day and
 *      unchanged since it was shown (revision);
 *   3. consume an unused "task_start" token of this member;
 *   4. the member has no other running task;
 *   5. insert the task with the ticket's number and mark the ticket started.
 * A failure at any point rolls everything back, including the token.
 */
export async function startTicket(
  staff: SessionMember,
  input: { ticketId: unknown; token: unknown; location: unknown; expectedRevision: unknown },
): Promise<{ ticket: TicketView; task: { id: number; taskNumber: string; startTime: string } }> {
  const ticketId = Number(input.ticketId);
  if (!Number.isInteger(ticketId) || ticketId <= 0) {
    throw new TicketError(404, "ticket_not_found", "Task not found.");
  }
  const expectedRevision = Number(input.expectedRevision);
  if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
    throw new TicketError(400, "revision_required", "Reload the task list, then start the task.");
  }
  const location = parseLocation(input.location);
  if (!location) {
    throw new TicketError(400, "location_required", "A location fix is required to start a task.");
  }

  return withTransaction(async (c) => {
    const member = await lockMember(c, staff.userId);
    if (!member || !memberCanWork(member)) {
      throw new TicketError(401, "account_unavailable", "This account cannot use the staff app.");
    }
    const cur = await c.query(
      `SELECT t.id, t.staff_id, t.seq, t.status, t.revision, t.department_id,
              t.scheduled_date::text AS scheduled_date
       FROM task_tickets t WHERE t.id = $1
       FOR UPDATE OF t`,
      [ticketId],
    );
    const t = cur.rows[0];
    if (!t || Number(t.staff_id) !== staff.userId) {
      throw new TicketError(404, "ticket_not_found", "Task not found.");
    }
    const status = String(t.status);
    if (status === "in_progress") throw new TicketError(409, "already_started", "This task was already started.");
    if (status === "completed") throw new TicketError(409, "already_completed", "This task is already completed.");
    if (status === "cancelled") throw new TicketError(409, "ticket_cancelled", "This task was cancelled.");
    const today = await kuwaitToday(c);
    if (String(t.scheduled_date) !== today) {
      throw new TicketError(409, "not_today", "This task can only be started on its scheduled day.");
    }
    if (Number(t.revision) !== expectedRevision) {
      throw new TicketError(409, "stale_revision", "This task was changed. Reload the list, then start it.", {
        current: { revision: Number(t.revision), status },
      });
    }

    // The verification comes before the busy check: a replayed, foreign or
    // expired token is reported as such, whatever else is true. A valid token
    // is not consumed when the start is refused below (the transaction rolls back).
    // Two-step identity: combined PIN+face authorization for THIS member.
    const token = await consumeVerification(c, input.token, "task_start", staff.userId);
    if (!token.ok) throw tokenError(token.code, "start the task");

    if (await memberIsBusy(c, staff.userId, ticketId)) {
      throw new TicketError(409, "member_busy", "Finish the running task first.");
    }

    const departmentId = member.department_id as number;
    const ins = await c.query(
      `INSERT INTO tasks (labor_id, status, start_location, start_time, task_number, department_id, ticket_id, start_verification_id)
       VALUES ($1, 'active', $2::jsonb, now(), $3, $4, $5, $6)
       RETURNING id, start_time`,
      [staff.userId, JSON.stringify({ lat: location.lat, lng: location.lng }), String(t.seq), departmentId, ticketId, token.verificationId],
    );
    const task = ins.rows[0];
    const upd = await c.query(
      `UPDATE task_tickets
       SET status = 'in_progress', department_id = $2, revision = revision + 1,
           updated_by = $3, updated_at = now()
       WHERE id = $1 AND revision = $4 AND status IN (${STARTABLE_LIST})`,
      [ticketId, departmentId, staff.userId, expectedRevision],
    );
    if (!upd.rowCount) {
      throw new TicketError(409, "stale_revision", "This task was changed. Reload the list, then start it.");
    }
    await recordTicketEvent(
      c,
      ticketId,
      "started",
      { status, departmentId: t.department_id == null ? null : Number(t.department_id) },
      { status: "in_progress", taskId: Number(task.id), taskNumber: String(t.seq), departmentId },
      { id: staff.userId, role: "staff" },
    );
    const full = await loadTicket(c, ticketId);
    return {
      ticket: toTicketView(full as Record<string, unknown>),
      task: {
        id: Number(task.id),
        taskNumber: String(t.seq),
        startTime: new Date(task.start_time as string).toISOString(),
      },
    };
  });
}

/**
 * Marks the ticket of a task as completed. Called inside the transaction
 * that ends the task — by the member's own End or by the Superadmin's stop —
 * so the ticket always carries the stored end time. Idempotent: a ticket
 * that is already completed is left untouched.
 */
export async function completeTicketForTask(
  q: Queryable,
  taskId: number,
  endedAt: Date,
  actor: { id: number | null; role: string } | null,
  extra: Record<string, unknown> = {},
): Promise<boolean> {
  const cur = await q.query(
    `SELECT id, status FROM task_tickets
     WHERE id = (SELECT ticket_id FROM tasks WHERE id = $1)
     FOR UPDATE`,
    [taskId],
  );
  const t = cur.rows[0];
  if (!t || t.status !== "in_progress") return false;
  await q.query(
    `UPDATE task_tickets
     SET status = 'completed', revision = revision + 1, updated_by = $2, updated_at = now()
     WHERE id = $1`,
    [t.id, actor?.id ?? null],
  );
  await recordTicketEvent(
    q,
    Number(t.id),
    "completed",
    { status: "in_progress" },
    { status: "completed", taskId, endedAt: endedAt.toISOString(), endedByAdminId: actor?.role === "superadmin" ? actor.id : null, ...extra },
    actor,
  );
  return true;
}

/** Ends a running task from the member's device and completes its ticket. */
export async function endTicketTask(
  staff: SessionMember,
  taskId: number,
  locationValue: unknown,
  verificationToken?: unknown,
): Promise<{ taskId: number; endedAt: string }> {
  const taskIdNum = Number(taskId);
  if (!Number.isInteger(taskIdNum) || taskIdNum <= 0) {
    throw new TicketError(404, "task_not_found", "Task not found.");
  }
  const location = parseLocation(locationValue);
  if (!location) {
    throw new TicketError(400, "location_required", "A location fix is required to end a task.");
  }
  return withTransaction(async (c) => {
    const cur = await c.query(
      `SELECT id, labor_id, status, end_time, ended_by_admin_id FROM tasks WHERE id = $1 FOR UPDATE`,
      [taskIdNum],
    );
    const t = cur.rows[0];
    if (!t || Number(t.labor_id) !== staff.userId) {
      throw new TicketError(404, "task_not_found", "Task not found.");
    }
    if (t.status !== "active") {
      // Ended before — by this device or by the Superadmin. Never overwritten.
      throw new TicketError(409, "already_ended", "This task has already ended.", {
        endedAt: t.end_time == null ? null : new Date(t.end_time as string).toISOString(),
        endedByAdmin: t.ended_by_admin_id != null,
      });
    }
    // Ending the member's OWN running task is authorised by the open
    // session (created by face+PIN at check-in; the session cookie is
    // re-validated on every request) — no second identity flow. The token
    // stays OPTIONAL for compatibility: a client that still sends one has
    // it fully validated (purpose, member, task, single-use) and bound as
    // end_verification_id; without one the end records no verification.
    // Ownership and the active-status check below remain mandatory either
    // way, and the row lock makes a duplicate end impossible.
    let verificationId: number | null = null;
    if (verificationToken != null && verificationToken !== "") {
      const token = await consumeVerification(c, verificationToken, "end_task", staff.userId, taskIdNum);
      if (!token.ok) throw tokenError(token.code, "end the task");
      verificationId = token.verificationId;
    }
    const upd = await c.query(
      `UPDATE tasks SET status = 'completed', end_location = $2::jsonb, end_time = now(),
         end_verification_id = $3
       WHERE id = $1
       RETURNING end_time`,
      [taskIdNum, JSON.stringify({ lat: location.lat, lng: location.lng }), verificationId],
    );
    const endedAt = new Date(upd.rows[0].end_time as string);
    await completeTicketForTask(c, taskIdNum, endedAt, { id: staff.userId, role: "staff" });
    return { taskId: taskIdNum, endedAt: endedAt.toISOString() };
  });
}

/* ------------------------------------------------------------------ */
/* Admin: who is checked in                                            */
/* ------------------------------------------------------------------ */

export type CheckinStatus = "checked_in" | "signed_out" | "not_checked_in";

export interface CheckinRecordView {
  id: number;
  /** The check-in's own PIN+face verification (null for check-ins that predate it). */
  verificationId: number | null;
  /** True only when that verification belongs to the same member, is a check-in verification and saved an image. */
  hasCapture: boolean;
  checkedInAt: string;
  signedOutAt: string | null;
  signoutReason: string | null;
  expiresAt: string;
  location: unknown;
}

export interface StaffCheckinView {
  userId: number;
  name: string;
  departmentId: number | null;
  departmentName: string | null;
  status: CheckinStatus;
  checkin: {
    id: number;
    /** The PIN+face verification that authorized this check-in (evidence). */
    verificationId: number | null;
    checkedInAt: string;
    signedOutAt: string | null;
    signoutReason: string | null;
    expiresAt: string;
    location: unknown;
  } | null;
  /**
   * EVERY check-in of the member whose session overlaps the day, newest
   * first (`checkin` above is the first of these). Each record carries its
   * OWN verification, so the Admin can show the exact ID capture of that
   * particular check-in and never another one's.
   */
  checkins: CheckinRecordView[];
  /** The member's tickets for the selected day. */
  tasks: {
    total: number;
    completed: number;
    inProgress: number;
    open: number;
    /** Numbers of the day's tickets that were not cancelled, in schedule order. */
    seqs: number[];
  };
}

/** Every active staff member in scope with their check-in state for one Kuwait day. */
export async function checkinsForDay(scope: DepartmentScope, date: string): Promise<StaffCheckinView[]> {
  const params: unknown[] = [date];
  let scopeSql = "";
  if (!scope.all) {
    params.push(scope.departmentId);
    scopeSql = ` AND u.department_id = $2`;
  }
  const res = await pool.query(
    `SELECT u.id, u.name, u.department_id, d.name AS department_name,
            c.id AS checkin_id, c.verification_id AS checkin_verification_id,
            c.checked_in_at, c.signed_out_at, c.signout_reason,
            c.session_expires_at, c.location,
            s.task_total, s.task_completed, s.task_in_progress, s.task_open, s.task_seqs
     FROM users u
     LEFT JOIN departments d ON d.id = u.department_id
     LEFT JOIN LATERAL (
       SELECT id, verification_id, checked_in_at, signed_out_at, signout_reason, session_expires_at, location
       FROM staff_checkins c
       WHERE c.user_id = u.id
         -- the session must OVERLAP the queried Kuwait day: started before
         -- its end, and either still open or signed out after its start.
         AND c.checked_in_at < (($1::date + TIME '00:00') AT TIME ZONE 'Asia/Kuwait')
             + interval '24 hours'
         AND (c.signed_out_at IS NULL
              OR c.signed_out_at >= (($1::date + TIME '00:00') AT TIME ZONE 'Asia/Kuwait'))
       ORDER BY c.checked_in_at DESC
       LIMIT 1
     ) c ON TRUE
     LEFT JOIN LATERAL (
       SELECT count(*)::int AS task_total,
              count(*) FILTER (WHERE t.status = 'completed')::int AS task_completed,
              count(*) FILTER (WHERE t.status = 'in_progress')::int AS task_in_progress,
              count(*) FILTER (WHERE t.status IN ('scheduled', 'delayed', 'overdue'))::int AS task_open,
              coalesce(jsonb_agg(t.seq ORDER BY t.scheduled_start, t.seq)
                         FILTER (WHERE t.status <> 'cancelled'), '[]'::jsonb) AS task_seqs
       FROM task_tickets t
       WHERE t.staff_id = u.id AND t.scheduled_date = $1::date
     ) s ON TRUE
     WHERE u.role = 'labor' AND u.removed_at IS NULL${scopeSql}
     ORDER BY lower(u.name), u.id`,
    params,
  );
  // Every check-in of the day (not just the latest) for the members listed.
  const userIds = res.rows.map((r) => Number(r.id));
  const records = new Map<number, CheckinRecordView[]>();
  if (userIds.length > 0) {
    const all = await pool.query(
      `SELECT c.id, c.user_id, c.verification_id, c.checked_in_at, c.signed_out_at, c.signout_reason,
              c.session_expires_at, c.location,
              (v.id IS NOT NULL AND v.evidence_path IS NOT NULL) AS has_capture
       FROM staff_checkins c
       -- The capture counts only when the verification is the member's own
       -- check-in verification: a mismatched row is treated as "no capture".
       LEFT JOIN staff_verifications v
         ON v.id = c.verification_id AND v.user_id = c.user_id AND v.purpose = 'check_in'
       WHERE c.user_id = ANY($2::int[])
         AND c.checked_in_at < (($1::date + TIME '00:00') AT TIME ZONE 'Asia/Kuwait') + interval '24 hours'
         AND (c.signed_out_at IS NULL
              OR c.signed_out_at >= (($1::date + TIME '00:00') AT TIME ZONE 'Asia/Kuwait'))
       ORDER BY c.checked_in_at DESC, c.id DESC`,
      [date, userIds],
    );
    for (const row of all.rows) {
      const list = records.get(Number(row.user_id)) ?? [];
      list.push({
        id: Number(row.id),
        verificationId: row.verification_id == null ? null : Number(row.verification_id),
        hasCapture: row.has_capture === true,
        checkedInAt: new Date(row.checked_in_at as string).toISOString(),
        signedOutAt: row.signed_out_at == null ? null : new Date(row.signed_out_at as string).toISOString(),
        signoutReason: row.signout_reason == null ? null : String(row.signout_reason),
        expiresAt: new Date(row.session_expires_at as string).toISOString(),
        location: row.location ?? null,
      });
      records.set(Number(row.user_id), list);
    }
  }
  return res.rows.map((r) => ({
    userId: Number(r.id),
    name: String(r.name),
    departmentId: r.department_id == null ? null : Number(r.department_id),
    departmentName: r.department_name == null ? null : String(r.department_name),
    checkins: records.get(Number(r.id)) ?? [],
    status:
      r.checkin_id == null ? "not_checked_in" : r.signed_out_at == null ? "checked_in" : "signed_out",
    checkin:
      r.checkin_id == null
        ? null
        : {
            id: Number(r.checkin_id),
            verificationId: r.checkin_verification_id == null ? null : Number(r.checkin_verification_id),
            checkedInAt: new Date(r.checked_in_at as string).toISOString(),
            signedOutAt: r.signed_out_at == null ? null : new Date(r.signed_out_at as string).toISOString(),
            signoutReason: r.signout_reason == null ? null : String(r.signout_reason),
            expiresAt: new Date(r.session_expires_at as string).toISOString(),
            location: r.location ?? null,
          },
    tasks: {
      total: Number(r.task_total ?? 0),
      completed: Number(r.task_completed ?? 0),
      inProgress: Number(r.task_in_progress ?? 0),
      open: Number(r.task_open ?? 0),
      seqs: (r.task_seqs as number[] | null) ?? [],
    },
  }));
}
