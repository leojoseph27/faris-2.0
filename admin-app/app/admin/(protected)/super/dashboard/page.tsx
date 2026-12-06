"use client";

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
import { fetchStats, type DashboardStats, type DepartmentStatRow, type StaffActivityRow } from "@/lib/api";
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
    <div className="flex items-center gap-[14px] rounded-[18px] border border-[#E7E9F1] bg-white p-[16px] shadow-[0_2px_10px_rgba(20,26,46,0.05)]">
      <span className="flex h-[50px] w-[50px] shrink-0 items-center justify-center rounded-[13px] bg-accent-soft text-accent">
        {icon}
      </span>
      <div className="min-w-0">
        <p className="text-[28px] font-bold leading-none tracking-[-0.01em] text-charcoal">{value}</p>
        <p className="mt-[4px] text-[14px] font-semibold text-charcoal/70">{label}</p>
        {sub != null && (
          <p className="mt-[1px] text-[13px] leading-snug text-charcoal/50">{sub}</p>
        )}
      </div>
    </div>
  );
}

const DEPARTMENT_COLUMNS: Column<DepartmentStatRow>[] = [
  {
    key: "name",
    header: "Department",
    width: "minmax(0,1.6fr)",
    render: (d) => (
      <span className="flex flex-wrap items-center gap-[8px]">
        <span className="text-[16px] font-bold text-charcoal">{d.name}</span>
        {d.status === "archived" && <Badge tone="neutral">Deleted</Badge>}
      </span>
    ),
  },
  { key: "staff", header: "Staff", width: "minmax(0,0.6fr)", numeric: true, render: (d) => d.staff },
  { key: "admins", header: "Admins", width: "minmax(0,0.6fr)", numeric: true, render: (d) => d.admins },
  { key: "tasks", header: "Tasks", width: "minmax(0,0.6fr)", numeric: true, render: (d) => d.tasksTotal },
  {
    key: "completed",
    header: "Completed",
    width: "minmax(0,0.8fr)",
    numeric: true,
    render: (d) =>
      d.tasksTotal ? (
        <>
          {d.tasksCompleted}
          <span className="ml-[6px] text-[13px] font-semibold text-charcoal/50">
            {Math.round((d.tasksCompleted / d.tasksTotal) * 100)}%
          </span>
        </>
      ) : (
        "—"
      ),
  },
  {
    key: "last",
    header: "Last task",
    width: "minmax(0,1.2fr)",
    render: (d) => (d.lastTaskAt ? `${fmtDate(d.lastTaskAt)}, ${fmtClock(d.lastTaskAt)}` : "—"),
  },
];

const ACTIVITY_COLUMNS: Column<StaffActivityRow>[] = [
  {
    key: "name",
    header: "Staff member",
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
    header: "Department",
    width: "minmax(0,1.1fr)",
    render: (a) => <span className="text-[14px] text-charcoal/70">{a.departmentName ?? "—"}</span>,
  },
  { key: "tasks", header: "Tasks", width: "minmax(0,0.55fr)", numeric: true, render: (a) => a.tasksTotal },
  {
    key: "completed",
    header: "Completed",
    width: "minmax(0,0.7fr)",
    numeric: true,
    render: (a) => a.tasksCompleted,
  },
  {
    key: "last",
    header: "Last task",
    width: "minmax(0,1.4fr)",
    render: (a) =>
      a.lastTaskAt ? (
        <span className="block">
          <span className="text-[14px] text-charcoal">
            {fmtDate(a.lastTaskAt)}, {fmtClock(a.lastTaskAt)}
          </span>
          {a.lastTaskNumber && (
            <span className="block text-[13px] font-semibold text-accent">Task #{a.lastTaskNumber}</span>
          )}
        </span>
      ) : (
        <span className="text-[14px] text-charcoal/50">No tasks yet</span>
      ),
  },
  {
    key: "status",
    header: "Status",
    width: "minmax(0,0.8fr)",
    render: (a) =>
      a.onTask ? (
        <Badge tone="info">On task now</Badge>
      ) : (
        <Badge tone="neutral">Idle</Badge>
      ),
  },
];

