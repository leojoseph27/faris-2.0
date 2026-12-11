import { NextResponse } from "next/server";
import { badRequest } from "@/lib/adminGuard";
import { readJson, positiveInt } from "@/lib/http";
import { resolveStaff } from "@/lib/staffAuth";
import { endTicketTask } from "@/lib/ticketStaff";
import { ticketErrorResponse } from "@/lib/tickets";

/**
 * Staff API — end a running task from the member's device.
 *
 *   POST { location: { lat, lng }, token }
 *
 * `token` is the single-use combined PIN+face verification authorization
 * earned for ending THIS task (purpose end_task) — task completion is a
 * sensitive action, so the open session alone never authorises it. Only the
 * task's owner can end it, and only while it is running: a task the
 * Superadmin already stopped keeps its stored end (409 already_ended).
 * The ticket of the task is completed with the same end time.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await resolveStaff();
  if (!auth.ok) return auth.response;
  const taskId = positiveInt((await params).id);
  if (!taskId) return badRequest("Invalid task id.");
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request body.");
  try {
    return NextResponse.json({ ok: true, ...(await endTicketTask(auth.staff, taskId, body.location, body.token)) });
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
