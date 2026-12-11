import { promises as fs } from "fs";
import { createWriteStream } from "fs";
import path from "path";
import { pipeline } from "stream/promises";
import { Readable, Transform } from "stream";
import { randomBytes } from "crypto";
import pool from "@/lib/db";
import { TASK_ENDED_CODE, TASK_ENDED_ERROR } from "@/lib/taskLifecycle";
import { attachmentDto, audioDto, type AttachmentDto, type AudioDto } from "@/lib/mediaDto";
import {
  MAX_UPLOAD_BYTES,
  baseMime,
  extensionFor,
  kindForPickedFile,
  storedFileName,
  type StoredAttachmentKind,
} from "@/lib/mediaTypes";

/**
 * Server-side media persistence used by /api/attachments and /api/audio.
 * Route handlers (not Server Actions) and raw-body streaming: the request
 * body is piped straight to disk, so even multi-GB recordings never sit
 * fully in RAM and no Next.js request-size cap applies to route handlers.
 *
 * - Originals are always preserved byte-for-byte (canonical `file_path`,
 *   which the admin dashboard and reports read).
 * - Photos additionally get a LOSSLESS WebP derivative (`optimized_path`)
 *   kept only when it is meaningfully smaller than the original. The
 *   original is never modified or replaced.
 * - Audio/video are stored exactly as recorded (no transcoding).
 */

/**
 * Media storage directory.
 * - Local dev (default): public/uploads — served statically by Next.
 * - Production (Render): set MEDIA_DIR to a persistent-disk mount
 *   (e.g. /var/data/uploads). Files are then served through the
 *   range-capable /api/media route instead of static /uploads.
 */
export const UPLOAD_DIR =
  process.env.MEDIA_DIR ?? path.join(process.cwd(), "public", "uploads");

/** URL prefix under which saved media is served (disk mode only). */
export const MEDIA_URL_PREFIX =
  process.env.MEDIA_DIR != null ? "/api/media" : "/uploads";

/**
 * Vercel Blob mode: when BLOB_READ_WRITE_TOKEN is set, media is stored in
 * Vercel Blob as PRIVATE objects — surviving redeploys on serverless hosting
 * where the filesystem is ephemeral. The stored URL is never sent to a
 * browser (it would answer 403): /api/media-source serves the bytes after
 * authorising the caller.
 *
 * Note: a Vercel Function accepts at most ~4.5 MB of request body, so in
 * Blob mode large files (videos, long recordings) are uploaded by the
 * browser directly to Blob (/api/uploads/direct) and only registered here.
 */
function blobMode(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

export function extFor(mime: string, fallbackName: string): string {
  if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("heic") || mime.includes("heif")) return "heic";
  if (mime.includes("webm")) return "webm";
  if (mime.includes("mp4")) return "mp4";
  if (mime.includes("aac") || mime.includes("m4a")) return "m4a";
  if (mime.includes("mpeg")) return "mp3";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("wav")) return "wav";
  const m = fallbackName.match(/\.(\w+)$/);
  return m ? m[1] : "bin";
}

/** Unique file name per attempt — retries never collide or overwrite. */
function uniqueName(seed: string): string {
  return `${seed}-${Date.now()}-${randomBytes(4).toString("hex")}`;
}

/**
 * Streams a Web ReadableStream to disk under UPLOAD_DIR.
 * Returns the stored relative path. Temp file is removed on failure so
 * interrupted uploads never leave orphans.
 */
