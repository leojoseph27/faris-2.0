import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { collectLeaks, writeLeakReport, type Leak } from "./containment";
import { mockFaceApi, staffCheckIn, seedTicketForTester } from "./helpers";
import { translate, LANGS, type Lang } from "../lib/i18n";

/**
 * Active-session multilingual audit.
 *
 * For every language × viewport, drives the REAL staff workflow through
 * the app's own UI: face verification (network-mocked face service, real
 * overlay + server actions), live task, photo capture, video recording,
 * two audio recordings (one saved, one discarded), end-task dialog,
 * completion — and mid-flow language switches through the actual
 * LanguageSheet, asserting task state survives every switch.
 *
 * Every state is checked with the shared text-containment audit and
 * console/network errors are recorded.
 */

const LANGS_ALL = LANGS.map((l) => l.code) as Lang[];

const VIEWPORTS: Array<[string, number, number]> = [
  ["360x800", 360, 800],
  ["375x812", 375, 812],
  ["390x844", 390, 844],
  ["414x896", 414, 896],
  ["768x1024", 768, 1024],
  ["1440x900", 1440, 900],
];

const SHOT_DIR = path.join(__dirname, "..", "e2e-i18n-shots");

/** Native label of a language option in the LanguageSheet. */
function nativeLabel(code: Lang): string {
  return LANGS.find((l) => l.code === code)!.label;
}

function parseTime(text: string): number {
  return text.split(":").map(Number).reduce((a, v) => a * 60 + v, 0);
}

/** Localized UI strings for one language. */
function ui(lang: Lang) {
  const t = (k: Parameters<typeof translate>[1]) => translate(lang, k);
  return {
    selectLanguage: t("selectLanguage"),
    start: t("start"),
    takeSelfie: t("takeSelfie"),
    welcome: t("welcomeName").split("{name}")[0].trim(),
    attachments: t("attachments"),
    addMore: t("addMore"),
    addAttachments: t("addAttachments"),
    photo: t("photo"),
    video: t("video"),
    takePhoto: t("takePhoto"),
    startRecording: t("startRecording"),
    stopRecording: t("stopRecording"),
    done: t("done"),
    delete: t("delete"),
    cancel: t("cancel"),
    retake: t("retake"),
    end: t("end"),
    endConfirmTitle: t("endConfirmTitle"),
    cancelNo: t("cancelNo"),
    endYes: t("endYes"),
    ending: t("ending"),
    completed: t("completed"),
    discard: t("discard"),
    discardTitle: t("discardTitle"),
    apply: t("apply"),
    rtl: lang === "ar",
    lang,
  };
}
type UI = ReturnType<typeof ui>;

/** Console/page errors and failed requests captured during a test. */
function trackErrors(page: Page, label: string) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    // Generic 404 console noise is captured with URLs by the response hook.
    if (/Failed to load resource/.test(m.text())) return;
    errors.push(`console: ${m.text().slice(0, 200)}`);
  });
  page.on("requestfailed", (r) =>
    errors.push(`requestfailed: ${r.url().slice(0, 120)} ${r.failure()?.errorText ?? ""}`),
  );
  page.on("response", (r) => {
    if (r.status() >= 400) errors.push(`http ${r.status()}: ${r.url().slice(0, 160)}`);
  });
  return () => {
    if (errors.length) {
      const dir = path.join(__dirname, "..", "e2e-i18n-reports");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, `${label}-browser-errors.json`),
        JSON.stringify(errors, null, 2),
      );
    }
    return errors;
  };
}

/** Sets the app language through localStorage (used only for test boot). */
async function bootLang(page: Page, lang: Lang) {
  await page.goto("/staff");
  await page.evaluate((l) => {
    localStorage.setItem("blk-lang", l);
    localStorage.removeItem("blk-users-user"); // legacy key, no longer used
  }, lang);
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  await page.waitForTimeout(1500);
}

/** Switches language through the real LanguageSheet UI. */
async function switchLang(page: Page, current: Lang, next: Lang) {
  const u = ui(current);
  await page
    .locator(`[aria-label="${u.selectLanguage}"]`)
    .first()
    .click();
  // Option rows carry the native label (English adds a "(Default)" subtitle).
  await page
    .locator('[role="dialog"] button')
    .filter({ hasText: nativeLabel(next) })
    .first()
    .click();
  await page.getByRole("button", { name: ui(current).apply }).click();
  await page.waitForTimeout(800);
}

