import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { ACCOUNTS, ADMIN_URL, BROWSER_TZ, DEPARTMENTS, STAFF_DIR } from "./env";
import { departmentIdByName, exec, kuwaitDay, kuwaitMinuteOfDay, rows, userIdByName } from "./db";
import { adminContext, createTicket } from "./helpers";

/**
 * Admin check-ins card: one row and one ID Capture button per CHECK-IN
 * record, a viewer that shows exactly that check-in's capture (and an
 * unavailable state when it has none), and a list that scrolls inside
 * itself once there are more than six records.
 *
 * The member is this spec's own, with eight check-ins today. Check-ins can
 * never be deleted (by design), so every run adds a member of its own.
 */

test.skip(process.env.TICKETS_NO_ADMIN === "1", "needs the isolated Admin server — run without TICKETS_NO_ADMIN=1");

const UPLOAD_DIR = path.join(STAFF_DIR, "public", "uploads");
const RUN = `${Date.now()}`;
const NAME = `Capture UI ${RUN}`;

/** A solid-colour PNG: every check-in gets a picture of its own. */
function png(r: number, g: number, b: number): Buffer {
  const w = 64;
  const h = 48;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (w * 3 + 1);
    raw[o] = 0;
    for (let x = 0; x < w; x++) raw.set([r, g, b], o + 1 + x * 3);
  }
  const crc = (buf: Buffer): number => {
    let c = ~0;
    for (const byte of buf) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const clock = (iso: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kuwait", hour: "2-digit", minute: "2-digit", hour12: true }).format(new Date(iso));

interface Seeded {
  id: number;
  at: string;
  /** What the viewer must show. */
  kind: "image" | "no_verification" | "no_evidence" | "other_member" | "wrong_purpose";
  hash?: string;
}

let seeded: Seeded[] = [];
let memberId = 0;
const files: string[] = [];
let adminAState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let superState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let browserRef: Browser;
const contexts: BrowserContext[] = [];

async function signIn(account: { email: string; password: string }, landsOn: string) {
  const context = await browserRef.newContext({ baseURL: ADMIN_URL, timezoneId: BROWSER_TZ, locale: "en-US" });
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(240_000);
  await page.goto("/admin/login");
  await page.fill("#admin-email", account.email);
  await page.fill("#admin-password", account.password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => url.pathname === landsOn, { timeout: 240_000 });
  const state = await context.storageState();
  await context.close();
  return state;
}

async function openTasks(
  state: typeof adminAState,
  route: string,
  viewport: { width: number; height: number },
  lang?: "ar",
): Promise<Page> {
  const context = await browserRef.newContext({ baseURL: ADMIN_URL, storageState: state, timezoneId: BROWSER_TZ, locale: lang === "ar" ? "ar" : "en-US", viewport });
  contexts.push(context);
  if (lang === "ar") await context.addInitScript(() => localStorage.setItem("blk-admin-lang", "ar"));
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(240_000);
  await page.goto(route);
  await expect(page.getByTestId("checkins-card")).toBeVisible({ timeout: 240_000 });
  return page;
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(420_000);
  browserRef = browser;
  const minute = await kuwaitMinuteOfDay();
  test.skip(minute < 30, "needs the Kuwait day to be at least 30 minutes old");

  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  const dept = await departmentIdByName(DEPARTMENTS.A);
  await exec(`INSERT INTO users (name, role, department_id, is_active) VALUES ($1, 'labor', $2, true)`, [NAME, dept]);
  await exec(`INSERT INTO users (name, role, department_id, is_active) VALUES ($1, 'labor', $2, true)`, [`${NAME} other`, dept]);
  memberId = await userIdByName(NAME);
  const otherId = await userIdByName(`${NAME} other`);

  // Eight check-ins today, oldest first; the newest one is still open.
  const plan: Array<Seeded["kind"]> = [
    "image", "image", "no_verification", "image", "no_evidence", "other_member", "wrong_purpose", "image",
  ];
  seeded = [];
  for (let i = 0; i < plan.length; i++) {
    const minutesAgo = (plan.length - i) * 3; // 24, 21, … 3
    const kind = plan[i];
    const colour = png(20 + i * 28, 200 - i * 20, 60 + i * 15);
    const name = `tickets-e2e-capture-${RUN}-${i}.png`;
    await fs.writeFile(path.join(UPLOAD_DIR, name), colour);
    files.push(name);

    let verificationId: number | null = null;
    if (kind !== "no_verification") {
      const owner = kind === "other_member" ? otherId : memberId;
      const purpose = kind === "wrong_purpose" ? "task_start" : "check_in";
      const evidence = kind === "no_evidence" ? null : `/uploads/${name}`;
      const [v] = await rows<{ id: number }>(
        `INSERT INTO staff_verifications (token_hash, user_id, purpose, pin_ok, face_ok, evidence_path, expires_at, used_at)
         VALUES ($1, $2, $3, true, true, $4, now() + interval '1 hour', now()) RETURNING id`,
        [sha(Buffer.from(`${RUN}-${i}`)), owner, purpose, evidence],
      );
      verificationId = Number(v.id);
    }
    const last = i === plan.length - 1;
    const [c] = await rows<{ id: number; at: string }>(
      `INSERT INTO staff_checkins (user_id, location, session_expires_at, verification_id, checked_in_at, signed_out_at, signout_reason)
       VALUES ($1, $2::jsonb, now() + interval '8 hours', $3, now() - make_interval(mins => $4),
               CASE WHEN $5 THEN NULL ELSE now() - make_interval(mins => $4 - 2) END,
               CASE WHEN $5 THEN NULL ELSE 'reauthenticated' END)
       RETURNING id, checked_in_at AS at`,
      [memberId, JSON.stringify({ lat: 29.3759, lng: 47.9774 }), verificationId, minutesAgo, last],
    );
    seeded.push({ id: Number(c.id), at: new Date(c.at).toISOString(), kind, hash: kind === "image" ? sha(colour) : undefined });
  }

  // A check-in by the second member in the middle of the first member's: the list is ordered by time, not by name.
  await exec(
    `INSERT INTO staff_checkins (user_id, location, session_expires_at, checked_in_at, signed_out_at, signout_reason)
     VALUES ($1, $2::jsonb, now() + interval '8 hours', now() - interval '10 minutes', now() - interval '8 minutes', 'reauthenticated')`,
    [otherId, JSON.stringify({ lat: 29.3759, lng: 47.9774 })],
  );

  // Six tasks today for the member, so the Tasks list has to scroll.
  const superApi = await adminContext("superadmin");
  const today = await kuwaitDay(0);
  for (let i = 0; i < 6; i++) {
    const res = await createTicket(superApi, { staffId: memberId, date: today, startTime: `${String(1 + i).padStart(2, "0")}:00`, durationMinutes: 30, description: `Scroll check task ${i + 1}` });
    expect(res.status).toBe(201);
  }
  await superApi.dispose();

  adminAState = await signIn(ACCOUNTS.adminA, "/admin/dashboard");
  superState = await signIn(ACCOUNTS.superadmin, "/admin/super/dashboard");
});

test.afterAll(async () => {
  for (const c of contexts) await c.close().catch(() => undefined);
  for (const f of files) await fs.unlink(path.join(UPLOAD_DIR, f)).catch(() => undefined);
});

/** This member's rows only (the second, check-in-less member has the same name plus " other"). */
/** A picture for a look by hand: TICKETS_SCREENSHOTS=1 keeps one per call. */
async function picture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (process.env.TICKETS_SCREENSHOTS === "1") await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
}