async function streamToFile(
  body: ReadableStream<Uint8Array> | null,
  fileName: string,
  contentType?: string,
  /** Hard cap counted on the bytes actually received (Content-Length can be absent or wrong). */
  maxBytes?: number,
): Promise<string> {
  if (!body) throw new Error("Empty request body.");
  const tooLarge = () => Object.assign(new Error("Uploaded file is too large."), { code: "too_large" });

  // ---- Vercel Blob mode: buffer the stream and upload to Blob. ----
  if (blobMode()) {
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        size += value.byteLength;
        if (maxBytes && size > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw tooLarge();
        }
      }
    }
    if (size === 0) throw new Error("Uploaded file is empty.");
    const { put } = await import("@vercel/blob");
    const type = baseMime(contentType);
    const blob = await put(fileName, new Blob(chunks as BlobPart[]), {
      // Private storage (Part 17.2): the browser never receives this URL;
      // /api/media-source serves authorized, signed windows of the file.
      access: "private",
      addRandomSuffix: false,
      // The real recorded type; otherwise storage guesses from the
      // extension (an .m4a/.webm recording would be labelled video/*).
      ...(type ? { contentType: type } : {}),
    });
    return blob.url; // stored value — resolved only through media-source
  }

  // ---- Disk mode (local dev / persistent-disk hosting). ----
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  const finalPath = path.join(UPLOAD_DIR, fileName);
  const tempPath = `${finalPath}.part`;
  try {
    let received = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        received += chunk.length;
        if (maxBytes && received > maxBytes) done(tooLarge());
        else done(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]),
      counter,
      createWriteStream(tempPath),
    );
    const stat = await fs.stat(tempPath);
    if (stat.size === 0) throw new Error("Uploaded file is empty.");
    await fs.rename(tempPath, finalPath);
    return `${MEDIA_URL_PREFIX}/${fileName}`;
  } catch (e) {
    // Safe cleanup of incomplete uploads.
    await fs.unlink(tempPath).catch(() => undefined);
    throw e;
  }
}

/**
 * Lossless optimisation for photos. Produces a derivative file only when:
 * the source is a raster format Sharp can read losslessly, the lossless
 * WebP result is meaningfully smaller (≥5%), and the source is large
 * enough to bother. The ORIGINAL is never touched. Best-effort — any
 * failure simply means "keep the original".
 */
async function makeLosslessDerivative(
  originalPath: string,
  mime: string,
): Promise<string | null> {
  // Blob mode stores the original only (no local file to optimise).
  if (blobMode()) return null;
  const canOptimise =
    /image\/(jpeg|png|webp)/i.test(mime) ||
    /\.(jpe?g|png|webp)$/i.test(originalPath);
  if (!canOptimise) return null; // HEIC/HEIF etc: keep original untouched
  // Already WebP: the staff app compressed it before upload. A lossless
  // re-encode of lossy WebP is never smaller, and encoding 12 MP losslessly
  // costs the server ~10 s per photo.
  if (/image\/webp/i.test(mime) || /\.webp$/i.test(originalPath)) return null;
  const abs = path.join(UPLOAD_DIR, path.basename(originalPath));
  try {
    const stat = await fs.stat(abs);
    if (stat.size < 20 * 1024) return null; // too small to matter
    const sharp = (await import("sharp")).default;
    // A lossy photo of at most 8 bits per pixel is already past what a
    // lossless re-encode can beat: skip the 12 MP lossless encode (about
    // 10 s of CPU each) instead of discovering that afterwards. PNG
    // sources (screenshots, documents) are lossless already and often do
    // shrink, so they always get their try.
    const { width, height } = await sharp(abs).metadata();
    const pixels = (width ?? 0) * (height ?? 0);
    if (!/image\/png/i.test(mime) && pixels > 0 && stat.size < pixels) return null;
    // rotate() without args = lossless EXIF-orientation normalisation.
    const buf = await sharp(abs)
      .rotate()
      .webp({ lossless: true, effort: 4 })
      .toBuffer();
    // Quality first: keep the derivative only if it actually helps.
    if (buf.length >= stat.size * 0.95) return null;
    const derivativeName = `opt-${path.basename(originalPath, path.extname(originalPath))}.webp`;
    await fs.writeFile(path.join(UPLOAD_DIR, derivativeName), buf);
    return `${MEDIA_URL_PREFIX}/${derivativeName}`;
  } catch {
    return null; // unsupported input (e.g. HEIC), sharp failure — keep original
  }
}

/** What an upload answers: an authorised reference, never the stored path or URL. */
export type SavedMedia = AttachmentDto;

/** A refused save. `code` is "task_ended" when the task had already ended. */
export type SaveMediaFailure = { ok: false; error: string; code?: string };

