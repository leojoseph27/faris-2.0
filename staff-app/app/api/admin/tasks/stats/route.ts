import { NextResponse } from "next/server";
import {
  resolveAdmin,
  resolveDepartmentScope,
  badRequest,
} from "@/lib/adminGuard";
import { getDashboardStats } from "@/lib/dashboardStats";

/**
 * GET /api/admin/tasks/stats — dashboard statistics for the caller's scope.
 *
 * Every figure is a SQL aggregate (lib/dashboardStats), never derived from
 * rows the frontend has loaded.
 *   - Department Admin: always their own department; ?departmentId= for any
 *     other department is refused with 403.
 *   - Superadmin: whole organisation, or one department with ?departmentId=.
 * ?tzOffset= is the viewer's UTC offset in minutes, used only to group the
 * per-day activity chart on local midnights.
 */
export async function GET(request: Request) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;

  const params = new URL(request.url).searchParams;
  const scoped = await resolveDepartmentScope(auth.admin, params.get("departmentId"));
  if (!scoped.ok) return scoped.response;

  const tzRaw = Number(params.get("tzOffset") ?? 0);
  if (!Number.isFinite(tzRaw)) return badRequest("Invalid time zone offset.");

  try {
    const stats = await getDashboardStats(scoped.scope, tzRaw);
    return NextResponse.json({ ok: true, stats }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[/api/admin/tasks/stats] failed:", e);
    return NextResponse.json({ error: "Could not load statistics." }, { status: 500 });
  }
}
