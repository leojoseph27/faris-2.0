import { NextResponse } from "next/server";
import { recordHeartbeat } from "@/lib/heartbeat";
import { resolveStaff } from "@/lib/staffAuth";
import pool from "@/lib/db";

/**
 * POST /api/tasks/[id]/heartbeat — sent every 30s by the staff phone
 * while a task is active. 404 for a missing task, 409 for a task that
 * exists but is no longer active (no events created in either case).
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await resolveStaff();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const taskId = Number(id);
  if (!taskId || Number.isNaN(taskId)) {
    return NextResponse.json({ error: "Invalid task id." }, { status: 400 });
  }
  // Task owner only (Part 16): another member's task is "not found".
  const own = await pool.query(
    "SELECT 1 FROM tasks WHERE id = $1 AND labor_id = $2 LIMIT 1",
    [taskId, auth.staff.userId],
  );
  if (!own.rows.length) {
    return NextResponse.json({ error: "Task not found." }, { status: 404 });
  }
  const result = await recordHeartbeat(taskId);
  if (!result.ok) {
    if (result.reason === "not_found") {
      return NextResponse.json({ error: "Task not found." }, { status: 404 });
    }
    if (result.reason === "error") {
      console.error("[heartbeat] failed:", result.message);
      return NextResponse.json({ error: "Heartbeat failed." }, { status: 500 });
    }
    return NextResponse.json(
      { error: "Task is no longer active." },
      { status: 409 },
    );
  }
  return NextResponse.json({
    ok: true,
    lastHeartbeatAt: result.lastHeartbeatAt,
  });
}
