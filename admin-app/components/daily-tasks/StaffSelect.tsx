"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import type { Department } from "@/lib/api";
import type { StaffCheckin } from "@/lib/tickets";
import { inputClass, selectClass } from "@/components/super/SuperUI";
import { useAdminI18n } from "@/components/AdminI18nProvider";

/**
 * Chooses the staff member a task is assigned to. The search box sits on
 * top; under it the members whose name matches. For the Superadmin a
 * department filter narrows the list first.
 *
 * The list is the scope's active staff: a Department Admin is offered their
 * own department only — the server decides what that is.
 */
export default function StaffSelect({
  id,
  staff,
  departments,
  departmentFilter,
  onDepartmentFilter,
  value,
  onChange,
  disabled,
  invalid,
}: {
  id: string;
  staff: StaffCheckin[];
  /** Every department; empty for a Department Admin. */
  departments: Department[];
  /** Superadmin only: department of the members offered (null: all). */
  departmentFilter?: number | null;
  onDepartmentFilter?: (id: number | null) => void;
  value: number | null;
  onChange: (id: number | null) => void;
  disabled?: boolean;
  /** The member is still missing after a refused save. */
  invalid?: boolean;
}) {
  const { t } = useAdminI18n();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const selected = staff.find((s) => s.userId === value) ?? null;
  const filter = departmentFilter ?? null;
  const severalDepartments = new Set(staff.map((s) => s.departmentId)).size > 1;

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return staff.filter(
      (s) => (filter == null || s.departmentId === filter) && (!q || s.name.toLowerCase().includes(q)),
    );
  }, [staff, query, filter]);

  useEffect(() => setActive(0), [query, filter, open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const pick = (id: number) => {
    onChange(id);
    setOpen(false);
  };

  return (
    <div ref={ref} className="relative">
      {departments.length > 0 && onDepartmentFilter && (
        <select
          aria-label={t("checkins.departmentOfStaffAria")}
          data-testid="ticket-staff-department"
          value={filter == null ? "all" : String(filter)}
          disabled={disabled}
          onChange={(e) => onDepartmentFilter(e.target.value === "all" ? null : Number(e.target.value))}
          className={`${selectClass} mb-[8px] h-[42px] text-[14px] font-semibold`}
        >
          <option value="all">{t("staff.allDepartments")}</option>
          {departments.map((d) => (
            <option key={d.id} value={String(d.id)}>
              {d.status === "archived" ? t("staff.deletedDepartmentOption", { name: d.name }) : d.name}
            </option>
          ))}
        </select>
      )}

      <div className="relative">
        <Search className="pointer-events-none absolute start-[14px] top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-charcoal/45" strokeWidth={2.2} />
        <input
          id={id}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          aria-controls={`${id}-list`}
          aria-invalid={Boolean(invalid)}
          autoComplete="off"
          data-testid="ticket-staff-search"
          placeholder={t("checkins.searchStaffPlaceholder")}
          disabled={disabled}
          value={open ? query : (selected?.name ?? "")}
          onFocus={() => {
            setQuery("");
            setOpen(true);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (!open && ["ArrowDown", "ArrowUp"].includes(e.key)) {
              setOpen(true);
              return;
            }
            if (!open) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((i) => Math.min(i + 1, shown.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              const member = shown[active];
              if (member) pick(member.userId);
            } else if (e.key === "Escape") {
              setOpen(false);
            }
          }}
          className={`${inputClass} ps-[42px] font-semibold ${invalid ? "border-[#B42318]" : ""}`}
        />
      </div>

      {open && (
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label={t("checkins.staffMembersAria")}
          data-testid="ticket-staff-list"
          className="absolute inset-x-0 z-[65] mt-[6px] max-h-[260px] overflow-y-auto rounded-[14px] border border-[var(--g-line)] bg-white py-[6px] shadow-[0_18px_50px_rgba(20,26,46,0.18)]"
        >
          {shown.length === 0 ? (
            <li className="px-[16px] py-[12px] text-[14px] text-charcoal/55">
              {staff.length === 0 ? t("checkins.noStaffAssignable") : t("checkins.noStaffOfThatName")}
            </li>
          ) : (
            shown.map((member, i) => (
              <li
                key={member.userId}
                role="option"
                aria-selected={member.userId === value}
                data-testid="ticket-staff-option"
                data-user-id={member.userId}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => {
                  // Before the input loses focus and the list closes.
                  e.preventDefault();
                  pick(member.userId);
                }}
                className={`flex cursor-pointer items-center justify-between gap-[12px] px-[16px] py-[10px] text-[15px] ${
                  i === active ? "bg-accent-soft" : ""
                } ${member.userId === value ? "font-bold text-accent" : "text-charcoal"}`}
              >
                <span className="min-w-0 truncate">{member.name}</span>
                {severalDepartments && member.departmentName && (
                  <span className="shrink-0 text-[13px] text-charcoal/50">{member.departmentName}</span>
                )}
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
