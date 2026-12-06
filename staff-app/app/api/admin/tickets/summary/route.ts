import { NextResponse } from "next/server";
import { resolveAdmin, resolveDepartmentScope } from "@/lib/adminGuard";
import { ticketErrorResponse, ticketSummary } from "@/lib/tickets";

/**
 * Admin API — ticket counts for one Kuwait day (default today) in the
 * caller's department scope: the delayed banner and the navigation badge.
 *
 *   GET ?date=YYYY-MM-DD&departmentId=
 */
export async function GET(request: Request) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const scoped = await resolveDepartmentScope(auth.admin, url.searchParams.get("departmentId"));
  if (!scoped.ok) return scoped.response;
  try {
    return NextResponse.json(await ticketSummary(scoped.scope, url.searchParams.get("date")));
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
