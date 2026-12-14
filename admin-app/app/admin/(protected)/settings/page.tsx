"use client";

import { peek } from "@/lib/apiCache";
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
import { Spinner } from "@/components/super/SuperUI";
import { fetchStaff, removeStaff, resetStaffPin, staffKey, type StaffMember } from "@/lib/api";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { Tooltip } from "@/components/Tooltip";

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
  // PIN reset (department-enforced on the server; the existing PIN is never
  // readable — this only overwrites it).
  const [pinResetting, setPinResetting] = useState<StaffMember | null>(null);
  const [pinResetValue, setPinResetValue] = useState("");
  const [pinResetConfirm, setPinResetConfirm] = useState("");
  const [pinResetBusy, setPinResetBusy] = useState(false);
  const [pinResetError, setPinResetError] = useState<string | null>(null);
  const [pinResetDone, setPinResetDone] = useState<string | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [staffState, setStaffState] = useState<"loading" | "ready" | "error">("loading");
  const pickFace = action === "face";
  const listRef = useRef<HTMLDivElement>(null);

  const loadStaff = useCallback(async () => {
    const seen = peek<StaffMember[]>(staffKey());
    if (seen) {
      setStaff(seen);
      setStaffState("ready");
    }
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
    <div className="min-h-screen">
      <Sidebar />
      <div className="anim-page mx-auto max-w-[1560px] px-[16px] pb-[40px] pt-[24px] md:px-[24px]">
        {/* Breadcrumb + page title */}
        <nav aria-label={t("navigation.breadcrumb")} className="flex items-center gap-[6px] text-[13px] font-medium text-charcoal/50">
          <Home className="h-[14px] w-[14px]" strokeWidth={2.2} />
          <span>{t("navigation.adminBreadcrumb")}</span>
          <span aria-hidden="true" className="text-charcoal/30">/</span>
          <span>{t("navigation.settings")}</span>
        </nav>
        <h1 className="mt-[6px] text-[26px] font-bold leading-tight tracking-[-0.022em] text-charcoal md:text-[30px]">
          {t("navigation.settings")}
        </h1>
        <p className="mt-[6px] text-[15px] text-charcoal/60">
          {t("dashboard.adminDashboardSubtitle")}
        </p>

        {/* Staff management */}
        <section className="mt-[24px] overflow-hidden surface">
          {/* Card header */}
          <div className="flex flex-col gap-[14px] px-[18px] pb-[14px] pt-[18px] md:flex-row md:items-center md:justify-between md:px-[22px] md:pt-[20px]">
            <div className="flex items-center gap-[14px]">
              <span className="icon-tile h-[42px] w-[42px]">
                <Users className="h-[20px] w-[20px]" strokeWidth={2.1} />
              </span>
              <div>
                <h2 className="text-[18px] font-bold tracking-[-0.015em] text-charcoal">
                  {t("dashboard.staffManagementTitle")}
                </h2>
                <p className="mt-[2px] text-[14px] text-charcoal/55">
                  {t("dashboard.manageStaffProfiles")}
                </p>
              </div>
            </div>
            <span className="flex w-fit items-center gap-[7px] rounded-full bg-[#14182E]/[0.05] px-[12px] py-[5px] text-[13px] font-semibold text-charcoal/70">
              <Users className="h-[14px] w-[14px]" strokeWidth={2.2} />
              {t("reports.staffCountHeader", { count: staff.length })}
            </span>
          </div>

          <div className="px-[18px] pb-[18px] md:px-[22px] md:pb-[22px]">
            {/* Search + register */}
            <div className="flex flex-col gap-[12px] md:flex-row md:items-center md:justify-between">
              <div className="field flex h-[44px] w-full items-center gap-[10px] focus-within:border-[rgba(124,92,255,0.6)] focus-within:bg-white focus-within:shadow-[0_0_0_4px_rgba(124,92,255,0.18)] md:max-w-[520px]">
                <Search className="h-[17px] w-[17px] shrink-0 text-charcoal/45" strokeWidth={2.2} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("staff.searchStaffByName")}
                  aria-label={t("staff.searchStaffByNameAria")}
                  className="h-full w-full border-0 bg-transparent text-[15px] text-charcoal placeholder:text-charcoal/40 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => setRegistering("new")}
                className="btn btn-lg btn-primary shrink-0"
              >
                <UserRoundPlus className="h-[18px] w-[18px]" strokeWidth={2.2} />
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
                <Spinner label={t("common.loadingStaff")} />
              )}
              {staffState === "error" && (
                <div className="flex flex-wrap items-center justify-center gap-3 py-10 text-[15px] text-charcoal/70">
                  <p>{t("staff.couldNotLoadStaffList")}</p>
                  <button
                    type="button"
                    onClick={() => void loadStaff()}
                    className="btn btn-sm btn-primary"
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
                    <div className={`min-w-0 overflow-hidden rounded-[14px] border border-[var(--g-hairline)] bg-white/70 transition md:min-w-[720px] ${pickFace ? "ring-2 ring-accent/50" : ""}`}>
                    {/* head */}
                    <div className="staff-table-grid hidden border-b border-[var(--g-hairline)] bg-[#F6F6FB]/80 px-[18px] py-[10px] text-[12px] font-semibold uppercase tracking-[0.04em] text-charcoal/50 md:grid">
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
                          className="staff-table-grid border-t border-[var(--g-hairline)] px-[18px] py-[13px] transition-colors duration-150 first:border-t-0 hover:bg-white/90"
                        >
                          {/* member */}
                          <span className="flex min-w-0 items-center gap-[14px]">
                            <span className="flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-full bg-gradient-to-b from-[#EEF0F8] to-[#E1E4F0] text-charcoal/60 ring-1 ring-inset ring-white/80">
                              <UserRound className="h-[19px] w-[19px]" strokeWidth={2} />
                            </span>
                            <span className="truncate text-[15.5px] font-semibold text-charcoal">{m.name}</span>
                          </span>
                          {/* status */}
                          <span>
                            <span className="mb-[4px] block text-[13px] font-bold uppercase tracking-[0.02em] text-charcoal/60 md:hidden">
                              {t("staff.faceStatusLabel")}
                            </span>
                            {m.hasFace ? (
                              <span className="inline-flex items-center gap-[6px] rounded-full bg-[#E3F6EA] px-[10px] py-[4px] text-[13px] font-semibold text-[#13773A] ring-1 ring-inset ring-[#15803D]/15">
                                <CircleCheck className="h-[15px] w-[15px]" strokeWidth={2.2} />
                                {t("statuses.faceRegistered")}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-[6px] rounded-full bg-[#FDF0D5] px-[10px] py-[4px] text-[13px] font-semibold text-[#9A4A07] ring-1 ring-inset ring-[#B45309]/15">
                                <CircleAlert className="h-[15px] w-[15px]" strokeWidth={2.2} />
                                {t("statuses.notRegistered")}
                              </span>
                            )}
                          </span>
                          {/* actions */}
                          <span>
                            <span className="mb-[4px] block text-[13px] font-bold uppercase tracking-[0.02em] text-charcoal/60 md:hidden">
                              {t("common.actions")}
                            </span>
                            <span className="flex items-center gap-[8px] md:justify-end">
                              <button
                                type="button"
                                onClick={() => setRegistering({ id: m.id, name: m.name })}
                                className="btn btn-md btn-secondary text-[#5B3FD1]"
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
                                  setPinResetDone(null);
                                  setPinResetting(m);
                                }}
                                className="btn btn-md btn-secondary"
                              >
                                <KeyRound className="h-[16px] w-[16px]" strokeWidth={2.2} />
                                {t("staff.resetPin")}
                              </button>
                              <Tooltip label={t("staff.removeStaffAria")}>
                                <button
                                  type="button"
                                  aria-label={t("staff.removeStaffAria")}
                                  onClick={() => {
                                    setRemoveError(null);
                                    setRemoving(m);
                                  }}
                                  className="btn btn-md btn-danger-soft w-[40px] shrink-0 px-0"
                                >
                                  <Trash2 className="h-[16px] w-[16px]" strokeWidth={2.2} />
                                </button>
                              </Tooltip>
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
            <p className="mt-[16px] flex items-start gap-[8px] text-[13.5px] leading-relaxed text-charcoal/55">
              <Info className="mt-[3px] h-[15px] w-[15px] shrink-0" strokeWidth={2} />
              <span>{t("dashboard.faceRegistrationInfo")}</span>
            </p>
          </div>
        </section>

        {/* Security */}
        <section className="surface mt-[18px] flex flex-col gap-[16px] p-[18px] sm:flex-row sm:items-center sm:justify-between md:p-[22px]">
          <div className="flex items-center gap-[14px]">
            <span className="icon-tile h-[42px] w-[42px]">
              <ShieldCheck className="h-[20px] w-[20px]" strokeWidth={2.1} />
            </span>
            <div>
              <h2 className="text-[18px] font-bold tracking-[-0.015em] text-charcoal">{t("dashboard.security")}</h2>
              <p className="mt-[2px] text-[14px] text-charcoal/55">
                {t("dashboard.updatePasswordHelp")}
              </p>
            </div>
          </div>
          <Link
            href="/admin/change-password"
            className="btn btn-lg btn-secondary shrink-0"
          >
            <KeyRound className="h-[17px] w-[17px] text-accent" strokeWidth={2.2} />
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
          className="anim-fade fixed inset-0 z-[70] flex items-center justify-center bg-[#14182E]/35 p-[14px] backdrop-blur-[6px] sm:p-[24px]"
        >
          <div className="glass-pop anim-dialog bg-white/95 w-full max-w-[420px] rounded-[22px] p-[22px]">
            <div className="flex items-center justify-between">
              <h2 className="text-[19px] font-bold tracking-[-0.015em] text-charcoal">{t("staff.removeStaffTitle")}</h2>
              <Tooltip label={t("common.close")}>
                <button
                  type="button"
                  aria-label={t("common.close")}
                  disabled={removeBusy}
                  onClick={() => setRemoving(null)}
                  className="flex h-[34px] w-[34px] items-center justify-center rounded-full bg-[#14182E]/[0.05] text-charcoal/60 transition hover:bg-[#14182E]/[0.09] hover:text-charcoal disabled:opacity-40"
                >
                  <X className="h-[17px] w-[17px]" strokeWidth={2.4} />
                </button>
              </Tooltip>
            </div>
            <p className="mt-[14px] text-[15px] leading-relaxed text-charcoal">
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
                className="btn btn-lg btn-secondary flex-1"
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
                className="btn btn-lg btn-danger flex-1"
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

      {pinResetting && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("staff.resetPinTitle")}
          className="anim-fade fixed inset-0 z-[70] flex items-center justify-center bg-[#14182E]/35 p-[14px] backdrop-blur-[6px] sm:p-[24px]"
        >
          <div className="glass-pop anim-dialog bg-white/95 w-full max-w-[420px] rounded-[22px] p-[22px]">
            <div className="flex items-center justify-between">
              <h2 className="text-[19px] font-bold tracking-[-0.015em] text-charcoal">{t("staff.resetPinTitle")}</h2>
              <Tooltip label={t("common.close")}>
                <button
                  type="button"
                  aria-label={t("common.close")}
                  disabled={pinResetBusy}
                  onClick={() => setPinResetting(null)}
                  className="flex h-[34px] w-[34px] items-center justify-center rounded-full bg-[#14182E]/[0.05] text-charcoal/60 transition hover:bg-[#14182E]/[0.09] hover:text-charcoal disabled:opacity-40"
                >
                  <X className="h-[17px] w-[17px]" strokeWidth={2.4} />
                </button>
              </Tooltip>
            </div>
            <p className="mt-[14px] text-[15px] leading-relaxed text-charcoal">
              {tn("staff.resetPinFor", { name: <span className="font-bold">{pinResetting.name}</span> })}
            </p>
            <p className="mt-[8px] text-[14px] leading-relaxed text-charcoal/60">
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
                onChange={(e) => setPinResetValue(e.target.value.replace(/\D/g, "").slice(0, 4))}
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
                onChange={(e) => setPinResetConfirm(e.target.value.replace(/\D/g, "").slice(0, 4))}
                className="mt-[6px] w-full rounded-[14px] border border-[#D5DBEA] bg-white px-[14px] py-[10px] text-center text-[20px] font-bold tracking-[0.4em] text-charcoal outline-none focus:border-[#5B3FD1]"
              />
            </label>
            {pinResetError && (
              <p className="mt-[12px] text-[14px] font-semibold text-[#B42318]">{pinResetError}</p>
            )}
            <div className="mt-[18px] flex gap-[10px]">
              <button
                type="button"
                disabled={pinResetBusy}
                onClick={() => setPinResetting(null)}
                className="btn btn-lg btn-secondary flex-1"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                disabled={pinResetBusy || pinResetValue.length !== 4 || pinResetConfirm.length !== 4}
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
                  setPinResetDone(pinResetting.name);
                  setPinResetting(null);
                }}
                className="btn btn-lg btn-primary flex-1"
              >
                {pinResetBusy ? <Loader2 className="h-[17px] w-[17px] animate-spin" /> : t("staff.resetPin")}
              </button>
            </div>
          </div>
        </div>
      )}

      {pinResetDone && (
        <div
          role="status"
          className="anim-fade fixed inset-x-[14px] bottom-[18px] z-[70] mx-auto max-w-[420px] rounded-[16px] bg-[#E3F6EA] px-[16px] py-[12px] text-center text-[14px] font-semibold text-[#13773A] shadow-[0_10px_28px_rgba(30,41,82,0.18)] sm:left-[24px] sm:right-auto"
        >
          {tn("staff.pinResetDoneFor", { name: pinResetDone })}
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
