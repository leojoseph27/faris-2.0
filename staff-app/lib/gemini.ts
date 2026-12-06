import { promises as fs } from "fs";

/**
 * Server-side Google Gemini client for the audio pipeline.
 *
 * Two models with strictly separated responsibilities:
 *   - GEMINI_TRANSCRIPTION_MODEL (gemini-3.5-transcribe): audio → verbatim
 *     transcription, via the Files API + Interactions API (v1beta).
 *   - GEMINI_MODEL (gemini-3.5-flash-lite): language identification,
 *     translations, cleanup, per-recording AI report + Arabic version.
 *
 * The API key NEVER leaves the server; errors are returned as short
 * messages and full provider errors only go to the server log.
 *
 * When GEMINI_API_KEY is empty the client runs in SIMULATION mode
 * (mock=true): every call is clearly marked `mock: true` so nothing is
 * ever mistaken for real provider output. Adding the key switches the
 * same pipeline to live calls with no code change.
 */

const API_BASE = "https://generativelanguage.googleapis.com";

export const MODELS = {
  text: process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite",
  transcription: process.env.GEMINI_TRANSCRIPTION_MODEL ?? "gemini-3.5-transcribe",
};
export const API_VERSION = process.env.GEMINI_API_VERSION ?? "v1beta";

export function hasApiKey(): boolean {
  return Boolean(process.env.GEMINI_API_KEY);
}

function apiKey(): string {
  const k = process.env.GEMINI_API_KEY ?? "";
  if (!k) throw new Error("GEMINI_API_KEY is not configured (simulation mode).");
  return k;
}

export function authHeaders(): Record<string, string> {
  return { "x-goog-api-key": apiKey() };
}

export async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 200) };
  }
}

/* ------------------------------------------------------------------ */
/* Text model (gemini-3.5-flash-lite)                                  */
/* ------------------------------------------------------------------ */

export interface TextResult {
  text: string;
  mock: boolean;
}

/** One-shot text generation. Throws short messages on failure. */
export async function generateText(
  prompt: string,
  opts: { json?: boolean; temperature?: number } = {},
): Promise<TextResult> {
  if (!hasApiKey()) {
    // SIMULATED mode is strictly restricted to development/testing.
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "GEMINI_API_KEY is not configured — simulated processing is disabled in production.",
      );
    }
    return mockText();
  }
  // Retry transient provider failures (429 rate limit / 5xx) with backoff.
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, attempt === 1 ? 5000 : 15000));
    try {
      return await generateTextOnce(prompt, opts);
    } catch (e) {
      lastErr = e as Error;
      const m = lastErr.message;
      if (!/50[03]|429|overloaded|timeout|fetch failed|headers/i.test(m)) throw e;
    }
  }
  throw lastErr ?? new Error("Gemini text request failed.");
}

