import { NextResponse } from "next/server";
import pool from "@/lib/db";
import {
  ADMIN_COOKIE,
  TOKEN_TTL_SECONDS,
  signAdminToken,
  verifyPassword,
  type ManagementRole,
} from "@/lib/adminAuth";
import {
  checkRateLimit,
  clearFailures,
  recordFailure,
} from "@/lib/rateLimit";
import {
  ACCOUNT_DEACTIVATED_ERROR,
  DEPARTMENT_ARCHIVED_ERROR,
} from "@/lib/adminGuard";

/**
 * POST /api/admin/auth/login
 * Management login — Department Admins and the Superadmin share this one
 * endpoint. Generic error messages never reveal whether the email exists.
 * Rate-limited per email+IP against brute force.
 *
 * Account-state refusals (deactivated, archived department) are only ever
 * returned AFTER the password has been verified, so they leak nothing.
 */
export async function POST(request: Request) {
  let body: { email?: string; password?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  if (!email || !password || password.length > 200 || !email.includes("@")) {
    return NextResponse.json({ error: "Invalid email or password." }, { status: 400 });
  }

  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  const key = `${email}|${ip}`;

  const rl = checkRateLimit(key);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many attempts. Try again later." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  const res = await pool.query(
    `SELECT u.id, u.name, u.email, u.role, u.password_hash,
            u.must_change_password, u.admin_token_version, u.is_active,
            d.status AS department_status
     FROM users u LEFT JOIN departments d ON d.id = u.department_id
     WHERE u.email = $1`,
    [email],
  );
  const account = res.rows[0];

  // Generic failure for: unknown email, staff email, or wrong password.
  const invalid = NextResponse.json(
    { error: "Invalid email or password." },
    { status: 401 },
  );
  if (
    !account ||
    (account.role !== "admin" && account.role !== "superadmin") ||
    !account.password_hash
  ) {
    recordFailure(key);
    return invalid;
  }

  const ok = await verifyPassword(password, account.password_hash as string);
  if (!ok) {
    const lock = recordFailure(key);
    if (lock.locked) {
      return NextResponse.json(
        { error: "Too many attempts. Try again later." },
        { status: 429, headers: { "Retry-After": String(lock.retryAfterSec) } },
      );
    }
    return invalid;
  }

  clearFailures(key);

  // Password proven — now the account's state decides whether a session
  // may start. No cookie is set on either refusal.
  if (!account.is_active) {
    return NextResponse.json(
      { error: ACCOUNT_DEACTIVATED_ERROR },
      { status: 403 },
    );
  }
  if (account.role === "admin" && account.department_status !== "active") {
    return NextResponse.json(
      { error: DEPARTMENT_ARCHIVED_ERROR },
      { status: 403 },
    );
  }

  const role = account.role as ManagementRole;
  const mustChange = Boolean(account.must_change_password);
  const token = await signAdminToken({
    userId: account.id,
    email: account.email as string,
    role,
    mustChangePassword: mustChange,
    tokenVersion: Number(account.admin_token_version ?? 0),
  });

  const response = NextResponse.json({
    ok: true,
    email: account.email,
    name: account.name,
    role,
    mustChangePassword: mustChange,
  });
  response.cookies.set({
    name: ADMIN_COOKIE,
    value: token,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: TOKEN_TTL_SECONDS,
  });
  return response;
}
