import pool from "@/lib/db";
import { TASK_DEPARTMENT_SQL, type AdminPayload } from "@/lib/adminGuard";
import { recordAudit } from "@/lib/auditLog";

/**
 * Department management — Superadmin only (the routes enforce the role).
 *
 * A department is never hard-deleted. "Delete" archives it:
 *   - status becomes 'archived', its name stays reserved;
 *   - Admins of the department are locked out by the auth guard;
 *   - Staff of the department can no longer start tasks (startTask refuses)
 *     but any task already in progress can still be finished;
 *   - every task, recording and report stays attached to the department.
 * Members are never moved silently — the caller may explicitly ask for all
 * of them to be moved to another active department as part of the delete.
 */

export const DUPLICATE_DEPARTMENT_ERROR = "Department already exists.";
export const DELETE_PHRASE_PREFIX = "I want to delete ";
export const NAME_MAX = 120;
export const DESCRIPTION_MAX = 1000;

/** The exact phrase the Superadmin must type to delete `name`. */
export function deletePhraseFor(name: string): string {
  return `${DELETE_PHRASE_PREFIX}${name}`;
}

export interface DepartmentAdmin {
  id: number;
  name: string;
  email: string;
  isActive: boolean;
}

export interface DepartmentRow {
  id: number;
  name: string;
  description: string;
  status: "active" | "archived";
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Non-removed staff currently assigned to the department. */
  staffActive: number;
  adminsActive: number;
  tasksTotal: number;
  tasksActive: number;
  admins: DepartmentAdmin[];
}

export type DepartmentResult =
  | { ok: true; department: DepartmentRow }
  | { ok: false; error: string; conflict?: boolean };

/** An active department, or null — used to validate assignments. */
export async function getActiveDepartment(
  id: number | null | undefined,
): Promise<{ id: number; name: string } | null> {
  if (!Number.isInteger(id) || (id as number) <= 0) return null;
  const res = await pool.query(
    `SELECT id, name FROM departments WHERE id = $1 AND status = 'active'`,
    [id],
  );
  return res.rows[0] ? { id: Number(res.rows[0].id), name: String(res.rows[0].name) } : null;
}

async function nameTaken(name: string, excludeId?: number): Promise<boolean> {
  const res = await pool.query(
    `SELECT 1 FROM departments WHERE lower(btrim(name)) = lower(btrim($1))
       AND ($2::int IS NULL OR id <> $2) LIMIT 1`,
    [name, excludeId ?? null],
  );
  return res.rows.length > 0;
}

/** True when the database rejected a write because the name is taken.
 *  Other unique violations (e.g. the key) are not duplicates. */
function isDuplicateName(e: unknown): boolean {
  const err = e as { code?: string; constraint?: string } | null;
  return err?.code === "23505" && err.constraint === "uq_departments_name_ci";
}

/**
 * Canonical department name: surrounding whitespace removed and runs of
 * whitespace collapsed to one space, so "  Sales   &  Marketing " and
 * "Sales & Marketing" are the same name for uniqueness purposes.
 */
export function normalizeDepartmentName(name: string): string {
  return String(name ?? "").replace(/\s+/g, " ").trim();
}

function validateName(name: string): string | null {
  if (!name) return "Department name is required.";
  if (name.length > NAME_MAX) return `Department name must be at most ${NAME_MAX} characters.`;
  return null;
}

