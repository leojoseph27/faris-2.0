import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "crypto";
import type { Queryable } from "@/lib/kuwaitTime";

/**
 * Staff four-digit PIN + two-step (PIN → face) verification authorization.
 *
 * Security model:
 *  - Only a bcrypt hash (per-user salt) is stored; the PIN never touches the
 *    database, logs, or API responses.
 *  - PIN checks are rate-limited server-side per member with escalating
 *    DB-persisted lockout (staff_pin_failed_count / staff_pin_locked_until),
 *    so creating new sessions does not reset the counter.
 *  - A successful PIN step creates a short-lived PIN-only row in
 *    staff_verifications; the face step must match the SAME member and
 *    completes it into a combined single-use authorization bound to the
 *    purpose and (for end_task) the exact task. Any PIN change or reset
 *    invalidates every outstanding authorization (DB trigger).
 *  - Generic error codes only — no hint whether a PIN belongs to another
 *    member, and no enumeration beyond the directory of names the member
 *    must already be able to see on the workshop floor.
 */

export const PIN_STEP_TTL_SECONDS = 5 * 60;
export const VERIFICATION_TTL_SECONDS = 10 * 60;

/** Purposes that require the PIN step before face verification. */
export const PIN_REQUIRED_PURPOSES = ["check_in", "task_start", "end_task"] as const;
export type PinRequiredPurpose = (typeof PIN_REQUIRED_PURPOSES)[number];
/** Face-only purposes (identity proof for PIN enrollment / reset). */
export const FACE_ONLY_PURPOSES = ["pin_enroll", "pin_reset"] as const;
export type FaceOnlyPurpose = (typeof FACE_ONLY_PURPOSES)[number];
export type VerificationPurpose = PinRequiredPurpose | FaceOnlyPurpose;

export function isPinRequiredPurpose(v: unknown): v is PinRequiredPurpose {
  return (PIN_REQUIRED_PURPOSES as readonly string[]).includes(v as string);
}
export function isFaceOnlyPurpose(v: unknown): v is FaceOnlyPurpose {
  return (FACE_ONLY_PURPOSES as readonly string[]).includes(v as string);
}
export function isVerificationPurpose(v: unknown): v is VerificationPurpose {
  return isPinRequiredPurpose(v) || isFaceOnlyPurpose(v);
}

/** Exactly four ASCII digits, leading zeroes preserved ("0027" is valid). */
export function isValidPin(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]{4}$/.test(value);
}

export async function hashPin(pin: string): Promise<string> {
  return bcrypt.hash(pin, 12);
}

/** Lockout policy for 4-digit PINs: escalate hard, cap at 15 minutes. */
const MAX_FAILURES = 5;
function lockSecondsFor(failedCount: number): number {
  const over = Math.max(0, failedCount - MAX_FAILURES);
  return Math.min(15 * 60, 30 * Math.pow(2, over));
}

export type PinVerifyOutcome =
  | { ok: true }
  | { ok: false; code: "pin_not_set" | "pin_invalid" | "pin_locked"; retryAfterSec?: number };

/**
 * Server-side PIN check with DB-persisted escalating lockout. Generic codes
 * only; the caller maps them to translated messages. `attemptLabel` records
 * the audit trail (without the PIN itself).
 */
export async function verifyStaffPin(
  q: Queryable,
  userId: number,
  pin: unknown,
  attemptLabel: "failed" | "success" = "failed",
): Promise<PinVerifyOutcome> {
  const res = await q.query(
    `SELECT staff_pin_hash, staff_pin_locked_until, staff_pin_failed_count
     FROM users WHERE id = $1 AND role = 'labor' AND removed_at IS NULL`,
    [userId],
  );
  const row = res.rows[0];
  if (!row || typeof row.staff_pin_hash !== "string") {
    return { ok: false, code: row ? "pin_not_set" : "pin_invalid" };
  }
  const lockedUntil = row.staff_pin_locked_until
    ? new Date(row.staff_pin_locked_until as string)
    : null;
  if (lockedUntil && lockedUntil.getTime() > Date.now()) {
    await q.query(
      `INSERT INTO staff_pin_attempts (user_id, attempt) VALUES ($1, 'locked_out')`,
      [userId],
    );
    return {
      ok: false,
      code: "pin_locked",
      retryAfterSec: Math.ceil((lockedUntil.getTime() - Date.now()) / 1000),
    };
  }
  const matches =
    typeof pin === "string" && isValidPin(pin)
      ? await bcrypt.compare(pin, row.staff_pin_hash)
      : false;
  if (!matches) {
    const failed = Number(row.staff_pin_failed_count ?? 0) + 1;
    const lockSec = failed >= MAX_FAILURES ? lockSecondsFor(failed) : 0;
    await q.query(
      `UPDATE users
       SET staff_pin_failed_count = $2,
           staff_pin_locked_until = CASE WHEN $3 > 0 THEN now() + make_interval(secs => $3) END
       WHERE id = $1`,
      [userId, failed, lockSec],
    );
    await q.query(
      `INSERT INTO staff_pin_attempts (user_id, attempt) VALUES ($1, 'failed')`,
      [userId],
    );
    return {
      ok: false,
      code: lockSec > 0 ? "pin_locked" : "pin_invalid",
      retryAfterSec: lockSec > 0 ? lockSec : undefined,
    };
  }
  await q.query(
    `UPDATE users SET staff_pin_failed_count = 0, staff_pin_locked_until = NULL WHERE id = $1`,
    [userId],
  );
  if (attemptLabel === "success") {
    await q.query(
      `INSERT INTO staff_pin_attempts (user_id, attempt) VALUES ($1, 'success')`,
      [userId],
    );
  }
  return { ok: true };
}

