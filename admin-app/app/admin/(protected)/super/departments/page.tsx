"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Building2,
  FileText,
  History,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import Sidebar from "@/components/Sidebar";
import { useAdminShell } from "@/components/AdminShell";
import {
  Badge,
  Btn,
  Card,
  DataTable,
  Notice,
  PageHeader,
  Spinner,
  type Column,
} from "@/components/super/SuperUI";
import {
  DeleteDepartmentDialog,
  DepartmentFormDialog,
  RestoreDepartmentDialog,
} from "@/components/super/DepartmentDialogs";
import type { ArchiveSummary, Department } from "@/lib/api";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import type { AdminT } from "@/lib/i18n";
import { fmtDate, fmtClock } from "@/lib/data";

/**
 * Superadmin → Department Management. Create departments (unique names),
 * edit their name and description, delete them through the protected
 * two-step flow, and restore a deleted one. Deleted departments stay listed
 * with their history so it is always reachable.
 */

const columns = (t: AdminT): Column<Department>[] => [
  {
    key: "name",
    header: t("common.department"),
    width: "minmax(0,1.8fr)",
    render: (d) => (
      <span className="block min-w-0">
        <span data-testid={`department-row-${d.id}`} className="block truncate text-[17px] font-bold text-charcoal">
          {d.name}
        </span>
        {d.description && (
          <span dir="auto" className="mt-[2px] line-clamp-2 text-[14px] leading-snug text-charcoal/55">
            {d.description}
          </span>
        )}
      </span>
    ),
  },
  {
    key: "admins",
    header: t("navigation.admins"),
    width: "minmax(0,1.5fr)",
    render: (d) =>
      d.admins.length ? (
        <span className="block">
          <span className="block text-[15px] font-semibold text-charcoal">
            {d.admins.length} {d.admins.length === 1 ? t("navigation.adminBreadcrumb") : t("navigation.admins")}
          </span>
          <span className="block truncate text-[13px] text-charcoal/60" title={d.admins.map((a) => a.email).join(", ")}>
            {d.admins.map((a) => a.email).join(", ")}
          </span>
        </span>
      ) : (
        <Badge tone="warning">{t("statuses.noAdminYet")}</Badge>
      ),
  },
  { key: "staff", header: t("navigation.staff"), width: "minmax(0,0.6fr)", numeric: true, render: (d) => d.staffActive },
  {
    key: "tasks",
    header: t("tasks.tasksTitle"),
    width: "minmax(0,0.8fr)",
    numeric: true,
    render: (d) => (
      <>
        {d.tasksTotal}
        {d.tasksActive > 0 && (
          <span className="ms-[6px] text-[13px] font-semibold text-accent">{t("departments.liveCount", { count: d.tasksActive })}</span>
        )}
      </>
    ),
  },
];

const actions = (t: AdminT, onEdit: (d: Department) => void, onDelete: (d: Department) => void): Column<Department> => ({
  key: "actions",
  header: t("common.actions"),
  width: "215px",
  render: (d) => (
    <span className="flex items-center gap-[8px] md:justify-end">
      <button
        type="button"
        onClick={() => onEdit(d)}
        className="flex h-[40px] items-center gap-[7px] rounded-[10px] border border-[#D8DCE8] bg-white px-[13px] text-[14px] font-bold text-charcoal transition hover:bg-[#F7F8FC] active:scale-95"
      >
        <Pencil className="h-[15px] w-[15px]" strokeWidth={2.2} />
        {t("common.edit")}
      </button>
      <button
        type="button"
        aria-label={t("departments.deleteNameAria", { name: d.name })}
        data-testid={`delete-department-${d.id}`}
        onClick={() => onDelete(d)}
        className="flex h-[40px] items-center gap-[7px] rounded-[10px] border border-[#F3C2C2] bg-[#FDEEEE] px-[13px] text-[14px] font-bold text-[#C21C12] transition hover:bg-[#FBDCDC] active:scale-95"
      >
        <Trash2 className="h-[15px] w-[15px]" strokeWidth={2.2} />
        {t("common.delete")}
      </button>
    </span>
  ),
});

