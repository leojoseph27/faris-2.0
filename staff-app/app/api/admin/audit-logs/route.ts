import { NextResponse } from "next/server";
import { requireSuperadmin } from "@/lib/adminGuard";
import { AUDIT_ACTION_LABELS, auditDepartmentNames, listAuditLogs } from "@/lib/auditLog";

/**
 * GET /api/admin/audit-logs — Superadmin only.
 * Administrative actions, newest first. Never contains passwords or tokens
 * (the writers never include them; stripSecrets() is a second line of defence).
 * ?limit= (1..500, default 200)  ?offset=  for paging.
 */
export async function GET(request: Request) {
  const auth = await requireSuperadmin();
  if (!auth.ok) return auth.response;
  const params = new URL(request.url).searchParams;
  const limit = Number(params.get("limit") ?? 200);
  const offset = Number(params.get("offset") ?? 0);
  try {
    const logs = await listAuditLogs(
      Number.isFinite(limit) ? limit : 200,
      Number.isFinite(offset) ? offset : 0,
    );
    const departmentNames = await auditDepartmentNames(logs);
    return NextResponse.json({ ok: true, logs, actionLabels: AUDIT_ACTION_LABELS, departmentNames });
  } catch (e) {
    console.error("[/api/admin/audit-logs] failed:", e);
    return NextResponse.json({ error: "Could not load the audit log." }, { status: 500 });
  }
}
