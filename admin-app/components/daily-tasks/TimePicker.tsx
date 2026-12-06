"use client";

import { selectClass } from "@/components/super/SuperUI";

/** A wall-clock time in the 12-hour form the dialog works with. */
export interface ClockValue {
  /** "01" … "12" */
  hour: string;
  /** "00" … "59" */
  minute: string;
  period: "AM" | "PM";
}

export const HOURS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
export const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0"));

/** "HH:MM" (24 h) → the 12-hour form. */
export function clockFromHm(hm: string): ClockValue {
  const [h, m] = hm.split(":");
  const hour = Number(h);
  return {
    hour: String(hour % 12 === 0 ? 12 : hour % 12).padStart(2, "0"),
    minute: m,
    period: hour < 12 ? "AM" : "PM",
  };
}

/** The 12-hour form → "HH:MM" (24 h); null when the hour is missing. */
export function clockToHm(value: ClockValue): string | null {
  const hour = Number(value.hour);
  if (!Number.isInteger(hour) || hour < 1 || hour > 12) return null;
  const minute = Number(value.minute);
  const h24 = hour % 12 + (value.period === "PM" ? 12 : 0);
  return `${String(h24).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/**
 * Time of day in the 12-hour clock: hour, minute and AM/PM, each its own
 * select so it works the same with a mouse, a finger and a keyboard.
 */
export default function TimePicker({
  id,
  label,
  value,
  onChange,
  disabled,
}: {
  id: string;
  /** Read by assistive technology: "Start time hour", "End time AM or PM". */
  label: string;
  value: ClockValue;
  onChange: (value: ClockValue) => void;
  disabled?: boolean;
}) {
  const set = (patch: Partial<ClockValue>) => onChange({ ...value, ...patch });
  return (
    <div className="grid grid-cols-[1fr_1fr_96px] gap-[8px]" data-testid={`${id}-picker`}>
      <select
        aria-label={`${label} hour`}
        value={value.hour}
        disabled={disabled}
        onChange={(e) => set({ hour: e.target.value })}
        className={selectClass}
      >
        {HOURS.map((h) => (
          <option key={h} value={h}>
            {h}
          </option>
        ))}
      </select>
      <select
        aria-label={`${label} minutes`}
        value={value.minute}
        disabled={disabled}
        onChange={(e) => set({ minute: e.target.value })}
        className={selectClass}
      >
        {MINUTES.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </select>
      <select
        aria-label={`${label} AM or PM`}
        value={value.period}
        disabled={disabled}
        onChange={(e) => set({ period: e.target.value as "AM" | "PM" })}
        className={selectClass}
      >
        <option value="AM">AM</option>
        <option value="PM">PM</option>
      </select>
    </div>
  );
}