const archivedInfo = (t: AdminT): Column<Department>[] => [
  {
    key: "name",
    header: t("common.department"),
    width: "minmax(0,1.6fr)",
    render: (d) => (
      <span className="block min-w-0">
        <span className="flex flex-wrap items-center gap-[8px] text-[17px] font-bold text-charcoal">
          {d.name}
          <Badge tone="neutral">{t("statuses.deleted")}</Badge>
        </span>
        <span className="mt-[2px] block text-[13px] text-charcoal/55">
          {d.archivedAt
            ? t("common.deletedOn", { date: t("common.dateAtTime", { date: fmtDate(d.archivedAt), time: fmtClock(d.archivedAt) }) })
            : t("statuses.deleted")}
        </span>
      </span>
    ),
  },
  {
    key: "history",
    header: t("departments.historicalData"),
    width: "minmax(0,1.4fr)",
    render: (d) => (
      <span className="text-[14px] leading-snug text-charcoal/70">
        {d.tasksTotal === 1 ? t("departments.tasksKeptOne") : t("departments.tasksKept", { count: d.tasksTotal })}
        {d.staffActive > 0 && ` ${t("departments.staffActiveNote", { count: d.staffActive })}`}
        {d.admins.length > 0 && ` ${t("departments.adminsStillAssigned", { count: d.admins.length })}`}
      </span>
    ),
  },
];

const archivedActions = (
  t: AdminT,
  onViewReports: (d: Department) => void,
  onRestore: (d: Department) => void,
): Column<Department> => ({
  key: "actions",
  header: "",
  width: "minmax(0,1.6fr)",
  render: (d) => (
    <span className="flex flex-wrap items-center gap-[8px]">
      <button
        type="button"
        onClick={() => onViewReports(d)}
        className="flex h-[40px] items-center gap-[7px] rounded-[10px] border border-accent/50 bg-white px-[13px] text-[14px] font-bold text-accent transition hover:bg-accent-soft active:scale-95"
      >
        <History className="h-[15px] w-[15px]" strokeWidth={2.2} />
        {t("common.viewReports")}
      </button>
      <button
        type="button"
        onClick={() => onRestore(d)}
        className="flex h-[40px] items-center gap-[7px] rounded-[10px] border border-[#D8DCE8] bg-white px-[13px] text-[14px] font-bold text-charcoal transition hover:bg-[#F7F8FC] active:scale-95"
      >
        <RotateCcw className="h-[15px] w-[15px]" strokeWidth={2.2} />
        {t("common.restore")}
      </button>
    </span>
  ),
});

