"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { API_BASE } from "@/lib/api";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import AdminLanguageToggle from "@/components/AdminLanguageToggle";
import { Eye, EyeOff, Loader2, LogIn, ShieldCheck } from "lucide-react";

/**
 * /admin/login — the single management login. Department Admins and the
 * Superadmin sign in here; the role decides where they land.
 * Generic error messages only; never reveals whether the email exists.
 * (An account-state refusal — deactivated, archived department — is only
 * ever sent after the password has been proven correct.)
 */
export default function AdminLoginPage() {
  const router = useRouter();
  const { t } = useAdminI18n();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(API_BASE + "/api/admin/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        role?: "admin" | "superadmin";
        mustChangePassword?: boolean;
      };
      if (!res.ok) {
        setError(data.error ?? t("authentication.loginFailed"));
        return;
      }
      // A temporary password must be replaced before anything else opens.
      if (data.mustChangePassword) {
        router.replace("/admin/change-password");
        return;
      }
      router.replace(
        data.role === "superadmin" ? "/admin/super/dashboard" : "/admin/dashboard",
      );
    } catch {
      setError(t("errors.couldNotReachServer"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-br from-[#F7F8FF] to-[#EDF1FF] px-5">
      <div className="w-full max-w-[400px] rounded-[24px] bg-white p-7 shadow-[0_18px_50px_rgba(20,26,46,0.15)]">
        <div className="mb-3 flex justify-end">
          <AdminLanguageToggle />
        </div>
        <div className="flex items-center justify-center gap-2">
          <ShieldCheck className="h-7 w-7 text-accent" strokeWidth={2} />
          <span className="text-[20px] font-bold text-charcoal">{t("navigation.brandName")}</span>
        </div>
        <h1 className="mt-5 text-center text-[22px] font-bold text-charcoal">
          {t("authentication.adminLogin")}
        </h1>
        <p className="mt-1 text-center text-[13px] text-charcoal/55">
          {t("authentication.loginSubtitle")}
        </p>

        <form onSubmit={handleLogin} className="mt-6 space-y-4">
          {/* Email */}
          <div>
            <label htmlFor="admin-email" className="mb-1 block text-[14px] font-semibold text-charcoal">
              {t("authentication.emailAddress")}
            </label>
            <input
              id="admin-email"
              type="email"
              dir="ltr"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@example.com"
              className="h-[48px] w-full rounded-[12px] border border-[#D8DCE8] px-4 text-[15px] text-charcoal placeholder:text-charcoal/35 focus:outline-none focus:ring-2 focus:ring-accent/40"
            />
          </div>

          {/* Password with show/hide */}
          <div>
            <label htmlFor="admin-password" className="mb-1 block text-[14px] font-semibold text-charcoal">
              {t("authentication.password")}
            </label>
            <div className="relative">
              <input
                id="admin-password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t("authentication.enterPassword")}
                className="h-[48px] w-full rounded-[12px] border border-[#D8DCE8] px-4 pe-12 text-[15px] text-charcoal placeholder:text-charcoal/35 focus:outline-none focus:ring-2 focus:ring-accent/40"
              />
              <button
                type="button"
                aria-label={showPassword ? t("authentication.hidePassword") : t("authentication.showPassword")}
                onClick={() => setShowPassword((s) => !s)}
                className="absolute end-3 top-1/2 -translate-y-1/2 text-charcoal/50 transition hover:text-charcoal"
              >
                {showPassword ? (
                  <EyeOff className="h-5 w-5" strokeWidth={2} />
                ) : (
                  <Eye className="h-5 w-5" strokeWidth={2} />
                )}
              </button>
            </div>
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
            {busy ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <LogIn className="h-5 w-5" strokeWidth={2.2} />
            )}
            {t("authentication.adminLogin")}
          </button>
        </form>
      </div>
    </main>
  );
}
