import { NextResponse } from "next/server";
import { requireSuperadmin, badRequest } from "@/lib/adminGuard";
import { resetAdminPassword } from "@/lib/adminManagement";
import { readJson, positiveInt } from "@/lib/http";

/**
 * POST /api/admin/admins/[id]/reset-password — Superadmin only.
 *
 * The existing password is never read or displayed. A new temporary
 * password is set (the given one, or generated when omitted); only its hash
 * is stored; the Admin must change it at next login; every existing session
 * of that Admin is invalidated (admin_token_version is bumped); and the
 * reset is written to the audit log — without the password.
 *
 * The temporary password is returned ONCE, in this response, so the
 * Superadmin can pass it on.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireSuperadmin();
  if (!auth.ok) return auth.response;
  const id = positiveInt((await params).id);
  if (!id) return badRequest("An Admin must be selected.");
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request.");

  const result = await resetAdminPassword(
    auth.admin,
    id,
    body.password === undefined ? "" : String(body.password),
  );
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
  }
  return NextResponse.json({
    ok: true,
    admin: result.admin,
    temporaryPassword: result.temporaryPassword,
  });
}
