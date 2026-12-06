"use client";

/**
 * Client-side upload helper.
 *
 * Uses XMLHttpRequest (not fetch) because only XHR exposes upload
 * progress events. Sends the raw blob as the request body — no Base64,
 * no Server Actions, no size limits beyond the server's own checks —
 * to the streaming route handlers.
 */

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
