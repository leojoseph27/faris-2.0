"use client";

/**
 * Client-side upload helper.
 *
 * Uses XMLHttpRequest (not fetch) because only XHR exposes upload
 * progress events. Sends the raw blob as the request body — no Base64,
 * no Server Actions, no size limits beyond the server's own checks —
 * to the streaming route handlers.
 */

import { baseMime, extensionFor, storedFileName, type UploadKind } from "@/lib/mediaTypes";

export interface UploadResult<T> {
  ok: boolean;
  status?: number;
  data?: T;
  error?: string;
}

export function uploadRaw<T>(
  url: string,
  blob: Blob,
  onProgress?: (percent: number) => void,
): Promise<UploadResult<T>> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url, true);
    // The blob's own MIME type is the body content type — this is how
    // the server learns the real recorded format (mp4/webm/jpg/...).
    if (blob.type) xhr.setRequestHeader("Content-Type", blob.type);
    xhr.responseType = "json";

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };

    xhr.onload = () => {
      const data = (xhr.response ?? null) as
        | (T & { ok?: boolean; error?: string })
        | null;
      resolve({
        ok: xhr.status >= 200 && xhr.status < 300 && !!data?.ok,
        status: xhr.status,
        data: (data as T) ?? undefined,
        error: data?.error,
      });
    };
    xhr.onerror = () => resolve({ ok: false, error: "Network error during upload." });
    xhr.onabort = () => resolve({ ok: false, error: "Upload cancelled." });
    xhr.send(blob);
  });
}

/* ------------------------------------------------------------------ */
/* Media uploads: direct to Blob in production, streaming route locally */
/* ------------------------------------------------------------------ */


export interface UploadMediaInput {
  taskId: number;
  kind: UploadKind;
  blob: Blob;
  /** Real MIME type when the Blob carries none (e.g. a picked document). */
  mime?: string;
  /** Original file name (documents keep it for display/download). */
  fileName?: string;
  duration?: number;
  clientUploadId?: string;
  transcript?: { raw?: string; en?: string; ar?: string };
  onProgress?: (percent: number) => void;
}

/** Largest body the streaming routes take on Vercel; above it only direct upload works. */
const ROUTE_BODY_LIMIT = 4 * 1024 * 1024;

let directEnabled: Promise<boolean> | null = null;

/** Whether this deployment uploads straight to Blob storage (asked once per page load). */
function directUploadEnabled(): Promise<boolean> {
  if (!directEnabled) {
    directEnabled = fetch("/api/uploads/direct", { cache: "no-store" })
      .then(async (r) => (r.ok ? Boolean(((await r.json()) as { enabled?: boolean }).enabled) : false))
      .catch(() => false);
    // A failed probe (offline, signed out) is asked again next time.
    void directEnabled.then((v) => {
      if (!v) directEnabled = null;
    });
  }
  return directEnabled;
}

function uniquePart(): string {
  const rand = Math.random().toString(16).slice(2, 10).padEnd(8, "0");
  return `${Date.now()}-${rand}`;
}

async function uploadDirect<T>(input: UploadMediaInput, mime: string, ext: string): Promise<UploadResult<T>> {
  const pathname = storedFileName(input.taskId, input.kind, ext, uniquePart(), input.fileName);
  const { upload } = await import("@vercel/blob/client");
  const blob = await upload(pathname, input.blob, {
    access: "private",
    handleUploadUrl: "/api/uploads/direct",
    clientPayload: JSON.stringify({ taskId: input.taskId, kind: input.kind }),
    contentType: mime,
    // Large files go in parallel, individually retried parts.
    multipart: input.blob.size > 8 * 1024 * 1024,
    onUploadProgress: (e) => input.onProgress?.(Math.min(99, Math.round(e.percentage))),
  });
  const res = await fetch("/api/uploads/complete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      taskId: input.taskId,
      kind: input.kind,
      url: blob.url,
      duration: input.duration,
      clientUploadId: input.clientUploadId,
      transcript: input.transcript,
    }),
  });
  const data = (await res.json().catch(() => null)) as (T & { ok?: boolean; error?: string }) | null;
  if (res.ok && data?.ok) input.onProgress?.(100);
  return { ok: res.ok && !!data?.ok, status: res.status, data: data ?? undefined, error: data?.error };
}

function uploadViaRoute<T>(input: UploadMediaInput, mime: string): Promise<UploadResult<T>> {
  const params = new URLSearchParams({ taskId: String(input.taskId) });
  if (input.kind !== "audio") params.set("kind", input.kind);
  if (input.duration !== undefined) params.set("duration", String(input.duration));
  if (input.clientUploadId) params.set("clientUploadId", input.clientUploadId);
  if (input.fileName) params.set("name", input.fileName.slice(0, 200));
  if (input.transcript?.raw) params.set("raw", input.transcript.raw);
  if (input.transcript?.en) params.set("en", input.transcript.en);
  if (input.transcript?.ar) params.set("ar", input.transcript.ar);
  const route = input.kind === "audio" ? "/api/audio" : "/api/attachments";
  // Send the validated type as the body type (a picked file may have none).
  const body = input.blob.type === mime ? input.blob : new Blob([input.blob], { type: mime });
  return uploadRaw<T>(`${route}?${params}`, body, input.onProgress);
}

/**
 * Uploads one piece of task evidence and registers it.
 *
 *   - Blob storage (production): the browser uploads straight to the private
 *     Blob store with a token the server issued for exactly this task, kind
 *     and file name, then registers it. No 4.5 MB function body limit.
 *   - Disk storage (local development): the raw body is streamed to the
 *     upload route.
 *
 * The answer is the server's (attachment or audio), with media described by
 * authorised references only.
 */
export async function uploadMedia<T>(input: UploadMediaInput): Promise<UploadResult<T>> {
  const mime = baseMime(input.mime || input.blob.type);
  const ext = extensionFor(input.kind, mime);
  if (!ext) return { ok: false, status: 415, error: `Unsupported file type: ${mime || "unknown"}.` };
  if (input.blob.size === 0) return { ok: false, status: 400, error: "The file is empty." };

  if (await directUploadEnabled()) {
    try {
      return await uploadDirect<T>(input, mime, ext);
    } catch (e) {
      // Direct upload unavailable for this file (blocked network, storage
      // refusal): a small file can still go through the route.
      const message = e instanceof Error ? e.message : "Direct upload failed.";
      if (input.blob.size > ROUTE_BODY_LIMIT) return { ok: false, error: message };
    }
  }
  return uploadViaRoute<T>(input, mime);
}
