import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { NextResponse } from "next/server";
import {
  hasApiKey,
  uploadAudioFile,
  transcribeUploaded,
  generateText,
} from "@/lib/gemini";
import { identifyAudioLanguage, scriptMatchesLanguage } from "@/lib/geminiAudio";
import pool from "@/lib/db";
import { resolveStaff } from "@/lib/staffAuth";

// Heavy AI pipeline (upload + STT + translations) — needs extended
// function duration (Vercel Pro up to 300s; Hobby 10s will time out).
export const maxDuration = 300;

/**
 * Live-audio translation endpoint.
 *
 * Receives multipart/form-data with:
 *   - audio: the recorded WebM blob
 *   - taskId: the active task id
 *
 * STT routing:
 *   ALL languages → Gemini verbatim transcription. Malayalam & Telugu
 *   get a native-script-validated prompt (commonly confused with Tamil).
 *
 * Returns { raw, english, arabic, language } which the caller persists
 * to `audio_logs` via the /api/audio upload. GEMINI_API_KEY stays
 * server-side only (never exposed to the browser).
 */

function extFor(mime: string, name: string): string {
  if (mime.includes("webm")) return ".webm";
  if (mime.includes("mp4") || mime.includes("m4a")) return ".m4a";
  if (mime.includes("mpeg")) return ".mp3";
  if (mime.includes("wav")) return ".wav";
  if (mime.includes("ogg")) return ".ogg";
  return path.extname(name) || ".webm";
}

const GEMINI_GENERIC_PROMPT =
  "Transcribe this audio recording VERBATIM in the language actually spoken by the " +
  "human speaker, using that language's native script. Preserve every sentence, " +
  "name, number and technical term exactly as spoken. Do not translate, summarise " +
  "or paraphrase. If a word is unclear, mark it [unclear]. Respond with ONLY the " +
  "transcript text.";

