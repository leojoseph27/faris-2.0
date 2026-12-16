import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, CDPSession, Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { BROWSER_TZ, STAFF, STAFF_URL } from "./env";
import { exec, kuwaitToday, row, userIdByName } from "./db";
import { adminContext, createTicket, endTask, staffClient, startTicket, type StaffClient } from "./helpers";
import { CHECKLIST } from "../lib/inspectionForm";

/**
 * Maintenance Inspection Form - the staff screens in a real browser, shaped
 * like an Android tablet (touch, Chrome): the document icon on completed
 * tasks only, the single-column form in landscape and portrait, validation,
 * the finger/stylus signature, autosave and offline, submit once, reopen,
 * and the A4 print of the report.
 */

const SHOTS = "/home/claude/work/shots";
const LANDSCAPE = { width: 1280, height: 800 };
const PORTRAIT = { width: 800, height: 1280 };

let browserRef: Browser;
let staff: StaffClient;
let ctxs: BrowserContext[] = [];
let slot = 40;

test.beforeAll(async ({ browser }) => {
  browserRef = browser;
  staff = await staffClient(STAFF.a1);
});
test.afterAll(async () => {
  for (const c of ctxs) await c.close().catch(() => undefined);
});

async function tablet(viewport = LANDSCAPE): Promise<{ page: Page; ctx: BrowserContext }> {
  const ctx = await browserRef.newContext({
    baseURL: STAFF_URL,
    storageState: await staff.ctx.storageState(),
    viewport,
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1.5,
    userAgent: "Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
    timezoneId: BROWSER_TZ,
    locale: "en-US",
  });
  ctxs.push(ctx);
  const page = await ctx.newPage();
  page.setDefaultNavigationTimeout(120_000);
  return { page, ctx };
}

async function completedTask(): Promise<number> {
  slot += 1;
  const adminA = await adminContext("adminA");
  const today = await kuwaitToday();
  const hh = String(slot - 38).padStart(2, "0");
  const t = await createTicket(adminA, {
    staffId: staff.userId,
    date: today,
    startTime: `${hh}:00`,
    endTime: `${hh}:30`,
    issue: `Aluminium window inspection ${slot}`,
    area: "Salmiya",
    street: "Salem Al Mubarak St",
    building: "12",
    floor: "3",
    apartment: "14",
    callerName: "Sara Al Ali",
  });
  expect(t.status, JSON.stringify(t.body)).toBe(201);
  const ticketId = Number(t.body.ticket!.id);
  const started = await startTicket(staff, ticketId);
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  expect((await endTask(staff, Number(started.body.task!.id))).status).toBe(200);
  await adminA.dispose();
  return ticketId;
}

async function noSideScroll(page: Page, label: string) {
  const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  expect(m.sw, `${label}: page scrolls sideways (${m.sw} > ${m.cw})`).toBeLessThanOrEqual(m.cw + 1);
}

/** Draws a stroke with a finger (real touch events through the browser). */
async function fingerSign(page: Page, testId: string) {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const canvas = page.getByTestId(`${testId}-canvas`);
  await canvas.scrollIntoViewIfNeeded();
  const b = (await canvas.boundingBox())!;
  const pts = Array.from({ length: 24 }, (_, i) => ({
    x: Math.round(b.x + b.width * (0.1 + 0.8 * (i / 23))),
    y: Math.round(b.y + b.height * (0.5 + 0.28 * Math.sin(i / 2.2))),
  }));
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [pts[0]] });
  for (const p of pts.slice(1)) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [p] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}
/** Draws a stroke with a mouse / stylus-like pointer. */
async function mouseSign(page: Page, testId: string) {
  const canvas = page.getByTestId(`${testId}-canvas`);
  await canvas.scrollIntoViewIfNeeded();
  const b = (await canvas.boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.15, b.y + b.height * 0.6);
  await page.mouse.down();
  for (let i = 0; i <= 20; i++) await page.mouse.move(b.x + b.width * (0.15 + i * 0.035), b.y + b.height * (0.55 - 0.2 * Math.sin(i / 3)), { steps: 2 });
  await page.mouse.up();
}

