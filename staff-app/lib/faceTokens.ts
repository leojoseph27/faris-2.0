import { createHash, randomBytes } from "crypto";
import type { Queryable } from "@/lib/kuwaitTime";

/**
 * Single-use face-verification tokens (S4).
 *
 * A token proves that one member's face was just verified for ONE operation.
 * It is bound to the member and to the operation ("check_in" or "task_start"),
 * expires after ten minutes and can be used exactly once. Only its SHA-256
 * hash is stored; the token itself exists only in the browser's memory.
 *
 * A "task_start" token never authorises a check-in, a "check_in" token never
 * authorises a task start, and one member's token never works for another.
 */

export const FACE_TOKEN_TTL_SECONDS = 10 * 60;
export type FaceTokenPurpose = "check_in" | "task_start";

export const FACE_TOKEN_PURPOSES: readonly FaceTokenPurpose[] = ["check_in", "task_start"];

export function isFaceTokenPurpose(value: unknown): value is FaceTokenPurpose {
  return value === "check_in" || value === "task_start";
}

export function hashFaceToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Issues a token right after a successful face verification. */
export async function issueFaceToken(
  q: Queryable,
  userId: number,
  purpose: FaceTokenPurpose,
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const res = await q.query(
    `INSERT INTO staff_face_verifications (token_hash, user_id, purpose, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(secs => $4))
     RETURNING expires_at`,
    [hashFaceToken(token), userId, purpose, FACE_TOKEN_TTL_SECONDS],
  );
  return { token, expiresAt: new Date(res.rows[0].expires_at as string) };
}

export type FaceTokenResult =
  | { ok: true; userId: number }
  | { ok: false; code: "invalid" | "used" | "expired" | "purpose" | "member" };

/**
 * Consumes a token atomically inside the caller's transaction: the row is
 * locked, checked for operation and member, and marked used. A second request
 * with the same token — including one arriving at the same moment — finds it
 * already used and is refused.
 *
 * Because the mark is part of the surrounding transaction, a start or check-in
 * that fails after this point rolls the token back to unused.
 */
export async function consumeFaceToken(
  q: Queryable,
  token: unknown,
  purpose: FaceTokenPurpose,
  expectedUserId?: number,
): Promise<FaceTokenResult> {
  if (typeof token !== "string" || token.length < 16 || token.length > 256) {
    return { ok: false, code: "invalid" };
  }
  const tokenHash = hashFaceToken(token);
  const res = await q.query(
    `SELECT user_id, purpose, expires_at, used_at
     FROM staff_face_verifications
     WHERE token_hash = $1
     FOR UPDATE`,
    [tokenHash],
  );
  const row = res.rows[0];
  if (!row) return { ok: false, code: "invalid" };
  if (row.used_at != null) return { ok: false, code: "used" };
  if (new Date(row.expires_at as string).getTime() <= Date.now()) return { ok: false, code: "expired" };
  if (row.purpose !== purpose) return { ok: false, code: "purpose" };
  const userId = Number(row.user_id);
  if (expectedUserId != null && userId !== expectedUserId) return { ok: false, code: "member" };
  await q.query(
    `UPDATE staff_face_verifications SET used_at = now() WHERE token_hash = $1`,
    [tokenHash],
  );
  return { ok: true, userId };
}
