import { NextResponse } from "next/server";
import { requireSuperadmin, badRequest } from "@/lib/adminGuard";
import { restoreDepartment } from "@/lib/departments";
import { positiveInt } from "@/lib/http";

/**
 * POST /api/admin/departments/[id]/restore — Superadmin only.
 * Makes an archived department active again. Members who were never
 * reassigned simply become able to work again; nothing is moved.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireSuperadmin();
  if (!auth.ok) return auth.response;
  const id = positiveInt((await params).id);
  if (!id) return badRequest("A department must be selected.");

  const result = await restoreDepartment(auth.admin, id);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 404 });
  }
  return NextResponse.json({ ok: true, department: result.department });
}
