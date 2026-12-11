import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { FACE_SERVICE_URL } from "@/lib/faceConfig";
import { resolveAdmin } from "@/lib/adminGuard";
import {
  isPinRequiredPurpose,
  isFaceOnlyPurpose,
  issueFaceIdentification,
  issueFaceOnlyAuthorization,
  type VerificationPurpose,
} from "@/lib/staffPin";
import { saveEvidencePhoto } from "@/lib/evidencePhoto";
import { checkRateLimit, recordFailure, clearFailures } from "@/lib/rateLimit";

/**
 * Proxies the face-recognition service (Python + FastAPI + OpenCV).
 * POST multipart/form-data with a `file` image → service response:
 *   { faceFound, embedding } for /embed
 *   { faceFound, matched, userId, name, similarity, threshold } for /verify
 *
 * `detect` returns only the YuNet face box of the sent frame
 *   { faceFound, face: { x, y, w, h, score } } — it is the live
 *   positioning check on the staff selfie screen and identifies nobody.
 *
 * `embed` is enrolment — used only by Admin staff registration — so it
 * requires an authenticated Admin (staff sessions and anonymous callers
 * get 401/403). `verify` and `detect` stay open: they are the staff
 * face login used to start an assigned task.
 *
 * `verify` additionally checks that a recognised member may currently
 * work. The face service matches on embeddings alone and knows nothing
 * about departments, so a member whose department was deleted (archived)
 * would still be recognised; here the answer becomes an unmatched result
 * flagged `blocked`, and the staff app explains why instead of letting
 * them continue to the task-number step only to be refused.
 *
 * On a matched, eligible verification the route issues the single-use
 * face-verification token for the NEXT step of the workflow: the client
 * names the purpose in the frame upload —
 *
 *   purpose=check_in    → Check In (POST /api/staff/checkins consumes it)
 *   purpose=task_start  → starting an assigned ticket
 *                          (POST /api/staff/tickets/[id]/start consumes it)
 *
 * The token is bound to the member and the operation, expires after ten
 * minutes and can be used exactly once; only its hash is stored. Without a
 * purpose field no token is issued (the login flow does not need one).
 */
async function forward(
  path: string,
  request: Request,
): Promise<
  | {
      body: Record<string, unknown>;
      purpose: VerificationPurpose | null;
      pinToken: string | null;
      evidence: Uint8Array | null;
      status?: undefined;
    }
  | {
      body: Record<string, unknown>;
      purpose: null;
      pinToken: null;
      evidence: null;
      status: number;
    }
> {
  if (!FACE_SERVICE_URL) {
    // No face service is configured in this environment (Vercel without
    // the service binding): fail clearly instead of a connection timeout.
    return {
      body: { error: "Face recognition service is not configured." },
      purpose: null,
      pinToken: null,
      evidence: null,
      status: 503,
    };
  }
  const form = await request.formData();
  const purposeRaw = form.get("purpose");
  const pinTokenRaw = form.get("pinToken");
  const fileRaw = form.get("file");
  try {
    const res = await fetch(`${FACE_SERVICE_URL}${path}`, {
      method: "POST",
      body: form,
    });
    if (!res.ok) {
      return {
        body: { error: `Face service responded ${res.status}` },
        purpose: null,
        pinToken: null,
        evidence: null,
        status: 502,
      };
    }
    const body = (await res.json()) as Record<string, unknown>;
    let purpose: VerificationPurpose | null = null;
    if (typeof purposeRaw === "string") {
      if (isPinRequiredPurpose(purposeRaw) || isFaceOnlyPurpose(purposeRaw)) {
        purpose = purposeRaw;
      }
    }
    return {
      body,
      purpose,
      pinToken: typeof pinTokenRaw === "string" && pinTokenRaw.length >= 16 ? pinTokenRaw : null,
      evidence: fileRaw instanceof File && purpose ? new Uint8Array(await fileRaw.arrayBuffer()) : null,
    };
  } catch {
    recordFailure(`face-verify:${request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local"}`);
    return {
      body: { error: "Face recognition service is unreachable." } as Record<string, unknown>,
      status: 503 as const,
      purpose: null,
      pinToken: null,
      evidence: null,
    };
  }
}

