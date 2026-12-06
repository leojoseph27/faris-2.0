import {
  test,
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";
// Standalone API sessions (the library @playwright/test is built on).
import { request as apiRequest } from "playwright";
import { existsSync, readdirSync } from "fs";
import { join } from "path";
import { gotoStaff, staffCheckIn, staffSignOut, seedTicketForTester } from "./helpers";
import { E2E_ADMIN, E2E_BASE_URL, E2E_DEPARTMENT_ID, E2E_SUPERADMIN } from "./accounts";
import { readySuperadmin, seedSuperadmin, sql } from "./db";

/**
 * Superadmin → Stop Task (POST /api/admin/tasks/[id]/stop) and what the
 * staff member's device does about it.
 *
 * The rules, all enforced by the BACKEND:
 *   - Only the Superadmin can stop a task, and only one that is genuinely
 *     running. Anything else is refused (401 / 403 / 409 / 404).
 *   - The stop is persisted: status completed, end time = now, recorded
 *     as ended by the Superadmin. Nothing recorded under the task is
 *     touched, and the stop is written to the audit log.
 *   - The stop can never be overwritten: the device's own End, a further
 *     upload or a heartbeat all leave the stored end exactly as it is, and
 *     no further media is saved under the task.
 *   - The staff screen follows: it shows that an administrator ended the
 *     task and offers no way to keep recording under it.
 *
 * The app's real DB logic runs; nothing at the API layer is mocked.
 */

type Account = { email: string; password: string };
type Json = Record<string, any>;
/** One session per role: no cookies are ever shared between them. */
type Sessions = { staff: APIRequestContext; superadmin: APIRequestContext; anon: APIRequestContext };

/** A valid 1x1 PNG — the smallest body the media route will store. */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
/** Any non-empty body; audio is stored exactly as sent. */
const AUDIO_BYTES = Buffer.alloc(4096, 1);
/** Media directory of the test server (MEDIA_DIR is unset under e2e). */
const UPLOAD_DIR = join(process.cwd(), "public", "uploads");

const ENDED_ERROR = "Task is no longer active.";
const ALREADY_ENDED = "This task has already ended.";
const ENDED_MESSAGE = "This task was ended by an administrator.";
const TESTER = { id: 999, name: "E2E Tester" };

async function postJson(ctx: APIRequestContext, path: string, data: unknown) {
  const res = await ctx.post(`${E2E_BASE_URL}${path}`, { data });
  return { status: res.status(), body: (await res.json().catch(() => ({}))) as Json };
}

/** Uploads a raw body the way the staff app does (streaming media routes). */
async function postRaw(ctx: APIRequestContext, path: string, body: Buffer, contentType: string) {
  const res = await ctx.post(`${E2E_BASE_URL}${path}`, {
    data: body,
    headers: { "Content-Type": contentType },
  });
  return { status: res.status(), body: (await res.json().catch(() => ({}))) as Json };
}

/** A fresh, signed-out API session. */
const newSession = () => apiRequest.newContext({ baseURL: E2E_BASE_URL });

/** A signed-in management session. */
async function login(account: Account): Promise<APIRequestContext> {
  const ctx = await newSession();
  const res = await ctx.post("/api/admin/auth/login", { data: account });
  expect(res.status(), "management login").toBe(200);
  return ctx;
}

/** The sessions an API-level test needs, signed in and closed together. */
async function withSessions(run: (s: Sessions) => Promise<void>): Promise<void> {
  const staff = await newSession();
  // Uploads and reports belong to the OWNER (Part 16): this context must
  // hold the tester's staff session (token row + check-in), or every
  // media write is a 401.
  const signedIn = await staffCheckIn({ request: staff });
  expect(signedIn.ok, "staff check-in").toBe(true);
  const s: Sessions = {
    staff,
    superadmin: await login(E2E_SUPERADMIN),
    anon: await newSession(),
  };
  try {
    await run(s);
  } finally {
    await Promise.all(Object.values(s).map((c) => c.dispose()));
  }
}

/** Signed in as the Superadmin only (for the tests that drive the staff screen). */
async function stopAsSuperadmin(id: number): Promise<Json> {
  const ctx = await login(E2E_SUPERADMIN);
  try {
    const res = await stop(ctx, id);
    expect(res.status).toBe(200);
    return res.body.task;
  } finally {
    await ctx.dispose();
  }
}

const stop = (ctx: APIRequestContext, id: number | string) =>
  postJson(ctx, `/api/admin/tasks/${id}/stop`, {});

/** A running task for the seeded tester, started `secondsAgo`. */
function seedActiveTask(taskNumber: string, secondsAgo = 90): number {
  return Number(
    sql(
      `INSERT INTO tasks (labor_id, status, start_location, start_time, task_number, department_id)
       VALUES (${TESTER.id}, 'active', '{"lat":29.3759,"lng":47.9774}'::jsonb,
               now() - interval '${secondsAgo} seconds', '${taskNumber}', ${E2E_DEPARTMENT_ID})
       RETURNING id`,
    ),
  );
}

/** A task the staff member ended an hour ago. */
function seedCompletedTask(taskNumber: string): number {
  return Number(
    sql(
      `INSERT INTO tasks (labor_id, status, start_location, start_time, end_time, end_location, task_number, department_id)
       VALUES (${TESTER.id}, 'completed', '{"lat":29.3759,"lng":47.9774}'::jsonb, now() - interval '2 hours',
               now() - interval '1 hour', '{"lat":29.4,"lng":47.98}'::jsonb, '${taskNumber}', ${E2E_DEPARTMENT_ID})
       RETURNING id`,
    ),
  );
}

/** The task row as the database stores it. */
function taskRow(id: number) {
  const [status, ended, endedBy, endLocation, endMs, durationSec, taskNumber, staffId] = sql(
    `SELECT status,
            end_time IS NOT NULL,
            coalesce(ended_by_admin_id::text, ''),
            end_location IS NULL,
            coalesce((extract(epoch FROM end_time) * 1000)::bigint::text, ''),
            coalesce(extract(epoch FROM (end_time - start_time))::int::text, ''),
            coalesce(task_number, ''),
            labor_id
     FROM tasks WHERE id = ${id}`,
  ).split("|");
  return {
    status,
    ended: ended === "t",
    endedBy,
    endLocationIsNull: endLocation === "t",
    endMs: Number(endMs),
    durationSec: Number(durationSec),
    taskNumber,
    staffId: Number(staffId),
  };
}

/**
 * The task media state: its photo/video and recording rows, plus every
 * stored file. The uploads directory is shared by every run and keeps
 * older files whose task ids recur, so the listing is compared as a whole
 * between two moments rather than counted per task.
 */
function taskMedia(id: number) {
  const [attachments, audio] = sql(
    `SELECT (SELECT count(*) FROM attachments WHERE task_id = ${id}),
            (SELECT count(*) FROM audio_logs WHERE task_id = ${id})`,
  ).split("|");
  return {
    attachments: Number(attachments),
    audio: Number(audio),
    files: existsSync(UPLOAD_DIR) ? readdirSync(UPLOAD_DIR).sort() : [],
  };
}

/** The stopped task as the reports API returns it. */
async function reportOf(ctx: APIRequestContext, id: number): Promise<Json> {
  const res = await ctx.get(`${E2E_BASE_URL}/api/admin/tasks`);
  expect(res.status()).toBe(200);
  const report = ((await res.json()).reports as Json[]).find((r) => r.id === `task-${id}`);
  expect(report, `task-${id} is in the reports`).toBeTruthy();
  return report as Json;
}

/**
 * Signs the staff app in as the tester (the identity survives a reload)
 * and reloads until `shown` is on screen. A cold dev server pushes a
 * refresh to the browser while it compiles the first load of a page,
 * which can leave that load on its spinner; a later reload is served
 * normally.
 */
async function restoreSession(page: Page, shown: Locator) {
  // The screen follows the httpOnly session cookie now: check the tester
  // in through the real API (token written straight into the test DB),
  // then reload until the wanted screen is on it.
  await page.waitForLoadState("networkidle");
  const signed = await staffCheckIn(page);
  expect(signed.ok, "staff check-in").toBe(true);
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.reload();
    if (await shown.waitFor({ timeout: 20_000 }).then(() => true).catch(() => false)) return;
  }
  await expect(shown).toBeVisible();
}

