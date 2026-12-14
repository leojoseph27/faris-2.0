"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Delete } from "lucide-react";
import { useI18n } from "./I18nProvider";
import SelfieVerification from "./SelfieVerification";
import { Tooltip } from "@/components/Tooltip";

/**
 * Two-step identity verification — FACE FIRST, PIN second.
 *
 * Screen 1: the existing front-camera face verification runs immediately —
 * the server-side match identifies the registered employee (no name
 * selection anywhere). The matched frame is saved as private evidence and
 * a short-lived face-identified authorization is issued.
 * Screen 2: "Welcome, <name>" with the four-digit PIN for THAT identified
 * account. The PIN is validated against the member the face matched (never
 * an id from the browser), so one employee's face can never be paired with
 * another employee's PIN.
 * Screen 3: the combined single-use authorization continues the original
 * requested workflow.
 *
 * No PIN yet? After the face match the member creates one (enter + confirm)
 * and continues straight into their action — the same capture authorises it.
 * Forgotten PIN? Face-verified recovery sets a replacement, then the normal
 * flow resumes.
 *
 * The face/PIN tokens live only in this component's memory — never in
 * storage, never logged. Cancelling discards everything.
 */

export type PinFlowPurpose = "check_in" | "task_start" | "end_task";

interface Identified {
  userId: number;
  name: string;
  token: string;
}

/** Keypad input for one 4-digit code (masked, leading zeroes kept). */
function PinPad({
  length = 4,
  onSubmit,
  busy,
}: {
  length?: number;
  onSubmit: (pin: string) => void;
  busy?: boolean;
}) {
  const { t } = useI18n();
  const [pin, setPin] = useState("");
  const complete = pin.length === length;
  useEffect(() => {
    if (complete && !busy) {
      const pinValue = pin;
      const id = window.setTimeout(() => {
        setPin("");
        onSubmit(pinValue);
      }, 150);
      return () => window.clearTimeout(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [complete, busy]);
  const press = (d: string) => setPin((p) => (p.length < length ? p + d : p));
  const back = () => setPin((p) => p.slice(0, -1));
  return (
    <div className="flex w-full flex-col items-center gap-5">
      <div className="flex items-center gap-[14px]" aria-hidden="true">
        {Array.from({ length }).map((_, i) => (
          <span
            key={i}
            className={`h-[16px] w-[16px] rounded-full border-2 transition ${
              i < pin.length ? "border-[#6C5CE7] bg-[#6C5CE7]" : "border-[#C9CCD6] bg-transparent"
            }`}
          />
        ))}
      </div>
      {/* real input for accessibility; visually hidden */}
      <input
        type="password"
        inputMode="numeric"
        autoComplete="off"
        aria-label={t("pinEnter")}
        value={pin}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, "").slice(0, length);
          setPin(digits);
        }}
        className="sr-only"
      />
      {/* Keypads keep 1-2-3 left-to-right in every language (phone convention). */}
      <div dir="ltr" className="grid w-full max-w-[300px] grid-cols-3 gap-[10px]">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <button
            key={d}
            type="button"
            onClick={() => press(d)}
            disabled={busy}
            className="h-[clamp(52px,8dvh,62px)] rounded-[18px] bg-white text-[24px] font-bold text-charcoal shadow-[0_2px_8px_rgba(30,41,82,0.08)] transition active:scale-95 disabled:opacity-50"
          >
            {d}
          </button>
        ))}
        <span />
        <button
          type="button"
          onClick={() => press("0")}
          disabled={busy}
          className="h-[clamp(52px,8dvh,62px)] rounded-[18px] bg-white text-[24px] font-bold text-charcoal shadow-[0_2px_8px_rgba(30,41,82,0.08)] transition active:scale-95 disabled:opacity-50"
        >
          0
        </button>
        <Tooltip label={t("a11yDeleteDigit")}>
          <button
            type="button"
            aria-label={t("a11yDeleteDigit")}
            onClick={back}
            disabled={busy}
            className="flex h-[clamp(52px,8dvh,62px)] items-center justify-center rounded-[18px] bg-white text-charcoal shadow-[0_2px_8px_rgba(30,41,82,0.08)] transition active:scale-95 disabled:opacity-50"
          >
            <Delete className="h-[22px] w-[22px]" strokeWidth={2} />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