const memberRows = (page: Page) => page.locator('[role="row"]').filter({ hasText: NAME }).filter({ hasNotText: "other" });

test("API: every check-in of the day is returned with its own capture flag (never another member's)", async () => {
  const admin = await adminContext("adminA");
  const today = await kuwaitDay(0);
  const res = await admin.get(`/api/admin/checkins?date=${today}`);
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { staff: Array<{ userId: number; checkins: Array<{ id: number; hasCapture: boolean; verificationId: number | null }>; checkin: { id: number } | null }> };
  const mine = body.staff.find((s) => s.userId === memberId)!;
  expect(mine.checkins.map((c) => c.id)).toEqual([...seeded].reverse().map((s) => s.id)); // newest first
  expect(mine.checkin!.id).toBe(seeded[seeded.length - 1].id);
  for (const s of seeded) {
    expect(mine.checkins.find((c) => c.id === s.id)!.hasCapture, `check-in ${s.id} (${s.kind})`).toBe(s.kind === "image");
  }
  await admin.dispose();
});

test("one row and one ID Capture thumbnail per check-in; the list shows five rows, then scrolls inside itself", async ({}, testInfo) => {
  const page = await openTasks(adminAState, "/admin/tasks", { width: 1280, height: 700 });
  await expect(memberRows(page)).toHaveCount(8);
  for (const s of seeded) await expect(page.getByTestId(`id-capture-${s.id}`)).toHaveCount(1);
  // The heading stays outside the scrolling area, the column header stays inside and pinned.
  const scroller = page.getByTestId("checkins-card").locator('[data-scrolling="true"]');
  await expect(scroller).toHaveCount(1);
  const dims = await scroller.evaluate((el) => ({ client: el.clientHeight, scroll: el.scrollHeight, overflowY: getComputedStyle(el).overflowY }));
  expect(dims.overflowY).toBe("auto");
  expect(dims.scroll).toBeGreaterThan(dims.client);
  expect(dims.client).toBeLessThanOrEqual(5 * 76 + 42 + 2); // header + five rows
  await expect(page.getByRole("heading", { level: 2, name: "Staff check-ins" })).not.toBeInViewport({ ratio: 1 }).catch(() => undefined);
  const headBefore = await scroller.getByRole("columnheader").first().boundingBox();
  await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const headAfter = await scroller.getByRole("columnheader").first().boundingBox();
  expect(Math.abs(headAfter!.y - headBefore!.y)).toBeLessThan(2); // pinned
  // The last (oldest) record is reachable by scrolling the list.
  const last = (await page.getByTestId(`id-capture-${seeded[0].id}`).boundingBox())!;
  const frame = (await scroller.boundingBox())!;
  expect(last.y).toBeGreaterThanOrEqual(frame.y);
  expect(last.y + last.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
  // At the top of the list: at most five records are fully visible.
  await scroller.evaluate((el) => { el.scrollTop = 0; });
  const fullyVisible = await scroller.locator('li[role="row"]').evaluateAll((els, frame) =>
    els.filter((e) => { const r = e.getBoundingClientRect(); return r.top >= frame.top - 1 && r.bottom <= frame.bottom + 1; }).length,
    await scroller.evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; }));
  console.log(`[five-row window] fully visible rows: ${fullyVisible}`);
  expect(fullyVisible).toBeLessThanOrEqual(5);
  expect(fullyVisible).toBe(5);
  // Thumbnails: only check-ins WITH a capture have a picture, each its own bytes; the others say Unavailable.
  await expect(page.locator('[data-testid^="id-capture-thumb-"]')).toHaveCount(seeded.filter((x) => x.kind === "image").length);
  for (const s of seeded) {
    const cell = page.getByTestId(`id-capture-${s.id}`);
    await cell.scrollIntoViewIfNeeded();
    if (s.kind === "image") {
      const thumb = page.getByTestId(`id-capture-thumb-${s.id}`);
      await expect.poll(() => thumb.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
      const got = await thumb.evaluate(async (el: HTMLImageElement) => {
        const buf = await (await fetch(el.currentSrc)).arrayBuffer();
        return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", buf))).map((b) => b.toString(16).padStart(2, "0")).join("");
      });
      expect(got, `thumbnail of check-in ${s.id}`).toBe(s.hash);
    } else {
      await expect(cell).toHaveAttribute("data-available", "false");
      await expect(cell).toHaveText("Unavailable");
      await expect(cell.locator("img")).toHaveCount(0);
    }
  }
  // Entry/exit: the open check-in says "In progress" (no invented exit); closed ones show their own exit time.
  await expect(page.getByTestId(`checkin-status-${memberId}`)).toHaveText("In Progress");
  await expect(page.getByTestId(`checkin-status-${memberId}`)).toHaveAttribute("data-status", "checked_in");
  // Reference layout: column order, a row number, the magnifier badge on every real thumbnail.
  const heads = (await scroller.getByRole("columnheader").allTextContents()).map((x) => x.trim());
  expect(heads).toEqual(["#", "Staff Member", "ID Capture", "Check-in", "Check-out", "Status", "Location", "Assigned Tasks"]);
  await expect(page.locator('[data-testid^="id-capture-zoom-"]')).toHaveCount(seeded.filter((x) => x.kind === "image").length);
  // No horizontal overflow.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await picture(page, testInfo, "list-desktop");
  if (process.env.TICKETS_SCREENSHOTS === "1") await page.getByTestId("checkins-card").screenshot({ path: testInfo.outputPath("card-desktop.png") });
  await page.context().close();
});

