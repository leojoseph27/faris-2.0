"use client";

import { CircleAlert } from "lucide-react";
import { Spinner } from "@/components/super/SuperUI";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import {
  clockLabel,
  dayLabel,
  durationLabel,
  hmToMinutes,
  kuwaitClock,
  kuwaitHm,
  minutesToHm,
  ordinal,
  STATUS_KEY,
  type StaffSchedule,
  type TicketConflict,
  type TicketStatus,
} from "@/lib/tickets";

/** The task being edited or drafted, as wall-clock times of one day. */
export interface Draft {
  date: string;
  /** HH:MM, Kuwait wall clock */
  start: string;
  /** HH:MM, Kuwait wall clock */
  end: string;
}

interface Row {
  key: string;
  start: number;
  end: number;
  title: string;
  status: TicketStatus | "draft";
  conflict: boolean;
}

const DAY_MINUTES = 24 * 60;
const pct = (minutes: number) => `${(Math.min(Math.max(minutes, 0), DAY_MINUTES) / DAY_MINUTES) * 100}%`;
const width = (from: number, to: number) => `${(Math.min(Math.max(to, from), DAY_MINUTES) / DAY_MINUTES) * 100 - (Math.min(Math.max(from, 0), DAY_MINUTES) / DAY_MINUTES) * 100}%`;

/**
 * One member's day behind the assignment dialog: a 24-hour line with every
 * task on it, the list in schedule order with the free time between tasks,
 * and what the draft means for the day — which number it takes, whether it
 * is the first task, what comes after it. A task the server refused because
 * of is marked as the conflicting one.
 */
