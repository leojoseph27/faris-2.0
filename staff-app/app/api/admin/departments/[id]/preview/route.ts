import { NextResponse } from "next/server";
import { requireSuperadmin, badRequest } from "@/lib/adminGuard";
import { getArchivePreview } from "@/lib/departments";
import { positiveInt } from "@/lib/http";

/**
 * GET /api/admin/departments/[id]/preview — Superadmin only.
 * What the first deletion confirmation shows: the department, its Admins,
 * its non-removed Staff and how many of its tasks are still in progress.
 * Read-only; the decision itself is DELETE on the department.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireSuperadmin();
  if (!auth.ok) return auth.response;
  const id = positiveInt((await params).id);
  if (!id) return badRequest("A department must be selected.");
  const preview = await getArchivePreview(id);
  if (!preview) return NextResponse.json({ error: "Department not found." }, { status: 404 });
  return NextResponse.json({ ok: true, preview });
}
