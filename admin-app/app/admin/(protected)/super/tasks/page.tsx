export const dynamic = "force-dynamic";

import { Suspense } from "react";
import DailyTasksWorkspace from "@/components/daily-tasks/DailyTasksWorkspace";

/**
 * Superadmin → Daily Tasks. The Superadmin layout has verified the role;
 * the department filter chosen in the header decides the scope of every
 * request the page sends.
 */
export default function SuperTasksPage() {
  return (
    <Suspense fallback={null}>
      <DailyTasksWorkspace basePath="/admin/super/tasks" />
    </Suspense>
  );
}