/** Every department, active first, with live member and task counts. */
export async function listDepartments(): Promise<DepartmentRow[]> {
  const deptRes = await pool.query(
    `SELECT d.id, d.name, d.description, d.status, d.archived_at, d.created_at, d.updated_at,
       (SELECT count(*) FROM users
         WHERE role = 'labor' AND removed_at IS NULL AND department_id = d.id)::int AS staff_active,
       (SELECT count(*) FROM users
         WHERE role = 'admin' AND is_active AND department_id = d.id)::int AS admins_active,
       (SELECT count(*) FROM tasks t JOIN users u ON u.id = t.labor_id
         WHERE ${TASK_DEPARTMENT_SQL} = d.id)::int AS tasks_total,
       (SELECT count(*) FROM tasks t JOIN users u ON u.id = t.labor_id
         WHERE ${TASK_DEPARTMENT_SQL} = d.id AND t.status = 'active')::int AS tasks_active
     FROM departments d
     ORDER BY (d.status = 'active') DESC, lower(d.name), d.id`,
  );
  const adminRes = await pool.query(
    `SELECT id, name, email, is_active, department_id FROM users
     WHERE role = 'admin' ORDER BY lower(name), id`,
  );
  const adminsByDept = new Map<number, DepartmentAdmin[]>();
  for (const a of adminRes.rows) {
    const deptId = a.department_id == null ? null : Number(a.department_id);
    if (deptId === null) continue;
    const list = adminsByDept.get(deptId) ?? [];
    list.push({
      id: Number(a.id),
      name: String(a.name),
      email: String(a.email ?? ""),
      isActive: Boolean(a.is_active),
    });
    adminsByDept.set(deptId, list);
  }

  return deptRes.rows.map((d) => ({
    id: Number(d.id),
    name: String(d.name),
    description: String(d.description ?? ""),
    status: d.status === "archived" ? "archived" : "active",
    archivedAt: d.archived_at ? new Date(d.archived_at).toISOString() : null,
    createdAt: new Date(d.created_at).toISOString(),
    updatedAt: new Date(d.updated_at).toISOString(),
    staffActive: Number(d.staff_active ?? 0),
    adminsActive: Number(d.admins_active ?? 0),
    tasksTotal: Number(d.tasks_total ?? 0),
    tasksActive: Number(d.tasks_active ?? 0),
    admins: adminsByDept.get(Number(d.id)) ?? [],
  }));
}

export async function createDepartment(
  actor: AdminPayload,
  input: { name: string; description?: string },
): Promise<DepartmentResult> {
  const name = normalizeDepartmentName(input.name);
  const description = String(input.description ?? "").trim();
  const invalid = validateName(name);
  if (invalid) return { ok: false, error: invalid };
  if (description.length > DESCRIPTION_MAX) {
    return { ok: false, error: `Description must be at most ${DESCRIPTION_MAX} characters.` };
  }
  if (await nameTaken(name)) {
    return { ok: false, conflict: true, error: DUPLICATE_DEPARTMENT_ERROR };
  }
  try {
    const res = await pool.query(
      `INSERT INTO departments (name, description) VALUES ($1, $2) RETURNING id`,
      [name, description],
    );
    const id = Number(res.rows[0].id);
    await recordAudit(actor, "department.create", { type: "department", id, label: name }, { description });
    const department = (await listDepartments()).find((d) => d.id === id);
    return department
      ? { ok: true, department }
      : { ok: false, error: "Department was created but could not be loaded." };
  } catch (e) {
    // Simultaneous creates both pass the pre-check; the unique index is final.
    if (isDuplicateName(e)) {
      return { ok: false, conflict: true, error: DUPLICATE_DEPARTMENT_ERROR };
    }
    console.error("createDepartment failed:", e);
    return { ok: false, error: "Could not create the department." };
  }
}

