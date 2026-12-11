import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { readJson } from "@/lib/http";
import { badRequest } from "@/lib/adminGuard";
import { resolveStaff } from "@/lib/staffAuth";
import {
  isValidPin,
  recordPinAttempt,
  setStaffPin,
  verifyStaffPin,
} from "@/lib/staffPin";

/**
 * Staff API — normal PIN change (profile action, requires the staff session
 * AND the current PIN as the identity check).
 *
 *   POST { currentPin, newPin }
 *
 * The current PIN is verified with the same escalating lockout as the
 * sign-in step. Setting the new hash invalidates every outstanding
 * verification authorization (database trigger). The PIN is validated
 * server-side and only its bcrypt hash is stored.
 */
export async function POST(request: Request) {
  const auth = await resolveStaff();
  if (!auth.ok) return auth.response;

  const body = await readJson(request);
  if (!body) return badRequest("Invalid request body.");
  const { currentPin, newPin } = body as Record<string, unknown>;
  if (!isValidPin(newPin)) {
    return NextResponse.json(
      { error: "New PIN must be exactly four digits.", code: "pin_format" },
      { status: 400 },
    );
  }
  if (currentPin === newPin) {
    return NextResponse.json(
      { error: "The new PIN must be different from the current PIN.", code: "pin_same" },
      { status: 400 },
    );
  }

  const outcome = await verifyStaffPin(pool, auth.staff.userId, currentPin);
  if (!outcome.ok) {
    const status = outcome.code === "pin_locked" ? 429 : outcome.code === "pin_not_set" ? 409 : 401;
    return NextResponse.json(
      { error: "Current PIN is incorrect.", code: outcome.code, retryAfterSec: outcome.retryAfterSec },
      { status },
    );
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const set = await setStaffPin(client, auth.staff.userId, String(newPin));
    if (!set) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Account unavailable.", code: "account_unavailable" }, { status: 403 });
    }
    await recordPinAttempt(client, auth.staff.userId, "change");
    await client.query("COMMIT");
    return NextResponse.json({ ok: true });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[verify/change-pin]", e);
    return NextResponse.json({ error: "PIN change failed." }, { status: 500 });
  } finally {
    client.release();
  }
}
