import { NextResponse } from "next/server";
import { resolveAdmin, resolveDepartmentScope } from "@/lib/adminGuard";
import { listStaff, removeStaffMember } from "@/lib/staffRegistration";
import { positiveInt } from "@/lib/http";

/**
 * GET /api/admin/staff — management staff list for the "Register Face"
 * picker and Staff Management.
 *
 * Department-scoped in SQL: a Department Admin only ever receives members of
 * their own department (any other ?departmentId= is refused with 403); the
 * Superadmin receives every department, or one with ?departmentId=. Each
 * member carries their department so the Superadmin can see and change it.
 * Returns id, name, department, whether a face is registered and the
 * creation date only — no embeddings or photos leave the server.
 *
 * DELETE /api/admin/staff?id=<userId> removes that staff member (soft
 * removal: face cleared, row and reports kept — see removeStaffMember).
 * A Department Admin naming a member of another department gets 403.
 */
export async function GET(request: Request) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const scoped = await resolveDepartmentScope(
    auth.admin,
    new URL(request.url).searchParams.get("departmentId"),
  );
  if (!scoped.ok) return scoped.response;
  try {
    return NextResponse.json({ ok: true, staff: await listStaff(scoped.scope) });
  } catch (e) {
    console.error("[/api/admin/staff] failed:", e);
    return NextResponse.json({ error: "Could not load staff." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const id = positiveInt(new URL(request.url).searchParams.get("id"));
  if (!id) {
    return NextResponse.json({ error: "A staff member must be selected." }, { status: 400 });
  }
  try {
    const result = await removeStaffMember(auth.admin, id);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
    }
    return NextResponse.json({ ok: true, userId: result.userId });
  } catch (e) {
    console.error("[/api/admin/staff] remove failed:", e);
    return NextResponse.json({ error: "Removal failed on the server." }, { status: 500 });
  }
}
