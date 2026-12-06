import { test, expect } from "@playwright/test";
import {
  mockFaceApi,
  gotoStaff,
  ensureActiveTask,
  ensureNoActiveTask,
  readTimer,
  parseTime,
  expectNoHorizontalOverflow,
} from "./helpers";

/**
 * Task lifecycle — B, C, G and H of the audit.
 * Mobile viewport (primary target).
 */
test.describe(() => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ page }) => {
    await mockFaceApi(page);
    await gotoStaff(page);
    await ensureActiveTask(page);
  });

  test.afterEach(async ({ page }) => {
    // Leave a clean state for the next test in this serial suite.
    await ensureNoActiveTask(page);
  });

  test("identification failure does not start the task", async ({ page }) => {
    await mockFaceApi(page, { unmatchedEmbedding: true });
    // End the current session to reach the Check In home first.
    await ensureNoActiveTask(page);
    await page.getByLabel("Check In").click();
    await expect(
      page.getByRole("heading", { name: "Take a Selfie" }),
    ).toBeVisible();
    // No capture step: the still face is verified automatically.
    await expect(
      page.getByText(/Face not recognised|not recognised/i).first(),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: /^End$/ })).toHaveCount(0);
  });

  test("timer runs and survives reload", async ({ page }) => {
    const before = parseTime(await readTimer(page));
    await page.waitForTimeout(2500);
    const after = parseTime(await readTimer(page));
    expect(after).toBeGreaterThan(before);

    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    await expect(page.getByRole("timer")).toBeVisible({ timeout: 10_000 });
    const restored = parseTime(await readTimer(page));
    expect(restored).toBeGreaterThanOrEqual(before);
  });

  test("no horizontal overflow on the active-task screen", async ({
    page,
  }) => {
    await expectNoHorizontalOverflow(page);
  });

  test("attachment summary shows combined count and Add More opens camera", async ({
    page,
  }) => {
    await expect(page.getByText(/Attachments \(\d+\)/)).toBeVisible();
    await page.getByRole("button", { name: "Add More" }).click();
    await expect(page.getByText("Add Attachment")).toBeVisible();
    await expect(page.locator('input[type="file"]')).toHaveCount(0);
    await page.getByRole("button", { name: "Close capture" }).click();
    await expect(page.getByText(/Attachments \(\d+\)/)).toBeVisible();
  });

  test("end-task modal wording and cancel behaviour", async ({ page }) => {
    await page.getByRole("button", { name: /^End$/ }).click();
    await expect(
      page.getByText("Are you sure you want to end this task?"),
    ).toBeVisible();
    await expect(
      page.getByText("This will stop the timer and complete the task."),
    ).toBeVisible();
    const timerBefore = parseTime(await readTimer(page));
    await page.getByRole("button", { name: "No, Cancel" }).click();
    await expect(page.getByText("Are you sure")).toHaveCount(0);
    await page.waitForTimeout(1500);
    const timerAfter = parseTime(await readTimer(page));
    expect(timerAfter).toBeGreaterThan(timerBefore);
  });

  test("end task completes, freezes timer and locks capture", async ({
    page,
  }) => {
    await page.getByRole("button", { name: /^End$/ }).click();
    await page.getByRole("button", { name: "Yes, End Task" }).click();
    await expect(page.getByText("Completed")).toBeVisible();
    const frozen = parseTime(await readTimer(page));
    await page.waitForTimeout(2200);
    expect(parseTime(await readTimer(page))).toBe(frozen);
    await expect(
      page.getByRole("button", { name: "Capture", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Record/ })).toHaveCount(0);
    await page.reload();
    await expect(page.getByText("Completed")).toBeVisible();
    expect(parseTime(await readTimer(page))).toBe(frozen);
  });
});
