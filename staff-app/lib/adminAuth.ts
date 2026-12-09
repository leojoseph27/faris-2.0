/**
 * Server-side admin authentication helpers (never client-side).
 *
 * - bcrypt (12 rounds) for password hashing/verification
 * - JWT (HS256 via `jose` — edge-compatible) in an httpOnly cookie
 * - Token carries sub/role/email plus the must-change-password flag
 * - AUTH_SECRET must be set in .env.local (32+ random chars)
 *
 * Two management roles share this one cookie and login surface:
 *   - "admin"      Department Admin — scoped to exactly one department
 *   - "superadmin" organisation-wide; no department of its own
 * The role is signed into the token and re-checked against the database on
 * every request (lib/adminGuard).
 */

import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";

export const ADMIN_COOKIE = "blk_admin_token";
export const TOKEN_TTL_SECONDS = 8 * 60 * 60; // 8-hour session

export type ManagementRole = "admin" | "superadmin";

function secretKey(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error("AUTH_SECRET is missing or too short (min 16 chars).");
  }
  return new TextEncoder().encode(secret);
}

export interface AdminTokenPayload {
  tokenVersion?: number;
  sub: string; // user id
  email: string;
  role: ManagementRole;
  mustChangePassword: boolean;
  exp: number;
}

export async function signAdminToken(payload: {
  userId: number;
  email: string;
  role: ManagementRole;
  mustChangePassword: boolean;
  tokenVersion?: number;
}): Promise<string> {
  return new SignJWT({
    email: payload.email,
    role: payload.role,
    mustChangePassword: payload.mustChangePassword,
    tokenVersion: payload.tokenVersion ?? 0,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(payload.userId))
    .setIssuedAt()
    .setExpirationTime(`${TOKEN_TTL_SECONDS}s`)
    .sign(secretKey());
}

/**
 * Verifies a management JWT; returns null for invalid/expired tokens and
 * for any role other than admin/superadmin. Callers that need to trust the
 * account state must still go through lib/adminGuard (database check).
 */
export async function verifyAdminToken(
  token: string,
): Promise<AdminTokenPayload | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey());
    if (payload.role !== "admin" && payload.role !== "superadmin") return null;
    return {
      sub: String(payload.sub ?? ""),
      tokenVersion: Number(payload.tokenVersion ?? 0),
      email: String(payload.email ?? ""),
      role: payload.role,
      mustChangePassword: Boolean(payload.mustChangePassword),
      exp: Number(payload.exp ?? 0),
    };
  } catch {
    return null;
  }
}

/** bcrypt hash with 12 rounds. */
export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 12);
}

/** bcrypt verification; never throws on malformed hashes. */
export async function verifyPassword(
  plain: string,
  hash: string,
): Promise<boolean> {
  try {
    return await bcrypt.compare(plain, hash);
  } catch {
    return false;
  }
}
