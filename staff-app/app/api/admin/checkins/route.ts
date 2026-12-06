import { NextResponse } from "next/server";
import { isIsoDate } from "@/lib/kuwaitTime";
import { badRequest, resolveAdmin, resolveDepartmentScope } from "@/lib/adminGuard";
import { checkinsForDay } from "@/lib/ticketStaff";

/**
 * Admin API — who is checked in: every active staff member in the caller's
 * department scope with their check-in state for one Kuwait day.
 *
 *   GET ?date=YYYY-MM-DD&departmentId=
 *
 * status: checked_in | signed_out | not_checked_in. Coordinates are
 * returned as stored; addresses are resolved lazily by the client through
 * the existing geocode cache.
 */
export async function GET(request: Request) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const scoped = await resolveDepartmentScope(auth.admin, url.searchParams.get("departmentId"));
  if (!scoped.ok) return scoped.response;
  const date = url.searchParams.get("date");
  if (!isIsoDate(date)) return badRequest("A valid date is required.");
  return NextResponse.json({ date, staff: await checkinsForDay(scoped.scope, date) });
}