/** Sets (enroll/change/reset) the PIN. Caller has already proven identity. */
export async function setStaffPin(
  q: Queryable,
  userId: number,
  pin: string,
): Promise<boolean> {
  const hash = await hashPin(pin);
  const res = await q.query(
    `UPDATE users
     SET staff_pin_hash = $2, staff_pin_set_at = now(),
         staff_pin_failed_count = 0, staff_pin_locked_until = NULL
     WHERE id = $1 AND role = 'labor' AND removed_at IS NULL
     RETURNING id`,
    [userId, hash],
  );
  return res.rows.length > 0;
}

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * Step 1 (FACE FIRST) — after the face service matched a member, creates the
 * face-identified authorization for the requested action. It carries the
 * member id (from the server-side face match — never from the browser), the
 * purpose and task binding, and the evidence photo of the SAME frame that
 * was matched. pin_ok stays FALSE: this row alone authorises nothing.
 */
export async function issueFaceIdentification(
  q: Queryable,
  userId: number,
  purpose: "check_in" | "task_start" | "end_task",
  taskId: number | null,
  evidencePath: string | null,
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const res = await q.query(
    `INSERT INTO staff_verifications
       (token_hash, user_id, purpose, task_id, pin_ok, face_ok, evidence_path, expires_at)
     VALUES ($1, $2, $3, $4, FALSE, TRUE, $5, now() + make_interval(secs => $6))
     RETURNING expires_at`,
    [hashToken(token), userId, purpose, taskId, evidencePath, PIN_STEP_TTL_SECONDS],
  );
  return { token, expiresAt: new Date(res.rows[0].expires_at as string) };
}

export type PinCompleteOutcome =
  | { ok: true; token: string; expiresAt: Date; userId: number; purpose: VerificationPurpose; taskId: number | null }
  | {
      ok: false;
      code:
        | "invalid"
        | "used"
        | "expired"
        | "pin_not_set"
        | "pin_invalid"
        | "pin_locked"
        | "pin_format";
      retryAfterSec?: number;
    };

/**
 * Step 2 (PIN SECOND) — validates the personal PIN against the member the
 * face step identified and completes the SAME row into the combined
 * single-use authorization. The member id comes from the row (server-side
 * face match), never from the request, so one employee's face can never be
 * paired with another employee's PIN. A wrong PIN leaves the row intact for
 * a controlled retry (the per-member lockout still applies); after the
 * member lockout trips, the row is consumed so a re-face is required.
 */
export async function completeFaceWithPin(
  q: Queryable,
  faceToken: unknown,
  pin: unknown,
): Promise<PinCompleteOutcome> {
  if (typeof faceToken !== "string" || faceToken.length < 16 || faceToken.length > 256) {
    return { ok: false, code: "invalid" };
  }
  const res = await q.query(
    `SELECT id, user_id, purpose, task_id, expires_at, used_at, face_ok, pin_ok
     FROM staff_verifications WHERE token_hash = $1 FOR UPDATE`,
    [hashToken(faceToken)],
  );
  const row = res.rows[0];
  if (!row) return { ok: false, code: "invalid" };
  if (row.used_at != null) return { ok: false, code: "used" };
  if (row.face_ok !== true || row.pin_ok === true) return { ok: false, code: "used" };
  if (new Date(row.expires_at as string).getTime() <= Date.now()) {
    return { ok: false, code: "expired" };
  }
  const userId = Number(row.user_id);
  const outcome = await verifyStaffPin(q, userId, pin);
  if (!outcome.ok) {
    // Locked out: consume the face identification so a fresh capture is
    // required (an attacker cannot keep one capture alive across lockouts).
    if (outcome.code === "pin_locked") {
      await q.query(
        `UPDATE staff_verifications SET used_at = now()
         WHERE id = $1 AND used_at IS NULL`,
        [row.id],
      );
    }
    return { ok: false, code: outcome.code, retryAfterSec: outcome.retryAfterSec };
  }

  const token = randomBytes(32).toString("base64url");
  const upd = await q.query(
    `UPDATE staff_verifications
     SET token_hash = $2, pin_ok = TRUE, expires_at = now() + make_interval(secs => $3)
     WHERE id = $1 AND pin_ok IS FALSE AND used_at IS NULL
     RETURNING purpose, task_id, expires_at`,
    [row.id, hashToken(token), VERIFICATION_TTL_SECONDS],
  );
  if (upd.rows.length === 0) return { ok: false, code: "used" };
  return {
    ok: true,
    token,
    expiresAt: new Date(upd.rows[0].expires_at as string),
    userId,
    purpose: row.purpose as VerificationPurpose,
    taskId: row.task_id == null ? null : Number(row.task_id),
  };
}

