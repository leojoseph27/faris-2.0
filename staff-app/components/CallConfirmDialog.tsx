"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Phone } from "lucide-react";
import { useI18n } from "./I18nProvider";
import { telHref } from "@/lib/ticketActions";

/**
 * "Are you sure you want to call this customer?" — shows the saved number so
 * the member can check who will be called. Nothing is dialled until "Yes,
 * Call" is tapped; Cancel, the backdrop and Escape only close the popup. The
 * "Yes, Call" action is a plain tel: link, so the device's own dialler opens
 * on iOS and Android (no script has to place the call).
 */
export default function CallConfirmDialog({ phone, onClose }: { phone: string; onClose: () => void }) {
  const { t } = useI18n();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const href = telHref(phone);

  useEffect(() => {
    // The safe choice has the focus, so an accidental Enter cannot place a call.
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!href || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="animate-fade-in fixed inset-0 z-[70] flex items-center justify-center bg-black/60 px-[24px]"
      style={{
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
      onClick={onClose}
      data-testid="call-confirm-overlay"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="call-confirm-title"
        data-testid="call-confirm"
        className="animate-pop-in w-full max-w-[330px] rounded-[30px] bg-white px-[24px] pb-[24px] pt-[26px] text-center shadow-[0_30px_70px_rgba(0,0,0,0.35)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto flex h-[64px] w-[64px] items-center justify-center rounded-full bg-[#DDF4E2]">
          <Phone className="h-[28px] w-[28px] text-[#029220]" strokeWidth={2.2} aria-hidden="true" />
        </div>
        <h2
          id="call-confirm-title"
          className="anywhere mt-[16px] text-[21px] font-bold leading-[1.3] tracking-[-0.01em] text-charcoal"
        >
          {t("callConfirmTitle")}
        </h2>
        <p
          data-testid="call-confirm-number"
          className="mt-[12px] rounded-[14px] bg-[#F1F3F9] px-[12px] py-[10px] text-[22px] font-bold tabular-nums text-charcoal"
        >
          <bdi dir="ltr">{phone.trim()}</bdi>
        </p>

        {/* Stacked: a long translation never has to shrink, and each target is 54px tall. */}
        <div className="mt-[20px] flex flex-col gap-[10px]">
          <a
            href={href}
            data-testid="call-confirm-yes"
            onClick={onClose}
            className="flex min-h-[54px] items-center justify-center rounded-full bg-[linear-gradient(180deg,#2BD248_0%,#029220_100%)] px-[16px] text-center text-[17px] font-bold text-white shadow-[0_8px_20px_rgba(2,146,32,0.35)] transition active:scale-[0.98]"
          >
            {t("callConfirmYes")}
          </a>
          <button
            ref={cancelRef}
            type="button"
            data-testid="call-confirm-cancel"
            onClick={onClose}
            className="flex min-h-[54px] items-center justify-center rounded-full bg-[#ECEEF6] px-[16px] text-center text-[17px] font-bold text-charcoal transition active:scale-[0.98]"
          >
            {t("cancel")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
