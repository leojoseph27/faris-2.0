import pool from "@/lib/db";

/**
 * Enrolment sanity checks (read-only). A face template that is inconsistent
 * or that already looks like another employee is what later makes the
 * verifier confuse two people, so it is refused at registration:
 *
 *  1. the three captures must all be the same face (pairwise cosine);
 *  2. the new face must not already resemble a DIFFERENT registered member
 *     (guards against a duplicate registration or a wrong/low-quality
 *     capture sitting close to someone else's template).
 *
 * Thresholds mirror the service's matching policy and can be tuned with
 * FACE_ENROL_MIN_PAIRWISE / FACE_ENROL_MAX_OTHER once calibrated on real
 * registrations. No other member's name or score is ever returned.
 */
const MIN_PAIRWISE = Number(process.env.FACE_ENROL_MIN_PAIRWISE ?? 0.45);
const MAX_OTHER = Number(process.env.FACE_ENROL_MAX_OTHER ?? 0.45);
const DIM = 128;

function unit(v: number[]): number[] | null {
  if (!Array.isArray(v) || v.length !== DIM || v.some((x) => typeof x !== "number" || !Number.isFinite(x))) {
    return null;
  }
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return n > 0 ? v.map((x) => x / n) : null;
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export type EnrolmentCheck = { ok: true } | { ok: false; error: string; status: number };

export async function checkEnrolment(
  embeddings: number[][],
  excludeUserId?: number,
): Promise<EnrolmentCheck> {
  const mine = embeddings.map(unit);
  if (mine.some((m) => m === null)) {
    return { ok: false, status: 400, error: "A face capture was invalid. Please capture again." };
  }
  const caps = mine as number[][];
  for (let i = 0; i < caps.length; i++) {
    for (let j = i + 1; j < caps.length; j++) {
      if (dot(caps[i], caps[j]) < MIN_PAIRWISE) {
        return {
          ok: false,
          status: 422,
          error:
            "The three captures do not look like the same face. Make sure only the staff member is in view and capture all three again.",
        };
      }
    }
  }
  const rows = await pool.query(
    `SELECT face_embedding, face_embeddings
     FROM users
     WHERE role = 'labor' AND removed_at IS NULL
       AND ($1::int IS NULL OR id <> $1)
       AND (face_embeddings IS NOT NULL OR face_embedding IS NOT NULL)`,
    [excludeUserId ?? null],
  );
  for (const r of rows.rows as { face_embedding: unknown; face_embeddings: unknown }[]) {
    const stored: unknown[] = [];
    if (Array.isArray(r.face_embeddings)) stored.push(...r.face_embeddings);
    if (Array.isArray(r.face_embedding)) stored.push(r.face_embedding);
    for (const s of stored) {
      const o = unit(s as number[]);
      if (!o) continue;
      if (caps.some((c) => dot(c, o) >= MAX_OTHER)) {
        return {
          ok: false,
          status: 409,
          error:
            "This face looks too similar to an already registered staff member. Check the person is not already registered, then capture again in good lighting.",
        };
      }
    }
  }
  return { ok: true };
}
