import { NextResponse } from "next/server";
import { badRequest } from "@/lib/adminGuard";
import { readJson } from "@/lib/http";
import { ticketErrorResponse } from "@/lib/tickets";
import { requireTemplateAdmin } from "@/lib/inspectionTemplateGuard";
import { discardTemplateDraft, readTemplateState, saveTemplateDraft } from "@/lib/inspectionTemplates";

/**
 * Department Admin API - the inspection report template of the admin's OWN
 * department (never another's; the Superadmin has no access).
 *
 *   GET     the active version, the working draft and the version history
 *   PUT     { definition }  save the working draft (may be incomplete)
 *   DELETE  discard the draft (back to the active version)
 */
export async function GET(request: Request) {
  const auth = await requireTemplateAdmin(request);
  if (!auth.ok) return auth.response;
  try {
    return NextResponse.json({ ok: true, ...(await readTemplateState(auth.admin.departmentId)) });
  } catch (e) {
    return ticketErrorResponse(e);
  }
}

export async function PUT(request: Request) {
  const body = await readJson(request);
  const auth = await requireTemplateAdmin(request, body);
  if (!auth.ok) return auth.response;
  if (!body || typeof body.definition !== "object" || body.definition === null) return badRequest("Invalid request body.");
  try {
    const saved = await saveTemplateDraft({ sub: auth.admin.sub, departmentId: auth.admin.departmentId }, body.definition);
    return NextResponse.json({ ok: true, ...saved });
  } catch (e) {
    return ticketErrorResponse(e);
  }
}

export async function DELETE(request: Request) {
  const auth = await requireTemplateAdmin(request);
  if (!auth.ok) return auth.response;
  try {
    await discardTemplateDraft({ departmentId: auth.admin.departmentId });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