export async function POST(request: Request) {
  // Temp file is always cleaned up, even on the error paths.
  let tmpPath: string | null = null;
  try {
    const formData = await request.formData();
    const audio = formData.get("audio") as File | null;
    const taskIdRaw = formData.get("taskId") as string | null;
    const taskId = Number(taskIdRaw);

    // Task owner + active task (Part 16): only the member who recorded the
    // clip, and only while their task is still running. Checked before the
    // AI pipeline runs; the session cookie names the member.
    const auth = await resolveStaff();
    if (!auth.ok) return auth.response;
    if (!Number.isFinite(taskId) || taskId <= 0) {
      return NextResponse.json({ error: "taskId is required." }, { status: 400 });
    }
    const own = await pool.query(
      "SELECT 1 FROM tasks WHERE id = $1 AND labor_id = $2 AND status = 'active' LIMIT 1",
      [taskId, auth.staff.userId],
    );
    if (!own.rows.length) {
      return NextResponse.json({ error: "Not found." }, { status: 404 });
    }

    if (!audio || audio.size === 0) {
      return NextResponse.json({ error: "No audio received." }, { status: 400 });
    }

    console.log("[/api/translate] received audio blob:", {
      taskId: Number(taskIdRaw ?? 0),
      name: audio.name,
      type: audio.type,
      sizeBytes: audio.size,
    });

    if (!hasApiKey()) {
      return NextResponse.json(
        { error: "GEMINI_API_KEY is not configured." },
        { status: 503 },
      );
    }

    // Persist the blob to a temp file — the Gemini Files API upload
    // streams from disk and needs a real path for MIME detection.
    const bytes = Buffer.from(await audio.arrayBuffer());
    tmpPath = path.join(
      os.tmpdir(),
      `live-audio-${Date.now()}-${Math.random().toString(36).slice(2)}${extFor(
        audio.type ?? "",
        audio.name ?? "audio.webm",
      )}`,
    );
    await fs.writeFile(tmpPath, bytes);

    const uploaded = await uploadAudioFile(
      tmpPath,
      `live-audio-${taskId ?? "na"}-${Date.now()}`,
    );

    // ---- Step 1: best-effort language identification (never a hard gate).
    const known = ["ml", "ta", "te", "hi", "ar", "en"];
    let langCode = "";
    let langName = "";
    try {
      const langRes = await identifyAudioLanguage(uploaded);
      if (langRes.ok && langRes.languageCode && known.includes(langRes.languageCode)) {
        langCode = langRes.languageCode;
        langName = langRes.languageName ?? langCode;
      }
    } catch (e) {
      console.error("[/api/translate] language ID failed — falling back:", e);
    }

    // ---- Step 2: verbatim STT via Gemini for ALL languages.
    const failures: string[] = [];
    let raw = "";
    let provider = "google-gemini";

    // 2a. Native-script prompt for Malayalam/Telugu (often confused
    // with Tamil by other providers) with script validation.
    if (langCode === "ml" || langCode === "te") {
      const languageName = langCode === "ml" ? "Malayalam" : "Telugu";
      try {
        const out = await transcribeUploaded(
          uploaded,
          `Transcribe this audio recording VERBATIM in ${languageName}, written in the ` +
            `${languageName} script ONLY (never Tamil or any other script). Preserve every ` +
            `sentence, name, number, date and technical term exactly as spoken. Do not ` +
            `translate, summarise or paraphrase. If a word is unclear, mark it [unclear]. ` +
            `Respond with ONLY the transcript text.`,
        );
        const text = out.text.trim();
        if (text && scriptMatchesLanguage(text, langCode)) {
          raw = text;
        } else if (text) {
          failures.push(`Gemini ${languageName} transcription came back in the wrong script.`);
        } else {
          failures.push(`Gemini ${languageName} transcription was empty.`);
        }
      } catch (e) {
        failures.push(
          `Gemini ${languageName} transcription failed: ${e instanceof Error ? e.message : e}`,
        );
      }
    }

    // 2b. Gemini generic verbatim transcription (retry for ml/te, first
    // attempt for every other language).
    if (!raw) {
      try {
        const out = await transcribeUploaded(uploaded, GEMINI_GENERIC_PROMPT);
        const text = out.text.trim();
        if (text && (langCode !== "ml" && langCode !== "te" || scriptMatchesLanguage(text, langCode))) {
          raw = text;
        } else if (text) {
          failures.push("Gemini transcription came back in the wrong script.");
        } else {
          failures.push("Gemini transcription was empty.");
        }
      } catch (e) {
        failures.push(
          `Gemini transcription failed: ${e instanceof Error ? e.message : e}`,
        );
      }
    }

    if (!raw) {
      console.error("[/api/translate] all STT attempts failed:", failures);
      return NextResponse.json(
        {
          error:
            "No speech could be recognised in this recording. Please re-record and try again.",
        },
        { status: 422 },
      );
    }

    // ---- Step 3: translate the verbatim transcript (British English + Arabic).
    let english = "";
    let arabic = "";
    try {
      const enRes = await generateText(
        `Translate the following transcript into British English. Respond with ONLY the ` +
          `translation — no preamble, quotes or explanation.\n\nTranscript:\n${raw}`,
      );
      english = enRes.text.trim();
    } catch (e) {
      console.error("[/api/translate] English translation failed:", e);
    }
    try {
      const arRes = await generateText(
        `Translate the following transcript into Arabic. Respond with ONLY the ` +
          `translation — no preamble, quotes or explanation.\n\nTranscript:\n${raw}`,
      );
      arabic = arRes.text.trim();
    } catch (e) {
      console.error("[/api/translate] Arabic translation failed:", e);
    }

    return NextResponse.json({
      raw,
      english,
      arabic,
      language: langName || langCode || "unknown",
      provider,
      mock: false,
      receivedBytes: audio.size,
      taskId: taskId ?? null,
    });
  } catch (e) {
    console.error("[/api/translate] failed:", e);
    const message =
      e instanceof Error ? e.message : "Transcription/translation failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    if (tmpPath) {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    }
  }
}
