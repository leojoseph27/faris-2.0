import { NextResponse } from "next/server";
import { publicVapidKey, pushConfigStatus } from "@/lib/push";

/**
 * GET /api/staff/push/vapid — the PUBLIC VAPID key. Public by design:
 * browsers need it to subscribe. The private key never leaves the server.
 * A key that is not a valid uncompressed P-256 point would make every
 * subscribe() fail on iOS/Android, so it is refused here with 503.
 */
export async function GET() {
  const key = publicVapidKey();
  if (!key || !pushConfigStatus().publicKeyOk) {
    return NextResponse.json({ error: "Push is not configured." }, { status: 503 });
  }
  return NextResponse.json({ publicKey: key }, { headers: { "Cache-Control": "no-store" } });
}
