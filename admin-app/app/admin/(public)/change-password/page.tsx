"use client";

import { useState } from "react";

import { useRouter } from "next/navigation";
import { API_BASE } from "@/lib/api";
import { useAdminShell } from "@/components/AdminShell";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { CheckCircle2, Loader2 } from "lucide-react";

/**
 * /admin/change-password — forced after first login with seeded or
 * Superadmin-issued temporary credentials, for Department Admins and the
 * Superadmin alike. Verifies the current password, then stores bcrypt(12).
 */
export default function AdminChangePasswordPage() {
  const router = useRouter();
  const { role } = useAdminShell();
  const { t } = useAdminI18n();
  // Each role returns to its own dashboard afterwards.
  const home = role === "superadmin" ? "/admin/super/dashboard" : "/admin/dashboard";
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError(t("authentication.newPasswordMinError"));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t("authentication.passwordsDoNotMatch"));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(API_BASE + "/api/admin/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setError(data.error ?? t("authentication.changeFailed"));
        return;
      }
      setDone(true);
      // Back to the dashboard once the confirmation has been seen.
      window.setTimeout(() => router.replace(home), 1200);
    } catch {
      setError(t("reports.couldNotReachServerTryAgain"));
    } finally {
      setBusy(false);
    }
  }

  const inputClass =
    "h-[48px] w-full rounded-[12px] border border-[#D8DCE8] px-4 text-[15px] text-charcoal focus:outline-none focus:ring-2 focus:ring-accent/40";

  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-br from-[#F7F8FF] to-[#EDF1FF] px-5 py-8">
      <div className="w-full max-w-[420px]">
      <div className="rounded-[24px] bg-white p-7 shadow-[0_18px_50px_rgba(20,26,46,0.15)]">
        <h1 className="text-center text-[22px] font-bold text-charcoal">
          {t("authentication.changeYourPassword")}
        </h1>
        <p className="mt-2 text-center text-[13px] leading-snug text-charcoal/60">
          {t("authentication.initialPasswordMustChange")}
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="cur" className="mb-1 block text-[14px] font-semibold text-charcoal">
              {t("authentication.currentPassword")}
            </label>
            <input
              id="cur"
              type="password"
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="new" className="mb-1 block text-[14px] font-semibold text-charcoal">
              {t("authentication.newPassword")}
            </label>
            <input
              id="new"
              type={showPasswords ? "text" : "password"}
              autoComplete="new-password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="confirm" className="mb-1 block text-[14px] font-semibold text-charcoal">
              {t("authentication.confirmNewPassword")}
            </label>
            <input
              id="confirm"
              type={showPasswords ? "text" : "password"}
              autoComplete="new-password"
              required
              minLength={8}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className={inputClass}
            />
            <label className="mt-2 flex items-center gap-2 text-[13px] text-charcoal/60">
              <input
                type="checkbox"
                checked={showPasswords}
                onChange={(e) => setShowPasswords(e.target.checked)}
                className="accent-[#7C5CFF]"
              />
              {t("authentication.showPasswords")}
            </label>
          </div>

          {error && (
            <p className="rounded-xl bg-[#FFEBEB] px-4 py-2.5 text-center text-[13px] font-semibold text-[#D93025]">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="flex h-[50px] w-full items-center justify-center gap-2 rounded-full bg-accent text-[16px] font-bold text-white shadow-[0_10px_26px_rgba(124,92,255,0.35)] transition active:scale-[0.98] disabled:opacity-60"
          >
            {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : null}
            {t("common.saveChanges")}
          </button>
        </form>

        {done && (
          <p className="mt-4 flex items-center justify-center gap-2 text-[15px] font-bold text-[#1A8F36]">
            <CheckCircle2 className="h-5 w-5" /> {t("authentication.passwordChangedOpening")}
          </p>
        )}
      </div>
      {!done && (
        <p className="mt-4 text-center">
          <a
            href={home}
            className="text-[14px] font-semibold text-accent hover:underline"
          >
            <span aria-hidden="true" className="rtl-flip inline-block">←</span> {t("authentication.backToDashboard")}
          </a>
        </p>
      )}
      </div>
    </main>
  );
}
