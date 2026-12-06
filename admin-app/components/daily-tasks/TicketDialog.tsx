"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, type Department } from "@/lib/api";
import {
  STATUS_LABEL,
  TicketApiError,
  createTicket,
  dayLabel,
  fetchStaffSchedule,
  hmToMinutes,
  kuwaitHm,
  minutesBetween,
  minutesToHm,
  rangeLabel,
  updateTicket,
  type StaffCheckin,
  type StaffSchedule,
  type Ticket,
  type TicketChange,
  type TicketConflict,
  type TicketInput,
} from "@/lib/tickets";
import { Btn, Field, Modal, ModalHeader, Notice, selectClass } from "@/components/super/SuperUI";
import DatePicker from "./DatePicker";
import ScheduleTimeline, { type Draft } from "./ScheduleTimeline";
import StaffSelect from "./StaffSelect";
import TimePicker, { clockFromHm, clockToHm, type ClockValue } from "./TimePicker";

const DURATION_HOURS = Array.from({ length: 13 }, (_, i) => String(i));
const DURATION_MINUTES = ["00", "15", "30", "45"];

/**
 * Assigns a task, or changes one that has not started: its description, its
 * time (reschedule) or its staff member (reassign). A new member or a new
 * day gives the task the next number of that day; a time-only change keeps
 * it — the server decides, the history records it.
 *
 * Before anything is sent, the member's day is shown with the draft in it;
 * if the server still refuses the time, the task in the way is marked.
 */
