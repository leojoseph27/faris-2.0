"use client";

import { useCallback, useEffect, useRef, type ReactNode } from "react";

/**
 * Translated text that never leaks outside its container: the font starts
 * at `max` px and steps down (1px at a time, never below `min` px) until
 * the content fits, then grows back when there is room again.
 *
 * Fitting modes:
 * - `nowrap` — single-line labels/pills: shrinks until scrollWidth fits.
 * - `maxLines` — wraps naturally; shrinks until the wrapped height stays
 *   within `maxLines` lines, then keeps wrapping (never clipped).
 * - default — wraps and breaks long words (`anywhere`) inside the parent.
 *
 * Sizing is measured against the PARENT's content box, so padding, gaps
 * and sibling icons are automatically respected. ResizeObserver watches
 * the parent (never this element), which avoids observe→resize→fit loops.
 * Growth uses hysteresis (only when comfortably fitting) to prevent
 * oscillation. Re-fits on parent resize and after web fonts load, so
 * script fonts (Malayalam/Tamil/Telugu/Arabic) measure correctly once
 * loaded and after language switches.
 */
export default function FitText({
  children,
  max,
  min = 12,
  nowrap = false,
  maxLines,
  className = "",
}: {
  children: ReactNode;
  /** Starting (ideal) font size in px. */
  max: number;
  /** Smallest acceptable font size in px — never go unreadably small. */
  min?: number;
  nowrap?: boolean;
  /** Max line budget for wrapping text (e.g. 2 for circle-button labels). */
  maxLines?: number;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);

  const fit = useCallback(() => {
    const el = ref.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    // Measure against the parent's content box so parent padding and
    // sibling icons are respected from the start.
    const cs = getComputedStyle(parent);
    const availW =
      parent.clientWidth -
      parseFloat(cs.paddingLeft) -
      parseFloat(cs.paddingRight);
    el.style.maxWidth = `${Math.max(availW, 0)}px`;
    // The span's clientWidth follows its content, so it cannot be the
    // fit reference — measure against the AVAILABLE width instead, with
    // a 2px safety margin so device-font differences never leave a
    // glyph touching or crossing the edge.
    const avail = Math.max(availW, 8);

    let size = max;
    const apply = () => {
      el.style.fontSize = `${size}px`;
      // Generous line height for complex scripts: Malayalam/Telugu vowel
      // signs paint beyond a tight 1.0 line box and would be clipped.
      el.style.lineHeight = `${Math.round(1.4 * size)}px`;
    };
    apply();

    // Measure the rendered text with a Range: `el.scrollWidth` is clamped
    // to the element's own (max-width-capped) box, so overflowing nowrap
    // text reports as "fitting" and the font never shrinks far enough.
    // A Range covers the text's true geometry, overflow included.
    const lineWidth = () => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().width;
    };
    const lineHeightPx = () => Math.round(1.4 * size);

    const overflows = () => {
      const widthFit = lineWidth() > avail - 2;
      if (nowrap) return widthFit;
      if (maxLines) {
        return widthFit || el.scrollHeight > maxLines * lineHeightPx() + 1;
      }
      return widthFit;
    };

    let guard = max - min + 1;
    while (overflows() && size > min && guard-- > 0) {
      size -= 1;
      apply();
    }

    // Words are never split across lines (word-break: keep-all via
    // .anywhere). If a single word still cannot fit on one line at the
    // readable minimum, keep shrinking to an absolute floor so the word
    // stays whole on one line instead of being broken.
    const HARD_FLOOR = 9;
    guard = 40;
    while (overflows() && size > HARD_FLOOR && guard-- > 0) {
      size -= 1;
      apply();
    }

    // Grow back with hysteresis: require ~6% slack so measurement noise
    // at the boundary cannot cause fit/unfit oscillation loops.
    if (size < max) {
      const trySize = Math.min(size + 1, max);
      const prev = size;
      size = trySize;
      apply();
      const heightOk =
        !maxLines || el.scrollHeight <= maxLines * lineHeightPx() + 1;
      if (!(lineWidth() <= avail * 0.94) || !heightOk) {
        size = prev;
        apply();
      }
    }
  }, [max, min, nowrap, maxLines, children]);

  useEffect(() => {
    const el = ref.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    fit();
    // Observe the parent — resizing THIS element would retrigger the
    // observer and can loop.
    const ro = new ResizeObserver(() => fit());
    ro.observe(parent);
    // Fit again once script fonts finish loading (language switches swap
    // font families) and when the document language changes.
    // `ready` alone is not enough: on a language reload it resolves before
    // the Indic/Arabic face is requested by this text, so `loadingdone`
    // (fires after each font batch lands) keeps metrics correct.
    document.fonts?.ready.then(fit).catch(() => undefined);
    document.fonts?.addEventListener("loadingdone", fit);
    const langObserver = new MutationObserver(fit);
    langObserver.observe(document.documentElement, {
      attributeFilter: ["lang"],
    });
    return () => {
      ro.disconnect();
      langObserver.disconnect();
      document.fonts?.removeEventListener("loadingdone", fit);
    };
  }, [fit]);

  return (
    <span
      ref={ref}
      className={`${
        nowrap
          ? "whitespace-nowrap"
          : "anywhere"
      } inline-block max-w-full align-bottom ${className}`}
      style={{ fontSize: `${max}px` }}
    >
      {children}
    </span>
  );
}
