import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { deflateSync, crc32 } from "node:zlib";
import { ACCOUNTS, ADMIN_URL, BROWSER_TZ, STAFF } from "./env";
import { kuwaitToday, userIdByName } from "./db";
import { adminContext, createTicket, endTask, staffClient, startTicket, type StaffClient } from "./helpers";
import { CHECKLIST, emptyForm, type InspectionForm } from "../lib/inspectionForm";

/**
 * Maintenance Inspection reports in the Admin portal - a real browser on the
 * real Admin app, as the Department Admin, another department's Admin and the
 * Superadmin: the list on the staff member's page, the report, Print Report
 * on A4, Back, a reload, and what each role may not see.
 *
 * Needs the Admin server (not run with TICKETS_NO_ADMIN=1).
 */

const SHOTS = "/home/claude/work/shots";
let browserRef: Browser;
let a1: StaffClient;
let adminA: Awaited<ReturnType<typeof adminContext>>;
let ctxs: BrowserContext[] = [];
let slot = 60;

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

function form(): InspectionForm {
  const f = emptyForm();
  f.contractNo = "ADM-2026-0777";
  f.client = "Admin View Client";
  f.location = "Hawally, Tunis St, Building 8";
  f.requestReceivedAt = "2026-12-14T09:30";
  f.warranty = "yes";
  f.via = "email";
  f.technician = "Tickets Staff A1";
  for (const it of CHECKLIST) f.items[String(it.no)] = { status: "ok", findings: "" };
  f.items["3"] = { status: "not_ok", findings: "Corrosion on the lower rail" };
  f.items["11"] = { status: "not_ok", findings: "Handle loose" };
  f.items["14"] = { status: "na", findings: "" };
  f.actionRequired = "Replace the lower rail";
  f.actionStatus = "open";
  f.notes = "Customer present.";
  return f;
}

async function completedTask(): Promise<{ ticketId: number; taskId: number }> {
  slot += 1;
  const today = await kuwaitToday();
  const hh = String(Math.floor(slot / 2) % 24).padStart(2, "0");
  const start = `${hh}:${slot % 2 ? "00" : "30"}`;
  const end = `${hh}:${slot % 2 ? "20" : "50"}`;
  const t = await createTicket(adminA, { staffId: await userIdByName(STAFF.a1), date: today, startTime: start, endTime: end, description: `Admin view task ${slot}` });
  expect(t.status, JSON.stringify(t.body)).toBe(201);
  const ticketId = Number(t.body.ticket!.id);
  const s = await startTicket(a1, ticketId);
  expect(s.status, JSON.stringify(s.body)).toBe(201);
  const taskId = Number(s.body.task!.id);
  expect((await endTask(a1, taskId)).status).toBe(200);
  return { ticketId, taskId };
}

let submitted: { ticketId: number; taskId: number; inspectionId: number };
let draftOnly: { ticketId: number; taskId: number };
let staffId: number;

test.beforeAll(async ({ browser }) => {
  test.skip(process.env.TICKETS_NO_ADMIN === "1", "Admin server not started");
  browserRef = browser;
  a1 = await staffClient(STAFF.a1);
  adminA = await adminContext("adminA");
  staffId = await userIdByName(STAFF.a1);
  const one = await completedTask();
  const posted = await a1.ctx.post(`/api/staff/tickets/${one.ticketId}/inspection`, {
    data: { form: form(), customerSignature: signaturePng() },
  });
  expect(posted.status(), await posted.text()).toBe(201);
  submitted = { ...one, inspectionId: Number((await posted.json()).id) };
  draftOnly = await completedTask();
  const put = await a1.ctx.put(`/api/staff/tickets/${draftOnly.ticketId}/inspection`, { data: { form: { ...emptyForm(), contractNo: "DRAFT-ONLY-1" } } });
  expect(put.status(), await put.text()).toBe(200);
});
test.afterAll(async () => {
  for (const c of ctxs) await c.close().catch(() => undefined);
});

async function signedIn(kind: "adminA" | "adminB" | "superadmin", viewport = { width: 1440, height: 900 }): Promise<Page> {
  const ctx = await browserRef.newContext({ baseURL: ADMIN_URL, timezoneId: BROWSER_TZ, locale: "en-US", viewport });
  ctxs.push(ctx);
  const page = await ctx.newPage();
  page.setDefaultNavigationTimeout(240_000);
  await page.goto("/admin/login");
  await page.fill("#admin-email", ACCOUNTS[kind].email);
  await page.fill("#admin-password", ACCOUNTS[kind].password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 240_000 });
  return page;
}

