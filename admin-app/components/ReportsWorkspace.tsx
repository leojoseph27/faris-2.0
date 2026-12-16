"use client";

import { peek } from "@/lib/apiCache";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Building2,
  CalendarClock,
  CalendarDays,
  ChevronRight,
  ClipboardList,
  Clock,
  FileCheck2,
  FileText,
  Hash,
  Loader2,
  ClipboardPen,
  Search,
  Users,
  WifiOff,
} from "lucide-react";
import Sidebar from "@/components/Sidebar";
import DateRangePicker from "@/components/DateRangePicker";
import { Spinner } from "@/components/super/SuperUI";
import ReportDetail from "@/components/ReportDetail";
import { InspectionOverlay } from "@/components/InspectionReports";
import TaskStatusBadge, { taskStatusOf } from "@/components/TaskStatusBadge";
import { fmtClock, fmtDate, type Report } from "@/lib/data";
import { fetchReports, reportsKey } from "@/lib/api";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { Tooltip } from "@/components/Tooltip";

/** Display number: staff task number, else the ticket's #seq, else Task-<n>. */
function displayNumber(r: Report): string {
  if (r.taskNumber && r.taskNumber !== "") return r.taskNumber;
  if (r.ticketSeq != null) return `#${r.ticketSeq}`;
  return `Task-${taskSeq(r.id)}`;
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/* ------------------------------------------------------------------- */
/* Time-of-day filtering — Kuwait convention                            */
/*                                                                      */
/* Days and clock times are derived from the task's instant through     */
/* Intl with IANA zone Asia/Kuwait — the same convention the backend    */
/* uses (`AT TIME ZONE 'Asia/Kuwait'`) and the same approach as         */
/* lib/tickets.ts — never from the browser's own timezone.              */
/* ------------------------------------------------------------------- */

const KUWAIT_TZ = "Asia/Kuwait";

/** yyyy-mm-dd of the instant's calendar day in Kuwait. */
const kuwaitDayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: KUWAIT_TZ });
/** HH:MM (24-hour) of the instant in Kuwait. */
const kuwaitClockFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: KUWAIT_TZ,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** "HH:MM" → minutes since midnight; "" (unset) → null. */
function parseHm(value: string): number | null {
  if (!value) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** Local picker date → yyyy-mm-dd (the picker's own day semantics). */
function pickerDay(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Numeric suffix of a "task-12" style id, for stable secondary ordering. */
function taskSeq(id: string): number {
  const n = Number.parseInt(id.replace(/\D+/g, ""), 10);
  return Number.isNaN(n) ? 0 : n;
}

interface StaffGroup {
  staffId: number;
  staffName: string;
  staffPhoto: string;
  /** All of the member's in-range tasks, sorted oldest → newest. */
  tasks: Report[];
  /** ISO timestamp of the member's most recent in-range task. */
  latestAt: string;
  /** Departments the in-range tasks were performed in (Superadmin view). */
  departments: string[];
}

/** "Which department" tags — rendered in the Superadmin view only. */
function DeptTags({
  show,
  names,
}: {
  show: boolean;
  names: (string | null | undefined)[];
}) {
  const list = names.filter((n): n is string => Boolean(n));
  if (!show || list.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-[4px]">
      {list.map((n) => (
        <span
          key={n}
          className="inline-flex items-center gap-[4px] rounded-full bg-[#EEF0F6] px-[8px] py-[1px] text-[12px] font-semibold text-charcoal/65"
        >
          <Building2 className="h-[11px] w-[11px]" strokeWidth={2.2} />
          {n}
        </span>
      ))}
    </span>
  );
}

/**
 * Reports workspace — the three-level navigation used by every role:
 *   1. Staff members who have reports
 *   2. The selected member's task history (oldest first)
 *   3. The individual task's detailed report
 * Levels are encoded in the URL (?staff=<id>&task=<id>) so browser
 * Back/Forward behaves naturally.
 *
 * Which reports exist at all is decided by the backend per role:
 *   - Department Admin: always their own department (departmentId is never sent).
 *   - Superadmin (`superadmin`): every department, or the one selected in
 *     `departmentId` (the shell's filter, also mirrored in ?department=).
 * Department tags are shown only in the Superadmin view.
 */
export default function ReportsWorkspace({
  basePath,
  departmentId,
  superadmin = false,
}: {
  /** "/admin/reports" for a Department Admin, "/admin/super/reports" for the Superadmin. */
  basePath: string;
  departmentId?: number | null;
  superadmin?: boolean;
}) {
  const router = useRouter();
  const { t } = useAdminI18n();
  const searchParams = useSearchParams();
  const staffParam = searchParams.get("staff");
  const taskParam = searchParams.get("task");
  // `src=search` marks a report opened directly from a search-result click,
  // so its Back button returns to the search results (query preserved in
  // `q`) instead of the staff member's task history.
  const fromSearch = searchParams.get("src") === "search";
  const queryParam = searchParams.get("q") ?? "";
  // `inspection=<id>` opens a submitted Maintenance Inspection report on top
  // of whatever level is showing; Back removes it again.
  const inspectionParam = Number(searchParams.get("inspection"));
  const openInspectionId = Number.isInteger(inspectionParam) && inspectionParam > 0 ? inspectionParam : null;
  const selectedStaffId = staffParam !== null ? Number(staffParam) : null;
  const selectedTaskId = taskParam;

  const [allReports, setAllReports] = useState<Report[]>([]);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [detail, setDetail] = useState<string | null>(null);
  // Search input mirrors the `q` URL param so browser Back/Forward and the
  // Back-from-report button restore the exact previous search results.
  const [query, setQuery] = useState(queryParam);
  // Default date range: the last 30 days up to today, so reports finished
  // today are always listed (the range is still adjustable in the picker).
  const [appliedFrom, setAppliedFrom] = useState<Date>(() => {
    const d = new Date();
    d.setDate(d.getDate() - 29);
    return startOfDay(d);
  });
  const [appliedTo, setAppliedTo] = useState<Date>(() => startOfDay(new Date()));
  // Optional time-of-day window ("HH:MM", "" = unset). Applied per day in
  // Kuwait: each day in the date range keeps only tasks whose Kuwait clock
  // time falls inside the window (cross-midnight windows supported).
  const [timeFrom, setTimeFrom] = useState("");
  const [timeTo, setTimeTo] = useState("");

  // Live load from the backend; retry offered on failure.
  // `silent` (background refresh) never switches back to "loading": doing so
  // unmounts the list and the open report detail, which looks like a reload
  // and resets audio/scroll inside the report every 30 s. A failed silent
  // refresh keeps the data already on screen instead of showing an error.
  const load = useCallback(
    async (silent = false) => {
      // Revisit: the last list for this scope paints immediately and the
      // request below refreshes it quietly.
      const seen = peek<Report[]>(reportsKey(departmentId));
      if (seen) {
        setAllReports(seen);
        setLoadState("ready");
      } else if (!silent) setLoadState("loading");
      try {
        setAllReports(await fetchReports(departmentId));
        setLoadState("ready");
      } catch (e) {
        if (!silent) {
          setDetail(e instanceof Error ? e.message : String(e));
          setLoadState("error");
        }
      }
    },
    [departmentId],
  );
  useEffect(() => {
    void load();
  }, [load]);

  // Keep the input in step with the URL (browser Back/Forward restores
  // the previous search results verbatim).
  useEffect(() => {
    setQuery(queryParam);
  }, [queryParam]);

  // Refresh every 30s so live connectivity status stays current. An
  // in-flight request is never overlapped — the tick is skipped until the
  // previous one settles, avoiding duplicate work and DB load.
  const loadRef = useRef(load);
  loadRef.current = load;
  const inFlight = useRef(false);
  useEffect(() => {
    const id = setInterval(() => {
      if (inFlight.current) return;
      inFlight.current = true;
      void loadRef.current(true).finally(() => {
        inFlight.current = false;
      });
    }, 30 * 1000);
    return () => clearInterval(id);
  }, []);

  // A different department means different reports: whatever staff member or
  // report was open may not exist in the new scope, so return to the list.
  const previousDepartment = useRef(departmentId);
  useEffect(() => {
    if (previousDepartment.current === departmentId) return;
    previousDepartment.current = departmentId;
    setDetail(null);
    router.replace(basePath);
  }, [departmentId, basePath, router]);

  /**
   * Route helpers — each level is its own URL, so browser Back works.
   * The current search query (and, for the Superadmin, the department)
   * ride along so returning to any level keeps the results as they were.
   */
  const withQ = useCallback(
    (path: string) => {
      const q = query.trim();
      const params = new URLSearchParams();
      if (q) params.set("q", q);
      if (superadmin && departmentId != null) params.set("department", String(departmentId));
      const qs = params.toString();
      return qs ? `${path}${path.includes("?") ? "&" : "?"}${qs}` : path;
    },
    [query, superadmin, departmentId],
  );
  const goStaffList = useCallback(() => {
    router.push(withQ(basePath));
  }, [router, withQ, basePath]);
  const goStaff = useCallback(
    (staffId: number) => {
      router.push(withQ(`${basePath}?staff=${staffId}`));
    },
    [router, withQ, basePath],
  );
  const goTask = useCallback(
    (staffId: number, taskId: string) => {
      router.push(withQ(`${basePath}?staff=${staffId}&task=${encodeURIComponent(taskId)}`));
    },
    [router, withQ, basePath],
  );
  const openInspection = useCallback(
    (id: number) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set("inspection", String(id));
      router.push(`${basePath}?${params.toString()}`);
    },
    [router, searchParams, basePath],
  );
  const closeInspection = useCallback(() => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("inspection");
    const qs = params.toString();
    router.push(qs ? `${basePath}?${qs}` : basePath);
  }, [router, searchParams, basePath]);

  /** Search-result click: straight to the report, flagged for Back behaviour. */
  const goTaskFromSearch = useCallback(
    (staffId: number, taskId: string) => {
      const params = new URLSearchParams({ staff: String(staffId), task: taskId, src: "search" });
      const q = query.trim();
      if (q) params.set("q", q);
      if (superadmin && departmentId != null) params.set("department", String(departmentId));
      router.push(`${basePath}?${params.toString()}`);
    },
    [router, query, superadmin, departmentId, basePath],
  );

  // Search matches staff names and task numbers (case-insensitive, trimmed,
  // partial). Always evaluated against ALL historical reports in scope, so
  // members removed from Staff Management still surface in results.
  const needle = query.trim().toLowerCase();
  const nameMatches = useCallback(
    (r: { staffName: string }) => r.staffName.toLowerCase().includes(needle),
    [needle],
  );
  const taskMatches = useCallback(
    (r: Report) =>
      needle !== "" &&
      ((r.taskNumber ?? "").toLowerCase().includes(needle) ||
        // Assigned tickets have no staff task number yet — match their
        // #seq and description too, so an assignment is findable.
        (r.ticketSeq != null && String(r.ticketSeq).includes(needle)) ||
        (r.description ?? "").toLowerCase().includes(needle)),
    [needle],
  );

  /**
   * Date + time predicate, evaluated on each task's Kuwait calendar day and
   * Kuwait clock time. Date boundaries are inclusive; the time window (when
   * set) applies to EVERY day in the range and is inclusive at both ends.
   * A window whose From is later than its To crosses midnight (e.g.
   * 22:00–02:00 keeps 22:00–23:59 and 00:00–02:00). With only one bound
   * set, the window is open-ended in the other direction.
   */
  const inRangeKuwait = useCallback(
    (iso: string): boolean => {
      const fromDay = pickerDay(appliedFrom);
      const toDay = pickerDay(appliedTo);
      const day = kuwaitDayFmt.format(new Date(iso));
      if (day < fromDay || day > toDay) return false;
      const tf = parseHm(timeFrom);
      const tt = parseHm(timeTo);
      if (tf === null && tt === null) return true;
      const t = kuwaitClockFmt.format(new Date(iso));
      const minutes = Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
      if (tf !== null && tt !== null) {
        // Both bounds: a From later than To crosses midnight.
        return tf <= tt
          ? minutes >= tf && minutes <= tt
          : minutes >= tf || minutes <= tt;
      }
      if (tt === null) return minutes >= (tf as number);
      return minutes <= tt;
    },
    [appliedFrom, appliedTo, timeFrom, timeTo],
  );

  // Date/time-filtered reports (search). The selected detail report is
  // looked up in `allReports` unfiltered so an opened report stays open.
  const filtered = useMemo(
    () =>
      allReports.filter((r) => {
        const matchesSearch = nameMatches(r) || taskMatches(r);
        return matchesSearch && inRangeKuwait(r.startedAt);
      }),
    [allReports, nameMatches, taskMatches, inRangeKuwait],
  );

  // Task-number hits, newest first, across every staff member — shown as
  // their own result section on level 1.
  const taskHits = useMemo(
    () =>
      filtered
        .filter(taskMatches)
        .slice()
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
    [filtered, taskMatches],
  );

  // All reports inside the date range (search ignored), grouped per staff
  // member. Used for the level-1 staff list and level-2 task history, so a
  // member's history always resolves even when the active search doesn't
  // match their name.
  const inRangeGroups = useMemo<StaffGroup[]>(() => {
    const byStaff = new Map<number, StaffGroup>();
    for (const r of allReports) {
      if (!inRangeKuwait(r.startedAt)) continue;
      let g = byStaff.get(r.staffId);
      if (!g) {
        g = {
          staffId: r.staffId,
          staffName: r.staffName,
          staffPhoto: r.staffPhoto,
          tasks: [],
          latestAt: r.startedAt,
          departments: [],
        };
        byStaff.set(r.staffId, g);
      }
      if (r.staffName.length > g.staffName.length) g.staffName = r.staffName;
      g.tasks.push(r);
      if (r.startedAt > g.latestAt) g.latestAt = r.startedAt;
      if (r.departmentName && !g.departments.includes(r.departmentName)) {
        g.departments.push(r.departmentName);
      }
    }
    for (const g of byStaff.values()) {
      // Ascending by actual task start timestamp; numeric id as tie-break.
      g.tasks.sort(
        (a, b) => a.startedAt.localeCompare(b.startedAt) || taskSeq(a.id) - taskSeq(b.id),
      );
    }
    // Newest-active member first; each member appears exactly once.
    return [...byStaff.values()].sort((a, b) => b.latestAt.localeCompare(a.latestAt));
  }, [allReports, inRangeKuwait]);

  // Level 1 staff list: members whose name matches the search (or all of
  // them when the search box is empty).
  const staffGroups = useMemo<StaffGroup[]>(
    () => (needle ? inRangeGroups.filter((g) => nameMatches(g)) : inRangeGroups),
    [inRangeGroups, needle, nameMatches],
  );

  const selectedGroup = useMemo(
    () => inRangeGroups.find((g) => g.staffId === selectedStaffId) ?? null,
    [inRangeGroups, selectedStaffId],
  );

  /**
   * Master-detail: the right panel always shows a member's tasks. When no
   * member is selected yet (fresh page load), the first one in the list is
   * preselected on desktop; on mobile the staff list is the opening screen
   * (the right panel is hidden until a member is tapped).
   */
  const effectiveGroup = selectedGroup ?? staffGroups[0] ?? null;

  // Level 3: the report itself (unfiltered lookup so it stays open even
  // if the date range is changed while viewing it).
  const selected = selectedTaskId
    ? (allReports.find((r) => r.id === selectedTaskId) ?? null)
    : null;

  // Active tasks whose device lost connectivity — informational only.
  const offlineNow = useMemo(
    () => allReports.filter((r) => r.status === "active" && r.isOffline),
    [allReports],
  );

  const totalTasks = filtered.length;
  const scopeDepartmentName =
    superadmin && departmentId != null
      ? (allReports.find((r) => r.departmentId === departmentId)?.departmentName ?? null)
      : null;

  const tag = (names: (string | null | undefined)[]) => (
    <DeptTags show={superadmin} names={names} />
  );

  return (
    <div className="min-h-screen">
      <Sidebar />
      <div className="flex min-h-screen flex-col p-[14px_16px] md:h-screen md:p-[18px_22px]">
        {/* Workspace header — stacks vertically on mobile, identical row on desktop */}
        <div className="flex flex-col items-stretch gap-[12px] md:flex-row md:items-center md:justify-between md:gap-[20px]">
          <h1 className="flex flex-wrap items-center gap-[10px] text-[24px] font-bold tracking-[-0.022em] text-charcoal md:text-[28px]">
            {t("navigation.reports")}
            {superadmin && (
              <span
                data-testid="reports-scope"
                className="rounded-full bg-[#EEE9FF] px-[10px] py-[3px] text-[12.5px] font-semibold text-[#5B3FD1] ring-1 ring-inset ring-accent/15"
              >
                {departmentId == null
                  ? t("staff.allDepartmentsTitle")
                  : (scopeDepartmentName ?? t("reports.departmentN", { id: departmentId }))}
              </span>
            )}
          </h1>
          <div className="flex flex-1 flex-wrap items-center gap-y-[8px] md:flex-nowrap md:justify-center md:px-[16px]">
            <div className="field flex h-[44px] w-full max-w-[560px] items-center gap-[10px] focus-within:border-[rgba(124,92,255,0.6)] focus-within:bg-white focus-within:shadow-[0_0_0_4px_rgba(124,92,255,0.18)]">
              <Search className="h-[17px] w-[17px] shrink-0 text-charcoal/45" strokeWidth={2.2} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("reports.searchPlaceholder")}
                className="h-full w-full border-0 bg-transparent text-[15px] text-charcoal placeholder:text-charcoal/40 focus:outline-none"
              />
            </div>
            {/* Department Admin only: the Superadmin never edits inspection templates. */}
            {!superadmin && (
              <button
                type="button"
                onClick={() => router.push("/admin/reports/inspection-template")}
                data-testid="update-inspection-report"
                className="btn btn-md btn-secondary w-full shrink-0 justify-center whitespace-nowrap md:ms-[10px] md:w-auto"
              >
                <ClipboardPen className="h-[17px] w-[17px]" strokeWidth={2.1} />
                {t("inspectionTemplate.updateButton")}
              </button>
            )}
          </div>
          {/* Date range with the optional time window inside its popover —
              the toolbar itself stays compact */}
          <DateRangePicker
            from={appliedFrom}
            to={appliedTo}
            showTimes
            timeFrom={timeFrom}
            timeTo={timeTo}
            onApply={(f, to, time) => {
              setAppliedFrom(f);
              setAppliedTo(to);
              setTimeFrom(time?.from ?? "");
              setTimeTo(time?.to ?? "");
            }}
            onClearTimes={() => {
              setTimeFrom("");
              setTimeTo("");
              const d = new Date();
              d.setDate(d.getDate() - 29);
              setAppliedFrom(startOfDay(d));
              setAppliedTo(startOfDay(new Date()));
            }}
          />
        </div>

        {/* Breadcrumb — mobile only; on desktop the permanent staff sidebar
            already shows where you are. */}
        {(selectedStaffId !== null || selectedTaskId) && (
          <nav className="mt-[10px] flex flex-wrap items-center gap-[6px] text-[13px] font-semibold md:hidden">
            <button
              type="button"
              onClick={goStaffList}
              className={`transition hover:text-accent ${
                selectedTaskId ? "text-charcoal/55" : "text-accent"
              }`}
            >
              {t("navigation.reports")}
            </button>
            {selectedGroup && (
              <>
                <ChevronRight className="rtl-flip h-[14px] w-[14px] text-charcoal/35" strokeWidth={2.2} />
                <button
                  type="button"
                  onClick={() => goStaff(selectedGroup.staffId)}
                  className={`transition hover:text-accent ${
                    selectedTaskId ? "text-charcoal/55" : "text-accent"
                  }`}
                >
                  {selectedGroup.staffName}
                </button>
              </>
            )}
            {selectedTaskId && selected && (
              <>
                <ChevronRight className="rtl-flip h-[14px] w-[14px] text-charcoal/35" strokeWidth={2.2} />
                <span className="text-accent">
                  {selected.taskNumber ? t("reports.ticketSeq", { seq: selected.taskNumber }) : t("reports.report")}
                </span>
              </>
            )}
          </nav>
        )}

        {/* Offline-device alert (informational — connection lost, not proof of
            stopped work). Department Admin view only: the Superadmin Reports
            page shows no device notifications. */}
        {!superadmin && offlineNow.length > 0 && loadState === "ready" && (
          <div className="mt-[10px] flex items-start gap-[12px] rounded-[14px] border border-[#F3C2C2] bg-[#FDEEEE] px-[16px] py-[12px]">
            <WifiOff className="mt-[2px] h-[20px] w-[20px] shrink-0 text-[#B42318]" strokeWidth={2} />
            <div>
              <p className="text-[14px] font-bold text-[#B42318]">
                {offlineNow.length === 1
                  ? t("reports.offlineDevice")
                  : t("reports.offlineDevices", { count: offlineNow.length })}
              </p>
              <p className="mt-[2px] text-[13px] text-[#932723]">
                {offlineNow
                  .map((r) => {
                    const mins = Math.max(1, Math.round((r.offlineForSecs ?? 0) / 60));
                    return t("reports.staffOfflineFor", { name: r.staffName, minutes: mins });
                  })
                  .join(" · ")}
              </p>
            </div>
          </div>
        )}

        {loadState === "loading" && (
          <div className="mt-[14px] flex flex-1 items-start justify-center">
            <div className="surface w-full max-w-[900px] p-[18px]"><Spinner label={t("common.loading")} rows={4} /></div>
          </div>
        )}
        {loadState === "error" && (
          <div className="mt-[14px] flex flex-1 flex-col items-center justify-center gap-3">
            <p className="text-[15px] font-semibold text-charcoal/70">
              {t("reports.couldNotReachBackend")}
            </p>
            {detail && (
              <p className="max-w-[560px] text-center text-[14px] leading-relaxed text-charcoal/55">
                {detail}
              </p>
            )}
            <button
              type="button"
              onClick={() => void load()}
              className="btn btn-md btn-primary"
            >
              {t("common.retry")}
            </button>
          </div>
        )}

        {loadState === "ready" && (
          /* ----------------------------------------------------------- */
          /* Master-detail layout: a permanent staff sidebar on the left, */
          /* the selected member's tasks (or the open report) on the      */
          /* right. On mobile the two panels trade places: the staff list */
          /* is the opening screen, then tasks/report with a Back action. */
          /* ----------------------------------------------------------- */
          <div className="mt-[14px] flex min-h-0 flex-1 gap-[16px]">
            {/* ------------------------------------------------------- */}
            {/* LEFT — staff list (fixed-width sidebar on desktop)       */}
            {/* ------------------------------------------------------- */}
            <aside
              data-testid="reports-staff-panel"
              className={`w-full shrink-0 flex-col surface p-[14px] max-md:max-h-[60vh] md:flex md:w-[300px] ${
                selectedStaffId !== null ? "hidden" : "flex"
              }`}
            >
              <div className="flex items-center justify-between px-1">
                <span className="flex items-center gap-[8px] text-[17px] font-bold text-charcoal">
                  <Users className="h-[18px] w-[18px] text-charcoal/60" strokeWidth={2} />
                  {t("reports.staffCountHeader", { count: staffGroups.length })}
                </span>
                <span className="text-[12px] font-semibold text-charcoal/50">
                  {t("reports.taskCountSuffix", { count: totalTasks })}
                </span>
              </div>

              <div className="mt-[10px] flex min-h-0 flex-1 flex-col gap-[10px] overflow-y-auto pe-[2px]">
                {staffGroups.length === 0 && taskHits.length === 0 && (
                  <p className="px-2 py-8 text-center text-[14px] text-charcoal/45">
                    {t("reports.noStaffTasksMatchSearch")}
                  </p>
                )}

                {/* Task-number search hits — every matching task across all
                    staff (including removed members), newest first. */}
                {taskHits.length > 0 && (
                  <div className="flex flex-col gap-[8px]">
                    <span className="px-1 text-[12px] font-bold uppercase tracking-wide text-charcoal/45">
                      {t("reports.matchingTasks", { count: taskHits.length })}
                    </span>
                    {taskHits.map((r) => (
                      <button
                        key={`hit-${r.id}`}
                        type="button"
                        onClick={() => goTaskFromSearch(r.staffId, r.id)}
                        className="flex items-center justify-between rounded-[14px] border border-[var(--g-hairline)] px-[12px] py-[10px] text-start transition hover:bg-[var(--g-surface-inset)]"
                      >
                        <span className="min-w-0">
                          <span className="flex items-center gap-[6px] text-[15px] font-bold text-accent">
                            <Hash className="h-[13px] w-[13px]" strokeWidth={2.2} />
                            {displayNumber(r)}
                          </span>
                          <span className="mt-[1px] block truncate text-[13px] font-semibold text-charcoal">
                            {r.staffName}
                          </span>
                          <span className="mt-[1px] flex items-center gap-[5px] text-[12px] text-charcoal/50">
                            <CalendarDays className="h-[12px] w-[12px]" strokeWidth={2} />
                            {fmtDate(r.startedAt)}
                          </span>
                          <span className="mt-[3px] block">
                            {tag([r.departmentName])}
                          </span>
                        </span>
                        <ChevronRight className="rtl-flip ms-[8px] h-[16px] w-[16px] shrink-0 text-charcoal/40" strokeWidth={2.2} />
                      </button>
                    ))}
                  </div>
                )}

                {staffGroups.map((g) => {
                  const active = effectiveGroup?.staffId === g.staffId;
                  return (
                    <button
                      key={g.staffId}
                      type="button"
                      aria-current={active ? "true" : undefined}
                      onClick={() => goStaff(g.staffId)}
                      className={`flex items-center justify-between rounded-[14px] border px-[12px] py-[10px] text-start transition-[background-color,border-color,box-shadow] duration-200 ${
                        active
                          ? "border-accent/25 bg-[#F1EDFF] shadow-[0_6px_18px_-12px_rgba(124,92,255,0.6)]"
                          : "border-transparent hover:border-[var(--g-hairline)] hover:bg-white/80"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-[10px]">
                        <span
                          className={`flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[10px] text-[15px] font-bold ${
                            active ? "bg-gradient-to-b from-[#8A6DFF] to-[#6A4BE6] text-white" : "bg-gradient-to-b from-[#EEF0F8] to-[#E1E4F0] text-charcoal/55"
                          }`}
                        >
                          {g.staffName.slice(0, 1)}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-[15px] font-bold leading-tight text-charcoal">
                            {g.staffName}
                          </span>
                          <span className="mt-[1px] flex items-center gap-[5px] text-[12px] text-charcoal/60">
                            <FileText className="h-[12px] w-[12px]" strokeWidth={2} />
                            {t("reports.taskCountSuffix", { count: g.tasks.length })}
                          </span>
                          <span className="mt-[1px] flex items-center gap-[5px] text-[11px] text-charcoal/50">
                            <CalendarDays className="h-[11px] w-[11px]" strokeWidth={2} />
                            {fmtDate(g.latestAt)}
                          </span>
                          <span className="mt-[3px] block">
                            {tag(g.departments)}
                          </span>
                        </span>
                      </span>
                      <ChevronRight
                        className={`rtl-flip ms-[8px] h-[16px] w-[16px] shrink-0 ${active ? "text-accent" : "text-charcoal/40"}`}
                        strokeWidth={2.2}
                      />
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* --------------------------------------------------------- */}
            {/* RIGHT — the selected member's task list, or the open report */}
            {/* --------------------------------------------------------- */}
            <section
              data-testid="reports-detail-panel"
              className={`min-h-0 min-w-0 flex-1 flex-col ${
                selectedStaffId !== null ? "flex" : "hidden md:flex"
              }`}
            >
              {/* Level 3 — individual task report (assignment with no report) */}
              {selectedTaskId && selected && selected.isAssignment ? (
                <div className="flex min-h-0 flex-1 flex-col">
                  <div className="flex flex-col items-start gap-[10px] overflow-y-auto surface p-[24px]">
                    <div className="flex w-full flex-wrap items-center gap-[10px]">
                      <Tooltip label={t("reports.backToTaskList")}>
                        <button
                          type="button"
                          aria-label={t("reports.backToTaskList")}
                          onClick={
                            fromSearch || selectedStaffId === null
                              ? goStaffList
                              : () => goStaff((selectedGroup ?? selected).staffId)
                          }
                          className="flex h-[42px] w-[42px] items-center justify-center rounded-full border border-[var(--g-line)] bg-white text-charcoal shadow-[0_1px_4px_rgba(30,41,82,0.06)] transition hover:border-[#c9cdda]"
                        >
                          <ArrowLeft className="rtl-flip h-[20px] w-[20px]" strokeWidth={2.2} />
                        </button>
                      </Tooltip>
                      <span className="flex items-center gap-[6px] text-[18px] font-bold text-accent">
                        <ClipboardList className="h-[18px] w-[18px]" strokeWidth={2.2} />
                        {displayNumber(selected)}
                      </span>
                      <TaskStatusBadge status={taskStatusOf(selected)} />
                    </div>
                    {selected.description && (
                      <p className="px-[2px] text-[15px] font-semibold text-charcoal">
                        {selected.description}
                      </p>
                    )}
                    <p className="flex flex-wrap items-center gap-[8px] px-[2px] text-[14px] text-charcoal/60">
                      <CalendarClock className="h-[15px] w-[15px] text-charcoal/50" strokeWidth={2} />
                      {t("common.scheduled")}{" "}
                      {t("reports.scheduledRange", {
                        start: t("common.dateAtTime", {
                          date: fmtDate(selected.scheduledStart ?? selected.startedAt),
                          time: fmtClock(selected.scheduledStart ?? selected.startedAt),
                        }),
                        end: fmtClock(selected.scheduledEnd ?? selected.startedAt),
                      })}
                    </p>
                    <div className="mt-[4px] flex items-start gap-[12px] self-stretch rounded-[14px] bg-[var(--g-surface-inset)] px-[16px] py-[14px]">
                      <FileText className="mt-[2px] h-[20px] w-[20px] shrink-0 text-charcoal/45" strokeWidth={2} />
                      <div>
                        <p className="text-[14px] font-bold text-charcoal/70">
                          {t("statuses.noReportYet")}
                        </p>
                        <p className="mt-[2px] text-[13px] leading-relaxed text-charcoal/55">
                          {selected.status === "completed" || taskStatusOf(selected) === "completed"
                            ? t("reports.assignmentCompletedNoSession")
                            : t("reports.taskNotStartedYet")}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              ) : selectedTaskId && selected ? (
                /* Level 3 — the existing full report detail, inside the panel */
                <div className="flex min-h-0 flex-1 flex-col">
                  <ReportDetail
                    report={selected}
                    departmentName={superadmin ? selected.departmentName : undefined}
                    onBack={() => {
                      // Opened from a search result → return to the search
                      // results (query preserved). Otherwise → the staff
                      // member's task history.
                      if (fromSearch || selectedStaffId === null) goStaffList();
                      else goStaff((selectedGroup ?? selected).staffId);
                    }}
                    onRefresh={() => void load(true)}
                    // Stopping a running task is a Superadmin action; the
                    // Superadmin Reports page shows no device notifications.
                    canStopTask={superadmin}
                    showDeviceStatus={!superadmin}
                    departmentId={superadmin ? departmentId : null}
                    onOpenInspection={openInspection}
                  />
                </div>
              ) : selectedTaskId && !selected ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-[12px] surface p-[24px]">
                  <p className="text-[15px] font-semibold text-charcoal/70">
                    {t("reports.reportNoLongerAvailable")}
                  </p>
                  <button
                    type="button"
                    onClick={
                      fromSearch || selectedStaffId === null || !effectiveGroup
                        ? goStaffList
                        : () => goStaff(effectiveGroup.staffId)
                    }
                    className="btn btn-md btn-primary"
                  >
                    {t("common.goBack")}
                  </button>
                </div>
              ) : effectiveGroup ? (
                /* Level 2 — the selected member's chronological task list */
                <div className="flex min-h-0 flex-1 flex-col surface p-[18px]">
                  <div className="flex items-center justify-between gap-[12px]">
                    <div className="flex min-w-0 items-center gap-[14px]">
                      {/* Mobile only: on desktop the staff sidebar is always
                          visible, so the back arrow is redundant there. */}
                      <Tooltip label={t("reports.backToStaffList")}>
                        <button
                          type="button"
                          aria-label={t("reports.backToStaffList")}
                          onClick={goStaffList}
                          className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full border border-[var(--g-line)] bg-white text-charcoal shadow-[0_1px_4px_rgba(30,41,82,0.06)] transition hover:border-[#c9cdda] md:hidden"
                        >
                          <ArrowLeft className="rtl-flip h-[20px] w-[20px]" strokeWidth={2.2} />
                        </button>
                      </Tooltip>
                      <div className="min-w-0">
                        <h2 className="flex flex-wrap items-center gap-[10px] text-[22px] font-bold text-charcoal">
                          {effectiveGroup.staffName}
                          {tag(effectiveGroup.departments)}
                        </h2>
                        <p className="text-[13px] font-semibold text-charcoal/55">
                          {t("reports.tasksOldestFirst", { count: effectiveGroup.tasks.length })}
                        </p>
                      </div>
                    </div>
                  </div>

                  {effectiveGroup.tasks.length === 0 ? (
                    <div className="flex flex-1 items-center justify-center">
                      <p className="text-[14px] text-charcoal/45">
                        {t("reports.noTasksForStaffInRange")}
                      </p>
                    </div>
                  ) : (
                    <div className="mt-[14px] flex min-h-0 flex-1 flex-col overflow-y-auto pe-[2px]">
                      <div className="flex flex-col gap-[10px]">
                        {effectiveGroup.tasks.map((r) => {
                          const assignment = Boolean(r.isAssignment);
                          const taskActive = selectedTaskId === r.id;
                          return (
                            <button
                              key={r.id}
                              type="button"
                              onClick={() => goTask(effectiveGroup.staffId, r.id)}
                              className={`group flex items-center justify-between gap-[12px] rounded-[16px] border px-[16px] py-[13px] text-start transition-[background-color,border-color,box-shadow,transform] duration-200 ${
                                taskActive
                                  ? "border-accent/30 bg-[#F1EDFF]"
                                  : "border-[var(--g-hairline)] bg-white/70 hover:-translate-y-px hover:bg-white hover:shadow-[0_10px_24px_-14px_rgba(20,26,46,0.3)]"
                              }`}
                            >
                              <span className="min-w-0 flex-1">
                                {/* Number + status + report availability */}
                                <span className="flex flex-wrap items-center gap-[8px]">
                                  <span
                                    className={`flex items-center gap-[4px] rounded-[8px] px-[7px] py-[1px] text-[13.5px] font-bold tabular-nums ${
                                      assignment ? "bg-[#14182E]/[0.06] text-charcoal/70" : "bg-[#EEE9FF] text-[#5B3FD1]"
                                    }`}
                                  >
                                    {assignment ? (
                                      <ClipboardList className="h-[14px] w-[14px]" strokeWidth={2.2} />
                                    ) : (
                                      <Hash className="h-[14px] w-[14px]" strokeWidth={2.2} />
                                    )}
                                    {displayNumber(r)}
                                  </span>
                                  <TaskStatusBadge status={taskStatusOf(r)} />
                                  {assignment ? (
                                    <span className="inline-flex items-center gap-[4px] rounded-full bg-[#14182E]/[0.055] px-[9px] py-[2px] text-[12px] font-semibold text-charcoal/55 ring-1 ring-inset ring-[#14182E]/[0.06]">
                                      {t("statuses.noReportYet")}
                                    </span>
                                  ) : r.hasReport ? (
                                    <span className="inline-flex items-center gap-[4px] rounded-full bg-[#E3F6EA] px-[9px] py-[2px] text-[12px] font-semibold text-[#13773A] ring-1 ring-inset ring-[#15803D]/15">
                                      <FileCheck2 className="h-[12px] w-[12px]" strokeWidth={2.2} />
                                      {t("statuses.reportAvailable")}
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-[4px] rounded-full bg-[#FDF0D5] px-[9px] py-[2px] text-[12px] font-semibold text-[#9A4A07] ring-1 ring-inset ring-[#B45309]/15">
                                      {t("statuses.reportPending")}
                                    </span>
                                  )}
                                </span>
                                {/* Task description (from the assignment ticket) */}
                                {r.description && (
                                  <span className="mt-[6px] block truncate text-[15px] font-semibold text-charcoal">
                                    {r.description}
                                  </span>
                                )}
                                {/* Scheduled window, then actual start / end */}
                                {r.scheduledStart && (
                                  <span className="mt-[2px] flex items-center gap-[6px] text-[13px] text-charcoal/60">
                                    <CalendarClock className="h-[14px] w-[14px] text-charcoal/50" strokeWidth={2} />
                                    {t("common.scheduled")}: {fmtDate(r.scheduledStart)}, {fmtClock(r.scheduledStart)}
                                    {r.scheduledEnd ? ` – ${fmtClock(r.scheduledEnd)}` : ""}
                                  </span>
                                )}
                                <span className="mt-[1px] flex flex-wrap items-center gap-x-[14px] gap-y-[2px] text-[13px] text-charcoal/50">
                                  <span className="flex items-center gap-[6px]">
                                    <CalendarDays className="h-[14px] w-[14px]" strokeWidth={2} />
                                    {assignment
                                      ? fmtDate(r.startedAt)
                                      : t("reports.startedAtLabel", { date: fmtDate(r.startedAt), time: fmtClock(r.startedAt) })}
                                  </span>
                                  {!assignment && (
                                    <span className="flex items-center gap-[6px]">
                                      <Clock className="h-[14px] w-[14px]" strokeWidth={2} />
                                      {r.endedAt ? t("reports.endedAtLabel", { time: fmtClock(r.endedAt) }) : t("common.inProgress")}
                                    </span>
                                  )}
                                </span>
                                {tag([r.departmentName])}
                              </span>
                              <ChevronRight className="rtl-flip ms-[10px] h-[18px] w-[18px] shrink-0 text-charcoal/30 transition-transform duration-200 group-hover:translate-x-[2px] group-hover:text-charcoal/60 rtl:group-hover:-translate-x-[2px]" strokeWidth={2.2} />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-1 items-center justify-center surface p-[24px]">
                  <p className="text-[14px] text-charcoal/45">
                    {t("reports.noStaffTasksDateRange")}
                  </p>
                </div>
              )}
            </section>
          </div>
        )}
      </div>
      {openInspectionId !== null && (
        <InspectionOverlay inspectionId={openInspectionId} onClose={closeInspection} />
      )}
    </div>
  );
}

