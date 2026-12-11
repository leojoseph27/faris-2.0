import { test, expect, type Page } from "@playwright/test";
import {
  mockFaceApi,
  gotoStaff,
  ensureActiveTask,
  ensureNoActiveTask,
  readTimer,
  parseTime,
} from "./helpers";
import { sql } from "./db";

/**
 * End Task progress indicator: 1% → 75% (held while the server works) →
 * 100% only on the server's confirmation. The completion request is held
 * at the network layer, so "a slow server" is a request nobody answers
 * until the test says so.
 */
test.describe(() => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ page }) => {
    await mockFaceApi(page);
    await gotoStaff(page);
    await ensureActiveTask(page);
  });

  test.afterEach(async ({ page }) => {
    await ensureNoActiveTask(page);
  });

  const bar = (page: Page) => page.getByRole("progressbar");
  const value = (page: Page) =>
    bar(page).getAttribute("aria-valuenow").then((v) => Number(v));

  /** Presses Yes, End Task and returns the values the Yes pill showed
      while the held request was pending (sampled about every 40ms). */
  async function confirmAndSample(page: Page, sampleMs: number): Promise<number[]> {
    await page.getByRole("button", { name: "End", exact: true }).click();
    await page.getByRole("button", { name: "Yes, End Task" }).click();
    const seen: number[] = [];
    const until = Date.now() + sampleMs;
    while (Date.now() < until) {
      const v = await value(page).catch(() => null);
      if (v !== null) seen.push(v);
      await page.waitForTimeout(40);
    }
    return seen;
  }

  test("slow server: eases from 1% to 75%, holds, then completes", async ({ page }) => {
    let release: (() => void) | null = null;
    await page.route("**/api/staff/tasks/*/end", (route) => {
      void new Promise<void>((resolve) => {
        release = resolve;
      }).then(() => route.continue());
    });

    await page.getByRole("button", { name: "End", exact: true }).click();
    const yes = page.getByRole("button", { name: "Yes, End Task" });
    const before = await yes.boundingBox();
    await yes.click();
    const seen: number[] = [];
    const until = Date.now() + 4000;
    while (Date.now() < until) {
      const v = await value(page).catch(() => null);
      if (v !== null) seen.push(v);
      await page.waitForTimeout(40);
    }
    expect(seen.length, "progress pill is on screen").toBeGreaterThan(20);
    expect(seen[0], "starts at 1%").toBe(1);
    expect(Math.max(...seen), "never above 75% while waiting").toBeLessThanOrEqual(75);
    expect(seen.at(-1), "settles at 75%").toBe(75);
    // Gradual, not a jump: the value grows through small monotonic steps.
    const steps = seen.filter((v, i) => i === 0 || v !== seen[i - 1]);
    expect(steps.length).toBeGreaterThan(8);
    expect(steps.every((v, i) => i === 0 || v > steps[i - 1])).toBe(true);
    console.log("    held:", steps.join(" "));

    // The one indicator is the Yes pill: the confirmation card is still
    // there, in the same geometry, and nothing else shows progress.
    const during = await bar(page).boundingBox();
    expect(during!.x).toBeCloseTo(before!.x, 0);
    expect(during!.y).toBeCloseTo(before!.y, 0);
    expect(during!.width).toBeCloseTo(before!.width, 0);
    expect(during!.height).toBeCloseTo(before!.height, 0);
    await expect(page.getByText("Are you sure you want to end this task?")).toBeVisible();
    await expect(bar(page)).toHaveText(/Ending… 75%/);
    await expect(page.getByRole("heading", { name: "Ending…" })).toHaveCount(0);
    await expect(page.getByText("Completed")).toHaveCount(0);

    release!();
    // The pill is full before the completed view replaces it.
    await expect(bar(page)).toHaveAttribute("aria-valuenow", "100", { timeout: 10_000 });
    await expect(bar(page)).toHaveText(/Ending… 100%/);
    await expect(page.getByText("Completed")).toBeVisible({ timeout: 10_000 });
  });

  test("failed request: no 100%, clear error, timer keeps running, retry ends once", async ({
    page,
  }) => {
    const taskId = sql(
      `SELECT id FROM tasks WHERE labor_id = 999 AND status = 'active' ORDER BY id LIMIT 1`,
    );
    expect(taskId, "an active task").toMatch(/^[0-9]+$/);
    let attempts = 0;
    await page.route("**/api/staff/tasks/*/end", (route) => {
      attempts += 1;
      return route.fulfill({
        status: 500,
        json: { error: "end failed" },
      });
    });

    const seen = await confirmAndSample(page, 2500);
    expect(Math.max(...seen)).toBeLessThanOrEqual(75);

    await expect(page.getByText("Could not complete the task. Please try again.")).toBeVisible();
    await expect(bar(page)).toHaveCount(0);
    // The original Yes pill is back.
    await expect(page.getByRole("button", { name: "Yes, End Task" })).toBeEnabled();
    await expect(page.getByText("Completed")).toHaveCount(0);
    const timerBefore = parseTime(await readTimer(page));
    await page.waitForTimeout(1500);
    expect(parseTime(await readTimer(page))).toBeGreaterThan(timerBefore);
    expect(
      sql(`SELECT count(*) FROM tasks WHERE id = ${taskId} AND status = 'completed'`),
    ).toBe("0");

    // Retry through the same confirmation.
    await page.unroute("**/api/staff/tasks/*/end");
    await page.getByRole("button", { name: "Yes, End Task" }).click();
    await expect(page.getByText("Completed")).toBeVisible({ timeout: 15_000 });
    expect(attempts).toBe(1);
    expect(
      sql(`SELECT count(*) FROM tasks WHERE id = ${taskId} AND status = 'completed'`),
    ).toBe("1");
  });

  test("repeated taps send exactly one completion request", async ({ page }) => {
    let requests = 0;
    let release: (() => void) | null = null;
    await page.route("**/api/staff/tasks/*/end", (route) => {
      requests += 1;
      void new Promise<void>((resolve) => {
        release = resolve;
      }).then(() => route.continue());
    });

    await page.getByRole("button", { name: "End", exact: true }).click();
    const yes = page.getByRole("button", { name: "Yes, End Task" });
    await yes.click();
    // The card is already the progress card: there is nothing left to
    // confirm, so these taps can only miss.
    await yes.click({ timeout: 1000 }).catch(() => undefined);
    await expect(bar(page)).toBeVisible();
    release!();
    await expect(page.getByText("Completed")).toBeVisible({ timeout: 15_000 });
    expect(requests).toBe(1);
  });
});
