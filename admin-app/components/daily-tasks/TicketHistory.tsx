"use client";

import { useEffect, useState } from "react";
import { Modal, ModalHeader, Notice, Spinner } from "@/components/super/SuperUI";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import type { AdminT } from "@/lib/i18n";
import {
  STATUS_KEY,
  dayLabel,
  fetchTicket,
  kuwaitClock,
  kuwaitDay,
  rangeLabel,
  type Ticket,
  type TicketEvent,
} from "@/lib/tickets";

/**
 * Everything that happened to one task, oldest first, in words: who created,
 * moved, reassigned, started, completed or cancelled it, and what each
 * change replaced. The history is the server's own record; nothing is
 * reconstructed here.
 */

const EVENT_KEY: Record<string, string> = {
  created: "ticketHistory.eventCreated",
  rescheduled: "ticketHistory.eventRescheduled",
  reassigned: "ticketHistory.eventReassigned",
  edited_time: "ticketHistory.eventTimeEdited",
  edited_description: "ticketHistory.eventDescriptionEdited",
  started: "ticketHistory.eventStarted",
  completed: "ticketHistory.eventCompleted",
  cancelled: "ticketHistory.eventCancelled",
  delayed: "ticketHistory.eventDelayed",
  overdue: "ticketHistory.eventOverdue",
};

const text = (value: unknown): string => (value == null ? "" : String(value));

function when(r: Record<string, unknown>): string {
  if (!r.scheduledStart || !r.scheduledEnd) return "";
  const day = text(r.scheduledDate) || kuwaitDay(text(r.scheduledStart));
  return `${dayLabel(day)}, ${rangeLabel(text(r.scheduledStart), text(r.scheduledEnd))}`;
}

/** The sentence that says what the event changed. */
export function describeEvent(e: TicketEvent, t: AdminT): string {
  const prev = e.previous ?? {};
  const next = e.next ?? {};
  switch (e.eventType) {
    case "created":
      return [next.staffName ? t("ticketHistory.reassignedTo", { name: text(next.staffName) }) : "", when(next)].filter(Boolean).join(" · ");
    case "rescheduled": {
      // Another day: the day and, since numbers belong to a day, the number.
      const number = prev.seq !== next.seq ? t("ticketHistory.rescheduledSeq", { from: text(prev.seq), to: text(next.seq) }) : "";
      return [t("ticketHistory.rescheduledDate", { from: dayLabel(text(prev.scheduledDate)), to: dayLabel(text(next.scheduledDate)) }), number].filter(Boolean).join(" · ");
    }
    case "edited_time":
      return t("ticketHistory.rescheduledDate", {
        from: rangeLabel(text(prev.scheduledStart), text(prev.scheduledEnd)),
        to: rangeLabel(text(next.scheduledStart), text(next.scheduledEnd)),
      });
    case "reassigned": {
      const who = t("ticketHistory.rescheduledDate", { from: text(prev.staffName), to: text(next.staffName) });
      const day = prev.scheduledDate !== next.scheduledDate ? t("ticketHistory.rescheduledDate", { from: dayLabel(text(prev.scheduledDate)), to: dayLabel(text(next.scheduledDate)) }) : "";
      const number = prev.seq !== next.seq ? t("ticketHistory.rescheduledSeq", { from: text(prev.seq), to: text(next.seq) }) : "";
      return [who, day, number].filter(Boolean).join(" · ");
    }
    case "edited_description": {
      // Issue and details: one clause per field that changed. An event written
      // before the details existed only carries the description (the Issue).
      const FIELDS: Array<[string, string]> = [
        ["description", "tasks.issueLabel"],
        ["area", "tasks.areaLabel"],
        ["street", "tasks.streetLabel"],
        ["building", "tasks.buildingLabel"],
        ["floor", "tasks.floorLabel"],
        ["apartment", "tasks.apartmentLabel"],
        ["callerName", "tasks.callerNameLabel"],
        ["callerPhone", "tasks.callerPhoneLabel"],
      ];
      return FIELDS.filter(([k]) => text(prev[k]) !== text(next[k]))
        .map(
          ([k, label]) =>
            `${t(label)}: ${t("ticketHistory.rescheduledDate", {
              from: text(prev[k]) ? `“${text(prev[k])}”` : "—",
              to: text(next[k]) ? `“${text(next[k])}”` : "—",
            })}`,
        )
        .join(" · ");
    }
    case "started": {
      const number = next.taskNumber ? text(next.taskNumber) : "";
      return number ? t("ticketHistory.fromStaffAppNumber", { number }) : t("ticketHistory.fromStaffApp");
    }
    case "completed":
      return next.endedByAdminId ? t("ticketHistory.endedBySuperadmin") : t("ticketHistory.endedByStaffMember");
    case "cancelled":
      return next.reason ? t("ticketHistory.reasonLabel", { reason: text(next.reason) }) : t("ticketHistory.noReasonGiven");
    default:
      return "";
  }
}

