export const dynamic = "force-dynamic";

import { Suspense } from "react";
import DailyTasksWorkspace from "@/components/daily-tasks/DailyTasksWorkspace";

/**
 * Admin → Daily Tasks. The session is verified by the protected layout;
 * which tickets the page may load is decided by the backend on every
 * request. The Superadmin is moved on to the Superadmin page, which
 * carries the department filter.
 */
export default function AdminTasksPage() {
  return (
    <Suspense fallback={null}>
      <DailyTasksWorkspace basePath="/admin/tasks" />
    </Suspense>
  );
}
