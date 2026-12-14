"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, type Department } from "@/lib/api";
import {
  STATUS_KEY,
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
  isValidPhone,
} from "@/lib/tickets";
import { Btn, Field, Modal, ModalHeader, Notice, inputClass, selectClass } from "@/components/super/SuperUI";
import { useAdminI18n } from "@/components/AdminI18nProvider";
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
type DetailField = "staff" | "issue" | "area" | "street" | "building" | "floor" | "apartment" | "callerName" | "callerPhone";

/** What the server answers for a refused detail, as a translated message and its field. */
const DETAIL_ERRORS: Record<string, [string, DetailField]> = {
  invalid_issue: ["tasks.describeIssue", "issue"],
  invalid_area: ["tasks.enterArea", "area"],
  invalid_street: ["tasks.enterStreet", "street"],
  invalid_building: ["tasks.enterBuilding", "building"],
  invalid_floor: ["tasks.enterFloor", "floor"],
  invalid_apartment: ["tasks.enterApartment", "apartment"],
  invalid_caller_name: ["tasks.enterCallerName", "callerName"],
  invalid_caller_phone: ["tasks.invalidCallerPhone", "callerPhone"],
};

const FIELD_ID: Record<DetailField, string> = {
  staff: "ticket-staff",
  issue: "ticket-issue",
  area: "ticket-area",
  street: "ticket-street",
  building: "ticket-building",
  floor: "ticket-floor",
  apartment: "ticket-apartment",
  callerName: "ticket-caller-name",
  callerPhone: "ticket-caller-phone",
};

