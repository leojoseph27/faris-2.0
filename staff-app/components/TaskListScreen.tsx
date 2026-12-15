"use client";

import { CalendarClock, FileCheck2, FileText, Loader2 } from "lucide-react";
import { Tooltip } from "./Tooltip";
import { useI18n } from "./I18nProvider";
import FitText from "./FitText";
import { TicketSummary } from "./TicketDetails";
import type { TKey } from "@/lib/i18n";

/**
 * Welcome screen after Check In (Part 9, Stage 2): the greeting by Kuwait
 * time, the verified member's name, and every ticket assigned to them for
 * the current Kuwait calendar date in schedule order. A card is selected
 * by tapping it; the existing green Start button then begins the second
 * face verification for exactly that ticket. Nothing here starts a task.
 *
 * The member and their tickets come from the server (GET /api/staff/session,
 * re-fetched by the parent every 30 s and on tab focus) — nothing is taken
 * from the browser.
 */

/** One ticket as /api/staff/session returns it (TicketView of lib/tickets). */
export interface StaffTicket {
  id: number;
  seq: number;
  /** The Issue. */
  description: string;
  area?: string | null;
  street?: string | null;
  building?: string | null;
  floor?: string | null;
  apartment?: string | null;
  callerName?: string | null;
  callerPhone?: string | null;
  scheduledDate: string;
  scheduledStart: string;
  scheduledEnd: string;
  status: string;
  revision: number;
  cancellationReason: string | null;
}

export interface StaffLastTask {
  id: number;
  status: "active" | "completed";
  taskNumber: string | null;
  startedAt: string;
  endedAt: string | null;
  endedByAdmin: boolean;
  ticketId: number | null;
}

export interface StaffScreenData {
  user: { id: number; name: string; departmentId: number | null };
  checkin: { id: number; checkedInAt: string; expiresAt: string };
  greeting: "morning" | "afternoon" | "evening" | "night";
  kuwaitDate: string;
  serverTime?: string;
  /** The member's running task, or the most recently started one, if any. */
  lastTask?: StaffLastTask | null;
  tickets: StaffTicket[];
}

export function greetingKeyFor(greeting: StaffScreenData["greeting"]): TKey {
  if (greeting === "morning") return "greetingMorning";
  if (greeting === "afternoon") return "greetingAfternoon";
  if (greeting === "evening") return "greetingEvening";
  return "greetingNight";
}

