import pool from "@/lib/db";

/**
 * Administrative audit trail (migration 007).
 *
 * Every Superadmin action that changes the organisation — departments,
 * Admin accounts, staff department assignment — is recorded here with who
 * did it, what was done, to what, when, and the specifics of the change.
 *
 * NEVER store passwords, password hashes or session tokens. Details pass
 * through `stripSecrets()` as a backstop, but callers must simply not put
 * them in: a password reset is logged as the fact that it happened.
 */

export type AuditAction =
  | "department.create"
  | "department.update"
  | "department.archive"
  | "department.restore"
  | "admin.create"
  | "admin.activate"
  | "admin.deactivate"
  | "admin.reassign"
  | "admin.reset_password"
  | "staff.reassign"
  | "task.stop"
  | "staff.pin_reset";

/** Labels shown in the Superadmin's Audit Log. */
export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  "department.create": "Department created",
  "department.update": "Department edited",
  "department.archive": "Department deleted (archived)",
  "department.restore": "Department restored",
  "admin.create": "Admin created",
  "admin.activate": "Admin activated",
  "admin.deactivate": "Admin deactivated",
  "admin.reassign": "Admin reassigned",
  "admin.reset_password": "Admin password reset",
  "staff.reassign": "Staff reassigned",
  "task.stop": "Task stopped",
  "staff.pin_reset": "Staff PIN reset",
};

export interface AuditActor {
  sub: number;
  email: string;
  role: string;
}

export interface AuditTarget {
  type: "department" | "admin" | "staff" | "task";
  id?: number | null;
  label?: string | null;
}

const SECRET_KEY = /pass|hash|token|secret|cookie|authorization/i;

/** Removes anything that looks like a credential from arbitrary details. */
export function stripSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY.test(k)) continue;
      out[k] = stripSecrets(v);
    }
    return out;
  }
  return value;
}

export async function recordAudit(
  actor: AuditActor,
  action: AuditAction,
  target: AuditTarget,
  details: Record<string, unknown> = {},
): Promise<void> {
  try {
    await pool.query(
      `INSERT INTO audit_logs (actor_id, actor_email, actor_role, action, target_type, target_id, target_label, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        actor.sub,
        actor.email,
        actor.role,
        action,
        target.type,
        target.id ?? null,
        target.label ?? null,
        JSON.stringify(stripSecrets(details) ?? {}),
      ],
    );
  } catch (e) {
    // The audited action has already succeeded; a logging failure must not
    // turn it into an error for the caller — but it must be visible.
    console.error("[auditLog] failed to record", action, e);
  }
}

export interface AuditLogEntry {
  id: number;
  actorEmail: string;
  actorRole: string;
  action: AuditAction | string;
  targetType: string;
  targetId: number | null;
  targetLabel: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

/** Newest first. */
export async function listAuditLogs(
  limit = 200,
  offset = 0,
): Promise<AuditLogEntry[]> {
  const res = await pool.query(
    `SELECT id, actor_email, actor_role, action, target_type, target_id,
            target_label, details, created_at
     FROM audit_logs
     ORDER BY id DESC
     LIMIT $1 OFFSET $2`,
    [Math.min(Math.max(1, limit), 500), Math.max(0, offset)],
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    actorEmail: String(r.actor_email ?? ""),
    actorRole: String(r.actor_role ?? ""),
    action: String(r.action ?? ""),
    targetType: String(r.target_type ?? ""),
    targetId: r.target_id == null ? null : Number(r.target_id),
    targetLabel: r.target_label == null ? null : String(r.target_label),
    details: (r.details ?? {}) as Record<string, unknown>,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}
