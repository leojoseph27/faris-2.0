"use client";

import { Suspense } from "react";
import ReportsWorkspace from "@/components/ReportsWorkspace";
import LoadingScreen from "@/components/LoadingScreen";

/**
 * /admin/dashboard — the department admin's Reports screen (the sidebar
 * aliases /admin/reports here). Renders the same three-level staff-first
 * workspace as every Reports entry point:
 *   Reports → Staff Member → Task History → Individual Task Report.
 *
 * The page sends no department: the backend scopes everything to the
 * signed-in Admin's own department on every request. Search, the date
 * range and back navigation live inside the shared workspace, exactly as
 * on /admin/reports and /admin/super/reports.
 */
export default function ReportsPage() {
  return (
    <Suspense
      fallback={<LoadingScreen />}
    >
      <ReportsWorkspace basePath="/admin/dashboard" />
    </Suspense>
  );
}