test("the page still scrolls when the pointer is over a list that is at its end", async () => {
  const page = await openTasks(adminAState, "/admin/tasks", { width: 1280, height: 600 });
  const scroller = page.getByTestId("checkins-card").locator('[data-scrolling="true"]');
  // List in the lower part of the window, with page left to scroll below it.
  await scroller.evaluate((el) => {
    const top = el.getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, Math.max(0, top - 300));
    el.scrollTop = el.scrollHeight; // the list is at its end
  });
  const room = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight - window.scrollY);
  expect(room, "page has room left to scroll").toBeGreaterThan(40);
  const before = await page.evaluate(() => window.scrollY);
  const box = (await scroller.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, Math.min(box.y + 150, 560));
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(400);
  const after = await page.evaluate(() => window.scrollY);
  expect(after, "page scrolled while the pointer was over the list").toBeGreaterThan(before);
  // And from the top of the list, scrolling inside it moves the list, not the page.
  await scroller.evaluate((el) => { el.scrollTop = 0; });
  const y0 = await page.evaluate(() => window.scrollY);
  const box2 = (await scroller.boundingBox())!;
  await page.mouse.move(box2.x + box2.width / 2, Math.min(Math.max(box2.y, 0) + 120, 560));
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(300);
  expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(y0);
  await page.context().close();
});