/** Enter + confirm a new PIN (enrollment after a face match / recovery). */
function PinSetPad({
  title,
  onSet,
  busy,
}: {
  title: string;
  onSet: (pin: string) => void;
  busy?: boolean;
}) {
  const { t } = useI18n();
  const [first, setFirst] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  return confirming ? (
    <>
      <p className="text-center text-[17px] font-bold text-charcoal">{t("pinConfirmNew")}</p>
      <PinPad
        busy={busy}
        onSubmit={(pin) => {
          if (pin === first) {
            onSet(pin);
          } else {
            setMismatch(true);
            setFirst(null);
            setConfirming(false);
          }
        }}
      />
      {mismatch && (
        <p role="alert" className="text-center text-[14px] font-semibold text-end-red">{t("pinMismatch")}</p>
      )}
    </>
  ) : (
    <>
      <p className="text-center text-[17px] font-bold text-charcoal">{title}</p>
      <PinPad
        busy={busy}
        onSubmit={(pin) => {
          setFirst(pin);
          setMismatch(false);
          setConfirming(true);
        }}
      />
    </>
  );
}

function StepIndicator({ active }: { active: 1 | 2 }) {
  const { t } = useI18n();
  return (
    <div className="flex items-center justify-center gap-1.5 text-[13px] font-bold" aria-hidden="true">
      <span className={`rounded-full px-2.5 py-1 ${active === 1 ? "bg-[#6C5CE7] text-white" : "bg-white/70 text-charcoal/50"}`}>
        {t("faceStepTitle")}
      </span>
      <span className="rtl-flip text-charcoal/40">→</span>
      <span className={`rounded-full px-2.5 py-1 ${active === 2 ? "bg-[#6C5CE7] text-white" : "bg-white/70 text-charcoal/50"}`}>
        {t("pinStepTitle")}
      </span>
    </div>
  );
}

