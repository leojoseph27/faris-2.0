import { NextResponse } from "next/server";
import {
  extFor,
  saveMediaAttachment,
  saveUploadedFile,
  streamToFile,
  uniqueName,
} from "@/lib/uploads";
import { TASK_ENDED_CODE, TASK_ENDED_ERROR } from "@/lib/taskLifecycle";
import { resolveStaff } from "@/lib/staffAuth";
import { requireMediaStorage } from "@/lib/mediaStorage";
import pool from "@/lib/db";

/**
 * Media upload endpoint (photos + videos).
 *
 * Authorization: the signed-in staff member (httpOnly session cookie) and
 * owner of `taskId` — a member cannot write under another member's task,
 * and an anonymous caller is 401. The owner check runs before anything is
 * read from the request body.
 *
 * Two modes:
 * - RAW STREAM (preferred for large files): client POSTs the raw blob as
 *   the request body with metadata in the query string. The body is
 *   piped straight to disk — no memory buffering, no Server Action
 *   body cap, no application-level size limit.
 * - MULTIPART (compatibility fallback): standard FormData POST.
 *
 * No arbitrary size limit is enforced here; only type validation and
 * empty-body checks apply. Reverse proxies (none in this dev setup) or
 * hosting platforms may impose their own limits.
 *
 * A task that has already ended — the staff member ended it, or the
 * Superadmin stopped it — takes no new media: the upload is refused with
 * 409 before anything is written.
 */

/** The running task of the signed-in member, or null (401/404/409 handled). */
async function ownActiveTask(
  taskId: number,
): Promise<{ errorResponse?: NextResponse }> {
  const auth = await resolveStaff();
  if (!auth.ok) return { errorResponse: auth.response };
  if (!Number.isFinite(taskId) || taskId <= 0)
    return { errorResponse: NextResponse.json({ ok: false, error: "Invalid taskId." }, { status: 400 }) };
  const own = await pool.query(
    `SELECT 1 FROM tasks WHERE id = $1 AND labor_id = $2 AND status = 'active' LIMIT 1`,
    [taskId, auth.staff.userId],
  );
  if (!own.rows.length) {
    // Somebody else's task (or an ended one) looks the same from outside.
    const exists = await pool.query(`SELECT status FROM tasks WHERE id = $1`, [taskId]);
    if (exists.rows[0] && exists.rows[0].status === "active")
      return { errorResponse: NextResponse.json({ ok: false, error: "Not found." }, { status: 404 }) };
    return { errorResponse: NextResponse.json({ ok: false, error: TASK_ENDED_ERROR, code: TASK_ENDED_CODE }, { status: 409 }) };
  }
  return {};
}

export async function POST(req: Request) {
  // Refuse clearly (503) when this environment cannot persist media
  // (Vercel production/preview without a Blob store) — before a single
  // byte of the body is read, instead of crashing mid-stream with an
  // ENOENT (found in production testing).
  try {
    requireMediaStorage();
  } catch (e) {
    const err = e as { message?: string; code?: string; status?: number };
    return NextResponse.json(
      {
        ok: false,
        error: err.message ?? "Media storage is not configured.",
        code: err.code ?? "media_storage_not_configured",
      },
      { status: err.status ?? 503 },
    );
  }

  try {
    const url = new URL(req.url);
    const contentType = req.headers.get("content-type") ?? "";

    // ---- Raw streaming mode: ownership is verified before the body is read ----
    if (!contentType.startsWith("multipart/form-data")) {
      const taskId = Number(url.searchParams.get("taskId"));
      const kind = url.searchParams.get("kind") === "video" ? "video" : "photo";
      const durationRaw = url.searchParams.get("duration");
      const clientUploadId = url.searchParams.get("clientUploadId");
      const mime = contentType || "application/octet-stream";
      const gate = await ownActiveTask(taskId);
      if (gate.errorResponse) return gate.errorResponse;
      if (!mime.startsWith("image/") && !mime.startsWith("video/"))
        return NextResponse.json(
          { ok: false, error: `Unsupported file type: ${mime}.` },
          { status: 400 },
        );

      const ext = extFor(mime, "");
      const fileName = uniqueName(`task${taskId}-${kind}`) + (ext !== "bin" ? `.${ext}` : "");
      const filePath = await streamToFile(req.body, fileName);
      const result = await saveMediaAttachment(
        taskId,
        filePath,
        mime,
        kind as "photo" | "video",
        durationRaw ? Math.round(Number(durationRaw)) : undefined,
        clientUploadId && clientUploadId.length >= 8 && clientUploadId.length <= 128 ? clientUploadId : null,
      );
      if (!result.ok)
        return NextResponse.json(result, { status: result.code === TASK_ENDED_CODE ? 409 : 400 });
      return NextResponse.json(result);
    }

    // ---- Multipart compatibility mode ----
    const form = await req.formData();
    const taskId = Number(form.get("taskId"));
    const file = form.get("file");
    const kind = form.get("kind") === "video" ? "video" : "photo";
    const durationRaw = form.get("duration");
    const clientUploadRaw = form.get("clientUploadId");

    if (!Number.isFinite(taskId) || taskId <= 0)
      return NextResponse.json({ ok: false, error: "Invalid taskId." }, { status: 400 });
    const gate = await ownActiveTask(taskId);
    if (gate.errorResponse) return gate.errorResponse;
    if (!(file instanceof File))
      return NextResponse.json({ ok: false, error: "No file received." }, { status: 400 });

    const result = await saveUploadedFile(
      taskId,
      file,
      kind as "photo" | "video",
      durationRaw ? Math.round(Number(durationRaw)) : undefined,
      typeof clientUploadRaw === "string" && clientUploadRaw.length >= 8 && clientUploadRaw.length <= 128
        ? clientUploadRaw
        : null,
    );
    if (!result.ok)
      return NextResponse.json(result, { status: result.code === TASK_ENDED_CODE ? 409 : 400 });
    return NextResponse.json(result);
  } catch (e) {
    console.error("POST /api/attachments failed:", e);
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "Upload failed." },
      { status: 500 },
    );
  }
}
