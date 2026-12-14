"use client";

import { useEffect, useState, type ReactNode } from "react";
import { CircleAlert, CircleCheck, Info, Loader2, X } from "lucide-react";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { durationLabel, elapsedLabel } from "@/lib/tickets";
import { Tooltip } from "@/components/Tooltip";

/**
 * Building blocks shared by the Admin and Super Admin portals. They draw
 * on the glass design system in app/globals.css (surface, glass-pop, btn,
 * field, segmented, skeleton, anim-*) so every page uses one set of
 * surfaces, controls and transitions.
 */

const ICON = "h-[17px] w-[17px]";

/* ------------------------------------------------------------------ */
/* Page frame                                                          */
/* ------------------------------------------------------------------ */

export function PageHeader({
  crumb,
  crumbRoot,
  title,
  subtitle,
  action,
}: {
  crumb: string;
  /** First breadcrumb segment; defaults to "Superadmin". */
  crumbRoot?: string;
  title: string;
  /** Optional explanatory line under the title; omitted on pages that need none. */
  subtitle?: ReactNode;
  action?: ReactNode;
}) {
  const { t } = useAdminI18n();
  return (
    <>
      <nav
        aria-label={t("navigation.breadcrumb")}
        className="flex flex-wrap items-center gap-[6px] text-[13px] font-medium text-charcoal/50"
      >
        <span>{crumbRoot ?? t("navigation.superadminBreadcrumb")}</span>
        <span aria-hidden="true" className="text-charcoal/30">/</span>
        <span className="text-charcoal/70">{crumb}</span>
      </nav>
      <div className="mt-[6px] flex flex-col gap-[14px] md:flex-row md:items-end md:justify-between">
        <div className="min-w-0">
          <h1 className="text-[26px] font-bold leading-tight tracking-[-0.022em] text-charcoal md:text-[30px]">
            {title}
          </h1>
          {subtitle && (
            <p className="mt-[6px] max-w-[760px] text-[15px] leading-relaxed text-charcoal/60">
              {subtitle}
            </p>
          )}
        </div>
        {action && <div className="flex shrink-0 flex-wrap items-center gap-[10px]">{action}</div>}
      </div>
    </>
  );
}