/** Removes a stored file that ended up without a database row. */
async function removeStoredFile(filePath: string | null | undefined): Promise<void> {
  if (!filePath || blobMode()) return;
  await fs
    .unlink(path.join(UPLOAD_DIR, path.basename(filePath)))
    .catch(() => undefined);
}

/**
 * Persists an uploaded media file (already streamed to disk by the route
 * handler) and inserts its attachment row. On DB failure the stored file
 * is removed, keeping storage and database consistent.
 *
 * The row is only inserted while the task is still running: if the task
 * ended while the file was streaming (the Superadmin stopped it), the
 * file is removed and the upload is refused.
 *
 * `clientUploadId` makes the upload idempotent (Part 17/C4): a retried
 * upload after a lost response finds the row already stored and returns
 * it instead of creating a second one.
 */
export async function saveMediaAttachment(
  taskId: number,
  filePath: string,
  mime: string,
  kind: StoredAttachmentKind,
  duration?: number,
  clientUploadId?: string | null,
): Promise<{ ok: true; attachment: SavedMedia } | SaveMediaFailure> {
  try {
    // Photo only: lossless derivative for gallery display. Sequential so
    // the DB row always reflects the final derivative state.
    const optimizedPath = kind === "photo" ? await makeLosslessDerivative(filePath, mime) : null;

    const res = await pool.query(
      `INSERT INTO attachments (task_id, file_path, optimized_path, file_type, duration_secs, client_upload_id)
       SELECT $1, $2, $3, $4, $5, $6
       WHERE EXISTS (SELECT 1 FROM tasks WHERE id = $1 AND status = 'active')
       ON CONFLICT (task_id, client_upload_id) WHERE client_upload_id IS NOT NULL DO NOTHING
       RETURNING id`,
      [taskId, filePath, optimizedPath, kind, duration ?? null, clientUploadId ?? null],
    );
    if (!res.rows.length) {
      // Either the task ended (refused) or this exact upload was already
      // stored (idempotent retry — the same row, no second file record).
      if (clientUploadId) {
        const existing = await pool.query(
          `SELECT id, file_path, optimized_path, file_type, duration_secs
           FROM attachments WHERE task_id = $1 AND client_upload_id = $2 LIMIT 1`,
          [taskId, clientUploadId],
        );
        const row = existing.rows[0];
        if (row) {
          // This attempt wrote a duplicate file before finding the row:
          // the freshly streamed copy is not referenced by anything.
          if (row.file_path !== filePath) await removeStoredFile(filePath);
          if (optimizedPath && row.optimized_path !== optimizedPath) await removeStoredFile(optimizedPath);
          return { ok: true, attachment: attachmentDto(row) };
        }
      }
      await removeStoredFile(filePath);
      await removeStoredFile(optimizedPath);
      return { ok: false, error: TASK_ENDED_ERROR, code: TASK_ENDED_CODE };
    }
    return {
      ok: true,
      attachment: attachmentDto({
        id: res.rows[0].id,
        file_path: filePath,
        optimized_path: optimizedPath,
        file_type: kind,
        duration_secs: duration ?? null,
      }),
    };
  } catch (e) {
    console.error(`[uploads] attachment row for task ${taskId} (${kind}) failed:`, e instanceof Error ? e.message : e);
    // Orphan cleanup: DB write failed, so the stored file is unusable.
    if (!blobMode())
      await fs
        .unlink(path.join(UPLOAD_DIR, path.basename(filePath)))
        .catch(() => undefined);
    return { ok: false, error: "Upload failed on the server." };
  }
}

export type SavedAudioMedia = AudioDto;

/**
 * Persists an audio recording (file already on disk) + its log row. The
 * row is only inserted while the task is still running (see
 * saveMediaAttachment). `clientUploadId` makes the upload idempotent.
 */
