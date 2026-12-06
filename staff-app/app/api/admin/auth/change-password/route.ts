import { NextRequest, NextResponse } from "next/server";
import pool from "@/lib/db";
import {
  ADMIN_COOKIE,
  TOKEN_TTL_SECONDS,
  hashPassword,
  signAdminToken,
  verifyAdminToken,
  verifyPassword,
  type ManagementRole,
} from "@/lib/adminAuth";
import { ACCOUNT_DEACTIVATED_ERROR } from "@/lib/adminGuard";

/**
 * POST /api/admin/auth/change-password
 * Requires the current password, validates the new one, rehashes with
 * bcrypt(12), clears must_change_password, and reissues the session
 * cookie so the administrator stays signed in. Shared by Department
 * Admins and the Superadmin — it is also the screen a temporary password
 * (seeded account or Superadmin reset) must be replaced on.
 */
export async function POST(request: NextRequest) {
  const token = request.cookies.get(ADMIN_COOKIE)?.value;
  const payload = token ? await verifyAdminToken(token) : null;
  if (!payload) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  let body: { currentPassword?: string; newPassword?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const currentPassword = String(body.currentPassword ?? "");
  const newPassword = String(body.newPassword ?? "");

  if (newPassword.length < 8) {
    return NextResponse.json(
      { error: "New password must be at least 8 characters." },
      { status: 400 },
    );
  }

  const res = await pool.query(
    `SELECT password_hash, email, role, admin_token_version FROM users
     WHERE id = $1 AND role IN ('admin', 'superadmin') AND is_active`,
    [Number(payload.sub)],
  );
  const admin = res.rows[0];
  if (!admin || !(admin.password_hash as string)) {
    // Account removed or deactivated since the session started.
    return NextResponse.json(
      { error: ACCOUNT_DEACTIVATED_ERROR },
      { status: 403 },
    );
  }

  const currentOk = await verifyPassword(currentPassword, admin.password_hash as string);
  if (!currentOk) {
    return NextResponse.json({ error: "Current password is incorrect." }, { status: 400 });
  }
  if (await verifyPassword(newPassword, admin.password_hash as string)) {
    return NextResponse.json(
      { error: "New password must be different from the current one." },
      { status: 400 },
    );
  }

  const newHash = await hashPassword(newPassword);
  const tokenVersion = Number(admin.admin_token_version ?? 0) + 1;
  await pool.query(
    `UPDATE users
     SET password_hash = $1,
         must_change_password = false,
         admin_token_version = $2
     WHERE id = $3`,
    [newHash, tokenVersion, Number(payload.sub)],
  );

  const refreshed = await signAdminToken({
    userId: Number(payload.sub),
    email: admin.email as string,
    role: admin.role as ManagementRole,
    mustChangePassword: false,
    tokenVersion,
  });
  const response = NextResponse.json({ ok: true });
  response.cookies.set({
    name: ADMIN_COOKIE,
    value: refreshed,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: TOKEN_TTL_SECONDS,
  });
  return response;
}