export default function SuperOverviewPage() {
  const { departmentFilter, filterReady } = useAdminShell();
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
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
    <div className="min-h-screen bg-[#F4F5FB]">
      <Sidebar />
      <div className="mx-auto max-w-[1560px] px-[16px] pb-[32px] pt-[22px] md:px-[34px]">
        <PageHeader crumb="Overview" title="Overview" />

        {failed ? (
          <div className="mt-[24px] flex flex-col items-center gap-[12px] rounded-[20px] border border-[#E7E9F1] bg-white p-[32px]">
            <p className="text-[15px] font-semibold text-charcoal/70">Could not load statistics.</p>
            <button
              type="button"
              onClick={() => void load()}
              className="rounded-full bg-accent px-5 py-2 text-[14px] font-bold text-white transition active:scale-95"
            >
              Retry
            </button>
          </div>
        ) : !stats ? (
          <div className="mt-[24px] rounded-[20px] border border-[#E7E9F1] bg-white">
            <Spinner label="Loading overview…" />
          </div>
        ) : (
          <>
            {/* Stat cards */}
            <div
              data-testid="overview-stats"
              className="mt-[24px] grid grid-cols-1 gap-[14px] sm:grid-cols-2 xl:grid-cols-5"
            >
              <StatCard
                icon={<Users className="h-[24px] w-[24px]" strokeWidth={2.1} />}
                value={stats.staff.total}
                label="Total staff"
              />
              <StatCard
                icon={<CheckCircle2 className="h-[24px] w-[24px]" strokeWidth={2.1} />}
                value={stats.staff.active}
                label="Active staff"
              />
              <StatCard
                icon={<FileText className="h-[24px] w-[24px]" strokeWidth={2.1} />}
                value={stats.tasks.total}
                label="Total tasks"
                sub={`${stats.tasks.active} in progress`}
              />
              <StatCard
                icon={<Clock3 className="h-[24px] w-[24px]" strokeWidth={2.1} />}
                value={stats.tasks.completed}
                label="Completed tasks"
                sub={`${completion}% of tasks`}
              />
              <StatCard
                icon={<Clock3 className="h-[24px] w-[24px]" strokeWidth={2.1} />}
                value={fmtDurLong(stats.tasks.avgDurationSec)}
                label="Average task"
                sub={`longest ${fmtDurLong(stats.tasks.longestDurationSec)}`}
              />
            </div>

            {/* Activity chart */}
            <div className="mt-[18px]">
              <Card
                title="Tasks started — last 14 days"
                subtitle="By local day of start"
                icon={<CalendarClock className="h-[24px] w-[24px]" strokeWidth={2.1} />}
              >
                <div className="flex h-[170px] items-end gap-[6px]" role="img" aria-label="Bar chart of tasks started per day for the last 14 days">
                  {stats.daily.map((d) => {
                    const total = Math.round((d.tasks / maxDaily) * 100);
                    const done = Math.round((d.completed / maxDaily) * 100);
                    return (
                      <div key={d.date} className="group relative flex h-full flex-1 flex-col items-center justify-end" title={`${d.date}: ${d.tasks} task${d.tasks === 1 ? "" : "s"} (${d.completed} completed)`}>
                        <span className="pointer-events-none absolute -top-[2px] rounded-[6px] bg-navy px-[6px] py-[2px] text-[11px] font-bold text-white opacity-0 transition group-hover:opacity-100">
                          {d.tasks}
                        </span>
                        <div className="relative flex w-full max-w-[38px] items-end justify-center" style={{ height: "100%" }}>
                          {/* total = light track, completed = solid */}
                          <span className="absolute inset-x-0 bottom-0 rounded-t-[6px] bg-accent-soft" style={{ height: `${total}%` }} />
                          <span className="absolute inset-x-0 bottom-0 rounded-t-[6px] bg-accent" style={{ height: `${done}%` }} />
                        </div>
                        <span className="mt-[6px] text-[11px] font-semibold text-charcoal/50">
                          {d.date.slice(8)}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="mt-[10px] flex items-center gap-[16px] text-[13px] font-semibold text-charcoal/60">
                  <span className="flex items-center gap-[6px]">
                    <span className="h-[10px] w-[10px] rounded-[3px] bg-accent" /> completed
                  </span>
                  <span className="flex items-center gap-[6px]">
                    <span className="h-[10px] w-[10px] rounded-[3px] bg-accent-soft" /> started
                  </span>
                </div>
              </Card>
            </div>

            {/* Per-department breakdown */}
            <div className="mt-[18px]">
              <Card
                title="Departments"
                subtitle={stats.scope.all ? "Every department, with its live totals" : "The selected department"}
                icon={<Building2 className="h-[24px] w-[24px]" strokeWidth={2.1} />}
              >
                <DataTable
                  columns={DEPARTMENT_COLUMNS}
                  rows={stats.departments}
                  rowKey={(d) => d.id}
                  empty="No departments yet."
                />
              </Card>
            </div>

            {/* Staff activity */}
            <div className="mt-[18px]">
              <Card
                title="Staff activity"
                subtitle="Most recently active members — who is on a task now, and when each member last worked"
                icon={<Users className="h-[24px] w-[24px]" strokeWidth={2.1} />}
              >
                <DataTable
                  columns={ACTIVITY_COLUMNS}
                  rows={stats.activity}
                  rowKey={(a) => a.staffId}
                  empty="No staff activity in this scope yet."
                />
              </Card>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
