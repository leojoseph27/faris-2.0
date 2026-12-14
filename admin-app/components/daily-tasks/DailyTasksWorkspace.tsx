"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Ban, CalendarClock, ClipboardList, History, Pencil, Plus, RefreshCw, Search, UserRound } from "lucide-react";
import Sidebar from "@/components/Sidebar";
import { useAdminShell } from "@/components/AdminShell";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { peek } from "@/lib/apiCache";
import { Badge, Btn, Card, EmptyState, Modal, ModalHeader, Notice, ScrollList, Spinner, inputClass, selectClass } from "@/components/super/SuperUI";
import { ApiError } from "@/lib/api";
import {
  STATUS_KEY,
  TICKET_STATUSES,
  cancelTicket,
  dayLabel,
  dayLabelLong,
  durationLabel,
  elapsedLabel,
  fetchCheckins,
  fetchTicketSummary,
  checkinsKey,
  kuwaitTodayGuess,
  summaryKey,
  ticketsKey,
  fetchTickets,
  isCancellable,
  isEditable,
  kuwaitClock,
  minutesBetween,
  rangeLabel,
  type StaffCheckin,
  type Ticket,
  type TicketStatus,
  type TicketSummary,
} from "@/lib/tickets";
import DatePicker from "./DatePicker";
import StaffCheckinsCard from "./StaffCheckinsCard";
import TasksHeader from "./TasksHeader";
import TicketDialog from "./TicketDialog";
import TicketHistory from "./TicketHistory";
import { Tooltip } from "@/components/Tooltip";

type BadgeTone = "neutral" | "success" | "error" | "info" | "warning";
const TONE: Record<TicketStatus, BadgeTone> = {
  scheduled: "neutral",
  in_progress: "info",
  delayed: "warning",
  overdue: "error",
  completed: "success",
  cancelled: "neutral",
};

