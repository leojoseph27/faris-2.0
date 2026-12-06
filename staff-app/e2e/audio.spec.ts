import { test, expect } from "@playwright/test";
import {
  mockFaceApi,
  gotoStaff,
  ensureActiveTask,
  ensureNoActiveTask,
} from "./helpers";

/**
 * Audio recording: waveform circle, pause/stop/discard, multiple
 * independent recordings, playback, and task-timer independence.
 */
test.describe(() => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ page }) => {
    await mockFaceApi(page);
    await gotoStaff(page);
    await ensureActiveTask(page);
    // Start recording (blue circle swaps for the waveform recorder).
    await page
      .getByRole("button", { name: "Record", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Stop and save recording" }),
    ).toBeVisible({ timeout: 15_000 });
    // Waveform canvas + timer visible inside the circle.
    await expect(page.locator("main canvas").first()).toBeVisible();
  });

  // Leave no active recording running after each test.
  test.afterEach(async ({ page }) => {
    const stop = page.getByRole("button", { name: "Stop and save recording" });
    if (await stop.isVisible().catch(() => false)) {
      await stop.click(); // saves the take; harmless extra data in tests
      await page
        .getByRole("button", { name: "Record", exact: true })
        .waitFor({ timeout: 10_000 })
        .catch(() => undefined);
    }
  });

  test("timer runs inside the waveform circle", async ({ page }) => {
    const t1 = await page
      .getByText(/\d{2}:\d{2}:\d{2}/)
      .last()
      .textContent();
    await page.waitForTimeout(2000);
    const t2 = await page
      .getByText(/\d{2}:\d{2}:\d{2}/)
      .last()
      .textContent();
    expect(Number(t2?.split(":").join("") ?? 0)).toBeGreaterThan(
      Number(t1?.split(":").join("") ?? 0),
    );
  });

  test("pause freezes and resume continues the recording timer", async ({
    page,
  }) => {
    await page
      .getByRole("button", { name: "Pause recording" })
      .click();
    const paused = await page
      .getByText(/\d{2}:\d{2}:\d{2}/)
      .last()
      .textContent();
    await page.waitForTimeout(2200);
    const stillPaused = await page
      .getByText(/\d{2}:\d{2}:\d{2}/)
      .last()
      .textContent();
    expect(paused).toBe(stillPaused); // frozen

    await page.getByRole("button", { name: "Resume recording" }).click();
    await page.waitForTimeout(2200);
    const resumed = await page
      .getByText(/\d{2}:\d{2}:\d{2}/)
      .last()
      .textContent();
    expect(Number(resumed?.split(":").join("") ?? 0)).toBeGreaterThan(
      Number(paused?.split(":").join("") ?? 0),
    );
  });

  test("stop saves the recording and returns to idle record button", async ({
    page,
  }) => {
    await page.waitForTimeout(1500);
    await page
      .getByRole("button", { name: "Stop and save recording" })
      .click();
    await expect(
      page.getByRole("button", { name: "Record", exact: true }),
    ).toBeVisible({ timeout: 10_000 });
    // Attachment count reflects the saved audio.
    await expect(page.getByText(/Attachments \(\d+\)/).first()).toBeVisible();
  });

  test("discard removes only the current unsaved take", async ({ page }) => {
    // First save one recording so the list has content.
    await page
      .getByRole("button", { name: "Stop and save recording" })
      .click();
    await expect(
      page.getByRole("button", { name: "Record", exact: true }),
    ).toBeVisible();
    // Start a second take, then discard it.
    await page.locator('[aria-label="Record"]').click();
    await page.waitForTimeout(1200);
    await page
      .getByRole("button", { name: "Discard recording" })
      .click();
    await page.getByText("Discard this recording?").waitFor();
    await page
      .getByRole("button", { name: "Discard", exact: true })
      .click();
    await expect(page.locator('[aria-label="Record"]')).toBeVisible();
  });

  test("main task timer continues independently", async ({ page }) => {
    await expect(page.getByRole("timer")).toBeVisible();
    const t1 = await page.getByRole("timer").textContent();
    await page.waitForTimeout(2200);
    const t2 = await page.getByRole("timer").textContent();
    expect(Number((t2 ?? "0").split(":").join(""))).toBeGreaterThan(
      Number((t1 ?? "0").split(":").join("")),
    );
  });
});
