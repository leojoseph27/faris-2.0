import { Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

/**
 * Shared text-containment checks for the multilingual UI audits.
 * Distinguishes intentional scrolling (overflow:auto/scroll ancestors)
 * from broken containment (content spilling out of a visible box).
 */

export type Leak = {
  tag: string;
  cls: string;
  text: string;
  detail: string;
  /** Extra context callers may pass (lang/screen/viewport). */
  meta?: Record<string, string>;
};

/** Writes a leak report next to the other audit artifacts. */
export function writeLeakReport(name: string, leaks: Leak[]) {
  if (!leaks.length) return;
  const dir = path.join(__dirname, "..", "e2e-i18n-reports");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(leaks, null, 2));
}

/** Collect containment violations; retries through transient navigations. */
export async function collectLeaks(page: Page): Promise<Leak[]> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await page.evaluate(() => {
        const leaks: Leak[] = [];
        const vw = window.innerWidth;
        const doc = document.documentElement;
        if (doc.scrollWidth > vw + 1) {
          leaks.push({
            tag: "document",
            cls: "",
            text: "",
            detail: `page scrollWidth ${doc.scrollWidth} > viewport ${vw}`,
          });
        }
        const inScroller = (el: Element) => {
          for (let p = el.parentElement; p; p = p.parentElement) {
            const s = getComputedStyle(p);
            if (/(auto|scroll)/.test(s.overflowY) || /(auto|scroll)/.test(s.overflowX))
              return true;
          }
          return false;
        };
        document
          .querySelectorAll(
            "main span, main p, main h1, main h2, main input, main button, main td, main label",
          )
          .forEach((el) => {
            const cs = getComputedStyle(el);
            if (cs.display === "none" || cs.visibility === "hidden") return;
            const r = el.getBoundingClientRect();
            if (r.width === 0 && r.height === 0) return;
            const tag = (el as HTMLElement).tagName.toLowerCase();
            const cls = ((el as HTMLElement).className || "").toString().slice(0, 60);
            const text = ((el as HTMLElement).innerText || "").trim().slice(0, 30);
            const detail: string[] = [];
            if (!inScroller(el)) {
              if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX === "visible") {
                detail.push(`h-overflow sw=${el.scrollWidth} cw=${el.clientWidth}`);
              }
            }
            if (r.right > vw + 1) detail.push(`beyond-right r=${Math.round(r.right)}`);
            if (r.left < -1) detail.push(`beyond-left l=${Math.round(r.left)}`);
            if (detail.length)
              leaks.push({ tag, cls, text, detail: detail.join("; ") });
          });
        return leaks;
      });
    } catch (e) {
      if (attempt === 3) throw e;
      await page.waitForTimeout(1500);
    }
  }
  return [];
}

/**
 * Circular-button containment audit: every visible text node inside an
 * `.action-circle` must stay inside the circle's rect inset by a
 * comfortable margin, and must not overlap the button's icon.
 * Text touching the round edge (chord overrun) is the classic
 * long-translation failure on the Start/Record buttons.
 */
export async function collectCircleLeaks(page: Page): Promise<Leak[]> {
  return page.evaluate(() => {
    const leaks: Leak[] = [];
    document.querySelectorAll(".action-circle").forEach((btn) => {
      const br = btn.getBoundingClientRect();
      if (br.width === 0) return;
      // Comfortable inset: 12% of the radius keeps text off the curve.
      const inset = br.width * 0.12;
      const safe = {
        left: br.left + inset,
        right: br.right - inset,
        top: br.top + inset * 0.5,
        bottom: br.bottom - inset * 0.5,
      };
      let iconRect: DOMRect | null = null;
      const svg = btn.querySelector("svg");
      if (svg) iconRect = svg.getBoundingClientRect();
      btn.querySelectorAll("span").forEach((el) => {
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") return;
        // Only measure LEAF label spans (own direct text). Container
        // spans wrap the icon+label and their rect intentionally spans
        // the safe zone, which is not a leak.
        const hasOwnText = [...el.childNodes].some(
          (n) => n.nodeType === 3 && (n.textContent || "").trim().length > 0,
        );
        if (!hasOwnText) return;
        const r = el.getBoundingClientRect();
        const tag = (el as HTMLElement).tagName.toLowerCase();
        const text = ((el as HTMLElement).innerText || "").trim().slice(0, 30);
        const detail: string[] = [];
        if (r.left < safe.left - 1) detail.push(`left-chord l=${Math.round(r.left)} safe=${Math.round(safe.left)}`);
        if (r.right > safe.right + 1) detail.push(`right-chord r=${Math.round(r.right)} safe=${Math.round(safe.right)}`);
        if (r.top < safe.top - 1) detail.push(`top-chord t=${Math.round(r.top)}`);
        if (r.bottom > safe.bottom + 1) detail.push(`bottom-chord b=${Math.round(r.bottom)}`);
        // Label must not overlap the icon (icons sit above; allow 2px).
        if (iconRect && r.top < iconRect.bottom - 2 && r.bottom > iconRect.top + 2)
          detail.push("overlaps-icon");
        if (detail.length)
          leaks.push({ tag, cls: "action-circle-label", text, detail: detail.join("; ") });
      });
    });
    return leaks;
  });
}