/**
 * Face-only authorization (PIN enrollment / forgot-PIN reset): proves the
 * member's identity for exactly one PIN-setting call.
 */
export async function issueFaceOnlyAuthorization(
  q: Queryable,
  userId: number,
  purpose: VerificationPurpose,
  evidencePath: string | null,
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const res = await q.query(
    `INSERT INTO staff_verifications
       (token_hash, user_id, purpose, pin_ok, face_ok, evidence_path, expires_at)
     VALUES ($1, $2, $3, FALSE, TRUE, $4, now() + make_interval(secs => $5))
     RETURNING expires_at`,
    [hashToken(token), userId, purpose, evidencePath, VERIFICATION_TTL_SECONDS],
  );
  return { token, expiresAt: new Date(res.rows[0].expires_at as string) };
}

export type VerificationResult =
  | { ok: true; userId: number; verificationId: number; taskId: number | null }
  | {
      ok: false;
      code:
        | "invalid"
        | "used"
        | "expired"
        | "purpose"
        | "member"
        | "task"
        | "pin_missing"
        | "face_missing";
    };

/**
 * Consumes a combined authorization atomically inside the caller's
 * transaction — the server-side authorization boundary for every sensitive
 * staff action. A row without a completed PIN step (pin_ok) is refused, so
 * a face-only token can never check in, start or end a task.
 */
export async function consumeVerification(
  q: Queryable,
  token: unknown,
  purpose: "check_in" | "task_start" | "end_task",
  expectedUserId?: number,
  expectedTaskId?: number,
): Promise<VerificationResult> {
  if (typeof token !== "string" || token.length < 16 || token.length > 256) {
    return { ok: false, code: "invalid" };
  }
  const res = await q.query(
    `SELECT id, user_id, purpose, task_id, expires_at, used_at, pin_ok, face_ok
     FROM staff_verifications WHERE token_hash = $1 FOR UPDATE`,
    [hashToken(token)],
  );
  const row = res.rows[0];
  if (!row) return { ok: false, code: "invalid" };
  if (row.used_at != null) return { ok: false, code: "used" };
  if (new Date(row.expires_at as string).getTime() <= Date.now()) {
    return { ok: false, code: "expired" };
  }
  if (row.purpose !== purpose) return { ok: false, code: "purpose" };
  if (row.pin_ok !== true) return { ok: false, code: "pin_missing" };
  // The face step must ALSO have completed on the same row — a PIN-only
  // token (face_ok=false) authorises nothing.
  if (row.face_ok !== true) return { ok: false, code: "face_missing" };
  const userId = Number(row.user_id);
  if (expectedUserId != null && userId !== expectedUserId) {
    return { ok: false, code: "member" };
  }
  const taskId = row.task_id == null ? null : Number(row.task_id);
  if (expectedTaskId != null) {
    if (taskId !== expectedTaskId) return { ok: false, code: "task" };
  } else if (taskId != null && purpose !== "end_task") {
    // A task-bound authorization must not be spent on a different action.
    return { ok: false, code: "task" };
  }
  const upd = await q.query(
    `UPDATE staff_verifications SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL
     RETURNING id`,
    [hashToken(token)],
  );
  if (upd.rows.length === 0) return { ok: false, code: "used" };
  return { ok: true, userId, verificationId: Number(upd.rows[0].id), taskId };
}

/** Audit trail entry — never contains PIN material. */
export async function recordPinAttempt(
  q: Queryable,
  userId: number | null,
  attempt:
    | "success"
    | "failed"
    | "locked_out"
    | "enroll"
    | "change"
    | "reset_self"
    | "reset_admin",
  actorAdminId?: number | null,
  departmentId?: number | null,
): Promise<void> {
  await q.query(
    `INSERT INTO staff_pin_attempts (user_id, attempt, actor_admin_id, department_id)
     VALUES ($1, $2, $3, $4)`,
    [userId, attempt, actorAdminId ?? null, departmentId ?? null],
  );
}
