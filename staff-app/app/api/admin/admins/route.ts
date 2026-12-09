import { NextResponse } from "next/server";
import { requireSuperadmin, badRequest } from "@/lib/adminGuard";
import { createAdmin, listAdmins } from "@/lib/adminManagement";
import { readJson } from "@/lib/http";

/**
 * /api/admin/admins — Superadmin only. Department Admin accounts.
 *
 * GET  → every Admin with department and status.
 * POST { name, email, departmentId, password? } → create. The account
 *   starts with must_change_password = true. `password` is optional: when
 *   omitted a temporary one is generated. Either way the temporary password
 *   is returned ONCE in this response and is never retrievable afterwards.
 */
export async function GET() {
  const auth = await requireSuperadmin();
  if (!auth.ok) return auth.response;
  try {
    return NextResponse.json({ ok: true, admins: await listAdmins() });
  } catch (e) {
    console.error("[/api/admin/admins] list failed:", e);
    return NextResponse.json({ error: "Could not load admins." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requireSuperadmin();
  if (!auth.ok) return auth.response;
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request.");

  const result = await createAdmin(auth.admin, {
    name: String(body.name ?? ""),
    email: String(body.email ?? ""),
    departmentId: (body.departmentId ?? null) as number | string | null,
    password: body.password === undefined ? "" : String(body.password),
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: result.status ?? (result.conflict ? 409 : 400) },
    );
  }
  return NextResponse.json(
    {
      ok: true,
      admin: result.admin,
      // Shown to the Superadmin once, to pass on to the Admin. Only the
      // bcrypt hash of this value is stored.
      temporaryPassword: result.temporaryPassword,
    },
    { status: 201 },
  );
}
