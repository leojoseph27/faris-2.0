import { NextResponse } from "next/server";
import { badRequest, resolveAdmin } from "@/lib/adminGuard";
import { positiveInt } from "@/lib/http";
import { scheduleFor, ticketErrorResponse } from "@/lib/tickets";

/**
 * Admin API — one member's day, for the timeline behind the assignment
 * dialog: the member's tickets in schedule order and the number the next
 * ticket would receive ("5th task of the day").
 *
 *   GET ?staffId=&date=YYYY-MM-DD
 */
export async function GET(request: Request) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const staffId = positiveInt(url.searchParams.get("staffId"));
  const date = url.searchParams.get("date");
  if (!staffId || !date) return badRequest("staffId and date are required.");
  try {
    return NextResponse.json(await scheduleFor(auth.admin, staffId, date));
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
