"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, Share, PlusSquare } from "lucide-react";
import { useI18n } from "./I18nProvider";
import { Tooltip } from "@/components/Tooltip";

/** Chrome/Edge deferred-install prompt payload. */
type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

/** iOS Safari (and iPadOS): no beforeinstallprompt, manual install only. */
function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  const iOSLike = /iPad|iPhone|iPod/.test(ua);
  // iPadOS 13+ reports itself as desktop Safari — distinguish by touch.
  const iPadTouch = /Macintosh/.test(ua) && "ontouchend" in document;
  return iOSLike || iPadTouch;
}

/** Already running as an installed app (Android desktop, or iOS home screen). */
function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: minimal-ui)").matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/**
 * "Install FARIS" header button.
 *
 * - Android/desktop Chromium: uses the browser's beforeinstallprompt
 *   (surface shown only when the browser offers one, so unsupported
 *   browsers simply never show the button).
 * - iOS Safari: opens a short Add-to-Home-Screen instruction sheet.
 * - Hidden entirely when FARIS already runs installed (standalone) or on
 *   browsers with no install path at all.
 */
export default function PwaInstallButton() {
  const { t } = useI18n();
  const [promptEvent, setPromptEvent] = useState<InstallPromptEvent | null>(null);
  const [showIosSheet, setShowIosSheet] = useState(false);
  const [installed, setInstalled] = useState(false);
  /** True until we know the browser has no install path (event + grace). */
  const [decided, setDecided] = useState(false);

  useEffect(() => {
    if (isStandalone()) {
      setInstalled(true);
      return;
    }

    const onPrompt = (e: Event) => {
      // Chromium only fires this when install is genuinely available.
      e.preventDefault();
      setPromptEvent(e as InstallPromptEvent);
      setDecided(true);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);

    const onInstalled = () => {
      setInstalled(true);
      setPromptEvent(null);
      setShowIosSheet(false);
    };
    window.addEventListener("appinstalled", onInstalled);

    // Watch standalone transitions live (user installs from a menu while
    // the tab is open — appinstalled does not always fire on iOS).
    const media = window.matchMedia("(display-mode: standalone)");
    const onMode = (e: MediaQueryListEvent) => e.matches && setInstalled(true);
    media.addEventListener?.("change", onMode);

    // No beforeinstallprompt arrived: on iOS that is normal (manual flow);
    // anywhere else the browser has no install capability — hide.
    const grace = window.setTimeout(() => setDecided(true), 3000);

    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
      media.removeEventListener?.("change", onMode);
      window.clearTimeout(grace);
    };
  }, []);

  const handleInstall = useCallback(async () => {
    if (promptEvent) {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice.outcome === "accepted") setInstalled(true);
      setPromptEvent(null);
      return;
    }
    if (isIosDevice()) setShowIosSheet(true);
  }, [promptEvent]);

  if (installed) return null;
  if (decided && !promptEvent && !isIosDevice()) return null;

  return (
    <>
      <Tooltip label={t("installApp")}>
        <button
          type="button"
          aria-label={t("installApp")}
          onClick={() => void handleInstall()}
          className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full border border-[#E4E6F0] bg-white text-charcoal shadow-[0_1px_2px_rgba(30,41,82,0.06)] transition active:scale-95"
        >
          <Download className="h-[20px] w-[20px]" strokeWidth={2} />
        </button>
      </Tooltip>

      {showIosSheet && (
        <div
          className="animate-fade-in fixed inset-0 z-[65] flex items-end bg-black/60"
          role="dialog"
          aria-modal="true"
          aria-label={t("installTitle")}
          onClick={() => setShowIosSheet(false)}
        >
          <div
            className="animate-slide-up w-full flex flex-col rounded-t-[32px] bg-white px-6 pb-8 pt-3 shadow-[0_-16px_50px_rgba(0,0,0,0.30)]"
            style={{
              paddingBottom: "calc(32px + env(safe-area-inset-bottom))",
              paddingLeft: "max(24px, env(safe-area-inset-left))",
              paddingRight: "max(24px, env(safe-area-inset-right))",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <span className="mx-auto h-[5px] w-[64px] rounded-full bg-[#C9CCD6]" aria-hidden="true" />
            <h2 className="mt-[14px] text-center text-[22px] font-bold tracking-[-0.01em] text-charcoal">
              {t("installTitle")}
            </h2>
            <p className="mt-[6px] text-center text-[14px] text-charcoal/60">{t("installIosIntro")}</p>
            <ol className="mt-[14px] flex flex-col gap-[12px]">
              {[
                { icon: <Share className="h-[22px] w-[22px] text-charcoal" strokeWidth={1.8} />, key: "installIosStep1" },
                { icon: <PlusSquare className="h-[22px] w-[22px] text-charcoal" strokeWidth={1.8} />, key: "installIosStep2" },
                { icon: <Download className="h-[22px] w-[22px] text-charcoal" strokeWidth={1.8} />, key: "installIosStep3" },
              ].map((step) => (
                <li
                  key={step.key}
                  className="flex items-center gap-[14px] rounded-[18px] bg-[#F1F2F6] px-[18px] py-[14px]"
                >
                  {step.icon}
                  <span className="text-[15px] font-semibold leading-snug text-charcoal">
                    {t(step.key as "installIosStep1")}
                  </span>
                </li>
              ))}
            </ol>
            <button
              type="button"
              onClick={() => setShowIosSheet(false)}
              className="btn-adaptive mt-[18px] flex min-h-[54px] w-full items-center justify-center rounded-full bg-[#6C5CE7] text-[18px] font-bold text-white transition active:scale-[0.98]"
            >
              {t("close")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
