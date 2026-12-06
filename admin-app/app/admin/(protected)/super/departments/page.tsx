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
import { fmtDate, fmtClock } from "@/lib/data";

/**
 * Superadmin → Department Management. Create departments (unique names),
 * edit their name and description, delete them through the protected
 * two-step flow, and restore a deleted one. Deleted departments stay listed
 * with their history so it is always reachable.
 */

const COLUMNS: Column<Department>[] = [
  {
    key: "name",
    header: "Department",
    width: "minmax(0,1.8fr)",
    render: (d) => (
      <span className="block min-w-0">
        <span data-testid={`department-row-${d.id}`} className="block truncate text-[17px] font-bold text-charcoal">
          {d.name}
        </span>
        {d.description && (
          <span className="mt-[2px] line-clamp-2 text-[14px] leading-snug text-charcoal/55">
            {d.description}
          </span>
        )}
      </span>
    ),
  },
  {
    key: "admins",
    header: "Admins",
    width: "minmax(0,1.5fr)",
    render: (d) =>
      d.admins.length ? (
        <span className="block">
          <span className="block text-[15px] font-semibold text-charcoal">
            {d.admins.length} {d.admins.length === 1 ? "Admin" : "Admins"}
          </span>
          <span className="block truncate text-[13px] text-charcoal/60" title={d.admins.map((a) => a.email).join(", ")}>
            {d.admins.map((a) => a.email).join(", ")}
          </span>
        </span>
      ) : (
        <Badge tone="warning">No Admin yet</Badge>
      ),
  },
  { key: "staff", header: "Staff", width: "minmax(0,0.6fr)", numeric: true, render: (d) => d.staffActive },
  {
    key: "tasks",
    header: "Tasks",
    width: "minmax(0,0.8fr)",
    numeric: true,
    render: (d) => (
      <>
        {d.tasksTotal}
        {d.tasksActive > 0 && (
          <span className="ml-[6px] text-[13px] font-semibold text-accent">{d.tasksActive} live</span>
        )}
      </>
    ),
  },
];

const ACTIONS = (onEdit: (d: Department) => void, onDelete: (d: Department) => void): Column<Department> => ({
  key: "actions",
  header: "Actions",
  width: "215px",
  render: (d) => (
    <span className="flex items-center gap-[8px] md:justify-end">
      <button
        type="button"
        onClick={() => onEdit(d)}
        className="flex h-[40px] items-center gap-[7px] rounded-[10px] border border-[#D8DCE8] bg-white px-[13px] text-[14px] font-bold text-charcoal transition hover:bg-[#F7F8FC] active:scale-95"
      >
        <Pencil className="h-[15px] w-[15px]" strokeWidth={2.2} />
        Edit
      </button>
      <button
        type="button"
        aria-label={`Delete ${d.name}`}
        data-testid={`delete-department-${d.id}`}
        onClick={() => onDelete(d)}
        className="flex h-[40px] items-center gap-[7px] rounded-[10px] border border-[#F3C2C2] bg-[#FDEEEE] px-[13px] text-[14px] font-bold text-[#C21C12] transition hover:bg-[#FBDCDC] active:scale-95"
      >
        <Trash2 className="h-[15px] w-[15px]" strokeWidth={2.2} />
        Delete
      </button>
    </span>
  ),
});

const ARCHIVED_INFO: Column<Department>[] = [
  {
    key: "name",
    header: "Department",
    width: "minmax(0,1.6fr)",
    render: (d) => (
      <span className="block min-w-0">
        <span className="flex flex-wrap items-center gap-[8px] text-[17px] font-bold text-charcoal">
          {d.name}
          <Badge tone="neutral">Deleted</Badge>
        </span>
        <span className="mt-[2px] block text-[13px] text-charcoal/55">
          Deleted {d.archivedAt ? `${fmtDate(d.archivedAt)}, ${fmtClock(d.archivedAt)}` : ""}
        </span>
      </span>
    ),
  },
  {
    key: "history",
    header: "Historical data",
    width: "minmax(0,1.4fr)",
    render: (d) => (
      <span className="text-[14px] leading-snug text-charcoal/70">
        {d.tasksTotal} {d.tasksTotal === 1 ? "task" : "tasks"} kept
        {d.staffActive > 0 && ` · ${d.staffActive} staff still assigned`}
        {d.admins.length > 0 && ` · ${d.admins.length} ${d.admins.length === 1 ? "Admin" : "Admins"} still assigned`}
      </span>
    ),
  },
];

