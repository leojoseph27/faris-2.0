"use client";

import { peek } from "@/lib/apiCache";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw, ScrollText, ShieldCheck } from "lucide-react";
import Sidebar from "@/components/Sidebar";
import { Badge, Btn, Card, Notice, PageHeader, ScrollList, Spinner, selectClass } from "@/components/super/SuperUI";
import { ApiError, auditKey, fetchAuditLogs, type AuditLogEntry } from "@/lib/api";
import { fmtDate, fmtClock, fmtDurLong } from "@/lib/data";
import { AUDIT_TITLE_KEY, formatAuditEntry } from "@/lib/auditMessages";
import { useAdminI18n } from "@/components/AdminI18nProvider";

/**
 * Superadmin → Audit Log. Every administrative action on the organisation:
 * who did it, what was done, to which account or department, when, and what
 * changed. Passwords, hashes and session tokens are never recorded.
 */

/** Target type → dictionary key (badge next to the action). */
const TARGET_KEY: Record<string, string> = {
  admin: "audit.targetAdmin",
  department: "audit.targetDepartment",
  staff: "audit.targetStaff",
  task: "audit.targetTask",
};

export default function SuperAuditLogPage() {
  const { t } = useAdminI18n();
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [deptNames, setDeptNames] = useState<Record<string, string>>({});
  const [state, setState] = useState<"loading" | "error" | "ready">("loading");
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("all");

  const load = useCallback(async () => {
    const seen = peek<Awaited<ReturnType<typeof fetchAuditLogs>>>(auditKey(200));
    if (seen) {
      setLogs(seen.logs);
      setLabels(seen.actionLabels ?? {});
      setDeptNames(seen.departmentNames ?? {});
      setState("ready");
    }
    try {
      const res = await fetchAuditLogs(200);
      setLogs(res.logs);
      setLabels(res.actionLabels ?? {});
      setDeptNames(res.departmentNames ?? {});
      setState("ready");
    } catch (e) {
      setState("error");
      // No server message: the page shows the translated "could not reach" text.
      setError(e instanceof ApiError ? e.message : null);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** The action's name in the active language (server label as fallback). */
  const actionLabel = (a: string) => (AUDIT_TITLE_KEY[a] ? t(AUDIT_TITLE_KEY[a]) : labels[a] ?? a);
  const ctx = { departmentNames: deptNames, serverLabels: labels, formatDuration: fmtDurLong, formatDateTime: (iso: string) => t("common.dateAtTime", { date: fmtDate(iso), time: fmtClock(iso) }) };

  const actions = useMemo(
    () => [...new Set(logs.map((l) => l.action))].sort((a, b) => actionLabel(a).localeCompare(actionLabel(b))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [logs, labels, t],
  );
  const shown = filter === "all" ? logs : logs.filter((l) => l.action === filter);

  return (
    <div className="min-h-screen">
      <Sidebar />
      <div className="anim-page mx-auto max-w-[1560px] px-[16px] pb-[40px] pt-[24px] md:px-[24px]">
        <PageHeader
          crumb={t("navigation.auditLog")}
          title={t("navigation.auditLog")}
          subtitle={t("audit.auditLogSubtitle")}
        />

        {state === "error" && (
          <div className="mt-[18px]">
            <Notice tone="error">{error ?? t("audit.couldNotReachServer")}</Notice>
          </div>
        )}

        <div className="mt-[18px]">
          <Card
            icon={<ScrollText className="h-[24px] w-[24px]" strokeWidth={2.1} />}
            title={t("audit.administrativeActionsTitle")}
            subtitle={t("audit.latestOfTotal", { count: shown.length, total: logs.length })}
            action={
              <div className="flex flex-wrap items-center gap-[10px]">
                <select
                  aria-label={t("audit.filterByActionAria")}
                  data-testid="audit-action-filter"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  className={`${selectClass} h-[42px] w-[240px] text-[14px] font-semibold`}
                >
                  <option value="all">{t("audit.allActions")}</option>
                  {actions.map((a) => (
                    <option key={a} value={a}>
                      {actionLabel(a)}
                    </option>
                  ))}
                </select>
                <Btn size="md" variant="secondary" icon={<RefreshCw className="h-[16px] w-[16px]" strokeWidth={2.2} />} onClick={() => void load()}>
                  {t("common.refresh")}
                </Btn>
              </div>
            }
          >
            {state === "loading" ? (
              <Spinner label={t("common.loadingAuditLog")} />
            ) : state === "error" ? (
              <div className="flex flex-col items-center gap-[12px] py-8">
                <Notice tone="error">{error ?? t("audit.couldNotLoadAuditLog")}</Notice>
                <Btn size="md" variant="secondary" onClick={() => void load()}>
                  {t("common.retry")}
                </Btn>
              </div>
            ) : logs.length === 0 ? (
              <p className="py-10 text-center text-[15px] text-charcoal/55">
                {t("audit.noActionsRecorded")}
              </p>
            ) : shown.length === 0 ? (
              <p className="py-10 text-center text-[15px] text-charcoal/55">
                {t("audit.noEntriesOfType")}
              </p>
            ) : (
              <ScrollList count={shown.length} rows={6} label={t("common.scrollableList")} className="overflow-hidden rounded-[14px] border border-[var(--g-hairline)]">
              <ol data-testid="audit-log-list">
                {shown.map((l) => {
                  const m = formatAuditEntry(l, t, ctx);
                  return (
                  <li
                    key={l.id}
                    data-testid="audit-entry"
                    data-action={l.action}
                    className="border-t border-[var(--g-hairline)] bg-white px-[18px] py-[14px] first:border-t-0"
                  >
                    <div className="flex flex-col gap-[6px] md:flex-row md:items-start md:justify-between">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-[8px]">
                          <span data-testid="audit-title" className="text-[16px] font-bold text-charcoal">
                            {m.title}
                          </span>
                          <Badge tone="neutral">{TARGET_KEY[l.targetType] ? t(TARGET_KEY[l.targetType]) : l.targetType}</Badge>
                        </p>
                        <p data-testid="audit-summary" className="mt-[2px] break-words text-[15px] font-semibold text-charcoal">
                          {m.summary}
                        </p>
                        {m.details.length > 0 && (
                          <ul data-testid="audit-details" className="mt-[3px] space-y-[1px] break-words text-[14px] text-charcoal/60">
                            {m.details.map((line, i) => (
                              <li key={i}>{line}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                      <div className="shrink-0 text-[13px] leading-relaxed text-charcoal/55 md:text-end">
                        <p className="flex items-center gap-[6px] font-semibold text-charcoal/70 md:justify-end">
                          <ShieldCheck className="h-[14px] w-[14px]" strokeWidth={2.1} />
                          <bdi className="ltr-isolate">{l.actorEmail}</bdi>
                        </p>
                        <p>
                          {t("common.dateAtTime", { date: fmtDate(l.createdAt), time: fmtClock(l.createdAt) })}
                        </p>
                      </div>
                    </div>
                  </li>
                  );
                })}
              </ol>
              </ScrollList>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
