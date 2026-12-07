"use client";

import { Building2 } from "lucide-react";
import { useAdminShell } from "@/components/AdminShell";
import { useAdminI18n } from "@/components/AdminI18nProvider";

/**
 * Department filter for the Superadmin console.
 *
 * "All Departments" shows organisation-wide information; choosing a
 * department narrows the overview, reports, staff and admin lists to it.
 * The selection is kept by the shell, so it stays applied while moving
 * between pages and after a reload, and can be returned to "All
 * Departments" at any time. Archived departments stay selectable so their
 * historical reports remain reachable.
 */
export default function DepartmentFilter() {
  const { departments, departmentsState, departmentFilter, filterReady, setDepartmentFilter } =
    useAdminShell();
  const { t, rtl } = useAdminI18n();

  const active = departments.filter((d) => d.status === "active");
  const archived = departments.filter((d) => d.status === "archived");

  return (
    <label className="flex h-[38px] shrink-0 items-center gap-[8px] rounded-[10px] border border-white/20 bg-white/10 ps-[12px] pe-[6px] text-white transition focus-within:border-white/50">
      <Building2 className="h-[16px] w-[16px] shrink-0 text-white/75" strokeWidth={2} />
      <span className="sr-only">{t("filters.filterByDepartment")}</span>
      <select
        aria-label={t("filters.filterByDepartment")}
        data-testid="department-filter"
        value={departmentFilter == null ? "all" : String(departmentFilter)}
        disabled={!filterReady || departmentsState !== "ready"}
        onChange={(e) => {
          const v = e.target.value;
          setDepartmentFilter(v === "all" ? null : Number(v));
        }}
        className="h-full min-w-0 max-w-[240px] cursor-pointer appearance-none bg-transparent pe-[18px] text-[14px] font-semibold text-white focus:outline-none disabled:cursor-default disabled:text-white/60"
        style={{
          backgroundImage:
            "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='2.5'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")",
          backgroundRepeat: "no-repeat",
          backgroundPosition: rtl ? "left 4px center" : "right 4px center",
        }}
      >
        <option value="all" className="text-charcoal">
          {t("staff.allDepartmentsTitle")}
        </option>
        {/* Active departments are listed flat: an <optgroup> header would
            render an extra, non-selectable "Departments" row between
            "All Departments" and the real options. */}
        {active.map((d) => (
          <option key={d.id} value={String(d.id)} className="text-charcoal">
            {d.name}
          </option>
        ))}
        {archived.length > 0 && (
          <optgroup label={t("staff.deletedHistoryOnly")} className="text-charcoal">
            {archived.map((d) => (
              <option key={d.id} value={String(d.id)} className="text-charcoal">
                {t("staff.deletedDepartmentOption", { name: d.name })}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </label>
  );
}
