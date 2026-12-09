import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { resolveStaff } from "@/lib/staffAuth";

/**
 * Attach transcription/translation results to an already-uploaded audio
 * log. The live-audio pipeline (/api/translate) can take tens of
 * seconds; the recording itself is uploaded FIRST so the staff can
 * immediately start the next recording, and the finished transcripts
 * are persisted here afterwards — the recorder is never blocked by the
 * AI pipeline.
 */
export async function POST(req: Request) {
  try {
    const auth = await resolveStaff();
    if (!auth.ok) return auth.response;
    const body = (await req.json()) as {
      audioLogId?: number;
      raw?: string;
      en?: string;
      ar?: string;
    };
    const audioLogId = Number(body.audioLogId);
    if (!Number.isFinite(audioLogId) || audioLogId <= 0)
      return NextResponse.json({ ok: false, error: "Invalid audioLogId." }, { status: 400 });
    if (!body.raw?.trim() && !body.en?.trim() && !body.ar?.trim())
      return NextResponse.json({ ok: false, error: "No transcript content." }, { status: 400 });

    // Task owner only (Part 16): the log's task must belong to the
    // signed-in member; another member's log is "not found".
    const res = await pool.query(
      `UPDATE audio_logs l
       SET raw_transcript = COALESCE(NULLIF($2, ''), l.raw_transcript),
           english_translation = COALESCE(NULLIF($3, ''), l.english_translation),
           arabic_translation = COALESCE(NULLIF($4, ''), l.arabic_translation)
       WHERE l.id = $1
         AND l.task_id IN (SELECT id FROM tasks WHERE labor_id = $5)
       RETURNING l.id`,
      [audioLogId, body.raw?.trim() ?? "", body.en?.trim() ?? "", body.ar?.trim() ?? "", auth.staff.userId],
    );
    if (!res.rows.length)
      return NextResponse.json({ ok: false, error: "Audio log not found." }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("POST /api/audio/transcripts failed:", e);
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "Save failed." },
      { status: 500 },
    );
  }
}
