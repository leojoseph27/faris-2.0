/**
 * Cloudflare Workers AI — Whisper STT (server-side only).
 * Endpoint: POST /accounts/{id}/ai/run/{model} with the raw audio bytes
 * as the request body (Content-Type = the audio's MIME type).
 * Requires CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN,
 * CLOUDFLARE_STT_MODEL. Returns the verbatim transcript plus the model's
 * language detection metadata. Quota/rate errors are surfaced as
 * { quotaExceeded } so callers can leave the job Pending for a later
 * retry instead of failing it.
 */

export interface SttResult {
  ok: boolean;
  text?: string;
  language?: string;
  languageProbability?: number;
  durationSec?: number;
  quotaExceeded?: boolean;
  error?: string;
}

export function cloudflareConfigured(): boolean {
  return Boolean(
    process.env.CLOUDFLARE_ACCOUNT_ID &&
      process.env.CLOUDFLARE_API_TOKEN &&
      process.env.CLOUDFLARE_STT_MODEL,
  );
}

export async function cloudflareTranscribe(
  bytes: Buffer,
  mimeType: string,
): Promise<SttResult> {
  if (!cloudflareConfigured()) {
    return { ok: false, error: "Cloudflare STT credentials not configured." };
  }
  const url =
    `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}` +
    `/ai/run/${process.env.CLOUDFLARE_STT_MODEL}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,
      "Content-Type": mimeType,
    },
    body: new Uint8Array(bytes),
  });
  const text = await res.text();
  let data: {
    result?: { text?: string; transcription_info?: { language?: string; language_probability?: number; duration?: number } };
    errors?: Array<{ message?: string; code?: number }>;
  };
  try {
    data = JSON.parse(text);
  } catch {
    data = {};
  }
  if (res.status === 429) {
    return { ok: false, quotaExceeded: true, error: "Cloudflare STT quota/rate limit reached." };
  }
  if (!res.ok) {
    const msg = data.errors?.[0]?.message ?? `HTTP ${res.status}`;
    if (/quota|limit/i.test(msg)) {
      return { ok: false, quotaExceeded: true, error: msg };
    }
    return { ok: false, error: msg.slice(0, 200) };
  }
  const info = data.result?.transcription_info;
  return {
    ok: true,
    text: (data.result?.text ?? "").trim(),
    language: info?.language,
    languageProbability: info?.language_probability,
    durationSec: info?.duration,
  };
}
