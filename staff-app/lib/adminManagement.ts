import { randomBytes } from "crypto";
import pool from "@/lib/db";
import { hashPassword } from "@/lib/adminAuth";
import type { AdminPayload } from "@/lib/adminGuard";
import { getActiveDepartment } from "@/lib/departments";
import { recordAudit } from "@/lib/auditLog";

/**
 * Department Admin account management — Superadmin only.
 *
 * Passwords are write-only here: a temporary password is set (or generated)
 * and returned to the Superadmin exactly once at that moment, then only its
 * bcrypt hash is ever stored. Nothing in this module can read a password
 * back. Every reset forces a change at next login and invalidates existing
 * sessions by bumping admin_token_version.
 */

export const PASSWORD_MIN = 8;
export const TEMP_PASSWORD_LENGTH = 12;
export const DUPLICATE_EMAIL_ERROR = "An account with this email already exists.";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: string): boolean {
  return email.length <= 254 && EMAIL_RE.test(email);
}

/** Unambiguous classes; always contains at least one of each. */
export function generateTemporaryPassword(length = TEMP_PASSWORD_LENGTH): string {
  const lower = "abcdefghijkmnpqrstuvwxyz";
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const digits = "23456789";
  const symbols = "!@#$%^&*-_=+";
  const all = lower + upper + digits + symbols;
  const pick = (set: string, byte: number) => set[byte % set.length];
  const bytes = randomBytes(length + 4);
  const chars = [pick(lower, bytes[0]), pick(upper, bytes[1]), pick(digits, bytes[2]), pick(symbols, bytes[3])];
  for (let i = 0; i < length - 4; i++) chars.push(pick(all, bytes[4 + i]));
  // Fisher–Yates so the guaranteed characters are not always first.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = bytes[(i * 7 + 3) % bytes.length] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

export interface AdminAccount {
  id: number;
  name: string;
  email: string;
  departmentId: number | null;
  departmentName: string | null;
  departmentStatus: "active" | "archived" | null;
  isActive: boolean;
  mustChangePassword: boolean;
  createdAt: string;
}

function mapAdmin(r: Record<string, unknown>): AdminAccount {
  return {
    id: Number(r.id),
    name: String(r.name ?? ""),
    email: String(r.email ?? ""),
    departmentId: r.department_id == null ? null : Number(r.department_id),
    departmentName: r.department_name == null ? null : String(r.department_name),
    departmentStatus:
      r.department_status === "active" || r.department_status === "archived"
        ? r.department_status
        : null,
    isActive: Boolean(r.is_active),
    mustChangePassword: Boolean(r.must_change_password),
    createdAt: new Date(r.created_at as string).toISOString(),
  };
}

const ADMIN_SELECT = `
  SELECT a.id, a.name, a.email, a.is_active, a.must_change_password, a.created_at,
         d.id AS department_id, d.name AS department_name, d.status AS department_status
  FROM users a LEFT JOIN departments d ON d.id = a.department_id`;

export async function listAdmins(): Promise<AdminAccount[]> {
  const res = await pool.query(
    `${ADMIN_SELECT} WHERE a.role = 'admin' ORDER BY lower(a.name), a.id`,
  );
  return res.rows.map(mapAdmin);
}

async function loadAdmin(id: number): Promise<AdminAccount | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const res = await pool.query(`${ADMIN_SELECT} WHERE a.id = $1 AND a.role = 'admin'`, [id]);
  return res.rows[0] ? mapAdmin(res.rows[0]) : null;
}

export type AdminResult =
  | { ok: true; admin: AdminAccount }
  | { ok: false; error: string; status?: number; conflict?: boolean };

export type CreateAdminResult =
  | { ok: true; admin: AdminAccount; temporaryPassword: string }
  | { ok: false; error: string; status?: number; conflict?: boolean };

/**
 * Creates a Department Admin. The temporary password is either the one the
 * Superadmin typed or a generated one; either way the account starts with
 * must_change_password = true so it must be replaced at first login.
 */
