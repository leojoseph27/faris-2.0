import { NextResponse } from "next/server";
import { requireSuperadmin, badRequest } from "@/lib/adminGuard";
import { reassignStaff } from "@/lib/staffRegistration";
import { readJson } from "@/lib/http";

/**
 * PATCH /api/admin/staff/department — Superadmin only.
 * { userId, departmentId } → move a staff member to another active
 * department. The member's row is updated in place (never duplicated), face
 * registrations are kept, and tasks already completed stay attached to the
 * department they were performed in. Department Admins receive 403.
 */
export async function PATCH(request: Request) {
  const auth = await requireSuperadmin();
  if (!auth.ok) return auth.response;
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request.");

  const result = await reassignStaff(
    auth.admin,
    Number(body.userId),
    (body.departmentId ?? null) as number | string | null,
  );
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
  }
  return NextResponse.json({ ok: true, staff: result.staff });
}
