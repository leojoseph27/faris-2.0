"use client";

import { Suspense } from "react";
import { Loader2 } from "lucide-react";
import ReportsWorkspace from "@/components/ReportsWorkspace";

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
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#F4F5FB] text-[15px] text-charcoal/60">
          <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading reports…
        </div>
      }
    >
      <ReportsWorkspace basePath="/admin/dashboard" />
    </Suspense>
  );
}
