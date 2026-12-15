import { NextResponse } from "next/server";
import { readJson } from "@/lib/http";
import { badRequest } from "@/lib/adminGuard";
import { resolveStaff } from "@/lib/staffAuth";
import { renewSubscription } from "@/lib/push";

/**
 * POST /api/staff/push/renew — the browser replaced this device's push
 * subscription (it expired or rotated, possibly while nobody was signed in).
 * The new endpoint takes over the old one's place ONLY when the old endpoint
 * is the authenticated member's own; otherwise nothing is saved and
 * { renewed: false } comes back, so a device never hands one employee's
 * notifications to another.
 *
 *   POST { replaces, subscription: { endpoint, keys: { p256dh, auth } } }
 *     →  { renewed: boolean }
 */
export async function POST(request: Request) {
  const auth = await resolveStaff();
  if (!auth.ok) return auth.response;
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request body.");
  const sub = body.subscription as
    | { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }
    | undefined;
  if (
    typeof body.replaces !== "string" ||
    body.replaces.length > 2048 ||
    !sub ||
    typeof sub.endpoint !== "string" ||
    !sub.endpoint.startsWith("https://") ||
    sub.endpoint.length > 2048 ||
    typeof sub.keys?.p256dh !== "string" ||
    typeof sub.keys?.auth !== "string"
  ) {
    return badRequest("A valid push subscription and the endpoint it replaces are required.");
  }
  const renewed = await renewSubscription(
    auth.staff.userId,
    body.replaces,
    { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } },
    request.headers.get("user-agent")?.slice(0, 300) ?? null,
  );
  return NextResponse.json({ renewed });
}
