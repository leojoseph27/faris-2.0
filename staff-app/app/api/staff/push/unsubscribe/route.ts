import { NextResponse } from "next/server";
import { readJson } from "@/lib/http";
import { badRequest } from "@/lib/adminGuard";
import { resolveStaff } from "@/lib/staffAuth";
import { removeSubscription } from "@/lib/push";
import pool from "@/lib/db";

/**
 * POST /api/staff/push/unsubscribe — remove a device subscription.
 * Ownership is enforced: the endpoint must belong to the authenticated
 * member, so one employee cannot remove another's device.
 *
 *   POST { endpoint }
 */
export async function POST(request: Request) {
  const auth = await resolveStaff();
  if (!auth.ok) return auth.response;
  const body = await readJson(request);
  if (!body || typeof body.endpoint !== "string") return badRequest("An endpoint is required.");
  const owned = await pool.query(
    `SELECT 1 FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2`,
    [body.endpoint, auth.staff.userId],
  );
  if (!owned.rows[0]) return NextResponse.json({ ok: true }); // nothing of theirs: nothing to do
  await removeSubscription(body.endpoint);
  return NextResponse.json({ ok: true });
}
