"use client";

import { useEffect, useState } from "react";
import { Modal, ModalHeader, Notice, Spinner } from "@/components/super/SuperUI";
import {
  STATUS_LABEL,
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

const EVENT_LABEL: Record<string, string> = {
  created: "Created",
  rescheduled: "Rescheduled",
  reassigned: "Reassigned",
  edited_time: "Time edited",
  edited_description: "Description edited",
  started: "Started",
  completed: "Completed",
  cancelled: "Cancelled",
};

const text = (value: unknown): string => (value == null ? "" : String(value));

function when(r: Record<string, unknown>): string {
  if (!r.scheduledStart || !r.scheduledEnd) return "";
  const day = text(r.scheduledDate) || kuwaitDay(text(r.scheduledStart));
  return `${dayLabel(day)}, ${rangeLabel(text(r.scheduledStart), text(r.scheduledEnd))}`;
}

/** The sentence that says what the event changed. */
export function describeEvent(e: TicketEvent): string {
  const prev = e.previous ?? {};
  const next = e.next ?? {};
  switch (e.eventType) {
    case "created":
      return [next.staffName ? `For ${text(next.staffName)}` : "", when(next)].filter(Boolean).join(" · ");
    case "rescheduled": {
      // Another day: the day and, since numbers belong to a day, the number.
      const number = prev.seq !== next.seq ? `Task #${text(prev.seq)} → #${text(next.seq)}` : "";
      return [`${dayLabel(text(prev.scheduledDate))} → ${dayLabel(text(next.scheduledDate))}`, number].filter(Boolean).join(" · ");
    }
    case "edited_time":
      return `${rangeLabel(text(prev.scheduledStart), text(prev.scheduledEnd))} → ${rangeLabel(text(next.scheduledStart), text(next.scheduledEnd))}`;
    case "reassigned": {
      const who = `${text(prev.staffName)} → ${text(next.staffName)}`;
      const day = prev.scheduledDate !== next.scheduledDate ? `${dayLabel(text(prev.scheduledDate))} → ${dayLabel(text(next.scheduledDate))}` : "";
      const number = prev.seq !== next.seq ? `task #${text(prev.seq)} → #${text(next.seq)}` : "";
      return [who, day, number].filter(Boolean).join(" · ");
    }
    case "edited_description":
      return `“${text(prev.description)}” → “${text(next.description)}”`;
    case "started": {
      const number = next.taskNumber ? `task ${text(next.taskNumber)}` : "";
      return number ? `From the staff app · ${number}` : "From the staff app";
    }
    case "completed":
      return next.endedByAdminId ? "Ended by a Superadmin" : "Ended by the staff member";
    case "cancelled":
      return next.reason ? `Reason: ${text(next.reason)}` : "No reason given";
    default:
      return "";
  }
}

function who(e: TicketEvent): string {
  if (e.actorName) return e.actorName;
  if (e.actorRole === "superadmin") return "a Superadmin";
  if (e.actorRole === "admin") return "an Admin";
  return "staff";
}

export default function TicketHistory({
  ticket,
  onClose,
}: {
  ticket: Ticket;
  onClose: () => void;
}) {
  const [history, setHistory] = useState<TicketEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchTicket(ticket.id)
      .then((res) => {
        if (!cancelled) setHistory(res.history);
      })
      .catch(() => {
        if (!cancelled) setError("The history could not be loaded.");
      });
    return () => {
      cancelled = true;
    };
  }, [ticket.id]);

  return (
    <Modal label={`History of task #${ticket.seq}`} onClose={onClose} wide>
      <ModalHeader title={`History · Task #${ticket.seq}`} onClose={onClose} />
      <p className="mt-[4px] text-[14px] leading-relaxed text-charcoal/60">
        {ticket.description} · {ticket.staffName} · {STATUS_LABEL[ticket.status]}
      </p>

      {error ? (
        <div className="mt-[16px]">
          <Notice tone="error">{error}</Notice>
        </div>
      ) : history === null ? (
        <Spinner label="Loading the history…" />
      ) : history.length === 0 ? (
        <p className="py-10 text-center text-[15px] text-charcoal/55">Nothing has been recorded for this task.</p>
      ) : (
        <ol className="mt-[16px] flex flex-col" data-testid="ticket-history">
          {history.map((e, i) => (
            <li key={e.id} className="relative flex gap-[16px] pb-[18px] last:pb-0" data-testid="history-event" data-event-type={e.eventType}>
              {/* the line joins the events */}
              <span aria-hidden="true" className="absolute bottom-0 left-[7px] top-[18px] border-l-2 border-[#E4E6F0] last:hidden" />
              <span
                aria-hidden="true"
                className={`relative mt-[5px] h-[16px] w-[16px] shrink-0 rounded-full border-[3px] border-white ${
                  i === 0 ? "bg-accent" : "bg-[#C9CDDA]"
                } ${i < history.length - 1 ? "shadow-[0_0_0_2px_#E4E6F0]" : ""}`}
              />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-[8px] text-[15px] font-bold text-charcoal">
                  {EVENT_LABEL[e.eventType] ?? e.eventType}
                  <span className="text-[13px] font-semibold text-charcoal/50">by {who(e)}</span>
                </p>
                {describeEvent(e) && (
                  <p className="mt-[2px] break-words text-[14px] leading-relaxed text-charcoal/75">{describeEvent(e)}</p>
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
          className="h-[42px] rounded-[12px] border border-[#D8DCE8] bg-white px-[16px] text-[14px] font-bold text-charcoal transition hover:bg-[#F7F8FC]"
        >
          Close
        </button>
      </div>
    </Modal>
  );
}
