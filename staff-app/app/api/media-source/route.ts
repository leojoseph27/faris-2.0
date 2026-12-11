import { createReadStream, promises as fs } from "fs";
import path from "path";
import { Readable } from "stream";
import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { canAccessDepartment, TASK_DEPARTMENT_SQL } from "@/lib/adminGuard";
import { resolveCaller, type Caller } from "@/lib/staffAuth";
import { UPLOAD_DIR } from "@/lib/uploads";
import { mediaStorageStatus } from "@/lib/mediaStorage";
import {
  BlobInfoCache,
  blobPathnameOf,
  createVercelBlobMinter,
  diskFileNameOf,
  fetchBlobWindow,
  headVercelBlob,
  imageTtlMs,
  isImageMime,
  servedContentType,
  parseByteRange,
  parseMediaRef,
  windowEnd,
  windowTtlMs,
  type BlobObjectInfo,
  type MediaHint,
  type MediaRef,
  type SignedUrlMinter,
} from "@/lib/mediaUrls";
import { DOCUMENT_MIME_BY_EXT, displayFileName } from "@/lib/mediaTypes";

/**
 * GET /api/media-source?ref=<reference>
 *
 * The only way the browser receives media. It never names a file or a URL;
 * it names a database row:
 *
 *   a<attachmentId>  photo, video or document (original)
 *   o<attachmentId>  display derivative of a photo
 *   l<audioLogId>    recording
 *   p<userId>        registered face photo
 *
 * The route resolves the reference against the database, authorises the
 * caller (the member who owns the record, or an Admin whose department can
 * reach it — anything else is 404), and only then serves the bytes:
 *
 *   disk  — streamed from disk with byte-range support;
 *   Blob  — images: one redirect to a presigned URL valid for an hour;
 *           audio/video: streamed by this server in bounded 4 MB range
 *           windows, each with a signature minted for that request only.
 *
 * A `url` parameter is refused with 400: this route is never a fetcher.
 */

type Family = "image" | "audio" | "video" | "document";

interface ResolvedMedia {
  /** Value stored in the database: a disk path or a Blob URL. */
  stored: string;
  family: Family;
}

function json(status: number, body: Record<string, unknown>): NextResponse {
  return NextResponse.json(body, { status });
}

const notFound = () => json(404, { error: "Not found." });

async function resolveMedia(ref: MediaRef, caller: Caller): Promise<ResolvedMedia | null> {
  if (ref.kind === "staff_photo") {
    const res = await pool.query(
      `SELECT photo_path, department_id FROM users WHERE id = $1 AND photo_path IS NOT NULL`,
      [ref.id],
    );
    const row = res.rows[0];
    if (!row) return null;
    const allowed =
      caller.kind === "staff"
        ? ref.id === caller.staff.userId
        : canAccessDepartment(caller.admin, row.department_id == null ? null : Number(row.department_id));
    return allowed ? { stored: String(row.photo_path), family: "image" } : null;
  }

  // Face-verification evidence: the frame captured during the member's own
  // PIN+face verification. Owner staff, or an Admin whose department scope
  // reaches the member — same rule as the face photo above.
  if (ref.kind === "verification_evidence") {
    const res = await pool.query(
      `SELECT v.user_id, v.evidence_path AS stored, u.department_id
       FROM staff_verifications v JOIN users u ON u.id = v.user_id
       WHERE v.id = $1 AND v.evidence_path IS NOT NULL`,
      [ref.id],
    );
    const row = res.rows[0];
    if (!row) return null;
    const allowed =
      caller.kind === "staff"
        ? caller.staff.userId === Number(row.user_id)
        : canAccessDepartment(caller.admin, row.department_id == null ? null : Number(row.department_id));
    return allowed ? { stored: String(row.stored), family: "image" } : null;
  }

  // Everything else belongs to a task: owner staff or an Admin who can reach it.
  // attachments.file_type says photo or video; a recording is always audio.
  const column = ref.kind === "audio_log" ? "audio_file_path" : ref.kind === "attachment_optimized" ? "optimized_path" : "file_path";
  const table = ref.kind === "audio_log" ? "audio_logs" : "attachments";
  const fileType = ref.kind === "audio_log" ? "'audio'" : "x.file_type";
  const res = await pool.query(
    `SELECT x.${column} AS stored, ${fileType} AS file_type, t.labor_id, ${TASK_DEPARTMENT_SQL} AS department_id
     FROM ${table} x
     JOIN tasks t ON t.id = x.task_id
     JOIN users u ON u.id = t.labor_id
     WHERE x.id = $1`,
    [ref.id],
  );
  const row = res.rows[0];
  if (!row || row.stored == null) return null;
  const allowed =
    caller.kind === "staff"
      ? Number(row.labor_id) === caller.staff.userId
      : canAccessDepartment(caller.admin, row.department_id == null ? null : Number(row.department_id));
  if (!allowed) return null;
  const family: Family =
    ref.kind === "audio_log"
      ? "audio"
      : row.file_type === "video"
        ? "video"
        : row.file_type === "photo" || ref.kind === "attachment_optimized"
          ? "image"
          : "document";
  return { stored: String(row.stored), family };
}

