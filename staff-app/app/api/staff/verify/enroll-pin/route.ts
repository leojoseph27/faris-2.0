import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { readJson } from "@/lib/http";
import { badRequest } from "@/lib/adminGuard";
import { randomBytes } from "crypto";
import { hashFaceToken } from "@/lib/faceTokens";
import { isValidPin, recordPinAttempt, setStaffPin } from "@/lib/staffPin";

/**
 * Staff API — first-time PIN enrollment for an existing member whose account
 * has no PIN yet (mandatory before any sensitive action).
 *
 *   POST { token, pin }
 *
 * `token` is the FACE-IDENTIFIED authorization from /api/face/verify for the
 * action the member was trying to perform (check_in / task_start /
 * end_task): the matched face already proves which member is enrolling, so
 * nobody can set a PIN for somebody else and NO second capture is needed.
 * The route consumes the face-only row and completes it into the combined
 * authorization for the same purpose, so the member continues straight into
 * their requested action. The PIN is validated server-side and stored only
 * as a bcrypt hash.
 */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request body.");
  const { token, pin } = body as Record<string, unknown>;
  if (typeof token !== "string" || token.length < 16) {
    return badRequest("Face verification required.");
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
    // Consume the face-identified row of the requesting member: face matched,
    // PIN not yet set on the row, unused and unexpired. The member must NOT
    // already have a PIN — enrolled members go through the normal PIN step.
    const res = await client.query(
      `UPDATE staff_verifications SET used_at = now()
       WHERE token_hash = $1 AND used_at IS NULL AND face_ok IS TRUE AND pin_ok IS FALSE
         AND expires_at > now()
       RETURNING user_id, purpose, task_id`,
      [hashFaceToken(String(token))],
    );
    if (res.rows.length === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        {
          error: "Face verification expired. Verify your face again.",
          code: "verification_invalid",
        },
        { status: 401 },
      );
    }
    const userId = Number(res.rows[0].user_id);
    const purpose = String(res.rows[0].purpose);
    const taskId = res.rows[0].task_id == null ? null : Number(res.rows[0].task_id);

    const hasPin = await client.query(
      `SELECT 1 FROM users WHERE id = $1 AND staff_pin_hash IS NOT NULL`,
      [userId],
    );
    if (hasPin.rows.length > 0) {
      // Already has a PIN: refuse and re-consume protection above already
      // burned the row — the member must verify their face again and then
      // use the normal PIN step. Prevents enrolling over an existing PIN.
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "This account already has a PIN.", code: "pin_already_set" },
        { status: 409 },
      );
    }

    const set = await setStaffPin(client, userId, String(pin));
    if (!set) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Account unavailable.", code: "account_unavailable" },
        { status: 403 },
      );
    }
    // Complete the SAME row into the combined authorization so the member
    // continues into their requested action with this single face capture.
    const tokenHash = hashFaceToken(String(token));
    const combined = randomBytes(32).toString("base64url");
    const combinedHash = hashFaceToken(combined);
    const upd = await client.query(
      `UPDATE staff_verifications
       SET token_hash = $2, pin_ok = TRUE, expires_at = now() + interval '10 minutes'
       WHERE token_hash = $1 AND used_at IS NOT NULL
       RETURNING token_hash`,
      [tokenHash, combinedHash],
    );
    await recordPinAttempt(client, userId, "enroll");
    await client.query("COMMIT");
    return NextResponse.json({ ok: true, token: combined, purpose, taskId });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[verify/enroll-pin]", e);
    return NextResponse.json({ error: "Enrollment failed." }, { status: 500 });
  } finally {
    client.release();
  }
}
