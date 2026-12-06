import { NextResponse } from "next/server";
import pool from "@/lib/db";
import {
  DEPARTMENT_MISMATCH_ERROR,
  TASK_DEPARTMENT_SQL,
  canAccessDepartment,
  type AdminPayload,
} from "@/lib/adminGuard";

/**
 * Object-level department checks for records addressed by id (one task, one
 * recording, one staff member). List endpoints filter whole queries by
 * scope; these guard the endpoints where the client names a specific row,
 * so a Department Admin cannot reach another department's recordings,
 * transcriptions or tasks just by guessing an id.
 *
 * Order of answers: a missing row is 404 for everyone; a row outside the
 * caller's department is 403 with an explicit authorization error.
 */

export type AccessCheck =
  | { ok: true; departmentId: number | null }
  | { ok: false; response: NextResponse };

function denied(): NextResponse {
  return NextResponse.json({ error: DEPARTMENT_MISMATCH_ERROR }, { status: 403 });
}

function decide(
  admin: AdminPayload,
  found: boolean,
  departmentId: number | null,
  notFoundMessage: string,
): AccessCheck {
  if (!found) {
    return { ok: false, response: NextResponse.json({ error: notFoundMessage }, { status: 404 }) };
  }
  if (!canAccessDepartment(admin, departmentId)) {
    return { ok: false, response: denied() };
  }
  return { ok: true, departmentId };
}

export async function authorizeTask(admin: AdminPayload, taskId: number): Promise<AccessCheck> {
  const res = await pool.query(
    `SELECT ${TASK_DEPARTMENT_SQL} AS department_id
     FROM tasks t JOIN users u ON u.id = t.labor_id WHERE t.id = $1`,
    [taskId],
  );
  const row = res.rows[0];
  return decide(
    admin,
    Boolean(row),
    row && row.department_id != null ? Number(row.department_id) : null,
    "Task not found.",
  );
}

export async function authorizeAudioLog(
  admin: AdminPayload,
  audioLogId: number,
): Promise<AccessCheck> {
  const res = await pool.query(
    `SELECT ${TASK_DEPARTMENT_SQL} AS department_id
     FROM audio_logs al
     JOIN tasks t ON t.id = al.task_id
     JOIN users u ON u.id = t.labor_id
     WHERE al.id = $1`,
    [audioLogId],
  );
  const row = res.rows[0];
  return decide(
    admin,
    Boolean(row),
    row && row.department_id != null ? Number(row.department_id) : null,
    "Audio recording not found.",
  );
}
