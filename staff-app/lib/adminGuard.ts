import { cookies } from "next/headers";
import { jwtVerify } from "jose";
import { NextResponse } from "next/server";
import pool from "@/lib/db";
import type { ManagementRole } from "@/lib/adminAuth";

/**
 * Server-side authorization for every management route.
 *
 * One resolver, `resolveAdmin()`, is the single source of truth for "who is
 * calling and what may they see". It never trusts the token alone — after the
 * signature checks out it re-reads the account from the database, so every
 * rule below takes effect immediately without waiting for the 8-hour token
 * to expire:
 *
 *   - no/invalid token, unknown role, deleted account   → 401
 *   - token older than the latest password change       → 401
 *        (admin_token_version is bumped on every change/reset)
 *   - role in the token ≠ role in the database           → 401
 *   - account deactivated by the Superadmin              → 403
 *   - Department Admin whose department is archived      → 403
 *   - temporary password not yet changed                 → 403 mustChangePassword
 *
 * Roles:
 *   - admin       Department Admin — always scoped to users.department_id;
 *                 any request for another department is refused here.
 *   - superadmin  organisation-wide — may narrow to one department with
 *                 ?departmentId=, and sees everything when it is absent.
 *
 * `resolveDepartmentScope()` turns the caller + the requested department into
 * the scope every query must be filtered by.
 */

const ADMIN_COOKIE = "blk_admin_token";

export interface AdminPayload {
  sub: number;
  email: string;
  name: string;
  role: ManagementRole;
  tokenVersion: number;
  mustChangePassword: boolean;
  /** Current department straight from the database; NULL for the Superadmin. */
  departmentId: number | null;
  departmentName: string | null;
  departmentStatus: "active" | "archived" | null;
}

export type AdminAuth =
  | { ok: true; admin: AdminPayload }
  | { ok: false; response: NextResponse };

/** Which department's data a request may read/write. */
export type DepartmentScope =
  | { all: true }
  | { all: false; departmentId: number; name: string | null };

export const DEPARTMENT_MISMATCH_ERROR =
  "You can only access your own department.";
export const ACCOUNT_DEACTIVATED_ERROR =
  "Your account has been deactivated. Contact the Superadmin.";
export const DEPARTMENT_ARCHIVED_ERROR =
  "Your department is no longer active. Contact the Superadmin.";

function signingKey(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error("AUTH_SECRET is missing or too short.");
  }
  return new TextEncoder().encode(secret);
}

export async function resolveAdmin(): Promise<AdminAuth> {
  const store = await cookies();
  const token = store.get(ADMIN_COOKIE)?.value;
  if (!token) return { ok: false, response: unauthorized() };

  let role: unknown;
  let sub: number;
  let tokenVersion: number;
  try {
    const { payload } = await jwtVerify(token, signingKey());
    role = payload.role;
    sub = Number(payload.sub);
    tokenVersion = Number(payload.tokenVersion ?? 0);
  } catch {
    return { ok: false, response: unauthorized() };
  }
  if (role !== "admin" && role !== "superadmin") {
    return { ok: false, response: unauthorized() };
  }
  if (!Number.isInteger(sub) || sub <= 0 || !Number.isFinite(tokenVersion)) {
    return { ok: false, response: unauthorized() };
  }

  const res = await pool.query(
    `SELECT u.name, u.email, u.role, u.admin_token_version, u.is_active,
            u.must_change_password,
            d.id AS department_id, d.name AS department_name, d.status AS department_status
     FROM users u LEFT JOIN departments d ON d.id = u.department_id
     WHERE u.id = $1`,
    [sub],
  );
  const row = res.rows[0];
  if (!row || row.role !== role) {
    return { ok: false, response: unauthorized() };
  }
  // Session invalidation: reject tokens issued before the latest password
  // change (admin_token_version is bumped on every change and reset).
  if (Number(row.admin_token_version ?? 0) !== tokenVersion) {
    return { ok: false, response: unauthorized() };
  }

  const admin: AdminPayload = {
    sub,
    email: String(row.email ?? ""),
    name: String(row.name ?? ""),
    role,
    tokenVersion,
    mustChangePassword: Boolean(row.must_change_password),
    departmentId: row.department_id == null ? null : Number(row.department_id),
    departmentName: row.department_name == null ? null : String(row.department_name),
    departmentStatus:
      row.department_status === "active" || row.department_status === "archived"
        ? row.department_status
        : null,
  };

  if (!row.is_active) {
    return { ok: false, response: forbidden({ error: ACCOUNT_DEACTIVATED_ERROR }) };
  }
  if (admin.role === "admin" && admin.departmentStatus !== "active") {
    return { ok: false, response: forbidden({ error: DEPARTMENT_ARCHIVED_ERROR }) };
  }
  if (admin.mustChangePassword) {
    return { ok: false, response: forbidden({ mustChangePassword: true }) };
  }
  return { ok: true, admin };
}