/**
 * Starts a task the way the app does now (Part 9/10): check in (session
 * cookie via the real API), select the day's ticket on the welcome
 * screen, press its green Start, and pass the second face verification.
 */
async function startTask(page: Page, u: UI) {
  const signed = await staffCheckIn(page);
  expect(signed.ok, "staff check-in").toBe(true);
  const ticketId = seedTicketForTester("Active-session audit");
  await page.goto("/staff");
  await page.waitForLoadState("domcontentloaded");
  const card = page.getByTestId(`ticket-${ticketId}`);
  await expect(card).toBeVisible({ timeout: 20_000 });
  await card.click();
  await page.getByRole("button", { name: new RegExp(`^${u.start} #`) }).click();
  await page
    .getByRole("heading", { name: u.takeSelfie })
    .waitFor({ timeout: 10_000 });
  // No capture step: the still face is verified automatically.
  await page.getByText(new RegExp(u.welcome)).waitFor({ timeout: 20_000 });
  // Active screen: timer + End pill
  await page.getByRole("timer").waitFor({ timeout: 10_000 });
}

/** Reads the live session timer (role=timer). */
async function readTimer(page: Page): Promise<string> {
  return (await page.getByRole("timer").textContent())?.trim() ?? "";
}

/** Extracts the attachment count from the localized summary pill. */
async function attachmentCount(page: Page, u: UI): Promise<number> {
  const text = await page
    .getByText(new RegExp(u.attachments))
    .first()
    .textContent();
  const m = (text ?? "").match(/(\d+)/);
  return m ? Number(m[1]) : -1;
}

/** Opens the Add-Attachments camera screen. */
async function openCapture(page: Page, u: UI) {
  await page.getByText(new RegExp(u.addMore)).first().click();
  await page
    .getByText(new RegExp(u.addAttachments))
    .first()
    .waitFor({ timeout: 10_000 });
  await page.waitForTimeout(1000); // camera warm-up
}

/** Opens the gallery/review screen from the task or capture screen.
 *  `.last()` targets the top-most button when the capture overlay stacks
 *  over the task screen's summary row. */
async function openReview(page: Page) {
  await page.locator('[aria-label="Review attachments"]').last().click();
  await page.waitForTimeout(800);
}

/** RTL + lang attribute must follow the active language. */
async function expectLangDoc(page: Page, lang: Lang) {
  const state = await page.evaluate(() => ({
    lang: document.documentElement.lang,
    dir: document.documentElement.dir,
  }));
  expect(state.lang).toBe(lang);
  expect(state.dir).toBe(lang === "ar" ? "rtl" : "ltr");
}

