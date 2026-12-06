"use client";

import { Suspense, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import ReportsWorkspace from "@/components/ReportsWorkspace";
import { useAdminShell } from "@/components/AdminShell";

/**
 * /admin/super/reports — the same three-level workspace the Department Admin
 * uses (Reports → Staff Member → Task History → Individual Task Report),
 * across every department or narrowed to the department selected in the
 * filter bar. Staff names and task numbers are searched across all
 * departments in scope, including reports of removed staff and of deleted
 * departments.
 *
 * The selected department is the shell's filter, so it persists across
 * pages. A ?department= link (e.g. "View reports" on a deleted department)
 * selects that department; the workspace then carries it in its own URLs.
 */
function SuperReports() {
  const searchParams = useSearchParams();
  const { departmentFilter, filterReady, setDepartmentFilter } = useAdminShell();
  const urlDept = searchParams.get("department");

  useEffect(() => {
    if (!filterReady || !urlDept) return;
    const id = Number(urlDept);
    if (!Number.isInteger(id) || id <= 0) return;
    if (id !== departmentFilter) setDepartmentFilter(id);
  }, [filterReady, urlDept, departmentFilter, setDepartmentFilter]);

  // Render only once the stored selection is known, so the first load is
  // already for the right scope.
  if (!filterReady) return null;
  return (
    <ReportsWorkspace
      basePath="/admin/super/reports"
      departmentId={departmentFilter}
      superadmin
    />
  );
}

export default function SuperReportsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#F4F5FB] text-[15px] text-charcoal/60">
          <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading reports…
        </div>
      }
    >
      <SuperReports />
    </Suspense>
  );
}
