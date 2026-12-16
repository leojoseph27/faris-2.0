import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, CDPSession, Page } from "@playwright/test";
import { deflateSync, crc32 } from "node:zlib";
import { BROWSER_TZ, STAFF, STAFF_URL } from "./env";
import { kuwaitToday, userIdByName } from "./db";
import { adminContext, createTicket, endTask, staffClient, startTicket, type StaffClient } from "./helpers";
import { CHECKLIST, emptyForm, type InspectionForm } from "../lib/inspectionForm";

/**
 * Staff mobile: Back from a task opened by a notification, Back from the
 * inspection form / report, and the Back button's place below the iPhone
 * notch. A real mobile-sized Chromium on the real Staff app, synthetic data
 * in the isolated database.
 *
 * A notification tap reaches the app in one of two ways (public/sw.js):
 *   - no window open: openWindow("/staff?ticket=<id>")  -> a cold load
 *   - a window open:  the page is told "faris-open-task" -> no reload
 */

const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const INSET_TOP = 59; // Dynamic Island iPhone
let browserRef: Browser;
const ctxs: BrowserContext[] = [];
let slot = 200;
let staff: StaffClient;
let staffName = STAFF.a1;
let scheduled = 0; // a task that was only assigned
let submitted = 0; // completed task with a submitted report
let draft = 0; // completed task with a saved draft
let completedPlain = 0; // completed task, no form yet

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}
function signaturePng(): string {
  const w = 120, h = 40, stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    if (y >= 18 && y < 22) for (let x = 10; x < w - 10; x++) {
      const i = y * (stride + 1) + 1 + x * 4;
      raw[i] = 20; raw[i + 1] = 40; raw[i + 2] = 75; raw[i + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const file = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${file.toString("base64")}`;
}

function makeForm(o: { contract: string; client: string; location: string; technician: string; notOk?: Record<string, string>; notes?: string; action?: string }): InspectionForm {
  const f = emptyForm();
  f.contractNo = o.contract;
  f.client = o.client;
  f.location = o.location;
  f.requestReceivedAt = "2026-12-14T09:30";
  f.warranty = "yes";
  f.via = "email";
  f.technician = o.technician;
  for (const it of CHECKLIST) f.items[String(it.no)] = { status: "ok", findings: "" };
  for (const [no, text] of Object.entries(o.notOk ?? {})) f.items[no] = { status: "not_ok", findings: text };
  f.actionRequired = o.action ?? "";
  f.actionStatus = o.action ? "open" : null;
  f.notes = o.notes ?? "";
  return f;
}


test.beforeAll(async ({ browser }) => {
  test.skip(process.env.TICKETS_NO_ADMIN === "1", "Admin server not started");
  browserRef = browser;
  const admin = await adminContext("adminA");
  staff = await staffClient(staffName);
  const staffId = await userIdByName(staffName);
  const today = await kuwaitToday();
  async function create(): Promise<number> {
    slot += 1;
    const hh = String(Math.floor(slot / 2) % 24).padStart(2, "0");
    const t = await createTicket(admin, { staffId, date: today, startTime: `${hh}:${slot % 2 ? "00" : "30"}`, endTime: `${hh}:${slot % 2 ? "20" : "50"}`, description: `Mobile back task ${slot}` });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    return Number(t.body.ticket!.id);
  }
  async function complete(ticketId: number) {
    const s = await startTicket(staff, ticketId);
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    expect((await endTask(staff, Number(s.body.task!.id))).status).toBe(200);
  }
  submitted = await create();
  await complete(submitted);
  const r = await staff.ctx.post(`/api/staff/tickets/${submitted}/inspection`, { data: { form: makeForm({ contract: "MB-1001", client: "Mobile Client", location: "Hawally", technician: staffName }), customerSignature: signaturePng(), technicianSignature: signaturePng() } });
  expect(r.status(), await r.text()).toBe(201);
  draft = await create();
  await complete(draft);
  const put = await staff.ctx.put(`/api/staff/tickets/${draft}/inspection`, { data: { form: { ...emptyForm(), contractNo: "MB-DRAFT" } } });
  expect(put.status(), await put.text()).toBe(200);
  completedPlain = await create();
  await complete(completedPlain);
  scheduled = await create();
});
test.afterAll(async () => {
  for (const c of ctxs) await c.close().catch(() => undefined);
});

async function phone(opts: { insetTop?: number; viewport?: { width: number; height: number }; mobile?: boolean } = {}): Promise<{ page: Page; cdp: CDPSession | null }> {
  const mobile = opts.mobile !== false;
  const ctx = await browserRef.newContext({
    baseURL: STAFF_URL,
    timezoneId: BROWSER_TZ,
    locale: "en-US",
    storageState: await staff.ctx.storageState(),
    viewport: opts.viewport ?? { width: 390, height: 844 },
    ...(mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3, userAgent: IPHONE_UA } : {}),
  });
  ctxs.push(ctx);
  const page = await ctx.newPage();
  page.setDefaultNavigationTimeout(120_000);
  let cdp: CDPSession | null = null;
  if (opts.insetTop) {
    cdp = await ctx.newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: opts.insetTop, bottom: 34, left: 0, right: 0 } });
  }
  return { page, cdp };
}

const details = (p: Page) => p.getByTestId("ticket-details");
const list = (p: Page) => p.getByTestId("task-list");
const back = (p: Page) => p.getByRole("button", { name: "Back", exact: true });
const pathOf = (p: Page) => new URL(p.url()).pathname + new URL(p.url()).search;
/** The service worker's message to an open page when a notification is tapped. */
const tapNotification = (p: Page, ticketId: number) =>
  p.evaluate((id) => navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "faris-open-task", url: `/staff?ticket=${id}` } })), ticketId);

test.describe("task opened from a notification", () => {
  test("cold open (no window was open): the task shows, Back returns to the task list and stays there", async () => {
    test.setTimeout(240_000);
    const { page } = await phone();
    await page.goto(`/staff?ticket=${scheduled}`);
    await expect(details(page)).toBeVisible({ timeout: 90_000 });
    await expect(details(page)).toContainText(`Mobile back task`);
    // The notification address is consumed: it must not reopen the task.
    expect(pathOf(page)).toBe("/staff");
    await back(page).click();
    await expect(list(page)).toBeVisible();
    await page.waitForTimeout(2500); // the old bug reopened the task a moment later
    await expect(list(page)).toBeVisible();
    await expect(details(page)).toHaveCount(0);
    expect(pathOf(page)).toBe("/staff");
    // Tapping the same task again still works.
    await page.getByTestId(`ticket-${scheduled}`).click();
    await expect(details(page)).toBeVisible();
  });

  test("cold open: the system Back (browser history) also returns to the task list, not out of the app", async () => {
    test.setTimeout(240_000);
    const { page } = await phone();
    await page.goto(`/staff?ticket=${scheduled}`);
    await expect(details(page)).toBeVisible({ timeout: 90_000 });
    await page.goBack();
    await expect(list(page)).toBeVisible();
    await expect(details(page)).toHaveCount(0);
    expect(pathOf(page)).toBe("/staff");
    await page.waitForTimeout(1500);
    await expect(list(page)).toBeVisible();
  });

  test("a window is already open: the notification message opens the task; Back returns to the list", async () => {
    test.setTimeout(240_000);
    const { page } = await phone();
    await page.goto("/staff");
    await expect(list(page)).toBeVisible({ timeout: 90_000 });
    await tapNotification(page, scheduled);
    await expect(details(page)).toBeVisible();
    await back(page).click();
    await expect(list(page)).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(details(page)).toHaveCount(0);
    // And the system Back works from the same entry.
    await tapNotification(page, scheduled);
    await expect(details(page)).toBeVisible();
    await page.goBack();
    await expect(list(page)).toBeVisible();
    await expect(details(page)).toHaveCount(0);
  });

  test("a notification for a task that is not in the list shows the real list, never a blank page", async () => {
    test.setTimeout(240_000);
    const { page } = await phone();
    await page.goto("/staff?ticket=99999999");
    await expect(list(page)).toBeVisible({ timeout: 90_000 });
    await page.waitForTimeout(1500);
    await expect(list(page)).toBeVisible();
    expect(pathOf(page)).toBe("/staff");
  });
});

test.describe("task opened inside the app", () => {
  test("Back returns to the list and leaves the browser history as it was (no extra step)", async () => {
    test.setTimeout(240_000);
    const { page } = await phone();
    await page.goto("/staff");
    await expect(list(page)).toBeVisible({ timeout: 90_000 });
    const before = await page.evaluate(() => history.length);
    await page.getByTestId(`ticket-${scheduled}`).click();
    await expect(details(page)).toBeVisible();
    await back(page).click();
    await expect(list(page)).toBeVisible();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => history.length)).toBeLessThanOrEqual(before + 1);
    // The system Back no longer finds a leftover task entry: it leaves /staff, not toggles the task.
    await page.goBack().catch(() => undefined);
    await expect(details(page)).toHaveCount(0);
  });

  test("the system Back from the task details returns to the list", async () => {
    test.setTimeout(240_000);
    const { page } = await phone();
    await page.goto("/staff");
    await expect(list(page)).toBeVisible({ timeout: 90_000 });
    await page.getByTestId(`ticket-${scheduled}`).click();
    await expect(details(page)).toBeVisible();
    await page.goBack();
    await expect(list(page)).toBeVisible();
    expect(pathOf(page)).toBe("/staff");
  });
});

test.describe("inspection form and report: Back", () => {
  test("opened from the task list: Back returns to the task list", async () => {
    test.setTimeout(240_000);
    const { page } = await phone();
    await page.goto("/staff");
    await expect(list(page)).toBeVisible({ timeout: 90_000 });
    await page.getByTestId(`inspection-doc-${draft}`).click();
    await expect(page.getByTestId("inspection-form")).toBeVisible({ timeout: 90_000 });
    await page.getByTestId("form-back").click();
    await expect(list(page)).toBeVisible({ timeout: 60_000 });
    expect(pathOf(page)).toBe("/staff");
  });

  test("opened with no history (direct link / notification / reload): Back goes to the task list, not a dead end", async () => {
    test.setTimeout(240_000);
    const { page } = await phone();
    await page.goto(`/staff/inspection/${draft}`);
    await expect(page.getByTestId("inspection-form")).toBeVisible({ timeout: 90_000 });
    await page.getByTestId("form-back").click();
    await expect(list(page)).toBeVisible({ timeout: 60_000 });
    expect(pathOf(page)).toBe("/staff");

    // The submitted report (read-only view), also opened directly.
    await page.goto(`/staff/inspection/${submitted}`);
    await expect(page.getByTestId("inspection-report")).toBeVisible({ timeout: 90_000 });
    await page.getByTestId("report-back").click();
    await expect(list(page)).toBeVisible({ timeout: 60_000 });
    expect(pathOf(page)).toBe("/staff");
  });
});

test.describe("Back button below the iPhone notch", () => {
  const checkButton = async (page: Page, locator: ReturnType<Page["getByTestId"]>, minTop: number) => {
    await expect(locator).toBeVisible();
    const box = (await locator.boundingBox())!;
    expect(box.y, `button top ${box.y} must be below the inset ${minTop}`).toBeGreaterThanOrEqual(minTop);
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    // Not covered: the element at the button's centre (and at its corners) is the button itself.
    const hits = await locator.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const pts: Array<[number, number]> = [
        [r.left + r.width / 2, r.top + r.height / 2],
        // inside the rounded shape: a quarter in from each side
        [r.left + r.width * 0.25, r.top + r.height * 0.25],
        [r.right - r.width * 0.25, r.top + r.height * 0.25],
        [r.left + r.width * 0.25, r.bottom - r.height * 0.25],
        [r.right - r.width * 0.25, r.bottom - r.height * 0.25],
      ];
      return pts.map(([x, y]) => {
        const top = document.elementFromPoint(x, y);
        return !!top && (top === el || el.contains(top));
      });
    });
    expect(hits).toEqual([true, true, true, true, true]);
  };

  test("the emulated notch is real, so the checks below mean something", async () => {
    test.setTimeout(120_000);
    const { page } = await phone({ insetTop: INSET_TOP });
    await page.goto("/staff");
    await expect(list(page)).toBeVisible({ timeout: 90_000 });
    const inset = await page.evaluate(() => {
      const d = document.createElement("div");
      d.style.cssText = "position:fixed;top:0;padding-top:env(safe-area-inset-top);visibility:hidden";
      document.body.appendChild(d);
      const v = parseFloat(getComputedStyle(d).paddingTop);
      d.remove();
      return v;
    });
    expect(inset).toBe(INSET_TOP);
  });

  test("submitted report (mobile): the Back button sits below the notch, is at least 44x44 and is not covered", async () => {
    test.setTimeout(240_000);
    const { page } = await phone({ insetTop: INSET_TOP });
    await page.goto(`/staff/inspection/${submitted}`);
    await expect(page.getByTestId("inspection-report")).toBeVisible({ timeout: 90_000 });
    await checkButton(page, page.getByTestId("report-back"), INSET_TOP);
    // Long content: after scrolling the report the bar stays put and Back stays below the notch and clickable.
    await page.locator(".ir-layer").evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await checkButton(page, page.getByTestId("report-back"), INSET_TOP);
    await page.screenshot({ path: "/home/claude/work/shots/reports/staff-report-iphone-notch.png" });
    await page.getByTestId("report-back").click();
    await expect(list(page)).toBeVisible({ timeout: 60_000 });
  });

  test("inspection form (mobile): same, and the status text does not push Back out of reach", async () => {
    test.setTimeout(240_000);
    const { page } = await phone({ insetTop: INSET_TOP });
    await page.goto(`/staff/inspection/${draft}`);
    await expect(page.getByTestId("inspection-form")).toBeVisible({ timeout: 90_000 });
    await checkButton(page, page.getByTestId("form-back"), INSET_TOP);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await checkButton(page, page.getByTestId("form-back"), INSET_TOP);
    await page.screenshot({ path: "/home/claude/work/shots/reports/staff-form-iphone-notch.png" });
  });

  test("task details (mobile): the Back button is below the notch, 44x44 and not covered", async () => {
    test.setTimeout(240_000);
    const { page } = await phone({ insetTop: INSET_TOP });
    await page.goto(`/staff?ticket=${scheduled}`);
    await expect(details(page)).toBeVisible({ timeout: 90_000 });
    await checkButton(page, back(page) as never, INSET_TOP);
    await page.screenshot({ path: "/home/claude/work/shots/reports/staff-task-iphone-notch.png" });
  });

  test("without a notch (desktop / Android) nothing changes: the report bar keeps its normal padding", async () => {
    test.setTimeout(240_000);
    const { page } = await phone({ mobile: false, viewport: { width: 1280, height: 800 } });
    await page.goto(`/staff/inspection/${submitted}`);
    await expect(page.getByTestId("inspection-report")).toBeVisible({ timeout: 90_000 });
    const pad = await page.locator(".ir-bar").evaluate((el) => getComputedStyle(el).paddingTop);
    expect(pad).toBe("10px");
    const box = (await page.getByTestId("report-back").boundingBox())!;
    expect(box.y).toBeLessThan(20);
  });

  test("a narrow Android phone (360 wide, no inset): Back is reachable in the report", async () => {
    test.setTimeout(240_000);
    const { page } = await phone({ viewport: { width: 360, height: 740 } });
    await page.goto(`/staff/inspection/${submitted}`);
    await expect(page.getByTestId("inspection-report")).toBeVisible({ timeout: 90_000 });
    await checkButton(page, page.getByTestId("report-back"), 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});
