import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { resolveStaff } from "@/lib/staffAuth";
import { TASK_ENDED_CODE, TASK_ENDED_ERROR } from "@/lib/taskLifecycle";
import { blobPathnameOf } from "@/lib/mediaUrls";

/**
 * Authorisation shared by the direct-upload routes: the signed-in staff
 * member (httpOnly session cookie) must own `taskId`, and the task must
 * still be running. Same answers as /api/attachments: 401 without a
 * session, 404 for somebody else's running task, 409 for an ended one.
 */
export async function requireOwnActiveTask(
  taskId: number,
): Promise<{ ok: true; userId: number } | { ok: false; response: NextResponse }> {
  const auth = await resolveStaff();
  if (!auth.ok) return { ok: false, response: auth.response };
  if (!Number.isSafeInteger(taskId) || taskId <= 0)
    return { ok: false, response: NextResponse.json({ ok: false, error: "Invalid taskId." }, { status: 400 }) };
  const own = await pool.query(
    `SELECT 1 FROM tasks WHERE id = $1 AND labor_id = $2 AND status = 'active' LIMIT 1`,
    [taskId, auth.staff.userId],
  );
  if (own.rows.length) return { ok: true, userId: auth.staff.userId };
  const exists = await pool.query(`SELECT status FROM tasks WHERE id = $1`, [taskId]);
  if (exists.rows[0] && exists.rows[0].status === "active")
    return { ok: false, response: NextResponse.json({ ok: false, error: "Not found." }, { status: 404 }) };
  return {
    ok: false,
    response: NextResponse.json({ ok: false, error: TASK_ENDED_ERROR, code: TASK_ENDED_CODE }, { status: 409 }),
  };
}

/** Store id named by a Blob read-write token ("vercel_blob_rw_<storeId>_<secret>"). */
export function blobStoreIdOf(token: string | undefined = process.env.BLOB_READ_WRITE_TOKEN): string {
  return (token ?? "").split("_")[3] ?? "";
}

/**
 * The pathname of a PRIVATE object of this application's store named by
 * `url`, or null when the URL points anywhere else (another store, a public
 * object, a non-Blob host). A client can therefore only register an object
 * it uploaded into this store.
 */
export function ownPrivateBlobPathname(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const pathname = blobPathnameOf(url);
  if (!pathname) return null;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  const storeId = blobStoreIdOf().toLowerCase();
  if (!storeId || host !== `${storeId}.private.blob.vercel-storage.com`) return null;
  return pathname;
}
