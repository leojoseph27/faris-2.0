"use client";

import { CalendarClock, Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { useI18n } from "./I18nProvider";
import FitText from "./FitText";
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
  description: string;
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
export function ticketClock(iso: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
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
  notificationsBell,
}: {
  data: StaffScreenData;
  /** The ticket the member tapped (highlighted until Start is confirmed). */
  selectedTicketId: number | null;
  refreshing: boolean;
  onSelect: (ticket: StaffTicket) => void;
  /** Notification bell + unread badge, pinned to the header's corner. */
  notificationsBell?: ReactNode;
}) {
  const { t } = useI18n();

  const open = data.tickets.filter((k) => k.status !== "completed" && k.status !== "cancelled");
  const done = data.tickets.filter((k) => k.status === "completed");

  return (
    <div data-testid="task-list" className="animate-rise-in w-full px-5 pt-[46px]">
      <div className="relative text-center">
        {notificationsBell}
        <p className="anywhere text-[22px] font-bold leading-tight tracking-[-0.01em] text-charcoal">
          {t(greetingKeyFor(data.greeting))},
        </p>
        <h1 className="anywhere mt-[2px] break-words text-[36px] font-bold leading-tight tracking-[-0.02em] text-charcoal">
          {data.user.name}
        </h1>
        <p className="mt-[4px] flex items-center justify-center gap-[6px] text-[13px] font-semibold text-charcoal/55">
          <CalendarClock className="h-[14px] w-[14px]" />
          {t("myTasks")}
          {refreshing && <Loader2 className="h-[13px] w-[13px] animate-spin text-charcoal/40" />}
        </p>
      </div>

      {data.tickets.length === 0 ? (
        <p
          role="status"
          className="animate-fade-in mx-auto mt-[34px] max-w-[86vw] rounded-[18px] border border-[#E4E6F0] bg-white px-[16px] py-[14px] text-center text-[15px] font-semibold leading-snug text-charcoal/65"
        >
          {t("noTasksToday")}
        </p>
      ) : (
        <ul className="mt-[16px] flex flex-col gap-[10px]">
          {[...open, ...done].map((k) => {
            const selected = k.id === selectedTicketId;
            const startable = k.status === "scheduled" || k.status === "delayed" || k.status === "overdue";
            const key = STATUS_KEY[k.status] ?? "statusScheduled";
            return (
              <li key={k.id}>
                <button
                  type="button"
                  data-testid={`ticket-${k.id}`}
                  onClick={() => startable && onSelect(k)}
                  aria-pressed={selected}
                  className={`w-full rounded-[20px] border-2 bg-white px-[16px] py-[13px] text-start shadow-[0_8px_22px_rgba(30,41,82,0.08)] transition active:scale-[0.99] ${
                    selected
                      ? "border-[#029220] ring-2 ring-[#029220]/25"
                      : startable
                        ? "border-[#EDEFF6]"
                        : "border-[#EDEFF6] opacity-70"
                  }`}
                >
                  <div className="flex items-center justify-between gap-[8px]">
                    <FitText max={19} min={13} nowrap className="font-bold tracking-[-0.01em] text-charcoal">
                      {`${t("taskLabel")} #${k.seq}`}
                    </FitText>
                    <span
                      className={`shrink-0 rounded-full px-[10px] py-[3px] text-[11px] font-bold ${
                        STATUS_STYLE[k.status] ?? STATUS_STYLE.scheduled
                      }`}
                    >
                      {t(key)}
                    </span>
                  </div>
                  <p dir="auto" className="mt-[5px] line-clamp-3 break-words text-[14px] font-medium leading-snug text-charcoal/75">
                    {k.description}
                  </p>
                  <p className="mt-[7px] flex items-center gap-[6px] text-[13px] font-semibold tabular-nums text-charcoal/60">
                    <svg viewBox="0 0 24 24" className="h-[14px] w-[14px]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <circle cx="12" cy="13" r="8" />
                      <path d="M12 9v4l2.5 2.5" />
                    </svg>
                    {ticketClock(k.scheduledStart)} – {ticketClock(k.scheduledEnd)}
                  </p>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {data.tickets.length > 0 && open.length > 0 && (
        <p className="mt-[14px] text-center text-[13px] font-semibold text-charcoal/50">
          {t("selectTaskHint")}
        </p>
      )}
    </div>
  );
}
