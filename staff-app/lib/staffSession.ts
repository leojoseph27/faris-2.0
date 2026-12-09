import { SignJWT } from "jose";
import type { NextResponse } from "next/server";

/**
 * Staff session cookie.
 *
 * The staff session is an httpOnly JWT (HS256, AUTH_SECRET — the same secret
 * the admin session uses) that names the member and the check-in row. It is
 * never trusted on its own: every request re-reads the check-in row and the
 * account (lib/staffAuth). Signing out closes the check-in row, so a copied
 * cookie stops working immediately.
 *
 * Maximum lifetime: 24 hours from check-in.
 */

export const STAFF_COOKIE = "blk_staff_session";
export const STAFF_SESSION_TTL_SECONDS = 24 * 60 * 60;

export interface StaffSessionClaims {
  userId: number;
  checkinId: number;
  /** Instant the session stops being valid (stored on the check-in row too). */
  expiresAt: Date;
}

function signingKey(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error("AUTH_SECRET is missing or too short (min 16 chars).");
  }
  return new TextEncoder().encode(secret);
}

/** The latest a session opened now may live: 24 hours. */
export function sessionExpiry(from: Date = new Date()): Date {
  return new Date(from.getTime() + STAFF_SESSION_TTL_SECONDS * 1000);
}

export async function signStaffSession(claims: StaffSessionClaims): Promise<string> {
  return new SignJWT({ cid: claims.checkinId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(claims.userId))
    .setIssuedAt()
    .setExpirationTime(claims.expiresAt)
    .sign(signingKey());
}

function cookieOptions(expires?: Date) {
  return {
    name: STAFF_COOKIE,
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires,
  };
}

export function setStaffSessionCookie(
  response: NextResponse,
  token: string,
  expiresAt: Date,
): void {
  response.cookies.set({ ...cookieOptions(expiresAt), value: token });
}

export function clearStaffSessionCookie(response: NextResponse): void {
  response.cookies.set({ ...cookieOptions(new Date(0)), value: "" });
}
