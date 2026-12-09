import { NextResponse, after } from "next/server";

// Heavy AI/upload pipeline — needs the extended function duration
// (Vercel Pro: up to 300s; Hobby caps at 10s and WILL time out).
export const maxDuration = 300;
import pool from "@/lib/db";
import { resolveAdmin } from "@/lib/adminGuard";
import { authorizeAudioLog, authorizeTask } from "@/lib/departmentAccess";
import {
  advanceProcessing,
  ensureProcessingRow,
  getProcessingRowsForTask,
  runTranscribe,
} from "@/lib/audioProcessing";

/**
 * Admin audio-processing API (serverless-safe resumable pipeline).
 *
 * GET  ?taskId=<id>     → all processing rows for the task.
 * GET  ?audioLogId=<id> → status of one recording.
 * POST { audioLogId }   → create (if absent) and ADVANCE the job by one
 *                         stage. Each poll advances one stage — no
 *                         long-running background work, compatible with
 *                         serverless hosting. Atomic claims prevent
 *                         duplicate processing.
 *
 * Both require a valid management session cookie (verified server-side by
 * lib/adminGuard — replaces the old Edge middleware guard). The task or
 * recording addressed by id is checked against the caller's department: a
 * Department Admin receives 404 for rows that do not exist and 403 for rows
 * belonging to another department.
 */

export async function GET(request: Request) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const params = new URL(request.url).searchParams;
  const audioLogId = Number(params.get("audioLogId"));
  const taskId = Number(params.get("taskId"));

  if (Number.isFinite(audioLogId) && audioLogId > 0) {
    const access = await authorizeAudioLog(auth.admin, audioLogId);
    if (!access.ok) return access.response;
    const res = await pool.query(
      `SELECT audio_log_id, task_id, status, stage, error FROM audio_processing WHERE audio_log_id=$1`,
      [audioLogId],
    );
    return NextResponse.json({ ok: true, rows: res.rows });
  }
  if (!Number.isFinite(taskId) || taskId <= 0)
    return NextResponse.json({ error: "Invalid taskId." }, { status: 400 });
  const access = await authorizeTask(auth.admin, taskId);
  if (!access.ok) return access.response;
  const rows = await getProcessingRowsForTask(taskId);
  return NextResponse.json({ ok: true, rows });
}

export async function POST(request: Request) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;

  let body: { audioLogId?: number };
  try {
    body = (await request.json()) as { audioLogId?: number };
  } catch {
    return NextResponse.json({ error: "Invalid body." }, { status: 400 });
  }
  const audioLogId = Number(body.audioLogId);
  if (!Number.isFinite(audioLogId) || audioLogId <= 0)
    return NextResponse.json({ error: "Invalid audioLogId." }, { status: 400 });

  // Department check BEFORE anything is read or written for this recording.
  const access = await authorizeAudioLog(auth.admin, audioLogId);
  if (!access.ok) return access.response;

  // Validate ownership: the audio log must exist; keep its task linkage.
  const log = await pool.query(
    `SELECT id, task_id FROM audio_logs WHERE id=$1`,
    [audioLogId],
  );
  if (!log.rows.length)
    return NextResponse.json({ error: "Audio recording not found." }, { status: 404 });
  const taskId = log.rows[0].task_id as number;

  // Idempotent create — retries never duplicate rows.
  await ensureProcessingRow(audioLogId, taskId);

  const statusRes = await pool.query(
    `SELECT status, stage FROM audio_processing WHERE audio_log_id=$1`,
    [audioLogId],
  );
  const cur = statusRes.rows[0] ?? { status: "pending", stage: "transcribe" };

  // A failed STT job (e.g. transient provider 503) is retryable: reset
  // it to pending so the claim below reruns the transcription. Without
  // this the job would be stuck in 'failed' forever — the advanceProcessing
  // retry logic only covers the translation/report stages.
  let effective = cur;
  if (cur.status === "failed" && cur.stage === "stt-busy") {
    await pool.query(
      `UPDATE audio_processing SET status='pending', stage='transcribe', error=NULL, updated_at=now()
       WHERE audio_log_id=$1`,
      [audioLogId],
    );
    effective = { status: "pending", stage: "transcribe" };
  }

  if (effective.status === "pending") {
    // Claim the STT stage atomically, respond immediately, and run the
    // (possibly slow) transcription after the response via after().
    const claimed = await pool.query(
      `UPDATE audio_processing SET status='transcribing', stage='stt-busy', error=NULL, updated_at=now()
       WHERE audio_log_id=$1 AND status='pending' RETURNING audio_log_id`,
      [audioLogId],
    );
    if (claimed.rows.length) {
      after(async () => {
        try {
          await runTranscribe(audioLogId, taskId);
        } catch (e) {
          console.error("[audio-processing] background STT failed:", e);
          await pool
            .query(
              `UPDATE audio_processing SET status='failed', error=$2, updated_at=now()
               WHERE audio_log_id=$1`,
              [audioLogId, String(e).slice(0, 400)],
            )
            .catch(() => undefined);
        }
      });
    }
  } else if (effective.status === "transcribing" && effective.stage === "stt-busy") {
    // Background STT still running — nothing to advance yet.
  } else {
    // Advance ONE text stage; polling drives the remaining stages.
    await advanceProcessing(audioLogId);
  }

  const rows = await getProcessingRowsForTask(taskId);
  return NextResponse.json({ ok: true, rows });
}
