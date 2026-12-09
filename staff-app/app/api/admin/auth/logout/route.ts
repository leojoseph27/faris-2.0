import { NextResponse } from "next/server";
import { ADMIN_COOKIE } from "@/lib/adminAuth";

/** POST /api/admin/auth/logout — invalidates the admin session cookie. */
export async function POST() {
  const response = NextResponse.json({ ok: true });
  response.cookies.set({
    name: ADMIN_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return response;
}
