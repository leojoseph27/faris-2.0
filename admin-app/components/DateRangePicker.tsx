"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clock, X } from "lucide-react";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { Tooltip } from "@/components/Tooltip";

/** Weekday initials for the grid header, in the active language. */
function weekdayHeads(locale: string): string[] {
  // 2023-01-01 was a Sunday — a stable anchor week.
  // Arabic short names (e.g. "الأربعاء") do not fit a calendar column; use
  // the one-letter form there.
  const fmt = new Intl.DateTimeFormat(locale, { weekday: locale.startsWith("ar") ? "narrow" : "short" });
  return [1, 2, 3, 4, 5, 6, 7].map((d) =>
    fmt.format(new Date(2023, 0, d)).replace(".", ""),
  );
}

type Preset =
  | "today"
  | "yesterday"
  | "last7"
  | "last30"
  | "thisMonth"
  | "lastMonth"
  | "custom";

const PRESET_KEYS: Array<{ id: Preset; key: string }> = [
  { id: "today", key: "dateTime.today" },
  { id: "yesterday", key: "dateTime.yesterday" },
  { id: "last7", key: "dateTime.last7Days" },
  { id: "last30", key: "dateTime.last30Days" },
  { id: "thisMonth", key: "dateTime.thisMonth" },
  { id: "lastMonth", key: "dateTime.lastMonth" },
  { id: "custom", key: "dateTime.customRange" },
];

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}
function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}
function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}
function toIsoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function fromIsoDate(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function label(d: Date, locale: string): string {
  return d.toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });
}

function presetRange(id: Preset, today: Date): { from: Date; to: Date } | null {
  switch (id) {
    case "today":
      return { from: today, to: today };
    case "yesterday": {
      const y = addDays(today, -1);
      return { from: y, to: y };
    }
    case "last7":
      return { from: addDays(today, -6), to: today };
    case "last30":
      return { from: addDays(today, -29), to: today };
    case "thisMonth":
      return { from: startOfMonth(today), to: today };
    case "lastMonth": {
      const from = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const to = new Date(today.getFullYear(), today.getMonth(), 0);
      return { from, to };
    }
    default:
      return null;
  }
}

