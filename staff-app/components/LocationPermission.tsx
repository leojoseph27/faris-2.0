"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MapPin, Loader2, TriangleAlert, RotateCcw } from "lucide-react";
import { useI18n } from "./I18nProvider";
import FitText from "./FitText";
import {
  requestLocation,
  locationPermissionState,
  type LocationFailureReason,
} from "@/lib/location";

type Stage = "explain" | "locating" | "denied" | "error" | "unsupported";

/**
 * Custom location-permission dialog shown BEFORE the browser's native
 * geolocation prompt — after successful face verification when a task
 * starts, and again when a task is ended.
 *
 * - With `autoPrompt` (check-in / ticket-start flow): the request fires on
 *   mount whenever the browser would accept it — "granted", or "prompt"
 *   where the NATIVE browser prompt appears. The member has just finished
 *   the PIN step, so no further in-app screen or tap is needed; the native
 *   prompt (or the silent read) leads straight on to the check-in / start
 *   API. The explainer stays only for the states that genuinely need it:
 *   denied, unsupported, insecure, or a failed fix.
 * - Without `autoPrompt` (task end): nothing geographic happens until the
 *   user taps "Allow Location" — that tap is what surfaces the native
 *   iOS/browser prompt.
 * - Previously denied: the dialog opens directly on the blocked message
 *   and the browser is NOT asked again until the user taps Retry — no
 *   repeated native prompting.
 * - "unavailable"/"timeout" show a retry action.
 * - Insecure/unsupported browsers get an explicit explanation.
 * - Arabic flips the whole layout through the document dir; FitText
 *   keeps long translations on one line inside the buttons.
 */