/**
 * Any management role with a usable account. Returns null (and loses the
 * reason) on failure — kept for routes that answer with a plain 401. New
 * routes should call resolveAdmin() and return its response directly.
 */
export async function requireAdmin(): Promise<AdminPayload | null> {
  const auth = await resolveAdmin();
  return auth.ok ? auth.admin : null;
}

/** Superadmin only; Department Admins receive 403. */
export async function requireSuperadmin(): Promise<AdminAuth> {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth;
  if (auth.admin.role !== "superadmin") {
    return {
      ok: false,
      response: forbidden({ error: "Superadmin access is required." }),
    };
  }
  return auth;
}

/**
 * Decides which department a request may touch.
 *
 *   - Department Admin: always their own. A request naming any other
 *     department is refused with 403 — a department id coming from the
 *     client is never trusted.
 *   - Superadmin: no id (or "all") → every department; otherwise that one.
 */
export async function resolveDepartmentScope(
  admin: AdminPayload,
  requested: string | number | null | undefined,
): Promise<
  | { ok: true; scope: DepartmentScope }
  | { ok: false; response: NextResponse }
> {
  const wanted = String(requested ?? "").trim();
  if (admin.role === "admin") {
    if (wanted && wanted !== "all" && Number(wanted) !== admin.departmentId) {
      return { ok: false, response: forbidden({ error: DEPARTMENT_MISMATCH_ERROR }) };
    }
    return {
      ok: true,
      scope: {
        all: false,
        departmentId: admin.departmentId as number,
        name: admin.departmentName,
      },
    };
  }
  if (!wanted || wanted === "all") return { ok: true, scope: { all: true } };
  const id = Number(wanted);
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, response: badRequest("Invalid department.") };
  }
  return { ok: true, scope: { all: false, departmentId: id, name: null } };
}

/**
 * The department a task belongs to, for queries that join `tasks t` to
 * `users u`. tasks.department_id is stamped at start; the member's CURRENT
 * department is only the fallback for rows that predate the migration, so a
 * report never follows a member who is moved to another department.
 */
export const TASK_DEPARTMENT_SQL = "COALESCE(t.department_id, u.department_id)";

/**
 * May this caller reach a record that belongs to `departmentId`? Used for
 * object-level checks (one staff member, one task, one recording).
 * A record with no department is reachable by the Superadmin only.
 */
export function canAccessDepartment(
  admin: AdminPayload,
  departmentId: number | null | undefined,
): boolean {
  if (admin.role === "superadmin") return true;
  return (
    departmentId != null && Number(departmentId) === admin.departmentId
  );
}

/** Standard 400/401/403 JSON responses for the guarded routes. */
export function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 });
}

export function unauthorized(message = "Unauthorized.") {
  return NextResponse.json({ error: message }, { status: 401 });
}

export function forbidden(extra?: Record<string, unknown>) {
  return NextResponse.json(
    { error: "Forbidden.", ...extra },
    { status: 403 },
  );
}
