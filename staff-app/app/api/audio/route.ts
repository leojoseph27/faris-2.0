import { NextResponse } from "next/server";

// Heavy AI/upload pipeline — needs the extended function duration
// (Vercel Pro: up to 300s; Hobby caps at 10s and WILL time out).
export const maxDuration = 300;
import {
  extFor,
  saveMediaAudio,
  saveUploadedAudio,
  streamToFile,
  uniqueName,
} from "@/lib/uploads";
import { TASK_ENDED_CODE, TASK_ENDED_ERROR } from "@/lib/taskLifecycle";
import pool from "@/lib/db";
import { resolveStaff } from "@/lib/staffAuth";
import { requireMediaStorage } from "@/lib/mediaStorage";

/**
 * Audio upload endpoint.
 *
 * RAW STREAM mode (preferred): the recorded blob is POSTed as the raw
 * request body; metadata (taskId, duration, transcripts) travels in the
 * query string. Streamed straight to disk — works for any length,
 * no Server Action 1 MB cap.
 * MULTIPART mode kept as a compatibility fallback.
 *
 * Authorization: the signed-in staff member and owner of `taskId` (the
 * httpOnly session cookie names the member; the browser is never trusted).
 *
 * A task that has already ended — the staff member ended it, or the
 * Superadmin stopped it — takes no new recordings: the upload is refused
 * with 409 before anything is written.
 */

/** The running task of the signed-in member, or a refusal response. */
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

    // ---- Raw streaming mode ----
    if (!contentType.startsWith("multipart/form-data")) {
      const taskId = Number(url.searchParams.get("taskId"));
      const durationRaw = url.searchParams.get("duration");
      const clientUploadId = url.searchParams.get("clientUploadId");
      const mime = contentType || "application/octet-stream";
      const gate = await ownActiveTask(taskId);
      if (gate.errorResponse) return gate.errorResponse;
      if (!mime.startsWith("audio/") && !/^audio$/i.test(url.searchParams.get("kind") ?? ""))
        return NextResponse.json(
          { ok: false, error: `Unsupported audio type: ${mime}.` },
          { status: 400 },
        );

      const ext = extFor(mime, "");
      const fileName = uniqueName(`task${taskId}-audio`) + (ext !== "bin" ? `.${ext}` : "");
      const filePath = await streamToFile(req.body, fileName);
      const result = await saveMediaAudio(
        taskId,
        filePath,
        durationRaw ? Math.round(Number(durationRaw)) : 0,
        {
          raw: url.searchParams.get("raw") ?? "",
          en: url.searchParams.get("en") ?? "",
          ar: url.searchParams.get("ar") ?? "",
        },
        clientUploadId && clientUploadId.length >= 8 && clientUploadId.length <= 128 ? clientUploadId : null,
      );
      if (!result.ok)
        return NextResponse.json(result, { status: result.code === TASK_ENDED_CODE ? 409 : 400 });
      return NextResponse.json(result);
    }

    // ---- Multipart compatibility mode ----
    const form = await req.formData();
    const taskId = Number(form.get("taskId"));
    const file = form.get("audio");
    const durationRaw = form.get("duration");

    if (!Number.isFinite(taskId) || taskId <= 0)
      return NextResponse.json({ ok: false, error: "Invalid taskId." }, { status: 400 });
    const gate = await ownActiveTask(taskId);
    if (gate.errorResponse) return gate.errorResponse;
    if (!(file instanceof File))
      return NextResponse.json({ ok: false, error: "No audio received." }, { status: 400 });

    const result = await saveUploadedAudio(taskId, file, durationRaw ? Math.round(Number(durationRaw)) : 0, {
      raw: (form.get("raw") as string) || "",
      en: (form.get("en") as string) || "",
      ar: (form.get("ar") as string) || "",
    });
    if (!result.ok)
      return NextResponse.json(result, { status: result.code === TASK_ENDED_CODE ? 409 : 400 });
    return NextResponse.json(result);
  } catch (e) {
    console.error("POST /api/audio failed:", e);
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "Upload failed." },
      { status: 500 },
    );
  }
}