export async function updateDepartment(
  actor: AdminPayload,
  id: number,
  input: { name?: string; description?: string },
): Promise<DepartmentResult> {
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, error: "A department must be selected." };
  }
  const cur = await pool.query(`SELECT id, name, description FROM departments WHERE id = $1`, [id]);
  if (!cur.rows.length) return { ok: false, error: "Department not found." };
  const before = {
    name: String(cur.rows[0].name),
    description: String(cur.rows[0].description ?? ""),
  };

  const name = input.name === undefined ? before.name : normalizeDepartmentName(input.name);
  const description =
    input.description === undefined ? before.description : String(input.description).trim();
  const invalid = validateName(name);
  if (invalid) return { ok: false, error: invalid };
  if (description.length > DESCRIPTION_MAX) {
    return { ok: false, error: `Description must be at most ${DESCRIPTION_MAX} characters.` };
  }
  if (name !== before.name && (await nameTaken(name, id))) {
    return { ok: false, conflict: true, error: DUPLICATE_DEPARTMENT_ERROR };
  }
  try {
    await pool.query(
      `UPDATE departments SET name = $2, description = $3, updated_at = now() WHERE id = $1`,
      [id, name, description],
    );
  } catch (e) {
    if (isDuplicateName(e)) {
      return { ok: false, conflict: true, error: DUPLICATE_DEPARTMENT_ERROR };
    }
    console.error("updateDepartment failed:", e);
    return { ok: false, error: "Could not update the department." };
  }
  await recordAudit(
    actor,
    "department.update",
    { type: "department", id, label: name },
    { before, after: { name, description } },
  );
  const department = (await listDepartments()).find((d) => d.id === id);
  return department
    ? { ok: true, department }
    : { ok: false, error: "Department was updated but could not be loaded." };
}

export interface ArchivePreview {
  id: number;
  name: string;
  description: string;
  admins: DepartmentAdmin[];
  /** Non-removed staff still assigned to the department. */
  staff: { id: number; name: string }[];
  tasksTotal: number;
  tasksActive: number;
}

