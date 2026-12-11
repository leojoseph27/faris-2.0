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
 * The completion request is intercepted at the network layer, so "a slow
 * API" is a request nobody answers until the test says so.
 *
 * Widths and labels are recorded from INSIDE the page (a 40ms sampler):
 * polling the page from the test is far too slow to see every percent and
 * the brief 100% state.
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
   * flow begins with a PIN the seeded tester does not have. The task is
   * started the way the screen does it — a completed authorization row,
   * then the real start API.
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
  const pill = (page: Page) => page.getByTestId("end-task-button");
  /** The fill span's inline width in percent, as rendered. */
  const width = (page: Page) =>
    fill(page)
      .evaluate((el) => Number.parseFloat((el as HTMLElement).style.width))
      .catch(() => null);

  interface Mark {
    /** ms since the sampler started */
    t: number;
    /** the fill span's inline width in percent; null once the pill is gone */
    w: number | null;
    /** the percentage the pill's label shows */
    label: number | null;
  }

  /**
   * Starts an in-page sampler of the pill. A mark is taken every time the
   * fill's width changes, or the pill disappears. Resolves once the pill
   * has been gone for 2s, or after `maxMs`.
   */
  function startSampler(page: Page, maxMs: number): Promise<Mark[]> {
    return page.evaluate(
      ([limit]) =>
        new Promise<{ t: number; w: number | null; label: number | null }[]>((done) => {
          const marks: { t: number; w: number | null; label: number | null }[] = [];
          const start = performance.now();
          let last: string | null = null;
          let goneAt: number | null = null;
          const id = setInterval(() => {
            const t = Math.round(performance.now() - start);
            const el = document.querySelector("[data-testid=end-task-fill]") as HTMLElement | null;
            const btn = document.querySelector("[data-testid=end-task-button]");
            const w = el ? Number.parseFloat(el.style.width) : null;
            const label = Number(/Ending… (\d+)%/.exec(btn?.textContent ?? "")?.[1]);
            const key = w === null ? "gone" : String(w);
            if (key !== last) {
              last = key;
              marks.push({ t, w, label: Number.isNaN(label) ? null : label });
            }
            if (w === null && goneAt === null) goneAt = t;
            if ((goneAt !== null && t - goneAt > 2000) || t > limit) {
              clearInterval(id);
              done(marks);
            }
          }, 40);
        }),
      [maxMs],
    );
  }

  /** Opens the confirmation and confirms; grants location if the app asks. */
  async function confirmEnd(page: Page) {
    await pill(page).click();
    await page.getByRole("button", { name: "Yes, End Task" }).click();
    const allow = page.getByRole("button", { name: /Allow Location/ });
    if (await allow.isVisible().catch(() => false)) await allow.click();
  }

  function logMarks(marks: Mark[]) {
    console.log(
      "    marks:",
      marks
        .filter((_, i) => i % 8 === 0 || i === marks.length - 1)
        .map((m) => `${(m.t / 1000).toFixed(1)}s:${m.w === null ? "gone" : `${m.w}%`}`)
        .join("  "),
    );
  }

  test("slow API: 1%..75%, hold, then 76%..100% only after success", async ({ page }) => {
    let release: (() => void) | null = null;
    let held = 0;
    await page.route("**/api/staff/tasks/*/end", (route) => {
      held += 1;
      void new Promise<void>((resolve) => {
        release = resolve;
      }).then(() => route.continue());
    });
    expect(await width(page), "resting fill = upload state").toBe(100);

    await pill(page).click();
    const sampling = startSampler(page, 20_000);
    await page.getByRole("button", { name: "Yes, End Task" }).click();
    const allow = page.getByRole("button", { name: /Allow Location/ });
    if (await allow.isVisible().catch(() => false)) await allow.click();

    // 9s into a held request: the pill is at 75% and nothing else shows.
    await page.waitForTimeout(9200);
    expect(await width(page)).toBe(75);
    expect(held, "exactly one request is pending").toBe(1);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("progressbar")).toHaveCount(1);
    expect(
      await page
        .getByRole("progressbar")
        .evaluate((el, span) => el.contains(span), await fill(page).elementHandle()),
    ).toBe(true);
    await expect(pill(page)).toHaveText(/Ending… 75%/);
    await expect(page.getByText("Completed")).toHaveCount(0);

    release!();
    // The first mark is the pill's resting upload fill (100%), before
    // "Yes" was pressed.
    const marks = (await sampling).slice(1);
    logMarks(marks);
    const loading = marks.filter((m) => m.w !== null && m.w <= 75);
    const tail = marks.filter((m) => m.w !== null && m.w > 75);
    const t75 = loading.filter((m) => m.w === 75)[0].t;

    expect(loading[0].w, "starts at 1%").toBe(1);
    expect(loading.map((m) => m.w), "every whole percent 1..75, in order").toEqual(
      Array.from({ length: 75 }, (_, i) => i + 1),
    );
    expect(t75, "1% → 75% in about 5–8s").toBeGreaterThan(5000);
    expect(t75, "1% → 75% in about 5–8s").toBeLessThan(8500);
    // Nothing above 75 before the release at 9.2s.
    expect(marks.filter((m) => m.t < 9200 && m.w !== null && m.w > 75)).toEqual([]);
    expect(tail.map((m) => m.w), "76..100 one at a time").toEqual(
      Array.from({ length: 25 }, (_, i) => 76 + i),
    );
    const t100 = tail[tail.length - 1].t;
    // Released at 9.2s: the server's answer cannot land before that.
    expect(tail[0].t).toBeGreaterThanOrEqual(9200);
    expect(t100 - tail[0].t, "76 → 100 in about 1–2s once confirmed").toBeGreaterThan(1100);
    expect(t100 - tail[0].t).toBeLessThan(2600);
    const gone = marks.find((m) => m.w === null);
    expect(gone, "the pill is replaced only after 100%").toBeTruthy();
    expect(gone!.t - t100, "100% is shown briefly").toBeGreaterThan(150);
    // The label always reads the same number as the span's width.
    const mismatched = marks.filter((m) => m.w !== null && m.label !== m.w);
    console.log("    label mismatches:", mismatched.length);
    expect(mismatched).toEqual([]);
    await expect(page.getByText("Completed")).toBeVisible({ timeout: 15_000 });
  });

  test("fast API: answer in 200ms, still counts 1..75 before 76..100", async ({ page }) => {
    await page.route("**/api/staff/tasks/*/end", (route) => {
      setTimeout(() => void route.continue(), 200);
    });

    await pill(page).click();
    const sampling = startSampler(page, 20_000);
    await page.getByRole("button", { name: "Yes, End Task" }).click();
    const allow = page.getByRole("button", { name: /Allow Location/ });
    if (await allow.isVisible().catch(() => false)) await allow.click();

    // First mark = the resting upload fill, before "Yes".
    const marks = (await sampling).slice(1);
    logMarks(marks);
    const t75 = marks.find((m) => m.w === 75)!.t;
    const t100 = marks.find((m) => m.w === 100)!.t;
    const gone = marks.find((m) => m.w === null)!;
    console.log(`    75% at ${t75}ms, 100% at ${t100}ms, pill gone at ${gone.t}ms`);
    // The API answered at ~0.2s, when the counter had barely moved.
    expect(marks.find((m) => m.t >= 250)!.w).toBeLessThan(5);
    expect(
      marks.map((m) => m.w).filter((w): w is number => w !== null),
      "every percent 1..100 exactly once, in order",
    ).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
    expect(t75).toBeGreaterThan(5000);
    expect(t75).toBeLessThan(8500);
    expect(t100 - t75).toBeGreaterThan(1100);
    expect(t100 - t75).toBeLessThan(2600);
    expect(gone.t - t100).toBeGreaterThan(150);
    expect(marks.filter((m) => m.w !== null && m.label !== m.w)).toEqual([]);
    await expect(page.getByText("Completed")).toBeVisible({ timeout: 15_000 });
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
    // Never reached 100% as "ending": the pill is the ordinary End button
    // again (red copy + clipped white copy = "EndEnd"), with its resting
    // upload fill, and no loading role.
    await expect(page.getByRole("progressbar")).toHaveCount(0);
    await expect(pill(page)).toBeEnabled();
    await expect(pill(page)).toHaveText("EndEnd");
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
    // Disabled: a tap on the pill does nothing.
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
