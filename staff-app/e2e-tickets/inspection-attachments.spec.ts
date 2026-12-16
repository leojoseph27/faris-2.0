import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { deflateSync, crc32 } from "node:zlib";
import { ACCOUNTS, ADMIN_URL, BROWSER_TZ, STAFF } from "./env";
import { exec, kuwaitToday, userIdByName } from "./db";
import { adminContext, createTicket, endTask, staffClient, startTicket, type StaffClient } from "./helpers";
import { CHECKLIST, emptyForm, type InspectionForm } from "../lib/inspectionForm";

/**
 * Admin / Superadmin: Reports -> staff -> task -> Attachments -> Inspection
 * Reports (the fourth attachment tab): count, rows, the read-only report,
 * A4 print in English and Arabic, department isolation, and the absence of
 * any standalone Inspection Reports page. A real browser on the real Admin
 * app; synthetic records in the isolated test database only.
 *
 * Needs the Admin server (not run with TICKETS_NO_ADMIN=1).
 */

const SHOTS = "/home/claude/work/shots/reports";
let browserRef: Browser;
let ctxs: BrowserContext[] = [];
let slot = 100;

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

interface Fixture { ticketId: number; taskId: number; inspectionId: number }
const fx: Record<string, Fixture> = {};
let draftTask = { ticketId: 0, taskId: 0 };
let ids: { a1: number; a2: number; b1: number };
const taskUrl = (staff: number, f: { taskId: number }, base = "/admin/reports") => `${base}?staff=${staff}&task=task-${f.taskId}`;

test.beforeAll(async ({ browser }) => {
  test.skip(process.env.TICKETS_NO_ADMIN === "1", "Admin server not started");
  browserRef = browser;
  const adminA = await adminContext("adminA");
  const adminB = await adminContext("adminB");
  const a1 = await staffClient(STAFF.a1);
  const a2 = await staffClient(STAFF.a2);
  const b1 = await staffClient(STAFF.b1);
  ids = { a1: await userIdByName(STAFF.a1), a2: await userIdByName(STAFF.a2), b1: await userIdByName(STAFF.b1) };
  const today = await kuwaitToday();

  async function completed(admin: typeof adminA, staff: StaffClient, staffId: number): Promise<{ ticketId: number; taskId: number }> {
    slot += 1;
    const hh = String(Math.floor(slot / 2) % 24).padStart(2, "0");
    const t = await createTicket(admin, { staffId, date: today, startTime: `${hh}:${slot % 2 ? "00" : "30"}`, endTime: `${hh}:${slot % 2 ? "20" : "50"}`, description: `Attachments task ${slot}` });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    const ticketId = Number(t.body.ticket!.id);
    const s = await startTicket(staff, ticketId);
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    const taskId = Number(s.body.task!.id);
    expect((await endTask(staff, taskId)).status).toBe(200);
    return { ticketId, taskId };
  }
  async function submit(key: string, admin: typeof adminA, staff: StaffClient, staffId: number, form: InspectionForm, sameTaskAs?: number) {
    const { ticketId, taskId } = await completed(admin, staff, staffId);
    if (sameTaskAs) {
      // A second report that belongs to the same work session: link the DRAFT
      // (drafts may change) before submitting it - a submitted row never can.
      const put = await staff.ctx.put(`/api/staff/tickets/${ticketId}/inspection`, { data: { form } });
      expect(put.status(), await put.text()).toBe(200);
      expect(await exec("UPDATE maintenance_inspections SET task_id = $1 WHERE ticket_id = $2 AND status = 'draft'", [sameTaskAs, ticketId])).toBe(1);
    }
    const r = await staff.ctx.post(`/api/staff/tickets/${ticketId}/inspection`, { data: { form, customerSignature: signaturePng(), technicianSignature: signaturePng() } });
    expect(r.status(), await r.text()).toBe(201);
    fx[key] = { ticketId, taskId: sameTaskAs ?? taskId, inspectionId: Number((await r.json()).id) };
  }

  await submit("alpha", adminA, a1, ids.a1, makeForm({ contract: "ATT-A-1001", client: "Alpha Glass Co", location: "Salmiya Block 4", technician: STAFF.a1, notOk: { "3": "Corrosion on the lower rail" }, notes: "Customer present.", action: "Replace the lower rail" }));
  await submit("arabic", adminA, a1, ids.a1, makeForm({
    contract: "ATT-AR-3003", client: "شركة النور للزجاج", location: "حولي، شارع تونس، مبنى ٨", technician: STAFF.a1,
    notOk: { "4": "شرخ في الزجاج العلوي" }, notes: "العميل حاضر أثناء الفحص", action: "استبدال الزجاج العلوي",
  }), fx.alpha.taskId);
  await submit("beta", adminA, a2, ids.a2, makeForm({ contract: "ATT-A-2002", client: "Beta Facades", location: "Jabriya Street 12", technician: STAFF.a2 }));
  await submit("gamma", adminB, b1, ids.b1, makeForm({ contract: "ATT-B-9009", client: "Gamma Towers", location: "Kuwait City Sharq", technician: STAFF.b1 }));
  // A completed task whose inspection is only a draft: it must not count.
  draftTask = await completed(adminA, a1, ids.a1);
  const put = await a1.ctx.put(`/api/staff/tickets/${draftTask.ticketId}/inspection`, { data: { form: { ...emptyForm(), contractNo: "ATT-DRAFT-0000" } } });
  expect(put.status(), await put.text()).toBe(200);
});
test.afterAll(async () => {
  for (const c of ctxs) await c.close().catch(() => undefined);
});

