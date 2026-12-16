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

const SECRET_KEY =
  /pass|hash|token|secret|cookie|authorization|api[_-]?key|private[_-]?key|otp|credential(?!generated)|^(new|old|current|temp|temporary)?_?pin(_?code|_?value)?$/i;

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
  /** The actor's display name from the account, when the account still exists. */
  actorName: string | null;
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
    `SELECT a.id, a.actor_email, u.name AS actor_name, a.actor_role, a.action, a.target_type, a.target_id,
            a.target_label, a.details, a.created_at
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_id
     ORDER BY a.id DESC
     LIMIT $1 OFFSET $2`,
    [Math.min(Math.max(1, limit), 500), Math.max(0, offset)],
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    actorEmail: String(r.actor_email ?? ""),
    actorName: r.actor_name == null ? null : String(r.actor_name),
    actorRole: String(r.actor_role ?? ""),
    action: String(r.action ?? ""),
    targetType: String(r.target_type ?? ""),
    targetId: r.target_id == null ? null : Number(r.target_id),
    targetLabel: r.target_label == null ? null : String(r.target_label),
    // Second line of defence on the way out as well: no credential-like key
    // ever leaves the server, whatever an older writer stored.
    details: (stripSecrets(r.details ?? {}) ?? {}) as Record<string, unknown>,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

/**
 * Department names for the ids mentioned in these entries' details, so the
 * Audit Log can say "Kitchen" instead of "department 1". Ids are collected
 * from `departmentId`, `from` / `to` and `movedTo`; unknown ids are simply
 * absent from the result (the log then omits the line).
 */
export async function auditDepartmentNames(logs: AuditLogEntry[]): Promise<Record<number, string>> {
  const ids = new Set<number>();
  const take = (v: unknown) => {
    const n = Number(v);
    if (v != null && Number.isInteger(n) && n > 0) ids.add(n);
  };
  for (const l of logs) {
    const d = l.details as Record<string, unknown>;
    take(d.departmentId);
    for (const k of ["from", "to", "movedTo"]) {
      const o = d[k];
      if (o && typeof o === "object") take((o as Record<string, unknown>).departmentId ?? (o as Record<string, unknown>).id);
    }
    if (l.targetType === "department") take(l.targetId);
  }
  if (ids.size === 0) return {};
  const res = await pool.query(`SELECT id, name FROM departments WHERE id = ANY($1::int[])`, [[...ids]]);
  const out: Record<number, string> = {};
  for (const r of res.rows) out[Number(r.id)] = String(r.name);
  return out;
}
