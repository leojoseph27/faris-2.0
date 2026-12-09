"use client";

import { Loader2, RotateCw, WifiOff } from "lucide-react";

/**
 * Staff-facing "Internet Connection is Lost" modal.
 *
 * Informational only: rendered above the task screen with the task
 * dimmed and blurred behind it. It never pauses or alters the task —
 * the timer keeps running underneath. Retry hits the backend health
 * endpoint; the button shows a spinner while checking, refuses
 * repeated clicks, and a short message appears when a retry fails.
 */
export default function ConnectionLostPopup({
  checking,
  retryFailed,
  onRetry,
}: {
  checking: boolean;
  retryFailed: boolean;
  onRetry: () => void;
}) {
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label="Your Internet Connection is Lost"
      className="animate-fade-in fixed inset-0 z-[80] flex items-center justify-center bg-black/50 backdrop-blur-sm"
    >
      <div className="mx-[24px] w-full max-w-[320px] rounded-[24px] bg-white px-[24px] pb-[24px] pt-[28px] text-center shadow-[0_12px_40px_rgba(20,26,46,0.25)]">
        {/* Disconnected Wi-Fi icon */}
        <div className="mx-auto flex h-[88px] w-[88px] items-center justify-center rounded-full bg-[#FDEBEB]">
          <WifiOff
            className="h-[44px] w-[44px] text-[#E23D3D]"
            strokeWidth={1.9}
          />
        </div>

        <h2 className="mt-[18px] text-[20px] font-bold leading-snug text-charcoal">
          Your Internet Connection is Lost
        </h2>
        <p className="mt-[10px] text-[14px] leading-relaxed text-charcoal/60">
          We can&apos;t send updates right now. Please check your internet
          connection and try again.
        </p>

        {retryFailed && !checking && (
          <p className="mt-[8px] text-[13px] font-semibold text-[#B42318]">
            Still unable to connect. Please check your internet.
          </p>
        )}

        <button
          type="button"
          onClick={onRetry}
          disabled={checking}
          className="mt-[18px] flex h-[52px] w-full items-center justify-center gap-[8px] rounded-full bg-[#128A46] text-[16px] font-bold text-white shadow-[0_4px_14px_rgba(18,138,70,0.35)] transition active:scale-[0.97] disabled:opacity-70"
        >
          {checking ? (
            <>
              <Loader2 className="h-[20px] w-[20px] animate-spin" />
              Checking…
            </>
          ) : (
            <>
              <RotateCw className="h-[20px] w-[20px]" strokeWidth={2.2} />
              Retry Connection
            </>
          )}
        </button>
      </div>
    </div>
  );
}
