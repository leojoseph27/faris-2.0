import { createHash } from "crypto";
import { test, expect, type Page } from "@playwright/test";
import {
  mockFaceApi,
  staffCheckIn,
  seedTicketForTester,
  gotoStaff,
  ensureNoActiveTask,
  readTimer,
  parseTime,
} from "./helpers";
import { sql } from "./db";

/**
 * End Task progress: the dark-red fill span INSIDE the End Task pill is
 * the only indicator. Its inline width runs 1% → 75%, holds there while
 * the server works, and reaches 100% only on the server's confirmation.
 * The completion request is held at the network layer, so "a slow server"
 * is a request nobody answers until the test says so.
 */
test.describe(() => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ page }) => {
    await mockFaceApi(page);
    await staffCheckIn(page);
    await gotoStaff(page);
    await startTaskThroughApi(page);
  });

  test.afterEach(async ({ page }) => {
    await ensureNoActiveTask(page);
  });

  /**
   * Puts the tester on a running task without the Start screen: that
   * flow now begins with a PIN the seeded tester does not have. The task
   * is started the way the screen does it — a completed authorization
   * row, then the real start API.
   */
  async function startTaskThroughApi(page: Page) {
    if (await page.getByTestId("end-task-button").isVisible().catch(() => false)) return;
    const ticketId = seedTicketForTester();
    const revision = sql(`SELECT revision FROM task_tickets WHERE id = ${ticketId}`);
    const token = `e2e-start-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const hash = createHash("sha256").update(token, "utf8").digest("hex");
    sql(
      `INSERT INTO staff_verifications (token_hash, user_id, purpose, pin_ok, face_ok, expires_at)
       VALUES ('${hash}', 999, 'task_start', TRUE, TRUE, now() + interval '10 minutes')`,
    );
    const res = await page.request.post(`/api/staff/tickets/${ticketId}/start`, {
      data: {
        token,
        location: { lat: 29.3759, lng: 47.9774 },
        expectedRevision: Number(revision),
      },
    });
    expect(res.status(), `start ticket ${ticketId}: ${await res.text()}`).toBe(201);
    await gotoStaff(page);
    await expect(page.getByTestId("end-task-button")).toBeVisible({ timeout: 15_000 });
  }

  /** The exact fill span of the End Task pill. */
  const fill = (page: Page) => page.getByTestId("end-task-fill");
  /** Its inline width in percent, as rendered. */
  const width = async (page: Page) => {
    const w = await fill(page).evaluate((el) => (el as HTMLElement).style.width);
    return w === "" ? null : Number.parseFloat(w);
  };
  /** The pill itself, whatever its state. */
  const pill = (page: Page) => page.getByTestId("end-task-button");

  /** Opens the confirmation and confirms; grants location if the app asks. */
  async function confirmEnd(page: Page) {
    await pill(page).click();
    await page.getByRole("button", { name: "Yes, End Task" }).click();
    const allow = page.getByRole("button", { name: /Allow Location/ });
    if (await allow.isVisible().catch(() => false)) await allow.click();
  }

  test("slow API: the pill's fill runs 1% -> 75%, holds, then 100% and completes", async ({
    page,
  }) => {
    let release: (() => void) | null = null;
    await page.route("**/api/staff/tasks/*/end", (route) => {
      void new Promise<void>((resolve) => {
        release = resolve;
      }).then(() => route.continue());
    });

    // Before: the fill shows the upload state (all media uploaded).
    expect(await width(page)).toBe(100);

    await confirmEnd(page);
    // The first visible state of the request.
    const t0 = Date.now();
    const first = await width(page);
    console.log("    first width after confirm:", first);
    expect(first).toBeGreaterThanOrEqual(1);
    expect(first).toBeLessThan(10);

    // Sample the rendered inline width for 7s while the request is held.
    const samples: { t: number; w: number }[] = [];
    while (Date.now() - t0 < 7000) {
      const w = await width(page).catch(() => null);
      if (w !== null) samples.push({ t: Date.now() - t0, w });
      await page.waitForTimeout(60);
    }
    const widths = samples.map((s) => s.w);
    const reached75 = samples.find((s) => s.w === 75)?.t;
    console.log(
      "    widths:",
      samples.filter((_, i) => i % 6 === 0).map((s) => `${(s.t / 1000).toFixed(1)}s:${s.w.toFixed(1)}`).join("  "),
    );
    console.log("    reached 75% after ms:", reached75);
    expect(Math.max(...widths), "never above 75% while waiting").toBeLessThanOrEqual(75);
    expect(widths.at(-1), "holds at exactly 75%").toBe(75);
    expect(reached75, "about 4-6s from 1% to 75%").toBeGreaterThan(3500);
    expect(reached75).toBeLessThan(7000);
    // Gradual, not a jump.
    let biggestStep = 0;
    for (let i = 1; i < widths.length; i++) {
      expect(widths[i]).toBeGreaterThanOrEqual(widths[i - 1]);
      biggestStep = Math.max(biggestStep, widths[i] - widths[i - 1]);
    }
    console.log("    biggest step between samples:", biggestStep.toFixed(2));
    expect(biggestStep).toBeLessThan(4);
    expect(samples.length).toBeGreaterThan(40);

    // Nothing else shows progress: no dialog, no card, one progressbar
    // role and it is the pill that holds this span.
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("progressbar")).toHaveCount(1);
    expect(
      await page.getByRole("progressbar").evaluate((el, span) => el.contains(span), await fill(page).elementHandle()),
    ).toBe(true);
    await expect(pill(page)).toHaveText(/Ending… 75%/);
    await expect(page.getByText("Completed")).toHaveCount(0);

    release!();
    await expect
      .poll(async () => (await width(page)) === 100, { timeout: 10_000 })
      .toBe(true);
    await expect(page.getByText("Completed")).toBeVisible({ timeout: 10_000 });
  });

  test("failed API: fill and button are restored, error shown, retry ends once", async ({
    page,
  }) => {
    const taskId = sql(
      `SELECT id FROM tasks WHERE labor_id = 999 AND status = 'active' ORDER BY id LIMIT 1`,
    );
    expect(taskId, "an active task").toMatch(/^[0-9]+$/);
    let attempts = 0;
    await page.route("**/api/staff/tasks/*/end", (route) => {
      attempts += 1;
      return route.fulfill({ status: 500, json: { error: "end failed" } });
    });

    await confirmEnd(page);
    await expect(page.getByText("Could not complete the task. Please try again.")).toBeVisible({
      timeout: 15_000,
    });
    // Never reached 100% as "ending" — the pill is the ordinary End button
    // again, with its resting upload fill, and no loading role.
    await expect(page.getByRole("progressbar")).toHaveCount(0);
    await expect(pill(page)).toBeEnabled();
    await expect(pill(page)).toHaveText("End");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText("Completed")).toHaveCount(0);
    const timerBefore = parseTime(await readTimer(page));
    await page.waitForTimeout(1500);
    expect(parseTime(await readTimer(page))).toBeGreaterThan(timerBefore);
    expect(sql(`SELECT count(*) FROM tasks WHERE id = ${taskId} AND status = 'completed'`)).toBe("0");

    await page.unroute("**/api/staff/tasks/*/end");
    await confirmEnd(page);
    await expect(page.getByText("Completed")).toBeVisible({ timeout: 15_000 });
    expect(attempts).toBe(1);
    expect(sql(`SELECT count(*) FROM tasks WHERE id = ${taskId} AND status = 'completed'`)).toBe("1");
  });

  test("while loading the pill cannot send a second request", async ({ page }) => {
    let requests = 0;
    let release: (() => void) | null = null;
    await page.route("**/api/staff/tasks/*/end", (route) => {
      requests += 1;
      void new Promise<void>((resolve) => {
        release = resolve;
      }).then(() => route.continue());
    });

    await confirmEnd(page);
    await expect(page.getByRole("progressbar")).toBeVisible();
    expect(requests).toBe(1);
    // Disabled: a forced tap on the pill does nothing.
    const box = (await pill(page).boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(800);
    expect(requests).toBe(1);

    release!();
    await expect(page.getByText("Completed")).toBeVisible({ timeout: 15_000 });
    expect(requests).toBe(1);
  });
});
