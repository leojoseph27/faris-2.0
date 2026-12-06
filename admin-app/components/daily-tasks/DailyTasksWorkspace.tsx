"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Ban, CalendarClock, ClipboardList, History, Pencil, Plus, RefreshCw, Search, UserRound } from "lucide-react";
import Sidebar from "@/components/Sidebar";
import { useAdminShell } from "@/components/AdminShell";
import { Badge, Btn, Card, Modal, ModalHeader, Notice, Spinner, inputClass, selectClass } from "@/components/super/SuperUI";
import { ApiError } from "@/lib/api";
import {
  STATUS_LABEL,
  TICKET_STATUSES,
  cancelTicket,
  dayLabel,
  dayLabelLong,
  durationLabel,
  elapsedLabel,
  fetchCheckins,
  fetchTicketSummary,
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

type BadgeTone = "neutral" | "success" | "error" | "info" | "warning";
const TONE: Record<TicketStatus, BadgeTone> = {
  scheduled: "neutral",
  in_progress: "info",
  delayed: "warning",
  overdue: "error",
  completed: "success",
  cancelled: "neutral",
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const message = (e: unknown) => (e instanceof ApiError ? e.message : "Could not reach the server. Try again.");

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
 * The day is a Kuwait calendar day. Which day is today comes from the
 * server; the page never consults the browser's clock or time zone.
 */
export default function DailyTasksWorkspace({ basePath }: { basePath: string }) {
  const shell = useAdminShell();
  const router = useRouter();
  const params = useSearchParams();
  const superadmin = shell.role === "superadmin";
  const departmentId = superadmin ? shell.departmentFilter : null;

  const requested = params.get("date");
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
  const [dialog, setDialog] = useState<{ ticket: Ticket | null; focus: "description" | "date" | "staff" } | null>(null);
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

  // Which day is today is the server's word (Kuwait), asked for once.
  useEffect(() => {
    if (date !== null) return;
    let cancelled = false;
    fetchTicketSummary(null, departmentId)
      .then((s) => {
        if (cancelled) return;
        setToday(s.kuwaitDate);
        setDate(s.kuwaitDate);
      })
      .catch((e) => {
        if (cancelled) return;
        setState("error");
        setError(message(e));
      });
    return () => {
      cancelled = true;
    };
  }, [date, departmentId]);

  // The chosen day stays in the address, so a reload or a shared link keeps it.
  useEffect(() => {
    if (date && requested !== date) router.replace(`${basePath}?date=${date}`, { scroll: false });
  }, [date, requested, basePath, router]);

  const loadDay = useCallback(async () => {
    if (!date) return;
    try {
      const [people, counts] = await Promise.all([fetchCheckins(date, departmentId), fetchTicketSummary(date, departmentId)]);
      setStaff(people.staff);
      setStaffState("ready");
      setSummary(counts);
      setToday(counts.kuwaitDate);
    } catch (e) {
      setStaffState("error");
      setStaffError(message(e));
    }
  }, [date, departmentId]);

  const loadTickets = useCallback(async () => {
    if (!date) return;
    setState("loading");
    setError(null);
    try {
      const list = await fetchTickets({
        date,
        departmentId,
        staffId: staffFilter === "all" ? null : staffFilter,
        status: status === "all" ? undefined : status,
        search: term || undefined,
      });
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
      setNotice(`Task #${cancelling.ticket.seq} cancelled.`);
      setCancelling(null);
      refresh();
    } catch (e) {
      setCancelling({ ...cancelling, busy: false, error: message(e) });
    }
  };

  const day = date ?? today;
  const showDepartment = superadmin && departmentId == null;
  const staffNames = new Map(staff.map((s) => [s.userId, s.name] as const));

  if (redirect) return null;

  return (
    <div className={superadmin ? "min-h-screen bg-[#F4F5FB]" : "min-h-screen bg-[#F3F2FC]"}>
      <Sidebar />
      <div className="mx-auto max-w-[1560px] px-[16px] pb-[32px] pt-[22px] md:px-[34px]">
        <TasksHeader
          superadmin={superadmin}
          title="Daily Tasks"
          subtitle="Assign each staff member's day. A task can be changed until the staff member starts it from their phone; times are Kuwait time."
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
                icon={<Plus className="h-[18px] w-[18px]" strokeWidth={2.4} />}
                onClick={() => setDialog({ ticket: null, focus: "description" })}
                data-testid="tasks-new"
                disabled={!date}
              >
                New task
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
                {summary.needsAttention} task{summary.needsAttention === 1 ? " needs" : "s need"} attention:
              </span>{" "}
              {summary.delayed} delayed, {summary.overdue} overdue.{" "}
              <button
                type="button"
                className="underline underline-offset-2"
                onClick={() => setStatus("open")}
              >
                Show the open tasks
              </button>
            </Notice>
          </div>
        )}

        <div className="mt-[18px]">
          <Card
            icon={<ClipboardList className="h-[24px] w-[24px]" strokeWidth={2.1} />}
            title={date ? `Tasks for ${dayLabel(date)}` : "Tasks"}
            subtitle={`${tickets.length} task${tickets.length === 1 ? "" : "s"} · ${day ? dayLabelLong(day) : ""}`}
            action={
              <Btn
                size="md"
                variant="secondary"
                icon={<RefreshCw className="h-[16px] w-[16px]" strokeWidth={2.2} />}
                onClick={refresh}
                data-testid="tasks-refresh"
              >
                Refresh
              </Btn>
            }
          >
            <div className="flex flex-col gap-[12px] md:flex-row md:items-center">
              <div className="relative h-[48px] w-full md:max-w-[420px]">
                <Search className="pointer-events-none absolute left-[16px] top-1/2 h-[20px] w-[20px] -translate-y-1/2 text-charcoal/45" strokeWidth={2.2} />
                <input
                  type="search"
                  aria-label="Search by task number or description"
                  data-testid="tasks-search"
                  placeholder="Search by task number or description"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className={`${inputClass} pl-[46px] font-semibold [&::-webkit-search-cancel-button]:hidden`}
                />
              </div>
              <div className="flex flex-wrap items-center gap-[10px]">
                {/* Each select sits in a box of its own width: the select itself fills the box. */}
                <div className="w-full md:w-[240px]">
                  <select
                    aria-label="Filter by staff member"
                    data-testid="tasks-staff-filter"
                    value={staffFilter === "all" ? "all" : String(staffFilter)}
                    onChange={(e) => setStaffFilter(e.target.value === "all" ? "all" : Number(e.target.value))}
                    className={`${selectClass} h-[42px] text-[14px] font-semibold`}
                  >
                    <option value="all">All staff</option>
                    {staff.map((s) => (
                      <option key={s.userId} value={String(s.userId)}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="w-full md:w-[200px]">
                  <select
                    aria-label="Filter by status"
                    data-testid="tasks-status-filter"
                    value={status}
                    onChange={(e) => setStatus(e.target.value)}
                    className={`${selectClass} h-[42px] text-[14px] font-semibold`}
                  >
                    <option value="all">All statuses</option>
                    <option value="open">Open tasks</option>
                    {TICKET_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {STATUS_LABEL[s]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {!date ? (
              <Spinner label="Loading…" />
            ) : state === "loading" ? (
              <div className="mt-[18px]">
                <Spinner label="Loading the tasks…" />
              </div>
            ) : state === "error" ? (
              <div className="mt-[18px] flex flex-col items-center gap-[12px] py-8" data-testid="tasks-error">
                <Notice tone="error">{error ?? "Could not load the tasks."}</Notice>
                <Btn size="md" variant="secondary" onClick={refresh}>
                  Retry
                </Btn>
              </div>
            ) : tickets.length === 0 ? (
              <p className="mt-[18px] py-10 text-center text-[15px] text-charcoal/55" data-testid="tasks-empty">
                No tasks for this day{search || status !== "all" || staffFilter !== "all" ? " with these filters" : ""}.{" "}
                {status === "all" && !search && staffFilter === "all" && "Assign the first one with New task."}
              </p>
            ) : (
              <ol className="mt-[18px] overflow-hidden rounded-[14px] border border-[#EEF0F6]" data-testid="tasks-list">
                {tickets.map((t) => {
                  const expected = minutesBetween(t.scheduledStart, t.scheduledEnd);
                  const actual = t.task?.endTime ? minutesBetween(t.task.startTime, t.task.endTime) : null;
                  const changed = t.scheduledStart !== t.originalScheduledStart || t.scheduledEnd !== t.originalScheduledEnd;
                  const editable = isEditable(t);
                  return (
                    <li
                      key={t.id}
                      data-testid={`task-row-${t.id}`}
                      data-status={t.status}
                      className="border-t border-[#EEF0F6] bg-white px-[18px] py-[16px] first:border-t-0"
                    >
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-[8px]">
                          <span className="text-[17px] font-bold text-charcoal">Task #{t.seq}</span>
                          <Badge tone={TONE[t.status]}>{STATUS_LABEL[t.status]}</Badge>
                          <span className="inline-flex items-center gap-[6px] text-[14px] font-semibold text-charcoal/70">
                            <UserRound className="h-[15px] w-[15px]" strokeWidth={2.2} />
                            {t.staffName || staffNames.get(t.staffId) || "Staff member"}
                          </span>
                          {changed && t.status !== "cancelled" && (
                            <span className="inline-flex items-center gap-[6px] text-[12px] font-semibold text-charcoal/45">
                              <CalendarClock className="h-[14px] w-[14px]" strokeWidth={2.2} />
                              originally {rangeLabel(t.originalScheduledStart, t.originalScheduledEnd)}
                            </span>
                          )}
                          {t.cancellationReason && (
                            <span className="text-[13px] text-charcoal/55">Reason: {t.cancellationReason}</span>
                          )}
                        </p>
                        <p className="mt-[4px] break-words text-[15px] leading-relaxed text-charcoal">{t.description}</p>
                        <dl className="mt-[10px] grid grid-cols-2 gap-x-[18px] gap-y-[8px] text-[14px] md:grid-cols-3 xl:grid-cols-6">
                          <Fact label="Date">{dayLabel(t.scheduledDate)}</Fact>
                          <Fact label="Scheduled">{rangeLabel(t.scheduledStart, t.scheduledEnd)}</Fact>
                          <Fact label="Expected duration">{durationLabel(expected)}</Fact>
                          <Fact label="Actual start">{t.task ? kuwaitClock(t.task.startTime) : "—"}</Fact>
                          <Fact label="Actual end">
                            {t.task?.endTime ? kuwaitClock(t.task.endTime) : t.status === "in_progress" ? "Running" : "—"}
                          </Fact>
                          <Fact label="Actual duration">{elapsedLabel(actual)}</Fact>
                        </dl>
                      </div>
                      <div className="mt-[14px] flex flex-wrap items-center gap-[8px] border-t border-[#F1F2F6] pt-[12px]">
                        {editable && (
                          <>
                            <Btn size="md" variant="secondary" icon={<Pencil className="h-[15px] w-[15px]" strokeWidth={2.2} />} onClick={() => setDialog({ ticket: t, focus: "description" })} data-testid={`task-edit-${t.id}`}>
                              Edit
                            </Btn>
                            <Btn size="md" variant="secondary" icon={<CalendarClock className="h-[15px] w-[15px]" strokeWidth={2.2} />} onClick={() => setDialog({ ticket: t, focus: "date" })} data-testid={`task-reschedule-${t.id}`}>
                              Reschedule
                            </Btn>
                            <Btn size="md" variant="secondary" icon={<UserRound className="h-[15px] w-[15px]" strokeWidth={2.2} />} onClick={() => setDialog({ ticket: t, focus: "staff" })} data-testid={`task-reassign-${t.id}`}>
                              Reassign
                            </Btn>
                          </>
                        )}
                        <Btn size="md" variant="secondary" icon={<History className="h-[15px] w-[15px]" strokeWidth={2.2} />} onClick={() => setHistory(t)} data-testid={`task-history-${t.id}`}>
                          History
                        </Btn>
                        {isCancellable(t) && (
                          <Btn
                            size="md"
                            variant="dangerOutline"
                            className="sm:ml-auto"
                            icon={<Ban className="h-[15px] w-[15px]" strokeWidth={2.2} />}
                            onClick={() => setCancelling({ ticket: t, reason: "", busy: false, error: null })}
                            data-testid={`task-cancel-${t.id}`}
                          >
                            Cancel task
                          </Btn>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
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
          label={`Cancel task #${cancelling.ticket.seq}`}
          onClose={() => setCancelling(null)}
          busy={cancelling.busy}
        >
          <ModalHeader title={`Cancel task #${cancelling.ticket.seq}?`} onClose={() => setCancelling(null)} busy={cancelling.busy} />
          <p className="mt-[6px] text-[15px] leading-relaxed text-charcoal/75">
            {cancelling.ticket.description} · {cancelling.ticket.staffName}. Its time is released and it keeps its
            number and history. A cancelled task cannot be brought back.
          </p>
          <label className="mt-[16px] block text-[15px] font-bold text-charcoal" htmlFor="cancel-reason">
            Reason <span className="text-[13px] font-semibold text-charcoal/50">optional</span>
          </label>
          <textarea
            id="cancel-reason"
            data-testid="cancel-reason"
            rows={2}
            maxLength={500}
            value={cancelling.reason}
            onChange={(e) => setCancelling({ ...cancelling, reason: e.target.value })}
            className="mt-[6px] min-h-[76px] w-full resize-y rounded-[12px] border border-[#D8DCE8] bg-white px-[14px] py-[12px] text-[15px] text-charcoal focus:outline-none focus:ring-2 focus:ring-accent/40"
          />
          {cancelling.error && (
            <div className="mt-[12px]">
              <Notice tone="error">{cancelling.error}</Notice>
            </div>
          )}
          <div className="mt-[20px] flex justify-end gap-[10px]">
            <Btn variant="secondary" onClick={() => setCancelling(null)} disabled={cancelling.busy}>
              Keep task
            </Btn>
            <Btn variant="danger" busy={cancelling.busy} onClick={() => void confirmCancel()} data-testid="cancel-confirm">
              Cancel task
            </Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] font-bold uppercase tracking-[0.02em] text-charcoal/45">{label}</dt>
      <dd className="font-semibold text-charcoal">{children}</dd>
    </div>
  );
}
