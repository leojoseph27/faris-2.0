import { NextResponse } from "next/server";
import { readJson } from "@/lib/http";
import { badRequest } from "@/lib/adminGuard";
import { resolveStaff } from "@/lib/staffAuth";
import pool from "@/lib/db";

/**
 * POST /api/staff/notifications/read — mark the authenticated member's
 * notifications as read. Ownership is enforced by the WHERE clause: a
 * member can only ever touch their own rows.
 *
 *   POST { ids: number[] }   — mark those notifications read
 *   POST { all: true }       — mark everything read
 */
export async function POST(request: Request) {
  const auth = await resolveStaff();
  if (!auth.ok) return auth.response;
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request body.");
  if (body.all === true) {
    const res = await pool.query(
      `UPDATE staff_notifications SET read_at = now()
       WHERE user_id = $1 AND read_at IS NULL`,
      [auth.staff.userId],
    );
    return NextResponse.json({ ok: true, updated: res.rowCount ?? 0 });
  }
  const ids = body.ids;
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > 200 ||
    ids.some((id) => !Number.isInteger(Number(id)) || Number(id) <= 0)
  ) {
    return badRequest("Provide notification ids or all:true.");
  }
  const res = await pool.query(
    `UPDATE staff_notifications SET read_at = now()
     WHERE user_id = $1 AND read_at IS NULL AND id = ANY($2::int[])`,
    [auth.staff.userId, ids.map(Number)],
  );
  return NextResponse.json({ ok: true, updated: res.rowCount ?? 0 });
}
