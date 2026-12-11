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
  "relative mx-6 w-full max-w-[310px] rounded-[30px] bg-white px-6 pb-6 pt-7 text-center shadow-[0_30px_70px_rgba(0,0,0,0.35)]";

/**
 * End-task confirmation modal (Upgrade 07).
 * Dark translucent overlay + centred white card with stop icon, heading,
 * and No, Cancel / Yes, End Task actions. Confirming hands off to
 * onConfirm, which completes the session — the popup itself never ends it.
 *
 * While `ending` is true the card stays exactly where it is and the Yes
 * pill itself becomes the progress button: a darker red fill grows inside
 * the pill from 1% to 75% and holds there until the server answers (see
 * lib/endProgress); 100% is reached only on the server's confirmation.
 * The value comes from `progress`, which outlives this dialog (the
 * location step unmounts it before the request goes out).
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
  const { value } = useSyncExternalStore(
    progress.subscribe,
    progress.getSnapshot,
    progress.getSnapshot,
  );
  const percent = Math.round(value);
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
      const cancelMax = fittedSize(t("cancelNo"), MAX_FONT, SIDE_TEXT_BUDGET);
      const yesMax = fittedSize(t("endYes"), MAX_FONT, SIDE_TEXT_BUDGET);
      const stacked =
        cancelMax < MIN_SIDE_FONT ||
        yesMax < MIN_SIDE_FONT ||
        fittedSize(t("cancelNo"), MAX_FONT, STACKED_TEXT_BUDGET) < MIN_SIDE_FONT ||
        fittedSize(t("endYes"), MAX_FONT, STACKED_TEXT_BUDGET) < MIN_SIDE_FONT;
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
  /* The loading label is longer than "Yes, End Task" and its digits are
     tabular (every percentage is the same width), so it is sized once for
     the widest case — "… 100%" — instead of being re-fitted every frame. */
  const budget = stacked ? STACKED_TEXT_BUDGET : SIDE_TEXT_BUDGET;
  const endingMax = fittedSize(`${t("ending")} 100%`, MAX_FONT, budget);

  return (
    <div
      className={OVERLAY_CLASS}
      role="dialog"
      aria-modal="true"
      aria-busy={ending || undefined}
      onClick={ending ? undefined : onClose}
    >
      <div
        // No entrance animation while the end is in flight: the card comes
        // back from the location step and must not move under the finger.
        className={`${CARD_CLASS}${ending ? "" : " animate-pop-in"}`}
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
          {/* The same pill in both states — same classes, size and place.
              Loading only adds the clipped fill and swaps the label, and
              keeps full colour instead of the disabled dimming. */}
          <button
            type="button"
            onClick={onConfirm}
            disabled={ending}
            role={ending ? "progressbar" : undefined}
            aria-label={ending ? t("ending") : undefined}
            aria-valuemin={ending ? 1 : undefined}
            aria-valuemax={ending ? 100 : undefined}
            aria-valuenow={ending ? percent : undefined}
            className="btn-adaptive end-dialog-btn relative flex min-h-[54px] flex-1 overflow-hidden rounded-full bg-[#FF1F1F] shadow-[0_8px_20px_rgba(255,31,31,0.35)] transition active:scale-[0.98] disabled:opacity-60 disabled:active:scale-[0.98]"
            style={ending ? { opacity: 1 } : undefined}
          >
            {/* Progress fill: darker red over the pill's own red, growing
                from the left and clipped by the pill's rounded corners. */}
            {ending && (
              <span
                aria-hidden="true"
                className="absolute inset-y-0 left-0 bg-[linear-gradient(180deg,#D81E14_0%,#A3170E_100%)]"
                style={{ width: `${value}%` }}
              />
            )}
            {ending ? (
              <span
                className="relative z-10 whitespace-nowrap font-bold tabular-nums text-white"
                style={{
                  fontSize: `${endingMax}px`,
                  lineHeight: `${Math.round(1.4 * endingMax)}px`,
                }}
              >
                {`${t("ending")} ${percent}%`}
              </span>
            ) : (
              <FitText max={yesMax} min={10} nowrap className="font-bold text-white">
                {t("endYes")}
              </FitText>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
