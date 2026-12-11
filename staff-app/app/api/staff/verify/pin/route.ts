import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { checkRateLimit, recordFailure, clearFailures } from "@/lib/rateLimit";
import { readJson } from "@/lib/http";
import { badRequest } from "@/lib/adminGuard";
import { completeFaceWithPin, recordPinAttempt } from "@/lib/staffPin";

/**
 * Staff API — step 2 of the two-step identity verification (FACE FIRST):
 * the personal four-digit PIN for the member the face step identified.
 *
 *   POST { token, pin }
 *
 * `token` is the face-identified authorization issued by /api/face/verify —
 * it already carries the server-side matched member id, the purpose and the
 * evidence photo. The PIN is validated against THAT member (never an id
 * from the browser), so one employee's face can never be paired with
 * another employee's PIN. Success converts the row into the combined
 * single-use authorization the sensitive action consumes.
 *
 * Wrong PINs are rate limited per member (DB-persisted escalating lockout)
 * and per member+IP (memory). A lockout consumes the face identification,
 * so a fresh capture is required.
 */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request body.");

  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  const token = (body as Record<string, unknown>).token;
  if (typeof token !== "string" || token.length < 16) {
    return badRequest("Face verification required.");
  }

  const outcome = await completeFaceWithPin(pool, token, (body as Record<string, unknown>).pin);
  if (!outcome.ok) {
    if (outcome.code === "pin_invalid" || outcome.code === "pin_locked") {
      const ipKey = `staff-pin-face:${ip}`;
      const fail = recordFailure(ipKey);
      if (outcome.code === "pin_invalid" && fail.locked) {
        return NextResponse.json(
          { error: "Too many attempts. Try again later.", code: "pin_locked", retryAfterSec: fail.retryAfterSec },
          { status: 429, headers: { "Retry-After": String(fail.retryAfterSec) } },
        );
      }
      return NextResponse.json(
        { error: "Incorrect PIN.", code: outcome.code, retryAfterSec: outcome.retryAfterSec },
        { status: 401 },
      );
    }
    const status =
      outcome.code === "pin_not_set" ? 409 : outcome.code === "used" ? 409 : outcome.code === "expired" ? 401 : 400;
    return NextResponse.json(
      { error: "Face verification required.", code: outcome.code },
      { status },
    );
  }

  clearFailures(`staff-pin-face:${ip}`);
  await recordPinAttempt(pool, outcome.userId, "success");
  return NextResponse.json({
    ok: true,
    token: outcome.token,
    tokenExpiresAt: outcome.expiresAt.toISOString(),
    purpose: outcome.purpose,
    taskId: outcome.taskId,
  });
}
