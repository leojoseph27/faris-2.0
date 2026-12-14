"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { API_BASE } from "@/lib/api";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import AdminLanguageToggle from "@/components/AdminLanguageToggle";
import { Eye, EyeOff, Loader2, LogIn, ShieldCheck } from "lucide-react";
import { Tooltip } from "@/components/Tooltip";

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
    <main className="flex min-h-screen items-center justify-center px-5 py-10">
      <div className="glass-pop anim-dialog w-full max-w-[400px] rounded-[24px] p-7">
        <div className="mb-3 flex justify-end">
          <AdminLanguageToggle />
        </div>
        <div className="flex items-center justify-center gap-2">
          <span className="flex h-[34px] w-[34px] items-center justify-center rounded-[10px] bg-gradient-to-b from-[#8A6DFF] to-[#6A4BE6] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_4px_12px_-4px_rgba(106,75,230,0.6)]"><ShieldCheck className="h-[18px] w-[18px]" strokeWidth={2.2} /></span>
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
              className="field h-[46px]"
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
                className="field h-[46px] pe-12"
              />
              <Tooltip label={showPassword ? t("authentication.hidePassword") : t("authentication.showPassword")}>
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
              </Tooltip>
            </div>
          </div>

          {error && (
            <p role="alert" className="anim-notice rounded-[12px] border border-[#C21C12]/15 bg-[#FFEEEE]/90 px-4 py-2.5 text-center text-[13px] font-semibold text-[#B42318]">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="btn btn-lg btn-primary w-full"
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
