import { promises as fs } from "fs";
import path from "path";
import pool from "@/lib/db";
import {
  MODELS,
  uploadAudioFile,
  transcribeUploaded,
  generateJson,
  generateText,
} from "@/lib/gemini";
import { identifyAudioLanguage, scriptMatchesLanguage } from "@/lib/geminiAudio";

/**
 * Per-recording audio-processing pipeline — STT + Gemini text stages.
 *
 * SERVERLESS-SAFE RESUMABLE DESIGN: each call to advanceProcessing()
 * performs exactly ONE stage and persists the result. The admin UI
 * polls the status endpoint, and each poll advances the job one stage —
 * so processing works identically on a long-running dev server and on
 * serverless hosting (Vercel) where requests cannot run indefinitely.
 *
 * Stages (audio_processing.stage):
 *   transcribe → language → en → ar → report → done
 *
 * Statuses: pending | transcribing | translating | reporting |
 *           completed | failed
 *
 * - STT: Cloudflare Workers AI Whisper (primary; user-provided creds).
 *   If Cloudflare is not configured, falls back to Gemini
 *   gemini-3.5-transcribe. Quota/rate errors put the job back to
 *   'pending' (retry later) instead of failing it — never an infinite
 *   retry loop, and no paid Cloudflare billing is enabled.
 * - Text: Gemini flash-lite does language identification, British
 *   English + Arabic translations and the per-recording AI report.
 * - The ORIGINAL verbatim transcript is the source of truth and is
 *   never modified after it is saved.
 */

const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");


async function saveFields(audioLogId: number, fields: Record<string, unknown>) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  // JSONB columns must receive a JSON STRING: node-postgres serialises
  // JS arrays as Postgres array literals, which jsonb rejects with
  // "invalid input syntax for type json".
  const values = Object.values(fields).map((v) =>
    Array.isArray(v) ? JSON.stringify(v) : v,
  );
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(", ");
  await pool.query(
    `UPDATE audio_processing SET ${sets}, updated_at=now() WHERE audio_log_id=$1`,
    [audioLogId, ...values],
  );
}

async function failStage(audioLogId: number, msg: string) {
  console.error(`[audio-processing] log#${audioLogId} failed:`, msg);
  await pool.query(
    `UPDATE audio_processing SET status='failed', error=$2, updated_at=now()
     WHERE audio_log_id=$1`,
    [audioLogId, msg.slice(0, 400)],
  );
}

/** Quota/rate failures leave the job Pending for a later retry. */
function isQuotaError(msg: string): boolean {
  return /quota|rate limit|429/i.test(msg);
}

/** Speech-to-text stage with language-specific provider routing. */
export async function runTranscribe(audioLogId: number, taskId: number): Promise<void> {
  const logRes = await pool.query(
    `SELECT audio_file_path FROM audio_logs WHERE id=$1`,
    [audioLogId],
  );
  if (!logRes.rows.length) throw new Error("Audio log not found.");
  const filePath = path.join(
    UPLOAD_DIR,
    path.basename(logRes.rows[0].audio_file_path as string),
  );
  const stat = await fs.stat(filePath);
  if (stat.size < 512) throw new Error("Audio file is too small to transcribe.");

  // ---- Step 1: identify the spoken language BEFORE choosing a provider.
  // Uses Gemini flash-lite on a Gemini-uploaded copy of the audio; the
  // same upload is then reused for Gemini transcription when routed there.
  const known = ["ml", "ta", "te", "hi", "ar", "en"];
  const uploaded = await uploadAudioFile(
    filePath,
    `task${taskId}-audio-${audioLogId}-${Date.now()}`,
  );
  const langRes = await identifyAudioLanguage(uploaded);
  if (!langRes.ok || !langRes.languageCode || !known.includes(langRes.languageCode)) {
    // Uncertain detection → clear retryable failure; never guess a route.
    throw new Error(
      `Spoken language could not be determined reliably (${langRes.languageCode ?? langRes.error ?? "unknown"}). ` +
        "Retry — the job stays eligible for reprocessing.",
    );
  }
  const langCode = langRes.languageCode;
  await saveFields(audioLogId, {
    detected_language: langRes.languageName ?? langCode,
    language_confidence: langRes.confidence ?? null,
    multi_language: langRes.multiLanguage ?? null,
  });

  // ---- Step 2: transcribe with Gemini for ALL languages.
  // Malayalam and Telugu get a native-script-validated prompt (their
  // scripts are often confused with Tamil by other providers).
  const languageName: Record<string, string> = {
    ml: "Malayalam", te: "Telugu", ta: "Tamil", hi: "Hindi", ar: "Arabic", en: "English",
  };
  const isMlTe = langCode === "ml" || langCode === "te";
  const prompt = isMlTe
    ? `Transcribe this audio recording VERBATIM in ${languageName[langCode]}, written in the ` +
      `${languageName[langCode]} script ONLY (never Tamil or any other script). Preserve every ` +
      `sentence, name, number, date and technical term exactly as spoken. Do not ` +
      `translate, summarise or paraphrase. If a word is unclear, mark it [unclear].`
    : `Transcribe this audio recording VERBATIM in ${languageName[langCode] ?? "the language actually spoken"}, ` +
      `written in that language's native script. Preserve every sentence, name, number, date and ` +
      `technical term exactly as spoken. Do not translate, summarise or paraphrase. ` +
      `If a word is unclear, mark it [unclear].`;
  const out = await transcribeUploaded(uploaded, prompt);
  const text = out.text.trim();
  if (!text) throw new Error("Empty transcription returned.");
  if (isMlTe && !scriptMatchesLanguage(text, langCode)) {
    throw new Error(
      `Gemini transcription for ${languageName[langCode]} did not come back in the native script — refusing to save a wrong-script result. Retry.`,
    );
  }
  await saveFields(audioLogId, {
    original_transcript: text,
    stt_provider: "google-gemini",
    mock: out.mock,
    model_transcribe: MODELS.transcription,
    status: "translating",
    stage: "en",
  });
}

