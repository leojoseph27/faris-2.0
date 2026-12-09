import { createReadStream, promises as fs } from "fs";
import path from "path";
import { Readable } from "stream";
import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { UPLOAD_DIR } from "@/lib/uploads";
import { canAccessDepartment, TASK_DEPARTMENT_SQL } from "@/lib/adminGuard";
import { resolveCaller } from "@/lib/staffAuth";

/**
 * Range-capable media streaming for /uploads/*.
 *
 * Serving large video/audio recordings as plain static files breaks
 * progressive playback: the browser issues Range requests while it
 * plays (index seeking for MP4/WebM cues), and a server that answers
 * with 200-full-body instead of 206 makes the player stall every
 * second. This route implements proper byte-range serving:
 *   - `Accept-Ranges: bytes` on every response
 *   - `206 Partial Content` + `Content-Range` for Range requests
 *   - streams only the requested slice from disk
 * `next.config.mjs` rewrites /uploads/* here (beforeFiles), so every
 * existing media URL keeps working unchanged.
 */

const MIME_BY_EXT: Record<string, string> = {
  ".webm": "audio/webm",
  ".mp4": "video/mp4",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".mov": "video/quicktime",
};

function notFound() {
  return NextResponse.json({ error: "Not found." }, { status: 404 });
}

/**
 * Authorization (Part 16): the file must be reachable by the caller — the
 * member who owns the task (session cookie) or an Admin whose department
 * can reach it. The file name alone must never decide access, so the row
 * referencing it is looked up first; an unreferenced file is 404 for
 * everybody. Responses are private: no shared cache may keep them.
 */
async function authorizeFileName(
  caller: "staff" | "admin",
  userId: number | null,
  admin: { role: string; departmentId: number | null } | null,
  fileName: string,
): Promise<boolean> {
  // Task media: the referencing attachment/recording row decides.
  const res = await pool.query(
    `SELECT ref.task_id AS task_id FROM (
       SELECT task_id, file_path AS p FROM attachments
       UNION ALL
       SELECT task_id, optimized_path AS p FROM attachments WHERE optimized_path IS NOT NULL
       UNION ALL
       SELECT task_id, audio_file_path AS p FROM audio_logs
     ) ref
     WHERE ref.p = $1
     LIMIT 1`,
    [`/uploads/${fileName}`],
  );
  const row = res.rows[0];
  if (row) {
    const detail = await pool.query(
      `SELECT t.labor_id, ${TASK_DEPARTMENT_SQL} AS department_id
       FROM tasks t JOIN users u ON u.id = t.labor_id WHERE t.id = $1`,
      [row.task_id],
    );
    const task = detail.rows[0];
    if (!task) return false;
    if (caller === "staff") return Number(task.labor_id) === userId;
    return canAccessDepartment(admin as never, task.department_id == null ? null : Number(task.department_id));
  }

  // Registered face photos: the member sees their own; an Admin whose
  // department can reach the member (staff management, reports).
  const face = await pool.query(
    `SELECT id, department_id FROM users
     WHERE photo_path = $1
        OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(face_images) f WHERE f = $1)
     LIMIT 1`,
    [`/uploads/${fileName}`],
  );
  const person = face.rows[0];
  if (!person) return false;
  if (caller === "staff") return Number(person.id) === userId;
  return canAccessDepartment(admin as never, person.department_id == null ? null : Number(person.department_id));
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const caller = await resolveCaller();
  if (!caller.ok) return caller.response;
  const { path: segments } = await params;

  // Traversal guard: filename components only, no directory escape.
  const safeSegments = (segments ?? []).map((s) => path.basename(s));
  if (!safeSegments.length || safeSegments.some((s) => !s || s === "." || s === "..")) {
    return notFound();
  }
  const filePath = path.join(UPLOAD_DIR, ...safeSegments);
  if (!filePath.startsWith(UPLOAD_DIR)) return notFound();

  const allowed = await authorizeFileName(
    caller.caller.kind,
    caller.caller.kind === "staff" ? caller.caller.staff.userId : null,
    caller.caller.kind === "admin" ? caller.caller.admin : null,
    safeSegments.join("/"),
  );
  if (!allowed) return notFound();

  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    return notFound();
  }
  if (!stat.isFile()) return notFound();

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";

  const range = request.headers.get("range");
  const commonHeaders: Record<string, string> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
  };

  if (!range) {
    const stream = Readable.toWeb(
      createReadStream(filePath),
    ) as unknown as ReadableStream;
    return new NextResponse(stream, {
      status: 200,
      headers: { ...commonHeaders, "Content-Length": String(stat.size) },
    });
  }

  // Parse "bytes=start-end" (single range only — media players use one).
  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!match) {
    return new NextResponse(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${stat.size}` },
    });
  }
  const startRaw = match[1];
  const endRaw = match[2];

  let start: number;
  let end: number;
  if (startRaw === "") {
    // Suffix range: bytes=-N → last N bytes.
    const suffix = Math.min(Number(endRaw), stat.size);
    start = stat.size - suffix;
    end = stat.size - 1;
  } else {
    start = Number(startRaw);
    end = endRaw === "" ? stat.size - 1 : Math.min(Number(endRaw), stat.size - 1);
  }
  if (start >= stat.size || start > end) {
    return new NextResponse(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${stat.size}` },
    });
  }

  const stream = Readable.toWeb(
    createReadStream(filePath, { start, end }),
  ) as unknown as ReadableStream;
  return new NextResponse(stream, {
    status: 206,
    headers: {
      ...commonHeaders,
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Content-Length": String(end - start + 1),
    },
  });
}