async function checkReport(page: Page) {
  const report = page.getByTestId("inspection-report");
  await expect(report).toBeVisible({ timeout: 60_000 });
  await expect(report).toContainText("ADM-2026-0777");
  await expect(report).toContainText("Admin View Client");
  await expect(report.getByTestId("report-item-3")).toHaveAttribute("data-status", "not_ok");
  await expect(report.getByTestId("report-item-14")).toHaveAttribute("data-status", "na");
  await expect(report.getByTestId("report-item-1")).toHaveAttribute("data-status", "ok");
  await expect(report.getByTestId("report-item-3")).toContainText("Corrosion on the lower rail");
  await expect(report.getByTestId("report-notes")).toContainText("Customer present.");
  const sig = report.getByTestId("report-customer-signature").locator("img");
  await expect(sig).toBeVisible();
  await expect.poll(() => sig.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
}

for (const [label, kind, base] of [
  ["Admin", "adminA", "/admin/reports"],
  ["Super Admin", "superadmin", "/admin/super/reports"],
] as const) {
  test(`${label}: Attachments → Inspection Reports lists the task's submitted report (not a draft); it opens, survives a reload, closes with Back, prints on A4`, async () => {
    test.setTimeout(300_000);
    const page = await signedIn(kind);
    await page.goto(`${base}?staff=${staffId}&task=task-${submitted.taskId}`);
    const tab = page.getByTestId("attachments-tab-inspections");
    await expect(tab).toHaveText("Inspection Reports (1)", { timeout: 120_000 });
    await tab.click();
    const panel = page.getByTestId("inspection-tab-list");
    // The draft is never a report: exactly one row, and it is the submitted one.
    await expect(panel.locator('[data-testid^="inspection-row-"]')).toHaveCount(1);
    const row = panel.getByTestId(`inspection-row-${submitted.inspectionId}`);
    for (const text of ["ADM-2026-0777", "Admin View Client", "Tickets Staff A1", "Needs attention (2)", "Submitted", `Inspection Report #${submitted.inspectionId}`]) {
      await expect(row).toContainText(text);
    }
    await expect(panel).not.toContainText("DRAFT-ONLY-1");
    await page.screenshot({ path: `${SHOTS}/admin-${kind}-list.png` });

    await row.getByTestId(`inspection-view-${submitted.inspectionId}`).click();
    await expect(page).toHaveURL(new RegExp(`inspection=${submitted.inspectionId}`));
    await checkReport(page);
    await page.screenshot({ path: `${SHOTS}/admin-${kind}-report.png` });

    // A reload keeps the report open (the address carries it).
    await page.reload();
    await checkReport(page);

    // Print Report: A4 portrait, branded, no screen chrome.
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    const file = `${SHOTS}/admin-${kind}-report.pdf`;
    writeFileSync(file, pdf);
    expect(execFileSync("pdfinfo", [file]).toString()).toMatch(/Page size:\s+59[45]\.\d+ x 84[12]\.\d+ pts \(A4\)/);
    const text = execFileSync("pdftotext", [file, "-"]).toString().replace(/\s+/g, " ");
    for (const needle of ["ALU-F-11", "ADM-2026-0777", "Admin View Client", "Corrosion on the lower rail", "Sabhan Industrial Area", "Replace the lower rail"]) {
      expect(text, needle).toContain(needle);
    }
    expect(text).not.toContain("Print Report");
    execFileSync("pdftoppm", ["-r", "60", "-png", "-f", "1", "-l", "1", file, `${SHOTS}/admin-${kind}-a4`]);

    // Back closes the report and returns to the staff member's page.
    await page.getByTestId("report-back").click();
    await expect(page.getByTestId("inspection-report")).toHaveCount(0);
    await expect(page).not.toHaveURL(/inspection=/);
    await expect(page).toHaveURL(new RegExp(`task=task-${submitted.taskId}`));
    await expect(page.getByTestId("attachments-tab-inspections")).toBeVisible();
  });
}

test("a task without a submitted report shows 'Inspection Reports (0)' and the empty state; a draft is not counted", async () => {
  test.setTimeout(240_000);
  const page = await signedIn("adminA");
  await page.goto(`/admin/reports?staff=${staffId}&task=task-${draftOnly.taskId}`);
  await expect(page.getByTestId("reports-detail-panel")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("attachments-tab-inspections")).toHaveText("Inspection Reports (0)", { timeout: 60_000 });
  await page.getByTestId("attachments-tab-inspections").click();
  await expect(page.getByTestId("inspection-tab-empty")).toHaveText("No inspection reports available.");
  await expect(page.locator('[data-testid^="inspection-row-"]')).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("DRAFT-ONLY-1");
});

test("another department's Admin sees no report and cannot open it by its address", async () => {
  test.setTimeout(240_000);
  const page = await signedIn("adminB");
  await page.goto(`/admin/reports?staff=${staffId}`);
  await expect(page.getByRole("heading", { name: "Reports" })).toBeVisible({ timeout: 120_000 });
  // Through the Admin portal's own address space, with this Admin's session.
  const list = await page.request.get("/backend/api/admin/inspections");
  expect(list.status()).toBe(200);
  expect((await list.json()).inspections).toEqual([]);
  expect((await page.request.get(`/backend/api/admin/inspections/${submitted.inspectionId}`)).status()).toBe(403);
  const scoped = await page.request.get(`/backend/api/admin/inspections?staffId=${staffId}&ticketId=${submitted.ticketId}&taskId=${submitted.taskId}`);
  expect(scoped.status()).toBe(200);
  expect((await scoped.json()).inspections).toEqual([]);
  await expect(page.locator("body")).not.toContainText("ADM-2026-0777");
  await page.goto(`/admin/reports?inspection=${submitted.inspectionId}`);
  await expect(page.getByTestId("inspection-error")).toHaveText("You do not have access to this report.", { timeout: 120_000 });
  await expect(page.getByTestId("inspection-report")).toHaveCount(0);
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByTestId("inspection-overlay-state")).toHaveCount(0);
});