export default function TicketDialog({
  ticket,
  date,
  today,
  staff,
  departments,
  focus = "issue",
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
  focus?: "issue" | "date" | "staff";
  onClose: () => void;
  onSaved: (ticket: Ticket, message: string) => void;
}) {
  const { t } = useAdminI18n();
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
  const [issue, setIssue] = useState(ticket?.issue ?? ticket?.description ?? "");
  const [area, setArea] = useState(ticket?.area ?? "");
  const [street, setStreet] = useState(ticket?.street ?? "");
  const [building, setBuilding] = useState(ticket?.building ?? "");
  const [floor, setFloor] = useState(ticket?.floor ?? "");
  const [apartment, setApartment] = useState(ticket?.apartment ?? "");
  const [callerName, setCallerName] = useState(ticket?.callerName ?? "");
  const [callerPhone, setCallerPhone] = useState(ticket?.callerPhone ?? "");
  const [departmentFilter, setDepartmentFilter] = useState<number | null>(null);
  const [schedule, setSchedule] = useState<StaffSchedule | null>(null);
  const [scheduleState, setScheduleState] = useState<"idle" | "loading" | "error" | "ready">("idle");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ text: string; field?: DetailField } | null>(null);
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

  // Editing the refused field clears its message.
  const edited = (field: DetailField, set: (v: string) => void) => (e: { target: { value: string } }) => {
    set(e.target.value);
    setError((cur) => (cur?.field === field ? null : cur));
  };

  // The refused field takes the cursor, so the fix starts where the problem is.
  useEffect(() => {
    if (error?.field) document.getElementById(FIELD_ID[error.field])?.focus();
  }, [error]);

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
    if (staffId == null) return setError({ text: t("tasks.chooseStaffMember"), field: "staff" });
    if (!issue.trim()) return setError({ text: t("tasks.describeIssue"), field: "issue" });
    // A new task needs all six. A task assigned before the details existed
    // can still be rescheduled or reassigned as it is; once any detail is
    // entered (or the task has them), all of them are required.
    const hadDetails = Boolean(ticket && (ticket.area || ticket.street || ticket.building || ticket.floor || ticket.apartment || ticket.callerName || ticket.callerPhone));
    const anyDetail = [area, street, building, floor, apartment, callerName, callerPhone].some((v) => v.trim());
    if (!ticket || hadDetails || anyDetail) {
      if (!area.trim()) return setError({ text: t("tasks.enterArea"), field: "area" });
      if (!street.trim()) return setError({ text: t("tasks.enterStreet"), field: "street" });
      if (!building.trim()) return setError({ text: t("tasks.enterBuilding"), field: "building" });
      if (!floor.trim()) return setError({ text: t("tasks.enterFloor"), field: "floor" });
      if (!apartment.trim()) return setError({ text: t("tasks.enterApartment"), field: "apartment" });
      if (!callerName.trim()) return setError({ text: t("tasks.enterCallerName"), field: "callerName" });
      if (!callerPhone.trim()) return setError({ text: t("tasks.enterCallerPhone"), field: "callerPhone" });
      if (!isValidPhone(callerPhone.trim())) return setError({ text: t("tasks.invalidCallerPhone"), field: "callerPhone" });
    }
    if (!startHm || !endHm) return setError({ text: t("tasks.chooseStartAndEndTime") });
    if (mode === "duration" && durationMinutes < 5) return setError({ text: t("tasks.minDuration") });
    if (mode === "end" && hmToMinutes(endHm) <= hmToMinutes(startHm)) {
      return setError({ text: t("tasks.endAfterStart") });
    }
    if (mode === "duration" && hmToMinutes(startHm) + durationMinutes > 24 * 60) {
      return setError({ text: t("tasks.endAfterMidnight") });
    }

    setSaving(true);
    setError(null);
    setConflict(null);
    try {
      if (ticket) {
        const change: TicketChange & { expectedRevision: number } = { expectedRevision: ticket.revision };
        // Only what changed is sent; the server keeps the rest as it is.
        if (issue.trim() !== (ticket.issue ?? ticket.description)) change.issue = issue.trim();
        if (area.trim() !== (ticket.area ?? "")) change.area = area.trim();
        if (street.trim() !== (ticket.street ?? "")) change.street = street.trim();
        if (building.trim() !== (ticket.building ?? "")) change.building = building.trim();
        if (floor.trim() !== (ticket.floor ?? "")) change.floor = floor.trim();
        if (apartment.trim() !== (ticket.apartment ?? "")) change.apartment = apartment.trim();
        if (callerName.trim() !== (ticket.callerName ?? "")) change.callerName = callerName.trim();
        if (callerPhone.trim() !== (ticket.callerPhone ?? "")) change.callerPhone = callerPhone.trim();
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
        onSaved(saved, t("tasks.taskSaved", { seq: saved.seq }));
      } else {
        const input: TicketInput = {
          staffId,
          date: day,
          startTime: startHm,
          issue: issue.trim(),
          area: area.trim(),
          street: street.trim(),
          building: building.trim(),
          floor: floor.trim(),
          apartment: apartment.trim(),
          callerName: callerName.trim(),
          callerPhone: callerPhone.trim(),
          requestId: requestId.current,
        };
        if (mode === "end") input.endTime = endHm;
        else input.durationMinutes = durationMinutes;
        const { ticket: saved } = await createTicket(input);
        requestId.current = crypto.randomUUID();
        onSaved(saved, t("tasks.taskAssigned", { seq: saved.seq, name: saved.staffName }));
      }
    } catch (e) {
      if (e instanceof TicketApiError && e.code === "overlap" && e.conflict) {
        setConflict(e.conflict);
        setError({ text: e.message });
      } else if (e instanceof TicketApiError && e.code === "stale_revision") {
        setError({ text: t("tasks.overlapChangedByOther") });
      } else if (e instanceof TicketApiError && e.code && DETAIL_ERRORS[e.code]) {
        const [key, field] = DETAIL_ERRORS[e.code];
        setError({ text: t(key), field });
      } else if (e instanceof ApiError) {
        setError({ text: e.message });
      } else {
        setError({ text: t("tasks.nothingSavedTryAgain") });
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
    <Modal label={ticket ? t("tasks.editTask", { seq: ticket.seq }) : t("tasks.newTask")} onClose={onClose} busy={saving} wide>
      <ModalHeader
        title={ticket ? t("tasks.taskNumberLabel", { seq: ticket.seq }) : t("tasks.newTask")}
        onClose={onClose}
        busy={saving}
      />
      <p className="mt-[4px] text-[14px] text-charcoal/60">
        {ticket
          ? `${t(STATUS_KEY[ticket.status])} · ${ticket.staffName} · ${rangeLabel(ticket.scheduledStart, ticket.scheduledEnd)}`
          : t("tasks.forDayKuwaitTime", { date: dayLabel(day) })}
      </p>

      <form
        className="mt-[18px] flex flex-col gap-[16px]"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t("common.staffMember")} htmlFor="ticket-staff" error={error?.field === "staff" ? error.text : null}>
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
          <Field label={t("common.date")} htmlFor="ticket-date">
            <DatePicker id="ticket-date" value={day} today={today} onChange={setDay} />
          </Field>
          <Field label={t("tasks.startTime")}>
            <TimePicker id="ticket-start" label={t("tasks.startTime")} value={start} onChange={setStart} />
          </Field>
        </div>

        <div className="grid gap-[16px] md:grid-cols-2">
          <div className="flex items-end">
            <div
              role="tablist"
              aria-label={t("tasks.lengthOfTaskAria")}
              className="flex w-full rounded-[12px] bg-[#EEF0F6] p-[4px]"
            >
              {tab("duration", t("tasks.duration"))}
              {tab("end", t("tasks.endTime"))}
            </div>
          </div>
          {mode === "duration" ? (
            <Field label={t("tasks.duration")}>
              <div className="grid grid-cols-[1fr_1fr] gap-[8px]" data-testid="ticket-duration">
                <select
                  aria-label={t("tasks.durationHoursAria")}
                  value={duration.hours}
                  onChange={(e) => setDuration({ ...duration, hours: e.target.value })}
                  className={selectClass}
                >
                  {DURATION_HOURS.map((h) => (
                    <option key={h} value={h}>
                      {h === "1" ? t("common.hourOne") : t("common.hoursMany", { count: h })}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={t("tasks.durationMinutesAria")}
                  value={duration.minutes}
                  onChange={(e) => setDuration({ ...duration, minutes: e.target.value })}
                  className={selectClass}
                >
                  {minuteOptions.map((m) => (
                    <option key={m} value={m}>
                      {t("common.minutesShort", { count: m })}
                    </option>
                  ))}
                </select>
              </div>
            </Field>
          ) : (
            <Field label={t("tasks.endTime")}>
              <TimePicker id="ticket-end" label={t("tasks.endTime")} value={end} onChange={setEnd} />
            </Field>
          )}
        </div>

        <Field label={t("tasks.issueLabel")} htmlFor="ticket-issue" error={error?.field === "issue" ? error.text : null}>
          <textarea
            id="ticket-issue"
            data-testid="ticket-issue"
            rows={3}
            maxLength={2000}
            value={issue}
            dir="auto"
            onChange={edited("issue", setIssue)}
            placeholder={t("tasks.issuePlaceholder")}
            aria-invalid={error?.field === "issue" || undefined}
            className="min-h-[92px] w-full resize-y rounded-[12px] border border-[var(--g-line)] bg-white px-[14px] py-[12px] text-[15px] text-charcoal placeholder:text-charcoal/35 focus:outline-none focus:ring-2 focus:ring-accent/40"
          />
        </Field>

        <div className="grid gap-[16px] md:grid-cols-2">
          <Field label={t("tasks.areaLabel")} htmlFor="ticket-area" error={error?.field === "area" ? error.text : null}>
            <input id="ticket-area" data-testid="ticket-area" className={inputClass} dir="auto" maxLength={120} autoComplete="off" value={area} onChange={edited("area", setArea)} placeholder={t("tasks.areaPlaceholder")} aria-invalid={error?.field === "area" || undefined} />
          </Field>
          <Field label={t("tasks.streetLabel")} htmlFor="ticket-street" error={error?.field === "street" ? error.text : null}>
            <input id="ticket-street" data-testid="ticket-street" className={inputClass} dir="auto" maxLength={120} autoComplete="off" value={street} onChange={edited("street", setStreet)} placeholder={t("tasks.streetPlaceholder")} aria-invalid={error?.field === "street" || undefined} />
          </Field>
        </div>

        <div className="grid gap-[16px] md:grid-cols-3">
          <Field label={t("tasks.buildingLabel")} htmlFor="ticket-building" error={error?.field === "building" ? error.text : null}>
            <input id="ticket-building" data-testid="ticket-building" className={inputClass} dir="auto" maxLength={120} autoComplete="off" value={building} onChange={edited("building", setBuilding)} placeholder={t("tasks.buildingPlaceholder")} aria-invalid={error?.field === "building" || undefined} />
          </Field>
          <Field label={t("tasks.floorLabel")} htmlFor="ticket-floor" error={error?.field === "floor" ? error.text : null}>
            <input id="ticket-floor" data-testid="ticket-floor" className={inputClass} dir="auto" maxLength={40} autoComplete="off" value={floor} onChange={edited("floor", setFloor)} placeholder={t("tasks.floorPlaceholder")} aria-invalid={error?.field === "floor" || undefined} />
          </Field>
          <Field label={t("tasks.apartmentLabel")} htmlFor="ticket-apartment" error={error?.field === "apartment" ? error.text : null}>
            <input id="ticket-apartment" data-testid="ticket-apartment" className={inputClass} dir="auto" maxLength={40} autoComplete="off" value={apartment} onChange={edited("apartment", setApartment)} placeholder={t("tasks.apartmentPlaceholder")} aria-invalid={error?.field === "apartment" || undefined} />
          </Field>
        </div>

        <div className="grid gap-[16px] md:grid-cols-2">
          <Field label={t("tasks.callerNameLabel")} htmlFor="ticket-caller-name" error={error?.field === "callerName" ? error.text : null}>
            <input id="ticket-caller-name" data-testid="ticket-caller-name" className={inputClass} dir="auto" maxLength={120} autoComplete="off" value={callerName} onChange={edited("callerName", setCallerName)} placeholder={t("tasks.callerNamePlaceholder")} aria-invalid={error?.field === "callerName" || undefined} />
          </Field>
          <Field label={t("tasks.callerPhoneLabel")} htmlFor="ticket-caller-phone" error={error?.field === "callerPhone" ? error.text : null}>
            <input id="ticket-caller-phone" data-testid="ticket-caller-phone" className={`${inputClass} text-start rtl:text-right`} type="tel" inputMode="tel" dir="ltr" maxLength={30} autoComplete="off" value={callerPhone} onChange={edited("callerPhone", setCallerPhone)} placeholder={t("tasks.callerPhonePlaceholder")} aria-invalid={error?.field === "callerPhone" || undefined} />
          </Field>
        </div>

        <ScheduleTimeline
          schedule={schedule}
          state={scheduleState}
          draft={draft}
          conflict={conflict}
          excludeId={ticket?.id ?? null}
        />

        {error && (!error.field || error.field === "staff") && (
          <div data-testid="ticket-error">
            <Notice tone="error">{error.text}</Notice>
          </div>
        )}

        <div className="flex justify-end gap-[10px]">
          <Btn variant="secondary" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Btn>
          <Btn type="submit" busy={saving} data-testid="ticket-save">
            {ticket ? t("common.saveChanges") : t("tasks.assignTask")}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}