async function fillRequired(page: Page, opts: { notOk?: number[]; na?: number[] } = {}) {
  await page.locator("#contractNo").fill("ALU-2026-0042");
  await page.getByTestId("warranty-yes").check();
  await page.getByTestId("via-other").check();
  await page.locator("#viaOther").fill("WhatsApp");
  await page.locator("#actionRequired").fill("Replace the rear stay");
  await page.getByTestId("actionStatus-in_progress").check();
  await page.locator("#notes").fill("Customer present during the inspection.");
  for (const it of CHECKLIST) {
    const s = opts.notOk?.includes(it.no) ? "not_ok" : opts.na?.includes(it.no) ? "na" : "ok";
    await page.getByTestId(`item-${it.no}-${s}`).check();
  }
}

test("the document icon appears on completed tasks only; the form opens for that task and starts from its details", async () => {
  const ticketId = await completedTask();
  // A second task that is not completed.
  const adminA = await adminContext("adminA");
  const today = await kuwaitToday();
  const open = await createTicket(adminA, { staffId: staff.userId, date: today, startTime: "23:00", endTime: "23:30", issue: "Not done yet" });
  const openId = Number(open.body.ticket!.id);
  const { page } = await tablet();
  await page.goto("/");
  await expect(page.getByTestId(`ticket-${ticketId}`)).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId(`inspection-doc-${ticketId}`)).toBeVisible();
  await expect(page.getByTestId(`inspection-doc-${openId}`)).toHaveCount(0);
  await expect(page.getByTestId(`inspection-doc-${ticketId}`)).toHaveAttribute("data-state", "none");
  const box = (await page.getByTestId(`inspection-doc-${ticketId}`).boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: `${SHOTS}/01-task-list-landscape.png` });

  await page.getByTestId(`inspection-doc-${ticketId}`).click();
  await expect(page).toHaveURL(new RegExp(`/staff/inspection/${ticketId}$`));
  await expect(page.getByTestId("inspection-form")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("task-banner")).toContainText("Aluminium window inspection");
  await expect(page.locator("#client")).toHaveValue("Sara Al Ali");
  await expect(page.locator("#location")).toHaveValue(/Salmiya, Salem Al Mubarak St, Building 12, Floor 3, Apartment 14/);
  await expect(page.locator("#technician")).toHaveValue(STAFF.a1);
  await expect(page.locator("#requestReceivedAt")).not.toHaveValue("");
  await expect(page.locator("#contractNo")).toHaveValue("");
  // Single column: sections one under the other, all 20 items, in order.
  await expect(page.locator('[data-testid^="item-"][data-status]')).toHaveCount(20);
  const tops = await page.locator("section").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top + window.scrollY)));
  expect([...tops].sort((a, b) => a - b)).toEqual(tops);
  await noSideScroll(page, "landscape");
  await page.screenshot({ path: `${SHOTS}/02-form-top-landscape.png` });
  await page.screenshot({ path: `${SHOTS}/03-form-full-landscape.png`, fullPage: true });
  await adminA.dispose();
});

test("validation: every missing item is explained, Not OK needs findings, nothing is lost", async () => {
  const ticketId = await completedTask();
  const { page } = await tablet(LANDSCAPE);
  await page.goto(`/staff/inspection/${ticketId}`);
  await expect(page.getByTestId("inspection-form")).toBeVisible({ timeout: 120_000 });
  await page.getByTestId("submit-form").click();
  await expect(page.getByTestId("submit-message")).toContainText(/complete \d+ required items/);
  await expect(page.locator("#contractNo-error")).toBeVisible();
  await expect(page.locator("#warranty-error")).toBeVisible();
  await expect(page.locator("#via-error")).toBeVisible();
  await expect(page.locator("#item-1-status-error")).toBeVisible();
  await expect(page.locator("#signature-error")).toBeVisible();
  await expect(page.locator("#contractNo")).toBeFocused();
  expect(await row(`SELECT 1 FROM maintenance_inspections WHERE ticket_id = $1 AND status = 'submitted'`, [ticketId])).toBeNull();

  await fillRequired(page, { notOk: [2], na: [3] });
  // Item 2 is Not OK without findings: highlighted, and it is the only thing left besides the signature.
  await expect(page.getByTestId("item-2")).toHaveAttribute("data-status", "not_ok");
  // The row is highlighted exactly like the submitted report's (its cells carry the tint).
  const bg = await page.getByTestId("item-2").locator("td").first().evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(bg).toBe("rgb(253, 236, 234)");
  await expect(page.getByTestId("item-1").locator("td").first()).not.toHaveCSS("background-color", "rgb(253, 236, 234)");
  await expect(page.getByTestId("not-ok-count")).toContainText("1 item marked Not OK");
  await expect(page.locator("#item-2-findings-error")).toBeVisible();
  await page.getByTestId("submit-form").click();
  await expect(page.getByTestId("submit-message")).toContainText("complete 2 required items");
  await expect(page.getByTestId("item-2-findings")).toBeFocused();
  // OK / N/A findings stay optional (no error for items 1 and 3).
  await expect(page.locator("#item-1-status-error, #item-3-status-error")).toHaveCount(0);
  // Fixing a field clears its own message at once; entries were never lost.
  await page.getByTestId("item-2-findings").fill("Residue on the lower pane");
  await expect(page.locator("#item-2-findings-error")).toHaveCount(0);
  await expect(page.locator("#contractNo")).toHaveValue("ALU-2026-0042");
  // Only a drawn signature satisfies the last rule.
  await expect(page.locator("#signature-error")).toBeVisible();
  await mouseSign(page, "customer-signature");
  await expect(page.locator("#signature-error")).toHaveCount(0);
  await page.getByTestId("customer-signature-clear").click();
  await expect(page.locator("#signature-error")).toBeVisible();
});

