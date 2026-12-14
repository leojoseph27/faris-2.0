"use client";

import { peek } from "@/lib/apiCache";
import { useCallback, useEffect, useState } from "react";
import {
  Building2,
  CalendarClock,
  CheckCircle2,
  Clock3,
  FileText,
  Users,
} from "lucide-react";
import Sidebar from "@/components/Sidebar";
import { useAdminShell } from "@/components/AdminShell";
import {
  Badge,
  Card,
  DataTable,
  PageHeader,
  Spinner,
  type Column,
} from "@/components/super/SuperUI";
import { fetchStats, statsKey, type DashboardStats, type DepartmentStatRow, type StaffActivityRow } from "@/lib/api";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import type { AdminT } from "@/lib/i18n";
import { fmtClock, fmtDate, fmtDurLong } from "@/lib/data";

/**
 * Superadmin → Overview. Organisation-wide statistics, or one department's
 * when a department is selected in the filter bar. Every number comes from
 * the backend as a SQL aggregate for exactly that scope — nothing here is
 * counted from rows the browser happens to hold.
 */

function StatCard({
  icon,
  value,
  label,
  sub,
}: {
  icon: React.ReactNode;
  value: React.ReactNode;
  label: string;
  /** Optional second line; a card without one has no gap under its label. */
  sub?: React.ReactNode;
}) {
  return (
    <div className="surface surface-interactive flex flex-col gap-[14px] p-[16px]">
      <div className="flex items-center justify-between gap-[10px]">
        <p className="min-w-0 text-[13.5px] font-semibold leading-snug text-charcoal/60">{label}</p>
        <span className="icon-tile h-[32px] w-[32px] rounded-[9px] [&>svg]:h-[16px] [&>svg]:w-[16px]">{icon}</span>
      </div>
      <div>
        <p className="text-[30px] font-bold leading-none tracking-[-0.03em] text-charcoal tabular-nums">{value}</p>
        <p className="mt-[6px] min-h-[18px] text-[12.5px] leading-snug text-charcoal/50">{sub ?? "\u00a0"}</p>
      </div>
    </div>
  );
}

const departmentColumns = (t: AdminT): Column<DepartmentStatRow>[] => [
  {
    key: "name",
    header: t("common.department"),
    width: "minmax(0,1.6fr)",
    render: (d) => (
      <span className="flex flex-wrap items-center gap-[8px]">
        <span className="text-[16px] font-bold text-charcoal">{d.name}</span>
        {d.status === "archived" && <Badge tone="neutral">{t("statuses.deleted")}</Badge>}
      </span>
    ),
  },
  { key: "staff", header: t("navigation.staff"), width: "minmax(0,0.6fr)", numeric: true, render: (d) => d.staff },
  { key: "admins", header: t("navigation.admins"), width: "minmax(0,0.6fr)", numeric: true, render: (d) => d.admins },
  { key: "tasks", header: t("tasks.tasksTitle"), width: "minmax(0,0.6fr)", numeric: true, render: (d) => d.tasksTotal },
  {
    key: "completed",
    header: t("dashboard.completedCount"),
    width: "minmax(0,0.8fr)",
    numeric: true,
    render: (d) =>
      d.tasksTotal ? (
        <>
          {d.tasksCompleted}
          <span className="ms-[6px] text-[13px] font-semibold text-charcoal/50">
            {Math.round((d.tasksCompleted / d.tasksTotal) * 100)}%
          </span>
        </>
      ) : (
        "—"
      ),
  },
  {
    key: "last",
    header: t("dashboard.lastTask"),
    width: "minmax(0,1.2fr)",
    render: (d) => (d.lastTaskAt ? t("common.dateAtTime", { date: fmtDate(d.lastTaskAt), time: fmtClock(d.lastTaskAt) }) : "—"),
  },
];