export async function createAdmin(
  actor: AdminPayload,
  input: { name?: string; email?: string; departmentId?: number | string | null; password?: string },
): Promise<CreateAdminResult> {
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim();
  const email = String(input.email ?? "").trim().toLowerCase();
  const typedPassword = String(input.password ?? "");
  if (!name) return { ok: false, error: "Name is required.", status: 400 };
  if (name.length > 120) return { ok: false, error: "Name must be at most 120 characters.", status: 400 };
  if (!isValidEmail(email)) {
    return { ok: false, error: "A valid email address is required.", status: 400 };
  }
  if (typedPassword.length > 200) {
    return { ok: false, error: "Password must be at most 200 characters.", status: 400 };
  }
  if (typedPassword && typedPassword.length < PASSWORD_MIN) {
    return { ok: false, error: `Password must be at least ${PASSWORD_MIN} characters.`, status: 400 };
  }
  const department = await getActiveDepartment(
    input.departmentId === "" ? null : Number(input.departmentId),
  );
  if (!department) {
    return { ok: false, error: "Select an active department for this Admin.", status: 400 };
  }

  const temporaryPassword = typedPassword || generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  try {
    const res = await pool.query(
      `INSERT INTO users (name, role, email, password_hash, must_change_password, department_id)
       VALUES ($1, 'admin', $2, $3, true, $4)
       RETURNING id`,
      [name, email, passwordHash, department.id],
    );
    const admin = await loadAdmin(Number(res.rows[0].id));
    if (!admin) return { ok: false, error: "Admin was created but could not be loaded." };
    await recordAudit(
      actor,
      "admin.create",
      { type: "admin", id: admin.id, label: email },
      { name, departmentId: department.id, departmentName: department.name, credentialGenerated: !typedPassword },
    );
    return { ok: true, admin, temporaryPassword };
  } catch (e) {
    // users_email_key is unique across every account.
    if ((e as { code?: string }).code === "23505") {
      return { ok: false, conflict: true, status: 409, error: DUPLICATE_EMAIL_ERROR };
    }
    console.error("createAdmin failed:", e);
    return { ok: false, error: "Could not create the Admin account." };
  }
}

/**
 * Changes a Department Admin's department and/or active state. Both take
 * effect immediately — the auth guard re-reads the account on every request,
 * so a reassigned or deactivated Admin loses their old access at once.
 */
export async function updateAdmin(
  actor: AdminPayload,
  id: number,
  input: { departmentId?: number | string | null; isActive?: boolean | null },
): Promise<AdminResult> {
  const current = await loadAdmin(id);
  if (!current) return { ok: false, error: "Admin not found.", status: 404 };

  const wantsDept = input.departmentId !== undefined && input.departmentId !== null;
  const wantsActive = typeof input.isActive === "boolean";
  if (!wantsDept && !wantsActive) {
    return { ok: false, error: "Nothing to update.", status: 400 };
  }

  let nextDepartmentId = current.departmentId;
  if (wantsDept) {
    const wanted = Number(input.departmentId);
    if (wanted !== current.departmentId) {
      const department = await getActiveDepartment(wanted);
      if (!department) {
        return { ok: false, status: 400, error: "Select an active department for this Admin." };
      }
      nextDepartmentId = department.id;
    }
  }
  const nextActive = wantsActive ? (input.isActive as boolean) : current.isActive;

  if (nextDepartmentId === current.departmentId && nextActive === current.isActive) {
    return { ok: true, admin: current };
  }

  await pool.query(
    `UPDATE users SET department_id = $2, is_active = $3 WHERE id = $1 AND role = 'admin'`,
    [id, nextDepartmentId, nextActive],
  );
  const admin = (await loadAdmin(id)) ?? current;

  if (nextDepartmentId !== current.departmentId) {
    await recordAudit(
      actor,
      "admin.reassign",
      { type: "admin", id, label: admin.email },
      {
        from: { departmentId: current.departmentId, departmentName: current.departmentName },
        to: { departmentId: admin.departmentId, departmentName: admin.departmentName },
      },
    );
  }
  if (nextActive !== current.isActive) {
    await recordAudit(
      actor,
      nextActive ? "admin.activate" : "admin.deactivate",
      { type: "admin", id, label: admin.email },
      { departmentId: admin.departmentId, departmentName: admin.departmentName },
    );
  }
  return { ok: true, admin };
}

export type ResetPasswordResult =
  | { ok: true; admin: AdminAccount; temporaryPassword: string }
  | { ok: false; error: string; status?: number };

/**
 * Sets a new temporary password for a Department Admin. The existing
 * password is never read or displayed. Returns the temporary password to
 * the Superadmin once; only its hash is stored.
 */
export async function resetAdminPassword(
  actor: AdminPayload,
  id: number,
  password?: string,
): Promise<ResetPasswordResult> {
  const current = await loadAdmin(id);
  if (!current) return { ok: false, error: "Admin not found.", status: 404 };
  const typedPassword = String(password ?? "");
  if (typedPassword.length > 200) {
    return { ok: false, error: "Password must be at most 200 characters.", status: 400 };
  }
  if (typedPassword && typedPassword.length < PASSWORD_MIN) {
    return { ok: false, error: `Password must be at least ${PASSWORD_MIN} characters.`, status: 400 };
  }

  const temporaryPassword = typedPassword || generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  await pool.query(
    `UPDATE users
     SET password_hash = $2,
         must_change_password = true,
         admin_token_version = admin_token_version + 1
     WHERE id = $1 AND role = 'admin'`,
    [id, passwordHash],
  );
  await recordAudit(
    actor,
    "admin.reset_password",
    { type: "admin", id, label: current.email },
    { credentialGenerated: !typedPassword, sessionsInvalidated: true },
  );
  const admin = await loadAdmin(id);
  return admin
    ? { ok: true, admin, temporaryPassword }
    : { ok: false, error: "Password was reset but the account could not be loaded." };
}