export async function saveMediaAudio(
  taskId: number,
  filePath: string,
  duration: number,
  transcript?: { raw?: string; en?: string; ar?: string },
  clientUploadId?: string | null,
): Promise<{ ok: true; audio: SavedAudioMedia } | SaveMediaFailure> {
  try {
    const res = await pool.query(
      `INSERT INTO audio_logs
         (task_id, audio_file_path, raw_transcript, english_translation,
          arabic_translation, duration_secs, client_upload_id)
       SELECT $1, $2, $3, $4, $5, $6, $7
       WHERE EXISTS (SELECT 1 FROM tasks WHERE id = $1 AND status = 'active')
       ON CONFLICT (task_id, client_upload_id) WHERE client_upload_id IS NOT NULL DO NOTHING
       RETURNING id`,
      [taskId, filePath, transcript?.raw ?? "", transcript?.en ?? "", transcript?.ar ?? "", duration, clientUploadId ?? null],
    );
    if (!res.rows.length) {
      if (clientUploadId) {
        const existing = await pool.query(
          `SELECT id, audio_file_path, duration_secs FROM audio_logs
           WHERE task_id = $1 AND client_upload_id = $2 LIMIT 1`,
          [taskId, clientUploadId],
        );
        const row = existing.rows[0];
        if (row) {
          if (row.audio_file_path !== filePath) await removeStoredFile(filePath);
          return { ok: true, audio: audioDto({ ...row, duration_secs: row.duration_secs ?? duration }) };
        }
      }
      await removeStoredFile(filePath);
      return { ok: false, error: TASK_ENDED_ERROR, code: TASK_ENDED_CODE };
    }
    return {
      ok: true,
      audio: audioDto({ id: res.rows[0].id, audio_file_path: filePath, duration_secs: duration }),
    };
  } catch (e) {
    console.error(`[uploads] recording row for task ${taskId} failed:`, e instanceof Error ? e.message : e);
    if (!blobMode())
      await fs
        .unlink(path.join(UPLOAD_DIR, path.basename(filePath)))
        .catch(() => undefined);
    return { ok: false, error: "Audio log failed on the server." };
  }
}

export { streamToFile, uniqueName };

/** Legacy multipart helper kept for compatibility with older clients. */
export async function saveUploadedFile(
  taskId: number,
  file: File,
  kind: StoredAttachmentKind,
  duration?: number,
  clientUploadId?: string | null,
): Promise<{ ok: true; attachment: SavedMedia } | SaveMediaFailure> {
  if (!file || file.size === 0) return { ok: false, error: "No file received." };
  const picked = kindForPickedFile(file.type, file.name);
  const mime = picked?.mime ?? baseMime(file.type);
  const ext = extensionFor(kind, mime);
  if (!ext) return { ok: false, error: `Unsupported file type: ${file.type || "unknown"}.` };
  const fileName = storedFileName(taskId, kind, ext, `${Date.now()}-${randomBytes(4).toString("hex")}`, file.name);
  try {
    const filePath = await streamToFile(file.stream(), fileName, mime);
    return await saveMediaAttachment(taskId, filePath, file.type, kind, duration, clientUploadId ?? null);
  } catch (e) {
    console.error("saveUploadedFile failed:", e);
    return { ok: false, error: "Upload failed on the server." };
  }
}

/** Legacy multipart audio helper. */
export async function saveUploadedAudio(
  taskId: number,
  file: File,
  duration: number,
  transcript?: { raw?: string; en?: string; ar?: string },
): Promise<{ ok: true; audio: SavedAudioMedia } | SaveMediaFailure> {
  if (!file || file.size === 0) return { ok: false, error: "No audio received." };
  // The type decides the extension and the stored content type: anything
  // that is not a recording is refused (never stored as e.g. text/html).
  const mime = baseMime(file.type);
  const ext = extensionFor("audio", mime);
  if (!ext) return { ok: false, error: `Unsupported audio type: ${file.type || "unknown"}.` };
  if (file.size > MAX_UPLOAD_BYTES.audio) return { ok: false, error: "File is too large." };
  const fileName = storedFileName(taskId, "audio", ext, `${Date.now()}-${randomBytes(4).toString("hex")}`);
  try {
    const filePath = await streamToFile(file.stream(), fileName, mime, MAX_UPLOAD_BYTES.audio);
    return await saveMediaAudio(taskId, filePath, duration, transcript);
  } catch (e) {
    console.error("saveUploadedAudio failed:", e);
    return { ok: false, error: "Audio log failed on the server." };
  }
}