/** Leading-edge colour of each task card, by status. */
const STRIPE: Record<TicketStatus, string> = {
  scheduled: "bg-[#C9CDDA]",
  in_progress: "bg-[#3B82F6]",
  delayed: "bg-[#F59E0B]",
  overdue: "bg-[#E5231B]",
  completed: "bg-[#22A55B]",
  cancelled: "bg-[#C9CDDA]",
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A server message, or null when the server could not be reached (shown translated). */
const message = (e: unknown): string | null => (e instanceof ApiError ? e.message : null);

/** What the server should search for: "Task 12", "#12" and "12" all mean task number 12. */
function searchTerm(text: string): string {
  const typed = text.trim();
  const number = /^(?:task\s*)?#(\d{1,6})$/i.exec(typed) ?? /^task\s+(\d{1,6})$/i.exec(typed);
  return number ? number[1] : typed;
}

/**
 * Daily Tasks — one day at a time, for the Department Admin of their own
 * department and for the Superadmin of the whole organisation or the
 * department chosen in the header filter. Which tasks may be returned at all
 * is decided by the server on every request.
 *
 * The day is a Kuwait calendar day. The page opens on the browser's guess
 * of today in Kuwait so it can load at once; the server's own "today"
 * (sent with the day's counts) is authoritative and replaces the guess
 * whenever the two differ.
 */
export default function DailyTasksWorkspace({ basePath }: { basePath: string }) {
  const shell = useAdminShell();
  const { t } = useAdminI18n();
  const router = useRouter();
  const params = useSearchParams();
  const superadmin = shell.role === "superadmin";
  const departmentId = superadmin ? shell.departmentFilter : null;

  const requested = params.get("date");
  // Start at once on Kuwait's today as the browser sees it; the server's
  // own "today" (returned with the day's counts) corrects it if needed,
  // so the page no longer waits one round trip before loading anything.
  const guessedDay = useRef(!(requested && DAY.test(requested)));
  const [date, setDate] = useState<string | null>(requested && DAY.test(requested) ? requested : null);
  const [today, setToday] = useState("");
  const [staffFilter, setStaffFilter] = useState<"all" | number>("all");
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<TicketSummary | null>(null);
  const [staff, setStaff] = useState<StaffCheckin[]>([]);
  const [staffState, setStaffState] = useState<"loading" | "ready" | "error">("loading");
  const [staffError, setStaffError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ ticket: Ticket | null; focus: "issue" | "date" | "staff" } | null>(null);
  const [history, setHistory] = useState<Ticket | null>(null);
  const [cancelling, setCancelling] = useState<{ ticket: Ticket; reason: string; busy: boolean; error: string | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(searchTerm(search)), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // The Superadmin has their own page; it carries the department filter.
  const redirect = superadmin && basePath === "/admin/tasks";
  useEffect(() => {
    if (redirect) router.replace("/admin/super/tasks");
  }, [redirect, router]);

  // Which day is today: the browser's Kuwait-time guess right after mount
  // (not during server rendering, so hydration always matches); the
  // server's answer arrives with the first counts and wins (see loadDay).
  useEffect(() => {
    if (date !== null) return;
    const guess = kuwaitTodayGuess();
    setToday(guess);
    setDate(guess);
  }, [date]);

  // The chosen day stays in the address, so a reload or a shared link keeps it.
  useEffect(() => {
    if (date && requested !== date) router.replace(`${basePath}?date=${date}`, { scroll: false });
  }, [date, requested, basePath, router]);

  const loadDay = useCallback(async () => {
    if (!date) return;
    const seenPeople = peek<{ staff: StaffCheckin[] }>(checkinsKey(date, departmentId));
    const seenCounts = peek<TicketSummary>(summaryKey(date, departmentId));
    if (seenPeople) {
      setStaff(seenPeople.staff);
      setStaffState("ready");
    }
    if (seenCounts) setSummary(seenCounts);
    try {
      const [people, counts] = await Promise.all([fetchCheckins(date, departmentId), fetchTicketSummary(date, departmentId)]);
      if (guessedDay.current) {
        guessedDay.current = false;
        // The browser's guess was off (clock or zone): follow the server.
        if (counts.kuwaitDate !== date) {
          setToday(counts.kuwaitDate);
          setDate(counts.kuwaitDate);
          return;
        }
      }
      setStaff(people.staff);
      setStaffState("ready");
      setSummary(counts);
      setToday(counts.kuwaitDate);
    } catch (e) {
      setStaffState("error");
      setStaffError(message(e) ?? t("reports.couldNotReachServerTryAgain"));
    }
  }, [date, departmentId]);

  const loadTickets = useCallback(async () => {
    if (!date) return;
    const q = {
      date,
      departmentId,
      staffId: staffFilter === "all" ? null : staffFilter,
      status: status === "all" ? undefined : status,
      search: term || undefined,
    };
    const seen = peek<{ tickets: Ticket[] }>(ticketsKey(q));
    if (seen) {
      setTickets(seen.tickets);
      setState("ready");
    } else {
      setState("loading");
    }
    setError(null);
    try {
      const list = await fetchTickets(q);
      setTickets(list.tickets);
      setState("ready");
    } catch (e) {
      setState("error");
      setError(message(e));
    }
  }, [date, departmentId, staffFilter, status, term]);

  useEffect(() => {
    void loadDay();
  }, [loadDay]);

  useEffect(() => {
    void loadTickets();
  }, [loadTickets]);

  const refresh = () => {
    void loadDay();
    void loadTickets();
  };

  const onSaved = (saved: Ticket, text: string) => {
    setDialog(null);
    setNotice(text);
    setStaffFilter("all");
    setStatus("all");
    setSearch("");
    refresh();
    if (saved.scheduledDate !== date) setDate(saved.scheduledDate);
  };

  const confirmCancel = async () => {
    if (!cancelling || cancelling.busy) return;
    setCancelling({ ...cancelling, busy: true, error: null });
    try {
      await cancelTicket(cancelling.ticket.id, cancelling.reason.trim() || undefined);
      setNotice(t("tasks.taskCancelled", { seq: cancelling.ticket.seq }));
      setCancelling(null);
      refresh();
    } catch (e) {
      setCancelling({ ...cancelling, busy: false, error: message(e) ?? t("reports.couldNotReachServerTryAgain") });
    }
  };

  const day = date ?? today;
  const showDepartment = superadmin && departmentId == null;
  const staffNames = new Map(staff.map((s) => [s.userId, s.name] as const));

  if (redirect) return null;

  return (
    <div className="min-h-screen">
      <Sidebar />
      <div className="anim-page mx-auto max-w-[1560px] px-[16px] pb-[40px] pt-[24px] md:px-[24px]">
        <TasksHeader
          superadmin={superadmin}
          title={t("navigation.dailyTasks")}
          subtitle={t("tasks.dailyTasksSubtitle")}
          action={
            <div className="flex flex-wrap items-center gap-[10px]">
              <DatePicker
                id="tasks-day"
                value={day}
                today={today}
                disabled={!date}
                onChange={(next) => {
                  setDate(next);
                  setStaffFilter("all");
                }}
              />
              <Btn
                size="md"
                icon={<Plus className="h-[17px] w-[17px]" strokeWidth={2.5} />}
                onClick={() => setDialog({ ticket: null, focus: "issue" })}
                data-testid="tasks-new"
                disabled={!date}
              >
                {t("tasks.newTask")}
              </Btn>
            </div>
          }
        />

        {notice && (
          <div className="mt-[18px]" data-testid="tasks-notice">
            <Notice tone="success">{notice}</Notice>
          </div>
        )}

        {summary && summary.needsAttention > 0 && (
          <div className="mt-[18px]" data-testid="tasks-attention">
            <Notice tone="warning">
              <span className="font-bold">
                {summary.needsAttention === 1
                  ? t("tasks.attentionOne")
                  : t("tasks.attentionMany", { count: summary.needsAttention })}
              </span>{" "}
              {t("tasks.delayedOverdueCounts", { delayed: summary.delayed, overdue: summary.overdue })}{" "}
              <button
                type="button"
                className="ms-[2px] rounded-full bg-white/70 px-[10px] py-[2px] text-[13px] font-semibold ring-1 ring-inset ring-[#B45309]/20 transition hover:bg-white"
                onClick={() => setStatus("open")}
              >
                {t("common.showOpenTasks")}
              </button>
            </Notice>
          </div>
        )}

        {summary && (
          <div
            className="mt-[18px] grid grid-cols-2 gap-[10px] md:grid-cols-5"
            role="group"
            aria-label={t("tasks.overviewAria")}
            data-testid="tasks-overview"
          >
            <Kpi
              className="col-span-2 md:col-span-1"
              label={t("common.openTasks")}
              value={summary.scheduled + summary.inProgress + summary.delayed + summary.overdue}
              dot="bg-charcoal/70"
              active={status === "open"}
              onClick={() => setStatus(status === "open" ? "all" : "open")}
              testId="kpi-open"
            />
            {(["scheduled", "in_progress", "delayed", "overdue"] as const).map((s) => (
              <Kpi
                key={s}
                label={t(STATUS_KEY[s])}
                value={s === "in_progress" ? summary.inProgress : summary[s]}
                dot={STRIPE[s]}
                active={status === s}
                onClick={() => setStatus(status === s ? "all" : s)}
                testId={`kpi-${s}`}
              />
            ))}
          </div>
        )}

        <div className="mt-[18px]">
          <Card
            icon={<ClipboardList className="h-[24px] w-[24px]" strokeWidth={2.1} />}
            title={date ? t("tasks.tasksFor", { date: dayLabel(date) }) : t("tasks.tasksTitle")}
            subtitle={t("tasks.tasksCountAndDay", { count: tickets.length, day: day ? dayLabelLong(day) : "" })}
            action={
              <Btn
                size="md"
                variant="secondary"
                icon={<RefreshCw className="h-[16px] w-[16px]" strokeWidth={2.2} />}
                onClick={refresh}
                data-testid="tasks-refresh"
              >
                {t("common.refresh")}
              </Btn>
            }
          >
            {/* Toolbar: search + filters in one quiet inset strip */}
            <div className="surface-inset flex flex-col gap-[8px] p-[8px] md:flex-row md:items-center">
              <div className="relative h-[40px] w-full md:max-w-[420px] md:flex-1">
                <Search className="pointer-events-none absolute start-[13px] top-1/2 h-[17px] w-[17px] -translate-y-1/2 text-charcoal/45" strokeWidth={2.2} />
                <input
                  type="search"
                  aria-label={t("tasks.searchTasksAria")}
                  data-testid="tasks-search"
                  placeholder={t("tasks.searchTasksAria")}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className={`${inputClass} h-[40px] ps-[38px] text-[14px] [&::-webkit-search-cancel-button]:hidden`}
                />
              </div>
              <div className="grid grid-cols-2 gap-[8px] md:ms-auto md:flex">
                {/* Each select sits in a box of its own width: the select itself fills the box. */}
                <div className="min-w-0 md:w-[220px]">
                  <select
                    aria-label={t("tasks.filterByStaffAria")}
                    data-testid="tasks-staff-filter"
                    value={staffFilter === "all" ? "all" : String(staffFilter)}
                    onChange={(e) => setStaffFilter(e.target.value === "all" ? "all" : Number(e.target.value))}
                    className={`${selectClass} h-[40px] text-[14px] font-semibold`}
                  >
                    <option value="all">{t("tasks.allStaff")}</option>
                    {staff.map((s) => (
                      <option key={s.userId} value={String(s.userId)}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0 md:w-[190px]">
                  <select
                    aria-label={t("tasks.filterByStatusAria")}
                    data-testid="tasks-status-filter"
                    value={status}
                    onChange={(e) => setStatus(e.target.value)}
                    className={`${selectClass} h-[40px] text-[14px] font-semibold`}
                  >
                    <option value="all">{t("tasks.allStatuses")}</option>
                    <option value="open">{t("common.openTasks")}</option>
                    {TICKET_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {t(STATUS_KEY[s])}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {!date ? (
              <Spinner label={t("common.loading")} />
            ) : state === "loading" ? (
              <div className="mt-[18px]">
                <Spinner label={t("common.loadingTasks")} />
              </div>
            ) : state === "error" ? (
              <div className="mt-[18px] flex flex-col items-center gap-[12px] py-8" data-testid="tasks-error">
                <Notice tone="error">{error ?? t("tasks.couldNotLoadTasks")}</Notice>
                <Btn size="md" variant="secondary" onClick={refresh}>
                  {t("common.retry")}
                </Btn>
              </div>
            ) : tickets.length === 0 ? (
              <div className="mt-[14px]" data-testid="tasks-empty">
                <EmptyState icon={<ClipboardList className="h-[19px] w-[19px]" strokeWidth={2.1} />}>
                  {search || status !== "all" || staffFilter !== "all"
                    ? t("tasks.noTasksWithFilters")
                    : t("tasks.noTasksOnThisDay")}{" "}
                  {status === "all" && !search && staffFilter === "all" && t("tasks.assignFirstOne")}
                </EmptyState>
              </div>
            ) : (
              <ScrollList count={tickets.length} rows={5} rowHeight={160} label={t("common.scrollableList")} className="mt-[14px]">
              <ol className="flex flex-col gap-[10px]" data-testid="tasks-list">
                {tickets.map((tk) => {
                  const expected = minutesBetween(tk.scheduledStart, tk.scheduledEnd);
                  const actual = tk.task?.endTime ? minutesBetween(tk.task.startTime, tk.task.endTime) : null;
                  const changed = tk.scheduledStart !== tk.originalScheduledStart || tk.scheduledEnd !== tk.originalScheduledEnd;
                  const editable = isEditable(tk);
                  return (
                    <li
                      key={tk.id}
                      data-testid={`task-row-${tk.id}`}
                      data-status={tk.status}
                      className={`relative shrink-0 overflow-hidden rounded-[16px] border border-[var(--g-hairline)] bg-white/75 px-[16px] py-[13px] ps-[20px] shadow-[0_1px_2px_rgba(20,26,46,0.04)] transition-[box-shadow,background-color] duration-200 hover:bg-white hover:shadow-[0_8px_24px_-14px_rgba(20,26,46,0.25)] md:px-[18px] md:ps-[22px] ${
                        tk.status === "cancelled" ? "opacity-70" : ""
                      }`}
                    >
                      {/* Status stripe on the leading edge */}
                      <span aria-hidden="true" className={`absolute inset-y-0 start-0 w-[4px] ${STRIPE[tk.status]}`} />
                      <div className="grid gap-x-[24px] gap-y-[12px] md:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)_minmax(0,1fr)_auto] md:items-center">
                        <div className="min-w-0">
                          <p className="flex flex-wrap items-center gap-[8px]">
                            <span className="rounded-[8px] bg-[#14182E]/[0.06] px-[8px] py-[2px] text-[13px] font-bold tabular-nums text-charcoal">
                              {t("tasks.taskNumberLabel", { seq: tk.seq })}
                            </span>
                            <Badge tone={TONE[tk.status]}>{t(STATUS_KEY[tk.status])}</Badge>
                            {tk.cancellationReason && (
                              <span className="text-[13px] text-charcoal/55">{t("ticketHistory.reasonLabel", { reason: tk.cancellationReason })}</span>
                            )}
                          </p>
                          {/* bdi: the description keeps its own direction, the line follows the page */}
                          <p className="mt-[7px] line-clamp-1 break-words text-start text-[15.5px] font-semibold leading-snug text-charcoal" title={tk.issue ?? tk.description}>
                            <bdi>{tk.issue ?? tk.description}</bdi>
                          </p>
                          {/* Where and who, when the task has the details (tasks assigned before them show the Issue alone) */}
                          {(tk.area || tk.street || tk.building || tk.floor || tk.apartment) && (
                            <p className="mt-[1px] line-clamp-2 text-start text-[13px] font-medium leading-[1.35] text-charcoal/60" data-testid={`task-where-${tk.id}`}>
                              {[
                                tk.area && `${t("tasks.areaLabel")}: ${tk.area}`,
                                tk.street && `${t("tasks.streetLabel")}: ${tk.street}`,
                                tk.building && `${t("tasks.buildingLabel")}: ${tk.building}`,
                                tk.floor && `${t("tasks.floorLabel")}: ${tk.floor}`,
                                tk.apartment && `${t("tasks.apartmentLabel")}: ${tk.apartment}`,
                              ]
                                .filter(Boolean)
                                .map((part, i) => (
                                  <span key={i}>
                                    {i > 0 && " · "}
                                    <bdi>{part}</bdi>
                                  </span>
                                ))}
                            </p>
                          )}
                          {(tk.callerName || tk.callerPhone) && (
                            <p className="truncate text-start text-[13px] font-medium leading-[1.35] text-charcoal/60" data-testid={`task-caller-${tk.id}`}>
                              {tk.callerName && <bdi>{tk.callerName}</bdi>}
                              {tk.callerName && tk.callerPhone && " · "}
                              {tk.callerPhone && <bdi dir="ltr" className="tabular-nums">{tk.callerPhone}</bdi>}
                            </p>
                          )}
                          <p className="mt-[4px] flex min-w-0 items-center gap-[7px] text-[13.5px] font-semibold text-charcoal/65">
                            <span aria-hidden="true" className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-[#E9ECF6] text-[11px] font-bold text-charcoal/60">
                              {(tk.staffName || staffNames.get(tk.staffId) || "?").slice(0, 1).toUpperCase()}
                            </span>
                            <span className="truncate">{tk.staffName || staffNames.get(tk.staffId) || t("common.staffMember")}</span>
                          </p>
                        </div>

                        {/* Plan vs. actual: two quiet columns on a desktop row, side by side on a phone */}
                        <div className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] gap-[16px] border-t border-[var(--g-hairline)] pt-[10px] md:contents">
                          <Cell label={t("common.scheduled")} sub={`${durationLabel(expected)}${changed && tk.status !== "cancelled" ? ` · ${t("tasks.originally", { range: rangeLabel(tk.originalScheduledStart, tk.originalScheduledEnd) })}` : ""}`}>
                            {rangeLabel(tk.scheduledStart, tk.scheduledEnd)}
                          </Cell>
                          <Cell
                            label={t("tasks.actualLabel")}
                            sub={tk.task?.endTime ? elapsedLabel(actual) : undefined}
                          >
                            {!tk.task ? (
                              <span className="font-medium text-charcoal/40">{tk.status === "cancelled" ? "—" : t("tasks.notStarted")}</span>
                            ) : tk.task.endTime ? (
                              `${kuwaitClock(tk.task.startTime)} – ${kuwaitClock(tk.task.endTime)}`
                            ) : (
                              <span className="inline-flex flex-wrap items-center gap-x-[8px]">
                                {kuwaitClock(tk.task.startTime)} –
                                <span className="inline-flex items-center gap-[6px] text-[#1D5FBF]">
                                  <span className="relative flex h-[7px] w-[7px]">
                                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#1D5FBF]/40" />
                                    <span className="relative inline-flex h-[7px] w-[7px] rounded-full bg-[#1D5FBF]" />
                                  </span>
                                  {t("common.running")}
                                </span>
                              </span>
                            )}
                          </Cell>
                        </div>

                        <div className="flex flex-wrap items-center gap-[6px] md:flex-nowrap md:justify-end">
                          {editable && (
                            <>
                              <Tooltip label={t("tasks.tipEdit")}>
                                <Btn size="sm" variant="secondary" className={ICON_BTN} icon={<Pencil className="h-[15px] w-[15px]" strokeWidth={2.2} />} onClick={() => setDialog({ ticket: tk, focus: "issue" })} data-testid={`task-edit-${tk.id}`}>
                                  <span className="md:sr-only">{t("common.edit")}</span>
                                </Btn>
                              </Tooltip>
                              <Tooltip label={t("tasks.tipReschedule")}>
                                <Btn size="sm" variant="secondary" className={ICON_BTN} icon={<CalendarClock className="h-[15px] w-[15px]" strokeWidth={2.2} />} onClick={() => setDialog({ ticket: tk, focus: "date" })} data-testid={`task-reschedule-${tk.id}`}>
                                  <span className="md:sr-only">{t("common.reschedule")}</span>
                                </Btn>
                              </Tooltip>
                              <Tooltip label={t("tasks.tipReassign")}>
                                <Btn size="sm" variant="secondary" className={ICON_BTN} icon={<UserRound className="h-[15px] w-[15px]" strokeWidth={2.2} />} onClick={() => setDialog({ ticket: tk, focus: "staff" })} data-testid={`task-reassign-${tk.id}`}>
                                  <span className="md:sr-only">{t("common.reassign")}</span>
                                </Btn>
                              </Tooltip>
                            </>
                          )}
                          <Tooltip label={t("tasks.tipHistory")}>
                            <Btn size="sm" variant="ghost" className={ICON_BTN} icon={<History className="h-[15px] w-[15px]" strokeWidth={2.2} />} onClick={() => setHistory(tk)} data-testid={`task-history-${tk.id}`}>
                              <span className="md:sr-only">{t("common.history")}</span>
                            </Btn>
                          </Tooltip>
                          {isCancellable(tk) && (
                            <Tooltip label={t("tasks.cancelTask")}>
                              <Btn
                                size="sm"
                                variant="dangerOutline"
                                className={`${ICON_BTN} ms-auto md:ms-[4px]`}
                                icon={<Ban className="h-[15px] w-[15px]" strokeWidth={2.2} />}
                                onClick={() => setCancelling({ ticket: tk, reason: "", busy: false, error: null })}
                                data-testid={`task-cancel-${tk.id}`}
                              >
                                <span className="md:sr-only">{t("tasks.cancelTask")}</span>
                              </Btn>
                            </Tooltip>
                          )}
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

        {date && (
          <StaffCheckinsCard
            date={date}
            dayText={dayLabel(date)}
            staff={staff}
            state={staffState}
            error={staffError}
            onRetry={() => void loadDay()}
            showDepartment={showDepartment}
          />
        )}
      </div>

      {dialog && date && (
        <TicketDialog
          ticket={dialog.ticket}
          focus={dialog.focus}
          date={date}
          today={today}
          staff={staff}
          departments={superadmin ? shell.departments : []}
          onClose={() => setDialog(null)}
          onSaved={onSaved}
        />
      )}

      {history && <TicketHistory ticket={history} onClose={() => setHistory(null)} />}

      {cancelling && (
        <Modal
          label={t("tasks.cancelTaskN", { seq: cancelling.ticket.seq })}
          onClose={() => setCancelling(null)}
          busy={cancelling.busy}
        >
          <ModalHeader title={t("tasks.cancelTaskConfirm", { seq: cancelling.ticket.seq })} onClose={() => setCancelling(null)} busy={cancelling.busy} />
          <p className="mt-[6px] text-[15px] leading-relaxed text-charcoal/75">
            {cancelling.ticket.description} · {cancelling.ticket.staffName}. {t("tasks.cancelConsequence")}
          </p>
          <label className="mt-[16px] block text-[15px] font-bold text-charcoal" htmlFor="cancel-reason">
            {t("tasks.cancellationReasonLabel")} <span className="text-[13px] font-semibold text-charcoal/50">{t("common.optional")}</span>
          </label>
          <textarea
            id="cancel-reason"
            data-testid="cancel-reason"
            rows={2}
            maxLength={500}
            value={cancelling.reason}
            onChange={(e) => setCancelling({ ...cancelling, reason: e.target.value })}
            className="mt-[6px] min-h-[76px] w-full resize-y rounded-[12px] border border-[var(--g-line)] bg-white px-[14px] py-[12px] text-[15px] text-charcoal focus:outline-none focus:ring-2 focus:ring-accent/40"
          />
          {cancelling.error && (
            <div className="mt-[12px]">
              <Notice tone="error">{cancelling.error}</Notice>
            </div>
          )}
          <div className="mt-[20px] flex justify-end gap-[10px]">
            <Btn variant="secondary" onClick={() => setCancelling(null)} disabled={cancelling.busy}>
              {t("tasks.keepTask")}
            </Btn>
            <Btn variant="danger" busy={cancelling.busy} onClick={() => void confirmCancel()} data-testid="cancel-confirm">
              {t("tasks.cancelTask")}
            </Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** Icon-only on a desktop row (the label stays for screen readers); labelled on a phone. */
const ICON_BTN = "md:w-[34px] md:gap-0 md:px-0";

/** One quiet column of a task row: small caption, value, optional second line. */
function Cell({ label, sub, children }: { label: string; sub?: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="truncate text-[11px] font-semibold uppercase tracking-[0.04em] text-charcoal/45">{label}</p>
      <p className="mt-[2px] break-words text-[14.5px] font-semibold tabular-nums text-charcoal">{children}</p>
      <p className="mt-[1px] min-h-[19px] break-words text-[12.5px] text-charcoal/50">{sub ?? "\u00a0"}</p>
    </div>
  );
}

/** A status tile of the day's overview: a count that also filters the list. */
function Kpi({
  label,
  value,
  dot,
  active,
  onClick,
  testId,
  className = "",
}: {
  label: string;
  value: number;
  dot: string;
  active: boolean;
  onClick: () => void;
  testId: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      data-testid={testId}
      className={`surface flex flex-col items-start gap-[6px] px-[16px] py-[13px] text-start transition-[box-shadow,transform] duration-150 hover:-translate-y-px hover:shadow-[0_8px_22px_-14px_rgba(20,26,46,0.35)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 ${
        active ? "ring-2 ring-accent/60" : ""
      } ${className}`}
    >
      <span className="flex items-center gap-[7px] text-[12px] font-semibold uppercase tracking-[0.04em] text-charcoal/55">
        <span aria-hidden="true" className={`h-[8px] w-[8px] rounded-full ${dot}`} />
        {label}
      </span>
      <span className="text-[28px] font-bold leading-none tabular-nums tracking-[-0.02em] text-charcoal">{value}</span>
    </button>
  );
}
