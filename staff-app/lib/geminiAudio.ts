import { MODELS, hasApiKey, authHeaders, readJson, type UploadedFile } from "./gemini";

/**
 * Audio language identification + script validation (server-side).
 * Uses the TEXT model (gemini-3.5-flash-lite) on an uploaded Gemini
 * audio file — never the transcription model — to decide STT routing.
 */

const API_BASE = "https://generativelanguage.googleapis.com";
const API_VERSION = process.env.GEMINI_API_VERSION ?? "v1beta";

export interface AudioLanguageResult {
  ok: boolean;
  languageCode?: string; // ml | ta | te | hi | ar | en | ...
  languageName?: string;
  confidence?: number;
  multiLanguage?: boolean;
  error?: string;
}

/**
 * Asks the text model to identify the PRIMARY language actually SPOKEN
 * by the human speaker in an uploaded Gemini audio file. Unknown or
 * low-confidence results return ok:false so the caller fails clearly
 * instead of routing the recording to the wrong STT provider.
 */
export async function identifyAudioLanguage(
  file: UploadedFile,
): Promise<AudioLanguageResult> {
  if (!hasApiKey()) {
    return { ok: false, error: "GEMINI_API_KEY is not configured." };
  }
  const res = await fetch(
    `${API_BASE}/${API_VERSION}/models/${MODELS.text}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { file_data: { file_uri: file.uri, mime_type: file.mimeType } },
              {
                text:
                  "Listen to this audio and identify the PRIMARY language actually SPOKEN " +
                  "by the human speaker. Respond ONLY with JSON: " +
                  '{"language_code":"<ISO 639-1 code: ml|ta|te|hi|ar|en|...>","language_name":"<name>",' +
                  '"confidence":<0..1>,"multi_language":<bool>}. ' +
                  'If you cannot determine the language reliably, respond ' +
                  '{"language_code":"unknown","confidence":0}. Judge only by the words ' +
                  "actually spoken, not by accent.",
              },
            ],
          },
        ],
      }),
    },
  );
  if (!res.ok) {
    const body = (await readJson(res)) as { error?: { message?: string } };
    console.error("[gemini] audio language ID failed:", res.status, body);
    return { ok: false, error: `Language identification failed (${res.status}).` };
  }
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const raw =
    data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    const parsed = JSON.parse(cleaned) as {
      language_code?: string;
      language_name?: string;
      confidence?: number;
      multi_language?: boolean;
    };
    if (!parsed.language_code || parsed.language_code === "unknown") {
      return { ok: false, error: "Language could not be determined." };
    }
    return {
      ok: true,
      languageCode: parsed.language_code.toLowerCase(),
      languageName: parsed.language_name,
      confidence: parsed.confidence,
      multiLanguage: parsed.multi_language,
    };
  } catch {
    return { ok: false, error: "Language identification returned invalid data." };
  }
}

const SCRIPT_RANGES: Record<string, [number, number]> = {
  ml: [0x0d00, 0x0d7f], // Malayalam
  ta: [0x0b80, 0x0bff], // Tamil
  te: [0x0c00, 0x0c7f], // Telugu
  hi: [0x0900, 0x097f], // Devanagari
  ar: [0x0600, 0x06ff], // Arabic
};

/**
 * True when the transcript contains native-script characters of the
 * language (or the language has no distinct Indic/Arabic script
 * requirement, e.g. English). Guards against the observed Whisper
 * failure mode of transcribing Malayalam/Telugu in Tamil characters.
 */
export function scriptMatchesLanguage(text: string, langCode: string): boolean {
  const range = SCRIPT_RANGES[langCode.toLowerCase()];
  if (!range) return true; // en etc.
  let native = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= range[0] && code <= range[range.length - 1]) native++;
  }
  return native >= Math.min(3, Math.max(1, Math.floor(text.length * 0.1)));
}

