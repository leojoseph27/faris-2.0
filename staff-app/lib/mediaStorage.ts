/**
 * Where media (photos, videos, recordings, face photos) is stored — and
 * whether it can be stored at all in the current environment.
 *
 *   BLOB_READ_WRITE_TOKEN set            → Vercel Blob
 *   otherwise, on Vercel production or
 *   preview                              → NOT configured: uploads and face
 *                                           photo saves fail with
 *                                           503 media_storage_not_configured
 *                                           and nothing is written to disk
 *                                           (the filesystem there is ephemeral
 *                                           and would silently lose the file)
 *   otherwise (local development)        → disk, public/uploads
 *
 * Callers call requireMediaStorage() before the first byte is read from the
 * request, so a refused upload never buffers a body or leaves a temp file.
 */

export type MediaStorageMode = "blob" | "disk";

/** The environment as the storage decision sees it (the real process.env, or a literal in tests). */
export type EnvLike = Readonly<Record<string, string | undefined>>;

export type StorageRuntime = "local" | "vercel:development" | "vercel:preview" | "vercel:production";

export interface MediaStorageStatus {
  mode: MediaStorageMode;
  runtime: StorageRuntime;
  /** False when media cannot be stored in this environment (see above). */
  configured: boolean;
}

export const MEDIA_STORAGE_NOT_CONFIGURED =
  "Media storage is not configured for this environment. Set BLOB_READ_WRITE_TOKEN.";

/** Pure: the decision for a given environment (safe to unit-test). */
export function mediaStorageStatus(env: EnvLike = process.env): MediaStorageStatus {
  const mode: MediaStorageMode = env.BLOB_READ_WRITE_TOKEN ? "blob" : "disk";
  const v = env.VERCEL_ENV;
  const runtime: StorageRuntime =
    v === "production"
      ? "vercel:production"
      : v === "preview"
        ? "vercel:preview"
        : v === "development"
          ? "vercel:development"
          : "local";
  const configured = mode === "blob" || runtime === "local" || runtime === "vercel:development";
  return { mode, runtime, configured };
}

export class MediaStorageError extends Error {
  readonly status = 503;
  readonly code = "media_storage_not_configured";
  constructor() {
    super(MEDIA_STORAGE_NOT_CONFIGURED);
    this.name = "MediaStorageError";
  }
}

/** The storage mode to use, or a 503 error when media cannot be stored. */
export function requireMediaStorage(env: EnvLike = process.env): MediaStorageMode {
  const status = mediaStorageStatus(env);
  if (!status.configured) throw new MediaStorageError();
  return status.mode;
}

/** What /api/health reports. Never includes the token or any part of it. */
export function mediaStorageHealth(env: EnvLike = process.env): MediaStorageStatus {
  return mediaStorageStatus(env);
}