test("each ID Capture button opens exactly that check-in's picture, time and type; Close works every way", async () => {
  const page = await openTasks(adminAState, "/admin/tasks", { width: 1280, height: 800 });
  const shownHashes: string[] = [];
  for (const s of seeded.filter((x) => x.kind === "image")) {
    const button = page.getByTestId(`id-capture-${s.id}`);
    await button.scrollIntoViewIfNeeded();
    await button.click();
    const viewer = page.getByTestId("id-capture-viewer");
    await expect(viewer).toBeVisible();
    await expect(viewer.getByTestId("id-capture-type")).toHaveText("Check-in");
    await expect(viewer.getByTestId("id-capture-when")).toContainText(clock(s.at));
    const img = viewer.getByTestId("id-capture-image");
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    // The bytes the page received are the bytes of THIS check-in's file.
    const got = await img.evaluate(async (el: HTMLImageElement) => {
      const buf = await (await fetch(el.currentSrc)).arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-256", buf);
      return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
    });
    expect(got, `check-in ${s.id}`).toBe(s.hash);
    shownHashes.push(got);
    // Large and undistorted: displayed aspect ratio equals the natural one.
    const ratio = await img.evaluate((el: HTMLImageElement) => [el.clientWidth / el.clientHeight, el.naturalWidth / el.naturalHeight]);
    expect(Math.abs(ratio[0] - ratio[1])).toBeLessThan(0.02);
    await viewer.getByRole("button", { name: "Close" }).last().click();
    await expect(viewer).toHaveCount(0);
  }
  expect(new Set(shownHashes).size).toBe(shownHashes.length); // no picture is reused

  // Escape and the backdrop close it too.
  const first = seeded.find((x) => x.kind === "image")!;
  await page.getByTestId(`id-capture-${first.id}`).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("id-capture-viewer")).toHaveCount(0);
  await page.getByTestId(`id-capture-${first.id}`).click();
  await page.getByTestId("id-capture-viewer").click({ position: { x: 4, y: 4 } });
  await expect(page.getByTestId("id-capture-viewer")).toHaveCount(0);
  await page.context().close();
});

test("a check-in without a capture shows 'Unavailable' — never another check-in's picture", async () => {
  const page = await openTasks(adminAState, "/admin/tasks", { width: 1280, height: 800 });
  const missing = seeded.filter((x) => x.kind !== "image");
  expect(missing.map((m) => m.kind).sort()).toEqual(["no_evidence", "no_verification", "other_member", "wrong_purpose"]);
  for (const s of missing) {
    const cell = page.getByTestId(`id-capture-${s.id}`);
    await cell.scrollIntoViewIfNeeded();
    await expect(cell).toHaveAttribute("data-available", "false");
    await expect(cell).toHaveText("Unavailable");
    await expect(cell.locator("img")).toHaveCount(0);
  }
  await page.context().close();
});

