import { NextResponse } from "next/server";
import { resolveStaff } from "@/lib/staffAuth";
import { clearStaffSessionCookie } from "@/lib/staffSession";
import { signOutStaff } from "@/lib/ticketStaff";
import { ticketErrorResponse } from "@/lib/tickets";

/**
 * Staff API — sign out. Closes the check-in row, so the session stops
 * working on every device that may hold a copy of the cookie. Refused with
 * 409 task_active while a task is running: end the task first.
 */
export async function POST() {
  const auth = await resolveStaff();
  if (!auth.ok) return auth.response;
  try {
    await signOutStaff(auth.staff);
    const response = NextResponse.json({ ok: true });
    clearStaffSessionCookie(response);
    return response;
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
