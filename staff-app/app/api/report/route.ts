import { NextResponse } from "next/server";

// Heavy AI/upload pipeline — needs the extended function duration
// (Vercel Pro: up to 300s; Hobby caps at 10s and WILL time out).
export const maxDuration = 300;
import { generateConsolidatedReport, getConsolidatedReport } from "@/lib/aiReport";
import { callerOwnsTask, resolveCaller } from "@/lib/staffAuth";

/** Loads the stored consolidated AI report for a task. */
/** The caller may see this task's report: owner or reachable Admin. */
async function gate(taskId: number): Promise<NextResponse | null> {
  const caller = await resolveCaller();
  if (!caller.ok) return caller.response;
  if (!taskId || Number.isNaN(taskId)) {
    return NextResponse.json({ error: "taskId is required." }, { status: 400 });
  }
  if (!(await callerOwnsTask(caller.caller, taskId))) {
    return NextResponse.json({ error: "Task not found." }, { status: 404 });
  }
  return null;
}

export async function GET(request: Request) {
  const taskId = Number(new URL(request.url).searchParams.get("taskId"));
  const denied = await gate(taskId);
  if (denied) return denied;
  const report = await getConsolidatedReport(taskId);
  return NextResponse.json({ report });
}

/** Runs the consolidated generation pipeline for a task. */
export async function POST(request: Request) {
  try {
    const { taskId } = await request.json();
    const denied = await gate(Number(taskId));
    if (denied) return denied;
    const result = await generateConsolidatedReport(Number(taskId));
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    const report = await getConsolidatedReport(Number(taskId));
    return NextResponse.json({ ok: true, report });
  } catch (e) {
    console.error("[/api/report] failed:", e);
    return NextResponse.json({ error: "Report generation failed." }, { status: 500 });
  }
}
