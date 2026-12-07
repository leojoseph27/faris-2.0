"use client";

import { useEffect, useState, type ReactNode } from "react";
import { CircleAlert, CircleCheck, Info, Loader2, X } from "lucide-react";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { durationLabel, elapsedLabel } from "@/lib/tickets";

/**
 * Small building blocks for the Superadmin console. Everything here is
 * drawn from the existing FARIS admin design system (navy header, violet
 * accent, charcoal text, 20px white cards, pill buttons) so the console
 * reads as part of the same product as the Department Admin dashboard.
 */

const ICON = "h-[17px] w-[17px]";

/* ------------------------------------------------------------------ */
/* Page frame                                                          */
/* ------------------------------------------------------------------ */

export function PageHeader({
  crumb,
  title,
  subtitle,
  action,
}: {
  crumb: string;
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
        className="flex flex-wrap items-center gap-[8px] text-[15px] text-charcoal"
      >
        <span>{t("navigation.superadminBreadcrumb")}</span>
        <span className="text-charcoal/40">/</span>
        <span className="text-charcoal/60">{crumb}</span>
      </nav>
      <div className="mt-[8px] flex flex-col gap-[14px] md:flex-row md:items-end md:justify-between">
        <div className="min-w-0">
          <h1 className="text-[28px] font-bold tracking-[-0.01em] text-charcoal md:text-[34px]">
            {title}
          </h1>
          {subtitle && (
            <p className="mt-[4px] max-w-[860px] text-[16px] leading-relaxed text-charcoal/75">
              {subtitle}
            </p>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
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
    <section
      className={`overflow-hidden rounded-[20px] border border-[#E7E9F1] bg-white shadow-[0_2px_10px_rgba(20,26,46,0.05)] ${className}`}
    >
      <div className="flex flex-col gap-[14px] p-[20px] md:flex-row md:items-center md:justify-between md:p-[24px] md:pb-[18px]">
        <div className="flex min-w-0 items-center gap-[16px]">
          {icon && (
            <span className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-[14px] bg-accent-soft text-accent">
              {icon}
            </span>
          )}
          <div className="min-w-0">
            <h2 className="text-[22px] font-bold tracking-[-0.01em] text-charcoal">{title}</h2>
            {subtitle && (
              <p className="mt-[2px] text-[16px] leading-snug text-charcoal/70">{subtitle}</p>
            )}
          </div>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className="border-t border-[#EEF0F6] p-[20px] md:p-[24px] md:pt-[20px]">{children}</div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Buttons, fields, notices, badges                                    */
/* ------------------------------------------------------------------ */

type Variant = "primary" | "secondary" | "danger" | "dangerOutline";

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
  size?: "md" | "lg";
  busy?: boolean;
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children">) {
  const base = "inline-flex items-center justify-center gap-[9px] font-bold transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-55 disabled:active:scale-100";
  const sizing = size === "lg" ? "h-[52px] px-[24px] text-[16px]" : "h-[42px] px-[16px] text-[14px]";
  const variants: Record<Variant, string> = {
    primary: "rounded-[12px] bg-accent text-white hover:bg-[#6b4be6]",
    secondary: "rounded-[12px] border border-[#D8DCE8] bg-white text-charcoal hover:bg-[#F7F8FC]",
    danger: "rounded-[12px] bg-[#E5231B] text-white hover:bg-[#c92017]",
    dangerOutline:
      "rounded-[12px] border border-[#F3C2C2] bg-[#FDEEEE] text-[#C21C12] hover:bg-[#FBDCDC]",
  };
  return (
    <button
      type="button"
      {...rest}
      className={`${base} ${sizing} ${variants[variant]} ${className}`}
    >
      {busy ? <Loader2 className="h-[18px] w-[18px] animate-spin" /> : icon}
      {children}
    </button>
  );
}

export const inputClass =
  "h-[48px] w-full rounded-[12px] border border-[#D8DCE8] bg-white px-[14px] text-[15px] text-charcoal placeholder:text-charcoal/35 focus:outline-none focus:ring-2 focus:ring-accent/40";

export const selectClass = `${inputClass} cursor-pointer appearance-none`;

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
      <label htmlFor={htmlFor} className="mb-[6px] block text-[15px] font-bold text-charcoal">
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
        <p role="alert" className="mt-[6px] text-[13px] font-semibold text-[#B42318]">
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
  success: { box: "bg-[#E9F9EE] text-[#15803D]", icon: <CircleCheck className={ICON} strokeWidth={2.2} />, label: "Success" },
  error: { box: "bg-[#FFEBEB] text-[#C21C12]", icon: <CircleAlert className={ICON} strokeWidth={2.2} />, label: "Error" },
  info: { box: "bg-accent-soft text-[#5B3FD1]", icon: <Info className={ICON} strokeWidth={2.2} />, label: "Information" },
  warning: { box: "bg-[#FDEBC8] text-[#B45309]", icon: <CircleAlert className={ICON} strokeWidth={2.2} />, label: "Warning" },
};

export function Notice({ tone = "info", children }: { tone?: Tone; children: ReactNode }) {
  const t = TONE[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`flex items-start gap-[10px] rounded-[12px] px-[14px] py-[11px] text-[14px] font-semibold leading-relaxed ${t.box}`}>
      <span className="mt-[2px] shrink-0">{t.icon}</span>
      <span className="min-w-0">{children}</span>
    </div>
  );
}

/** Small pill tag. */
export function Badge({ tone = "neutral", children }: { tone?: "neutral" | Tone; children: ReactNode }) {
  const cls: Record<string, string> = {
    neutral: "bg-[#EEF0F6] text-charcoal/70",
    success: "bg-[#DDF5E5] text-[#15803D]",
    error: "bg-[#FDEEEE] text-[#C21C12]",
    info: "bg-accent-soft text-accent",
    warning: "bg-[#FDEBC8] text-[#B45309]",
  };
  return (
    <span className={`inline-flex items-center gap-[6px] rounded-full px-[11px] py-[4px] text-[13px] font-semibold ${cls[tone]}`}>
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
      className="fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-black/50 p-[24px] backdrop-blur-sm"
      onMouseDown={(e) => {
        if (busy || e.target !== e.currentTarget) return;
        onClose();
      }}
    >
      <div
        className={`w-full rounded-[24px] bg-white p-[24px] shadow-[0_16px_50px_rgba(20,26,46,0.30)] md:p-[28px] ${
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
      <h2 className="text-[22px] font-bold leading-snug text-charcoal">{title}</h2>
      <button
        type="button"
        aria-label={t("common.close")}
        onClick={onClose}
        disabled={busy}
        className="flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-full border border-[#E4E6F0] text-charcoal/60 transition hover:border-[#c9cdda] disabled:opacity-40"
      >
        <X className="h-[20px] w-[20px]" strokeWidth={2.2} />
      </button>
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
      className="h-[36px] shrink-0 rounded-[10px] border border-accent/50 bg-white px-[12px] text-[13px] font-bold text-accent transition hover:bg-accent-soft active:scale-95"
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
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string | number;
  empty: ReactNode;
}) {
  if (rows.length === 0) {
    return <p className="py-10 text-center text-[15px] text-charcoal/55">{empty}</p>;
  }
  const template = columns.map((c) => c.width ?? "minmax(0,1fr)").join(" ");
  return (
    <div className="overflow-hidden rounded-[14px] border border-[#EEF0F6]">
      {/* head (desktop) */}
      <div
        role="row"
        className="hidden gap-[16px] bg-[#ECE9F9] px-[18px] py-[12px] text-[13px] font-bold uppercase tracking-[0.02em] text-charcoal md:grid"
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
            className="border-t border-[#EEF0F6] bg-white px-[18px] py-[14px] first:border-t-0 md:grid md:items-center md:gap-[16px]"
            style={{ gridTemplateColumns: template }}
          >
            {columns.map((c) => (
              <div key={c.key} role="cell" className={`min-w-0 ${c.className ?? ""}`}>
                {/* Column label only on mobile, where each row stacks */}
                <span className="mb-[2px] block text-[12px] font-bold uppercase tracking-[0.02em] text-charcoal/45 md:hidden">
                  {c.header}
                </span>
                <span className={`block ${c.numeric ? "md:text-end" : ""}`}>{c.render(row)}</span>
              </div>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <p className="flex items-center justify-center gap-2 py-10 text-[15px] text-charcoal/60" role="status">
      <Loader2 className="h-5 w-5 animate-spin" /> {label}
    </p>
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
    <span className="flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-[12px] bg-[#ECEEF6] text-[18px] font-bold text-charcoal/50">
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}