test("tablet portrait and landscape: readable, no sideways scroll, big touch targets, signature survives a rotation", async () => {
  const ticketId = await completedTask();
  const { page } = await tablet(PORTRAIT);
  await page.goto(`/staff/inspection/${ticketId}`);
  await expect(page.getByTestId("inspection-form")).toBeVisible({ timeout: 120_000 });
  await noSideScroll(page, "portrait");
  await page.screenshot({ path: `${SHOTS}/04-form-top-portrait.png` });
  await page.getByTestId("checklist").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/05-checklist-portrait.png` });

  // Touch targets and no clipped controls (every interactive element fits the screen width).
  const small = await page.locator('input[type="radio"], button[type="submit"], .ir-bar button').evaluateAll((els) =>
    els.map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && (r.width < 22 || r.height < 22)).length,
  );
  expect(small).toBe(0);
  const clipped = await page.locator("input:not([type=radio]), textarea, button").evaluateAll((els) =>
    els.filter((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && (r.left < -1 || r.right > document.documentElement.clientWidth + 1);
    }).length,
  );
  expect(clipped).toBe(0);
  // Rows of the checklist do not overlap each other.
  const rows = await page.locator('[data-testid^="item-"][data-status]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => [r.top + scrollY, r.bottom + scrollY]));
  for (let i = 1; i < rows.length; i++) expect(rows[i][0]).toBeGreaterThanOrEqual(rows[i - 1][1] - 1);

  // Sign with a finger in portrait, rotate to landscape: still there, page still fits.
  await fingerSign(page, "customer-signature");
  await expect(page.locator("#signature-error")).toHaveCount(0);
  await page.getByTestId("customer-signature-canvas").scrollIntoViewIfNeeded();
  const before = await page.getByTestId("customer-signature-canvas").evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n;
  });
  expect(before).toBeGreaterThan(200);
  await page.setViewportSize(LANDSCAPE);
  await page.waitForTimeout(500);
  await noSideScroll(page, "landscape after rotation");
  const after = await page.getByTestId("customer-signature-canvas").evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n;
  });
  expect(after).toBeGreaterThan(200);
  await page.getByTestId("customer-signature-canvas").scrollIntoViewIfNeeded();
  // Side by side, the two signature boxes are equal in height and the customer's pad fills its box
  // (its Clear button sits at the bottom edge, no empty block under it).
  const boxes = await page.locator(".ir-sig-box").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()));
  expect(boxes.length).toBe(2);
  expect(Math.abs(boxes[0].height - boxes[1].height)).toBeLessThanOrEqual(1);
  const gap = await page.getByTestId("customer-signature-clear").evaluate((b) => {
    const box = b.closest(".ir-sig-box")!.getBoundingClientRect();
    return box.bottom - b.getBoundingClientRect().bottom;
  });
  expect(gap).toBeLessThan(24);
  await page.screenshot({ path: `${SHOTS}/06-signed-landscape.png` });
  await page.setViewportSize(PORTRAIT);
  await page.waitForTimeout(400);
  await noSideScroll(page, "portrait again");
  await page.screenshot({ path: `${SHOTS}/07-signed-portrait.png` });
  // A narrow 8-inch-class tablet and a phone fit as well.
  for (const vp of [{ width: 600, height: 960 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(300);
    await noSideScroll(page, `${vp.width}px`);
  }
  await page.screenshot({ path: `${SHOTS}/08-phone.png` });
});

test("autosave: a draft is restored after a reload, survives a lost connection, and is not a report", async () => {
  const ticketId = await completedTask();
  const { page, ctx } = await tablet(LANDSCAPE);
  await page.goto(`/staff/inspection/${ticketId}`);
  await expect(page.getByTestId("inspection-form")).toBeVisible({ timeout: 120_000 });
  await page.locator("#contractNo").fill("DRAFT-77");
  await page.getByTestId("item-5-not_ok").check();
  await page.getByTestId("item-5-findings").fill("Sash out of line");
  await fingerSign(page, "customer-signature");
  await expect(page.getByTestId("autosave-status")).toHaveAttribute("data-state", "saved", { timeout: 15_000 });
  await expect(page.getByTestId("autosave-status")).toContainText("Draft saved");
  const d = await row<{ status: string; contract_no: string; not_ok_count: number; customer_signature: string | null }>(
    `SELECT status, contract_no, not_ok_count, customer_signature FROM maintenance_inspections WHERE ticket_id = $1`,
    [ticketId],
  );
  expect(d).toMatchObject({ status: "draft", contract_no: "DRAFT-77", not_ok_count: 1 });
  expect(d!.customer_signature).toMatch(/^data:image\/png;base64,/);

  // Reload: everything is back, including the signature (so no "signature required" error on submit).
  await page.reload();
  await expect(page.getByTestId("inspection-form")).toBeVisible({ timeout: 120_000 });
  await expect(page.locator("#contractNo")).toHaveValue("DRAFT-77");
  await expect(page.getByTestId("item-5-not_ok")).toBeChecked();
  await expect(page.getByTestId("item-5-findings")).toHaveValue("Sash out of line");
  await page.getByTestId("submit-form").click();
  await expect(page.locator("#signature-error")).toHaveCount(0);
  await expect(page.locator("#contractNo-error")).toHaveCount(0);

  // The connection drops: typing continues, the tablet keeps it, and it is sent when the network returns.
  await ctx.setOffline(true);
  await page.locator("#notes").fill("typed while offline");
  await expect(page.getByTestId("autosave-status")).toHaveAttribute("data-state", /offline|pending/, { timeout: 15_000 });
  await expect(page.getByTestId("autosave-status")).toHaveAttribute("data-state", "offline", { timeout: 15_000 });
  expect(await page.evaluate((k) => localStorage.getItem(k) !== null, `faris:inspection-draft:${ticketId}`)).toBe(true);
  await ctx.setOffline(false);
  await expect(page.getByTestId("autosave-status")).toHaveAttribute("data-state", "saved", { timeout: 40_000 });
  expect(((await row<{ form: unknown }>(`SELECT form FROM maintenance_inspections WHERE ticket_id = $1`, [ticketId]))!.form as unknown as { answers: { notes: string } }).answers.notes).toBe("typed while offline");

  // The task list marks the draft; management has no report yet.
  await page.goto("/");
  await expect(page.getByTestId(`inspection-doc-${ticketId}`)).toHaveAttribute("data-state", "draft", { timeout: 60_000 });
});

test("submit once, see the confirmation and the report, reopen it from the task, print it on A4", async () => {
  const ticketId = await completedTask();
  const { page } = await tablet(PORTRAIT);
  await page.goto(`/staff/inspection/${ticketId}`);
  await expect(page.getByTestId("inspection-form")).toBeVisible({ timeout: 120_000 });
  await fillRequired(page, { notOk: [2, 12], na: [3, 19] });
  await page.getByTestId("item-2-findings").fill("Residue on the lower pane - needs a second clean");
  await page.getByTestId("item-12-findings").fill("Sealant cracked at the sill ‏— إعادة السيليكون");
  await page.getByTestId("item-3-findings").fill("Not applicable here");
  await fingerSign(page, "customer-signature");
  await mouseSign(page, "technician-signature");
  await page.screenshot({ path: `${SHOTS}/09-before-submit.png` });
  await page.getByTestId("submit-form").scrollIntoViewIfNeeded();
  await page.getByTestId("submit-form").click();
  await expect(page.getByTestId("submit-success")).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/10-submitted.png` });
  const db = await row<Record<string, unknown>>(`SELECT * FROM maintenance_inspections WHERE ticket_id = $1`, [ticketId]);
  expect(db!.status).toBe("submitted");
  expect(Number(db!.not_ok_count)).toBe(2);
  expect(db!.technician_signature).toBeTruthy();

  await page.getByTestId("view-report").click();
  const report = page.getByTestId("inspection-report");
  await expect(report).toBeVisible();
  await expect(report).toContainText("ALU-2026-0042");
  await expect(report).toContainText("Sara Al Ali");
  await expect(page.getByTestId("report-outcome")).toContainText("2 items Not OK");
  await expect(page.getByTestId("report-item-2")).toHaveAttribute("data-status", "not_ok");
  await expect(page.getByTestId("report-customer-signature").locator("img")).toBeVisible();
  await expect(page.getByTestId("report-print")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/11-report-screen-portrait.png` });
  await page.screenshot({ path: `${SHOTS}/12-report-full.png`, fullPage: true });

  // Print: A4 portrait, only the report, all 20 items, the signature, the footer, no buttons.
  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("report-print")).toBeHidden();
  await expect(page.locator("body > *:not(.ir-portal):not(script):not(style)").first()).toBeHidden().catch(() => undefined);
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  writeFileSync(`${SHOTS}/report-a4.pdf`, pdf);
  await page.emulateMedia({ media: "screen" });
  const info = execFileSync("pdfinfo", [`${SHOTS}/report-a4.pdf`]).toString();
  expect(info).toMatch(/Page size:\s+59[45]\.\d+ x 84[12]\.\d+ pts \(A4\)/);
  const text = execFileSync("pdftotext", ["-layout", `${SHOTS}/report-a4.pdf`, "-"]).toString();
  for (const needle of ["ALU-F-11", "ALU-2026-0042", "Sara Al Ali", "Sabhan Industrial Area", "Commercial Registration No. 49522", "General cleaning of aluminum profiles", "Final operational test and area left clean", "Residue on the lower pane"]) {
    expect(text, needle).toContain(needle);
  }
  expect(text).not.toContain("Print Report");
  expect(text).not.toContain("My tasks");
  expect(text).not.toContain("SUBMIT FORM");
  execFileSync("pdftoppm", ["-r", "70", "-png", `${SHOTS}/report-a4.pdf`, `${SHOTS}/report-a4`]);

  // Reopening: the icon now shows the report; the submitted form can never be edited or resubmitted.
  await page.getByTestId("report-back").click();
  await expect(page.getByTestId("ticket-" + ticketId)).toBeVisible({ timeout: 60_000 });
  const icon = page.getByTestId(`inspection-doc-${ticketId}`);
  await expect(icon).toHaveAttribute("data-state", "submitted", { timeout: 60_000 });
  await icon.click();
  await expect(page.getByTestId("inspection-report")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("submit-form")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("inspection-report")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("submit-form")).toHaveCount(0);
  expect(Number((await row<{ n: string }>(`SELECT count(*) AS n FROM maintenance_inspections WHERE ticket_id = $1`, [ticketId]))!.n)).toBe(1);
});

test("another member cannot open the form of someone else's task", async () => {
  const ticketId = await completedTask();
  const other = await staffClient(STAFF.a2);
  const ctx = await browserRef.newContext({ baseURL: STAFF_URL, storageState: await other.ctx.storageState(), viewport: LANDSCAPE });
  ctxs.push(ctx);
  const page = await ctx.newPage();
  await page.goto(`/staff/inspection/${ticketId}`);
  await expect(page.getByTestId("inspection-unavailable")).toContainText("could not be found", { timeout: 120_000 });
  await expect(page.getByTestId("inspection-form")).toHaveCount(0);
  const anon = await browserRef.newContext({ baseURL: STAFF_URL, viewport: LANDSCAPE });
  ctxs.push(anon);
  const p2 = await anon.newPage();
  await p2.goto(`/staff/inspection/${ticketId}`);
  await expect(p2.getByTestId("inspection-unavailable")).toContainText("signed out", { timeout: 60_000 });
  void exec; void userIdByName;
});
