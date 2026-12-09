import { NextResponse } from "next/server";
import { resolveStaff } from "@/lib/staffAuth";
import { staffSessionView } from "@/lib/ticketStaff";
import { ticketErrorResponse } from "@/lib/tickets";

/**
 * Staff API — the signed-in member's screen in one call.
 *
 *   GET → { user, checkin, greeting, kuwaitDate, serverTime, lastTask, tickets }
 *
 * The member comes from the httpOnly session cookie, re-validated against
 * the check-in row and the account on every call; a signed-out, expired or
 * removed account is 401. `tickets` are the member's tickets for today in
 * Kuwait, with their evaluated status.
 */
export async function GET() {
  const auth = await resolveStaff();
  if (!auth.ok) return auth.response;
  try {
    return NextResponse.json(await staffSessionView(auth.staff));
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
