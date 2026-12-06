import { test, expect, type Page } from "@playwright/test";
import path from "node:path";
import { collectLeaks, collectCircleLeaks, writeLeakReport, type Leak } from "./containment";

/**
 * Global multilingual UI layout audit (i18n-audit).
 *
 * For every supported language × viewport × reachable screen, this audit
 * verifies the text-containment rule:
 *   1. no horizontal page overflow,
 *   2. no element whose content spills outside its box (scrollWidth /
 *      scrollHeight beyond client box without a scrollable ancestor),
 *   3. no element rendered outside the viewport bounds.
 * Screenshots are captured per language at the primary mobile viewport
 * for manual script-rendering inspection. Failures write a JSON leak
 * report next to this spec.
 */

const LANGS = ["en", "ml", "hi", "ta", "ar", "te"] as const;

const VIEWPORTS: Array<[string, number, number]> = [
  ["360x800", 360, 800],
  ["375x812", 375, 812],
  ["390x844", 390, 844],
  ["414x896", 414, 896],
  ["768x1024", 768, 1024],
  ["1440x900", 1440, 900],
];

const SHOT_DIR = path.join(__dirname, "..", "e2e-i18n-shots");


// Self-registration was removed; the staff home shows only Check In.
const CHECKIN_LABELS = [
  "Check In",
  "ചെക്ക് ഇൻ",
  "चेक इन",
  "செக்-இன்",
  "تسجيل الحضور",
  "చెక్ ఇన్",
].map((l) => `[aria-label="${l}"]`)
 .join(", ");

const LANGUAGE_LABELS = [
  "Select Language",
  "ഭാഷ തിരഞ്ഞെടുക്കുക",
  "भाषा चुनें",
  "மொழியைத் தேர்ந்தெடுக்கவும்",
  "اختر اللغة",
  "భాషను ఎంచుకోండి",
].map((l) => `[aria-label="${l}"]`)
 .join(", ");

async function closeDialog(page: Page) {
  const overlay = page.locator('[role="dialog"][aria-modal="true"]').first();
  if (await overlay.isVisible().catch(() => false)) {
    await overlay.click({ position: { x: 8, y: 8 } }).catch(() => undefined);
  }
  await page.waitForTimeout(600);
}

for (const [vpName, w, h] of VIEWPORTS) {
  for (const lang of LANGS) {
    test(`audit ${lang} @ ${vpName}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/staff");
      await page.evaluate((l) => localStorage.setItem("blk-lang", l), lang);
      await page.reload();
      // networkidle: cold dev servers can still be delivering CSS/JS;
      // measuring before stylesheets land reports phantom full-width
      // elements (unstyled page), not real containment leaks.
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(lang === "en" ? 1000 : 3000); // allow font swap

      const leaks: Leak[] = [];
      const shotName = (screen: string) =>
        path.join(SHOT_DIR, `${lang}-${vpName}-${screen}.png`);

      // 1. Idle home — generic containment + circular-button chord audit
      leaks.push(...(await collectLeaks(page)));
      leaks.push(...(await collectCircleLeaks(page)));
      if (w === 390 && h === 844) await page.screenshot({ path: shotName("home") });

      // 2. Language sheet
      await page.locator(LANGUAGE_LABELS).first().click();
      await page.waitForTimeout(800);
      leaks.push(...(await collectLeaks(page)));
      if (w === 390 && h === 844) await page.screenshot({ path: shotName("lang") });
      await closeDialog(page);

      // 3. Selfie verification overlay (Check In → full-screen camera view)
      await page.goto("/staff");
      await page.waitForTimeout(lang === "en" ? 800 : 2000);
      const startLabels = [
        "Check In",
        "ചെക്ക് ഇൻ",
        "चेक इन",
        "செக்-இன்",
        "تسجيل الحضور",
        "చెక్ ఇన్",
      ].map((l) => `[aria-label="${l}"]`)
       .join(", ");
      await page.locator(startLabels).first().click();
      await page.waitForTimeout(1500); // camera boot (fake device)
      leaks.push(...(await collectLeaks(page)));
      leaks.push(...(await collectCircleLeaks(page)));
      if (w === 390 && h === 844) await page.screenshot({ path: shotName("selfie") });
      const closeLabels = [
        "Close",
        "അടയ്ക്കുക",
        "बंद करें",
        "மூடு",
        "إغلاق",
        "మూసివేయి",
      ].map((l) => `[aria-label="${l}"]`)
       .join(", ");
      await page.locator(closeLabels).first().click().catch(() => undefined);
      await page.waitForTimeout(500);

      writeLeakReport(`${lang}-${vpName}`, leaks);
      expect(
        leaks,
        `${lang} @ ${vpName} containment violations:\n` +
          leaks.map((l) => JSON.stringify(l)).join("\n"),
      ).toEqual([]);
    });
  }
}