function who(e: TicketEvent, t: AdminT): string {
  if (e.actorName) return e.actorName;
  if (e.actorRole === "superadmin") return t("ticketHistory.aSuperadmin");
  if (e.actorRole === "admin") return t("ticketHistory.anAdmin");
  // Delayed/overdue are marked automatically by the server's clock.
  if (e.actorRole === "system" || e.eventType === "delayed" || e.eventType === "overdue") return t("ticketHistory.theSystem");
  return t("ticketHistory.aStaffMember");
}

export default function TicketHistory({
  ticket,
  onClose,
}: {
  ticket: Ticket;
  onClose: () => void;
}) {
  const { t } = useAdminI18n();
  const [history, setHistory] = useState<TicketEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchTicket(ticket.id)
      .then((res) => {
        if (!cancelled) setHistory(res.history);
      })
      .catch(() => {
        if (!cancelled) setError(t("ticketHistory.historyCouldNotLoad"));
      });
    return () => {
      cancelled = true;
    };
  }, [ticket.id, t]);

  return (
    <Modal label={t("ticketHistory.historyOfTask", { seq: ticket.seq })} onClose={onClose} wide>
      <ModalHeader title={t("ticketHistory.historyTaskN", { seq: ticket.seq })} onClose={onClose} />
      <p className="mt-[4px] text-[14px] leading-relaxed text-charcoal/60">
        {ticket.description} · {ticket.staffName} · {t(STATUS_KEY[ticket.status])}
      </p>

      {error ? (
        <div className="mt-[16px]">
          <Notice tone="error">{error}</Notice>
        </div>
      ) : history === null ? (
        <Spinner label={t("common.loadingHistory")} />
      ) : history.length === 0 ? (
        <p className="py-10 text-center text-[15px] text-charcoal/55">{t("ticketHistory.nothingRecorded")}</p>
      ) : (
        <ol className="mt-[16px] flex flex-col" data-testid="ticket-history">
          {history.map((e, i) => (
            <li key={e.id} className="relative flex gap-[16px] pb-[18px] last:pb-0" data-testid="history-event" data-event-type={e.eventType}>
              {/* the line joins the events */}
              <span aria-hidden="true" className="absolute bottom-0 start-[7px] top-[18px] border-s-2 border-[var(--g-line)] last:hidden" />
              <span
                aria-hidden="true"
                className={`relative mt-[5px] h-[16px] w-[16px] shrink-0 rounded-full border-[3px] border-white ${
                  i === 0 ? "bg-accent" : "bg-[#C9CDDA]"
                } ${i < history.length - 1 ? "shadow-[0_0_0_2px_#E4E6F0]" : ""}`}
              />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-[8px] text-[15px] font-bold text-charcoal">
                  {EVENT_KEY[e.eventType] ? t(EVENT_KEY[e.eventType]) : e.eventType}
                  <span className="text-[13px] font-semibold text-charcoal/50">{t("common.byWho", { who: who(e, t) })}</span>
                </p>
                {describeEvent(e, t) && (
                  <p className="mt-[2px] break-words text-[14px] leading-relaxed text-charcoal/75">{describeEvent(e, t)}</p>
                )}
                <p className="mt-[2px] text-[13px] text-charcoal/50">
                  {dayLabel(kuwaitDay(e.createdAt))}, {kuwaitClock(e.createdAt)}
                </p>
              </div>
            </li>
          ))}
        </ol>
      )}

      <div className="mt-[20px] flex justify-end">
        <button
          type="button"
          onClick={onClose}
          className="btn btn-md btn-secondary"
        >
          {t("common.close")}
        </button>
      </div>
    </Modal>
  );
}
