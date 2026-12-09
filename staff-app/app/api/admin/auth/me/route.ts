import { resolveAdmin } from "@/lib/adminGuard";

/**
 * GET /api/admin/auth/me — current management identity, read from the
 * database (not just the token) so role and department are always current.
 * Answers with the guard's 401/403 body when the session is no longer valid,
 * which lets the dashboard explain WHY access was refused.
 */
export async function GET() {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const { admin } = auth;
  return Response.json({
    email: admin.email,
    name: admin.name,
    role: admin.role,
    mustChangePassword: admin.mustChangePassword,
    departmentId: admin.departmentId,
    departmentName: admin.departmentName,
  });
}