export default function SuperDepartmentsPage() {
  const router = useRouter();
  const { departments, departmentsState, refreshDepartments, setDepartmentFilter } = useAdminShell();
  const { t, tn } = useAdminI18n();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Department | null>(null);
  const [deleting, setDeleting] = useState<Department | null>(null);
  const [restoring, setRestoring] = useState<Department | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "info"; text: React.ReactNode } | null>(null);

  // The shell already loads the list; re-fetch on mount and after changes.
  const load = useCallback(() => void refreshDepartments(), [refreshDepartments]);
  useEffect(() => {
    load();
  }, [load]);

  const active = departments.filter((d) => d.status === "active");
  const archived = departments.filter((d) => d.status === "archived");

  /** A deleted department's history: select it in the filter and open Reports. */
  function viewReports(d: Department) {
    setDepartmentFilter(d.id);
    router.push("/admin/super/reports");
  }

  function deleted(summary: ArchiveSummary) {
    setDeleting(null);
    const left = summary.remainingAdmins + summary.remainingStaff;
    setMessage({
      tone: left > 0 ? "info" : "success",
      text: (
        <>
          {tn("departments.wasDeletedHistoryKept", { name: <strong>{summary.name}</strong> })}
          {summary.movedTo && (
            <>
              {" "}
              {summary.movedAdmins + summary.movedStaff === 1
                ? t("departments.memberWasMoved", { count: summary.movedAdmins + summary.movedStaff, department: summary.movedTo.name })
                : t("departments.membersWereMoved", { count: summary.movedAdmins + summary.movedStaff, department: summary.movedTo.name })}
            </>
          )}
          {left > 0 && (
            <>
              {" "}
              {tn("departments.remainingAssigned", {
                admins: summary.remainingAdmins,
                staff: summary.remainingStaff,
                adminsLink: <strong>{t("navigation.admins")}</strong>,
                staffLink: <strong>{t("navigation.staff")}</strong>,
              })}
            </>
          )}
        </>
      ),
    });
  }

  return (
    <div className="min-h-screen bg-[#F4F5FB]">
      <Sidebar />
      <div className="mx-auto max-w-[1560px] px-[16px] pb-[32px] pt-[22px] md:px-[34px]">
        <PageHeader
          crumb={t("navigation.departments")}
          title={t("dashboard.departmentManagementTitle")}
          action={
            <Btn
              icon={<Plus className="h-[20px] w-[20px]" strokeWidth={2.4} />}
              onClick={() => setCreating(true)}
              data-testid="new-department"
            >
              {t("departments.newDepartment")}
            </Btn>
          }
        />

        {message && (
          <div className="mt-[18px]">
            <Notice tone={message.tone}>{message.text}</Notice>
          </div>
        )}

        <div className="mt-[18px]">
          <Card
            icon={<Building2 className="h-[24px] w-[24px]" strokeWidth={2.1} />}
            title={t("navigation.departments")}
            subtitle={active.length ? t("dashboard.activeCount", { count: active.length }) : undefined}
            action={
              <span className="flex items-center gap-[8px] rounded-full border border-[#E7E9F1] bg-[#F7F8FC] px-[16px] py-[7px] text-[15px] font-semibold text-charcoal">
                <Building2 className="h-[17px] w-[17px]" strokeWidth={2.2} />
                {active.length}
              </span>
            }
          >
            {departmentsState === "loading" ? (
              <Spinner label={t("common.loadingDepartments")} />
            ) : departmentsState === "error" ? (
              <div className="flex flex-col items-center gap-[12px] py-8">
                <Notice tone="error">{t("departments.couldNotLoadDepartments")}</Notice>
                <Btn size="md" variant="secondary" onClick={load}>
                  {t("common.retry")}
                </Btn>
              </div>
            ) : (
              <DataTable
                columns={[...columns(t), actions(t, (d) => setEditing(d), (d) => setDeleting(d))]}
                rows={active}
                rowKey={(d) => d.id}
                empty={t("departments.noDepartmentsCreateFirst")}
              />
            )}
          </Card>
        </div>

        {archived.length > 0 && (
          <div className="mt-[18px]" data-testid="archived-departments">
            <Card
              icon={<History className="h-[24px] w-[24px]" strokeWidth={2.1} />}
              title={t("departments.deletedDepartmentsTitle")}
              subtitle={t("departments.deletedDepartmentsSubtitle")}
            >
              <DataTable
                columns={[
                  ...archivedInfo(t),
                  archivedActions(t, viewReports, (d) => setRestoring(d)),
                ]}
                rows={archived}
                rowKey={(d) => d.id}
                empty=""
              />
              <p className="mt-[16px] flex items-start gap-[10px] text-[14px] leading-relaxed text-charcoal/60">
                <FileText className="mt-[3px] h-[17px] w-[17px] shrink-0" strokeWidth={2} />
                <span>{t("departments.deletedCannotAssignNote")}</span>
              </p>
            </Card>
          </div>
        )}
      </div>

      {creating && (
        <DepartmentFormDialog
          department={null}
          onClose={() => setCreating(false)}
          onSaved={(text) => {
            setCreating(false);
            setMessage({ tone: "success", text });
            load();
          }}
        />
      )}
      {editing && (
        <DepartmentFormDialog
          department={editing}
          onClose={() => setEditing(null)}
          onSaved={(text) => {
            setEditing(null);
            setMessage({ tone: "success", text });
            load();
          }}
        />
      )}
      {deleting && (
        <DeleteDepartmentDialog
          department={deleting}
          onClose={() => setDeleting(null)}
          onDone={deleted}
        />
      )}
      {restoring && (
        <RestoreDepartmentDialog
          department={restoring}
          onClose={() => setRestoring(null)}
          onSaved={(text) => {
            setRestoring(null);
            setMessage({ tone: "success", text });
            load();
          }}
        />
      )}
    </div>
  );
}
