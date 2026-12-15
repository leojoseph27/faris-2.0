import { Page, expect } from "@playwright/test";
import { createHash } from "crypto";
import { sql } from "./db";

/** Deterministic embedding the mocked face API returns (matches the seeded E2E user). */
export const E2E_EMBEDDING = Array.from({ length: 8 }, (_, i) =>
  Number((0.1 * (i + 1)).toFixed(4)),
);

/**
 * Mocks the face-recognition service at the network level so the suite is
 * repeatable without a real camera face. The app's DB logic, server
 * actions and state management run for real.
 *
 *  - default            → face found, embedding matches seeded user 999
 *  - noFace             → faceFound: false (registration/verify failure)
 *  - unmatchedEmbedding → face found but embedding matches no user
 *  - face               → where the live detector reports the face:
 *                         "centre" (inside the oval guide, default),
 *                         "offCentre" (in frame, outside the guide) or
 *                         "none" (no face in the frame)
 *
 * Returns live request counters and a way to move the face, so tests can
 * prove the automatic flow only verifies a well-positioned, still face.
 */
export async function mockFaceApi(
  page: Page,
  opts: {
    noFace?: boolean;
    unmatchedEmbedding?: boolean;
    face?: "centre" | "offCentre" | "none";
  } = {},
) {
  const embedding = opts.unmatchedEmbedding
    ? [9.9, 9.9, 9.9, 9.9]
    : E2E_EMBEDDING;
  const requests = { detect: 0, verify: 0, verifyInFlight: 0, maxVerifyInFlight: 0 };
  let face: "centre" | "offCentre" | "none" = opts.noFace
    ? "none"
    : (opts.face ?? "centre");

  // The app sends a 320px-wide frame cover-cropped to the viewport, and
  // the oval guide sits at the centre of the screen. Return a box that is
  // ~156px wide on screen: inside the guide when centred, outside when
  // shifted to the edge.
  const vp = page.viewportSize() ?? { width: 390, height: 844 };
  const fw = 320;
  const fh = Math.round((fw * vp.height) / vp.width);

  await page.route("**/api/face/detect", async (route) => {
    requests.detect += 1;
    if (face === "none") return route.fulfill({ json: { faceFound: false } });
    // The guide scales with the screen, and a face only counts when it is
    // 40-95% of the guide's width — so the mocked face is 60% of whatever
    // guide is on screen now (156px on the 390px phone, as before).
    const guideW = await page
      .evaluate(() => document.querySelector(".selfie-guide")?.getBoundingClientRect().width ?? 0)
      .catch(() => 0);
    const screenFace = guideW > 0 ? guideW * 0.6 : 156;
    const w = Math.round((screenFace / vp.width) * fw);
    const h = Math.round(w * 1.25);
    const cx = face === "centre" ? fw / 2 : fw * 0.08;
    return route.fulfill({
      json: {
        faceFound: true,
        face: { x: cx - w / 2, y: fh / 2 - h / 2, w, h, score: 0.99 },
      },
    });
  });
  await page.route("**/api/face/embed", async (route) => {
    if (opts.noFace) {
      return route.fulfill({ json: { faceFound: false } });
    }
    return route.fulfill({ json: { faceFound: true, embedding } });
  });
  await page.route("**/api/face/verify", async (route) => {
    requests.verify += 1;
    // A short, trackable delay so tests can prove requests never overlap.
    requests.verifyInFlight += 1;
    requests.maxVerifyInFlight = Math.max(
      requests.maxVerifyInFlight,
      requests.verifyInFlight,
    );
    await new Promise((r) => setTimeout(r, 150));
    requests.verifyInFlight -= 1;
    if (opts.noFace) {
      return route.fulfill({ json: { faceFound: false } });
    }
    // The server issues the single-use operation token for the purpose the
    // client named in the frame; the mock mirrors that contract.
    const body = route.request().postDataBuffer()?.toString() ?? "";
    const purpose = /name="purpose"\r?\n\r?\n(check_in|task_start)/.exec(body)?.[1];
    const base = {
      faceFound: true,
      matched: !opts.unmatchedEmbedding,
      userId: 999,
      name: "E2E Tester",
      similarity: 0.97,
      threshold: 0.363,
    };
    if (!purpose || opts.unmatchedEmbedding) return route.fulfill({ json: base });
    // The real proxy stores only the hash of the token it issues; the
    // mocked path does the same, so the check-in/start routes validate a
    // token that genuinely exists, is unused and is for THIS operation. The
    // row is a completed PIN+face authorization (both steps true), which is
    // what check-in and task start now require.
    const token = `e2e-${purpose}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const hash = createHash("sha256").update(token, "utf8").digest("hex");
    sql(
      `INSERT INTO staff_verifications (token_hash, user_id, purpose, pin_ok, face_ok, expires_at)
       VALUES ('${hash}', 999, '${purpose}', TRUE, TRUE, now() + interval '10 minutes')`,
    );
    return route.fulfill({
      json: {
        ...base,
        token,
        tokenExpiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
    });
  });
  return { requests, setFace: (pos: "centre" | "offCentre" | "none") => { face = pos; } };
}

/** True when an active task session UI is on screen. */
export async function hasActiveTask(page: Page): Promise<boolean> {
  return page.getByRole("button", { name: /^End$/ }).isVisible();
}

/**
 * Signs the staff app in the way the app itself does: a single-use
 * check_in token (its hash is written straight into the test database)
 * + a GPS fix through POST /api/staff/checkins. The httpOnly session
 * cookie lands in the browser context, so every later request — including
 * the page boot — is authenticated.
 */
export async function staffCheckIn(
  context: { request: Page["request"] } | import("@playwright/test").APIRequestContext,
  opts: { userId?: number } = {},
): Promise<{ ok: boolean }> {
  const userId = opts.userId ?? 999;
  const token = `e2e-token-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  // sha256 of the token — the only thing the database stores.
  const hash = createHash("sha256").update(token, "utf8").digest("hex");
    sql(
      `INSERT INTO staff_verifications (token_hash, user_id, purpose, pin_ok, face_ok, expires_at)
     VALUES ('${hash}', ${userId}, 'check_in', TRUE, TRUE, now() + interval '10 minutes')`,
    );
  const body = { data: { token, location: { lat: 29.3759, lng: 47.9774 } } };
  // Called on the object directly: extracting the method would lose `this`.
  const res =
    "request" in context
      ? await context.request.post("/api/staff/checkins", body)
      : await context.post("/api/staff/checkins", body);
  return { ok: res.ok() };
}

/** Closes every open check-in of the tester and clears the session cookie. */
export async function staffSignOut(page: Page, userId = 999): Promise<void> {
  sql(
    `UPDATE staff_checkins SET signed_out_at = now(), signout_reason = 'signout'
     WHERE user_id = ${userId} AND signed_out_at IS NULL`,
  );
  await page.context().clearCookies();
}

/**
 * Opens the staff app and waits for boot. Lands on either the idle home
 * (Start circle) or the restored active-task screen.
 */
export async function gotoStaff(page: Page, path = "/staff") {
  await page.goto(path);
  await page.waitForLoadState("domcontentloaded");
  const ready = page
    .getByLabel("Check In")
    .or(page.getByRole("button", { name: /^End$/ }))
    .or(page.getByRole("button", { name: /^Start #/ }))
    .or(page.getByTestId("task-list")) // signed in: the welcome screen
    .or(page.getByRole("timer")) // signed in: the completed screen
    .first();
  const appeared = await ready
    .waitFor({ timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  // Cold Next dev servers can serve one blank shell before the client
  // bundle hydrates; a single reload recovers it.
  if (!appeared) {
    await page.reload();
    await ready.waitFor({ timeout: 20_000 });
  }
}

/**
 * Ensures an active task session: starts one through the real face-verify
 * overlay if the screen is idle; resumes if a session is already active.
 * Verification is automatic — no capture button — so this only waits for
 * the mocked detector's face to be held and verified, then completes the
 * task number popup (start flow: face → location → task number → start).
 */
export async function ensureActiveTask(page: Page, ticketDescription = "E2E ticket 1001") {
  if (await hasActiveTask(page)) return;
  // The session cookie is what the app boots from now.
  const signed = await staffCheckIn(page);
  expect(signed.ok, "staff check-in").toBe(true);
  await gotoStaff(page);
  if (await hasActiveTask(page)) return;
  // The previous test's completed task may still own the screen (its
  // 3-minute window): Back to my tasks returns to the ticket list.
  const back = page.getByRole("button", { name: /Back to my tasks/ });
  if (await back.isVisible().catch(() => false)) {
    await back.click();
  }
  // No running task yet: the welcome screen shows the day's tickets —
  // assign one the suite can start, then drive the ticket start flow
  // (select card, green Start, second face verification, GPS).
  const ticketId = seedTicketForTester(ticketDescription);
  await gotoStaff(page);
  const backAgain = page.getByRole("button", { name: /Back to my tasks/ });
  if (await backAgain.isVisible().catch(() => false)) {
    await backAgain.click();
  }
  const card = page.getByTestId(`ticket-${ticketId}`);
  await expect(card).toBeVisible({ timeout: 20_000 });
  await card.click();
  await page.getByRole("button", { name: /^Start #/ }).click();
  await expect(page.getByRole("heading", { name: "Take a Selfie" })).toBeVisible();
  await expect(page.getByText(/^Welcome, /)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: /^End$/ })).toBeVisible({
    timeout: 10_000,
  });
}

/**
 * Creates today's ticket for the seeded tester (a member can only start an
 * assigned ticket now) and returns its id. Each call makes a new ticket at
 * a late hour of the Kuwait day with an idempotency key, so a retried
 * fixture never duplicates and numbering follows the app's own counter.
 */
export function seedTicketForTester(description = "E2E ticket 1001"): number {
  // A ticket the member can already start is reused: tests run serially
  // and each one ends its task, so one open ticket serves the whole run.
  const open = sql(
    `SELECT id FROM task_tickets
     WHERE staff_id = 999
       AND scheduled_date = (now() AT TIME ZONE 'Asia/Kuwait')::date
       AND status IN ('scheduled', 'delayed', 'overdue')
     ORDER BY id LIMIT 1`,
  ).trim();
  const existing = /^\|?([0-9]+)$/.exec(open) ?? /([0-9]+)$/.exec(open);
  if (existing) return Number(existing[1]);
  const safe = description.replace(/'/g, "''");
  const row = sql(
    `INSERT INTO task_tickets
       (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
        original_scheduled_start, original_scheduled_end, request_id)
     SELECT 999, 1,
            coalesce((SELECT max(seq) FROM task_tickets
                      WHERE staff_id = 999
                        AND scheduled_date = (now() AT TIME ZONE 'Asia/Kuwait')::date), 0) + 1,
            '${safe}',
            ((now() AT TIME ZONE 'Asia/Kuwait')::date + time '21:00') AT TIME ZONE 'Asia/Kuwait',
            ((now() AT TIME ZONE 'Asia/Kuwait')::date + time '22:00') AT TIME ZONE 'Asia/Kuwait',
            ((now() AT TIME ZONE 'Asia/Kuwait')::date + time '21:00') AT TIME ZONE 'Asia/Kuwait',
            ((now() AT TIME ZONE 'Asia/Kuwait')::date + time '22:00') AT TIME ZONE 'Asia/Kuwait',
            'e2e-' || gen_random_uuid()::text
     RETURNING id`,
  ).trim();
  const m = /\|([0-9]+)$/.exec(row) ?? /^([0-9]+)$/.exec(row);
  return Number((m ? m[1] : row.split("|").pop()));
}

/** Ensures NO active session: ends the task through the modal if active,
 *  then signs out of the completed screen so the idle home (Start) shows. */
export async function ensureNoActiveTask(page: Page) {
  if (await hasActiveTask(page)) {
    await page.getByRole("button", { name: /^End$/ }).click();
    await page.getByRole("button", { name: "Yes, End Task" }).click();
    await expect(page.getByText("Completed")).toBeVisible();
  }
  // Back to the tickets, then a real server-side sign-out: the check-in
  // row closes and the session cookie stops working everywhere.
  await staffSignOut(page);
  await page.goto("/staff");
  await page.waitForLoadState("domcontentloaded");
  await page
    .getByLabel("Check In")
    .waitFor({ timeout: 10_000 })
    .catch(() => undefined);
}

/** Reads the live session timer text (HH:MM:SS or MM:SS). */
export async function readTimer(page: Page): Promise<string> {
  return page
    .getByRole("timer")
    .textContent()
    .then((v) => (v ?? "").trim());
}

/** Asserts the page has no horizontally overflowing elements. */
export async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth,
  );
  const client = await page.evaluate(
    () => document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(client + 1);
}

/** Parses "HH:MM:SS" or "MM:SS" into seconds. */
export function parseTime(text: string): number {
  const parts = text.split(":").map(Number);
  return parts.reduce((acc, v) => acc * 60 + v, 0);
}

/**
 * Opens the Add Attachment camera from the task screen.
 */
export async function openAttachments(page: Page) {
  await page
    .getByRole("button", { name: "Add More" })
    .click();
  await expect(page.getByText("Add Attachment")).toBeVisible();
  await page.waitForTimeout(1200); // camera warm-up
}