function MonthGrid({
  month,
  draftFrom,
  draftTo,
  onPick,
  locale,
  mobileHidden = false,
}: {
  month: Date;
  draftFrom: Date;
  draftTo: Date;
  onPick: (d: Date) => void;
  locale: string;
  /** The right-hand calendar is desktop-only — one month fits mobile. */
  mobileHidden?: boolean;
}) {
  const weekdays = useMemo(() => weekdayHeads(locale), [locale]);
  const cells: Date[] = [];
  const first = startOfMonth(month);
  const lead = first.getDay();
  for (let i = 0; i < lead; i++)
    cells.push(new Date(month.getFullYear(), month.getMonth(), -lead + i + 1));
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  for (let i = 1; i <= daysInMonth; i++)
    cells.push(new Date(month.getFullYear(), month.getMonth(), i));

  return (
    <div className={`min-w-[248px] ${mobileHidden ? "hidden md:block" : ""}`}>
      <p className="text-center text-[15px] font-bold tracking-[-0.01em] text-charcoal">
        {month.toLocaleDateString(locale, { month: "long", year: "numeric" })}
      </p>
      <div className="mt-3 grid grid-cols-7 text-center text-[12px] font-semibold text-charcoal/50">
        {weekdays.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </div>
      <div className="mt-1 grid grid-cols-7">
        {cells.map((d, i) => {
          const inMonth = d.getMonth() === month.getMonth();
          const inRange = d >= draftFrom && d <= draftTo;
          const isEnd = sameDay(d, draftFrom) || sameDay(d, draftTo);
          return (
            <button
              key={i}
              type="button"
              onClick={() => onPick(d)}
              className={`mx-auto my-[2px] flex h-[34px] w-[34px] items-center justify-center rounded-full text-[14px] tabular-nums transition-colors duration-150 ${
                !inMonth
                  ? "text-charcoal/25 hover:bg-[#F1F2F6]"
                  : isEnd
                    ? "bg-gradient-to-b from-[#8A6DFF] to-[#6A4BE6] font-bold text-white shadow-[0_4px_10px_-4px_rgba(106,75,230,0.7)]"
                    : inRange
                      ? "bg-accent-soft font-semibold text-charcoal"
                      : "text-charcoal hover:bg-[#F1F2F6]"
              }`}
            >
              {d.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Expanded date-range picker (Upgrade: advanced picker).
 * Preset ranges + dual calendar + From/To inputs + Cancel/Apply.
 * Draft state stays separate from the applied range until Apply.
 *
 * When `showTimes` is set, the popover also carries an optional daily
 * time window (From Time / To Time, 24h HH:MM) as an additional section.
 * The draft times follow the same Apply/Cancel lifecycle as the dates;
 * the trigger label shows the window so the top toolbar stays compact.
 */
export default function DateRangePicker({
  from,
  to,
  onApply,
  showTimes = false,
  timeFrom = "",
  timeTo = "",
  onClearTimes,
}: {
  from: Date;
  to: Date;
  /** Applies the draft range; when times are shown, the draft window rides along. */
  onApply: (from: Date, to: Date, time?: { from: string; to: string }) => void;
  showTimes?: boolean;
  timeFrom?: string;
  timeTo?: string;
  /** Clears the time window (and resets the range) — "Clear Filters". */
  onClearTimes?: () => void;
}) {
  const { t, intlLocale } = useAdminI18n();
  const [open, setOpen] = useState(false);
  const [preset, setPreset] = useState<Preset>("custom");
  const [draftFrom, setDraftFrom] = useState<Date>(from);
  const [draftTo, setDraftTo] = useState<Date>(to);
  const [draftTimeFrom, setDraftTimeFrom] = useState<string>(timeFrom);
  const [draftTimeTo, setDraftTimeTo] = useState<string>(timeTo);
  const [leftMonth, setLeftMonth] = useState<Date>(startOfMonth(from));
  const [rightMonth, setRightMonth] = useState<Date>(startOfMonth(new Date(from.getFullYear(), from.getMonth() + 1, 1)));
  const popRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (popRef.current && !popRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  function openPicker() {
    setOpen(true);
    setDraftFrom(from);
    setDraftTo(to);
    setDraftTimeFrom(timeFrom);
    setDraftTimeTo(timeTo);
    setLeftMonth(startOfMonth(from));
    setRightMonth(startOfMonth(new Date(from.getFullYear(), from.getMonth() + 1, 1)));
    setPreset(
      sameDay(from, to) && sameDay(from, startOfDay(new Date())) ? "today" : "custom",
    );
  }

  function pick(d: Date) {
    setPreset("custom");
    setDraftFrom((prevFrom) => {
      // Restart the range when clicking before the current start, or when
      // both ends already match (single-day range chosen again).
      if (d < prevFrom || sameDay(prevFrom, draftTo)) {
        setDraftTo(d);
        return d;
      }
      setDraftTo(d);
      return prevFrom;
    });
  }

  function choosePreset(id: Preset) {
    setPreset(id);
    const range = presetRange(id, startOfDay(new Date()));
    if (range) {
      setDraftFrom(range.from);
      setDraftTo(range.to);
      setLeftMonth(startOfMonth(range.from));
      setRightMonth(
        startOfMonth(new Date(range.from.getFullYear(), range.from.getMonth() + 1, 1)),
      );
    }
  }

  function shiftMonths(delta: number) {
    setLeftMonth(new Date(leftMonth.getFullYear(), leftMonth.getMonth() + delta, 1));
    setRightMonth(new Date(rightMonth.getFullYear(), rightMonth.getMonth() + delta, 1));
  }

  const detectedPreset = useMemo<Preset>(() => {
    const today = startOfDay(new Date());
    for (const { id } of PRESET_KEYS) {
      if (id === "custom") continue;
      const r = presetRange(id, today);
      if (r && sameDay(r.from, draftFrom) && sameDay(r.to, draftTo)) return id;
    }
    return "custom";
  }, [draftFrom, draftTo]);

  return (
    <div className="relative" ref={popRef}>
      {/* Trigger */}
      <button
        type="button"
        onClick={() => (open ? setOpen(false) : openPicker())}
        aria-expanded={open}
        className={`btn btn-secondary h-[44px] gap-[10px] px-[14px] text-[14.5px] font-semibold ${
          open ? "border-[rgba(124,92,255,0.6)] shadow-[0_0_0_4px_rgba(124,92,255,0.18)]" : ""
        }`}
      >
        <CalendarDays className="h-[18px] w-[18px] text-accent" strokeWidth={2} />
        {label(from, intlLocale)} – {label(to, intlLocale)}
        {showTimes && (timeFrom || timeTo) && (
          <span data-testid="reports-time-chip" className="flex items-center gap-[4px] rounded-full bg-accent-soft px-[10px] py-[2px] text-[13px] font-bold text-accent">
            <Clock className="h-[13px] w-[13px]" strokeWidth={2.2} />
            {timeFrom || "00:00"}–{timeTo || "23:59"}
          </span>
        )}
        {open ? (
          <ChevronUp className="h-[16px] w-[16px] text-charcoal/50" strokeWidth={2.4} />
        ) : (
          <ChevronDown className="h-[16px] w-[16px] text-charcoal/50" strokeWidth={2.4} />
        )}
      </button>

      {open && (
        <div
          className="flex max-h-[74dvh] flex-col overflow-y-auto glass-pop anim-pop p-[18px] max-md:fixed max-md:inset-x-[12px] max-md:top-[64px] max-md:z-40 md:absolute md:end-0 md:top-[60px] md:z-40 md:max-h-none md:flex-row md:gap-[18px] md:overflow-visible"
        >
          {/* Presets */}
          <div className="shrink-0 md:w-[168px]">
            <p className="mb-[10px] text-[13px] font-semibold uppercase tracking-[0.04em] text-charcoal/50">
              {t("filters.selectDateRange")}
            </p>
            <div className="flex flex-col gap-[3px]">
              {PRESET_KEYS.map((p) => {
                const active = detectedPreset === p.id || preset === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => choosePreset(p.id)}
                    className={`w-full rounded-[10px] px-[12px] py-[8px] text-start text-[14px] font-semibold transition-colors duration-150 ${
                      active
                        ? "bg-[#EEE9FF] text-[#5B3FD1]"
                        : "text-charcoal/75 hover:bg-[#14182E]/[0.045] hover:text-charcoal"
                    }`}
                  >
                    {t(p.key)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Dual calendar */}
          <div className="mt-[14px] md:mt-0">
            <div className="flex items-start justify-center gap-[10px]">
              <Tooltip label={t("filters.previousMonth")}>
                <button
                  type="button"
                  aria-label={t("filters.previousMonth")}
                  onClick={() => shiftMonths(-1)}
                  className="mt-[2px] flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-charcoal hover:bg-[#F1F2F6]"
                >
                  <ChevronLeft className="rtl-flip h-5 w-5" />
                </button>
              </Tooltip>
              <MonthGrid month={leftMonth} draftFrom={draftFrom} draftTo={draftTo} onPick={pick} locale={intlLocale} />
              <MonthGrid
                month={rightMonth}
                draftFrom={draftFrom}
                draftTo={draftTo}
                onPick={pick}
                locale={intlLocale}
                mobileHidden
              />
              <Tooltip label={t("filters.nextMonth")}>
                <button
                  type="button"
                  aria-label={t("filters.nextMonth")}
                  onClick={() => shiftMonths(1)}
                  className="mt-[2px] flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-charcoal hover:bg-[#F1F2F6]"
                >
                  <ChevronRight className="rtl-flip h-5 w-5" />
                </button>
              </Tooltip>
            </div>

            {/* From / To + actions — wraps on mobile, one row on desktop */}
            <div className="mt-[12px] flex flex-wrap items-center justify-between gap-[10px] border-t border-[var(--g-hairline)] pt-[14px]">
              <div className="flex flex-wrap items-center gap-[10px]">
                <label className="flex items-center gap-[6px] rounded-full border border-[var(--g-line)] bg-white/80 px-[12px] py-[6px] text-[13.5px] font-semibold text-charcoal focus-within:border-[rgba(124,92,255,0.6)] focus-within:shadow-[0_0_0_4px_rgba(124,92,255,0.18)]">
                  {t("filters.from")}
                  <input
                    type="date"
                    value={toIsoDate(draftFrom)}
                    max={toIsoDate(draftTo)}
                    onChange={(e) => {
                      const d = fromIsoDate(e.target.value);
                      if (Number.isNaN(d.getTime())) return;
                      setPreset("custom");
                      setDraftFrom(d);
                      setLeftMonth(startOfMonth(d));
                    }}
                    className="w-[120px] bg-transparent text-[14px] font-semibold text-charcoal focus:outline-none"
                  />
                </label>
                <label className="flex items-center gap-[6px] rounded-full border border-[var(--g-line)] bg-white/80 px-[12px] py-[6px] text-[13.5px] font-semibold text-charcoal focus-within:border-[rgba(124,92,255,0.6)] focus-within:shadow-[0_0_0_4px_rgba(124,92,255,0.18)]">
                  {t("filters.to")}
                  <input
                    type="date"
                    value={toIsoDate(draftTo)}
                    min={toIsoDate(draftFrom)}
                    onChange={(e) => {
                      const d = fromIsoDate(e.target.value);
                      if (Number.isNaN(d.getTime())) return;
                      setPreset("custom");
                      setDraftTo(d);
                      setRightMonth(startOfMonth(d));
                    }}
                    className="w-[120px] bg-transparent text-[14px] font-semibold text-charcoal focus:outline-none"
                  />
                </label>
              </div>
              <div className="flex items-center gap-[10px]">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="btn btn-md btn-secondary"
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onApply(
                      draftFrom < draftTo ? draftFrom : draftTo,
                      draftFrom < draftTo ? draftTo : draftFrom,
                      showTimes ? { from: draftTimeFrom, to: draftTimeTo } : undefined,
                    );
                    setOpen(false);
                  }}
                  className="btn btn-md btn-primary px-[20px]"
                >
                  {t("common.apply")}
                </button>
              </div>
            </div>

            {/* Optional daily time window — a section of the same popover,
                applied together with the dates on Apply. */}
            {showTimes && (
              <div className="mt-[12px] flex flex-wrap items-center gap-[10px] border-t border-[var(--g-hairline)] pt-[14px]">
                <span className="flex items-center gap-[6px] text-[14px] font-bold text-charcoal">
                  <Clock className="h-[16px] w-[16px] text-charcoal/55" strokeWidth={2} />
                  {t("filters.timeWindow")}
                </span>
                <label className="flex items-center gap-[6px] rounded-full border border-[var(--g-line)] bg-white/80 px-[12px] py-[6px] text-[13.5px] font-semibold text-charcoal focus-within:border-[rgba(124,92,255,0.6)] focus-within:shadow-[0_0_0_4px_rgba(124,92,255,0.18)]">
                  {t("filters.fromTime")}
                  <input
                    type="time"
                    data-testid="reports-time-from"
                    aria-label={t("filters.fromTimeAria")}
                    value={draftTimeFrom}
                    onChange={(e) => setDraftTimeFrom(e.target.value)}
                    className="w-[96px] bg-transparent text-[14px] font-semibold text-charcoal focus:outline-none"
                  />
                </label>
                <label className="flex items-center gap-[6px] rounded-full border border-[var(--g-line)] bg-white/80 px-[12px] py-[6px] text-[13.5px] font-semibold text-charcoal focus-within:border-[rgba(124,92,255,0.6)] focus-within:shadow-[0_0_0_4px_rgba(124,92,255,0.18)]">
                  {t("filters.toTime")}
                  <input
                    type="time"
                    data-testid="reports-time-to"
                    aria-label={t("filters.toTimeAria")}
                    value={draftTimeTo}
                    onChange={(e) => setDraftTimeTo(e.target.value)}
                    className="w-[96px] bg-transparent text-[14px] font-semibold text-charcoal focus:outline-none"
                  />
                </label>
                {(draftTimeFrom || draftTimeTo) && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraftTimeFrom("");
                      setDraftTimeTo("");
                    }}
                    className="flex items-center gap-[4px] rounded-full px-[10px] py-[6px] text-[13px] font-bold text-charcoal/55 transition hover:bg-[#F1F2F6] hover:text-charcoal"
                  >
                    <X className="h-[13px] w-[13px]" strokeWidth={2.2} />
                    {t("filters.clearTime")}
                  </button>
                )}
                {onClearTimes && (timeFrom || timeTo) && (
                  <button
                    type="button"
                    onClick={() => {
                      // Applies immediately and closes: the parent resets the
                      // range and window, so the stale popover drafts cannot
                      // override the reset on a later Apply.
                      setDraftTimeFrom("");
                      setDraftTimeTo("");
                      onClearTimes?.();
                      setOpen(false);
                    }}
                    className="ms-auto flex items-center gap-[4px] rounded-full px-[10px] py-[6px] text-[13px] font-bold text-accent transition hover:bg-accent-soft"
                  >
                    <X className="h-[13px] w-[13px]" strokeWidth={2.2} />
                    {t("common.clearFilters")}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