for (const [vpName, w, h] of VIEWPORTS) {
  for (const lang of LANGS_ALL) {
    test(`active-session audit ${lang} @ ${vpName}`, async ({ page }) => {
      const label = `active-${lang}-${vpName}`;
      const getErrors = trackErrors(page, label);
      const leaks: Leak[] = [];
      const shot = (name: string) =>
        path.join(SHOT_DIR, `${lang}-${vpName}-${name}.png`);
      await page.setViewportSize({ width: w, height: h });

      await mockFaceApi(page);
      await bootLang(page, lang);
      const u = ui(lang);

      // ---------- 1. Start a real task through face verification ----------
      await startTask(page, u);
      await expectLangDoc(page, lang);
      // Greeting + staff name visible
      await expect(page.getByText("E2E Tester").first()).toBeVisible();

      // ---------- 2. Active task screen containment ----------
      leaks.push(...(await collectLeaks(page)));
      if (w === 390 && h === 844) await page.screenshot({ path: shot("active") });

      // Timer runs
      const t0 = parseTime(await readTimer(page));
      await page.waitForTimeout(2000);
      expect(parseTime(await readTimer(page))).toBeGreaterThan(t0);

      const count0 = await attachmentCount(page, u);

      // ---------- 3. Language switch while the timer runs ----------
      const nextLang = lang === "en" ? ("ml" as Lang) : ("en" as Lang);
      await switchLang(page, lang, nextLang);
      await expectLangDoc(page, nextLang);
      expect(parseTime(await readTimer(page))).toBeGreaterThanOrEqual(t0);
      expect(await attachmentCount(page, nextLang === "ml" ? ui("ml") : ui("en"))).toBe(count0);
      // Switch back for the rest of the flow
      await switchLang(page, nextLang, lang);

      // ---------- 4. Photo capture ----------
      await openCapture(page, u);
      leaks.push(...(await collectLeaks(page)));
      if (w === 390 && h === 844) await page.screenshot({ path: shot("capture") });
      await page.locator(`[aria-label="${u.takePhoto}"]`).first().click();
      await page.waitForTimeout(800);
      await page.locator('[aria-label="Save photo"]').click();
      await page.waitForTimeout(1500); // upload
      // Back on the capture screen; open review to verify the thumbnail
      await openReview(page);
      await page.waitForTimeout(500);
      leaks.push(...(await collectLeaks(page)));
      const countAfterPhoto = await attachmentCount(page, u);
      expect(countAfterPhoto).toBe(count0 + 1);
      if (w === 390 && h === 844) await page.screenshot({ path: shot("review-photo") });

      // ---------- 5. Video capture ----------
      // Close the photo review (returns to the capture overlay), switch to Video.
      await page.getByRole("button", { name: u.done }).click();
      await page.waitForTimeout(600);
      await page.getByText(new RegExp(`^${u.video}$`)).first().click();
      const rec = page.locator(`[aria-label="${u.startRecording}"]`);
      if ((await rec.count()) > 0) {
        await rec.first().click();
        await page.waitForTimeout(2500); // record ~2s
        await page.locator(`[aria-label="${u.stopRecording}"]`).first().click();
        await page.waitForTimeout(1500); // upload
      }
      // Review: verify both attachments, delete confirmation, Done
      await openReview(page);
      await page.waitForTimeout(500);
      leaks.push(...(await collectLeaks(page)));
      if (w === 390 && h === 844) await page.screenshot({ path: shot("review-video") });
      const countAfterVideo = await attachmentCount(page, u);
      expect(countAfterVideo).toBeGreaterThanOrEqual(countAfterPhoto + 1);

      // Delete the last attachment, then cancel — count must return
      const delBtns = page.locator(`[aria-label="${u.delete}"]`);
      const delCount = await delBtns.count();
      if (delCount > 0) {
        await delBtns.last().click();
        await page.waitForTimeout(500);
        const dialog = page.locator('[role="dialog"]').last();
        // Cancel first — attachment stays
        await dialog.getByRole("button", { name: u.cancel }).click();
        await page.waitForTimeout(400);
        expect(await attachmentCount(page, u)).toBe(countAfterVideo);
        // Delete for real
        await page.locator(`[aria-label="${u.delete}"]`).last().click();
        await page.waitForTimeout(400);
        await page
          .locator('[role="dialog"]')
          .last()
          .getByRole("button", { name: u.delete })
          .click();
        await page.waitForTimeout(800);
        expect(await attachmentCount(page, u)).toBe(countAfterVideo - 1);
      }
      // Done closes the review back onto the capture screen; close it.
      await page.getByRole("button", { name: u.done }).click();
      await page.waitForTimeout(600);
      await page.locator('[aria-label="Close capture"]').click();
      await page.waitForTimeout(800);
      await expect(page.getByText(new RegExp(u.attachments))).toBeVisible();

      // ---------- 6. Audio recording: save one, discard one ----------
      const recordBtn = page.locator('[aria-label="Record"]');
      await expect(recordBtn).toBeVisible();
      const timerBeforeAudio = parseTime(await readTimer(page));
      await recordBtn.click();
      await page.waitForTimeout(2500); // record
      // Pause / resume
      const pauseBtn = page.locator('[aria-label="Pause recording"]');
      if ((await pauseBtn.count()) > 0) {
        await pauseBtn.click();
        const pausedClock = await page.locator("main >> text=/\\d{2}:\\d{2}:\\d{2}/").last().textContent();
        await page.waitForTimeout(1500);
        const clockNow = await page.locator("main >> text=/\\d{2}:\\d{2}:\\d{2}/").last().textContent();
        expect(clockNow).toBe(pausedClock); // paused → frozen
        // Language switch while recording is PAUSED
        await switchLang(page, lang, nextLang);
        await expectLangDoc(page, nextLang);
        expect(
          await page.locator("main >> text=/\\d{2}:\\d{2}:\\d{2}/").last().textContent(),
        ).toBe(pausedClock); // still paused, not discarded
        await switchLang(page, nextLang, lang);
        // Resume
        await page.locator('[aria-label="Resume recording"], [aria-label="Pause recording"]').first().click();
        await page.waitForTimeout(1000);
      }
      leaks.push(...(await collectLeaks(page)));
      if (w === 390 && h === 844) await page.screenshot({ path: shot("audio") });
      // Task timer kept running during audio recording
      expect(parseTime(await readTimer(page))).toBeGreaterThan(timerBeforeAudio);
      // Stop and save
      await page.locator('[aria-label="Stop and save recording"]').click();
      await page.waitForTimeout(2000); // upload
      const countAfterAudio = await attachmentCount(page, u);
      expect(countAfterAudio).toBeGreaterThan(0);

      // Second recording, discarded
      await recordBtn.click();
      await page.waitForTimeout(1500);
      await page.locator('[aria-label="Discard recording"]').click();
      await page.waitForTimeout(500);
      await expect(page.getByText(new RegExp(u.discardTitle))).toBeVisible();
      await page.getByRole("button", { name: u.discard, exact: true }).click();
      await page.waitForTimeout(800);
      // Recorder closed (back to idle Record circle), count unchanged
      await expect(recordBtn).toBeVisible();
      expect(await attachmentCount(page, u)).toBe(countAfterAudio);

      // ---------- 7. End-task dialog: cancel keeps the task ----------
      await page.getByRole("button", { name: u.end, exact: true }).first().click();
      await page.getByText(new RegExp(u.endConfirmTitle)).waitFor();
      leaks.push(...(await collectLeaks(page)));
      if (w === 390 && h === 844) await page.screenshot({ path: shot("end-dialog") });
      await page.getByRole("button", { name: u.cancelNo }).click();
      await page.waitForTimeout(1200);
      const tBeforeCancel = parseTime(await readTimer(page));
      await page.waitForTimeout(1500);
      expect(parseTime(await readTimer(page))).toBeGreaterThan(tBeforeCancel);

      // ---------- 8. End the task ----------
      await page.getByRole("button", { name: u.end, exact: true }).first().click();
      await page.getByRole("button", { name: u.endYes }).click();
      await page.getByText(new RegExp(u.completed)).waitFor({ timeout: 10_000 });
      const frozen = parseTime(await readTimer(page));
      await page.waitForTimeout(2200);
      expect(parseTime(await readTimer(page))).toBe(frozen);
      const finalCount = await attachmentCount(page, u);
      expect(finalCount).toBe(countAfterAudio);
      leaks.push(...(await collectLeaks(page)));
      if (w === 390 && h === 844) await page.screenshot({ path: shot("completed") });

      // ---------- 9. Cycle ALL languages on the completed screen ----------
      let cycleLang = lang;
      for (const target of LANGS_ALL) {
        if (target === cycleLang) continue;
        await switchLang(page, cycleLang, target);
        await expectLangDoc(page, target);
        await expect(page.getByText(new RegExp(translate(target, "completed")))).toBeVisible();
        expect(parseTime(await readTimer(page))).toBe(frozen); // data untouched
        expect(await attachmentCount(page, ui(target))).toBe(finalCount);
        cycleLang = target;
      }
      leaks.push(...(await collectLeaks(page)));

      writeLeakReport(label, leaks);
      const errors = getErrors().filter(
        (e) =>
          // Ignore favicon noise.
          !/favicon/.test(e) &&
          // Known environment limitation (documented): `next start` snapshots
          // public/ at boot, so media uploaded AFTER server start 404s here.
          // In dev (`next dev`) these files serve correctly.
          !/http 404: .+\/uploads\//.test(e),
      );
      expect(
        errors,
        `${label} browser/network errors:\n${errors.join("\n")}`,
      ).toEqual([]);

      // Leave a clean state for the next test: close the check-in and
      // clear the session cookie (the storage key is legacy now).
      await page.evaluate(() => {
        fetch("/api/staff/signout", { method: "POST" }).catch(() => undefined);
        localStorage.removeItem("blk-users-user");
      });
      await page.context().clearCookies();
    });
  }
}
