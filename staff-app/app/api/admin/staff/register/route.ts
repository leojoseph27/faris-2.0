import { NextResponse } from "next/server";
import { resolveAdmin } from "@/lib/adminGuard";
import { createStaffMember, registerStaffFace } from "@/lib/staffRegistration";
import { readJson } from "@/lib/http";

/**
 * POST /api/admin/staff/register — management-only staff registration.
 *
 * Registration was removed from the staff interface entirely; this is
 * the only path that can create staff records, and it sits behind the
 * same admin guard as every other /api/admin route (JWT cookie + token
 * version check + department scope).
 *
 * Body: { name, embeddings: number[3][], photos: string[3] (data URLs),
 *         departmentId? }
 * Reuses createStaffMember — the same insert (users.role 'labor',
 * face_embedding/face_embeddings/face_images/photo_path) that staff
 * self-registration previously performed — now with the member's department:
 *   - Department Admin: ALWAYS the Admin's own department. A different
 *     departmentId in the body is refused with 403, never honoured.
 *   - Superadmin: the department named in the body (required, must be active).
 *
 * With an additional `{ userId }` the same three captures are stored
 * onto that EXISTING staff member instead (register / re-register a
 * face) — no second registration path, same storage and verification.
 * The member must be inside the caller's department scope.
 */
export async function POST(request: Request) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;

  let body: {
    name?: unknown;
    userId?: unknown;
    departmentId?: unknown;
    embeddings?: unknown;
    photos?: unknown;
    pin?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const name = typeof body.name === "string" ? body.name : "";
  const embeddings = Array.isArray(body.embeddings)
    ? (body.embeddings as number[][])
    : [];
  const photos = Array.isArray(body.photos) ? (body.photos as string[]) : [];
  const departmentId = (body.departmentId ?? null) as number | string | null;

  const userId = Number(body.userId);
  const result =
    body.userId !== undefined && body.userId !== null && Number.isInteger(userId)
      ? await registerStaffFace(auth.admin, userId, embeddings, photos)
      : await createStaffMember(auth.admin, name, embeddings, photos, departmentId, body.pin);
  if (!result.ok) {
    // Duplicate staff name → 409 Conflict with the shared message; another
    // department's member → 403.
    return NextResponse.json(
      { error: result.error },
      { status: result.status ?? (result.conflict ? 409 : 400) },
    );
  }
  return NextResponse.json({ ok: true, userId: result.userId });
}
