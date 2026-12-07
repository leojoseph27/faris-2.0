"use client";

import type { Report } from "@/lib/data";
import { useAdminI18n } from "@/components/AdminI18nProvider";

/**
 * Task status for the reports workspace, in the order the admin thinks
 * about them: an executed session is In Progress / Completed (with the
 * ticket's own status taking over when it says something sharper, e.g.
 * a Cancelled ticket behind an old session), and an assignment that was
 * never started carries its stored ticket status verbatim.
 */
export type TaskStatus =
  | "scheduled"
  | "in_progress"
  | "completed"
  | "delayed"
  | "overdue"
  | "cancelled";

export function taskStatusOf(r: Report): TaskStatus {
  if (r.isAssignment) {
    const s = r.ticketStatus as TaskStatus | null;
    return s ?? "scheduled";
  }
  if (r.status === "completed") return "completed";
  // A live session with a stored ticket status that is no longer merely
  // "in_progress" (delayed / overdue) keeps that sharper status.
  const s = r.ticketStatus as TaskStatus | null;
  if (s === "delayed" || s === "overdue" || s === "cancelled") return s;
  return "in_progress";
}

const LABEL_KEYS: Record<TaskStatus, string> = {
  scheduled: "statuses.scheduledStatus",
  in_progress: "statuses.inProgressStatus",
  completed: "statuses.completedStatus",
  delayed: "statuses.delayedStatus",
  overdue: "statuses.overdueStatus",
  cancelled: "statuses.cancelledStatus",
};

/** Muted chips in the app's palette — soft backgrounds, dark readable text. */
const STYLES: Record<TaskStatus, string> = {
  scheduled: "bg-[#14182E]/[0.055] text-charcoal/70 ring-[#14182E]/[0.06]",
  in_progress: "bg-[#E6EFFC] text-[#1D5FBF] ring-[#1D5FBF]/15",
  completed: "bg-[#E3F6EA] text-[#13773A] ring-[#15803D]/15",
  delayed: "bg-[#FDF0D5] text-[#9A4A07] ring-[#B45309]/15",
  overdue: "bg-[#FDECEC] text-[#B42318] ring-[#C21C12]/15",
  cancelled: "bg-[#14182E]/[0.04] text-charcoal/50 ring-[#14182E]/[0.05]",
};

export default function TaskStatusBadge({ status }: { status: TaskStatus }) {
  const { t } = useAdminI18n();
  return (
    <span
      data-testid={`task-status-${status}`}
      className={`inline-flex shrink-0 items-center gap-[5px] rounded-full px-[9px] py-[2px] text-[12px] font-semibold ring-1 ring-inset ${STYLES[status]}`}
    >
      {t(LABEL_KEYS[status])}
    </span>
  );
}
