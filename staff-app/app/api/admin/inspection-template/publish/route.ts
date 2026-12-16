import { NextResponse } from "next/server";
import { readJson } from "@/lib/http";
import { ticketErrorResponse } from "@/lib/tickets";
import { requireTemplateAdmin } from "@/lib/inspectionTemplateGuard";
import { publishTemplate } from "@/lib/inspectionTemplates";

/**
 * POST { definition? } - publish the admin's own department template as the
 * next version (v2, v3, ...) and make it the active one. With `definition`
 * that definition is published (the editor's current state); without it the
 * saved draft is. 422 invalid_template lists what is missing; 409 no_changes
 * when it equals the active version. Reports already started or submitted
 * keep the version they have.
 */
export async function POST(request: Request) {
  const body = await readJson(request);
  const auth = await requireTemplateAdmin(request, body);
  if (!auth.ok) return auth.response;
  try {
    const hasDefinition = body && typeof body.definition === "object" && body.definition !== null;
    const published = await publishTemplate(
      { sub: auth.admin.sub, departmentId: auth.admin.departmentId },
      hasDefinition ? body!.definition : undefined,
    );
    return NextResponse.json({ ok: true, ...published }, { status: 201 });
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
