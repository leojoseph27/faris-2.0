"use client";

import { useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { dayLabel, dayLabelLong, dayOffset, monthGrid, monthLabel } from "@/lib/tickets";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { Tooltip } from "@/components/Tooltip";

const WEEKDAYS_EN = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

/** Monday-first weekday heads in the active language (2 Jan 2023 was a Monday). */
function weekdayHeads(locale: string): string[] {
  if (locale.startsWith("en")) return WEEKDAYS_EN;
  const fmt = new Intl.DateTimeFormat(locale, { weekday: "narrow", timeZone: "UTC" });
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(Date.UTC(2023, 0, 2 + i))));
}

/**
 * Chooses one calendar day for a Kuwait date (YYYY-MM-DD in, YYYY-MM-DD out).
 * The calendar is drawn in the style of the reports date picker; a day is
 * only ever a calendar day here, never converted through the browser's time
 * zone. The server says which day is "today".
 */
export default function DatePicker({
  id,
  value,
  today,
  onChange,
  disabled,
}: {
  id: string;
  value: string;
  /** The current day in Kuwait, as the server reported it. */
  today: string;
  onChange: (day: string) => void;
  disabled?: boolean;
}) {
  const { t, intlLocale } = useAdminI18n();
  const WEEKDAYS = weekdayHeads(intlLocale);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => {
    const [year, month] = value.split("-").map(Number);
    return { year, month: month - 1 };
  });
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const show = (year: number, month: number) => setView({ year, month });

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        id={id}
        data-testid="tasks-date"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          const [year, month] = value.split("-").map(Number);
          show(year, month - 1);
          setOpen(!open);
        }}
        className="btn btn-md btn-secondary gap-[10px] text-[14px]"
      >
        <CalendarDays className="h-[18px] w-[18px] text-accent" strokeWidth={2} />
        {dayLabel(value)}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={t("filters.chooseDay")}
          data-testid="tasks-calendar"
          className="absolute end-0 z-[60] mt-[8px] w-[292px] glass-pop anim-pop p-[16px] max-md:fixed max-md:inset-x-[12px] max-md:top-[64px]"
        >
          <div className="flex items-center justify-between">
            <Tooltip label={t("filters.previousMonth")}>
              <button
                type="button"
                aria-label={t("filters.previousMonth")}
                data-testid="calendar-prev"
                onClick={() => (view.month === 0 ? show(view.year - 1, 11) : show(view.year, view.month - 1))}
                className="flex h-9 w-9 items-center justify-center rounded-full text-charcoal hover:bg-[#F1F2F6]"
              >
                <ChevronLeft className="rtl-flip h-5 w-5" />
              </button>
            </Tooltip>
            <p className="text-[16px] font-bold text-charcoal">{monthLabel(view.year, view.month)}</p>
            <Tooltip label={t("filters.nextMonth")}>
              <button
                type="button"
                aria-label={t("filters.nextMonth")}
                data-testid="calendar-next"
                onClick={() => (view.month === 11 ? show(view.year + 1, 0) : show(view.year, view.month + 1))}
                className="flex h-9 w-9 items-center justify-center rounded-full text-charcoal hover:bg-[#F1F2F6]"
              >
                <ChevronRight className="rtl-flip h-5 w-5" />
              </button>
            </Tooltip>
          </div>
          <div className="mt-[12px] grid grid-cols-7 text-center text-[12px] font-semibold text-charcoal/50">
            {WEEKDAYS.map((d, i) => (
              <span key={i}>{d}</span>
            ))}
          </div>
          <div className="mt-[4px] grid grid-cols-7">
            {monthGrid(view.year, view.month).map((day, i) =>
              day === null ? (
                <span key={`blank-${i}`} />
              ) : (
                <button
                  key={day}
                  type="button"
                  data-date={day}
                  aria-label={dayLabelLong(day)}
                  aria-pressed={day === value}
                  onClick={() => {
                    onChange(day);
                    setOpen(false);
                  }}
                  className={`mx-auto my-[2px] flex h-[34px] w-[34px] items-center justify-center rounded-full text-[14px] transition ${
                    day === value
                      ? "bg-accent font-bold text-white"
                      : day === today
                        ? "font-bold text-accent ring-2 ring-accent/50 hover:bg-accent-soft"
                        : "text-charcoal hover:bg-[#F1F2F6]"
                  }`}
                >
                  {Number(day.slice(8))}
                </button>
              ),
            )}
          </div>
          <div className="mt-[10px] flex items-center justify-between border-t border-[var(--g-hairline)] pt-[12px]">
            <button
              type="button"
              data-testid="calendar-today"
              onClick={() => {
                onChange(today);
                const [year, month] = today.split("-").map(Number);
                show(year, month - 1);
                setOpen(false);
              }}
              className="rounded-full border border-[var(--g-line)] px-[14px] py-[7px] text-[13px] font-bold text-charcoal transition hover:bg-[var(--g-surface-inset)]"
            >
              {t("dateTime.today")}
            </button>
            <button
              type="button"
              data-testid="calendar-tomorrow"
              onClick={() => {
                const next = dayOffset(today, 1);
                onChange(next);
                const [year, month] = next.split("-").map(Number);
                show(year, month - 1);
                setOpen(false);
              }}
              className="rounded-full border border-[var(--g-line)] px-[14px] py-[7px] text-[13px] font-bold text-charcoal transition hover:bg-[var(--g-surface-inset)]"
            >
              {t("dateTime.tomorrow")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