export default function PinVerificationFlow({
  purpose,
  taskId,
  onComplete,
  onCancel,
}: {
  purpose: PinFlowPurpose;
  taskId?: number | null;
  /** Called with the combined verification once BOTH steps succeeded. */
  onComplete: (verification: {
    token: string;
    userId: number;
    name: string;
    expiresAt: string;
  }) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  type Phase = "face" | "pin" | "enrollSet" | "resetFace" | "resetSet";
  const [phase, setPhase] = useState<Phase>("face");
  const [identified, setIdentified] = useState<Identified | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Face tokens (identification / recovery) — memory only. */
  const faceTokenRef = useRef<string | null>(null);


  /** PIN step against the identified member. */
  const submitPin = useCallback(
    async (pin: string) => {
      if (!identified) return;
      setBusy(true);
      setError(null);
      try {
        const res = await fetch("/api/staff/verify/pin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: identified.token, pin }),
        });
        const body = (await res.json().catch(() => null)) as
          | { ok?: boolean; token?: string; tokenExpiresAt?: string; code?: string }
          | null;
        if (res.ok && body?.ok && body.token) {
          setBusy(false);
          onComplete({
            token: body.token,
            userId: identified.userId,
            name: identified.name,
            expiresAt: body.tokenExpiresAt ?? "",
          });
          return;
        }
        if (body?.code === "pin_not_set") {
          setBusy(false);
          setError(null);
          setNotice(t("pinNoPin"));
          setPhase("enrollSet");
          return;
        }
        setBusy(false);
        setError(
          body?.code === "pin_locked"
            ? t("pinLocked")
            : body?.code === "verification_invalid" || body?.code === "used" || body?.code === "expired"
              ? t("verifyFaceAgain")
              : t("pinInvalid"),
        );
        if (body?.code === "verification_invalid" || body?.code === "used" || body?.code === "expired") {
          // The identification died: back to the camera.
          setIdentified(null);
          setPhase("face");
        }
      } catch {
        setBusy(false);
        setError(t("verifyFaceAgain"));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [identified, onComplete],
  );

  /** Enrollment (account had no PIN): create one, continue immediately. */
  const submitEnroll = useCallback(
    async (pin: string) => {
      if (!identified) return;
      setBusy(true);
      setError(null);
      try {
        const res = await fetch("/api/staff/verify/enroll-pin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: identified.token, pin }),
        });
        const body = (await res.json().catch(() => null)) as
          | { ok?: boolean; token?: string; tokenExpiresAt?: string; code?: string }
          | null;
        if (res.ok && body?.ok && body.token) {
          setBusy(false);
          onComplete({
            token: body.token,
            userId: identified.userId,
            name: identified.name,
            expiresAt: body.tokenExpiresAt ?? "",
          });
          return;
        }
        setBusy(false);
        setError(body?.code === "verification_invalid" ? t("verifyFaceAgain") : t("pinSetFail"));
        if (body?.code === "verification_invalid") {
          setIdentified(null);
          setPhase("face");
        }
      } catch {
        setBusy(false);
        setError(t("pinSetFail"));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [identified, onComplete],
  );

  /** Recovery (forgot PIN): set the replacement, then re-verify the face. */
  const submitReset = useCallback(
    async (pin: string) => {
      setBusy(true);
      setError(null);
      try {
        const res = await fetch("/api/staff/verify/reset-pin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: faceTokenRef.current, pin }),
        });
        setBusy(false);
        if (res.ok) {
          faceTokenRef.current = null;
          setNotice(t("pinResetDone"));
          setIdentified(null);
          setPhase("face");
          return;
        }
        setError(t("pinSetFail"));
      } catch {
        setBusy(false);
        setError(t("pinSetFail"));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // The FIRST screen is the camera itself (face identification runs here).
  if (phase === "face" || phase === "resetFace") {
    const facePurpose = phase === "resetFace" ? "pin_reset" : purpose;
    return (
      <>
        <div
          className="animate-fade-in pointer-events-none fixed inset-x-0 top-0 z-[75] flex justify-center pt-[max(10px,env(safe-area-inset-top))]"
          aria-hidden="true"
        >
          <StepIndicator active={1} />
        </div>
        <SelfieVerification
          purpose={facePurpose}
          onClose={() => {
            faceTokenRef.current = null;
            setError(null);
            if (phase === "resetFace") setPhase("pin");
            else onCancel();
          }}
          onVerified={(result) => {
            if (phase === "resetFace") {
              faceTokenRef.current = result.token;
              setPhase("resetSet");
              return;
            }
            setIdentified({
              userId: result.userId,
              name: result.name,
              token: result.token,
            });
            setNotice(null);
            setError(null);
            setPhase("pin");
          }}
        />
      </>
    );
  }


  return (
    <div
      className="animate-fade-in fixed inset-0 z-[70] flex flex-col bg-gradient-to-b from-[#F7F8FF] to-[#EDF1FF]"
      style={{
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "env(safe-area-inset-bottom)",
        paddingLeft: "env(safe-area-inset-left)",
        paddingRight: "env(safe-area-inset-right)",
      }}
      role="dialog"
      aria-modal="true"
      aria-label={t("verifyIdentity")}
    >
      <div className="flex items-center justify-between px-4 pt-4">
        <Tooltip label={t("back")}>
          <button
            type="button"
            aria-label={t("back")}
            onClick={() => {
              faceTokenRef.current = null;
              setIdentified(null);
              onCancel();
            }}
            className="flex h-[44px] w-[44px] items-center justify-center rounded-full bg-[#ECEEF6] text-charcoal transition active:scale-95"
          >
            <span className="text-[20px] font-bold">✕</span>
          </button>
        </Tooltip>
        <StepIndicator active={2} />
        <span className="h-[44px] w-[44px]" aria-hidden="true" />
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pt-[clamp(8px,3.5dvh,32px)]">
        {(phase === "pin" || phase === "enrollSet" || phase === "resetSet") && (
          <>
            {identified && phase === "pin" && (
              <>
                <h1 className="max-w-[90vw] text-center text-[clamp(21px,6.4vw,26px)] font-bold leading-tight text-charcoal [text-wrap:balance]">
                  <span className="anywhere">{identified.name}</span>
                </h1>
                <p className="mt-2 text-center text-[15px] text-charcoal/60">
                  {notice ?? t("pinEnter")}
                </p>
              </>
            )}
            {phase === "enrollSet" && (
              <p className="text-center text-[17px] font-bold text-charcoal">{t("pinCreateTitle")}</p>
            )}
            {phase === "resetSet" && (
              <p className="text-center text-[17px] font-bold text-charcoal">{t("pinNewEnter")}</p>
            )}
            <div className="mt-[clamp(12px,3.5dvh,32px)] w-full">
              {phase === "pin" && <PinPad busy={busy} onSubmit={submitPin} />}
              {phase === "enrollSet" && <PinSetPad busy={busy} title={t("pinCreateTitle")} onSet={submitEnroll} />}
              {phase === "resetSet" && <PinSetPad busy={busy} title={t("pinNewEnter")} onSet={submitReset} />}
            </div>
            {error && (
              <p role="alert" className="mt-4 max-w-[88vw] text-center text-[14px] font-semibold text-end-red">
                {error}
              </p>
            )}
            {phase === "pin" && (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setNotice(null);
                  setPhase("resetFace");
                }}
                className="mb-6 mt-auto inline-flex min-h-[44px] items-center px-4 text-[15px] font-semibold text-[#6C5CE7] underline-offset-4 hover:underline"
              >
                {t("pinForgot")}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
