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
  const { t } = useAdminI18n();

  const active = departments.filter((d) => d.status === "active");
  const archived = departments.filter((d) => d.status === "archived");

  return (
    <label className="relative flex h-[38px] min-w-0 shrink items-center">
      <Building2
        className="pointer-events-none absolute start-[11px] h-[15px] w-[15px] text-charcoal/50"
        strokeWidth={2.1}
      />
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
        className="field h-[38px] w-full max-w-[240px] rounded-[11px] ps-[32px] text-[13.5px] font-semibold"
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