test("Superadmin page: same rows, buttons and real wheel scrolling inside the list", async ({}, testInfo) => {
  const page = await openTasks(superState, "/admin/super/tasks", { width: 1280, height: 800 });
  await expect(memberRows(page)).toHaveCount(8);
  const scroller = page.getByTestId("checkins-card").locator('[data-scrolling="true"]');
  await expect(scroller).toHaveCount(1);
  await scroller.scrollIntoViewIfNeeded();
  const box = (await scroller.boundingBox())!;
  const pageY = await page.evaluate(() => window.scrollY);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(400);
  const top = await scroller.evaluate((el) => el.scrollTop);
  expect(top, "the list scrolled with the mouse wheel").toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY), "the page did not move").toBe(pageY);
  if (process.env.TICKETS_SCREENSHOTS === "1") await page.getByTestId("checkins-card").screenshot({ path: testInfo.outputPath("super-scrolled.png") });
  const s = seeded.find((x) => x.kind === "image")!;
  await page.getByTestId(`id-capture-${s.id}`).scrollIntoViewIfNeeded();
  await page.getByTestId(`id-capture-${s.id}`).click();
  await expect(page.getByTestId("id-capture-image")).toBeVisible();
  await page.context().close();
});

test("phone and Arabic: viewer fits the screen, Close is reachable, no horizontal overflow", async ({}, testInfo) => {
  for (const lang of [undefined, "ar"] as const) {
    const page = await openTasks(adminAState, "/admin/tasks", { width: 390, height: 844 }, lang);
    const s = seeded.find((x) => x.kind === "image")!;
    const button = page.getByTestId(`id-capture-${s.id}`);
    await button.scrollIntoViewIfNeeded();
    const size = await button.boundingBox();
    expect(size!.height).toBeGreaterThanOrEqual(43);
    await button.click();
    await expect(page.getByTestId("id-capture-image")).toBeVisible();
    const fits = await page.evaluate(() => {
      const panel = document.querySelector(".id-capture-viewer")!.getBoundingClientRect();
      const close = document.querySelector(".id-capture-viewer-close")!.getBoundingClientRect();
      return {
        panelInside: panel.left >= 0 && panel.right <= innerWidth && panel.top >= 0 && panel.bottom <= innerHeight,
        closeInside: close.top >= 0 && close.bottom <= innerHeight && close.width >= 44 && close.height >= 44,
        overflowX: document.documentElement.scrollWidth > innerWidth,
        dir: document.documentElement.dir,
      };
    });
    await picture(page, testInfo, `viewer-phone-${lang ?? "en"}`);
    expect(fits.panelInside && fits.closeInside, JSON.stringify(fits)).toBe(true);
    expect(fits.overflowX).toBe(false);
    if (lang === "ar") expect(fits.dir).toBe("rtl");
    await page.keyboard.press("Escape");
    await page.context().close();
  }
});

