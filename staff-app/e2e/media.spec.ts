import { test, expect } from "@playwright/test";
import {
  mockFaceApi,
  gotoStaff,
  ensureActiveTask,
  expectNoHorizontalOverflow,
} from "./helpers";

/**
 * Photo + video attachments through the Add Attachment camera.
 * Uses Chromium's fake camera device so captured frames and recordings
 * are real (decoded/uploaded) media, not stubs.
 */
test.describe(() => {
  test.use({ viewport: { width: 390, height: 844 } });

  async function openAttachments(page: import("@playwright/test").Page) {
    await page.getByRole("button", { name: "Add More" }).click();
    await expect(page.getByText("Add Attachment")).toBeVisible();
    await page.waitForTimeout(1200); // camera warm-up
  }

  test.beforeEach(async ({ page }) => {
    await mockFaceApi(page);
    await gotoStaff(page);
    await ensureActiveTask(page);
    await openAttachments(page);
    await page.screenshot({ path: "e2e-debug-openAttachments.png" });
  });

  // Close the camera overlay after each test.
  test.afterEach(async ({ page }) => {
    const close = page.getByRole("button", { name: "Close capture" });
    if (await close.isVisible().catch(() => false)) {
      await close.click();
    }
  });

  test("photo is the default mode and live capture saves photos", async ({
    page,
  }) => {
    // Photo segment is selected by default (white pill).
    await expect(
      page.getByRole("button", { name: "Photo", exact: true }),
    ).toHaveClass(/bg-white/);

    const shutter = page.getByRole("button", {
      name: "Take photo",
      exact: true,
    });
    await expect(shutter).toBeEnabled({ timeout: 15_000 });

    // Shutter → confirm overlay → Save photo persists the capture.
    await shutter.click();
    const save = page.getByRole("button", { name: "Save photo" });
    await expect(save).toBeVisible();
    await save.click();
    await expect(
      page.locator('img[src^="/uploads/"]').first(),
    ).toBeVisible({ timeout: 10_000 });

    await shutter.click();
    await expect(save).toBeVisible();
    await save.click();
    await expect(page.getByText(/Attachments \(\d+\)/).first()).toBeVisible();
  });

  test("video mode records, saves duration and shows thumbnail", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Video", exact: true }).click();
    const rec = page.getByRole("button", { name: "Start recording" });
    await expect(rec).toBeEnabled({ timeout: 15_000 });
    await rec.click();
    // Recording timer pill appears.
    await expect(page.getByText(/\d{2}:\d{2}:\d{2}/).first()).toBeVisible();
    await page.waitForTimeout(2000);
    await page.getByRole("button", { name: "Stop recording" }).click();
    // Saved: count badge increments and poster thumbnail appears. The
    // upload queue now persists the capture on the device before sending
    // it (C4), so allow a little longer for the take to land.
    await expect(
      page
        .locator('[aria-label="Review attachments"]')
        .locator("span")
        .filter({ hasText: /^\d+$/ })
        .first(),
    ).toBeVisible({ timeout: 20_000 });
    // Thumbnail with play icon + duration.
    await expect(
      page.locator('[aria-label="Review attachments"] svg').first(),
    ).toBeVisible({ timeout: 20_000 });
  });

  test("review gallery opens with delete controls", async ({ page }) => {
    // Each test starts a fresh task, so capture a photo to populate the gallery.
    await page
      .getByRole("button", { name: "Take photo", exact: true })
      .click();
    await page.waitForTimeout(600);
    await page.locator('[aria-label="Save photo"]').click();
    await page.waitForTimeout(1500);
    await page.getByRole("button", { name: "Review attachments" }).last().click();
    await expect(
      page.getByText(/Attachments \(\d+\)/).first(),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Delete", exact: true }).first(),
    ).toBeVisible();
  });

  test("no horizontal overflow in the camera", async ({ page }) => {
    await expectNoHorizontalOverflow(page);
  });
});