export default function LocationPermission({
  onGranted,
  onCancel,
  autoPrompt = false,
}: {
  onGranted: (pos: GeolocationPosition) => void;
  onCancel: () => void;
  /** Request the fix on mount when the browser would accept it (see above). */
  autoPrompt?: boolean;
}) {
  const { t } = useI18n();
  const [stage, setStage] = useState<Stage>("explain");
  const [busy, setBusy] = useState(false);
  /** Guard so rapid double-taps cannot fire two geolocation requests. */
  const requestingRef = useRef(false);
  /** The dialog can be cancelled/unmounted while a request is in
   *  flight — a late resolution must NOT start the task. */
  const aliveRef = useRef(true);
  /** The parent passes a new inline callback on every render; read it
   *  through a ref so `attempt` (and the effect below) stay stable and the
   *  permission check runs once per open, not once per parent re-render. */
  const onGrantedRef = useRef(onGranted);
  onGrantedRef.current = onGranted;

  const attempt = useCallback(async () => {
    if (requestingRef.current) return;
    requestingRef.current = true;
    setBusy(true);
    setStage("locating");
    const res = await requestLocation();
    requestingRef.current = false;
    if (!aliveRef.current) return; // cancelled mid-flight: drop the result
    setBusy(false);
    if (res.ok) {
      onGrantedRef.current(res.pos);
    } else if (res.reason === "denied") {
      setStage("denied");
    } else if (res.reason === "unsupported" || res.reason === "insecure") {
      setStage("unsupported");
    } else {
      setStage("error");
    }
  }, []);

  useEffect(() => {
    // StrictMode double-mount: the first cleanup marks us dead; clear it
    // for the real mount (same pattern as AudioRecorder).
    let active = true;
    aliveRef.current = true;

    // Reading the stored permission state never shows a prompt. Granted →
    // skip the explanation and read the position now. With `autoPrompt`
    // (check-in / ticket-start), a "prompt" state ALSO reads the position
    // straight away: the native browser prompt it surfaces is not an
    // in-app screen, so the member is not shown another step after the
    // PIN. Denied → open on the blocked message without asking the
    // browser again. Anything else without `autoPrompt` → explain first;
    // the geolocation request then happens only on the Allow tap.
    void locationPermissionState().then((state) => {
      if (!active) return;
      if (state === "denied") setStage("denied");
      else if (state === "granted" || (autoPrompt && state !== "unsupported")) void attempt();
    });

    return () => {
      active = false;
      aliveRef.current = false;
    };
  }, [attempt, autoPrompt]);

  const body =
    stage === "denied"
      ? t("locDeniedBody")
      : stage === "unsupported"
        ? t("locUnsupportedBody")
        : stage === "error"
          ? t("locErrorBody")
          : t("locExplain");

  return (
    <div
      className="animate-fade-in fixed inset-0 z-[60] flex items-center justify-center bg-black/60 px-6"
      role="dialog"
      aria-modal="true"
      aria-label={t("locTitle")}
    >
      <div className="animate-pop-in w-full max-w-[340px] rounded-[30px] bg-white px-6 pb-6 pt-7 text-center shadow-[0_30px_70px_rgba(0,0,0,0.35)]">
        {/* Icon badge */}
        <div
          className={`mx-auto flex h-[64px] w-[64px] items-center justify-center rounded-full ${
            stage === "denied" || stage === "unsupported"
              ? "bg-[#FDE2E0]"
              : "bg-[#E4F8EA]"
          }`}
        >
          {stage === "locating" ? (
            <Loader2 className="h-[28px] w-[28px] animate-spin text-[#1A8F36]" />
          ) : stage === "denied" || stage === "unsupported" ? (
            <TriangleAlert className="h-[28px] w-[28px] text-[#FF1F1F]" strokeWidth={2.2} />
          ) : (
            <MapPin className="h-[28px] w-[28px] text-[#1A8F36]" strokeWidth={2.2} />
          )}
        </div>

        <h2 className="anywhere mt-[14px] text-[21px] font-bold leading-snug text-charcoal">
          {stage === "denied"
            ? t("locDeniedTitle")
            : stage === "unsupported"
              ? t("locUnsupportedTitle")
              : stage === "error"
                ? t("locErrorTitle")
                : t("locTitle")}
        </h2>
        <p className="anywhere mt-[8px] text-[15px] leading-relaxed text-[#8E8E93]">
          {stage === "locating" ? t("locLocating") : body}
        </p>
        {stage === "explain" && (
          <p className="anywhere mt-[6px] text-[13px] leading-snug text-[#8E8E93]/80">
            {t("locNote")}
          </p>
        )}

        {/* Actions */}
        <div className="mt-[18px] flex flex-col gap-[10px]">
          {(stage === "explain" || stage === "denied" || stage === "error") && (
            <button
              type="button"
              onClick={() => void attempt()}
              disabled={busy}
              className="btn-adaptive flex min-h-[56px] w-full rounded-full bg-[#087BFA] text-white shadow-[0_12px_28px_rgba(8,123,250,0.35)] transition active:scale-[0.98] disabled:opacity-60"
            >
              {busy ? (
                <Loader2 className="h-[22px] w-[22px] animate-spin" />
              ) : stage === "explain" ? (
                <FitText max={17} min={10} maxLines={2} className="font-bold">
                  {t("locAllow")}
                </FitText>
              ) : (
                <span className="flex items-center justify-center gap-[8px] font-bold">
                  <RotateCcw className="h-[18px] w-[18px]" />
                  <FitText max={17} min={10} maxLines={2}>{t("locRetry")}</FitText>
                </span>
              )}
            </button>
          )}
          {/* Not Now stays enabled while locating — the alive-guard drops any
              late result, so cancelling mid-request is always safe. */}
          <button
            type="button"
            onClick={onCancel}
            className="btn-adaptive flex min-h-[50px] w-full items-center justify-center rounded-full bg-[#F2F3F8] text-[16px] font-semibold text-charcoal/70 transition active:scale-[0.98] disabled:opacity-50"
          >
            <FitText max={16} min={10} maxLines={2}>{t("locNotNow")}</FitText>
          </button>
        </div>
      </div>
    </div>
  );
}
