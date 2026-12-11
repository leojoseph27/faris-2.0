import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { readJson } from "@/lib/http";
import { badRequest } from "@/lib/adminGuard";
import { hashFaceToken } from "@/lib/faceTokens";
import { isValidPin, recordPinAttempt, setStaffPin } from "@/lib/staffPin";

/**
 * Staff API — forgot-PIN recovery, step 2: set the replacement PIN.
 *
 *   POST { token, pin }
 *
 * `token` is the single-use pin_reset authorization earned by a SUCCESSFUL
 * FACE VERIFICATION against the face on file for exactly this member —
 * device access alone never grants a reset, and the forgotten PIN is never
 * revealed or retrievable. The DB trigger on users invalidates every
 * outstanding verification authorization when the PIN hash changes.
 */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request body.");
  const { token, pin } = body as Record<string, unknown>;
  if (typeof token !== "string" || token.length < 16) {
    return badRequest("Recovery verification required.");
  }
  if (!isValidPin(pin)) {
    return NextResponse.json(
      { error: "PIN must be exactly four digits.", code: "pin_format" },
      { status: 400 },
    );
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const res = await client.query(
      `UPDATE staff_verifications SET used_at = now()
       WHERE token_hash = $1 AND purpose = 'pin_reset' AND used_at IS NULL
         AND face_ok IS TRUE AND expires_at > now()
       RETURNING user_id`,
      [hashFaceToken(String(token))],
    );
    if (res.rows.length === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        {
          error: "Recovery verification expired. Verify your face again.",
          code: "verification_invalid",
        },
        { status: 401 },
      );
    }
    const userId = Number(res.rows[0].user_id);
    const set = await setStaffPin(client, userId, String(pin));
    if (!set) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Account unavailable.", code: "account_unavailable" },
        { status: 403 },
      );
    }
    await recordPinAttempt(client, userId, "reset_self");
    await client.query("COMMIT");
    return NextResponse.json({ ok: true });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[verify/reset-pin]", e);
    return NextResponse.json({ error: "PIN reset failed." }, { status: 500 });
  } finally {
    client.release();
  }
}