export async function POST(request: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (action !== "embed" && action !== "verify" && action !== "detect") {
    return NextResponse.json({ error: "Unknown action." }, { status: 404 });
  }
  if (action === "embed") {
    const auth = await resolveAdmin();
    if (!auth.ok) return auth.response;
  }

  const forwarded = await forward(`/${action}`, request);
  if (action !== "verify") {
    return NextResponse.json(forwarded.body, { status: forwarded.status ?? 200 });
  }

  const result = forwarded.body as { matched?: boolean; userId?: number };
  if (!result?.matched || !result.userId) {
    return NextResponse.json(result, { status: forwarded.status ?? 200 });
  }

  const respond = (extra: Record<string, unknown> = {}) =>
    NextResponse.json({ ...result, ...extra }, { status: forwarded.status ?? 200 });

  try {
    const eligible = await pool.query(
      `SELECT 1
       FROM users u JOIN departments d ON d.id = u.department_id AND d.status = 'active'
       WHERE u.id = $1 AND u.role = 'labor' AND u.removed_at IS NULL`,
      [result.userId],
    );
    if (!eligible.rows.length) {
      return NextResponse.json({ faceFound: true, matched: false, blocked: true });
    }
    // The member may work. Issue the operation-bound verification the
    // workflow's next step consumes — under the two-step model:
    //   check_in / task_start / end_task: complete the PIN-only
    //     authorization created by /api/staff/verify/pin. The face match
    //     must be of the SAME member the PIN belonged to; anything else is
    //     refused, and no token is issued at all.
    //   pin_enroll / pin_reset: face-only identity proof for exactly one
    //     PIN-setting call (no PIN exists yet, or it is being recovered).
    // The captured frame is saved as private evidence on the combined row.
    if (forwarded.purpose) {
      const purpose = forwarded.purpose;
      // Per-IP rate limit on verification attempts (brute-force guard that
      // does not depend on any identity).
      const ip =
        request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
      const ipKey = `face-verify:${ip}`;
      const ipLimit = checkRateLimit(ipKey);
      if (!ipLimit.allowed) {
        return NextResponse.json(
          { error: "Too many attempts. Try again later.", code: "rate_limited" },
          { status: 429, headers: { "Retry-After": String(ipLimit.retryAfterSec) } },
        );
      }
      const evidencePath = forwarded.evidence
        ? await saveEvidencePhoto(result.userId, Buffer.from(forwarded.evidence))
        : null;
      if (isPinRequiredPurpose(purpose)) {
        // FACE FIRST: identify the member server-side and issue the
        // face-identified authorization (member id comes from the face
        // match, never from the browser). The PIN step must complete it
        // before it authorises anything.
        const issued = await issueFaceIdentification(
          pool,
          result.userId,
          purpose,
          null,
          evidencePath,
        );
        clearFailures(ipKey);
        return respond({
          token: issued.token,
          tokenExpiresAt: issued.expiresAt.toISOString(),
          purpose,
        });
      }
      // Face-only identity proof (PIN enrollment / forgot-PIN reset).
      const issued = await issueFaceOnlyAuthorization(pool, result.userId, purpose, evidencePath);
      clearFailures(ipKey);
      return respond({ token: issued.token, tokenExpiresAt: issued.expiresAt.toISOString() });
    }
    return respond();
  } catch (e) {
    // Unable to confirm eligibility — fail closed; the definitive check
    // in startTask would refuse anyway.
    console.error("[/api/face/verify] eligibility check failed:", e);
    return NextResponse.json({ faceFound: true, matched: false, blocked: true });
  }
}
