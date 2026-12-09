import { cookies } from "next/headers";
import { jwtVerify } from "jose";
import { NextResponse } from "next/server";
import pool from "@/lib/db";
import {
  canAccessDepartment,
  resolveAdmin,
  TASK_DEPARTMENT_SQL,
  type AdminPayload,
} from "@/lib/adminGuard";
import { STAFF_COOKIE } from "@/lib/staffSession";
import type { Queryable } from "@/lib/kuwaitTime";

/**
 * Who is calling a staff endpoint — and what may they reach.
 *
 * Staff identity is NEVER taken from the browser. It comes from the httpOnly
 * session cookie, and even a correctly signed cookie is not enough: every
 * request re-reads the check-in row and the account, so a signed-out session,
 * an expired session, a removed member or an archived department is refused
 * immediately.
 *
 *   - no cookie                                   → 401 no_session
 *   - bad signature, expired token, unknown row   → 401 invalid_session
 *   - check-in row closed or past its expiry      → 401 session_expired
 *   - removed / non-staff / inactive account or
 *     archived department                         → 401 account_unavailable
 *
 * Some endpoints also serve the Admin dashboard (media, reports). For those,
 * `resolveCaller()` accepts a valid admin session instead, and the access
 * helpers below apply one rule: the owner, or an Admin whose department can
 * reach the record. Anything else is "not found" (404) — the response never
 * reveals that somebody else's record exists.
 */

export type StaffAuthFailure =
  | "no_session"
  | "invalid_session"
  | "session_expired"
  | "account_unavailable";

export interface StaffIdentity {
  userId: number;
  checkinId: number;
  name: string;
  departmentId: number | null;
}

export type StaffAuthResult =
  | { ok: true; staff: StaffIdentity }
  | { ok: false; response: NextResponse; code: StaffAuthFailure };

export type Caller =
  | { kind: "staff"; staff: StaffIdentity }
  | { kind: "admin"; admin: AdminPayload };

function signingKey(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error("AUTH_SECRET is missing or too short (min 16 chars).");
  }
  return new TextEncoder().encode(secret);
}

function staffUnauthorized(code: StaffAuthFailure, message: string): NextResponse {
  return NextResponse.json({ error: message, code }, { status: 401 });
}