export function Card({
  icon,
  title,
  subtitle,
  action,
  children,
  className = "",
}: {
  icon?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`surface overflow-hidden ${className}`}>
      <div className="flex flex-col gap-[14px] px-[18px] pb-[14px] pt-[18px] md:flex-row md:items-center md:justify-between md:px-[22px] md:pt-[20px]">
        <div className="flex min-w-0 items-center gap-[14px]">
          {icon && <span className="icon-tile h-[42px] w-[42px] [&>svg]:h-[20px] [&>svg]:w-[20px]">{icon}</span>}
          <div className="min-w-0">
            <h2 className="text-[18px] font-bold leading-snug tracking-[-0.015em] text-charcoal">{title}</h2>
            {subtitle && (
              <p className="mt-[2px] text-[14px] leading-snug text-charcoal/55">{subtitle}</p>
            )}
          </div>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className="px-[18px] pb-[18px] md:px-[22px] md:pb-[22px]">{children}</div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Buttons, fields, notices, badges                                    */
/* ------------------------------------------------------------------ */

type Variant = "primary" | "secondary" | "ghost" | "danger" | "dangerOutline";

export function Btn({
  variant = "primary",
  size = "lg",
  busy,
  icon,
  className = "",
  children,
  ...rest
}: {
  variant?: Variant;
  size?: "sm" | "md" | "lg";
  busy?: boolean;
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children">) {
  const sizing = size === "lg" ? "btn-lg" : size === "md" ? "btn-md" : "btn-sm";
  const variants: Record<Variant, string> = {
    primary: "btn-primary",
    secondary: "btn-secondary",
    ghost: "btn-ghost",
    danger: "btn-danger",
    dangerOutline: "btn-danger-soft",
  };
  return (
    <button
      type="button"
      {...rest}
      aria-busy={busy || undefined}
      className={`btn ${sizing} ${variants[variant]} ${className}`}
    >
      {busy ? <Loader2 className="h-[16px] w-[16px] animate-spin" /> : icon}
      {children}
    </button>
  );
}

/** Text inputs: the shared `field` style (globals.css). */
export const inputClass = "field";

/** Selects: `field` plus its own logical-side chevron. */
export const selectClass = "field";

export function Field({
  label,
  htmlFor,
  hint,
  error,
  optional,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  error?: string | null;
  optional?: boolean;
  children: ReactNode;
}) {
  const { t } = useAdminI18n();
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-[6px] block text-[14px] font-semibold text-charcoal">
        {label}
        {/* The space keeps "optional" a separate word for assistive tech. */}
        {optional && (
          <span className="ms-[6px] text-[13px] font-semibold text-charcoal/50">
            {" "}
            {t("common.optional")}
          </span>
        )}
      </label>
      {children}
      {error ? (
        <p role="alert" className="anim-fade mt-[6px] text-[13px] font-semibold text-[#B42318]">
          {error}
        </p>
      ) : (
        hint && <p className="mt-[6px] text-[13px] leading-snug text-charcoal/55">{hint}</p>
      )}
    </div>
  );
}

type Tone = "success" | "error" | "info" | "warning";
const TONE: Record<Tone, { box: string; icon: ReactNode; label: string }> = {
  success: { box: "border-[#15803D]/15 bg-[#EAF8EF]/90 text-[#15803D]", icon: <CircleCheck className={ICON} strokeWidth={2.2} />, label: "Success" },
  error: { box: "border-[#C21C12]/15 bg-[#FFEEEE]/90 text-[#B42318]", icon: <CircleAlert className={ICON} strokeWidth={2.2} />, label: "Error" },
  info: { box: "border-accent/15 bg-[#F1EDFF]/90 text-[#5B3FD1]", icon: <Info className={ICON} strokeWidth={2.2} />, label: "Information" },
  warning: { box: "border-[#B45309]/15 bg-[#FFF5E1]/90 text-[#9A4A07]", icon: <CircleAlert className={ICON} strokeWidth={2.2} />, label: "Warning" },
};

export function Notice({ tone = "info", children }: { tone?: Tone; children: ReactNode }) {
  const t = TONE[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`anim-notice flex items-start gap-[10px] rounded-[14px] border px-[14px] py-[11px] text-[14px] font-medium leading-relaxed ${t.box}`}>
      <span className="mt-[2px] shrink-0">{t.icon}</span>
      <span className="min-w-0">{children}</span>
    </div>
  );
}