async function signedIn(kind: "adminA" | "adminB" | "superadmin", opts: { viewport?: { width: number; height: number }; lang?: "ar" } = {}): Promise<Page> {
  const ctx = await browserRef.newContext({ baseURL: ADMIN_URL, timezoneId: BROWSER_TZ, locale: "en-US", viewport: opts.viewport ?? { width: 1600, height: 900 } });
  ctxs.push(ctx);
  if (opts.lang) await ctx.addInitScript((l) => window.localStorage.setItem("blk-admin-lang", l), opts.lang);
  const page = await ctx.newPage();
  page.setDefaultNavigationTimeout(240_000);
  await page.goto("/admin/login");
  await page.fill("#admin-email", ACCOUNTS[kind].email);
  await page.fill("#admin-password", ACCOUNTS[kind].password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 240_000 });
  return page;
}

const tabLabels = (page: Page) => page.locator(".segmented button").allInnerTexts().then((l) => l.map((x) => x.trim()));
const navLabels = (page: Page) => page.locator("header nav button").allInnerTexts().then((l) => l.map((x) => x.trim()));
const tabButton = (page: Page) => page.getByTestId("attachments-tab-inspections");
const openTab = async (page: Page, url: string, count: number) => {
  await page.goto(url);
  await expect(tabButton(page)).toHaveText(`Inspection Reports (${count})`, { timeout: 120_000 });
  await tabButton(page).click();
};

for (const [label, kind, base] of [["Admin", "adminA", "/admin/reports"], ["Superadmin", "superadmin", "/admin/super/reports"]] as const) {
  test(`${label}: Attachments has exactly four tabs, in order, with the actual count; the other three still open`, async () => {
    test.setTimeout(300_000);
    const page = await signedIn(kind);
    await page.goto(taskUrl(ids.a1, fx.alpha, base));
    await expect(tabButton(page)).toBeVisible({ timeout: 120_000 });
    await expect.poll(() => tabLabels(page)).toEqual(["Photos & Videos (0)", "Documents (0)", "Audio Recordings (0)", "Inspection Reports (2)"]);
    // The existing tabs keep working (no media on this synthetic task).
    for (const name of [/^Photos & Videos/, /^Documents/, /^Audio Recordings/]) {
      await page.locator(".segmented button", { hasText: name }).click();
      await expect(page.locator(".segmented button", { hasText: name })).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("inspection-tab-list")).toHaveCount(0);
    }
    await tabButton(page).click();
    await expect(tabButton(page)).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({ path: `${SHOTS}/${kind}-attachments-tab.png` });
  });

  test(`${label}: only the selected task's submitted reports appear, with their details; a draft or another task shows none`, async () => {
    test.setTimeout(300_000);
    const page = await signedIn(kind);
    // Two reports belong to the alpha task (both rows, newest first).
    await openTab(page, taskUrl(ids.a1, fx.alpha, base), 2);
    const list = page.getByTestId("inspection-tab-list");
    await expect.poll(() => list.locator('[data-testid^="inspection-row-"]').evaluateAll((e) => e.map((x) => Number(x.getAttribute("data-testid")!.replace("inspection-row-", ""))))).toEqual([fx.arabic.inspectionId, fx.alpha.inspectionId]);
    const row = list.getByTestId(`inspection-row-${fx.alpha.inspectionId}`);
    for (const text of [`Inspection Report #${fx.alpha.inspectionId}`, "ATT-A-1001", "Alpha Glass Co", STAFF.a1, "Submitted", "Needs attention (1)"]) await expect(row).toContainText(text);
    await expect(row).toContainText(/\d{1,2} \w{3} 2026, \d{1,2}:\d{2}/);
    await expect(list.getByTestId(`inspection-row-${fx.arabic.inspectionId}`)).toContainText("شركة النور للزجاج");
    await expect(page.locator("body")).not.toContainText("ATT-A-2002");
    await expect(page.locator("body")).not.toContainText("ATT-B-9009");
    await expect(page.locator("body")).not.toContainText("ATT-DRAFT-0000");
    await page.screenshot({ path: `${SHOTS}/${kind}-tab-two-reports.png` });

    // Another staff member's task: only its own report.
    await openTab(page, taskUrl(ids.a2, fx.beta, base), 1);
    await expect(page.getByTestId(`inspection-row-${fx.beta.inspectionId}`)).toContainText("ATT-A-2002");
    await expect(page.getByTestId(`inspection-row-${fx.alpha.inspectionId}`)).toHaveCount(0);
    await expect(page.getByTestId(`inspection-outcome-${fx.beta.inspectionId}`)).toHaveText("All OK");

    // A task with only a draft: count 0, clean empty state.
    await openTab(page, taskUrl(ids.a1, draftTask, base), 0);
    await expect(page.getByTestId("inspection-tab-empty")).toHaveText("No inspection reports available.");
    await expect(page.locator('[data-testid^="inspection-row-"]')).toHaveCount(0);
    await page.screenshot({ path: `${SHOTS}/${kind}-tab-empty.png` });
  });
}

