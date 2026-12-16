"use client";

import { Suspense } from "react";
import InspectionReportsList from "@/components/InspectionReportsList";
import LoadingScreen from "@/components/LoadingScreen";
import { useAdminShell } from "@/components/AdminShell";

/**
 * /admin/super/inspections — Maintenance Inspection Reports for the
 * Superadmin: every department, or the one chosen in the shell's filter.
 */
function SuperInspections() {
  const { departmentFilter, filterReady } = useAdminShell();
  if (!filterReady) return null;
  return <InspectionReportsList basePath="/admin/super/inspections" departmentId={departmentFilter} superadmin />;
}

export default function SuperInspectionsPage() {
  return (
    <Suspense fallback={<LoadingScreen />}>
      <SuperInspections />
    </Suspense>
  );
}
