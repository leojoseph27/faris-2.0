"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { useI18n } from "./I18nProvider";
import FitText from "./FitText";
import type { EndProgress } from "@/lib/endProgress";

/* Layout thresholds for the two action pills. The card is 310px wide
   (262px inner), so a side-by-side pill offers ~109px of text width.
   Labels that would need less than MIN_SIDE_FONT px in that half-width
   pill get the vertically stacked layout instead — a full-width pill
   (~246px of text width) keeps them at the full 16px English size.
   Spec: shrink per language down to a readable minimum, but prefer
   stacking over excessive shrinking. */
const MAX_FONT = 16;
const MIN_SIDE_FONT = 14;
/** Text width available in one half-width pill (109px) minus safety. */
const SIDE_TEXT_BUDGET = 105;
/** Full-width pill text budget (262px inner minus side padding). */
const STACKED_TEXT_BUDGET = 246;

/** Largest px size ≤ max at which `text` (bold, single line) fits
    `budget` px, measured with a hidden probe span in the real webfont. */
function fittedSize(text: string, max: number, budget: number): number {
  const probe = document.createElement("span");
  probe.style.cssText =
    "position:absolute;visibility:hidden;white-space:nowrap;font-weight:700;line-height:normal;";
  probe.textContent = text;
  document.body.appendChild(probe);
  let size = max;
  for (; size > 8; size -= 1) {
    probe.style.fontSize = `${size}px`;
    if (probe.getBoundingClientRect().width <= budget) break;
  }
  probe.remove();
  return size;
}

const OVERLAY_CLASS =
  "animate-fade-in fixed inset-0 z-[65] flex items-center justify-center bg-black/60";
const CARD_CLASS =
  "animate-pop-in relative mx-6 w-full max-w-[310px] rounded-[30px] bg-white px-6 pb-6 pt-7 text-center shadow-[0_30px_70px_rgba(0,0,0,0.35)]";

/**
 * End-task progress card, shown while the end is in flight: the same stop
 * badge and card as the confirmation, with the 1 → 75 → 100% bar (see
 * lib/endProgress) in place of the actions. Nothing here can be dismissed
 * — the end is already running.
 */
function EndProgressCard({ progress }: { progress: EndProgress }) {
  const { t } = useI18n();
  const { value } = useSyncExternalStore(
    progress.subscribe,
    progress.getSnapshot,
    progress.getSnapshot,
  );
  const percent = Math.round(value);

  return (
    <div className={OVERLAY_CLASS} role="dialog" aria-modal="true" aria-busy="true">
      <div className={CARD_CLASS}>
        <div className="mx-auto flex h-[64px] w-[64px] items-center justify-center rounded-full bg-[#FDE2E0]">
          <span className="flex h-[24px] w-[24px] items-center justify-center rounded-[6px] bg-[#FF1F1F]" />
        </div>

        <h2 className="anywhere mt-[16px] text-[23px] font-bold leading-[1.25] tracking-[-0.01em] text-charcoal">
          {t("ending")}
        </h2>

        {/* Bar and percentage read the same value, so they always agree. */}
        <div
          role="progressbar"
          aria-label={t("ending")}
          aria-valuemin={1}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="mt-[20px] h-[12px] overflow-hidden rounded-full bg-[#FDE2E0]"
        >
          <div
            className="h-full rounded-full bg-[#FF1F1F] shadow-[0_4px_14px_rgba(255,31,31,0.45)]"
            style={{ width: `${value}%` }}
          />
        </div>
        <p className="mt-[12px] text-[17px] font-bold tabular-nums text-charcoal">{percent}%</p>
      </div>
    </div>
  );
}

/**
 * End-task confirmation modal (Upgrade 07).
 * Dark translucent overlay + centred white card with stop icon, heading,
 * and No, Cancel / Yes, End Task actions. Confirming hands off to
 * onConfirm, which completes the session — the popup itself never ends it.
 * While `ending` is true the card is replaced by the progress card; the
 * value comes from `progress`, which outlives this dialog (the location
 * step unmounts it before the request goes out).
 */
