import { NextResponse } from "next/server";
import { badRequest, requireSuperadmin } from "@/lib/adminGuard";
import { positiveInt, readJson } from "@/lib/http";
import { stopTaskAsSuperadmin } from "@/lib/taskLifecycle";

/**
 * POST /api/admin/tasks/[id]/stop — Superadmin only.
 *
 * Ends a staff member's running task: it is completed with the current
 * time as its end time and keeps everything recorded under it. A task
 * that has already ended is answered with 409 and its current state, so
 * the dashboard can refresh instead of stopping it twice. Department
 * Admins and unauthenticated callers get 403 / 401 before anything runs.
 *
 * The body is read (and must be JSON) so the request cannot be produced
 * by a cross-site form.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireSuperadmin();
  if (!auth.ok) return auth.response;
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request.");

  const id = positiveInt((await params).id);
  if (!id) return badRequest("A task must be selected.");

  const result = await stopTaskAsSuperadmin(auth.admin, id);
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, error: result.error, task: result.task ?? null },
      { status: result.status },
    );
  }
  return NextResponse.json({ ok: true, task: result.task });
}