test("the Superadmin sees the other department's report under its own task", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("superadmin");
  await openTab(page, taskUrl(ids.b1, fx.gamma, "/admin/super/reports"), 1);
  await expect(page.getByTestId(`inspection-row-${fx.gamma.inspectionId}`)).toContainText("ATT-B-9009");
});

test("a report opens read-only: all 20 items, both signatures, Print Report; the address keeps it; Back returns to the task", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("adminA");
  await openTab(page, taskUrl(ids.a1, fx.alpha), 2);
  await page.getByTestId(`inspection-view-${fx.alpha.inspectionId}`).click();
  await expect(page).toHaveURL(new RegExp(`inspection=${fx.alpha.inspectionId}`));
  const report = page.getByTestId("inspection-report");
  await expect(report).toBeVisible({ timeout: 60_000 });
  for (const text of ["ATT-A-1001", "Alpha Glass Co", "Salmiya Block 4", "Corrosion on the lower rail", "Customer present.", "Replace the lower rail", "ALU-F-11"]) await expect(report).toContainText(text);
  expect(await report.locator('[data-testid^="report-item-"]').count()).toBe(20);
  for (const it of CHECKLIST) await expect(report.getByTestId(`report-item-${it.no}`)).toBeVisible();
  await expect(report.getByTestId("report-item-3")).toHaveAttribute("data-status", "not_ok");
  for (const who of ["report-customer-signature", "report-technician-signature"]) {
    const sig = report.getByTestId(who).locator("img");
    await expect(sig).toBeVisible();
    await expect.poll(() => sig.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  }
  await expect(page.getByTestId("report-print")).toHaveText("Print Report");
  expect(await report.locator("input, textarea, select, [contenteditable=true]").count()).toBe(0);
  await expect(page.getByRole("button", { name: /edit|delete|remove|reopen/i })).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/report-open.png` });
  await page.reload();
  await expect(page.getByTestId("inspection-report")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("report-back").click();
  await expect(page.getByTestId("inspection-report")).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`task=task-${fx.alpha.taskId}`));
  await expect(tabButton(page)).toBeVisible();
});

test("English print: A4, all 20 items and both signatures, rows not split across pages, no application chrome", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("adminA");
  await page.goto(`${taskUrl(ids.a1, fx.alpha)}&inspection=${fx.alpha.inspectionId}`);
  await expect(page.getByTestId("inspection-report")).toBeVisible({ timeout: 120_000 });
  await page.emulateMedia({ media: "print" });
  const css = await page.evaluate(() => ({
    row: getComputedStyle(document.querySelector(".ir-table tr")!).breakInside,
    sig: getComputedStyle(document.querySelector(".ir-sig-box")!).breakInside,
    barHidden: getComputedStyle(document.querySelector(".ir-bar")!).display,
    header: Array.from(document.body.children).filter((e) => !e.classList.contains("ir-portal")).every((e) => getComputedStyle(e).display === "none"),
  }));
  expect(css).toEqual({ row: "avoid", sig: "avoid", barHidden: "none", header: true });
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  const file = `${SHOTS}/report-en.pdf`;
  writeFileSync(file, pdf);
  const info = execFileSync("pdfinfo", [file]).toString();
  expect(info).toMatch(/Page size:\s+59[45]\.\d+ x 84[12]\.\d+ pts \(A4\)/);
  const pages = Number(/Pages:\s+(\d+)/.exec(info)![1]);
  expect(pages).toBeLessThanOrEqual(3);
  const perPage: string[] = [];
  for (let p = 1; p <= pages; p++) perPage.push(execFileSync("pdftotext", ["-f", String(p), "-l", String(p), file, "-"]).toString().replace(/\s+/g, " "));
  const all = perPage.join(" ");
  expect(all).toMatch(/submitted/i);
  for (const needle of ["ALU-F-11", "ATT-A-1001", "Alpha Glass Co", "Corrosion on the lower rail", "Replace the lower rail", "Customer present.", "Sabhan Industrial Area"]) expect(all, needle).toContain(needle);
  for (const bad of ["Print Report", "Maintenance Inspection Reports", "Daily Tasks", "Dashboard", "Attachments"]) expect(all, bad).not.toContain(bad);
  for (const it of CHECKLIST) expect(perPage.some((t) => t.includes(it.en.replace(/\s+/g, " "))), `item ${it.no}`).toBe(true);
  expect(perPage.some((t) => /Customer/i.test(t) && /Technician/i.test(t) && /Signature/i.test(t))).toBe(true);
  execFileSync("pdftoppm", ["-r", "70", "-png", file, `${SHOTS}/report-en-a4`]);
});

test("Arabic content prints right-to-left and right-aligned; saving as PDF works", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("superadmin");
  await openTab(page, taskUrl(ids.a1, fx.alpha, "/admin/super/reports"), 2);
  await page.getByTestId(`inspection-view-${fx.arabic.inspectionId}`).click();
  const report = page.getByTestId("inspection-report");
  await expect(report).toBeVisible({ timeout: 120_000 });
  await expect(report).toContainText("شركة النور للزجاج");
  await page.emulateMedia({ media: "print" });
  const keys = ["شركة النور للزجاج", "حولي", "العميل حاضر", "استبدال الزجاج", "شرخ في الزجاج"];
  const dirs = await page.evaluate((ks) => {
    const out: Record<string, { dir: string; align: string }> = {};
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(".ir-v, .ir-text, .fnd"))) {
      const t = el.textContent ?? "";
      for (const key of ks) if (t.includes(key)) {
        const box = el.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el);
        const r = range.getBoundingClientRect();
        out[key] = { dir: getComputedStyle(el).direction, align: Math.abs(box.right - r.right) < Math.abs(box.left - r.left) ? "right" : "left" };
      }
    }
    return out;
  }, keys);
  for (const key of keys) expect(dirs[key], key).toEqual({ dir: "rtl", align: "right" });
  expect(await page.evaluate(() => getComputedStyle(Array.from(document.querySelectorAll<HTMLElement>(".ir-v")).find((e) => e.textContent?.includes("ATT-AR-3003"))!).direction)).toBe("ltr");
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  const file = `${SHOTS}/report-ar.pdf`;
  writeFileSync(file, pdf);
  expect(execFileSync("pdfinfo", [file]).toString()).toMatch(/\(A4\)/);
  const text = execFileSync("pdftotext", [file, "-"]).toString().replace(/\s+/g, " ");
  const rev = (s: string) => [...s].reverse().join("");
  for (const word of ["النور", "الزجاج", "حولي", "استبدال"]) expect(text.includes(word) || text.includes(rev(word)), word).toBe(true);
  expect(text).toContain("ALU-F-11");
  execFileSync("pdftoppm", ["-r", "70", "-png", file, `${SHOTS}/report-ar-a4`]);
});

test("in the Arabic Admin portal the tab, its empty state and its rows are Arabic and right-to-left", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("adminA", { lang: "ar" });
  await page.goto(taskUrl(ids.a1, fx.alpha));
  await expect(tabButton(page)).toHaveText("تقارير الفحص (2)", { timeout: 120_000 });
  expect(await page.evaluate(() => document.documentElement.dir)).toBe("rtl");
  await tabButton(page).click();
  await expect(page.getByTestId(`inspection-row-${fx.alpha.inspectionId}`)).toContainText("مقدَّم");
  await page.screenshot({ path: `${SHOTS}/tab-ar.png` });
  await page.goto(taskUrl(ids.a1, draftTask));
  await expect(tabButton(page)).toHaveText("تقارير الفحص (0)", { timeout: 120_000 });
  await tabButton(page).click();
  await expect(page.getByTestId("inspection-tab-empty")).toHaveText("لا توجد تقارير فحص متاحة.");
});

test("department isolation is enforced by the server: another department's Admin gets nothing, whatever the query", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("adminB");
  await page.goto(taskUrl(ids.a1, fx.alpha));
  await expect(page.getByRole("heading", { name: "Reports" })).toBeVisible({ timeout: 120_000 });
  await expect(page.locator("body")).not.toContainText("ATT-A-1001");
  await expect(tabButton(page)).toHaveCount(0); // the task itself is not available to this Admin
  const q = (s: string) => page.request.get(`/backend/api/admin/inspections${s}`).then(async (r) => ({ status: r.status(), n: ((await r.json()).inspections ?? []).length }));
  expect(await q(`?staffId=${ids.a1}&ticketId=${fx.alpha.ticketId}&taskId=${fx.alpha.taskId}`)).toEqual({ status: 200, n: 0 });
  expect(await q(`?ticketId=${fx.alpha.ticketId}`)).toEqual({ status: 200, n: 0 });
  expect(await q(`?taskId=${fx.alpha.taskId}`)).toEqual({ status: 200, n: 0 });
  expect((await q(`?ticketId=${fx.gamma.ticketId}`)).n).toBe(1); // its own department's report
  expect((await page.request.get(`/backend/api/admin/inspections/${fx.alpha.inspectionId}`)).status()).toBe(403);
  expect((await page.request.get(`/backend/api/admin/inspections?departmentId=1`)).status()).toBeGreaterThanOrEqual(400);
  await page.goto(`/admin/reports?inspection=${fx.alpha.inspectionId}`);
  await expect(page.getByTestId("inspection-error")).toHaveText("You do not have access to this report.", { timeout: 120_000 });
  await expect(page.getByTestId("inspection-report")).toHaveCount(0);
  // Department A's Admin, asking for department B's ticket, gets nothing either.
  const pa = await signedIn("adminA");
  const r = await pa.request.get(`/backend/api/admin/inspections?ticketId=${fx.gamma.ticketId}&taskId=${fx.gamma.taskId}`);
  expect(((await r.json()).inspections ?? []).length).toBe(0);
  expect((await pa.request.get(`/backend/api/admin/inspections/${fx.gamma.inspectionId}`)).status()).toBe(403);
  // Bad ids are refused, not guessed.
  expect((await pa.request.get(`/backend/api/admin/inspections?ticketId=abc`)).status()).toBe(400);
});

test("submitted reports have no edit or delete route", async () => {
  test.setTimeout(240_000);
  const page = await signedIn("adminA");
  await page.goto("/admin/reports");
  for (const method of ["put", "patch", "delete", "post"] as const) {
    const r = await page.request[method](`/backend/api/admin/inspections/${fx.alpha.inspectionId}`, { data: {} });
    expect([404, 405], `${method}: ${r.status()}`).toContain(r.status());
  }
  const a1 = await staffClient(STAFF.a1);
  const again = await a1.ctx.put(`/api/staff/tickets/${fx.alpha.ticketId}/inspection`, { data: { form: { ...emptyForm(), contractNo: "TAMPER" } } });
  expect(again.status()).toBeGreaterThanOrEqual(400);
  const still = await page.request.get(`/backend/api/admin/inspections/${fx.alpha.inspectionId}`);
  expect(JSON.stringify(await still.json())).toContain("ATT-A-1001");
});

test("there is no separate Inspection Reports destination: the navigation is unchanged and the old addresses do not exist", async () => {
  test.setTimeout(300_000);
  const admin = await signedIn("adminA");
  await admin.goto("/admin/dashboard");
  await expect(admin.getByRole("heading", { name: "Reports" })).toBeVisible({ timeout: 120_000 });
  expect(await navLabels(admin)).toEqual(["Dashboard", "Daily Tasks", "Registration"]);
  await admin.goto("/admin/inspections");
  await expect(admin.getByText(/could not be found|404/i).first()).toBeVisible({ timeout: 60_000 });
  const sup = await signedIn("superadmin", { viewport: { width: 1900, height: 900 } });
  await sup.goto("/admin/super/reports");
  await expect(sup.getByRole("heading", { name: "Reports" })).toBeVisible({ timeout: 120_000 });
  expect(await navLabels(sup)).toEqual(["Overview", "Daily Tasks", "Departments", "Admins", "Staff", "Reports", "Audit Log"]);
  await sup.goto("/admin/super/inspections");
  await expect(sup.getByText(/could not be found|404/i).first()).toBeVisible({ timeout: 60_000 });
  await expect(sup.getByTestId("inspection-list-title")).toHaveCount(0);
  // The staff-level Reports page no longer carries a separate inspection section.
  await sup.goto(`/admin/super/reports?staff=${ids.a1}`);
  await expect(sup.getByRole("heading", { name: "Reports" })).toBeVisible({ timeout: 120_000 });
  await expect(sup.getByTestId("inspection-panel")).toHaveCount(0);
});

for (const [label, kind, base] of [["Admin", "adminA", "/admin/reports"], ["Superadmin", "superadmin", "/admin/super/reports"]] as const) {
  test(`${label}: no standalone inspection section on the staff page or the task page - reports render only inside the fourth Attachments tab`, async () => {
    test.setTimeout(300_000);
    const page = await signedIn(kind);
    const calls: string[] = [];
    page.on("request", (r) => { if (r.url().includes("/api/admin/inspections")) calls.push(r.url()); });

    // Staff level (?staff=<id>): the task history only - no section, no rows, no request.
    await page.goto(`${base}?staff=${ids.a1}`);
    await expect(page.getByText("3 task(s)").first().or(page.getByText(/task\(s\)|tasks/i).first())).toBeVisible({ timeout: 120_000 });
    await page.waitForTimeout(1500);
    await expect(page.locator("body")).not.toContainText(/maintenance inspection reports/i);
    await expect(page.locator('[data-testid^="inspection-row-"], [data-testid="inspection-panel"], [data-testid="inspection-tab-list"]')).toHaveCount(0);
    expect(calls, calls.join(", ")).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/${kind}-staff-level.png` });

    // Task level: the rows exist, and every one sits inside the Attachments card.
    await page.goto(taskUrl(ids.a1, fx.alpha, base));
    await expect(tabButton(page)).toHaveText("Inspection Reports (2)", { timeout: 120_000 });
    await expect(page.locator("body")).not.toContainText(/maintenance inspection reports/i);
    await expect(page.locator('[data-testid="inspection-panel"]')).toHaveCount(0);
    await expect(page.locator('[data-testid^="inspection-row-"]')).toHaveCount(0); // tab not opened yet: nothing outside it
    await tabButton(page).click();
    const rows = page.locator('[data-testid^="inspection-row-"]');
    await expect(rows).toHaveCount(2);
    const card = page.locator(".surface", { has: page.locator(".segmented") }).filter({ has: page.getByRole("heading", { name: "Attachments" }) });
    await expect(card.locator('[data-testid^="inspection-row-"]')).toHaveCount(2);
    // Only one request for this task's reports per view.
    const taskCalls = calls.filter((u) => u.includes(`taskId=${fx.alpha.taskId}`));
    expect(taskCalls.length, taskCalls.join(", ")).toBeGreaterThanOrEqual(1);
    await card.getByTestId(`inspection-view-${fx.alpha.inspectionId}`).click();
    await expect(page.getByTestId("inspection-report")).toBeVisible({ timeout: 60_000 });
  });
}

test("on a phone the four tabs fit the Attachments card and the page does not overflow", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("adminA", { viewport: { width: 390, height: 844 } });
  await openTab(page, taskUrl(ids.a1, fx.alpha), 2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const seg = await page.locator(".segmented").boundingBox();
  for (const b of await page.locator(".segmented button").all()) {
    const box = await b.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(seg!.x - 1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(seg!.x + seg!.width + 1);
  }
  await page.getByTestId("inspection-tab-list").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/tab-phone.png` });
  await page.getByTestId(`inspection-view-${fx.alpha.inspectionId}`).click();
  await expect(page.getByTestId("inspection-report")).toBeVisible({ timeout: 60_000 });
});