/** Small pill tag. */
export function Badge({ tone = "neutral", children }: { tone?: "neutral" | Tone; children: ReactNode }) {
  const cls: Record<string, string> = {
    neutral: "bg-[#14182E]/[0.055] text-charcoal/70 ring-[#14182E]/[0.06]",
    success: "bg-[#E3F6EA] text-[#13773A] ring-[#15803D]/15",
    error: "bg-[#FDECEC] text-[#B42318] ring-[#C21C12]/15",
    info: "bg-[#EEE9FF] text-[#5B3FD1] ring-accent/15",
    warning: "bg-[#FDF0D5] text-[#9A4A07] ring-[#B45309]/15",
  };
  return (
    <span className={`inline-flex items-center gap-[5px] whitespace-nowrap rounded-full px-[9px] py-[3px] text-[12.5px] font-semibold ring-1 ring-inset ${cls[tone]}`}>
      {children}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Dialog                                                              */
/* ------------------------------------------------------------------ */

export function Modal({
  label,
  onClose,
  busy,
  wide,
  children,
}: {
  label: string;
  onClose: () => void;
  /** Blocks Escape / backdrop dismissal while an action is in flight. */
  busy?: boolean;
  wide?: boolean;
  children: ReactNode;
}) {
  useEffect(() => {
    if (busy) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      className="anim-fade fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto bg-[#14182E]/35 p-[14px] backdrop-blur-[6px] sm:items-center sm:p-[24px]"
      onMouseDown={(e) => {
        if (busy || e.target !== e.currentTarget) return;
        onClose();
      }}
    >
      <div
        className={`glass-pop anim-dialog my-auto w-full rounded-[22px] bg-white/95 p-[20px] sm:p-[24px] ${
          wide ? "max-w-[640px]" : "max-w-[480px]"
        }`}
      >
        {children}
      </div>
    </div>
  );
}

export function ModalHeader({
  title,
  onClose,
  busy,
}: {
  title: ReactNode;
  onClose: () => void;
  busy?: boolean;
}) {
  const { t } = useAdminI18n();
  return (
    <div className="flex items-center justify-between gap-[12px]">
      <h2 className="text-[19px] font-bold leading-snug tracking-[-0.015em] text-charcoal">{title}</h2>
      <Tooltip label={t("common.close")}>
        <button
          type="button"
          aria-label={t("common.close")}
          onClick={onClose}
          disabled={busy}
          className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-[#14182E]/[0.05] text-charcoal/60 transition hover:bg-[#14182E]/[0.09] hover:text-charcoal disabled:opacity-40"
        >
          <X className="h-[17px] w-[17px]" strokeWidth={2.4} />
        </button>
      </Tooltip>
    </div>
  );
}

/** Copy-to-clipboard with confirmation state. */
export function CopyButton({ text, label }: { text: string; label?: string }) {
  const { t } = useAdminI18n();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1800);
        } catch {
          /* clipboard unavailable — the value is still selectable */
        }
      }}
      className="btn btn-sm btn-secondary shrink-0 text-accent"
    >
      {copied ? t("common.copied") : (label ?? t("common.copy"))}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Data table — one grid on desktop, labelled cards on mobile          */
/* ------------------------------------------------------------------ */

export interface Column<T> {
  key: string;
  header: string;
  /** CSS grid track for the desktop layout, e.g. "1.4fr" or "150px". */
  width?: string;
  className?: string;
  /** Right-align the header on desktop (numeric columns). */
  numeric?: boolean;
  render: (row: T) => ReactNode;
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  empty,
  scrollRows,
  scrollLabel,
  rowHeight,
  headHeight = 42,
  headClassName,
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string | number;
  empty: ReactNode;
  /**
   * Activity lists that can grow long: show about this many rows, then
   * scroll INSIDE the table (header stays pinned). Omit for ordinary tables.
   */
  scrollRows?: number;
  /** Accessible name of the scrolling region. */
  scrollLabel?: string;
  /** Desktop rows are at least this tall (px), so the window holds `scrollRows` rows and no more. */
  rowHeight?: number;
  /** Height of the pinned header row (px), added to the window. */
  headHeight?: number;
  /** Replaces the default header look (small grey capitals), e.g. a lavender bar with bold titles. */
  headClassName?: string;
}) {
  if (rows.length === 0) {
    return empty ? <EmptyState>{empty}</EmptyState> : null;
  }
  const template = columns.map((c) => c.width ?? "minmax(0,1fr)").join(" ");
  const scrolls = scrollRows != null && rows.length > scrollRows;
  return (
    <div role="table" className="overflow-hidden rounded-[14px] border border-[var(--g-hairline)] bg-white/70">
     <div
        className={scrolls ? "activity-scroll" : undefined}
        style={
          scrolls
            ? ({
                "--scroll-rows": scrollRows,
                ...(rowHeight ? { "--row-h": `${rowHeight}px`, "--head-h": `${headHeight}px` } : {}),
              } as React.CSSProperties)
            : undefined
        }
        {...(scrolls ? { tabIndex: 0, role: "region", "aria-label": scrollLabel } : {})}
        data-scrolling={scrolls ? "true" : undefined}
      >
      {/* head (desktop) */}
      <div
        role="row"
        className={`hidden gap-[16px] border-b border-[var(--g-hairline)] px-[18px] py-[10px] md:grid ${
          headClassName ?? "bg-[#F6F6FB] text-[12px] font-semibold uppercase tracking-[0.04em] text-charcoal/50"
        } ${scrolls ? "sticky top-0 z-[2]" : ""}`}
        style={{ gridTemplateColumns: template }}
      >
        {columns.map((c) => (
          <span key={c.key} role="columnheader" className={c.numeric ? "text-end" : undefined}>
            {c.header}
          </span>
        ))}
      </div>
      <ul>
        {rows.map((row) => (
          <li
            key={rowKey(row)}
            role="row"
            className={`border-t border-[var(--g-hairline)] px-[16px] py-[13px] transition-colors duration-150 first:border-t-0 hover:bg-white/90 md:grid md:items-center md:gap-[16px] md:px-[18px] ${rowHeight ? "md:py-[6px]" : ""}`}
            style={{ gridTemplateColumns: template }}
          >
            {columns.map((c) => (
              <div key={c.key} role="cell" className={`min-w-0 ${c.className ?? ""}`}>
                {/* Column label only on mobile, where each row stacks */}
                <span className="mb-[2px] mt-[6px] block text-[11.5px] font-semibold uppercase tracking-[0.04em] text-charcoal/45 first:mt-0 md:hidden">
                  {c.header}
                </span>
                <span className={`block ${c.numeric ? "md:text-end" : ""}`}>{c.render(row)}</span>
              </div>
            ))}
          </li>
        ))}
      </ul>
     </div>
    </div>
  );
}

