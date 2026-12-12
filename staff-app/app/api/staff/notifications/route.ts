import { NextResponse } from "next/server";
import { resolveStaff } from "@/lib/staffAuth";
import pool from "@/lib/db";
import { after } from "next/server";
import { flushOutbox } from "@/lib/push";

/**
 * GET /api/staff/notifications — the authenticated member's notification
 * history (newest first), with the unread count. Persisted in Neon: it
 * survives refreshes, sign-out and device changes, and a notification is
 * here even when push delivery failed or the device was offline.
 *
 *   GET ?limit=50&unreadOnly=1
 */
export async function GET(request: Request) {
  const auth = await resolveStaff();
  if (!auth.ok) return auth.response;
  const params = new URL(request.url).searchParams;
  const limit = Math.min(Math.max(Number(params.get("limit") ?? 50) || 50, 1), 100);
  const unreadOnly = params.get("unreadOnly") === "1";
  const res = await pool.query(
    `SELECT id, type, title, body, ticket_id AS "ticketId",
            (extract(epoch FROM created_at) * 1000)::bigint AS "createdMs",
            (extract(epoch FROM read_at) * 1000)::bigint AS "readMs"
     FROM staff_notifications
     WHERE user_id = $1 ${unreadOnly ? "AND read_at IS NULL" : ""}
     ORDER BY created_at DESC
     LIMIT $2`,
    [auth.staff.userId, limit],
  );
  // Piggybacked retry: whenever a staff app is open it gives the outbox a
  // chance to deliver anything a previous attempt missed (Hobby has no
  // frequent cron; this plus immediate post-commit delivery covers it).
  after(() => flushOutbox(10).catch(() => undefined));
  const unread = await pool.query(
    `SELECT count(*)::int AS n FROM staff_notifications WHERE user_id = $1 AND read_at IS NULL`,
    [auth.staff.userId],
  );
  return NextResponse.json({
    notifications: res.rows.map((r) => ({
      id: Number(r.id),
      type: String(r.type),
      title: String(r.title),
      body: String(r.body),
      ticketId: r.ticketId == null ? null : Number(r.ticketId),
      createdAt: new Date(Number(r.createdMs)).toISOString(),
      read: r.readMs != null,
    })),
    unread: Number(unread.rows[0].n),
  });
}