const ARCHIVED_ACTIONS = (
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
        View reports
      </button>
      <button
        type="button"
        onClick={() => onRestore(d)}
        className="flex h-[40px] items-center gap-[7px] rounded-[10px] border border-[#D8DCE8] bg-white px-[13px] text-[14px] font-bold text-charcoal transition hover:bg-[#F7F8FC] active:scale-95"
      >
        <RotateCcw className="h-[15px] w-[15px]" strokeWidth={2.2} />
        Restore
      </button>
    </span>
  ),
});

export default function SuperDepartmentsPage() {
  const router = useRouter();
  const { departments, departmentsState, refreshDepartments, setDepartmentFilter } = useAdminShell();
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
          <strong>{summary.name}</strong> was deleted. Its historical reports, recordings and
          transcriptions are kept and listed below under Deleted departments.
          {summary.movedTo && (
            <>
              {" "}
              {summary.movedAdmins + summary.movedStaff}{" "}
              {summary.movedAdmins + summary.movedStaff === 1 ? "member was" : "members were"} moved
              to <strong>{summary.movedTo.name}</strong>.
            </>
          )}
          {left > 0 && (
            <>
              {" "}
              {summary.remainingAdmins} {summary.remainingAdmins === 1 ? "Admin" : "Admins"} and{" "}
              {summary.remainingStaff} {summary.remainingStaff === 1 ? "staff member" : "staff members"}{" "}
              remain assigned to the deleted department. They have no access until you reassign them
              in <strong>Admins</strong> and <strong>Staff</strong>.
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
          crumb="Departments"
          title="Department Management"
          action={
            <Btn
              icon={<Plus className="h-[20px] w-[20px]" strokeWidth={2.4} />}
              onClick={() => setCreating(true)}
              data-testid="new-department"
            >
              New Department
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
            title="Departments"
            subtitle={active.length ? `${active.length} active` : undefined}
            action={
              <span className="flex items-center gap-[8px] rounded-full border border-[#E7E9F1] bg-[#F7F8FC] px-[16px] py-[7px] text-[15px] font-semibold text-charcoal">
                <Building2 className="h-[17px] w-[17px]" strokeWidth={2.2} />
                {active.length}
              </span>
            }
          >
            {departmentsState === "loading" ? (
              <Spinner label="Loading departments…" />
            ) : departmentsState === "error" ? (
              <div className="flex flex-col items-center gap-[12px] py-8">
                <Notice tone="error">Could not load departments.</Notice>
                <Btn size="md" variant="secondary" onClick={load}>
                  Retry
                </Btn>
              </div>
            ) : (
              <DataTable
                columns={[...COLUMNS, ACTIONS((d) => setEditing(d), (d) => setDeleting(d))]}
                rows={active}
                rowKey={(d) => d.id}
                empty="No departments yet. Create the first one with “New Department”."
              />
            )}
          </Card>
        </div>

        {archived.length > 0 && (
          <div className="mt-[18px]" data-testid="archived-departments">
            <Card
              icon={<History className="h-[24px] w-[24px]" strokeWidth={2.1} />}
              title="Deleted departments"
              subtitle="Kept for their history — reports, recordings and transcriptions remain available"
            >
              <DataTable
                columns={[
                  ...ARCHIVED_INFO,
                  ARCHIVED_ACTIONS(viewReports, (d) => setRestoring(d)),
                ]}
                rows={archived}
                rowKey={(d) => d.id}
                empty=""
              />
              <p className="mt-[16px] flex items-start gap-[10px] text-[14px] leading-relaxed text-charcoal/60">
                <FileText className="mt-[3px] h-[17px] w-[17px] shrink-0" strokeWidth={2} />
                <span>
                  A deleted department cannot be assigned to anyone. Members still shown as assigned
                  have no access until you move them to an active department.
                </span>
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
