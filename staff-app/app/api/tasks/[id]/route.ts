import { NextResponse } from "next/server";
import { getTaskWithDetails } from "@/lib/queries";
import { callerOwnsTask, resolveCaller } from "@/lib/staffAuth";

/** GET /api/tasks/[id] → task details (attachments + audio logs). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const caller = await resolveCaller();
  if (!caller.ok) return caller.response;
  const { id } = await params;
  const taskId = Number(id);
  if (!taskId || Number.isNaN(taskId)) {
    return NextResponse.json({ error: "Invalid task id." }, { status: 400 });
  }
  // Owner (staff session) or an Admin whose department reaches the task;
  // anybody else gets 404, which never reveals the task exists (Part 16).
  if (!(await callerOwnsTask(caller.caller, taskId))) {
    return NextResponse.json({ error: "Task not found." }, { status: 404 });
  }
  const details = await getTaskWithDetails(taskId);
  if (!details) {
    return NextResponse.json({ error: "Task not found." }, { status: 404 });
  }
  return NextResponse.json(details);
}