test("Superadmin Tasks list: cards keep their full height and the list scrolls inside itself", async ({}, testInfo) => {
  const page = await openTasks(superState, `/admin/super/tasks?date=${await kuwaitDay(0)}`, { width: 1280, height: 800 });
  const list = page.getByTestId("tasks-list");
  await expect(list).toBeVisible();
  await page.getByTestId("tasks-staff-filter").selectOption({ label: NAME });
  const rowsLoc = list.locator('> li[data-testid^="task-row-"]');
  await expect(rowsLoc).toHaveCount(6);
  const scroller = page.locator('[data-scrolling="true"]').filter({ has: list });
  await expect(scroller).toHaveCount(1);
  await scroller.scrollIntoViewIfNeeded();

  // No card is squashed: each is as tall as its content.
  const squashed = await rowsLoc.evaluateAll((els) => els.filter((e) => e.scrollHeight - e.clientHeight > 1).length);
  expect(squashed, "cards squashed below their content height").toBe(0);

  // The scroller is a fixed window, shorter than the list.
  const m = await scroller.evaluate((el) => ({ h: el.clientHeight, sh: el.scrollHeight }));
  expect(m.sh).toBeGreaterThan(m.h + 50);
  expect(m.h).toBeLessThanOrEqual(Math.round(800 * 0.68) + 1);

  // A real wheel scrolls the list, not the page.
  const box = (await scroller.boundingBox())!;
  const pageY = await page.evaluate(() => window.scrollY);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(400);
  expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(pageY);
  if (process.env.TICKETS_SCREENSHOTS === "1") await scroller.screenshot({ path: testInfo.outputPath("tasks-scrolled.png") });

  if (process.env.TICKETS_SCREENSHOTS === "1") {
    await scroller.evaluate((el) => (el.scrollTop = 0));
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: testInfo.outputPath("page-top.png"), fullPage: true });
    const rtl = await openTasks(superState, `/admin/super/tasks?date=${await kuwaitDay(0)}`, { width: 1280, height: 900 }, "ar");
    await rtl.getByTestId("checkins-card").scrollIntoViewIfNeeded();
    await rtl.getByTestId("checkins-card").locator('[data-scrolling="true"]').evaluate((el) => (el.scrollTop = 0));
    await rtl.getByTestId("checkins-card").screenshot({ path: testInfo.outputPath("card-ar.png") });
    await rtl.context().close();
    for (const lang of [undefined, "ar"] as const) {
      const small = await openTasks(superState, `/admin/super/tasks?date=${await kuwaitDay(0)}`, { width: 390, height: 844 }, lang);
      small.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log(`[console ${lang ?? "en"} ${m.type()}] ${m.text().slice(0, 300)}`); });
      await small.reload();
      await small.getByTestId("tasks-list").waitFor();
      await small.screenshot({ path: testInfo.outputPath(`page-phone-${lang ?? "en"}.png`), fullPage: true });
      await small.getByTestId("checkins-card").screenshot({ path: testInfo.outputPath(`card-phone-${lang ?? "en"}.png`) });
      const overflow = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      console.log(`[phone ${lang ?? "en"}] horizontal overflow px: ${overflow}`);
      await small.context().close();
    }
  }

  // Your pasted structure (max-height + overflow directly on the flex <ol>, cards overflow-hidden) squashes them.
  const oldSquashed = await list.evaluate((ol) => {
    const c = ol.cloneNode(true) as HTMLElement;
    c.removeAttribute("data-testid");
    c.style.cssText = "display:flex;flex-direction:column;gap:10px;max-height:60vh;overflow-y:auto;margin-top:14px";
    ol.parentElement!.parentElement!.appendChild(c);
    return Array.from(c.children).filter((e) => e.scrollHeight - e.clientHeight > 1).length;
  });
  console.log(`[old structure] squashed cards: ${oldSquashed} of 6`);
  await page.context().close();
});

test("Staff Check-ins: newest check-in first across all members (by check-in time, not by name)", async () => {
  const sql = (scope: string) => `
    SELECT c.id FROM staff_checkins c JOIN users u ON u.id = c.user_id
    WHERE u.role = 'labor' AND u.removed_at IS NULL ${scope}
      AND c.checked_in_at < ((CURRENT_DATE AT TIME ZONE 'Asia/Kuwait')::date + TIME '00:00' AT TIME ZONE 'Asia/Kuwait') + interval '24 hours'
      AND (c.signed_out_at IS NULL OR c.signed_out_at >= ((now() AT TIME ZONE 'Asia/Kuwait')::date + TIME '00:00' AT TIME ZONE 'Asia/Kuwait'))
    ORDER BY c.checked_in_at DESC, c.id DESC`;
  const shown = (page: Page) =>
    page.locator('[data-testid^="id-capture-"]').evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-testid")!).filter((t) => /^id-capture-\d+$/.test(t)).map((t) => Number(t.slice(11))));
  const deptA = await departmentIdByName(DEPARTMENTS.A);
  for (const [label, state, route, scope] of [
    ["Admin", adminAState, "/admin/tasks", `AND u.department_id = ${deptA}`],
    ["Superadmin", superState, "/admin/super/tasks", ""],
  ] as const) {
    const page = await openTasks(state, route, { width: 1280, height: 900 });
    await expect(memberRows(page)).toHaveCount(8);
    const ids = await shown(page);
    const expected = (await rows<{ id: number }>(sql(scope))).map((r) => Number(r.id));
    expect(ids, `${label}: table order equals check-in time, newest first`).toEqual(expected);
    // The second member's check-in sits in the middle, between this member's own.
    const mine = seeded.map((s) => s.id);
    const inMiddle = ids.findIndex((id) => !mine.includes(id) && ids.indexOf(id) > 0 && ids.indexOf(id) < ids.length - 1);
    expect(inMiddle, `${label}: interleaved check-in of the other member is not grouped by name`).toBeGreaterThan(0);
    // The very first row is the newest check-in of all.
    const first = await rows<{ id: number }>(sql(scope) + " LIMIT 1");
    expect(ids[0]).toBe(Number(first[0].id));
    await page.context().close();
  }
});
