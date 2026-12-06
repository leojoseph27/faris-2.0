import { NextResponse } from "next/server";
import { requireSuperadmin, badRequest } from "@/lib/adminGuard";
import { createDepartment, listDepartments } from "@/lib/departments";
import { readJson } from "@/lib/http";

/**
 * /api/admin/departments — Superadmin only.
 *
 * GET  → every department (active first, archived last) with live member
 *        and task counts and the Admins assigned to each.
 * POST { name, description? } → create. Names are unique case-insensitively
 *        (trimmed); a duplicate answers 409 "Department already exists."
 */
export async function GET() {
  const auth = await requireSuperadmin();
  if (!auth.ok) return auth.response;
  try {
    return NextResponse.json({ ok: true, departments: await listDepartments() });
  } catch (e) {
    console.error("[/api/admin/departments] list failed:", e);
    return NextResponse.json({ error: "Could not load departments." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requireSuperadmin();
  if (!auth.ok) return auth.response;
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request.");

  const result = await createDepartment(auth.admin, {
    name: String(body.name ?? ""),
    description: String(body.description ?? ""),
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: result.conflict ? 409 : 400 },
    );
  }
  return NextResponse.json({ ok: true, department: result.department }, { status: 201 });
}
