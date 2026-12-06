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
  mimeForName,
  parseByteRange,
  parseMediaRef,
  windowEnd,
  windowTtlMs,
  type BlobObjectInfo,
  type MediaRef,
  type SignedUrlMinter,
} from "@/lib/mediaUrls";

/**
 * GET /api/media-source?ref=<reference>
 *
 * The only way the browser receives media. It never names a file or a URL;
 * it names a database row:
 *
 *   a<attachmentId>  photo or video (original)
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

type Family = "image" | "audio" | "video";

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
    ref.kind === "audio_log" ? "audio" : row.file_type === "video" ? "video" : "image";
  return { stored: String(row.stored), family };
}

function hintFor(family: Family): "audio" | "image" | "video" {
  return family === "audio" ? "audio" : family === "video" ? "video" : "image";
}

/** Download name built from the reference (the stored path is never echoed). */
function contentDisposition(ref: MediaRef, stored: string, download: boolean): string {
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

  const contentType = mimeForName(fileName, hintFor(media.family));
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
      "Content-Disposition": contentDisposition(ref, media.stored, download),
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
    console.error("[media-source] storage lookup failed:", e);
    return json(502, { error: "Media storage is unavailable." });
  }
  const contentType =
    object.contentType && object.contentType !== "application/octet-stream"
      ? object.contentType
      : mimeForName(pathname, hintFor(media.family));
  const disposition = contentDisposition(ref, media.stored, download);

  if (isImageMime(contentType)) {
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

  // Audio and video: a bounded window, signed for this request only.
  const rangeHeader = request.headers.get("range");
  const range = parseByteRange(rangeHeader, object.size);
  if (range === "unsatisfiable") {
    return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${object.size}` } });
  }
  const end = windowEnd(range.start, object.size);
  const length = end - range.start + 1;
  let upstream: Response;
  try {
    const { url } = await minter.urlFor(pathname, windowTtlMs());
    upstream = await fetchBlobWindow(url, range.start, end, object.size);
  } catch (e) {
    console.error("[media-source] range read failed:", e);
    return json(502, { error: "Media storage is unavailable." });
  }
  return new NextResponse(upstream.body as ReadableStream, {
    status: 206,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(length),
      "Content-Range": `bytes ${range.start}-${end}/${object.size}`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      "Content-Disposition": disposition,
    },
  });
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
    if (storage.mode === "blob" && blobPathnameOf(media.stored)) {
      return await serveFromBlob(request, ref, media, download);
    }
    // Disk mode — and, in Blob mode, any record that still points at a disk path.
    return await serveFromDisk(request, ref, media, download);
  } catch (e) {
    console.error("[media-source] failed:", e);
    return json(500, { error: "Could not serve the media." });
  }
}
