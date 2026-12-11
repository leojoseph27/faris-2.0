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
 * The open session (face+PIN-derived, httpOnly cookie re-validated per
 * request) authorises ending the member's OWN running task — no second
 * identity flow. An optional single-use end_task verification token is
 * still accepted and validated when sent. Only the task's owner can end
 * it, and only while it is running: a task the Superadmin already stopped
 * keeps its stored end (409 already_ended). The ticket of the task is
 * completed with the same end time.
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
