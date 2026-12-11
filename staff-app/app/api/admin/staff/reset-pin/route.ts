import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { resolveDepartmentScope, requireAdmin, badRequest, forbidden, unauthorized, DEPARTMENT_MISMATCH_ERROR } from "@/lib/adminGuard";
import { readJson } from "@/lib/http";
import { recordAudit } from "@/lib/auditLog";
import { isValidPin, recordPinAttempt, setStaffPin } from "@/lib/staffPin";

/**
 * Admin API — reset a staff member's PIN.
 *
 *   POST { userId, pin }
 *
 * Department Admins may reset only members inside their own department;
 * the Superadmin covers all departments. The existing PIN is NEVER
 * returned, revealed or exported by any API — this route only overwrites
 * it. Setting the new hash invalidates every outstanding verification
 * authorization (database trigger). The reset is audited (who, whom,
 * which department, when) and the PIN itself is never logged.
 */
export async function POST(request: Request) {
  const admin = await requireAdmin();
  if (!admin) return unauthorized();
  const scopeRes = await resolveDepartmentScope(admin, undefined);
  if (!scopeRes.ok) return scopeRes.response;
  const scope = scopeRes.scope;

  const body = await readJson(request);
  if (!body) return badRequest("Invalid request body.");
  const { userId, pin } = body as Record<string, unknown>;
  const id = Number(userId);
  if (!Number.isInteger(id) || id <= 0) return badRequest("Invalid staff id.");
  if (!isValidPin(pin)) {
    return NextResponse.json(
      { error: "PIN must be exactly four digits.", code: "pin_format" },
      { status: 400 },
    );
  }

  // Load the member WITH the department guard applied in SQL, so a member
  // outside the caller's scope is indistinguishable from a missing one.
  const scopeSql = scope.all ? "TRUE" : "u.department_id = $2";
  const params: (number | string)[] = scope.all ? [id] : [id, scope.departmentId];
  const res = await pool.query(
    `SELECT u.id, u.name, u.department_id, u.staff_pin_hash IS NOT NULL AS had_pin
     FROM users u
     WHERE u.id = $1 AND u.role = 'labor' AND u.removed_at IS NULL AND ${scopeSql}`,
    params,
  );
  const member = res.rows[0];
  if (!member) {
    return forbidden({ error: DEPARTMENT_MISMATCH_ERROR });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const set = await setStaffPin(client, id, String(pin));
    if (!set) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Account unavailable.", code: "account_unavailable" }, { status: 403 });
    }
    await recordPinAttempt(client, id, "reset_admin", admin.sub, member.department_id);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[admin/staff/reset-pin]", e);
    return NextResponse.json({ error: "PIN reset failed." }, { status: 500 });
  } finally {
    client.release();
  }

  await recordAudit(
    { sub: admin.sub, email: admin.email, role: admin.role },
    "staff.pin_reset",
    { type: "staff", id, label: String(member.name) },
    {
      departmentId: member.department_id == null ? null : Number(member.department_id),
      wasPinSet: member.had_pin === true,
    },
  ).catch(() => undefined);

  return NextResponse.json({ ok: true });
}
