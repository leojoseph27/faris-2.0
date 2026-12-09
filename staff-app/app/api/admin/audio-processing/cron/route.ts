import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { advanceProcessing } from "@/lib/audioProcessing";

/**
 * Server-side scheduler entry point (Vercel Cron / external cron).
 *
 * Advances up to MAX_JOBS pending jobs by ONE stage per invocation.
 * Auth: Vercel Cron automatically sends `Authorization: Bearer
 * $CRON_SECRET` when the CRON_SECRET environment variable is set on the
 * project — configure the same value in the deployment environment.
 *
 * Vercel Cron precision depends on the plan (Hobby = once per day;
 * Pro = every minute). Pending jobs simply wait between invocations —
 * the pipeline is fully resumable, so no work is lost.
 */

const MAX_JOBS = 5;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json(
      { error: "CRON_SECRET not configured — cron disabled." },
      { status: 403 },
    );
  }
  const auth = request.headers.get("authorization") ?? "";
  if (auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorised." }, { status: 401 });
  }

  const pending = await pool.query(
    `SELECT audio_log_id, task_id FROM audio_processing
     WHERE status IN ('pending','transcribing','translating','reporting')
     ORDER BY updated_at ASC LIMIT ${MAX_JOBS}`,
  );

  const advanced: Array<{ audio_log_id: number; status: string; stage: string }> = [];
  for (const row of pending.rows) {
    try {
      await advanceProcessing(row.audio_log_id);
      const cur = await pool.query(
        `SELECT status, stage FROM audio_processing WHERE audio_log_id=$1`,
        [row.audio_log_id],
      );
      advanced.push({
        audio_log_id: row.audio_log_id,
        status: cur.rows[0]?.status ?? "?",
        stage: cur.rows[0]?.stage ?? "?",
      });
    } catch (e) {
      advanced.push({
        audio_log_id: row.audio_log_id,
        status: "error",
        stage: e instanceof Error ? e.message.slice(0, 100) : "unknown",
      });
    }
  }

  return NextResponse.json({
    ok: true,
    considered: pending.rows.length,
    advanced,
  });
}
