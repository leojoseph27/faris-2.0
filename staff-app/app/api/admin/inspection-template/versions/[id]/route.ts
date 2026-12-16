import { NextResponse } from "next/server";
import { badRequest } from "@/lib/adminGuard";
import { positiveInt } from "@/lib/http";
import { ticketErrorResponse, TicketError } from "@/lib/tickets";
import { requireTemplateAdmin } from "@/lib/inspectionTemplateGuard";
import { readVersion } from "@/lib/inspectionTemplates";

/** GET - one published version of the admin's OWN department (another department's is a 404). */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireTemplateAdmin(request);
  if (!auth.ok) return auth.response;
  const id = positiveInt((await params).id);
  if (!id) return badRequest("Invalid version id.");
  try {
    const v = await readVersion(auth.admin.departmentId, id);
    if (!v) throw new TicketError(404, "version_not_found", "Version not found.");
    return NextResponse.json({ ok: true, ...v });
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