export default function TicketDialog({
  ticket,
  date,
  today,
  staff,
  departments,
  focus = "description",
  onClose,
  onSaved,
}: {
  /** null: a new task. */
  ticket: Ticket | null;
  /** The day the list shows; a new task starts on it. */
  date: string;
  /** The current day in Kuwait, as the server reported it. */
  today: string;
  staff: StaffCheckin[];
  departments: Department[];
  /** Which field the dialog opens on: "date" for a reschedule, "staff" for a reassignment. */
  focus?: "description" | "date" | "staff";
  onClose: () => void;
  onSaved: (ticket: Ticket, message: string) => void;
}) {
  const [staffId, setStaffId] = useState<number | null>(ticket?.staffId ?? null);
  const [day, setDay] = useState(ticket?.scheduledDate ?? date);
  const [start, setStart] = useState<ClockValue>(() =>
    clockFromHm(ticket ? kuwaitHm(ticket.scheduledStart) : "09:00"),
  );
  const [mode, setMode] = useState<"duration" | "end">(ticket ? "end" : "duration");
  const [duration, setDuration] = useState(() => {
    const minutes = ticket ? minutesBetween(ticket.scheduledStart, ticket.scheduledEnd) : 60;
    return { hours: String(Math.floor(minutes / 60)), minutes: String(minutes % 60).padStart(2, "0") };
  });
  const [end, setEnd] = useState<ClockValue>(() =>
    clockFromHm(ticket ? kuwaitHm(ticket.scheduledEnd) : "10:00"),
  );
  const [description, setDescription] = useState(ticket?.description ?? "");
  const [departmentFilter, setDepartmentFilter] = useState<number | null>(null);
  const [schedule, setSchedule] = useState<StaffSchedule | null>(null);
  const [scheduleState, setScheduleState] = useState<"idle" | "loading" | "error" | "ready">("idle");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ text: string; field?: "staff" | "other" } | null>(null);
  const [conflict, setConflict] = useState<TicketConflict | null>(null);
  // One id per new task: a request that is retried after a lost answer can
  // never assign the task twice.
  const requestId = useRef<string>(crypto.randomUUID());

  useEffect(() => {
    if (focus === "date") document.getElementById("ticket-date")?.focus();
    else if (focus === "staff") document.getElementById("ticket-staff")?.focus();
    // Only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startHm = clockToHm(start);
  const durationMinutes = Number(duration.hours) * 60 + Number(duration.minutes);
  const minuteOptions = useMemo(
    () => (DURATION_MINUTES.includes(duration.minutes) ? DURATION_MINUTES : [...DURATION_MINUTES, duration.minutes].sort()),
    [duration.minutes],
  );
  const endHm = useMemo(
    () => (mode === "end" ? clockToHm(end) : startHm ? minutesToHm(hmToMinutes(startHm) + durationMinutes) : null),
    [mode, end, startHm, durationMinutes],
  );
  const draft: Draft | null = startHm && endHm ? { date: day, start: startHm, end: endHm } : null;

  useEffect(() => {
    if (staffId == null) {
      setSchedule(null);
      setScheduleState("idle");
      return;
    }
    let cancelled = false;
    setScheduleState("loading");
    fetchStaffSchedule(staffId, day)
      .then((loaded) => {
        if (cancelled) return;
        setSchedule(loaded);
        setScheduleState("ready");
      })
      .catch(() => {
        if (cancelled) return;
        setSchedule(null);
        setScheduleState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [staffId, day]);

  const submit = async () => {
    if (staffId == null) return setError({ text: "Choose the staff member.", field: "staff" });
    if (!description.trim()) return setError({ text: "Describe the task." });
    if (!startHm || !endHm) return setError({ text: "Choose the start time and the end." });
    if (mode === "duration" && durationMinutes < 5) return setError({ text: "The duration must be at least 5 minutes." });
    if (mode === "end" && hmToMinutes(endHm) <= hmToMinutes(startHm)) {
      return setError({ text: "The end time must be after the start time, on the same day." });
    }
    if (mode === "duration" && hmToMinutes(startHm) + durationMinutes > 24 * 60) {
      return setError({ text: "The task would end after midnight. Shorten it or start earlier." });
    }

    setSaving(true);
    setError(null);
    setConflict(null);
    try {
      if (ticket) {
        const change: TicketChange & { expectedRevision: number } = { expectedRevision: ticket.revision };
        if (description.trim() !== ticket.description) change.description = description.trim();
        // A change of member, day or time always carries the complete new schedule.
        const timeChanged = startHm !== kuwaitHm(ticket.scheduledStart) || endHm !== kuwaitHm(ticket.scheduledEnd);
        if (staffId !== ticket.staffId || day !== ticket.scheduledDate || timeChanged) {
          change.staffId = staffId;
          change.date = day;
          change.startTime = startHm;
          if (mode === "end") change.endTime = endHm;
          else change.durationMinutes = durationMinutes;
        }
        const { ticket: saved } = await updateTicket(ticket.id, change);
        onSaved(saved, `Task #${saved.seq} saved.`);
      } else {
        const input: TicketInput = {
          staffId,
          date: day,
          startTime: startHm,
          description: description.trim(),
          requestId: requestId.current,
        };
        if (mode === "end") input.endTime = endHm;
        else input.durationMinutes = durationMinutes;
        const { ticket: saved } = await createTicket(input);
        requestId.current = crypto.randomUUID();
        onSaved(saved, `Task #${saved.seq} assigned to ${saved.staffName}.`);
      }
    } catch (e) {
      if (e instanceof TicketApiError && e.code === "overlap" && e.conflict) {
        setConflict(e.conflict);
        setError({ text: e.message });
      } else if (e instanceof TicketApiError && e.code === "stale_revision") {
        setError({ text: "This task was changed by someone else in the meantime. Close this dialog and open it again to see the latest version." });
      } else if (e instanceof ApiError) {
        setError({ text: e.message });
      } else {
        setError({ text: "Could not reach the server. Nothing was saved — try again." });
      }
    } finally {
      setSaving(false);
    }
  };

  const tab = (value: "duration" | "end", label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === value}
      data-testid={`ticket-mode-${value}`}
      onClick={() => setMode(value)}
      className={`flex-1 rounded-[10px] py-[8px] text-[14px] font-bold transition ${
        mode === value ? "bg-white text-charcoal shadow-[0_1px_4px_rgba(20,26,46,0.12)]" : "text-charcoal/60 hover:text-charcoal"
      }`}
    >
      {label}
    </button>
  );

  return (
    <Modal label={ticket ? `Edit task #${ticket.seq}` : "New task"} onClose={onClose} busy={saving} wide>
      <ModalHeader
        title={ticket ? `Task #${ticket.seq}` : "New task"}
        onClose={onClose}
        busy={saving}
      />
      <p className="mt-[4px] text-[14px] text-charcoal/60">
        {ticket
          ? `${STATUS_LABEL[ticket.status]} · ${ticket.staffName} · ${rangeLabel(ticket.scheduledStart, ticket.scheduledEnd)}`
          : `For ${dayLabel(day)} (Kuwait time)`}
      </p>

      <form
        className="mt-[18px] flex flex-col gap-[16px]"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label="Staff member" htmlFor="ticket-staff" error={error?.field === "staff" ? error.text : null}>
          <StaffSelect
            id="ticket-staff"
            staff={staff}
            departments={departments}
            departmentFilter={departmentFilter}
            onDepartmentFilter={setDepartmentFilter}
            value={staffId}
            onChange={setStaffId}
            invalid={error?.field === "staff"}
          />
        </Field>

        <div className="grid gap-[16px] md:grid-cols-2">
          <Field label="Date" htmlFor="ticket-date">
            <DatePicker id="ticket-date" value={day} today={today} onChange={setDay} />
          </Field>
          <Field label="Start time">
            <TimePicker id="ticket-start" label="Start time" value={start} onChange={setStart} />
          </Field>
        </div>

        <div className="grid gap-[16px] md:grid-cols-2">
          <div className="flex items-end">
            <div
              role="tablist"
              aria-label="Length of the task"
              className="flex w-full rounded-[12px] bg-[#EEF0F6] p-[4px]"
            >
              {tab("duration", "Duration")}
              {tab("end", "End time")}
            </div>
          </div>
          {mode === "duration" ? (
            <Field label="Duration">
              <div className="grid grid-cols-[1fr_1fr] gap-[8px]" data-testid="ticket-duration">
                <select
                  aria-label="Duration hours"
                  value={duration.hours}
                  onChange={(e) => setDuration({ ...duration, hours: e.target.value })}
                  className={selectClass}
                >
                  {DURATION_HOURS.map((h) => (
                    <option key={h} value={h}>
                      {h} {h === "1" ? "hour" : "hours"}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Duration minutes"
                  value={duration.minutes}
                  onChange={(e) => setDuration({ ...duration, minutes: e.target.value })}
                  className={selectClass}
                >
                  {minuteOptions.map((m) => (
                    <option key={m} value={m}>
                      {m} min
                    </option>
                  ))}
                </select>
              </div>
            </Field>
          ) : (
            <Field label="End time">
              <TimePicker id="ticket-end" label="End time" value={end} onChange={setEnd} />
            </Field>
          )}
        </div>

        <Field label="Description" htmlFor="ticket-description">
          <textarea
            id="ticket-description"
            data-testid="ticket-description"
            rows={3}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What has to be done?"
            className="min-h-[92px] w-full resize-y rounded-[12px] border border-[#D8DCE8] bg-white px-[14px] py-[12px] text-[15px] text-charcoal placeholder:text-charcoal/35 focus:outline-none focus:ring-2 focus:ring-accent/40"
          />
        </Field>

        <ScheduleTimeline
          schedule={schedule}
          state={scheduleState}
          draft={draft}
          conflict={conflict}
          excludeId={ticket?.id ?? null}
        />

        {error && (
          <div data-testid="ticket-error">
            <Notice tone="error">{error.text}</Notice>
          </div>
        )}

        <div className="flex justify-end gap-[10px]">
          <Btn variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Btn>
          <Btn type="submit" busy={saving} data-testid="ticket-save">
            {ticket ? "Save changes" : "Assign task"}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}
