"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  CircleAlert,
  CircleCheck,
  Home,
  Info,
  KeyRound,
  Loader2,
  Search,
  ShieldCheck,
  Trash2,
  UserRound,
  UserRoundPlus,
  Users,
  X,
} from "lucide-react";
import Sidebar from "@/components/Sidebar";
import AdminStaffRegistration from "@/components/AdminStaffRegistration";
import { fetchStaff, removeStaff, type StaffMember } from "@/lib/api";
import { useAdminI18n } from "@/components/AdminI18nProvider";

type Registering = "new" | { id: number; name: string } | null;

/**
 * Admin settings — hosts staff management. Staff registration moved here
 * from the staff app: only an authenticated Admin can register staff
 * (enforced by the admin-guarded backend endpoint, not just this UI).
 *
 * Deep links from the dashboard quick-access cards:
 *   ?register=new  → opens "Register Staff" (new member) right away
 *   ?register=face → highlights the staff list to pick a member
 */
export default function SettingsPage() {
  return (
    <Suspense fallback={null}>
      <SettingsContent />
    </Suspense>
  );
}

function SettingsContent() {
  const { t, tn } = useAdminI18n();
  const params = useSearchParams();
  const action = params.get("register");
  const [registering, setRegistering] = useState<Registering>(
    action === "new" ? "new" : null,
  );
  const [lastRegistered, setLastRegistered] = useState<string | null>(null);
  const [lastRemoved, setLastRemoved] = useState<string | null>(null);
  /** Member pending in the "Remove" confirmation dialog. */
  const [removing, setRemoving] = useState<StaffMember | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [staffState, setStaffState] = useState<"loading" | "ready" | "error">("loading");
  const pickFace = action === "face";
  const listRef = useRef<HTMLDivElement>(null);

  const loadStaff = useCallback(async () => {
    try {
      setStaff(await fetchStaff());
      setStaffState("ready");
    } catch {
      setStaffState("error");
    }
  }, []);
  useEffect(() => {
    void loadStaff();
  }, [loadStaff]);

  // ?register=face: bring the staff list into view so the admin can pick a member.
  useEffect(() => {
    if (!pickFace) return;
    listRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [pickFace]);

  // Staff search (by name) — client-side filter over the loaded list.
  const shown = staff.filter((m) =>
    m.name.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <div className="min-h-screen bg-[#F3F2FC]">
      <Sidebar />
      <div className="mx-auto max-w-[1560px] px-[16px] pb-[28px] pt-[22px] md:px-[34px]">
        {/* Breadcrumb + page title */}
        <nav aria-label={t("navigation.breadcrumb")} className="flex items-center gap-[8px] text-[15px] text-charcoal">
          <Home className="h-[17px] w-[17px]" strokeWidth={2.2} />
          <span>{t("navigation.adminBreadcrumb")}</span>
          <span className="text-charcoal/40">/</span>
          <span>{t("navigation.settings")}</span>
        </nav>
        <h1 className="mt-[8px] text-[28px] font-bold tracking-[-0.01em] text-charcoal md:text-[34px]">
          {t("navigation.settings")}
        </h1>
        <p className="mt-[4px] text-[16px] text-charcoal/75">
          {t("dashboard.adminDashboardSubtitle")}
        </p>

        {/* Staff management */}
        <section className="mt-[24px] overflow-hidden rounded-[20px] border border-[#E7E9F1] bg-white shadow-[0_2px_10px_rgba(20,26,46,0.05)]">
          {/* Card header */}
          <div className="flex flex-col gap-[14px] p-[20px] md:flex-row md:items-center md:justify-between md:p-[24px]">
            <div className="flex items-center gap-[16px]">
              <span className="flex h-[62px] w-[62px] shrink-0 items-center justify-center rounded-[16px] bg-accent-soft text-accent">
                <Users className="h-[30px] w-[30px]" strokeWidth={2.1} />
              </span>
              <div>
                <h2 className="text-[22px] font-bold tracking-[-0.01em] text-charcoal">
                  {t("dashboard.staffManagementTitle")}
                </h2>
                <p className="mt-[2px] text-[16px] text-charcoal/70">
                  {t("dashboard.manageStaffProfiles")}
                </p>
              </div>
            </div>
            <span className="flex w-fit items-center gap-[8px] rounded-full border border-[#E7E9F1] bg-[#F7F8FC] px-[16px] py-[7px] text-[15px] font-semibold text-charcoal">
              <Users className="h-[17px] w-[17px]" strokeWidth={2.2} />
              {t("reports.staffCountHeader", { count: staff.length })}
            </span>
          </div>

          <div className="border-t border-[#EEF0F6] p-[20px] md:p-[24px] md:pt-[22px]">
            {/* Search + register */}
            <div className="flex flex-col gap-[14px] md:flex-row md:items-center md:justify-between">
              <div className="flex h-[52px] w-full items-center gap-[12px] rounded-[12px] border border-[#E4E6F0] bg-white px-[18px] md:max-w-[1055px]">
                <Search className="h-[20px] w-[20px] shrink-0 text-charcoal/55" strokeWidth={2.2} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("staff.searchStaffByName")}
                  aria-label={t("staff.searchStaffByNameAria")}
                  className="h-full w-full border-0 bg-transparent text-[16px] text-charcoal placeholder:text-charcoal/45 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => setRegistering("new")}
                className="flex h-[52px] shrink-0 items-center justify-center gap-[10px] rounded-[12px] bg-accent px-[26px] text-[16px] font-bold text-white transition hover:bg-[#6b4be6] active:scale-[0.98]"
              >
                <UserRoundPlus className="h-[20px] w-[20px]" strokeWidth={2.2} />
                {t("staff.registerNewStaff")}
              </button>
            </div>

            {lastRegistered && (
              <p className="mt-[12px] text-[14px] font-semibold text-[#1A8F36]">
                ✓ {t("staff.staffRegisteredSuccess", { name: lastRegistered })}
              </p>
            )}
            {lastRemoved && (
              <p className="mt-[12px] text-[14px] font-semibold text-[#B42318]">
                {t("staff.removeConfirmBody", { name: lastRemoved })}
              </p>
            )}
            {pickFace && (
              <p className="mt-[12px] text-[14px] font-semibold text-accent">
                {t("staff.selectStaffToRegisterFace")}
              </p>
            )}

            {/* Staff table */}
            <div ref={listRef} className="mt-[22px]">
              {staffState === "loading" && (
                <p className="flex items-center justify-center gap-2 py-10 text-[15px] text-charcoal/60">
                  <Loader2 className="h-5 w-5 animate-spin" /> {t("common.loadingStaff")}
                </p>
              )}
              {staffState === "error" && (
                <div className="flex flex-wrap items-center justify-center gap-3 py-10 text-[15px] text-charcoal/70">
                  <p>{t("staff.couldNotLoadStaffList")}</p>
                  <button
                    type="button"
                    onClick={() => void loadStaff()}
                    className="rounded-[10px] bg-accent px-4 py-[6px] text-[14px] font-bold text-white"
                  >
                    {t("common.retry")}
                  </button>
                </div>
              )}
              {staffState === "ready" &&
                (staff.length === 0 ? (
                  <p className="py-10 text-center text-[15px] text-charcoal/55">
                    {t("staff.noStaffYet")}
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <div className={`min-w-0 overflow-hidden rounded-[12px] transition md:min-w-[720px] ${pickFace ? "ring-2 ring-accent/50" : ""}`}>
                    {/* head */}
                    <div className="staff-table-grid hidden bg-[#ECE9F9] px-[20px] py-[13px] text-[14px] font-bold uppercase tracking-[0.02em] text-charcoal md:grid">
                      <span>{t("staff.staffMemberHeader")}</span>
                      <span>{t("staff.faceStatusLabel")}</span>
                      <span className="text-end">{t("common.actions")}</span>
                    </div>
                    <ul>
                      {shown.length === 0 && (
                        <li className="px-[20px] py-10 text-center text-[15px] text-charcoal/55">
                          {t("staff.noStaffMatch", { query: query.trim() })}
                        </li>
                      )}
                      {shown.map((m) => (
                        <li
                          key={m.id}
                          className="staff-table-grid border-t border-[#EEF0F6] bg-white px-[20px] py-[16px] first:border-t-0"
                        >
                          {/* member */}
                          <span className="flex min-w-0 items-center gap-[14px]">
                            <span className="flex h-[48px] w-[48px] shrink-0 items-center justify-center rounded-full bg-[#ECE9F9] text-charcoal">
                              <UserRound className="h-[24px] w-[24px]" strokeWidth={2} />
                            </span>
                            <span className="truncate text-[19px] font-bold text-charcoal">{m.name}</span>
                          </span>
                          {/* status */}
                          <span>
                            <span className="mb-[4px] block text-[13px] font-bold uppercase tracking-[0.02em] text-charcoal/60 md:hidden">
                              {t("staff.faceStatusLabel")}
                            </span>
                            {m.hasFace ? (
                              <span className="inline-flex items-center gap-[8px] rounded-full bg-[#DDF5E5] px-[14px] py-[7px] text-[15px] font-semibold text-[#15803D]">
                                <CircleCheck className="h-[18px] w-[18px]" strokeWidth={2.2} />
                                {t("statuses.faceRegistered")}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-[8px] rounded-full bg-[#FDEBC8] px-[14px] py-[7px] text-[15px] font-semibold text-[#B45309]">
                                <CircleAlert className="h-[18px] w-[18px]" strokeWidth={2.2} />
                                {t("statuses.notRegistered")}
                              </span>
                            )}
                          </span>
                          {/* actions */}
                          <span>
                            <span className="mb-[4px] block text-[13px] font-bold uppercase tracking-[0.02em] text-charcoal/60 md:hidden">
                              {t("common.actions")}
                            </span>
                            <span className="flex items-center gap-[12px] md:justify-end">
                              <button
                                type="button"
                                onClick={() => setRegistering({ id: m.id, name: m.name })}
                                className="flex h-[46px] items-center gap-[9px] rounded-[12px] border border-accent/50 bg-white px-[18px] text-[16px] font-bold text-accent transition hover:bg-accent-soft active:scale-[0.98]"
                              >
                                <UserRoundPlus className="h-[19px] w-[19px]" strokeWidth={2.2} />
                                {t("staff.registerFace")}
                              </button>
                              <button
                                type="button"
                                aria-label={t("staff.removeStaffAria")}
                                title={t("staff.removeStaffAria")}
                                onClick={() => {
                                  setRemoveError(null);
                                  setRemoving(m);
                                }}
                                className="flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-[12px] border border-[#F3C2C2] bg-[#FDEEEE] text-[#C21C12] transition hover:bg-[#FBDCDC] active:scale-95"
                              >
                                <Trash2 className="h-[19px] w-[19px]" strokeWidth={2.2} />
                              </button>
                            </span>
                          </span>
                        </li>
                      ))}
                    </ul>
                    </div>
                  </div>
                ))}
            </div>

            {/* Info */}
            <p className="mt-[20px] flex items-start gap-[10px] text-[16px] leading-relaxed text-charcoal">
              <Info className="mt-[4px] h-[19px] w-[19px] shrink-0 text-charcoal/70" strokeWidth={2} />
              <span>{t("dashboard.faceRegistrationInfo")}</span>
            </p>
          </div>
        </section>

        {/* Security */}
        <section className="mt-[26px] flex flex-col gap-[16px] rounded-[20px] border border-[#E7E9F1] bg-white p-[20px] shadow-[0_2px_10px_rgba(20,26,46,0.05)] sm:flex-row sm:items-center sm:justify-between md:p-[24px]">
          <div className="flex items-center gap-[16px]">
            <span className="flex h-[62px] w-[62px] shrink-0 items-center justify-center rounded-[16px] bg-accent-soft text-accent">
              <ShieldCheck className="h-[30px] w-[30px]" strokeWidth={2.1} />
            </span>
            <div>
              <h2 className="text-[22px] font-bold tracking-[-0.01em] text-charcoal">{t("dashboard.security")}</h2>
              <p className="mt-[2px] text-[16px] text-charcoal/70">
                {t("dashboard.updatePasswordHelp")}
              </p>
            </div>
          </div>
          <Link
            href="/admin/change-password"
            className="flex h-[52px] shrink-0 items-center justify-center gap-[10px] rounded-[12px] border border-accent/50 bg-white px-[24px] text-[16px] font-bold text-accent transition hover:bg-accent-soft active:scale-[0.98]"
          >
            <KeyRound className="h-[19px] w-[19px]" strokeWidth={2.2} />
            {t("dashboard.changePasswordAction")}
          </Link>
        </section>
      </div>

      {/* Remove staff — confirmation */}
      {removing && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("staff.removeStaffAria")}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-[24px] backdrop-blur-sm"
        >
          <div className="w-full max-w-[420px] rounded-[24px] bg-white p-[24px] shadow-[0_16px_50px_rgba(20,26,46,0.30)]">
            <div className="flex items-center justify-between">
              <h2 className="text-[20px] font-bold text-charcoal">{t("staff.removeStaffTitle")}</h2>
              <button
                type="button"
                aria-label={t("common.close")}
                disabled={removeBusy}
                onClick={() => setRemoving(null)}
                className="flex h-[40px] w-[40px] items-center justify-center rounded-full border border-[#E4E6F0] text-charcoal/60 transition hover:border-[#c9cdda] disabled:opacity-40"
              >
                <X className="h-[20px] w-[20px]" strokeWidth={2.2} />
              </button>
            </div>
            <p className="mt-[14px] text-[16px] leading-relaxed text-charcoal">
              {tn("staff.removeNameQuestion", { name: <span className="font-bold">{removing.name}</span> })}
            </p>
            <p className="mt-[8px] text-[14px] leading-relaxed text-charcoal/60">
              {t("staff.removeConsequence")}
            </p>
            {removeError && (
              <p className="mt-[12px] text-[14px] font-semibold text-[#B42318]">{removeError}</p>
            )}
            <div className="mt-[18px] flex gap-[10px]">
              <button
                type="button"
                disabled={removeBusy}
                onClick={() => setRemoving(null)}
                className="h-[48px] flex-1 rounded-full border border-[#D8DCE8] bg-white text-[15px] font-bold text-charcoal transition active:scale-[0.98] disabled:opacity-50"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                disabled={removeBusy}
                onClick={async () => {
                  if (!removing) return;
                  setRemoveBusy(true);
                  setRemoveError(null);
                  const res = await removeStaff(removing.id);
                  setRemoveBusy(false);
                  if (!res.ok) {
                    setRemoveError(res.errorKey ? t(res.errorKey) : res.error);
                    return;
                  }
                  setLastRemoved(removing.name);
                  setLastRegistered(null);
                  setRemoving(null);
                  void loadStaff();
                }}
                className="flex h-[48px] flex-1 items-center justify-center gap-[8px] rounded-full bg-[#E5231B] text-[15px] font-bold text-white transition active:scale-[0.98] disabled:opacity-60"
              >
                {removeBusy ? (
                  <Loader2 className="h-[18px] w-[18px] animate-spin" />
                ) : (
                  <Trash2 className="h-[18px] w-[18px]" strokeWidth={2.2} />
                )}
                {t("common.remove")}
              </button>
            </div>
          </div>
        </div>
      )}

      {registering && (
        <AdminStaffRegistration
          member={registering === "new" ? null : registering}
          onClose={() => setRegistering(null)}
          onRegistered={(_userId, name) => {
            setLastRegistered(name);
            setLastRemoved(null);
            void loadStaff();
          }}
        />
      )}
    </div>
  );
}
