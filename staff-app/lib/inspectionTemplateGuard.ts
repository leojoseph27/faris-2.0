import { NextResponse } from "next/server";
import { DEPARTMENT_MISMATCH_ERROR, forbidden, resolveAdmin, type AdminPayload } from "@/lib/adminGuard";

/**
 * Who may manage inspection report templates: a Department Admin, for their
 * OWN department only. The Superadmin may not (403, whatever the request),
 * and neither may anyone name another department - a `departmentId` in the
 * query or body is only ever compared with the account's own and refused when
 * it differs. The department used afterwards is always `admin.departmentId`,
 * read from the database by `resolveAdmin()`.
 */
export type TemplateAdminAuth =
  | { ok: true; admin: AdminPayload & { departmentId: number } }
  | { ok: false; response: NextResponse };

export async function requireTemplateAdmin(request: Request, body?: Record<string, unknown> | null): Promise<TemplateAdminAuth> {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth;
  if (auth.admin.role !== "admin" || auth.admin.departmentId == null) {
    return {
      ok: false,
      response: forbidden({ error: "Only a Department Admin can manage inspection report templates.", code: "department_admin_only" }),
    };
  }
  const asked = [new URL(request.url).searchParams.get("departmentId"), body?.departmentId]
    .filter((v) => v !== undefined && v !== null && String(v).trim() !== "")
    .map((v) => Number(v));
  if (asked.some((id) => id !== auth.admin.departmentId)) {
    return { ok: false, response: forbidden({ error: DEPARTMENT_MISMATCH_ERROR }) };
  }
  return { ok: true, admin: auth.admin as AdminPayload & { departmentId: number } };
}