/**
 * Bounded scrolling wrapper for repeated activity lists that are not a
 * DataTable (task cards, audit entries): shows about `rows` rows, then
 * scrolls inside itself. The heading and filters stay outside it, and the
 * page keeps scrolling normally (no scroll trapping).
 */
export function ScrollList({
  rows = 6,
  rowHeight,
  count,
  label,
  className = "",
  children,
}: {
  /** Approximate number of rows visible before scrolling starts. */
  rows?: number;
  /** Height in px of one row including its gap; sizes the window so `rows` rows fit exactly. */
  rowHeight?: number;
  /** Number of records in the list: at or below `rows` nothing scrolls. */
  count: number;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const scrolls = count > rows;
  return (
    <div
      className={`${scrolls ? "activity-scroll activity-scroll-cards" : ""} ${className}`}
      style={scrolls ? ({ "--scroll-rows": rows, ...(rowHeight ? { "--row-h": `${rowHeight}px` } : {}) } as React.CSSProperties) : undefined}
      data-scrolling={scrolls ? "true" : undefined}
      {...(scrolls ? { tabIndex: 0, role: "region", "aria-label": label } : {})}
    >
      {children}
    </div>
  );
}

/**
 * Loading placeholder: a few shimmering skeleton rows (the label stays for
 * assistive technology and is shown small underneath).
 */
export function Spinner({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-live="polite" className="anim-fade py-[6px]">
      <div className="space-y-[10px]">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex items-center gap-[12px] rounded-[14px] border border-[var(--g-hairline)] bg-white/60 p-[14px]">
            <span className="skeleton h-[36px] w-[36px] shrink-0 rounded-[10px]" />
            <span className="flex-1 space-y-[8px]">
              <span className="skeleton block h-[11px]" style={{ width: `${62 - i * 12}%` }} />
              <span className="skeleton block h-[9px] w-[34%]" />
            </span>
          </div>
        ))}
      </div>
      <p className="mt-[10px] flex items-center justify-center gap-[6px] text-[13px] text-charcoal/50">
        <Loader2 className="h-[14px] w-[14px] animate-spin" /> {label}
      </p>
    </div>
  );
}

/** Calm, centred empty state for lists and tables. */
export function EmptyState({ children, icon }: { children: ReactNode; icon?: ReactNode }) {
  return (
    <div className="anim-fade flex flex-col items-center justify-center gap-[10px] rounded-[14px] border border-dashed border-[var(--g-line)] bg-white/40 px-[20px] py-[36px] text-center">
      {icon && <span className="icon-tile h-[40px] w-[40px] opacity-80">{icon}</span>}
      <p className="max-w-[460px] text-[14.5px] leading-relaxed text-charcoal/55">{children}</p>
    </div>
  );
}

/** "3h 09m" for an hour or more, otherwise "12m"; "—" for nothing. */
export function fmtMinutes(totalSec: number): string {
  if (!totalSec) return "—";
  const mins = Math.round(totalSec / 60);
  // Same clock face as the task screens, in the active language.
  return mins < 1 ? elapsedLabel(0) : durationLabel(mins);
}

/** Initial-letter tile, as used for staff in the existing dashboard. */
export function Initials({ name }: { name: string }) {
  return (
    <span className="flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-full bg-gradient-to-b from-[#EEF0F8] to-[#E1E4F0] text-[15px] font-bold text-charcoal/55 ring-1 ring-inset ring-white/80">
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}