/** The staff app, signed in as the tester and showing the seeded running task. */
async function openTaskScreen(page: Page) {
  await gotoStaff(page);
  await restoreSession(page, page.getByRole("button", { name: /^End$/ }));
}

/** A staff member has at most one running task: close whatever is still open for the tester. */
const closeOpenTasks = () =>
  sql(
    `UPDATE tasks SET status = 'completed', end_time = now()
     WHERE labor_id = ${TESTER.id} AND status = 'active'`,
  );

/**
 * The staff screen restores a member's most recently STARTED task. A task
 * seeded by a test is started in the past (so it has a duration), so
 * every task the tester already has is closed and moved a day back:
 * the seeded task is then the latest one, whatever earlier specs left.
 */
const makeTesterIdle = () =>
  sql(
    `UPDATE tasks
     SET status = 'completed',
         end_time = COALESCE(end_time, now()) - interval '1 day',
         start_time = start_time - interval '1 day'
     WHERE labor_id = ${TESTER.id}`,
  );

test.describe("Superadmin Stop Task", () => {
  // API-level checks do not depend on the viewport — run them once.
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "runs once, on the mobile project");
    makeTesterIdle();
  });
  test.describe.configure({ mode: "serial" });

  test.beforeAll(() => readySuperadmin());
  test.afterAll(() => seedSuperadmin());

  // Never leave one behind either.
  test.afterEach(() => closeOpenTasks());

  test("stops a running task and keeps everything recorded under it", async () => {
    const id = seedActiveTask("TS-KEEP");
    const empty = taskMedia(id);
    expect(empty).toMatchObject({ attachments: 0, audio: 0 });
    await withSessions(async ({ staff, superadmin }) => {
      // Recorded by the staff member BEFORE the stop: one photo, one clip.
      const photo = await postRaw(
        staff,
        `/api/attachments?taskId=${id}&kind=photo`,
        PNG_1X1,
        "image/png",
      );
      expect(photo.status).toBe(200);
      const audio = await postRaw(
        staff,
        `/api/audio?taskId=${id}&duration=5`,
        AUDIO_BYTES,
        "audio/webm",
      );
      expect(audio.status).toBe(200);
      const before = taskMedia(id);
      expect(before).toMatchObject({ attachments: 1, audio: 1 });
      expect(before.files.length - empty.files.length).toBe(2);
      const superId = Number(
        sql(`SELECT id FROM users WHERE email = '${E2E_SUPERADMIN.email}'`),
      );

      const res = await stop(superadmin, id);
      expect(res.status).toBe(200);
      const task = res.body.task;
      expect(res.body.ok).toBe(true);
      expect(task).toMatchObject({
        id,
        status: "completed",
        taskNumber: "TS-KEEP",
        staffId: TESTER.id,
        staffName: TESTER.name,
        endedByAdmin: true,
      });
      expect(task.endedAt).toEqual(expect.any(String));
      // Started 90 s before the stop: the final duration is the real one.
      expect(task.durationSec).toBeGreaterThanOrEqual(88);
      expect(task.durationSec).toBeLessThan(150);

      // Persisted: completed now, by the Superadmin, with no invented end location.
      const row = taskRow(id);
      expect(row).toMatchObject({
        status: "completed",
        ended: true,
        endedBy: String(superId),
        endLocationIsNull: true,
        taskNumber: "TS-KEEP",
        staffId: TESTER.id,
      });
      expect(Math.abs(row.endMs - Date.parse(task.endedAt))).toBeLessThan(1000);
      expect(row.durationSec).toBe(task.durationSec);

      // The report shows the stopped task exactly as it is, everything still attached.
      const report = await reportOf(superadmin, id);
      expect(report).toMatchObject({
        staffId: TESTER.id,
        staffName: TESTER.name,
        taskNumber: "TS-KEEP",
        departmentId: E2E_DEPARTMENT_ID,
        status: "completed",
        endedByAdmin: true,
        endedAt: task.endedAt,
        durationSec: task.durationSec,
        endLocation: null,
        startLocation: { lat: 29.3759, lng: 47.9774 },
      });
      expect(report.media).toHaveLength(1);
      expect(report.audio).toHaveLength(1);
      expect(report.audio[0].durationSec).toBe(5);
      expect(taskMedia(id)).toEqual(before);

      // Audited: who stopped which task, when, for how long — and no secrets.
      const audit = sql(
        `SELECT actor_role, target_type, target_label, details::text
         FROM audit_logs WHERE action = 'task.stop' AND target_id = ${id}`,
      );
      expect(audit).toContain(`superadmin|task|#TS-KEEP|`);
      expect(audit).toContain(`"staffName": "E2E Tester"`);
      expect(audit).toContain(`"taskNumber": "TS-KEEP"`);
      expect(audit).toContain(`"durationSec": ${task.durationSec}`);
      expect(audit.toLowerCase()).not.toMatch(/pass|hash|token|secret|cookie|authorization/);
    });
  });

  test("a task that already ended is refused and left exactly as it is", async () => {
    await withSessions(async ({ superadmin }) => {
      // Stopped once…
      const id = seedActiveTask("TS-TWICE");
      const first = await stop(superadmin, id);
      expect(first.status).toBe(200);
      const ended = taskRow(id).endMs;

      // …asking again changes nothing and says why.
      const again = await stop(superadmin, id);
      expect(again.status).toBe(409);
      expect(again.body.ok).toBe(false);
      expect(again.body.error).toBe(ALREADY_ENDED);
      expect(again.body.task).toMatchObject({
        id,
        status: "completed",
        endedByAdmin: true,
        endedAt: first.body.task.endedAt,
        durationSec: first.body.task.durationSec,
      });
      expect(taskRow(id).endMs).toBe(ended);

      // A task the staff member ended is not stopped either.
      const done = seedCompletedTask("TS-DONE");
      const staffEnded = await stop(superadmin, done);
      expect(staffEnded.status).toBe(409);
      expect(staffEnded.body.error).toBe(ALREADY_ENDED);
      expect(staffEnded.body.task).toMatchObject({
        id: done,
        status: "completed",
        endedByAdmin: false,
      });
      expect(taskRow(done)).toMatchObject({ endedBy: "", endLocationIsNull: false });

      // No such task / malformed id / not a JSON request (a cross-site form).
      const missing = await stop(superadmin, 999999999);
      expect(missing.status).toBe(404);
      const malformed = await stop(superadmin, "abc");
      expect(malformed.status).toBe(400);
      const form = await superadmin.post(`${E2E_BASE_URL}/api/admin/tasks/${id}/stop`, {
        data: `taskId=${id}`,
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      });
      expect(form.status()).toBe(400);
      expect(taskRow(id).endMs).toBe(ended);
    });
  });

  test("only the Superadmin can stop a task", async () => {
    const id = seedActiveTask("TS-ROLE");
    await withSessions(async ({ anon }) => {
      // No management session at all.
      const noSession = await stop(anon, id);
      expect(noSession.status).toBe(401);

      // A Department Admin — even of the task's own department — cannot.
      const admin = await login(E2E_ADMIN);
      try {
        const asAdmin = await stop(admin, id);
        expect(asAdmin.status).toBe(403);
        expect(asAdmin.body.error).toBe("Superadmin access is required.");
      } finally {
        await admin.dispose();
      }

      // The task is untouched by both attempts.
      expect(taskRow(id)).toMatchObject({ status: "active", ended: false, endedBy: "" });
    });
  });

  test("the staff member's own End cannot overwrite the stop", async ({ page }) => {
    const id = seedActiveTask("TS-OWNEND");
    // The device must not hear of the stop before its End tap: every
    // heartbeat is answered as if the task were still running.
    await page.route("**/heartbeat*", (route) =>
      route.fulfill({ status: 200, json: { ok: true } }),
    );
    await openTaskScreen(page);

    const stopped = await stopAsSuperadmin(id);
    const rowAfterStop = taskRow(id);

    // Still on the task screen, the staff member taps End (location is
    // granted in the test browser, so the end request goes out at once).
    await page.getByRole("button", { name: /^End$/ }).click();
    await page.getByRole("button", { name: "Yes, End Task" }).click();
    await expect(page.getByText(ENDED_MESSAGE)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Completed")).toBeVisible();

    // The Superadmin's end stands: same end time, same duration, no end
    // location written by the device, still recorded as stopped.
    const row = taskRow(id);
    expect(row.endMs).toBe(rowAfterStop.endMs);
    expect(Math.abs(row.endMs - Date.parse(stopped.endedAt))).toBeLessThan(1000);
    expect(row.durationSec).toBe(stopped.durationSec);
    expect(row.endLocationIsNull).toBe(true);
    expect(row.endedBy).toBe(rowAfterStop.endedBy);
    expect(row.status).toBe("completed");

    // And nothing can be recorded under the task from here on.
    await expect(page.getByRole("button", { name: /^End$/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Record/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add More" })).toHaveCount(0);

    // A reload shows the same truth.
    await page.reload();
    await expect(page.getByText(ENDED_MESSAGE)).toBeVisible({ timeout: 15_000 });
    expect(taskRow(id).endMs).toBe(rowAfterStop.endMs);
  });

  test("nothing further can be saved under a stopped task", async () => {
    const id = seedActiveTask("TS-AFTER");
    const empty = taskMedia(id);
    await withSessions(async ({ staff, superadmin }) => {
      // One photo made it in before the stop.
      const photo = await postRaw(
        staff,
        `/api/attachments?taskId=${id}&kind=photo`,
        PNG_1X1,
        "image/png",
      );
      expect(photo.status).toBe(200);
      expect((await stop(superadmin, id)).status).toBe(200);
      const before = taskMedia(id);
      expect(before).toMatchObject({ attachments: 1, audio: 0 });
      expect(before.files.length - empty.files.length).toBe(1);

      // Photos, videos and recordings are refused — both upload modes.
      const latePhoto = await postRaw(
        staff,
        `/api/attachments?taskId=${id}&kind=photo`,
        PNG_1X1,
        "image/png",
      );
      expect(latePhoto).toMatchObject({
        status: 409,
        body: { ok: false, error: ENDED_ERROR, code: "task_ended" },
      });
      const lateVideo = await postRaw(
        staff,
        `/api/attachments?taskId=${id}&kind=video&duration=3`,
        AUDIO_BYTES,
        "video/webm",
      );
      expect(lateVideo.status).toBe(409);
      const lateAudio = await postRaw(
        staff,
        `/api/audio?taskId=${id}&duration=4`,
        AUDIO_BYTES,
        "audio/webm",
      );
      expect(lateAudio).toMatchObject({
        status: 409,
        body: { ok: false, error: ENDED_ERROR, code: "task_ended" },
      });
      const multipart = await staff.post(`${E2E_BASE_URL}/api/attachments`, {
        multipart: {
          taskId: String(id),
          kind: "photo",
          file: { name: "late.png", mimeType: "image/png", buffer: PNG_1X1 },
        },
      });
      expect(multipart.status()).toBe(409);

      // The device's heartbeat is told the task is over.
      const beat = await staff.post(`${E2E_BASE_URL}/api/tasks/${id}/heartbeat`);
      expect(beat.status()).toBe(409);
      expect((await beat.json()).error).toBe(ENDED_ERROR);

      // Refused means refused: no row, no file, no half-written leftover.
      expect(taskMedia(id)).toEqual(before);

      // What was recorded before the stop is still in the report.
      const report = await reportOf(superadmin, id);
      expect(report).toMatchObject({ status: "completed", endedByAdmin: true });
      expect(report.media).toHaveLength(1);
    });
  });

  test("the staff screen follows the stop on its next heartbeat", async ({ page }) => {
    const id = seedActiveTask("TS-BEAT");
    await openTaskScreen(page);
    await expect(page.getByRole("button", { name: /Record/ })).toBeVisible();

    const stopped = await stopAsSuperadmin(id);

    // The device learns of the end from its 30 s connectivity heartbeat.
    await expect(page.getByText(ENDED_MESSAGE)).toBeVisible({ timeout: 45_000 });
    await expect(page.getByText("Completed")).toBeVisible();
    await expect(page.getByRole("button", { name: /^End$/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Record/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add More" })).toHaveCount(0);

    // The screen shows the task's real end, and wrote nothing itself.
    const row = taskRow(id);
    expect(Math.abs(row.endMs - Date.parse(stopped.endedAt))).toBeLessThan(1000);
    expect(row.endLocationIsNull).toBe(true);
  });

  test("a stop found after its completed screen passed is said on the home screen", async ({
    page,
  }) => {
    // Stopped by the Superadmin five minutes ago: the completed view's
    // 3-minute window is over, so the member is signed out — but told why.
    const id = Number(
      sql(
        `INSERT INTO tasks (labor_id, status, start_location, start_time, end_time, task_number, department_id, ended_by_admin_id)
         VALUES (${TESTER.id}, 'completed', '{"lat":29.3759,"lng":47.9774}'::jsonb, now() - interval '20 minutes',
                 now() - interval '5 minutes', 'TS-LATE', ${E2E_DEPARTMENT_ID},
                 (SELECT id FROM users WHERE email = '${E2E_SUPERADMIN.email}'))
         RETURNING id`,
      ),
    );
    await gotoStaff(page);
    await restoreSession(page, page.getByTestId("task-list"));
    // (Next's own route announcer is also an alert — match the message.)
    const notice = page.getByRole("alert").filter({ hasText: ENDED_MESSAGE });
    await expect(notice).toHaveCount(1);

    // The message is a one-time notice: the next sign-in (the member is
    // back on their tickets; signing out lands on Check In) clears it.
    await staffSignOut(page);
    await page.goto("/staff");
    await expect(notice).toHaveCount(0);
    expect(taskRow(id).status).toBe("completed");
  });
});
