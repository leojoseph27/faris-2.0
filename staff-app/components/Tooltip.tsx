"use client";

import { cloneElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import { createPortal } from "react-dom";

/**
 * Tooltips for icon-only controls.
 *
 *   <Tooltip label={t("common.close")}>
 *     <button aria-label={t("common.close")} ...><X /></button>
 *   </Tooltip>
 *
 * <Tooltip> adds no wrapper element and no behaviour of its own: it only marks
 * its child with `data-tooltip`, so the child keeps its size, layout, handlers
 * and accessible name. One <TooltipHost /> (mounted once in the root layout)
 * listens for those marks and draws the tooltip in a portal on <body>, so no
 * card, table, modal or scroll container can clip it.
 *
 * - Mouse: shows after a short delay, hides on leave, click, scroll or Escape.
 * - Keyboard: shows when the control receives keyboard focus (:focus-visible),
 *   hides on blur, activation or Escape. A tooltip never blocks Escape from
 *   reaching a dialog.
 * - Touch and pen: never shown, and nothing needs hover, so a tap behaves
 *   exactly as it did before.
 */

const SHOW_DELAY_MS = 400;
/** Moving between neighbouring controls shows the next tip at once. */
const CHAIN_WINDOW_MS = 300;
/** Lets the pointer cross the gap onto the tooltip itself (WCAG 1.4.13). */
const HIDE_GRACE_MS = 120;
const GAP = 8;
const EDGE = 8;

type Side = "top" | "bottom";

export function Tooltip({
  label,
  side,
  children,
}: {
  label: string | null | undefined;
  side?: Side;
  children: ReactElement;
}) {
  if (!label) return children;
  const marks: Record<string, string> = { "data-tooltip": label };
  if (side) marks["data-tooltip-side"] = side;
  return cloneElement(children as ReactElement<Record<string, unknown>>, marks);
}

type Shown = { el: HTMLElement; label: string; side: Side };
type Placed = { left: number; top: number; arrow: number; side: Side };

function markedAncestor(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? (target.closest("[data-tooltip]") as HTMLElement | null) : null;
}

function isKeyboardFocus(el: HTMLElement): boolean {
  try {
    return el.matches(":focus-visible");
  } catch {
    return false;
  }
}

export function TooltipHost() {
  const [shown, setShown] = useState<Shown | null>(null);
  const [placed, setPlaced] = useState<Placed | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const showTimer = useRef<number | null>(null);
  const hideTimer = useRef<number | null>(null);
  const lastHiddenAt = useRef(0);
  /** A control the user just pressed: no tip again until the pointer leaves it. */
  const dismissedEl = useRef<HTMLElement | null>(null);
  const shownRef = useRef<Shown | null>(null);
  const viaRef = useRef<"pointer" | "focus">("pointer");
  const describedRestore = useRef<{ el: HTMLElement; prev: string | null } | null>(null);
  const idRef = useRef(`tooltip-${Math.random().toString(36).slice(2, 9)}`);

  useEffect(() => {
    const clearTimers = () => {
      if (showTimer.current !== null) window.clearTimeout(showTimer.current);
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      showTimer.current = null;
      hideTimer.current = null;
    };
    const restoreDescribedBy = () => {
      const r = describedRestore.current;
      if (!r) return;
      if (r.prev === null) r.el.removeAttribute("aria-describedby");
      else r.el.setAttribute("aria-describedby", r.prev);
      describedRestore.current = null;
    };
    const hide = () => {
      clearTimers();
      restoreDescribedBy();
      if (shownRef.current) lastHiddenAt.current = Date.now();
      shownRef.current = null;
      setShown(null);
      setPlaced(null);
    };
    const show = (el: HTMLElement, via: "pointer" | "focus") => {
      const label = el.getAttribute("data-tooltip");
      if (!label || !el.isConnected) return;
      restoreDescribedBy();
      viaRef.current = via;
      const side: Side = el.getAttribute("data-tooltip-side") === "bottom" ? "bottom" : "top";
      const next = { el, label, side };
      shownRef.current = next;
      setPlaced(null);
      setShown(next);
      // Expose the text to assistive tech unless it only repeats the name.
      const name = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim();
      if (name !== label) {
        describedRestore.current = { el, prev: el.getAttribute("aria-describedby") };
        el.setAttribute("aria-describedby", idRef.current);
      }
    };

    const onPress = (e: Event) => {
      dismissedEl.current = markedAncestor(e.target);
      hide();
    };
    const onPointerOver = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const el = markedAncestor(e.target);
      if (!el) return;
      if (dismissedEl.current === el) return;
      dismissedEl.current = null;
      if (shownRef.current?.el === el) {
        if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
        hideTimer.current = null;
        return;
      }
      clearTimers();
      const chained = Date.now() - lastHiddenAt.current < CHAIN_WINDOW_MS;
      const delay = shownRef.current || chained ? 0 : SHOW_DELAY_MS;
      showTimer.current = window.setTimeout(() => show(el, "pointer"), delay);
    };
    const onPointerOut = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const el = markedAncestor(e.target);
      if (!el) return;
      const to = e.relatedTarget as Node | null;
      if (to && (el.contains(to) || tipRef.current?.contains(to))) return;
      if (dismissedEl.current === el) dismissedEl.current = null;
      if (showTimer.current !== null) {
        window.clearTimeout(showTimer.current);
        showTimer.current = null;
      }
      if (shownRef.current?.el === el && viaRef.current === "pointer") {
        if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
        hideTimer.current = window.setTimeout(hide, HIDE_GRACE_MS);
      }
    };
    const onFocusIn = (e: FocusEvent) => {
      const el = markedAncestor(e.target);
      if (!el || !isKeyboardFocus(el)) return;
      clearTimers();
      show(el, "focus");
    };
    const onFocusOut = (e: FocusEvent) => {
      const el = markedAncestor(e.target);
      if (el && shownRef.current?.el === el) hide();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!shownRef.current && showTimer.current === null) return;
      if (e.key === "Escape" || e.key === "Enter" || e.key === " ") hide();
    };

    document.addEventListener("pointerover", onPointerOver);
    document.addEventListener("pointerout", onPointerOut);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPress, true);
    document.addEventListener("click", onPress, true);
    document.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    return () => {
      document.removeEventListener("pointerover", onPointerOver);
      document.removeEventListener("pointerout", onPointerOut);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPress, true);
      document.removeEventListener("click", onPress, true);
      document.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
      clearTimers();
      restoreDescribedBy();
    };
  }, []);

  // A control that disappears while its tip is up (a dialog replaced it).
  useEffect(() => {
    if (!shown) return;
    const id = window.setInterval(() => {
      if (!shown.el.isConnected) {
        shownRef.current = null;
        setShown(null);
        setPlaced(null);
      }
    }, 400);
    return () => window.clearInterval(id);
  }, [shown]);

  // Place the tip once it is in the DOM and measurable: above the control, or
  // below it when there is no room, and never past the viewport edges.
  useLayoutEffect(() => {
    if (!shown || !tipRef.current) return;
    const a = shown.el.getBoundingClientRect();
    const tw = tipRef.current.offsetWidth;
    const th = tipRef.current.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const fitsTop = a.top >= th + GAP + EDGE;
    const fitsBottom = vh - a.bottom >= th + GAP + EDGE;
    const side: Side =
      shown.side === "top" ? (fitsTop || !fitsBottom ? "top" : "bottom") : fitsBottom || !fitsTop ? "bottom" : "top";
    const centre = a.left + a.width / 2;
    const left = Math.max(EDGE, Math.min(centre - tw / 2, vw - EDGE - tw));
    const top = side === "top" ? Math.max(EDGE, a.top - GAP - th) : Math.min(a.bottom + GAP, vh - EDGE - th);
    const arrow = Math.max(10, Math.min(centre - left, tw - 10));
    setPlaced({ left, top, arrow, side });
  }, [shown]);

  if (!shown || typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={tipRef}
      id={idRef.current}
      role="tooltip"
      data-testid="tooltip"
      data-side={placed?.side ?? shown.side}
      onPointerEnter={() => {
        if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
        hideTimer.current = null;
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== "mouse") return;
        if (viaRef.current === "pointer") {
          if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
          hideTimer.current = window.setTimeout(() => {
            shownRef.current = null;
            lastHiddenAt.current = Date.now();
            setShown(null);
            setPlaced(null);
          }, HIDE_GRACE_MS);
        }
      }}
      style={{
        position: "fixed",
        left: placed?.left ?? 0,
        top: placed?.top ?? 0,
        zIndex: 2147483000,
        opacity: placed ? 1 : 0,
      }}
      className="pointer-events-auto max-w-[min(260px,calc(100vw-16px))] rounded-[8px] bg-[#14182E] px-[9px] py-[5px] text-center text-[12.5px] font-semibold leading-[1.35] text-white shadow-[0_6px_18px_rgba(20,24,46,0.28)] transition-opacity duration-100 [overflow-wrap:anywhere]"
    >
      {shown.label}
      <span
        aria-hidden="true"
        style={{ left: (placed?.arrow ?? 0) - 4 }}
        className={`absolute h-[8px] w-[8px] rotate-45 bg-[#14182E] ${
          (placed?.side ?? shown.side) === "top" ? "-bottom-[4px]" : "-top-[4px]"
        }`}
      />
    </div>,
    document.body,
  );
}
