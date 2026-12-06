"use client";

import { Suspense } from "react";
import { Loader2 } from "lucide-react";
import ReportsWorkspace from "@/components/ReportsWorkspace";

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
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#F4F5FB] text-[15px] text-charcoal/60">
          <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading reports…
        </div>
      }
    >
      <ReportsWorkspace basePath="/admin/reports" />
    </Suspense>
  );
}
