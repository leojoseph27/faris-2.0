"use client";

import { peek } from "@/lib/apiCache";
import { useCallback, useEffect, useState } from "react";
import { KeyRound, Plus, ShieldCheck, UserCog } from "lucide-react";
import Sidebar from "@/components/Sidebar";
import { useAdminShell } from "@/components/AdminShell";
import {
  Btn,
  Card,
  DataTable,
  Modal,
  ModalHeader,
  Notice,
  PageHeader,
  Spinner,
  selectClass,
  type Column,
} from "@/components/super/SuperUI";
import {
  AdminFormDialog,
  AdminStatusBadges,
  ResetPasswordDialog,
} from "@/components/super/AdminDialogs";
import { ApiError, fetchAdmins,
  adminsKey, updateAdmin, type AdminAccount } from "@/lib/api";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { fmtDate } from "@/lib/data";

/**
 * Superadmin → Admin Management. Create Department Admins (several may share
 * one department), move an Admin to another department, activate or
 * deactivate the account, and reset a forgotten password. Existing
 * passwords are never shown; a reset issues a temporary password once.
 */

export default function SuperAdminsPage() {
  const { departmentFilter, filterReady, departments, refreshDepartments } = useAdminShell();
  const { t, tn } = useAdminI18n();
  const [admins, setAdmins] = useState<AdminAccount[]>([]);
  const [state, setState] = useState<"loading" | "error" | "ready">("loading");
  const [creating, setCreating] = useState(false);
  const [resetting, setResetting] = useState<AdminAccount | null>(null);
  const [deactivating, setDeactivating] = useState<AdminAccount | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "info"; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(async () => {
    // Revisit: show the last list at once; the request below refreshes it.
    const seen = peek<AdminAccount[]>(adminsKey);
    if (seen) {
      setAdmins(seen);
      setState("ready");
    }
    try {
      setAdmins(await fetchAdmins());
      setState("ready");
    } catch (e) {
      setState("error");
      setError(e instanceof ApiError ? e.message : t("errors.couldNotReachServer"));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const activeDepartments = departments.filter((d) => d.status === "active");
  // "All Departments" lists everyone; a selected department narrows to it.
  const shown =
    filterReady && departmentFilter != null
      ? admins.filter((a) => a.departmentId === departmentFilter)
      : admins;

  /** Apply a change to one Admin and reflect it in the list immediately. */
  async function patch(admin: AdminAccount, input: { departmentId?: number; isActive?: boolean }) {
    setBusyId(admin.id);
    setError(null);
    try {
      const updated = await updateAdmin(admin.id, input);
      setAdmins((list) => list.map((a) => (a.id === admin.id ? updated : a)));
      // Replace any earlier notice about this Admin with what was just done.
      if (input.isActive && !admin.isActive) {
        setMessage({ tone: "success", text: t("admins.adminActivated", { email: admin.email }) });
      } else if (input.departmentId !== undefined && input.departmentId !== admin.departmentId) {
        setMessage({
          tone: "success",
          text: t("admins.adminDepartmentChanged", {
            email: admin.email,
            department: updated.departmentName ?? "—",
          }),
        });
      }
      await refreshDepartments();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("reports.couldNotReachServerTryAgain"));
    } finally {
      setBusyId(null);
    }
  }

  const columns: Column<AdminAccount>[] = [
    {
      key: "admin",
      header: t("navigation.adminBreadcrumb"),
      width: "minmax(0,1.5fr)",
      render: (a) => (
        <span className="flex min-w-0 items-center gap-[12px]">
          <span className="icon-tile h-[40px] w-[40px] rounded-full">
            <UserCog className="h-[22px] w-[22px]" strokeWidth={2} />
          </span>
          <span className="block min-w-0">
            <span className="block truncate text-[17px] font-bold text-charcoal">{a.name}</span>
            <bdi className="ltr-isolate block truncate text-start text-[14px] text-charcoal/60">{a.email}</bdi>
            <span className="block text-[13px] text-charcoal/45">{t("common.addedOn", { date: fmtDate(a.createdAt) })}</span>
          </span>
        </span>
      ),
    },
    {
      key: "department",
      header: t("common.department"),
      width: "minmax(0,1.4fr)",
      render: (a) => (
        <select
          aria-label={t("staff.departmentForStaff", { name: a.name })}
          data-testid={`admin-department-${a.id}`}
          value={a.departmentId == null ? "" : String(a.departmentId)}
          disabled={busyId === a.id}
          onChange={(e) => void patch(a, { departmentId: Number(e.target.value) })}
          className={`${selectClass} h-[42px] text-[14px] font-semibold disabled:opacity-60`}
        >
          {a.departmentId == null && <option value="">{t("statuses.noDepartment")}</option>}
          {/* The current department stays selectable even when deleted */}
          {a.departmentStatus === "archived" && (
            <option value={String(a.departmentId)}>{t("staff.deletedDepartmentOption", { name: a.departmentName ?? "" })}</option>
          )}
          {activeDepartments.map((d) => (
            <option key={d.id} value={String(d.id)}>
              {d.name}
            </option>
          ))}
        </select>
      ),
    },
    {
      key: "status",
      header: t("common.status"),
      width: "minmax(0,1.3fr)",
      render: (a) => <AdminStatusBadges admin={a} />,
    },
    {
      key: "actions",
      header: t("common.actions"),
      numeric: true,
      width: "260px",
      render: (a) => (
        <span className="flex flex-wrap items-center gap-[6px] md:justify-end">
          <button
            type="button"
            onClick={() => setResetting(a)}
            className="btn btn-sm btn-secondary"
          >
            <KeyRound className="h-[15px] w-[15px]" strokeWidth={2.2} />
            {t("admins.resetPassword")}
          </button>
          {a.isActive ? (
            <button
              type="button"
              disabled={busyId === a.id}
              onClick={() => setDeactivating(a)}
              className="btn btn-sm btn-danger-soft"
            >
              {t("common.deactivate")}
            </button>
          ) : (
            <button
              type="button"
              disabled={busyId === a.id}
              onClick={() => void patch(a, { isActive: true })}
              className="btn btn-sm border border-[#15803D]/20 bg-[#E3F6EA] text-[#13773A] hover:bg-[#D3F0DE]"
            >
              {t("common.activate")}
            </button>
          )}
        </span>
      ),
    },
  ];

  return (
    <div className="min-h-screen">
      <Sidebar />
      <div className="anim-page mx-auto max-w-[1560px] px-[16px] pb-[40px] pt-[24px] md:px-[24px]">
        <PageHeader
          crumb={t("navigation.admins")}
          title={t("dashboard.adminManagementTitle")}
          action={
            <Btn
              icon={<Plus className="h-[20px] w-[20px]" strokeWidth={2.4} />}
              onClick={() => setCreating(true)}
              disabled={!activeDepartments.length}
              data-testid="new-admin"
            >
              {t("admins.newAdmin")}
            </Btn>
          }
        />

        {message && (
          <div className="mt-[18px]">
            <Notice tone={message.tone}>{message.text}</Notice>
          </div>
        )}
        {error && (
          <div className="mt-[14px]">
            <Notice tone="error">{error}</Notice>
          </div>
        )}

        <div className="mt-[18px]">
          <Card
            icon={<ShieldCheck className="h-[24px] w-[24px]" strokeWidth={2.1} />}
            title={t("navigation.admins")}
            subtitle={
              filterReady && departmentFilter != null
                ? t("staff.inSelectedDepartment")
                : t("admins.allDepartmentsDropdownHint")
            }
            action={
              <span className="flex items-center gap-[8px] rounded-full border border-[var(--g-hairline)] bg-[var(--g-surface-inset)] px-[16px] py-[7px] text-[15px] font-semibold text-charcoal">
                <UserCog className="h-[17px] w-[17px]" strokeWidth={2.2} />
                {shown.length}
              </span>
            }
          >
            {state === "loading" ? (
              <Spinner label={t("common.loadingAdmins")} />
            ) : state === "error" ? (
              <div className="flex flex-col items-center gap-[12px] py-8">
                <Notice tone="error">{error ?? t("admins.couldNotLoadAdmins")}</Notice>
                <Btn size="md" variant="secondary" onClick={() => void load()}>
                  {t("common.retry")}
                </Btn>
              </div>
            ) : (
              <DataTable
                columns={columns}
                rows={shown}
                rowKey={(a) => a.id}
                empty={
                  departmentFilter != null
                    ? t("admins.noAdminsInDepartment")
                    : t("admins.noAdminAccountsYet")
                }
              />
            )}
          </Card>
        </div>
      </div>

      {creating && (
        <AdminFormDialog
          onClose={() => setCreating(false)}
          onCreated={(text) => {
            setMessage({ tone: "success", text });
            void load();
          }}
        />
      )}
      {resetting && (
        <ResetPasswordDialog
          admin={resetting}
          onClose={() => setResetting(null)}
          onDone={(text) => {
            setMessage({ tone: "success", text });
            void load();
          }}
        />
      )}
      {deactivating && (
        <Modal label={t("admins.deactivateAdminLabel")} onClose={() => setDeactivating(null)}>
          <ModalHeader title={t("admins.deactivateAdminTitle")} onClose={() => setDeactivating(null)} />
          <p className="mt-[16px] text-[15px] leading-relaxed text-charcoal">
            {tn("admins.deactivateExplanation", {
              name: <span className="font-bold">{deactivating.name}</span>,
              email: <bdi className="ltr-isolate">{deactivating.email}</bdi>,
            })}
          </p>
          <div className="mt-[20px] flex gap-[10px]">
            <Btn variant="secondary" onClick={() => setDeactivating(null)} className="flex-1">
              {t("common.cancel")}
            </Btn>
            <Btn
              variant="danger"
              data-testid="confirm-deactivate"
              onClick={async () => {
                const target = deactivating;
                setDeactivating(null);
                await patch(target, { isActive: false });
                setMessage({
                  tone: "info",
                  text: t("admins.adminDeactivated", { email: target.email }),
                });
              }}
              className="flex-1"
            >
              {t("common.deactivate")}
            </Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}