function hintFor(family: Family): MediaHint {
  return family;
}

/** Types a browser can show safely in a tab; anything else is always downloaded. */
const INLINE_DOCUMENT_TYPES = new Set(["application/pdf", "text/plain"]);

const DOCUMENT_TYPES = new Set(Object.values(DOCUMENT_MIME_BY_EXT));

/**
 * The type served for a family, from an allow-list: a stored object whose
 * type is not a plain image, recording, video or listed document (HTML, SVG,
 * scripts — whatever a legacy client managed to store) is never rendered in
 * the app's origin: it is served as an opaque download.
 */
function guardType(family: Family, type: string): { type: string; blocked: boolean } {
  const t = type.toLowerCase();
  const ok =
    family === "image"
      ? t.startsWith("image/") && !t.includes("svg")
      : family === "audio"
        ? t.startsWith("audio/")
        : family === "video"
          ? t.startsWith("video/")
          : DOCUMENT_TYPES.has(t);
  return ok ? { type: t, blocked: false } : { type: "application/octet-stream", blocked: true };
}

/** ASCII-only, quote-free name for the plain filename= parameter. */
function asciiName(name: string): string {
  return name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
}

/**
 * Download name built from the reference (the stored path is never echoed).
 * Documents carry their original file name (encoded in the stored name at
 * upload) and are shown inline only for PDFs and plain text.
 */
function contentDisposition(
  ref: MediaRef,
  media: ResolvedMedia,
  download: boolean,
  contentType: string,
): string {
  const stored = media.stored;
  if (media.family === "document") {
    const name = displayFileName(stored, "document", ref.id);
    const inline = !download && INLINE_DOCUMENT_TYPES.has(contentType);
    return `${inline ? "inline" : "attachment"}; filename="${asciiName(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`;
  }
  if (!download) return "inline";
  const dot = stored.lastIndexOf(".");
  const rawExt = dot >= 0 ? stored.slice(dot + 1).toLowerCase() : "";
  const ext = /^[a-z0-9]{1,5}$/.test(rawExt) ? rawExt : "bin";
  return `attachment; filename="${ref.kind}-${ref.id}.${ext}"`;
}

/* Blob services are created on first use and shared by the process. */
let blobMinter: SignedUrlMinter | null = null;
let blobInfo: BlobInfoCache | null = null;
function blobServices() {
  if (!blobMinter) blobMinter = createVercelBlobMinter();
  if (!blobInfo) blobInfo = new BlobInfoCache(headVercelBlob);
  return { minter: blobMinter, info: blobInfo };
}