/** 12-hour clock (9:00 AM) for a ticket instant, in Kuwait. */
export function ticketClock(iso: string, lang?: string): string {
  // Arabic keeps Western digits (usual in Kuwait) with the Arabic ص / م marker.
  const parts = new Intl.DateTimeFormat(lang === "ar" ? "ar-KW-u-nu-latn" : "en-US", {
    timeZone: "Asia/Kuwait",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(new Date(iso));
  // h:mm AM/PM — colon between hour and minute, space before AM/PM,
  // "numeric" hour keeps it free of leading zeros, minutes stay 2-digit.
  const get = (type: string): string =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${get("hour")}:${get("minute")} ${get("dayPeriod")}`;
}

const STATUS_KEY: Record<string, TKey> = {
  scheduled: "statusScheduled",
  in_progress: "statusInProgress",
  delayed: "statusDelayed",
  overdue: "statusOverdue",
  cancelled: "statusCancelled",
  completed: "completed",
};

const STATUS_STYLE: Record<string, string> = {
  scheduled: "bg-[#E7F1FD] text-[#1263B4]",
  in_progress: "bg-[#E4F8EA] text-[#1A8F36]",
  delayed: "bg-[#FDF3DC] text-[#A96B0B]",
  overdue: "bg-[#FDEEEE] text-[#B42318]",
  cancelled: "bg-[#F0F1F5] text-charcoal/50 line-through",
  completed: "bg-[#E4F8EA] text-[#1A8F36]",
};

export { STATUS_KEY, STATUS_STYLE };

export default function TaskListScreen({
  data,
  selectedTicketId,
  refreshing,
  onSelect,
  inspections,
  onOpenInspection,
}: {
  data: StaffScreenData;
  /** The ticket the member tapped (highlighted until Start is confirmed). */
  selectedTicketId: number | null;
  refreshing: boolean;
  onSelect: (ticket: StaffTicket) => void;
  /** Which tasks already have an inspection form: a saved draft or a submitted report. */
  inspections?: Record<number, "draft" | "submitted">;
  /** Opens the Maintenance Inspection Form (or the submitted report) of a completed task. */
  onOpenInspection?: (ticket: StaffTicket) => void;
}) {
  const { t, lang, rtl } = useI18n();

  const open = data.tickets.filter((k) => k.status !== "completed" && k.status !== "cancelled");
  const done = data.tickets.filter((k) => k.status === "completed");

  return (
    <div data-testid="task-list" className="animate-rise-in w-full px-4 pt-[20px]">
      {/* Greeting section: sits below the utility bar with its own space.
          The greeting is smaller than the name; long names wrap (balanced),
          never truncate. */}
      <header className="px-2 text-center">
        <p className="anywhere text-[clamp(16px,4.6vw,19px)] font-semibold leading-snug text-charcoal/70">
          {t(greetingKeyFor(data.greeting))}{rtl ? "\u060C" : ","}
        </p>
        <h1 className="anywhere mt-[4px] break-words text-[clamp(22px,6.8vw,28px)] font-bold leading-[1.2] tracking-[-0.015em] text-charcoal [text-wrap:balance]">
          {data.user.name}
        </h1>
        <p className="mt-[10px] flex items-center justify-center gap-[6px] text-[14px] font-medium text-charcoal/60">
          <CalendarClock className="h-[16px] w-[16px]" strokeWidth={2} />
          {t("myTasks")}
          {refreshing && <Loader2 className="h-[14px] w-[14px] animate-spin text-charcoal/40" />}
        </p>
      </header>

      {data.tickets.length === 0 ? (
        <p
          role="status"
          className="animate-fade-in mx-auto mt-[24px] rounded-[18px] border border-[#E4E6F0] bg-white px-[16px] py-[16px] text-center text-[15px] font-medium leading-snug text-charcoal/70"
        >
          {t("noTasksToday")}
        </p>
      ) : (
        <ul className="mt-[24px] flex flex-col gap-[12px]">
          {[...open, ...done].map((k) => {
            const selected = k.id === selectedTicketId;
            const startable = k.status === "scheduled" || k.status === "delayed" || k.status === "overdue";
            const finished = k.status === "completed" || k.status === "cancelled";
            const key = STATUS_KEY[k.status] ?? "statusScheduled";
            return (
              <li key={k.id} className="relative">
                <button
                  type="button"
                  data-testid={`ticket-${k.id}`}
                  onClick={() => startable && onSelect(k)}
                  aria-pressed={selected}
                  className={`w-full rounded-[18px] border bg-white p-[16px] ${k.status === "completed" && onOpenInspection ? "pb-[40px]" : ""} text-start shadow-[0_1px_2px_rgba(30,41,82,0.05),0_8px_20px_-10px_rgba(30,41,82,0.14)] transition active:scale-[0.99] ${
                    selected
                      ? "border-[#029220] ring-2 ring-[#029220]/25"
                      : finished
                        ? "border-[#ECEEF5] bg-[#FAFAFD]"
                        : "border-[#E6E8F1]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-[12px]">
                    {/* FitText measures its parent: this wrapper excludes the
                        status badge, so a long title shrinks instead of
                        running into it. */}
                    <div className="min-w-0 flex-1">
                      <FitText max={19} min={13} nowrap className={`font-bold tracking-[-0.01em] ${finished ? "text-charcoal/70" : "text-charcoal"}`}>
                        {`${t("taskLabel")} \u2066#${k.seq}\u2069`}
                      </FitText>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-[10px] py-[4px] text-[12px] font-semibold leading-none ${
                        STATUS_STYLE[k.status] ?? STATUS_STYLE.scheduled
                      }`}
                    >
                      {t(key)}
                    </span>
                  </div>
                  <TicketSummary ticket={k} muted={finished} />
                  <p className="mt-[12px] flex items-center gap-[8px] text-[13px] font-medium tabular-nums text-charcoal/60">
                    <svg viewBox="0 0 24 24" className="h-[16px] w-[16px] shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <circle cx="12" cy="13" r="8" />
                      <path d="M12 9v4l2.5 2.5" />
                    </svg>
                    <bdi dir={rtl ? "rtl" : "ltr"}>
                      {ticketClock(k.scheduledStart, lang)} – {ticketClock(k.scheduledEnd, lang)}
                    </bdi>
                  </p>
                </button>
                {k.status === "completed" && onOpenInspection && (
                  <InspectionIcon
                    state={inspections?.[k.id]}
                    onClick={() => onOpenInspection(k)}
                    ticketId={k.id}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}

      {data.tickets.length > 0 && open.length > 0 && (
        <p
          className="mt-[20px] px-4 text-center text-[14px] font-medium leading-snug text-charcoal/65"
          style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        >
          {t("selectTaskHint")}
        </p>
      )}
    </div>
  );
}

/** The document icon beside a completed task: opens its inspection form, or the report once submitted. */
function InspectionIcon({
  state,
  onClick,
  ticketId,
}: {
  state?: "draft" | "submitted";
  onClick: () => void;
  ticketId: number;
}) {
  const { t } = useI18n();
  const submitted = state === "submitted";
  const label = submitted ? t("inspectionReport") : t("inspectionForm");
  return (
    <Tooltip label={label}>
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        data-testid={`inspection-doc-${ticketId}`}
        data-state={state ?? "none"}
        className={`absolute bottom-[8px] end-[10px] flex h-[48px] w-[48px] items-center justify-center rounded-full border transition active:scale-95 ${
          submitted
            ? "border-[#BFE3CC] bg-[#E4F8EA] text-[#1A8F36]"
            : "border-[#C9D1E3] bg-white text-[#1B305C] shadow-[0_1px_2px_rgba(30,41,82,0.08)]"
        }`}
      >
        {submitted ? <FileCheck2 className="h-[24px] w-[24px]" strokeWidth={2} /> : <FileText className="h-[24px] w-[24px]" strokeWidth={2} />}
        {state === "draft" && (
          <span aria-hidden="true" className="absolute end-[6px] top-[6px] h-[9px] w-[9px] rounded-full bg-[#E0A21B] ring-2 ring-white" />
        )}
      </button>
    </Tooltip>
  );
}
