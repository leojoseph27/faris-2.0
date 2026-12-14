"use client";

import { peek } from "@/lib/apiCache";
import { useCallback, useEffect, useState } from "react";
import {
  CircleAlert,
  CircleCheck,
  Search,
  Trash2,
  UserRound,
  UserRoundPlus,
  Users,
} from "lucide-react";
import Sidebar from "@/components/Sidebar";
import AdminStaffRegistration from "@/components/AdminStaffRegistration";
import { useAdminShell } from "@/components/AdminShell";
import {
  Badge,
  Btn,
  Card,
  DataTable,
  Initials,
  Modal,
  ModalHeader,
  Notice,
  PageHeader,
  Spinner,
  selectClass,
  type Column,
} from "@/components/super/SuperUI";
import {
  ApiError,
  fetchAdmins,
  fetchStaff,
  staffKey,
  adminsKey,
  reassignStaff,
  removeStaff,
  resetStaffPin,
  type AdminAccount,
  type Department,
  type StaffMember,
} from "@/lib/api";
import { fmtDate } from "@/lib/data";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { Tooltip } from "@/components/Tooltip";

/**
 * Superadmin → Staff Management. Every staff member across every
 * department, with the department each one belongs to and the Admins who
 * manage it. The Superadmin can move a member to another department, register
 * a face, remove a member, and register new staff into a chosen department.
 *
 * Moving a member never duplicates the record: the same row changes
 * department, so the name stays unique and the face registration is kept.
 * Reports already completed stay with the department they were made in.
 */

type Registering = "new" | { id: number; name: string } | null;