/**
 * Normalises whatever the text model returned into an array of section
 * objects. The model has been observed returning sections as an array,
 * a single object, or a JSON-encoded string of either.
 */
function normaliseSections(raw: unknown): Array<Record<string, unknown>> {
  let parsed: unknown = raw;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [];
    }
  }
  if (Array.isArray(parsed)) return parsed.filter((x) => x && typeof x === "object");
  if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.sections)) return normaliseSections(obj.sections);
    // single section object -> wrap it
    return [obj];
  }
  return [];
}

/**
 * Advances the processing job by ONE stage and persists the result.
 * Serverless-safe: the admin UI polling drives stage-by-stage progress;
 * atomic status claims prevent duplicate concurrent jobs.
 */
export async function advanceProcessing(audioLogId: number): Promise<void> {
  const rowRes = await pool.query(
    `SELECT audio_log_id, task_id, status, stage, original_transcript,
            detected_language, language_confidence, transcript_en, transcript_ar,
            mock, error
     FROM audio_processing WHERE audio_log_id=$1`,
    [audioLogId],
  );
  if (!rowRes.rows.length) throw new Error("Processing row not found.");
  const row = rowRes.rows[0];
  const status = row.status as string;
  const stage = (row.stage as string) ?? "transcribe";

  // Failed jobs are retryable: map the recorded stage back to its
  // in-progress status so the corresponding stage reruns below.
  if (status === "failed" && row.error !== null) {
    if (stage === "en" || stage === "ar") {
      await pool.query(
        `UPDATE audio_processing SET status='translating', updated_at=now()
         WHERE audio_log_id=$1`,
        [audioLogId],
      );
      return advanceProcessing(audioLogId);
    }
    if (stage === "report") {
      await pool.query(
        `UPDATE audio_processing SET status='reporting', updated_at=now()
         WHERE audio_log_id=$1`,
        [audioLogId],
      );
      return advanceProcessing(audioLogId);
    }
  }

  try {
    // Pending: claim atomically and run STT.
    if (status === "pending") {
      const claimed = await pool.query(
        `UPDATE audio_processing SET status='transcribing', stage='stt-busy', error=NULL, updated_at=now()
         WHERE audio_log_id=$1 AND status='pending'
         RETURNING audio_log_id`,
        [audioLogId],
      );
      if (claimed.rows.length) await runTranscribe(audioLogId, row.task_id as number);
      return;
    }

    // Transcribing: if STT is still running in the background (stage
    // 'stt-busy'), there is nothing to advance yet.
    if (status === "transcribing" && stage === "stt-busy") return;
    if (status === "transcribing") {
      await runTranscribe(audioLogId, row.task_id as number);
      return;
    }

    // Translating: EN then AR, persisted separately.
    if (status === "translating") {
      const transcript = row.original_transcript as string;
      if (!transcript.trim()) {
        // NEVER fabricate or complete a job without a real transcript.
        throw new Error(
          "No transcript available — the recording contained no recognisable speech.",
        );
      }
      if (!row.transcript_en) {
        const en = await generateText(
          "Translate this transcription into professional British English. " +
            "Rules: respond with ONLY the translation text — no preamble, no commentary. It is a TRANSLATION, not a summary — preserve every sentence, " +
            "name, number, date, measurement and technical term, keep the original " +
            "order, never invent details. Use British spelling.\n\n" +
            `Transcription:\n"""${transcript}"""`,
          { temperature: 0.2 },
        );
        await saveFields(audioLogId, { transcript_en: en.text.trim() });
        return; // one stage per call
      }
      if (!row.transcript_ar) {
        const ar = await generateText(
          "Translate this transcription into clear, professional Modern Standard Arabic. " +
            "Rules: respond with ONLY the translation text — no preamble, no commentary. It is a full TRANSLATION — preserve every sentence, name, number, date, " +
            "measurement and technical term, keep the original order, never invent details.\n\n" +
            `Transcription:\n"""${transcript}"""`,
          { temperature: 0.2 },
        );
        await saveFields(audioLogId, { transcript_ar: ar.text.trim() });
        await pool.query(
          `UPDATE audio_processing SET status='reporting', stage='report', updated_at=now()
           WHERE audio_log_id=$1`,
          [audioLogId],
        );
      }
      return;
    }

    // Reporting: per-recording AI report (EN + AR).
    if (status === "reporting") {
      const report = await generateJson<{
        sections: Array<{
          id: string;
          titleEn: string;
          titleAr: string;
          bodyEn?: string;
          bodyAr?: string;
          bulletsEn?: string[];
          bulletsAr?: string[];
        }>;
      }>(
        "You are writing a structured workplace report for an administrative " +
          "field-reporting system, based ONLY on this transcription (translations " +
          "are provided as context). Rules: never invent events, work, names, " +
          "numbers or dates that are not stated; do not turn uncertain statements " +
          "into confirmed facts; mark unclear parts as unclear; omit a section if " +
          "the recording gives no information for it. Use British English for the " +
          "English version and faithful Modern Standard Arabic for the Arabic " +
          "version (a translation of the English, not a new interpretation).\n\n" +
          "Choose any of these sections that apply: executive summary, main " +
          "observations, work performed, issues identified, actions taken, " +
          "pending actions, measurements and references, follow-up requirements, " +
          "recommendations. Respond ONLY as JSON: " +
          `{"sections":[{"id":"...","titleEn":"...","titleAr":"...",` +
          `"bodyEn":"...","bodyAr":"...","bulletsEn":["..."],"bulletsAr":["..."]}]}\n\n` +
          `Transcription:\n"""${row.original_transcript as string}"""\n\n` +
          `English translation:\n"""${(row.transcript_en as string) ?? (row.original_transcript as string)}"""`,
      );
      const sections = normaliseSections(report.sections);
      await saveFields(audioLogId, {
        report_en: sections,
        report_ar: sections,
        model_text: MODELS.text,
        status: "completed",
        stage: "done",
        error: null, // clear any earlier retry failure
      });
      // Keep audio_logs in sync (existing staff/admin views read these).
      await pool.query(
        `UPDATE audio_logs SET raw_transcript=$2, english_translation=$3, arabic_translation=$4
         WHERE id=$1 AND (raw_transcript IS NULL OR raw_transcript='')`,
        [
          audioLogId,
          row.original_transcript,
          row.transcript_en,
          row.transcript_ar,
        ],
      );
      return;
    }

    // completed / failed (without retry) → nothing to advance.
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[audio-processing] log#${audioLogId} failed at ${stage}:`, msg);
    if (isQuotaError(msg)) {
      // Free allowance exhausted: back to Pending, retry eligible later.
      await pool.query(
        `UPDATE audio_processing SET status='pending', error=$2, updated_at=now()
         WHERE audio_log_id=$1`,
        [audioLogId, msg.slice(0, 400)],
      );
      return;
    }
    await failStage(audioLogId, msg);
  }
}

/** Creates the processing row if absent (idempotent — no duplicates). */
export async function ensureProcessingRow(
  audioLogId: number,
  taskId: number,
): Promise<void> {
  await pool.query(
    `INSERT INTO audio_processing (audio_log_id, task_id, status, stage)
     VALUES ($1, $2, 'pending', 'queued')
     ON CONFLICT (audio_log_id) DO NOTHING`,
    [audioLogId, taskId],
  );
}

/** Returns all processing rows for a task. */
export async function getProcessingRowsForTask(
  taskId: number,
): Promise<Array<Record<string, unknown>>> {
  const res = await pool.query(
    `SELECT audio_log_id, task_id, status, stage, original_transcript,
            detected_language, language_confidence, multi_language,
            transcript_en, transcript_ar, report_en, report_ar, mock, error,
            model_transcribe, model_text, created_at, updated_at
     FROM audio_processing WHERE task_id=$1 ORDER BY audio_log_id`,
    [taskId],
  );
  return res.rows as Array<Record<string, unknown>>;
}
