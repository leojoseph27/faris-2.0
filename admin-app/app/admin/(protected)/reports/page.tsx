"use client";

import { Suspense } from "react";
import ReportsWorkspace from "@/components/ReportsWorkspace";
import LoadingScreen from "@/components/LoadingScreen";

/**
 * /admin/reports — three-level reports workspace for the Department Admin:
 * Reports → Staff Member → Task History → Individual Task Report.
 *
 * The page itself sends no department: the backend scopes everything to the
 * signed-in Admin's own department on every request. (Since migration 007
 * the workspace is shared with the Superadmin, who passes a department
 * filter — see /admin/super/reports.)
 */
export default function AdminReportsPage() {
  return (
    <Suspense
      fallback={<LoadingScreen />}
    >
      <ReportsWorkspace basePath="/admin/reports" />
    </Suspense>
  );
}
