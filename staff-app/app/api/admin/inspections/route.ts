import { NextResponse } from "next/server";
import { badRequest, resolveAdmin, resolveDepartmentScope } from "@/lib/adminGuard";
import { positiveInt } from "@/lib/http";
import { ticketErrorResponse } from "@/lib/tickets";
import { listSubmitted } from "@/lib/inspection";

/**
 * Admin API - submitted Maintenance Inspection reports (drafts are never
 * listed), newest first.
 *
 *   GET ?staffId=<id>&departmentId=<id>
 *
 * A Department Admin always receives their own department (another one is
 * 403); the Superadmin receives every department, or the one named.
 */
export async function GET(request: Request) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const scoped = await resolveDepartmentScope(auth.admin, url.searchParams.get("departmentId"));
  if (!scoped.ok) return scoped.response;
  const staffParam = url.searchParams.get("staffId");
  const staffId = staffParam ? positiveInt(staffParam) : null;
  if (staffParam && !staffId) return badRequest("Invalid staff id.");
  try {
    return NextResponse.json({ inspections: await listSubmitted(scoped.scope, { staffId }) });
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
