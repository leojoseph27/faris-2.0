"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw, ScrollText, ShieldCheck } from "lucide-react";
import Sidebar from "@/components/Sidebar";
import { Badge, Btn, Card, Notice, PageHeader, Spinner, selectClass } from "@/components/super/SuperUI";
import { ApiError, fetchAuditLogs, type AuditLogEntry } from "@/lib/api";
import { fmtDate, fmtClock, fmtDurLong } from "@/lib/data";

/**
 * Superadmin → Audit Log. Every administrative action on the organisation:
 * who did it, what was done, to which account or department, when, and what
 * changed. Passwords, hashes and session tokens are never recorded.
 */

/** A one-line, human-readable summary of what an entry changed. */
function describe(e: AuditLogEntry): string {
  const d = e.details ?? {};
  switch (e.action) {
    case "department.create":
      return d.description ? `Description: “${String(d.description)}”` : "No description";
    case "department.update": {
      const before = (d.before ?? {}) as Record<string, string>;
      const after = (d.after ?? {}) as Record<string, string>;
      const parts: string[] = [];
      if (before.name !== after.name) parts.push(`renamed “${before.name}” → “${after.name}”`);
      if (before.description !== after.description) parts.push("description changed");
      return parts.join(", ") || "no visible change";
    }
    case "department.archive": {
      const moved = Number(d.movedAdmins ?? 0) + Number(d.movedStaff ?? 0);
      const movedTo = d.movedTo as { name: string } | null;
      const left = Number(d.remainingAdmins ?? 0) + Number(d.remainingStaff ?? 0);
      return [
        `confirmed by typed phrase`,
        moved && movedTo ? `${moved} member${moved === 1 ? "" : "s"} moved to ${movedTo.name}` : "",
        left ? `${left} left in place (reassign later)` : "no members left behind",
      ]
        .filter(Boolean)
        .join(" · ");
    }
    case "department.restore":
      return "department is active again";
    case "admin.create":
      return `assigned to ${String(d.departmentName)}${d.credentialGenerated ? " · temporary password generated" : ""}`;
    case "admin.reassign": {
      const from = d.from as { departmentName: string | null };
      const to = d.to as { departmentName: string | null };
      return `${from.departmentName ?? "no department"} → ${to.departmentName ?? "no department"}`;
    }
    case "admin.activate":
      return "account can sign in again";
    case "admin.deactivate":
      return "signed out · cannot sign in until reactivated";
    case "admin.reset_password":
      return `temporary password ${d.credentialGenerated ? "generated" : "set"} · all sessions ended`;
    case "staff.reassign": {
      const from = d.from as { departmentName: string | null };
      const to = d.to as { departmentName: string | null };
      return `${from.departmentName ?? "no department"} → ${to.departmentName ?? "no department"} · earlier reports stay with the original department`;
    }
    case "task.stop": {
      const task = d.taskNumber ? `Task #${String(d.taskNumber)}` : "A task";
      const secs = Number(d.durationSec ?? 0);
      return `${String(d.staffName ?? "a staff member")} · ${task} · ended after ${fmtDurLong(secs)}`;
    }
    default:
      return Object.keys(d).length ? JSON.stringify(d) : "";
  }
}

export default function SuperAuditLogPage() {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [state, setState] = useState<"loading" | "error" | "ready">("loading");
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("all");

  const load = useCallback(async () => {
    try {
      const res = await fetchAuditLogs(200);
      setLogs(res.logs);
      setLabels(res.actionLabels ?? {});
      setState("ready");
    } catch (e) {
      setState("error");
      setError(e instanceof ApiError ? e.message : "Could not reach the server.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const actions = useMemo(
    () => [...new Set(logs.map((l) => l.action))].sort((a, b) => (labels[a] ?? a).localeCompare(labels[b] ?? b)),
    [logs, labels],
  );
  const shown = filter === "all" ? logs : logs.filter((l) => l.action === filter);

  return (
    <div className="min-h-screen bg-[#F4F5FB]">
      <Sidebar />
      <div className="mx-auto max-w-[1560px] px-[16px] pb-[32px] pt-[22px] md:px-[34px]">
        <PageHeader
          crumb="Audit Log"
          title="Audit Log"
          subtitle="Administrative actions on departments, Admin accounts and staff assignments — who did what, to what, and when. Passwords and tokens are never recorded."
        />

        {error && (
          <div className="mt-[18px]">
            <Notice tone="error">{error}</Notice>
          </div>
        )}

        <div className="mt-[18px]">
          <Card
            icon={<ScrollText className="h-[24px] w-[24px]" strokeWidth={2.1} />}
            title="Administrative actions"
            subtitle={`Latest ${shown.length} of ${logs.length}`}
            action={
              <div className="flex flex-wrap items-center gap-[10px]">
                <select
                  aria-label="Filter by action"
                  data-testid="audit-action-filter"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  className={`${selectClass} h-[42px] w-[240px] text-[14px] font-semibold`}
                >
                  <option value="all">All actions</option>
                  {actions.map((a) => (
                    <option key={a} value={a}>
                      {labels[a] ?? a}
                    </option>
                  ))}
                </select>
                <Btn size="md" variant="secondary" icon={<RefreshCw className="h-[16px] w-[16px]" strokeWidth={2.2} />} onClick={() => void load()}>
                  Refresh
                </Btn>
              </div>
            }
          >
            {state === "loading" ? (
              <Spinner label="Loading the audit log…" />
            ) : state === "error" ? (
              <div className="flex flex-col items-center gap-[12px] py-8">
                <Notice tone="error">{error ?? "Could not load the audit log."}</Notice>
                <Btn size="md" variant="secondary" onClick={() => void load()}>
                  Retry
                </Btn>
              </div>
            ) : logs.length === 0 ? (
              <p className="py-10 text-center text-[15px] text-charcoal/55">
                No administrative actions have been recorded yet.
              </p>
            ) : shown.length === 0 ? (
              <p className="py-10 text-center text-[15px] text-charcoal/55">
                No entries of this type.
              </p>
            ) : (
              <ol className="overflow-hidden rounded-[14px] border border-[#EEF0F6]" data-testid="audit-log-list">
                {shown.map((l) => (
                  <li
                    key={l.id}
                    className="border-t border-[#EEF0F6] bg-white px-[18px] py-[14px] first:border-t-0"
                  >
                    <div className="flex flex-col gap-[6px] md:flex-row md:items-start md:justify-between">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-[8px]">
                          <span className="text-[16px] font-bold text-charcoal">
                            {labels[l.action] ?? l.action}
                          </span>
                          <Badge tone="neutral">{l.targetType}</Badge>
                        </p>
                        <p className="mt-[2px] break-words text-[15px] text-charcoal">
                          <span className="font-semibold">{l.targetLabel ?? `#${l.targetId ?? "—"}`}</span>
                          {describe(l) && (
                            <span className="text-charcoal/60"> — {describe(l)}</span>
                          )}
                        </p>
                      </div>
                      <div className="shrink-0 text-[13px] leading-relaxed text-charcoal/55 md:text-right">
                        <p className="flex items-center gap-[6px] font-semibold text-charcoal/70 md:justify-end">
                          <ShieldCheck className="h-[14px] w-[14px]" strokeWidth={2.1} />
                          {l.actorEmail}
                        </p>
                        <p>
                          {fmtDate(l.createdAt)}, {fmtClock(l.createdAt)}
                        </p>
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
