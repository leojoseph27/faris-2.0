import { NextResponse } from "next/server";
import { resolveStaff } from "@/lib/staffAuth";
import { ticketErrorResponse } from "@/lib/tickets";
import { inspectionStates } from "@/lib/inspection";

/**
 * Staff API - which of the member's tasks already have an inspection report
 * (draft or submitted), so the task list can mark the document icon.
 *
 *   GET -> { inspections: [{ id, ticketId, status }] }
 */
export async function GET() {
  const auth = await resolveStaff();
  if (!auth.ok) return auth.response;
  try {
    return NextResponse.json({ inspections: await inspectionStates(auth.staff) });
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
