"use server";

import pool from "@/lib/db";
import { generateJson } from "@/lib/gemini";

/**
 * Consolidated AI report pipeline (the core of the system).
 *
 * Processing sequence — matches the product rules exactly:
 *   1. Retrieve every audio recording belonging to the task, in order.
 *   2. Each recording already has its own verbatim transcription
 *      (`raw_transcript`) plus English and Arabic translations stored in
 *      `audio_logs` — nothing is summarised away.
 *   3. Merge all recordings in recording order.
 *   4. Build the full English (British) report.
 *   5. Build the full Arabic report (equivalent content, not a summary).
 *   6. Store both versions on the same `ai_reports` row for the task.
 *
 * TODO: Insert GEMINI_API_KEY here later.
 * Steps 2–5 are currently assembled from the stored per-recording
 * translations (deterministic merge). Once Gemini is wired, each step
 * becomes a Gemini call: transcribe → translate EN → translate AR →
 * organised consolidated report, and this function's merge/validation
 * logic stays identical.
 */

export interface AiSection {
  id: string;
  titleEn: string;
  titleAr: string;
  bodyEn?: string;
  bodyAr?: string;
  bulletsEn?: string[];
  bulletsAr?: string[];
}

export interface ConsolidatedReport {
  reportEn: AiSection[];
  reportAr: AiSection[];
}

/** Splits a translation into sentence-level bullets without losing text. */
function sentences(text: string): string[] {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  const parts = cleaned
    .split(/(?<=[.!?؟])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [cleaned];
}

/** Returns all audio logs for a task in recording order. */
async function getLogs(taskId: number) {
  const res = await pool.query(
    `SELECT l.id, l.audio_file_path,
            COALESCE(NULLIF(p.original_transcript, ''), l.raw_transcript) AS raw_transcript,
            COALESCE(NULLIF(p.transcript_en, ''), l.english_translation) AS english_translation,
            COALESCE(NULLIF(p.transcript_ar, ''), l.arabic_translation) AS arabic_translation
     FROM audio_logs l
     LEFT JOIN audio_processing p ON p.audio_log_id = l.id
     WHERE l.task_id = $1 ORDER BY l.timestamp, l.id`,
    [taskId],
  );
  return res.rows as Array<{
    id: number;
    audio_file_path: string;
    raw_transcript: string;
    english_translation: string;
    arabic_translation: string;
  }>;
}

/** Generates (or regenerates) the consolidated report for a task. */
export async function generateConsolidatedReport(
  taskId: number,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const logs = await getLogs(taskId);
    if (logs.length === 0) {
      return { ok: false, error: "No audio recordings for this task yet." };
    }

    // Numbered per-recording source material for the merge prompt:
    // original transcript + polished English translation.
    const source = logs
      .map((l, i) =>
        [
          `--- Recording ${i + 1} ---`,
          `Original transcript: ${l.raw_transcript || "(unavailable)"}`,
          `English translation: ${l.english_translation || "(unavailable)"}`,
        ].join("\n"),
      )
      .join("\n\n");

    const prompt = `You are consolidating ${logs.length} audio recording${logs.length === 1 ? "" : "s"} from ONE site-visit task into a single comprehensive organised report.

SOURCE RECORDINGS (verbatim transcripts + English translations):
${source}

RULES:
- Merge information from EVERY recording. Never use only one recording.
- Consolidate all UNIQUE information; when recordings repeat the same issue, merge the wording but keep any additional detail or emphasis from each mention.
- Preserve EVERY detail: issues, observations, equipment names, materials, quantities, measurements, actions, pending items, follow-up requirements. Never omit a detail because it seems minor.
- Never invent facts, quantities, actions or conclusions that were not stated.
- Remove hesitation, filler and duplicated wording only.
- Use these section types ONLY where they contain relevant information (skip empty ones):
  issues — "Issues and Observations" / "المشكلات والملاحظات"
  equipment — "Equipment and Materials" / "المعدات والمواد"
  actions — "Required Actions" / "الإجراءات المطلوبة"
  pending — "Pending Actions" / "الإجراءات المعلقة"
  follow_up — "Follow-up Requirements" / "متطلبات المتابعة"
  details — "Additional Details" / "تفاصيل إضافية"
- For each section provide: id (exactly one of: issues, equipment, actions, pending, follow_up, details), titleEn, titleAr, bodyEn, bodyAr (1-3 sentence overview), bulletsEn, bulletsAr (each specific detail as its own bullet).
- bulletsEn and bulletsAr must contain equivalent content.

Respond ONLY with JSON in this exact shape:
{"sections": [{"id":"...","titleEn":"...","titleAr":"...","bodyEn":"...","bodyAr":"...","bulletsEn":["..."],"bulletsAr":["..."]}]}`;

    // One automatic retry — Gemini intermittently returns 503/malformed JSON.
    let parsed: { sections: AiSection[] };
    try {
      parsed = await generateJson<{ sections: AiSection[] }>(prompt);
    } catch {
      parsed = await generateJson<{ sections: AiSection[] }>(prompt);
    }
    const reportEn = (parsed.sections ?? [])
      .filter((sec) => sec && sec.titleEn)
      .map((sec, i) => ({
        id: sec.id || `section-${i}`,
        titleEn: sec.titleEn,
        titleAr: sec.titleAr || sec.titleEn,
        bodyEn: sec.bodyEn,
        bodyAr: sec.bodyAr,
        bulletsEn: sec.bulletsEn ?? [],
        bulletsAr: sec.bulletsAr ?? [],
      }));
    if (!reportEn.length) {
      return { ok: false, error: "Gemini returned an empty consolidated report." };
    }
    // Arabic content is embedded in the same sections (titleAr/bodyAr/bulletsAr).
    const reportAr: AiSection[] = reportEn;

    await pool.query(
      `INSERT INTO ai_reports (task_id, report_en, report_ar)
       VALUES ($1, $2::jsonb, $3::jsonb)
       ON CONFLICT (task_id)
       DO UPDATE SET report_en = EXCLUDED.report_en,
                     report_ar = EXCLUDED.report_ar,
                     created_at = now()`,
      [taskId, JSON.stringify(reportEn), JSON.stringify(reportAr)],
    );
    return { ok: true };
  } catch (e) {
    console.error("generateConsolidatedReport failed:", e);
    return {
      ok: false,
      error: `Report generation failed: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/** Loads the stored consolidated report for a task (if generated). */
export async function getConsolidatedReport(
  taskId: number,
): Promise<ConsolidatedReport | null> {
  const res = await pool.query(
    `SELECT report_en, report_ar FROM ai_reports WHERE task_id = $1`,
    [taskId],
  );
  if (res.rows.length === 0) return null;
  return {
    reportEn: res.rows[0].report_en as AiSection[],
    reportAr: res.rows[0].report_ar as AiSection[],
  };
}