/** Closes an open check-in (its only permitted later write). */
export async function closeCheckin(
  q: Queryable,
  checkinId: number,
  reason: "signout" | "account_switch" | "session_expired" | "reauthenticated" | "account_removed" | "department_archived",
): Promise<boolean> {
  const res = await q.query(
    `UPDATE staff_checkins SET signed_out_at = now(), signout_reason = $2
     WHERE id = $1 AND signed_out_at IS NULL`,
    [checkinId, reason],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Closes every open check-in of a member (e.g. when the account is removed). */
export async function closeMemberCheckins(
  q: Queryable,
  userId: number,
  reason: "account_switch" | "reauthenticated" | "account_removed" | "department_archived",
): Promise<number> {
  const res = await q.query(
    `UPDATE staff_checkins SET signed_out_at = now(), signout_reason = $2
     WHERE user_id = $1 AND signed_out_at IS NULL`,
    [userId, reason],
  );
  return res.rowCount ?? 0;
}

export async function readStaffSessionToken(): Promise<string | null> {
  const store = await cookies();
  return store.get(STAFF_COOKIE)?.value ?? null;
}

/**
 * The member behind the session cookie, or a 401 response. The database is
 * consulted on every call; when the session is found dead its check-in row is
 * closed so the Admin check-in view shows the real state.
 */
export async function resolveStaff(): Promise<StaffAuthResult> {
  const token = await readStaffSessionToken();
  if (!token) {
    return { ok: false, code: "no_session", response: staffUnauthorized("no_session", "Not checked in.") };
  }

  let sub: number;
  let cid: number;
  try {
    const { payload } = await jwtVerify(token, signingKey());
    sub = Number(payload.sub);
    cid = Number(payload.cid);
  } catch {
    return { ok: false, code: "invalid_session", response: staffUnauthorized("invalid_session", "Your session is no longer valid.") };
  }
  if (!Number.isInteger(sub) || sub <= 0 || !Number.isInteger(cid) || cid <= 0) {
    return { ok: false, code: "invalid_session", response: staffUnauthorized("invalid_session", "Your session is no longer valid.") };
  }

  let row: Record<string, unknown> | undefined;
  try {
    const res = await pool.query(
      `SELECT c.id, c.user_id, c.session_expires_at, c.signed_out_at,
              u.name, u.role, u.removed_at, u.is_active, u.department_id,
              d.status AS department_status
       FROM staff_checkins c
       JOIN users u ON u.id = c.user_id
       LEFT JOIN departments d ON d.id = u.department_id
       WHERE c.id = $1`,
      [cid],
    );
    row = res.rows[0];
  } catch (e) {
    console.error("[staffAuth] session lookup failed:", e);
    return {
      ok: false,
      code: "invalid_session",
      response: NextResponse.json({ error: "Could not validate the session.", code: "session_lookup_failed" }, { status: 503 }),
    };
  }

  if (!row || Number(row.user_id) !== sub) {
    return { ok: false, code: "invalid_session", response: staffUnauthorized("invalid_session", "Your session is no longer valid.") };
  }
  if (row.signed_out_at != null) {
    return { ok: false, code: "session_expired", response: staffUnauthorized("session_expired", "You are signed out. Check in again.") };
  }
  if (new Date(row.session_expires_at as string).getTime() <= Date.now()) {
    await closeCheckin(pool, cid, "session_expired").catch(() => undefined);
    return { ok: false, code: "session_expired", response: staffUnauthorized("session_expired", "Your session expired. Check in again.") };
  }
  if (
    row.role !== "labor" ||
    row.removed_at != null ||
    !row.is_active ||
    row.department_status !== "active"
  ) {
    await closeCheckin(pool, cid, row.department_status === "archived" ? "department_archived" : "account_removed").catch(() => undefined);
    return { ok: false, code: "account_unavailable", response: staffUnauthorized("account_unavailable", "This account cannot use the staff app.") };
  }

  return {
    ok: true,
    staff: {
      userId: sub,
      checkinId: cid,
      name: String(row.name ?? ""),
      departmentId: row.department_id == null ? null : Number(row.department_id),
    },
  };
}

/**
 * Staff session first; otherwise a valid Admin session. A dead staff cookie
 * does not block an Admin who happens to share the browser.
 */
export async function resolveCaller(): Promise<
  { ok: true; caller: Caller } | { ok: false; response: NextResponse }
> {
  const token = await readStaffSessionToken();
  if (token) {
    const staff = await resolveStaff();
    if (staff.ok) return { ok: true, caller: { kind: "staff", staff: staff.staff } };
    const admin = await resolveAdmin();
    if (admin.ok) return { ok: true, caller: { kind: "admin", admin: admin.admin } };
    return { ok: false, response: staff.response };
  }
  const admin = await resolveAdmin();
  if (admin.ok) return { ok: true, caller: { kind: "admin", admin: admin.admin } };
  return { ok: false, response: admin.response };
}

function notFound(): NextResponse {
  return NextResponse.json({ error: "Not found." }, { status: 404 });
}

/** May the caller reach this task? False hides its existence. */
export async function callerOwnsTask(caller: Caller, taskId: number): Promise<boolean> {
  if (!Number.isInteger(taskId) || taskId <= 0) return false;
  const res = await pool.query(
    `SELECT t.labor_id, ${TASK_DEPARTMENT_SQL} AS department_id
     FROM tasks t JOIN users u ON u.id = t.labor_id
     WHERE t.id = $1`,
    [taskId],
  );
  const row = res.rows[0];
  if (!row) return false;
  if (caller.kind === "staff") return Number(row.labor_id) === caller.staff.userId;
  return canAccessDepartment(caller.admin, row.department_id == null ? null : Number(row.department_id));
}

/** May the caller reach this member's own records (profile photo)? */
export async function callerOwnsMember(caller: Caller, userId: number): Promise<boolean> {
  if (!Number.isInteger(userId) || userId <= 0) return false;
  const res = await pool.query(`SELECT department_id FROM users WHERE id = $1`, [userId]);
  const row = res.rows[0];
  if (!row) return false;
  if (caller.kind === "staff") return Number(userId) === caller.staff.userId;
  return canAccessDepartment(caller.admin, row.department_id == null ? null : Number(row.department_id));
}

export { notFound };

export {
  consumeFaceToken,
  FACE_TOKEN_PURPOSES,
  FACE_TOKEN_TTL_SECONDS,
  hashFaceToken,
  issueFaceToken,
  isFaceTokenPurpose,
  type FaceTokenPurpose,
  type FaceTokenResult,
} from "@/lib/faceTokens";

