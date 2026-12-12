import { NextResponse } from "next/server";

/**
 * GET /api/staff/push/vapid — the PUBLIC VAPID key. Public by design:
 * browsers need it to subscribe. The private key never leaves the server.
 */
export async function GET() {
  const key = process.env.VAPID_PUBLIC_KEY;
  if (!key) return NextResponse.json({ error: "Push is not configured." }, { status: 503 });
  return NextResponse.json({ publicKey: key });
}
