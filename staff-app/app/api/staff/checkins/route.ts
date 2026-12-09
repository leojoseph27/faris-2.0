import { NextResponse } from "next/server";
import { badRequest } from "@/lib/adminGuard";
import { readJson } from "@/lib/http";
import { greetingFor } from "@/lib/kuwaitTime";
import { resolveStaff } from "@/lib/staffAuth";
import { setStaffSessionCookie, signStaffSession } from "@/lib/staffSession";
import { checkIn } from "@/lib/ticketStaff";
import { ticketErrorResponse } from "@/lib/tickets";

/**
 * Staff API — check in.
 *
 *   POST { token, location: { lat, lng, accuracy? } }
 *
 * `token` is the single-use "check_in" face-verification token the member
 * just earned; `location` is the GPS fix of the check-in. Without a valid
 * token and a location fix no record is written.
 *
 * On success the response sets the httpOnly session cookie (max 24 h) and
 * the previous session on this device — the same member re-authenticating,
 * or another member — is closed.
 */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request body.");

  let previous: { userId: number; checkinId: number } | null = null;
  const existing = await resolveStaff();
  if (existing.ok) {
    previous = { userId: existing.staff.userId, checkinId: existing.staff.checkinId };
  }

  try {
    const result = await checkIn({ token: body.token, location: body.location, previous });
    const expiresAt = new Date(result.expiresAt);
    const sessionToken = await signStaffSession({
      userId: result.userId,
      checkinId: result.checkinId,
      expiresAt,
    });
    const response = NextResponse.json(
      {
        ok: true,
        user: { id: result.userId, name: result.name, departmentId: result.departmentId },
        checkinId: result.checkinId,
        checkedInAt: result.checkedInAt,
        expiresAt: result.expiresAt,
        greeting: greetingFor(new Date(result.checkedInAt)),
      },
      { status: 201 },
    );
    setStaffSessionCookie(response, sessionToken, expiresAt);
    return response;
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
