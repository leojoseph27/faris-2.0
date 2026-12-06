import { NextResponse } from "next/server";
import { resolveAdmin } from "@/lib/adminGuard";
import { staffNameExists } from "@/lib/staffRegistration";

/**
 * GET /api/admin/staff/check-name?name=<string> — management-only duplicate
 * check used by the registration form BEFORE any face captures are taken.
 * Comparison is case-insensitive with trimmed whitespace, organisation-wide
 * (two staff members never share a name across departments), and removed
 * staff keep their name reserved (their row still exists).
 */
export async function GET(request: Request) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const name = new URL(request.url).searchParams.get("name") ?? "";
  if (!name.trim()) {
    return NextResponse.json({ error: "A name is required." }, { status: 400 });
  }
  try {
    return NextResponse.json({ ok: true, exists: await staffNameExists(name) });
  } catch (e) {
    console.error("[/api/admin/staff/check-name] failed:", e);
    return NextResponse.json({ error: "Could not check the name." }, { status: 500 });
  }
}
