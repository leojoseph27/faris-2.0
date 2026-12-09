import pool from "@/lib/db";
import type { AdminPayload } from "@/lib/adminGuard";
import { recordAudit } from "@/lib/auditLog";
import { completeTicketForTask } from "@/lib/ticketStaff";

/**
 * Task lifecycle rules shared by the staff app and the management API.
 *
 * A task is running while its status is 'active'. It ends exactly once,
 * in one of two ways: the staff member ends it from the device
 * (endTask), or the Superadmin stops it from its report
 * (POST /api/admin/tasks/[id]/stop). Whichever happens first stands —
 * every later end request is a no-op, and no further photo, video or
 * recording can be saved under the task.
 */

/** What the media routes answer when a task has already ended. */
export const TASK_ENDED_ERROR = "Task is no longer active.";
export const TASK_ENDED_CODE = "task_ended";

/** True while the task exists and is still running. */
export async function taskIsActive(taskId: number): Promise<boolean> {
  if (!Number.isInteger(taskId) || taskId <= 0) return false;
  const res = await pool.query(`SELECT 1 FROM tasks WHERE id = $1 AND status = 'active'`, [taskId]);
  return res.rows.length > 0;
}

/** A task's timing as it stands right now. */
export interface TaskEndState {
  id: number;
  status: "active" | "completed";
  taskNumber: string | null;
  staffId: number;
  staffName: string;
  startedAt: string;
  endedAt: string | null;
  /** Whole seconds from start to end (so far, while still running). */
  durationSec: number;
  /** The Superadmin ended this task; false while running or ended by the device. */
  endedByAdmin: boolean;
}

export type StopTaskResult =
  | { ok: true; task: TaskEndState }
  | { ok: false; status: 404 | 409 | 500; error: string; task?: TaskEndState };

const TASK_SELECT = `
  SELECT t.id, t.status, t.start_time, t.end_time, t.task_number, t.ended_by_admin_id,
         u.id AS staff_id, u.name AS staff_name
  FROM tasks t JOIN users u ON u.id = t.labor_id
  WHERE t.id = $1`;

function endState(r: Record<string, unknown>): TaskEndState {
  const startedAt = new Date(r.start_time as string).getTime();
  const endedAt = r.end_time ? new Date(r.end_time as string).getTime() : null;
  return {
    id: Number(r.id),
    status: r.status === "active" ? "active" : "completed",
    taskNumber: r.task_number == null ? null : String(r.task_number),
    staffId: Number(r.staff_id),
    staffName: String(r.staff_name),
    startedAt: new Date(startedAt).toISOString(),
    endedAt: endedAt ? new Date(endedAt).toISOString() : null,
    durationSec: Math.max(0, Math.round(((endedAt ?? Date.now()) - startedAt) / 1000)),
    endedByAdmin: r.ended_by_admin_id != null,
  };
}

/**
 * Ends a running task on the Superadmin's behalf. The task is completed
 * with the current time as its end time — nothing else about it changes:
 * photos, videos, recordings, transcriptions and locations all stay. The
 * task row is locked for the whole transaction, so a stop and the device's
 * own end request can never interleave; if the task has already ended the
 * stored end is returned untouched (409). The stop is written to the
 * audit log.
 */
export async function stopTaskAsSuperadmin(
  admin: AdminPayload,
  taskId: number,
): Promise<StopTaskResult> {
  if (!Number.isInteger(taskId) || taskId <= 0) {
    return { ok: false, status: 404, error: "Task not found." };
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const cur = await client.query(`${TASK_SELECT} FOR UPDATE OF t`, [taskId]);
    if (!cur.rows[0]) {
      await client.query("ROLLBACK");
      return { ok: false, status: 404, error: "Task not found." };
    }
    const task = endState(cur.rows[0]);
    if (task.status !== "active") {
      // Ended before the confirmation — nothing to do; report the real state.
      await client.query("ROLLBACK");
      return { ok: false, status: 409, error: "This task has already ended.", task };
    }

    const upd = await client.query(
      `UPDATE tasks
       SET status = 'completed', end_time = now(), ended_by_admin_id = $2
       WHERE id = $1
       RETURNING end_time`,
      [taskId, admin.sub],
    );
    // A1: the stop completes the task's ticket in the SAME transaction,
    // with the same end time — a stopped task can never leave its ticket
    // In Progress behind it, and a repeated stop finds nothing to do.
    // Legacy tasks without a ticket (predating tickets) complete nothing.
    const endedAt = new Date(upd.rows[0].end_time as string);
    await completeTicketForTask(
      client,
      taskId,
      endedAt,
      { id: admin.sub, role: "superadmin" },
    );
    await client.query("COMMIT");

    const endedAtIso = endedAt.toISOString();
    const stopped: TaskEndState = {
      ...task,
      status: "completed",
      endedAt: endedAtIso,
      durationSec: Math.max(
        0,
        Math.round((endedAt.getTime() - new Date(task.startedAt).getTime()) / 1000),
      ),
      endedByAdmin: true,
    };

    await recordAudit(
      admin,
      "task.stop",
      { type: "task", id: taskId, label: task.taskNumber ? `#${task.taskNumber}` : `Task-${taskId}` },
      {
        staffId: task.staffId,
        staffName: task.staffName,
        taskNumber: task.taskNumber,
        startedAt: task.startedAt,
        endedAt,
        durationSec: stopped.durationSec,
      },
    );
    return { ok: true, task: stopped };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("stopTaskAsSuperadmin failed:", e);
    return { ok: false, status: 500, error: "Could not stop the task." };
  } finally {
    client.release();
  }
}
