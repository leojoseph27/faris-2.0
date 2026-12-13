import { NextResponse } from "next/server";
import { readJson } from "@/lib/http";
import { badRequest } from "@/lib/adminGuard";
import { resolveStaff } from "@/lib/staffAuth";
import pool from "@/lib/db";

/**
 * POST /api/staff/push/status — does the server hold THIS device for the
 * signed-in member? Lets the settings screen show "enabled" only when push
 * can really be delivered, instead of trusting the browser alone.
 * Scoped to the authenticated member: another employee's device answers
 * { registered: false } exactly like an unknown one.
 *
 *   POST { endpoint }  →  { registered: boolean }
 */
export async function POST(request: Request) {
  const auth = await resolveStaff();
  if (!auth.ok) return auth.response;
  const body = await readJson(request);
  if (!body || typeof body.endpoint !== "string" || body.endpoint.length > 2048) {
    return badRequest("An endpoint is required.");
  }
  const res = await pool.query(
    `SELECT 1 FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2`,
    [body.endpoint, auth.staff.userId],
  );
  return NextResponse.json({ registered: res.rows.length > 0 });
}
