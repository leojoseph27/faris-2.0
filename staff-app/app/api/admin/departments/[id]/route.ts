import { NextResponse } from "next/server";
import { requireSuperadmin, badRequest } from "@/lib/adminGuard";
import { archiveDepartment, updateDepartment } from "@/lib/departments";
import { readJson, positiveInt } from "@/lib/http";

/**
 * /api/admin/departments/[id] — Superadmin only.
 *
 * PATCH { name?, description? } → edit details (name stays unique).
 * DELETE { phrase, moveMembersTo? } → archive. The typed confirmation
 *   phrase is verified against the stored name ON THE SERVER; a mismatch is
 *   a 400 and nothing changes. `moveMembersTo` optionally moves every Admin
 *   and Staff member to another active department first.
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireSuperadmin();
  if (!auth.ok) return auth.response;
  const id = positiveInt((await params).id);
  if (!id) return badRequest("A department must be selected.");
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request.");

  const result = await updateDepartment(auth.admin, id, {
    name: body.name === undefined ? undefined : String(body.name),
    description: body.description === undefined ? undefined : String(body.description),
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: result.conflict ? 409 : 400 },
    );
  }
  return NextResponse.json({ ok: true, department: result.department });
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireSuperadmin();
  if (!auth.ok) return auth.response;
  const id = positiveInt((await params).id);
  if (!id) return badRequest("A department must be selected.");
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request.");

  const result = await archiveDepartment(auth.admin, id, {
    phrase: body.phrase === undefined ? "" : String(body.phrase),
    moveMembersTo:
      body.moveMembersTo === undefined ? undefined : (body.moveMembersTo as number | string | null),
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: result.status ?? 400 },
    );
  }
  return NextResponse.json({ ok: true, summary: result.summary });
}