/** What the first confirmation step shows before anything is typed. */
export async function getArchivePreview(id: number): Promise<ArchivePreview | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const dept = await pool.query(
    `SELECT id, name, description, status FROM departments WHERE id = $1`,
    [id],
  );
  if (!dept.rows.length) return null;
  const admins = await pool.query(
    `SELECT id, name, email, is_active FROM users
     WHERE role = 'admin' AND department_id = $1 ORDER BY lower(name)`,
    [id],
  );
  const staff = await pool.query(
    `SELECT id, name FROM users
     WHERE role = 'labor' AND removed_at IS NULL AND department_id = $1 ORDER BY lower(name)`,
    [id],
  );
  const tasks = await pool.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE t.status = 'active')::int AS active
     FROM tasks t JOIN users u ON u.id = t.labor_id
     WHERE ${TASK_DEPARTMENT_SQL} = $1`,
    [id],
  );
  return {
    id: Number(dept.rows[0].id),
    name: String(dept.rows[0].name),
    description: String(dept.rows[0].description ?? ""),
    admins: admins.rows.map((a) => ({
      id: Number(a.id),
      name: String(a.name),
      email: String(a.email ?? ""),
      isActive: Boolean(a.is_active),
    })),
    staff: staff.rows.map((s) => ({ id: Number(s.id), name: String(s.name) })),
    tasksTotal: Number(tasks.rows[0].total ?? 0),
    tasksActive: Number(tasks.rows[0].active ?? 0),
  };
}

export type ArchiveResult =
  | { ok: true; summary: ArchiveSummary }
  | { ok: false; error: string; status?: number };

export interface ArchiveSummary {
  id: number;
  name: string;
  movedTo: { id: number; name: string } | null;
  movedAdmins: number;
  movedStaff: number;
  remainingAdmins: number;
  remainingStaff: number;
  tasksActive: number;
}

/**
 * Archives (deletes) a department after verifying the typed phrase against
 * the department's stored name. Only outer whitespace is ignored — the name
 * itself must match exactly, including case.
 */
export async function archiveDepartment(
  actor: AdminPayload,
  id: number,
  input: { phrase?: string; moveMembersTo?: number | string | null },
): Promise<ArchiveResult> {
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, error: "A department must be selected." };
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Lock the row so two deletes cannot interleave.
    const dept = await client.query(
      `SELECT id, name, status FROM departments WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (!dept.rows.length) {
      await client.query("ROLLBACK");
      return { ok: false, error: "Department not found.", status: 404 };
    }
    const { name, status } = dept.rows[0] as { id: number; name: string; status: string };
    if (status === "archived") {
      await client.query("ROLLBACK");
      return { ok: false, error: "This department has already been deleted." };
    }

    // The confirmation phrase is verified here, on the server, against the
    // name as stored — the client's own check is only a convenience.
    const typed = String(input.phrase ?? "").trim();
    if (typed !== deletePhraseFor(String(name)).trim()) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 400,
        error: `The confirmation phrase does not match. Type "${deletePhraseFor(String(name))}" exactly.`,
      };
    }

    // Optional explicit reassignment of every member before archiving.
    let movedTo: { id: number; name: string } | null = null;
    let movedAdmins = 0;
    let movedStaff = 0;
    const targetId = input.moveMembersTo;
    if (targetId !== undefined && targetId !== null && targetId !== "") {
      const target = await client.query(
        `SELECT id, name FROM departments WHERE id = $1 AND status = 'active'`,
        [Number(targetId)],
      );
      if (!target.rows.length || Number(target.rows[0].id) === id) {
        await client.query("ROLLBACK");
        return {
          ok: false,
          status: 400,
          error: "Choose a different active department to move members to.",
        };
      }
      movedTo = { id: Number(target.rows[0].id), name: String(target.rows[0].name) };
      const moved = await client.query(
        `UPDATE users SET department_id = $2
         WHERE department_id = $1 AND role IN ('labor', 'manager', 'admin')
         RETURNING role`,
        [id, movedTo.id],
      );
      for (const r of moved.rows) {
        if (r.role === "admin") movedAdmins += 1;
        else movedStaff += 1;
      }
      // Staff moved out of the department keep working under the new one;
      // their earlier tasks stay attached to this department (audit trail).
    }

    await client.query(
      `UPDATE departments
       SET status = 'archived', archived_at = now(), updated_at = now()
       WHERE id = $1`,
      [id],
    );

    const remaining = await client.query(
      `SELECT
         (SELECT count(*) FROM users WHERE role = 'admin' AND department_id = $1)::int AS admins,
         (SELECT count(*) FROM users WHERE role = 'labor' AND removed_at IS NULL AND department_id = $1)::int AS staff,
         (SELECT count(*) FROM tasks t JOIN users u ON u.id = t.labor_id
           WHERE ${TASK_DEPARTMENT_SQL} = $1 AND t.status = 'active')::int AS active_tasks`,
      [id],
    );
    const summary: ArchiveSummary = {
      id,
      name: String(name),
      movedTo,
      movedAdmins,
      movedStaff,
      remainingAdmins: Number(remaining.rows[0].admins ?? 0),
      remainingStaff: Number(remaining.rows[0].staff ?? 0),
      tasksActive: Number(remaining.rows[0].active_tasks ?? 0),
    };
    await client.query("COMMIT");
    await recordAudit(actor, "department.archive", { type: "department", id, label: String(name) }, {
      ...summary,
      phraseConfirmed: true,
    });
    return { ok: true, summary };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("archiveDepartment failed:", e);
    return { ok: false, error: "Could not delete the department." };
  } finally {
    client.release();
  }
}

/** Makes an archived department available for assignment again. */
export async function restoreDepartment(
  actor: AdminPayload,
  id: number,
): Promise<DepartmentResult> {
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, error: "A department must be selected." };
  }
  const res = await pool.query(
    `UPDATE departments
     SET status = 'active', archived_at = NULL, updated_at = now()
     WHERE id = $1 AND status = 'archived'
     RETURNING name`,
    [id],
  );
  if (!res.rows.length) return { ok: false, error: "Department not found or not deleted." };
  const name = String(res.rows[0].name);
  await recordAudit(actor, "department.restore", { type: "department", id, label: name }, {});
  const department = (await listDepartments()).find((d) => d.id === id);
  return department
    ? { ok: true, department }
    : { ok: false, error: "Department was restored but could not be loaded." };
}
