"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2, TriangleAlert, RotateCcw } from "lucide-react";
import { useI18n } from "./I18nProvider";
import FitText from "./FitText";

export type PermissionProbe = () => Promise<"granted" | "denied" | "unknown">;
export type PermissionAsk = () => Promise<
  { ok: true } | { ok: false; reason: "denied" | "unavailable" | "insecure" | "unsupported" }
>;

export interface PermissionText {
  title: string;
  explain: string;
  note: string;
  allow: string;
  requesting: string;
  deniedTitle: string;
  deniedBody: string;
  errorTitle: string;
  errorBody: string;
  unsupportedTitle: string;
  unsupportedBody: string;
}

type Stage = "checking" | "explain" | "requesting" | "denied" | "error" | "unsupported";

/**
 * The app's custom permission dialog — the same card, icon badge, type,
 * buttons and overlay as the Location permission popup — for any
 * permission. Shown BEFORE the browser's native prompt.
 *
 * - `probe` reads the stored permission state (never shows a prompt):
 *     granted → onGranted immediately, no dialog
 *     denied  → the dialog opens on its blocked message; the browser is
 *               not asked again until the user taps Retry
 *     unknown → the explanation dialog
 * - `ask` runs only from the Allow tap, which is what lets iOS Safari
 *   show the native prompt. It must resolve without re-prompting later.
 * - Not Now is always available and simply closes the dialog.
 */
export default function PermissionRequest({
  icon,
  text,
  probe,
  ask,
  onGranted,
  onNotNow,
}: {
  /** Icon for the badge, e.g. <Camera className="h-[28px] w-[28px] text-[#1A8F36]" strokeWidth={2.2} /> */
  icon: ReactNode;
  text: PermissionText;
  probe: PermissionProbe;
  ask: PermissionAsk;
  onGranted: () => void;
  onNotNow: () => void;
}) {
  const { t } = useI18n();
  const [stage, setStage] = useState<Stage>("checking");
  const [busy, setBusy] = useState(false);
  /** Guard so rapid double-taps cannot fire two requests. */
  const requestingRef = useRef(false);
  /** The dialog can be dismissed/unmounted while a request is in
   *  flight — a late resolution must NOT open the feature. */
  const aliveRef = useRef(true);
  /** The parent passes new inline callbacks on every render. */
  const onGrantedRef = useRef(onGranted);
  onGrantedRef.current = onGranted;

  useEffect(() => {
    let active = true;
    aliveRef.current = true;
    void probe().then((state) => {
      if (!active) return;
      if (state === "granted") onGrantedRef.current(); // nothing to ask
      else setStage(state === "denied" ? "denied" : "explain");
    });
    return () => {
      active = false;
      aliveRef.current = false;
    };
  }, [probe]);

  const allow = useCallback(async () => {
    if (requestingRef.current) return;
    requestingRef.current = true;
    setBusy(true);
    setStage("requesting");
    const res = await ask();
    requestingRef.current = false;
    if (!aliveRef.current) return; // dismissed mid-flight: drop the result
    setBusy(false);
    if (res.ok) {
      onGrantedRef.current();
    } else if (res.reason === "denied") {
      setStage("denied");
    } else if (res.reason === "insecure" || res.reason === "unsupported") {
      setStage("unsupported");
    } else {
      setStage("error");
    }
  }, [ask]);

  if (stage === "checking") return null;

  const blocked = stage === "denied" || stage === "unsupported";
  const title =
    stage === "denied"
      ? text.deniedTitle
      : stage === "unsupported"
        ? text.unsupportedTitle
        : stage === "error"
          ? text.errorTitle
          : text.title;
  const body =
    stage === "denied"
      ? text.deniedBody
      : stage === "unsupported"
        ? text.unsupportedBody
        : stage === "error"
          ? text.errorBody
          : text.explain;

  return (
    <div
      className="animate-fade-in fixed inset-0 z-[60] flex items-center justify-center bg-black/60 px-6"
      role="dialog"
      aria-modal="true"
      aria-label={text.title}
    >
      <div className="animate-pop-in w-full max-w-[340px] rounded-[30px] bg-white px-6 pb-6 pt-7 text-center shadow-[0_30px_70px_rgba(0,0,0,0.35)]">
        {/* Icon badge */}
        <div
          className={`mx-auto flex h-[64px] w-[64px] items-center justify-center rounded-full ${
            blocked ? "bg-[#FDE2E0]" : "bg-[#E4F8EA]"
          }`}
        >
          {stage === "requesting" ? (
            <Loader2 className="h-[28px] w-[28px] animate-spin text-[#1A8F36]" />
          ) : blocked ? (
            <TriangleAlert className="h-[28px] w-[28px] text-[#FF1F1F]" strokeWidth={2.2} />
          ) : (
            icon
          )}
        </div>

        <h2 className="anywhere mt-[14px] text-[21px] font-bold leading-snug text-charcoal">{title}</h2>
        <p className="anywhere mt-[8px] text-[15px] leading-relaxed text-[#8E8E93]">
          {stage === "requesting" ? text.requesting : body}
        </p>
        {stage === "explain" && (
          <p className="anywhere mt-[6px] text-[13px] leading-snug text-[#8E8E93]/80">{text.note}</p>
        )}

        {/* Actions */}
        <div className="mt-[18px] flex flex-col gap-[10px]">
          {(stage === "explain" || stage === "denied" || stage === "error") && (
            <button
              type="button"
              onClick={() => void allow()}
              disabled={busy}
              className="btn-adaptive flex min-h-[56px] w-full rounded-full bg-[#087BFA] text-white shadow-[0_12px_28px_rgba(8,123,250,0.35)] transition active:scale-[0.98] disabled:opacity-60"
            >
              {busy ? (
                <Loader2 className="h-[22px] w-[22px] animate-spin" />
              ) : stage === "explain" ? (
                <FitText max={17} min={10} maxLines={2} className="font-bold">
                  {text.allow}
                </FitText>
              ) : (
                <span className="flex items-center justify-center gap-[8px] font-bold">
                  <RotateCcw className="h-[18px] w-[18px]" />
                  <FitText max={17} min={10} maxLines={2}>{t("locRetry")}</FitText>
                </span>
              )}
            </button>
          )}
          {/* Not Now stays enabled while requesting — the alive-guard drops any
              late result, so cancelling mid-request is always safe. */}
          <button
            type="button"
            onClick={onNotNow}
            className="btn-adaptive flex min-h-[50px] w-full items-center justify-center rounded-full bg-[#F2F3F8] text-[16px] font-semibold text-charcoal/70 transition active:scale-[0.98] disabled:opacity-50"
          >
            <FitText max={16} min={10} maxLines={2}>{t("locNotNow")}</FitText>
          </button>
        </div>
      </div>
    </div>
  );
}