export default function ScheduleTimeline({
  schedule,
  state,
  draft,
  conflict,
  excludeId,
}: {
  schedule: StaffSchedule | null;
  state: "idle" | "loading" | "error" | "ready";
  draft: Draft | null;
  conflict: TicketConflict | null;
  /** The ticket being edited: it is not one of "the other tasks". */
  excludeId?: number | null;
}) {
  const { t } = useAdminI18n();
  if (state === "idle") {
    return <p className="text-[14px] text-charcoal/55">{t("tasks.chooseStaffAndDay")}</p>;
  }
  if (state === "loading") {
    return <Spinner label={t("common.loadingDay")} />;
  }
  if (state === "error" || !schedule) {
    return <p className="text-[14px] font-semibold text-[#B42318]">{t("tasks.scheduleCouldNotLoad")}</p>;
  }

  const others = schedule.tickets.filter((t) => t.status !== "cancelled" && t.id !== excludeId);
  const draftHere = draft && draft.date === schedule.date ? draft : null;
  const rows: Row[] = schedule.tickets
    .filter((t) => t.id !== excludeId)
    .map((tk) => ({
      key: String(tk.id),
      start: hmToMinutes(kuwaitHm(tk.scheduledStart)),
      end: hmToMinutes(kuwaitHm(tk.scheduledEnd)),
      title: t("tasks.taskNumberLabel", { seq: tk.seq }),
      status: tk.status,
      conflict: conflict?.id === tk.id,
    }));
  const draftRow: Row | null =
    draftHere && Number.isFinite(hmToMinutes(draftHere.start))
      ? {
          key: "draft",
          start: hmToMinutes(draftHere.start),
          end: Math.max(hmToMinutes(draftHere.end), hmToMinutes(draftHere.start)),
          title: excludeId ? t("tasks.thisTask") : t("tasks.newTask"),
          status: "draft",
          conflict: false,
        }
      : null;
  const sorted = [...rows, ...(draftRow ? [draftRow] : [])].sort((a, b) => a.start - b.start);

  // What the draft means for the day.
  const first = others.length === 0;
  const hint = draftRow
    ? first
      ? t("tasks.thisIsFirstTask")
      : t("tasks.nthTaskOfDay", { ordinal: ordinal(schedule.nextSeq) })
    : others.length === 0
      ? t("tasks.noTasksOnThisDay")
      : t("tasks.tasksOnThisDay", { count: others.length });
  const draftEnd = draftRow ? draftRow.end : -1;
  const next = others.find((t) => hmToMinutes(kuwaitHm(t.scheduledStart)) >= draftEnd);
  const after = draftRow
    ? next
      ? t("tasks.nextTaskAt", { seq: next.seq, time: kuwaitClock(next.scheduledStart) })
      : t("tasks.noUpcomingTask")
    : "";

  const tone = (row: Row) =>
    row.status === "draft"
      ? "bg-accent text-white"
      : row.conflict
        ? "bg-[#E5231B] text-white"
        : row.status === "cancelled"
          ? "bg-[#D8DCE8] text-charcoal/60"
          : row.status === "completed"
            ? "bg-[#15803D] text-white"
            : "bg-[#5B3FD1] text-white";

  return (
    <div data-testid="schedule-timeline" className="rounded-[14px] border border-[var(--g-hairline)] p-[14px]">
      <p className="text-[15px] font-bold text-charcoal" data-testid="schedule-hint">
        {schedule.staff.name} — {dayLabel(schedule.date)}
      </p>
      {draftRow && (
        <p className="mt-[2px] text-[14px] font-semibold text-charcoal/75" data-testid="schedule-draft-hint">
          {hint} {after}
        </p>
      )}

      {/* 24-hour line */}
      <div className="relative mt-[12px] h-[44px]" aria-hidden="true">
        <div className="absolute inset-x-0 top-[14px] h-[16px] rounded-full bg-[#EEF0F6]" />
        {[6, 12, 18].map((h) => (
          <span
            key={h}
            className="absolute top-[32px] -translate-x-1/2 text-[11px] rtl:translate-x-1/2 font-semibold text-charcoal/40"
            style={{ insetInlineStart: pct(h * 60) }}
          >
            {h === 12 ? t("tasks.twelvePM") : h < 12 ? t("tasks.amSuffix", { hour: h }) : t("tasks.pmSuffix", { hour: h - 12 })}
          </span>
        ))}
        {sorted.map((row) => (
          <span
            key={row.key}
            data-testid={row.key === "draft" ? "timeline-draft" : undefined}
            title={`${row.title} ${minutesText(row)}`}
            className={`absolute top-[14px] h-[16px] min-w-[6px] rounded-full ${tone(row)} ${row.status === "cancelled" ? "opacity-70" : ""}`}
            style={{ insetInlineStart: pct(row.start), width: width(row.start, row.end) }}
          />
        ))}
      </div>

      {/* The day in order, with the time between tasks */}
      <ol className="mt-[10px] flex flex-col gap-[6px]">
        {sorted.length === 0 && <li className="text-[14px] text-charcoal/55">{t("tasks.noTaskOnThisDay")}</li>}
        {sorted.map((row, i) => {
          const previous = sorted[i - 1];
          const gap = previous && previous.status !== "cancelled" ? row.start - previous.end : null;
          return (
            <li key={row.key} className="flex flex-col gap-[2px]">
              {gap != null && (
                <p className="ps-[12px] text-[12px] font-semibold text-charcoal/45" data-testid="timeline-gap">
                  {gap > 0 ? t("tasks.freeGap", { duration: durationLabel(gap) }) : gap === 0 ? t("tasks.backToBack") : t("tasks.overlapping")}
                </p>
              )}
              <div
                data-testid={row.key === "draft" ? "timeline-draft-row" : `timeline-task-${row.key}`}
                className={`flex flex-wrap items-center justify-between gap-[8px] rounded-[10px] px-[12px] py-[8px] ${
                  row.status === "draft" ? "bg-accent-soft" : row.conflict ? "bg-[#FDEEEE]" : "bg-white"
                }`}
              >
                <span className={`text-[14px] font-bold ${row.status === "draft" ? "text-accent" : row.status === "cancelled" ? "text-charcoal/45 line-through" : "text-charcoal"}`}>
                  {row.title}
                  {row.key !== "draft" && schedule.tickets.find((t) => String(t.id) === row.key)?.description && (
                    <span className="font-normal text-charcoal/65">
                      {" "}
                      · {schedule.tickets.find((t) => String(t.id) === row.key)?.description}
                    </span>
                  )}
                </span>
                <span className="flex flex-wrap items-center gap-[8px] text-[13px] font-semibold text-charcoal/70">
                  {row.conflict && (
                    <span className="inline-flex items-center gap-[4px] text-[#C21C12]">
                      <CircleAlert className="h-[14px] w-[14px]" strokeWidth={2.2} /> {t("tasks.overlapsThisTime")}
                    </span>
                  )}
                  {row.status !== "draft" && row.status !== "cancelled" && (
                    <span className="rounded-full bg-[#EEF0F6] px-[9px] py-[3px] text-[12px]">{t(STATUS_KEY[row.status])}</span>
                  )}
                  <span>{minutesText(row)}</span>
                </span>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** "09:00 AM – 10:30 AM · 1h 30m" — the same 12-hour clock as the rest of the page. */
function minutesText(row: Row) {
  const clock = (minutes: number) => clockLabel(minutesToHm(minutes));
  return `${clock(row.start)} – ${clock(row.end)} · ${durationLabel(row.end - row.start)}`;
}
