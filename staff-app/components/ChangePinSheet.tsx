"use client";

import { useEffect, useState } from "react";
import { useI18n } from "./I18nProvider";

/**
 * Change PIN (staff profile action). Requires the CURRENT PIN as the
 * identity check — the server verifies it with the same escalating lockout
 * as the sign-in step. PINs live only in component memory; nothing is
 * stored client-side.
 */
export default function ChangePinSheet({
  onClose,
  onDone,
}: {
  onClose: () => void;
  /** Called after a successful change (parent shows the success state). */
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [step, setStep] = useState<0 | 1 | 2>(0); // which pad is active
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Keep the sheet above the on-screen keyboard (Chrome/Android overlay the
  // layout viewport; iOS never resizes it): lift by what the keyboard covers.
  const [kb, setKb] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const sync = () => setKb(Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)));
    sync();
    vv.addEventListener("resize", sync);
    vv.addEventListener("scroll", sync);
    return () => {
      vv.removeEventListener("resize", sync);
      vv.removeEventListener("scroll", sync);
    };
  }, []);

  const submit = async () => {
    if (next !== confirm) {
      setError(t("pinMismatch"));
      setNext("");
      setConfirm("");
      setStep(1);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/staff/verify/change-pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPin: current, newPin: next }),
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; code?: string } | null;
      setBusy(false);
      if (res.ok && body?.ok) {
        onDone();
        return;
      }
      if (body?.code === "pin_format") setError(t("pinFormatError"));
      else if (body?.code === "pin_same") setError(t("changePinSame"));
      else if (body?.code === "pin_locked") setError(t("pinLocked"));
      else setError(t("pinInvalid"));
      setCurrent("");
      setNext("");
      setConfirm("");
      setStep(0);
    } catch {
      setBusy(false);
      setError(t("pinInvalid"));
    }
  };

  const labels = [t("changePinCurrent"), t("changePinNew"), t("pinConfirmNew")];
  const values = [current, next, confirm];
  const setAt = (v: string) => {
    const digits = v.replace(/\D/g, "").slice(0, 4);
    if (step === 0) setCurrent(digits);
    if (step === 1) setNext(digits);
    if (step === 2) setConfirm(digits);
    if (digits.length === 4) {
      if (step < 2) setStep((s) => (s + 1) as 0 | 1 | 2);
      else void submit();
    }
  };

  return (
    <div
      className="animate-fade-in fixed inset-x-0 top-0 z-[70] flex items-end bg-black/60"
      style={{ bottom: kb, paddingTop: "env(safe-area-inset-top)" }}
      role="dialog"
      aria-modal="true"
      aria-label={t("changePinTitle")}
      onClick={busy ? undefined : onClose}
    >
      <div
        className="animate-slide-up max-h-full w-full overflow-y-auto rounded-t-[32px] bg-white px-6 pb-8 pt-3 shadow-[0_-16px_50px_rgba(0,0,0,0.30)]"
        style={{
          paddingBottom: kb > 0 ? "20px" : "calc(28px + env(safe-area-inset-bottom))",
          paddingLeft: "max(24px, env(safe-area-inset-left))",
          paddingRight: "max(24px, env(safe-area-inset-right))",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <span className="mx-auto block h-[5px] w-[64px] rounded-full bg-[#C9CCD6]" aria-hidden="true" />
        <h2 className="mt-3 text-center text-[22px] font-bold text-charcoal">{t("changePinTitle")}</h2>
        <p className="mt-1 text-center text-[14px] text-charcoal/60">{labels[step]}</p>
        <input
          type="password"
          inputMode="numeric"
          autoComplete="off"
          autoFocus
          maxLength={4}
          placeholder="••••"
          aria-label={labels[step]}
          value={values[step]}
          onChange={(e) => setAt(e.target.value)}
          disabled={busy}
          className="mx-auto mt-5 block w-[200px] rounded-[16px] border border-[#D5DBEA] bg-[#F7F8FF] px-4 py-3 text-center text-[22px] font-bold tracking-[0.5em] text-charcoal outline-none focus:border-[#6C5CE7]"
        />
        {error && (
          <p role="alert" className="mt-3 text-center text-[14px] font-semibold text-end-red">{error}</p>
        )}
        <div className="mt-5 flex gap-3">
          <button
            type="button"
            onClick={() => {
              if (step > 0) setStep((s) => (s - 1) as 0 | 1 | 2);
              else onClose();
            }}
            disabled={busy}
            className="btn-adaptive min-h-[52px] flex-1 rounded-full bg-[#E9ECF8] text-[17px] font-bold text-charcoal transition active:scale-[0.98] disabled:opacity-50"
          >
            {step > 0 ? t("back") : t("close")}
          </button>
        </div>
      </div>
    </div>
  );
}
