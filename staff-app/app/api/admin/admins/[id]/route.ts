import { NextResponse } from "next/server";
import { requireSuperadmin, badRequest } from "@/lib/adminGuard";
import { updateAdmin } from "@/lib/adminManagement";
import { readJson, positiveInt } from "@/lib/http";

/**
 * PATCH /api/admin/admins/[id] — Superadmin only.
 * { departmentId?, isActive? } → reassign the Admin to another ACTIVE
 * department and/or activate/deactivate the account. Both apply at once:
 * the auth guard re-reads the account on every request, so the Admin's
 * existing session immediately loses access to the old department.
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireSuperadmin();
  if (!auth.ok) return auth.response;
  const id = positiveInt((await params).id);
  if (!id) return badRequest("An Admin must be selected.");
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request.");

  const result = await updateAdmin(auth.admin, id, {
    departmentId:
      body.departmentId === undefined || body.departmentId === null
        ? null
        : (body.departmentId as number | string),
    isActive: typeof body.isActive === "boolean" ? body.isActive : null,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
  }
  return NextResponse.json({ ok: true, admin: result.admin });
}