const activityColumns = (t: AdminT): Column<StaffActivityRow>[] => [
  {
    key: "name",
    header: t("common.staffMember"),
    width: "minmax(0,1.4fr)",
    render: (a) => (
      <span className="flex min-w-0 items-center gap-[12px]">
        <span className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[10px] bg-[#ECEEF6] text-[15px] font-bold text-charcoal/50">
          {a.name.slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 truncate text-[16px] font-bold text-charcoal">{a.name}</span>
      </span>
    ),
  },
  {
    key: "department",
    header: t("common.department"),
    width: "minmax(0,1.1fr)",
    render: (a) => <span className="text-[14px] text-charcoal/70">{a.departmentName ?? "—"}</span>,
  },
  { key: "tasks", header: t("tasks.tasksTitle"), width: "minmax(0,0.55fr)", numeric: true, render: (a) => a.tasksTotal },
  {
    key: "completed",
    header: t("dashboard.completedCount"),
    width: "minmax(0,0.7fr)",
    numeric: true,
    render: (a) => a.tasksCompleted,
  },
  {
    key: "last",
    header: t("dashboard.lastTask"),
    width: "minmax(0,1.4fr)",
    render: (a) =>
      a.lastTaskAt ? (
        <span className="block">
          <span className="text-[14px] text-charcoal">
            {t("common.dateAtTime", { date: fmtDate(a.lastTaskAt), time: fmtClock(a.lastTaskAt) })}
          </span>
          {a.lastTaskNumber && (
            <span className="block text-[13px] font-semibold text-accent">{t("tasks.taskNumberLabel", { seq: a.lastTaskNumber })}</span>
          )}
        </span>
      ) : (
        <span className="text-[14px] text-charcoal/50">{t("statuses.noTasksYet")}</span>
      ),
  },
  {
    key: "status",
    header: t("common.status"),
    width: "minmax(0,0.8fr)",
    render: (a) =>
      a.onTask ? (
        <Badge tone="info">{t("statuses.onTaskNow")}</Badge>
      ) : (
        <Badge tone="neutral">{t("statuses.idle")}</Badge>
      ),
  },
];

export default function SuperOverviewPage() {
  const { departmentFilter, filterReady } = useAdminShell();
  const { t } = useAdminI18n();
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const seen = peek<DashboardStats>(statsKey(departmentFilter));
    if (seen) setStats(seen);
    try {
      setStats(await fetchStats(departmentFilter));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [departmentFilter]);

  useEffect(() => {
    // Wait for the stored filter so the first request is already scoped.
    if (!filterReady) return;
    void load();
  }, [filterReady, load]);

  const completion = stats && stats.tasks.total ? Math.round((stats.tasks.completed / stats.tasks.total) * 100) : 0;
  const maxDaily = Math.max(1, ...(stats?.daily.map((d) => d.tasks) ?? [1]));

  return (
    <div className="min-h-screen">
      <Sidebar />
      <div className="anim-page mx-auto max-w-[1560px] px-[16px] pb-[40px] pt-[24px] md:px-[24px]">
        <PageHeader crumb={t("navigation.overview")} title={t("navigation.overview")} />

        {failed ? (
          <div className="surface mt-[24px] flex flex-col items-center gap-[14px] p-[32px]">
            <p className="text-[15px] font-semibold text-charcoal/70">{t("dashboard.couldNotLoadStatistics")}</p>
            <button type="button" onClick={() => void load()} className="btn btn-md btn-primary">
              {t("common.retry")}
            </button>
          </div>
        ) : !stats ? (
          <div className="mt-[24px] space-y-[14px]">
            <div className="grid grid-cols-2 gap-[12px] xl:grid-cols-5">
              {Array.from({ length: 5 }, (_, i) => (
                <div key={i} className="surface space-y-[14px] p-[16px]">
                  <span className="skeleton block h-[12px] w-[60%]" />
                  <span className="skeleton block h-[28px] w-[40%]" />
                </div>
              ))}
            </div>
            <div className="surface p-[18px]">
              <Spinner label={t("common.loadingOverview")} />
            </div>
          </div>
        ) : (
          <>
            {/* Stat cards */}
            <div
              data-testid="overview-stats"
              className="mt-[22px] grid grid-cols-2 gap-[12px] md:grid-cols-3 xl:grid-cols-5"
            >
              <StatCard
                icon={<Users className="h-[24px] w-[24px]" strokeWidth={2.1} />}
                value={stats.staff.total}
                label={t("dashboard.totalStaff")}
              />
              <StatCard
                icon={<CheckCircle2 className="h-[24px] w-[24px]" strokeWidth={2.1} />}
                value={stats.staff.active}
                label={t("dashboard.activeStaff")}
              />
              <StatCard
                icon={<FileText className="h-[24px] w-[24px]" strokeWidth={2.1} />}
                value={stats.tasks.total}
                label={t("dashboard.totalTasks")}
                sub={t("dashboard.tasksInProgress", { count: stats.tasks.active })}
              />
              <StatCard
                icon={<Clock3 className="h-[24px] w-[24px]" strokeWidth={2.1} />}
                value={stats.tasks.completed}
                label={t("dashboard.completedTasks")}
                sub={t("dashboard.percentOfTasks", { percent: completion })}
              />
              <StatCard
                icon={<Clock3 className="h-[24px] w-[24px]" strokeWidth={2.1} />}
                value={fmtDurLong(stats.tasks.avgDurationSec)}
                label={t("dashboard.averageTask")}
                sub={t("dashboard.longestDuration", { duration: fmtDurLong(stats.tasks.longestDurationSec) })}
              />
            </div>

            {/* Activity chart */}
            <div className="mt-[18px]">
              <Card
                title={t("dashboard.tasksStartedLast14Days")}
                subtitle={t("dashboard.byLocalDayOfStart")}
                icon={<CalendarClock className="h-[24px] w-[24px]" strokeWidth={2.1} />}
              >
                <div className="mb-[12px] flex items-center gap-[16px] text-[12.5px] font-semibold text-charcoal/55">
                  <span className="flex items-center gap-[6px]">
                    <span className="h-[9px] w-[9px] rounded-[3px] bg-gradient-to-b from-[#8A6DFF] to-[#6A4BE6]" /> {t("dashboard.completedCount")}
                  </span>
                  <span className="flex items-center gap-[6px]">
                    <span className="h-[9px] w-[9px] rounded-[3px] bg-[#DCD3FF]" /> {t("common.started")}
                  </span>
                </div>
                <div className="relative">
                  {/* Quiet grid: four guide lines behind the bars */}
                  <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[180px]">
                    {[0, 1, 2, 3].map((i) => (
                      <span
                        key={i}
                        className="absolute inset-x-0 border-t border-dashed border-[#14182E]/[0.07]"
                        style={{ top: `${(i / 4) * 100}%` }}
                      />
                    ))}
                    <span className="absolute inset-x-0 bottom-0 border-t border-[#14182E]/[0.12]" />
                  </div>
                  <div className="relative flex gap-[4px] sm:gap-[8px]" role="img" aria-label={t("dashboard.barChartAria")}>
                    {stats.daily.map((d, i) => {
                      const total = Math.round((d.tasks / maxDaily) * 100);
                      const done = Math.round((d.completed / maxDaily) * 100);
                      const last = i === stats.daily.length - 1;
                      return (
                        <div
                          key={d.date}
                          className="group flex min-w-0 flex-1 flex-col items-center"
                          title={t("dashboard.chartBarTooltip", { date: d.date, count: d.tasks, completed: d.completed })}
                        >
                          <div className="relative flex h-[180px] w-full max-w-[34px] items-end justify-center">
                            {d.tasks > 0 && (
                              <span
                                className="pointer-events-none absolute z-[1] -translate-y-[6px] rounded-[6px] bg-charcoal px-[6px] py-[2px] text-[11px] font-bold text-white opacity-0 shadow-sm transition-opacity duration-150 group-hover:opacity-100"
                                style={{ bottom: `${total}%` }}
                              >
                                {d.tasks}
                              </span>
                            )}
                            {/* total = soft track, completed = solid */}
                            <span
                              className="absolute inset-x-0 bottom-0 rounded-t-[7px] bg-[#DCD3FF] transition-[height] duration-500"
                              style={{ height: d.tasks ? `max(${total}%, 4px)` : "0" }}
                            />
                            <span
                              className="absolute inset-x-0 bottom-0 rounded-t-[7px] bg-gradient-to-b from-[#8A6DFF] to-[#6A4BE6] transition-[height] duration-500"
                              style={{ height: d.completed ? `max(${done}%, 4px)` : "0" }}
                            />
                          </div>
                          <span
                            className={`mt-[8px] text-[11px] font-semibold tabular-nums ${
                              last ? "rounded-full bg-[#EEE9FF] px-[6px] text-[#5B3FD1]" : "text-charcoal/45"
                            }`}
                          >
                            {Number(d.date.slice(8))}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </Card>
            </div>

            {/* Per-department breakdown */}
            <div className="mt-[18px]">
              <Card
                title={t("navigation.departments")}
                subtitle={stats.scope.all ? t("dashboard.everyDepartmentLiveTotals") : t("dashboard.theSelectedDepartment")}
                icon={<Building2 className="h-[24px] w-[24px]" strokeWidth={2.1} />}
              >
                <DataTable
                  columns={departmentColumns(t)}
                  rows={stats.departments}
                  rowKey={(d) => d.id}
                  empty={t("dashboard.noDepartmentsYet")}
                />
              </Card>
            </div>

            {/* Staff activity */}
            <div className="mt-[18px]">
              <Card
                title={t("dashboard.staffActivity")}
                subtitle={t("dashboard.staffActivitySubtitle")}
                icon={<Users className="h-[24px] w-[24px]" strokeWidth={2.1} />}
              >
                <DataTable
                  columns={activityColumns(t)}
                  rows={stats.activity}
                  rowKey={(a) => a.staffId}
                  empty={t("dashboard.noStaffActivity")}
                  scrollRows={6}
                  scrollLabel={t("common.scrollableList")}
                />
              </Card>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
