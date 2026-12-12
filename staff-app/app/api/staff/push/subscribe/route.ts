import { NextResponse } from "next/server";
import { readJson } from "@/lib/http";
import { badRequest } from "@/lib/adminGuard";
import { resolveStaff } from "@/lib/staffAuth";
import { saveSubscription } from "@/lib/push";

/**
 * POST /api/staff/push/subscribe — register this device for Web Push.
 *
 * The subscription is stored against the AUTHENTICATED staff member only:
 * a device can never be attached to another employee's account (the session
 * cookie decides the owner; the browser sends no user id). A re-subscribe of
 * the same endpoint upserts — renewals never duplicate.
 *
 *   POST { subscription: { endpoint, keys: { p256dh, auth } } }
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
    !sub ||
    typeof sub.endpoint !== "string" ||
    !sub.endpoint.startsWith("https://") ||
    typeof sub.keys?.p256dh !== "string" ||
    typeof sub.keys?.auth !== "string"
  ) {
    return badRequest("A valid push subscription is required.");
  }
  await saveSubscription(
    auth.staff.userId,
    { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } },
    request.headers.get("user-agent")?.slice(0, 300) ?? null,
  );
  return NextResponse.json({ ok: true });
}