async function generateTextOnce(
  prompt: string,
  opts: { json?: boolean; temperature?: number } = {},
): Promise<TextResult> {
  if (!hasApiKey()) return mockText();
  const res = await fetch(
    `${API_BASE}/${API_VERSION}/models/${MODELS.text}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          ...(opts.json ? { responseMimeType: "application/json" } : {}),
          temperature: opts.temperature ?? 0.3,
        },
      }),
    },
  );
  if (!res.ok) {
    const body = (await readJson(res)) as { error?: { message?: string } };
    console.error("[gemini] text failed:", res.status, body);
    throw new Error(
      `Gemini text request failed (${res.status}). Check server logs / API key.`,
    );
  }
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text =
    data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ??
    "";
  return { text, mock: false };
}

/** Text generation that expects a JSON object back. */
export async function generateJson<T>(prompt: string): Promise<T> {
  const { text, mock } = await generateText(prompt, { json: true });
  if (mock) return JSON.parse(text) as T;
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  return JSON.parse(cleaned) as T;
}

/* ------------------------------------------------------------------ */
/* Files API + Interactions API (transcription model)                  */
/* ------------------------------------------------------------------ */

export interface UploadedFile {
  uri: string;
  mimeType: string;
  name: string;
}

function guessMime(path: string): string {
  if (path.endsWith(".webm")) return "audio/webm";
  if (path.endsWith(".m4a")) return "audio/m4a";
  if (path.endsWith(".mp4")) return "audio/mp4";
  if (path.endsWith(".mp3")) return "audio/mpeg";
  if (path.endsWith(".wav")) return "audio/wav";
  if (path.endsWith(".ogg")) return "audio/ogg";
  return "application/octet-stream";
}

/**
 * Uploads an audio file through the Files API (resumable protocol) and
 * waits until the file state is ACTIVE. Bytes are streamed from disk in
 * 8 MB chunks — the file is never duplicated fully in memory.
 */
export async function uploadAudioFile(
  filePath: string,
  displayName: string,
): Promise<UploadedFile> {
  const stat = await fs.stat(filePath);
  const total = stat.size;
  const mime = guessMime(filePath);
  // The upload endpoint requires the key as a query parameter — the
  // x-goog-api-key header is not accepted on /upload/*.
  const init = await fetch(
    `${API_BASE}/upload/${API_VERSION}/files?uploadType=resumable&key=${encodeURIComponent(apiKey())}`,
    {
      method: "POST",
      headers: {
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(total),
        "X-Goog-Upload-Header-Content-Type": mime,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ file: { display_name: displayName } }),
    },
  );
  if (!init.ok) {
    const body = (await readJson(init)) as { error?: { message?: string } };
    console.error("[gemini] upload init failed:", init.status, body);
    throw new Error(`Gemini file upload failed (${init.status}).`);
  }
  const uploadUrl = init.headers.get("x-goog-upload-url");
  if (!uploadUrl) throw new Error("Gemini upload URL missing.");

  const fh = await fs.open(filePath, "r");
  try {
    const buf = Buffer.alloc(Math.min(8 * 1024 * 1024, total));
    let offset = 0;
    while (offset < total) {
      const toRead = Math.min(buf.length, total - offset);
      const { bytesRead } = await fh.read(buf, 0, toRead, offset);
      const isLast = offset + bytesRead >= total;
      const res = await fetch(uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Length": String(bytesRead),
          "X-Goog-Upload-Command": isLast ? "upload, finalize" : "upload",
          "X-Goog-Upload-Offset": String(offset),
        },
        body: new Uint8Array(buf.subarray(0, bytesRead)),
      });
      if (!res.ok) {
        const body = await res.text();
        console.error("[gemini] upload chunk failed:", res.status, body.slice(0, 200));
        throw new Error(`Gemini file upload failed (${res.status}).`);
      }
      offset += bytesRead;
    }
  } finally {
    await fh.close();
  }

  // Poll the Files API until the file reports ACTIVE.
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const listRes = await fetch(`${API_BASE}/${API_VERSION}/files?pageSize=100`, {
      headers: authHeaders(),
    });
    if (!listRes.ok || listRes.status !== 200) continue; // 202 = still processing
    const data = (await listRes.json()) as {
      files?: Array<{
        name: string;
        displayName?: string;
        state?: string;
        uri?: string;
        mimeType?: string;
      }>;
    };
    const f = (data.files ?? []).find((x) => x.displayName === displayName);
    if (f) {
      if (f.state === "ACTIVE")
        return {
          uri: f.uri ?? "",
          mimeType: f.mimeType ?? mime,
          name: f.name,
        };
      if (f.state === "FAILED")
        throw new Error("Gemini could not process the uploaded audio.");
    }
  }
  throw new Error("Gemini file processing timed out.");
}

/** Extracts the transcription output text from an interaction response. */
function interactionText(data: unknown): string {
  const d = data as {
    output_text?: string;
    steps?: Array<{ content?: Array<{ text?: string; type?: string }> }>; // transcription output
    output?: Array<{
      content?: { parts?: Array<{ text?: string }> } | Array<{ text?: string }>;
      text?: string;
    }>;
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  if (typeof d.output_text === "string" && d.output_text) return d.output_text;
  // Interactions API: transcription text lives in steps[].content[].text
  for (const step of d.steps ?? []) {
    for (const c of step.content ?? []) {
      if (typeof c.text === "string" && c.text.trim() && c.type !== "thought") return c.text;
    }
  }
  for (const o of d.output ?? []) {
    const parts = Array.isArray(o.content)
      ? (o.content as Array<{ text?: string }>)
      : o.content?.parts;
    const joined = (parts ?? [])
      .map((p) => p.text ?? "")
      .join("")
      .trim();
    if (joined) return joined;
    if (typeof o.text === "string" && o.text.trim()) return o.text;
  }
  return (d.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("");
}

export interface InteractionResult {
  text: string;
  mock: boolean;
}

/**
 * Transcribes an uploaded audio file with the transcription model via
 * the Interactions API. Falls back to generateContent with file_data if
 * the interactions endpoint is unavailable on the account/API version.
 */
export async function transcribeUploaded(
  file: UploadedFile,
  prompt: string,
): Promise<InteractionResult> {
  if (!hasApiKey()) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "GEMINI_API_KEY is not configured — simulated transcription is disabled in production.",
      );
    }
    return mockTranscribe();
  }
  const res = await fetch(`${API_BASE}/${API_VERSION}/interactions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({
      model: MODELS.transcription,
      input: [
        // Interactions API labels media by kind: audio uses "audio" (not "file").
        { type: "audio", uri: file.uri, mime_type: file.mimeType },
        { type: "text", text: prompt },
      ],
    }),
  });
  if (res.ok) {
    const data = await readJson(res);
    const text = interactionText(data);
    if (text) return { text, mock: false };
    throw new Error("Gemini returned an empty transcription.");
  }
  // Fallback: classic generateContent with file_data (older API surface).
  if (res.status === 404 || res.status === 400) {
    console.error("[gemini] interactions unavailable — falling back to generateContent");
    const gen = await fetch(
      `${API_BASE}/${API_VERSION}/models/${MODELS.transcription}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { file_data: { file_uri: file.uri, mime_type: file.mimeType } },
                { text: prompt },
              ],
            },
          ],
        }),
      },
    );
    if (!gen.ok) {
      const body = (await readJson(gen)) as { error?: { message?: string } };
      console.error("[gemini] transcription failed:", gen.status, body);
      throw new Error(`Gemini transcription failed (${gen.status}).`);
    }
    const data = (await gen.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text =
      data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    if (!text.trim()) throw new Error("Gemini returned an empty transcription.");
    return { text, mock: false };
  }
  const body = (await readJson(res)) as { error?: { message?: string } };
  console.error("[gemini] interactions failed:", res.status, body);
  throw new Error(`Gemini transcription failed (${res.status}).`);
}

/* ------------------------------------------------------------------ */
/* Simulation mode (no API key configured)                             */
/* ------------------------------------------------------------------ */

function mockText(): TextResult {
  // Clearly-labelled simulation output — the admin UI shows a SIMULATED
  // badge whenever mock=true, so it is never mistaken for provider data.
  return {
    text: JSON.stringify({
      simulated: true,
      note: "GEMINI_API_KEY not configured — simulated processing output.",
      language: "Unknown (simulated)",
      confidence: 0,
      multiLanguage: false,
      warnings: ["Simulated output — no Gemini API key configured."],
    }),
    mock: true,
  };
}

function mockTranscribe(): InteractionResult {
  return {
    text: "[SIMULATED TRANSCRIPTION] GEMINI_API_KEY is not configured. This placeholder stands in for the verbatim transcription and is marked as simulated everywhere in the admin UI.",
    mock: true,
  };
}