export default function SuperStaffPage() {
  const { departmentFilter, filterReady, departments, setDepartmentFilter, refreshDepartments } =
    useAdminShell();
  const { t, tn } = useAdminI18n();
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [admins, setAdmins] = useState<AdminAccount[]>([]);
  const [state, setState] = useState<"loading" | "error" | "ready">("loading");
  const [query, setQuery] = useState("");
  const [registering, setRegistering] = useState<Registering>(null);
  // Department for a NEW registration when the view is "All Departments".
  const [registerDept, setRegisterDept] = useState("");
  const [moving, setMoving] = useState<{ member: StaffMember; to: Department } | null>(null);
  const [removing, setRemoving] = useState<StaffMember | null>(null);
  // PIN reset (server enforces role + never reveals the existing PIN).
  const [pinResetting, setPinResetting] = useState<StaffMember | null>(null);
  const [pinResetValue, setPinResetValue] = useState("");
  const [pinResetConfirm, setPinResetConfirm] = useState("");
  const [pinResetBusy, setPinResetBusy] = useState(false);
  const [pinResetError, setPinResetError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "info"; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const activeDepartments = departments.filter((d) => d.status === "active");

  const load = useCallback(async () => {
    const seenStaff = peek<StaffMember[]>(staffKey(departmentFilter));
    const seenAdmins = peek<AdminAccount[]>(adminsKey);
    if (seenStaff && seenAdmins) {
      setStaff(seenStaff);
      setAdmins(seenAdmins);
      setState("ready");
    }
    try {
      const [list, adminList] = await Promise.all([fetchStaff(departmentFilter), fetchAdmins()]);
      setStaff(list);
      setAdmins(adminList);
      setState("ready");
    } catch (e) {
      setState("error");
      setError(e instanceof ApiError ? e.message : t("errors.couldNotReachServer"));
    }
  }, [departmentFilter]);

  useEffect(() => {
    if (!filterReady) return;
    void load();
  }, [filterReady, load]);

  // Preselect the first department for registration once the list arrives.
  useEffect(() => {
    setRegisterDept((current) => current || String(activeDepartments[0]?.id ?? ""));
  }, [departments]); // eslint-disable-line react-hooks/exhaustive-deps

  const adminsByDept = new Map<number, AdminAccount[]>();
  for (const a of admins) {
    if (a.departmentId == null) continue;
    adminsByDept.set(a.departmentId, [...(adminsByDept.get(a.departmentId) ?? []), a]);
  }

  // A new member joins the selected department; with "All Departments" the
  // Superadmin picks one. A deleted department can never receive new staff.
  const selectedIsActive =
    departmentFilter != null && departments.some((d) => d.id === departmentFilter && d.status === "active");
  const registrationDepartment = selectedIsActive ? (departmentFilter as number) : Number(registerDept);

  const shown = staff.filter((m) => m.name.toLowerCase().includes(query.trim().toLowerCase()));

  async function confirmMove() {
    if (!moving) return;
    setBusy(true);
    try {
      await reassignStaff(moving.member.id, moving.to.id);
      setMoving(null);
      setMessage({
        tone: "success",
        text: t("staff.staffMoved", { name: moving.member.name, department: moving.to.name }),
      });
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("reports.couldNotReachServerTryAgain"));
      setMoving(null);
    } finally {
      setBusy(false);
    }
  }

  async function confirmRemove() {
    if (!removing) return;
    setBusy(true);
    const res = await removeStaff(removing.id);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setMessage({
      tone: "info",
      text: t("staff.removeConfirmBody", { name: removing.name }),
    });
    setRemoving(null);
    void load();
  }

  const columns: Column<StaffMember>[] = [
    {
      key: "member",
      header: t("common.staffMember"),
      width: "minmax(0,1.4fr)",
      render: (m) => (
        <span className="flex min-w-0 items-center gap-[14px]">
          <Initials name={m.name} />
          <span className="block min-w-0">
            <span className="block truncate text-[19px] font-bold text-charcoal">{m.name}</span>
            <span className="block text-[13px] text-charcoal/50">{t("common.sinceDate", { date: fmtDate(m.createdAt) })}</span>
          </span>
        </span>
      ),
    },
    {
      key: "department",
      header: t("common.department"),
      width: "minmax(0,1.5fr)",
      render: (m) => (
        <span className="block min-w-0">
          {/* The dropdown already names the current department; a badge is
              only needed for the states it cannot show. */}
          {m.departmentStatus === "archived" ? (
            <span className="mb-[6px] block">
              <Badge tone="error">{t("statuses.departmentDeletedBadge")}</Badge>
            </span>
          ) : !m.departmentName ? (
            <span className="mb-[6px] block">
              <Badge tone="warning">{t("statuses.noDepartment")}</Badge>
            </span>
          ) : null}
          <select
            aria-label={t("staff.departmentForStaff", { name: m.name })}
            data-testid={`staff-department-${m.id}`}
            value={activeDepartments.some((d) => d.id === m.departmentId) ? String(m.departmentId) : ""}
            onChange={(e) => {
              const to = activeDepartments.find((d) => d.id === Number(e.target.value));
              if (to) setMoving({ member: m, to });
            }}
            className={`${selectClass} h-[38px] max-w-[300px] text-[14px] font-semibold`}
          >
            {/* The placeholder stays selectable so a member of a deleted
                department is shown as such, not as being in the first one. */}
            <option value="">
              {m.departmentStatus === "archived"
                ? t("staff.deletedDepartmentOption", { name: m.departmentName ?? "" })
                : t("staff.selectDepartment")}
            </option>
            {activeDepartments.map((d) => (
              <option key={d.id} value={String(d.id)}>
                {d.name}
              </option>
            ))}
          </select>
          <span className="mt-[6px] block truncate text-[12.5px] leading-snug text-charcoal/50">
            {adminsByDept.get(m.departmentId ?? -1)?.length
              ? t("staff.managedBy", {
                  emails: adminsByDept
                    .get(m.departmentId ?? -1)!
                    .map((a) => a.email)
                    .join(", "),
                })
              : t("statuses.noAdminAssigned")}
          </span>
        </span>
      ),
    },
    {
      key: "face",
      header: t("staff.faceStatus"),
      width: "minmax(0,1fr)",
      render: (m) =>
        m.hasFace ? (
          <Badge tone="success">
            <CircleCheck className="h-[15px] w-[15px]" strokeWidth={2.2} />
            {t("statuses.faceRegisteredLower")}
          </Badge>
        ) : (
          <Badge tone="warning">
            <CircleAlert className="h-[15px] w-[15px]" strokeWidth={2.2} />
            {t("statuses.notRegisteredLower")}
          </Badge>
        ),
    },
    {
      key: "actions",
      header: t("common.actions"),
      numeric: true,
      width: "230px",
      render: (m) => (
        <span className="flex flex-wrap items-center gap-[8px] md:justify-end">
          <button
            type="button"
            onClick={() => setRegistering({ id: m.id, name: m.name })}
            className="btn btn-sm btn-secondary text-[#5B3FD1]"
          >
            <UserRoundPlus className="h-[16px] w-[16px]" strokeWidth={2.2} />
            {t("staff.registerFace")}
          </button>
          <button
            type="button"
            aria-label={t("staff.resetPin")}
            title={t("staff.resetPin")}
            onClick={() => {
              setPinResetError(null);
              setPinResetValue("");
              setPinResetConfirm("");
              setPinResetting(m);
            }}
            className="btn btn-sm btn-secondary"
          >
            {t("staff.resetPin")}
          </button>
          <Tooltip label={t("staff.removeStaffAria")}>
            <button
              type="button"
              aria-label={t("staff.removeStaffAria")}
              onClick={() => setRemoving(m)}
              className="btn btn-sm btn-danger-soft w-[34px] shrink-0 px-0"
            >
              <Trash2 className="h-[16px] w-[16px]" strokeWidth={2.2} />
            </button>
          </Tooltip>
        </span>
      ),
    },
  ];

  return (
    <div className="min-h-screen">
      <Sidebar />
      <div className="anim-page mx-auto max-w-[1560px] px-[16px] pb-[40px] pt-[24px] md:px-[24px]">
        <PageHeader crumb={t("navigation.staff")} title={t("dashboard.staffManagementTitle")} />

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
            icon={<Users className="h-[24px] w-[24px]" strokeWidth={2.1} />}
            title={t("navigation.staff")}
            subtitle={
              filterReady && departmentFilter != null
                ? t("staff.inSelectedDepartment")
                : t("staff.allDepartments")
            }
            action={
              <span className="flex items-center gap-[8px] rounded-full border border-[var(--g-hairline)] bg-[var(--g-surface-inset)] px-[16px] py-[7px] text-[15px] font-semibold text-charcoal">
                <Users className="h-[17px] w-[17px]" strokeWidth={2.2} />
                {staff.length}
              </span>
            }
          >
            {/* Search + register */}
            <div className="flex flex-col gap-[14px] lg:flex-row lg:items-end lg:justify-between">
              <div className="flex h-[52px] w-full items-center gap-[12px] rounded-[12px] border border-[var(--g-line)] bg-white px-[18px] lg:max-w-[560px]">
                <Search className="h-[20px] w-[20px] shrink-0 text-charcoal/55" strokeWidth={2.2} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("staff.searchStaffByName")}
                  aria-label={t("staff.searchStaffByNameAria")}
                  className="h-full w-full border-0 bg-transparent text-[16px] text-charcoal placeholder:text-charcoal/45 focus:outline-none"
                />
              </div>
              <div className="flex flex-col gap-[8px] sm:flex-row sm:items-end">
                {!selectedIsActive && (
                  <label className="block text-[13px] font-bold text-charcoal/60">
                    {t("staff.registerInto")}
                    <select
                      aria-label={t("staff.departmentForNewStaff")}
                      data-testid="register-department"
                      value={Number.isNaN(registrationDepartment) ? "" : String(registrationDepartment)}
                      onChange={(e) => setRegisterDept(e.target.value)}
                      className={`${selectClass} mt-[6px] h-[52px] w-full text-[15px] font-semibold text-charcoal sm:w-[240px]`}
                    >
                      <option value="">
                        {activeDepartments.length ? t("staff.selectDepartment") : t("admins.noActiveDepartments")}
                      </option>
                      {activeDepartments.map((d) => (
                        <option key={d.id} value={String(d.id)}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <Btn
                  icon={<UserRoundPlus className="h-[20px] w-[20px]" strokeWidth={2.2} />}
                  disabled={!activeDepartments.some((d) => d.id === registrationDepartment)}
                  onClick={() => setRegistering("new")}
                  data-testid="register-new-staff"
                >
                  {t("staff.registerNewStaff")}
                </Btn>
              </div>
            </div>

            <div className="mt-[22px]">
              {state === "loading" ? (
                <Spinner label={t("common.loadingStaff")} />
              ) : state === "error" ? (
                <div className="flex flex-col items-center gap-[12px] py-10">
                  <Notice tone="error">{error ?? t("staff.couldNotLoadStaffList")}</Notice>
                  <Btn size="md" variant="secondary" onClick={() => void load()}>
                    {t("common.retry")}
                  </Btn>
                </div>
              ) : (
                <DataTable
                  columns={columns}
                  rows={shown}
                  rowKey={(m) => m.id}
                  empty={
                    staff.length
                      ? t("staff.noStaffMatch", { query: query.trim() })
                      : departmentFilter != null
                        ? t("staff.noStaffInDepartment")
                        : t("staff.noStaffYet")
                  }
                />
              )}
            </div>

            <p className="mt-[20px] flex items-start gap-[10px] text-[15px] leading-relaxed text-charcoal/70">
              <UserRound className="mt-[3px] h-[18px] w-[18px] shrink-0 text-charcoal/55" strokeWidth={2} />
              <span>{t("staff.uniqueNameNote")}</span>
            </p>
          </Card>
        </div>
      </div>

      {/* Move staff to another department — confirmation */}
      {moving && (
        <Modal label={t("staff.moveStaffLabel")} onClose={() => setMoving(null)} busy={busy}>
          <ModalHeader title={t("staff.moveStaffTitle")} onClose={() => setMoving(null)} busy={busy} />
          <p className="mt-[16px] text-[15px] leading-relaxed text-charcoal">
            {tn("staff.moveQuestion", {
              name: <span className="font-bold">{moving.member.name}</span>,
              from: <span className="font-bold">{moving.member.departmentName ?? t("common.noDepartmentLower")}</span>,
              to: <span className="font-bold">{moving.to.name}</span>,
            })}
          </p>
          <p className="mt-[10px] text-[14px] leading-relaxed text-charcoal/60">
            {t("staff.moveConsequence", { department: moving.to.name })}
          </p>
          {error && (
            <div className="mt-[12px]">
              <Notice tone="error">{error}</Notice>
            </div>
          )}
          <div className="mt-[20px] flex gap-[10px]">
            <Btn variant="secondary" onClick={() => setMoving(null)} disabled={busy} className="flex-1">
              {t("common.cancel")}
            </Btn>
            <Btn busy={busy} onClick={() => void confirmMove()} data-testid="confirm-move" className="flex-1">
              {t("staff.moveTo", { department: moving.to.name })}
            </Btn>
          </div>
        </Modal>
      )}

      {/* Remove staff — confirmation */}
      {removing && (
        <Modal label={t("staff.removeStaffAria")} onClose={() => setRemoving(null)} busy={busy}>
          <ModalHeader title={t("staff.removeStaffTitle")} onClose={() => setRemoving(null)} busy={busy} />
          <p className="mt-[16px] text-[15px] leading-relaxed text-charcoal">
            {tn("staff.removeNameDeptQuestion", {
              name: <span className="font-bold">{removing.name}</span>,
              department: removing.departmentName ?? t("common.noDepartmentLower"),
            })}
          </p>
          <p className="mt-[10px] text-[14px] leading-relaxed text-charcoal/60">
            {t("staff.removeConsequenceAvailable")}
          </p>
          <div className="mt-[20px] flex gap-[10px]">
            <Btn variant="secondary" onClick={() => setRemoving(null)} disabled={busy} className="flex-1">
              {t("common.cancel")}
            </Btn>
            <Btn variant="danger" busy={busy} onClick={() => void confirmRemove()} className="flex-1">
              {t("common.remove")}
            </Btn>
          </div>
        </Modal>
      )}

      {pinResetting && (
        <Modal label={t("staff.resetPinTitle")} onClose={() => setPinResetting(null)} busy={pinResetBusy}>
          <ModalHeader title={t("staff.resetPinTitle")} onClose={() => setPinResetting(null)} busy={pinResetBusy} />
          <p className="mt-[16px] text-[15px] leading-relaxed text-charcoal">
            {tn("staff.resetPinFor", {
              name: <span className="font-bold">{pinResetting.name}</span>,
            })}
          </p>
          <p className="mt-[10px] text-[14px] leading-relaxed text-charcoal/60">
            {t("staff.resetPinNote")}
          </p>
          <label className="mt-[14px] block">
            <span className="text-[13px] font-bold text-charcoal/60">{t("staff.newPinLabel")}</span>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={4}
              value={pinResetValue}
              onChange={(e) => setPinResetValue(e.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
              className="mt-[6px] w-full rounded-[14px] border border-[#D5DBEA] bg-white px-[14px] py-[10px] text-center text-[20px] font-bold tracking-[0.4em] text-charcoal outline-none focus:border-[#5B3FD1]"
            />
          </label>
          <label className="mt-[10px] block">
            <span className="text-[13px] font-bold text-charcoal/60">{t("staff.confirmPinLabel")}</span>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={4}
              value={pinResetConfirm}
              onChange={(e) => setPinResetConfirm(e.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
              className="mt-[6px] w-full rounded-[14px] border border-[#D5DBEA] bg-white px-[14px] py-[10px] text-center text-[20px] font-bold tracking-[0.4em] text-charcoal outline-none focus:border-[#5B3FD1]"
            />
          </label>
          {pinResetError && (
            <p className="mt-[12px] text-[14px] font-semibold text-[#B42318]">{pinResetError}</p>
          )}
          <div className="mt-[20px] flex gap-[10px]">
            <Btn variant="secondary" onClick={() => setPinResetting(null)} disabled={pinResetBusy} className="flex-1">
              {t("common.cancel")}
            </Btn>
            <Btn
              busy={pinResetBusy}
              onClick={async () => {
                if (!pinResetting) return;
                if (pinResetValue !== pinResetConfirm) {
                  setPinResetError(t("staff.pinMismatch"));
                  return;
                }
                setPinResetBusy(true);
                setPinResetError(null);
                const res = await resetStaffPin(pinResetting.id, pinResetValue);
                setPinResetBusy(false);
                if (!res.ok) {
                  setPinResetError(res.errorKey ? t(res.errorKey) : res.error);
                  return;
                }
                setPinResetting(null);
              }}
              className="flex-1"
            >
              {t("staff.resetPin")}
            </Btn>
          </div>
        </Modal>
      )}

      {registering && (
        <AdminStaffRegistration
          member={registering === "new" ? null : registering}
          departmentId={registering === "new" ? registrationDepartment : null}
          onClose={() => setRegistering(null)}
          onRegistered={(_userId, name) => {
            setMessage({ tone: "success", text: t("staff.staffRegisteredSuccess", { name }) });
            void load();
          }}
        />
      )}
    </div>
  );
}