export default function EndDialog({
  onClose,
  onConfirm,
  ending,
  progress,
}: {
  onClose: () => void;
  onConfirm: () => void;
  ending: boolean;
  progress: EndProgress;
}) {
  const { t, lang } = useI18n();
  /* Side-by-side pills only when both translated labels fit at a readable
     size; otherwise the actions stack vertically at full 16px. Measured
     against the REAL webfont (Tamil/Malayalam glyphs are much wider than
     Latin), and re-measured when fonts finish loading or the language
     changes, so the choice is always based on true metrics. The probe
     result is also fed to FitText as its font ceiling — FitText only
     shrinks further if the real render still disagrees. */
  const [layout, setLayout] = useState({ stacked: false, cancelMax: MAX_FONT, yesMax: MAX_FONT });

  useEffect(() => {
    const measure = () => {
      const yesLabel = t("endYes");
      const cancelMax = fittedSize(t("cancelNo"), MAX_FONT, SIDE_TEXT_BUDGET);
      const yesMax = fittedSize(yesLabel, MAX_FONT, SIDE_TEXT_BUDGET);
      const stacked =
        cancelMax < MIN_SIDE_FONT ||
        yesMax < MIN_SIDE_FONT ||
        fittedSize(t("cancelNo"), MAX_FONT, STACKED_TEXT_BUDGET) < MIN_SIDE_FONT ||
        fittedSize(yesLabel, MAX_FONT, STACKED_TEXT_BUDGET) < MIN_SIDE_FONT;
      setLayout({
        stacked,
        cancelMax: stacked ? MAX_FONT : cancelMax,
        yesMax: stacked ? MAX_FONT : yesMax,
      });
    };
    measure();
    // Webfonts land asynchronously after mount; re-decide when they do.
    document.fonts?.ready.then(measure).catch(() => undefined);
    document.fonts?.addEventListener("loadingdone", measure);
    return () => document.fonts?.removeEventListener("loadingdone", measure);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  const { stacked, cancelMax, yesMax } = layout;

  if (ending) return <EndProgressCard progress={progress} />;

  return (
    <div
      className={OVERLAY_CLASS}
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className={CARD_CLASS}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Close */}
        <button
          type="button"
          aria-label={t("close")}
          onClick={onClose}
          disabled={ending}
          className="absolute end-[16px] top-[16px] flex h-[36px] w-[36px] items-center justify-center rounded-full text-[#8E8E93] transition active:scale-95 disabled:opacity-40"
        >
          <X className="h-[24px] w-[24px]" strokeWidth={2.2} />
        </button>

        {/* Stop icon badge */}
        <div className="mx-auto flex h-[64px] w-[64px] items-center justify-center rounded-full bg-[#FDE2E0]">
          <span className="flex h-[24px] w-[24px] items-center justify-center rounded-[6px] bg-[#FF1F1F]" />
        </div>

        <h2 className="anywhere mt-[16px] text-[23px] font-bold leading-[1.25] tracking-[-0.01em] text-charcoal">
          {t("endConfirmTitle")}
        </h2>
        <p className="anywhere mt-[8px] text-[17px] leading-snug text-[#8E8E93]">
          {t("endConfirmBody")}
        </p>

        {/* Actions — single-line labels; FitText shrinks a long translation
            per language (never English, which fits at max=16). Languages
            whose labels cannot fit side by side at a readable size stack
            the two pills vertically at full width instead. */}
        <div
          className={`end-dialog-actions mt-[22px] flex items-stretch gap-[12px] ${
            stacked ? "flex-col" : ""
          }`}
        >
          <button
            type="button"
            onClick={onClose}
            disabled={ending}
            className="btn-adaptive end-dialog-btn flex min-h-[54px] flex-1 rounded-full bg-[#ECEEF6] text-charcoal transition active:scale-[0.98] disabled:opacity-50"
          >
            <FitText max={cancelMax} min={10} nowrap className="font-bold text-charcoal">
              {t("cancelNo")}
            </FitText>
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={ending}
            className="btn-adaptive end-dialog-btn flex min-h-[54px] flex-1 rounded-full bg-[#FF1F1F] shadow-[0_8px_20px_rgba(255,31,31,0.35)] transition active:scale-[0.98] disabled:opacity-60"
          >
            <FitText max={yesMax} min={10} nowrap className="font-bold text-white">
              {ending ? t("ending") : t("endYes")}
            </FitText>
          </button>
        </div>
      </div>
    </div>
  );
}