async function serveFromDisk(
  request: Request,
  ref: MediaRef,
  media: ResolvedMedia,
  download: boolean,
): Promise<NextResponse> {
  const fileName = diskFileNameOf(media.stored);
  if (!fileName) return notFound();
  const filePath = path.join(UPLOAD_DIR, fileName);
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(filePath);
  } catch {
    return notFound();
  }
  if (!stat.isFile()) return notFound();

  const guarded = guardType(media.family, servedContentType(null, fileName, hintFor(media.family)));
  const contentType = guarded.type;
  const rangeHeader = request.headers.get("range");
  const range = parseByteRange(rangeHeader, stat.size);
  if (range === "unsatisfiable") {
    return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${stat.size}` } });
  }
  const partial = rangeHeader !== null;
  const length = range.end - range.start + 1;
  const stream = Readable.toWeb(createReadStream(filePath, { start: range.start, end: range.end })) as unknown as ReadableStream;
  return new NextResponse(stream, {
    status: partial ? 206 : 200,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(length),
      "Accept-Ranges": "bytes",
      ...(partial ? { "Content-Range": `bytes ${range.start}-${range.end}/${stat.size}` } : {}),
      "Cache-Control": "private, max-age=3600",
      "Content-Disposition": contentDisposition(ref, media, download || guarded.blocked, contentType),
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function serveFromBlob(
  request: Request,
  ref: MediaRef,
  media: ResolvedMedia,
  download: boolean,
): Promise<NextResponse> {
  const pathname = blobPathnameOf(media.stored);
  if (!pathname) return notFound();
  const { minter, info } = blobServices();

  let object: BlobObjectInfo;
  try {
    object = await info.get(pathname);
  } catch (e) {
    // A missing object is the usual cause; never log the pathname or token.
    console.error(`[media-source] storage lookup failed for ${ref.kind} ${ref.id}: ${(e as Error)?.name ?? "error"}`);
    return json(502, { error: "Media storage is unavailable." });
  }
  const guarded = guardType(media.family, servedContentType(object.contentType, pathname, hintFor(media.family)));
  if (guarded.blocked) console.warn(`[media-source] unexpected stored type for ${ref.kind} ${ref.id}: served as a download`);
  const contentType = guarded.type;
  const disposition = contentDisposition(ref, media, download || guarded.blocked, contentType);

  if (isImageMime(contentType) && media.family === "image" && !guarded.blocked) {
    // One load: the browser follows the redirect once; nothing to renew.
    const { url } = await minter.urlFor(pathname, imageTtlMs());
    return new NextResponse(null, {
      status: 302,
      headers: {
        Location: url,
        "Cache-Control": "private, no-cache",
        "Content-Disposition": disposition,
      },
    });
  }

  // Audio, video and documents: a range read signed for this request only.
  // A Range request gets a bounded window (players ask again for the next);
  // a plain GET (download, document open) gets the whole object as a 200 —
  // previously it got only the first window, truncating downloads.
  if (object.size <= 0) return notFound();
  const rangeHeader = request.headers.get("range");
  const range = parseByteRange(rangeHeader, object.size);
  if (range === "unsatisfiable") {
    return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${object.size}` } });
  }
  const partial = rangeHeader !== null;
  // Honour the requested end; never stream more than one window per request.
  const end = partial ? Math.min(range.end, windowEnd(range.start, object.size)) : object.size - 1;
  const length = end - range.start + 1;
  let upstream: Response;
  try {
    const { url } = await minter.urlFor(pathname, windowTtlMs());
    upstream = await fetchBlobWindow(url, range.start, end, object.size);
  } catch (e) {
    console.error(`[media-source] range read failed for ${ref.kind} ${ref.id}: ${(e as Error)?.name ?? "error"}`);
    return json(502, { error: "Media storage is unavailable." });
  }
  return new NextResponse(upstream.body as ReadableStream, {
    status: partial ? 206 : 200,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(length),
      ...(partial ? { "Content-Range": `bytes ${range.start}-${end}/${object.size}` } : {}),
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      "Content-Disposition": disposition,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/**
 * Records written while the Blob store was public point at a public host
 * that the current (private) store's token cannot sign. Those objects are
 * already world-readable, so this proxies them as they are — with the
 * caller's Range — instead of failing; the URL itself never reaches the
 * browser. scripts/migrate-blobs-to-private.mjs moves them for good.
 */
function isPublicBlobUrl(stored: string): boolean {
  try {
    return /\.public\.blob\.vercel-storage\.com$/i.test(new URL(stored).hostname);
  } catch {
    return false;
  }
}

async function serveFromPublicBlob(
  request: Request,
  ref: MediaRef,
  media: ResolvedMedia,
  download: boolean,
): Promise<NextResponse> {
  const rangeHeader = request.headers.get("range");
  let upstream: Response;
  try {
    upstream = await fetch(media.stored, {
      headers: rangeHeader ? { Range: rangeHeader } : {},
      cache: "no-store",
      redirect: "error",
    });
  } catch (e) {
    console.error(`[media-source] legacy public read failed for ${ref.kind} ${ref.id}: ${(e as Error)?.name ?? "error"}`);
    return json(502, { error: "Media storage is unavailable." });
  }
  if (upstream.status === 404) {
    console.warn(`[media-source] legacy public object missing for ${ref.kind} ${ref.id}`);
    return notFound();
  }
  if (upstream.status !== 200 && upstream.status !== 206 && upstream.status !== 416) {
    await upstream.body?.cancel().catch(() => undefined);
    return json(502, { error: "Media storage is unavailable." });
  }
  const pathname = blobPathnameOf(media.stored) ?? "";
  const guarded = guardType(media.family, servedContentType(upstream.headers.get("content-type"), pathname, hintFor(media.family)));
  const contentType = guarded.type;
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "Content-Disposition": contentDisposition(ref, media, download || guarded.blocked, contentType),
    "X-Content-Type-Options": "nosniff",
  };
  for (const h of ["content-length", "content-range"]) {
    const v = upstream.headers.get(h);
    if (v) headers[h] = v;
  }
  return new NextResponse(upstream.body as ReadableStream, { status: upstream.status, headers });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.has("url")) {
    return json(400, {
      error: "This endpoint serves media by reference (ref=a<id> | o<id> | l<id> | p<id>), never by URL.",
      code: "url_not_allowed",
    });
  }
  const ref = parseMediaRef(url.searchParams.get("ref"));
  if (!ref) {
    return json(400, {
      error: "A media reference is required (ref=a<id> | o<id> | l<id> | p<id>).",
      code: "ref_required",
    });
  }

  const caller = await resolveCaller();
  if (!caller.ok) return caller.response;

  const media = await resolveMedia(ref, caller.caller);
  if (!media) return notFound();

  const download = url.searchParams.get("download") === "1";
  const storage = mediaStorageStatus();
  try {
    if (blobPathnameOf(media.stored) && isPublicBlobUrl(media.stored)) {
      return await serveFromPublicBlob(request, ref, media, download);
    }
    if (storage.mode === "blob" && blobPathnameOf(media.stored)) {
      return await serveFromBlob(request, ref, media, download);
    }
    // Disk mode — and, in Blob mode, any record that still points at a disk path.
    return await serveFromDisk(request, ref, media, download);
  } catch (e) {
    console.error(`[media-source] failed for ${ref.kind} ${ref.id}: ${(e as Error)?.name ?? "error"}`);
    return json(500, { error: "Could not serve the media." });
  }
}
