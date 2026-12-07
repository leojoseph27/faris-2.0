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
  scheduled: "bg-[#EEF0F6] text-charcoal/70",
  in_progress: "bg-[#E3EEFB] text-[#1D5FBF]",
  completed: "bg-[#E5F5EC] text-[#1B7A46]",
  delayed: "bg-[#FDEBC8] text-[#B45309]",
  overdue: "bg-[#FDEEEE] text-[#B42318]",
  cancelled: "bg-[#F1F1F4] text-charcoal/50",
};

export default function TaskStatusBadge({ status }: { status: TaskStatus }) {
  const { t } = useAdminI18n();
  return (
    <span
      data-testid={`task-status-${status}`}
      className={`inline-flex shrink-0 items-center gap-[5px] rounded-full px-[10px] py-[2px] text-[12px] font-bold ${STYLES[status]}`}
    >
      {t(LABEL_KEYS[status])}
    </span>
  );
}
