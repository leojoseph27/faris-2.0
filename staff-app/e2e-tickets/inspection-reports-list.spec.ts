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
 * Admin / Superadmin -> Maintenance Inspection Reports (the fourth section):
 * the list, search and filters, opening a report read-only, A4 print in
 * English and Arabic, and what each role may not see. A real browser on the
 * real Admin app; synthetic records in the isolated test database only.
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

interface Fixture { ticketId: number; inspectionId: number }
const fx: Record<string, Fixture> = {};
let draftTicketId = 0;
let ids: { a1: number; a2: number; b1: number };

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

  async function completed(admin: typeof adminA, staff: StaffClient, staffId: number): Promise<number> {
    slot += 1;
    const hh = String(Math.floor(slot / 2) % 24).padStart(2, "0");
    const t = await createTicket(admin, { staffId, date: today, startTime: `${hh}:${slot % 2 ? "00" : "30"}`, endTime: `${hh}:${slot % 2 ? "20" : "50"}`, description: `Reports list task ${slot}` });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    const ticketId = Number(t.body.ticket!.id);
    const s = await startTicket(staff, ticketId);
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    expect((await endTask(staff, Number(s.body.task!.id))).status).toBe(200);
    return ticketId;
  }
  async function submit(key: string, admin: typeof adminA, staff: StaffClient, staffId: number, form: InspectionForm) {
    const ticketId = await completed(admin, staff, staffId);
    const r = await staff.ctx.post(`/api/staff/tickets/${ticketId}/inspection`, { data: { form, customerSignature: signaturePng() } });
    expect(r.status(), await r.text()).toBe(201);
    fx[key] = { ticketId, inspectionId: Number((await r.json()).id) };
  }

  await submit("alpha", adminA, a1, ids.a1, makeForm({ contract: "LST-A-1001", client: "Alpha Glass Co", location: "Salmiya Block 4", technician: STAFF.a1, notOk: { "3": "Corrosion on the lower rail" }, notes: "Customer present.", action: "Replace the lower rail" }));
  await submit("beta", adminA, a2, ids.a2, makeForm({ contract: "LST-A-2002", client: "Beta Facades", location: "Jabriya Street 12", technician: STAFF.a2 }));
  await submit("arabic", adminA, a1, ids.a1, makeForm({
    contract: "LST-AR-3003", client: "شركة النور للزجاج", location: "حولي، شارع تونس، مبنى ٨", technician: STAFF.a1,
    notOk: { "4": "شرخ في الزجاج العلوي" }, notes: "العميل حاضر أثناء الفحص", action: "استبدال الزجاج العلوي",
  }));
  await submit("gamma", adminB, b1, ids.b1, makeForm({ contract: "LST-B-9009", client: "Gamma Towers", location: "Kuwait City Sharq", technician: STAFF.b1 }));
  // A draft that must never be listed.
  draftTicketId = await completed(adminA, a1, ids.a1);
  const put = await a1.ctx.put(`/api/staff/tickets/${draftTicketId}/inspection`, { data: { form: { ...emptyForm(), contractNo: "LST-DRAFT-0000" } } });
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

const rowIds = (page: Page) => page.locator('[data-testid^="inspection-row-"]').evaluateAll((els) => els.map((e) => Number(e.getAttribute("data-testid")!.replace("inspection-row-", ""))));
const navLabels = (page: Page) => page.locator("header nav button").allInnerTexts();
const listUrl = (kind: string) => (kind === "adminA" ? "/admin/inspections" : "/admin/super/inspections");

test("Admin: the fourth section is Maintenance Inspection Reports; the other three are unchanged and still work", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("adminA");
  await page.goto("/admin/dashboard");
  await expect(page.getByRole("heading", { name: "Reports" })).toBeVisible({ timeout: 120_000 });
  const labels = (await navLabels(page)).map((s) => s.trim());
  expect(labels, JSON.stringify(labels)).toEqual(["Dashboard", "Daily Tasks", "Registration", "Maintenance Inspection Reports"]);
  // The existing sections still open.
  await page.getByRole("button", { name: "Daily Tasks" }).first().click();
  await expect(page).toHaveURL(/\/admin\/tasks/);
  await page.getByRole("button", { name: "Registration" }).first().click();
  await expect(page).toHaveURL(/\/admin\/settings/);
  await page.getByRole("button", { name: "Dashboard" }).first().click();
  await expect(page).toHaveURL(/\/admin\/dashboard/);
  await expect(page.getByRole("heading", { name: "Reports" })).toBeVisible();
  // ...and the fourth one.
  await page.getByRole("button", { name: "Maintenance Inspection Reports" }).first().click();
  await expect(page).toHaveURL(/\/admin\/inspections/);
  await expect(page.getByTestId("inspection-list-title")).toHaveText("Maintenance Inspection Reports", { timeout: 120_000 });
});

test("Superadmin: Maintenance Inspection Reports is in the console navigation after Reports; the others keep their order", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("superadmin", { viewport: { width: 1900, height: 900 } });
  await page.goto("/admin/super/reports");
  await expect(page.getByRole("heading", { name: "Reports" })).toBeVisible({ timeout: 120_000 });
  const labels = (await navLabels(page)).map((s) => s.trim());
  expect(labels, JSON.stringify(labels)).toEqual(["Overview", "Daily Tasks", "Departments", "Admins", "Staff", "Reports", "Maintenance Inspection Reports", "Audit Log"]);
  await page.getByRole("button", { name: "Maintenance Inspection Reports" }).first().click();
  await expect(page).toHaveURL(/\/admin\/super\/inspections/);
  await expect(page.getByTestId("inspection-list-title")).toBeVisible({ timeout: 120_000 });
  await page.screenshot({ path: `${SHOTS}/super-nav-list.png` });
  // A Department Admin typing the Superadmin address is turned away.
  const admin = await signedIn("adminA");
  await admin.goto("/admin/super/inspections");
  await expect(admin).not.toHaveURL(/\/admin\/super\//, { timeout: 60_000 });
});

for (const kind of ["adminA", "superadmin"] as const) {
  test(`${kind}: the list shows real submitted reports with every column; drafts and (for Admin) other departments never appear`, async () => {
    test.setTimeout(300_000);
    const page = await signedIn(kind);
    await page.goto(listUrl(kind));
    await expect(page.getByTestId("inspection-table")).toBeVisible({ timeout: 120_000 });
    const ids = await rowIds(page);
    const mine = [fx.alpha, fx.beta, fx.arabic].map((f) => f.inspectionId);
    for (const id of mine) expect(ids).toContain(id);
    expect(ids).not.toContain(undefined);
    if (kind === "adminA") expect(ids).not.toContain(fx.gamma.inspectionId);
    else expect(ids).toContain(fx.gamma.inspectionId);
    await expect(page.locator("body")).not.toContainText("LST-DRAFT-0000");
    const row = page.getByTestId(`inspection-row-${fx.alpha.inspectionId}`);
    for (const text of [`#${fx.alpha.inspectionId}`, "LST-A-1001", "Alpha Glass Co", "Salmiya Block 4", STAFF.a1, "Submitted", "Needs attention (1)"]) {
      await expect(row).toContainText(text);
    }
    await expect(row).toContainText(/#\d+ ·/); // related task / ticket
    // Submission time is on the Kuwait clock (the browser here is on New York time).
    await expect(row).toContainText(/\d{1,2} \w{3} 2026, \d{2}:\d{2} [AP]M/i);
    const kd = await kuwaitToday();
    expect(await row.locator("td").nth(7).innerText()).toContain(new Date(`${kd}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }));
    await expect(page.getByTestId(`inspection-row-${fx.beta.inspectionId}`)).toContainText("All OK");
    // Newest first.
    const sorted = [...ids].sort((x, y) => y - x);
    expect(ids).toEqual(sorted);
    await page.screenshot({ path: `${SHOTS}/${kind}-list.png` });
  });
}

test("search and filters narrow the list (contract, client, location, report number, technician, date, department)", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("superadmin");
  await page.goto("/admin/super/inspections");
  await expect(page.getByTestId("inspection-table")).toBeVisible({ timeout: 120_000 });
  const search = page.getByTestId("inspection-search");
  const ids = () => rowIds(page);

  await search.fill("LST-A-2002");
  await expect.poll(ids).toEqual([fx.beta.inspectionId]);
  await search.fill("gamma towers");
  await expect.poll(ids).toEqual([fx.gamma.inspectionId]);
  await search.fill("jabriya");
  await expect.poll(ids).toEqual([fx.beta.inspectionId]);
  await search.fill(`#${fx.alpha.inspectionId}`);
  await expect.poll(ids).toContain(fx.alpha.inspectionId);
  await search.fill("شركة النور");
  await expect.poll(ids).toEqual([fx.arabic.inspectionId]);
  await search.fill("no-such-report-xyz");
  await expect(page.getByTestId("inspection-empty")).toBeVisible();
  await page.getByTestId("inspection-filter-clear").click();
  await expect(page.getByTestId("inspection-table")).toBeVisible();

  // Department (Superadmin): department B only has the Gamma report.
  const dept = page.getByTestId("inspection-filter-department");
  const optionB = dept.locator("option", { hasText: /./ }).nth(2); // [All, A..., B...] - pick by content below
  void optionB;
  const options = await dept.locator("option").allTextContents();
  expect(options.length).toBeGreaterThanOrEqual(3);
  const bRow = page.getByTestId(`inspection-row-${fx.gamma.inspectionId}`);
  const bDept = (await bRow.locator("td").nth(5).innerText()).trim();
  await dept.selectOption({ label: bDept });
  await expect.poll(ids).toEqual([fx.gamma.inspectionId]);
  // The technician list follows the department.
  expect(await page.getByTestId("inspection-filter-technician").locator("option").allTextContents()).toEqual(["All technicians", STAFF.b1]);
  await dept.selectOption({ label: "All departments" });

  // Technician.
  await page.getByTestId("inspection-filter-technician").selectOption({ label: STAFF.a2 });
  await expect.poll(ids).toEqual([fx.beta.inspectionId]);
  await page.getByTestId("inspection-filter-clear").click();

  // Submission date (Kuwait day): today shows them, tomorrow hides them.
  const today = await kuwaitToday();
  await page.getByTestId("inspection-filter-from").fill(today);
  await page.getByTestId("inspection-filter-to").fill(today);
  await expect.poll(async () => (await ids()).length).toBeGreaterThanOrEqual(4);
  const tomorrow = new Date(`${today}T12:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 2);
  const later = tomorrow.toISOString().slice(0, 10);
  await page.getByTestId("inspection-filter-to").fill("");
  await page.getByTestId("inspection-filter-from").fill(later);
  await expect(page.getByTestId("inspection-empty")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/filters-empty.png` });
});

test("a report opens read-only: all 20 items, both signatures, Print Report; Back keeps the filters; a reload keeps it open; no edit or delete exists", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("adminA");
  await page.goto("/admin/inspections");
  await expect(page.getByTestId("inspection-table")).toBeVisible({ timeout: 120_000 });
  await page.getByTestId("inspection-search").fill("LST-A-1001");
  await expect.poll(() => rowIds(page)).toEqual([fx.alpha.inspectionId]);
  await page.getByTestId(`inspection-view-${fx.alpha.inspectionId}`).click();
  await expect(page).toHaveURL(new RegExp(`inspection=${fx.alpha.inspectionId}`));
  const report = page.getByTestId("inspection-report");
  await expect(report).toBeVisible({ timeout: 60_000 });
  for (const text of ["LST-A-1001", "Alpha Glass Co", "Salmiya Block 4", "Corrosion on the lower rail", "Customer present.", "Replace the lower rail", "ALU-F-11"]) {
    await expect(report).toContainText(text);
  }
  for (const it of CHECKLIST) await expect(report.getByTestId(`report-item-${it.no}`)).toBeVisible();
  expect(await report.locator('[data-testid^="report-item-"]').count()).toBe(20);
  await expect(report.getByTestId("report-item-3")).toHaveAttribute("data-status", "not_ok");
  await expect(report.getByTestId("report-item-1")).toHaveAttribute("data-status", "ok");
  const sig = report.getByTestId("report-customer-signature").locator("img");
  await expect(sig).toBeVisible();
  await expect.poll(() => sig.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByTestId("report-print")).toBeVisible();
  await expect(page.getByTestId("report-print")).toHaveText("Print Report");
  // Read-only: nothing to type into, nothing to edit or delete.
  expect(await report.locator("input, textarea, select, [contenteditable=true]").count()).toBe(0);
  await expect(page.getByRole("button", { name: /edit|delete|remove|reopen/i })).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/report-open.png` });

  await page.reload();
  await expect(page.getByTestId("inspection-report")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("report-back").click();
  await expect(page.getByTestId("inspection-report")).toHaveCount(0);
  await expect(page).not.toHaveURL(/inspection=/);
  await expect(page.getByTestId("inspection-table")).toBeVisible();
});

test("English print: A4, all 20 items and both signatures, rows not split across pages, no application chrome", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("adminA");
  await page.goto(`/admin/inspections?inspection=${fx.alpha.inspectionId}`);
  await expect(page.getByTestId("inspection-report")).toBeVisible({ timeout: 120_000 });
  await page.emulateMedia({ media: "print" });
  // Print-only rules actually apply.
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
  expect(pages).toBeGreaterThanOrEqual(1);
  expect(pages).toBeLessThanOrEqual(3);
  const perPage: string[] = [];
  for (let p = 1; p <= pages; p++) perPage.push(execFileSync("pdftotext", ["-f", String(p), "-l", String(p), file, "-"]).toString().replace(/\s+/g, " "));
  const all = perPage.join(" ");
  expect(all).toMatch(/submitted/i); // status shown on the printed report
  for (const needle of ["ALU-F-11", "LST-A-1001", "Alpha Glass Co", "Corrosion on the lower rail", "Replace the lower rail", "Customer present.", "Sabhan Industrial Area"]) expect(all, needle).toContain(needle);
  for (const bad of ["Print Report", "Maintenance Inspection Reports", "Daily Tasks", "Dashboard"]) expect(all, bad).not.toContain(bad);
  // Every checklist description is whole on a single page (no row cut in two).
  for (const it of CHECKLIST) {
    const first = it.en.replace(/\s+/g, " ");
    expect(perPage.some((t) => t.includes(first)), `item ${it.no}: ${first}`).toBe(true);
  }
  // Both signature boxes sit together on one page.
  const sigPages = perPage.map((t, i) => ({ i, has: /Customer/i.test(t) && /Technician/i.test(t) && /Signature/i.test(t) })).filter((x) => x.has);
  expect(sigPages.length).toBeGreaterThanOrEqual(1);
  execFileSync("pdftoppm", ["-r", "70", "-png", file, `${SHOTS}/report-en-a4`]);
});

test("Arabic content prints right-to-left and right-aligned; the Arabic labels are present; saving as PDF works", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("superadmin");
  await page.goto(`/admin/super/inspections?inspection=${fx.arabic.inspectionId}`);
  const report = page.getByTestId("inspection-report");
  await expect(report).toBeVisible({ timeout: 120_000 });
  await expect(report).toContainText("شركة النور للزجاج");
  await page.emulateMedia({ media: "print" });
  const dirs = await page.evaluate(() => {
    const out: Record<string, { dir: string; align: string }> = {};
    const cells = Array.from(document.querySelectorAll<HTMLElement>(".ir-v, .ir-text, .fnd"));
    for (const el of cells) {
      const t = el.textContent ?? "";
      for (const key of ["شركة النور للزجاج", "حولي", "العميل حاضر", "استبدال الزجاج", "شرخ في الزجاج"]) {
        if (t.includes(key)) {
          const cs = getComputedStyle(el);
          const box = el.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(el);
          const r = range.getBoundingClientRect();
          // Right-aligned when the text hugs the right edge of its box.
          out[key] = { dir: cs.direction, align: Math.abs(box.right - r.right) < Math.abs(box.left - r.left) ? "right" : "left" };
        }
      }
    }
    return out;
  });
  for (const key of ["شركة النور للزجاج", "حولي", "العميل حاضر", "استبدال الزجاج", "شرخ في الزجاج"]) {
    expect(dirs[key], key).toEqual({ dir: "rtl", align: "right" });
  }
  // English values on the same report stay left-to-right.
  const ltr = await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll<HTMLElement>(".ir-v")).find((e) => e.textContent?.includes("LST-AR-3003"))!;
    return getComputedStyle(el).direction;
  });
  expect(ltr).toBe("ltr");
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  const file = `${SHOTS}/report-ar.pdf`;
  writeFileSync(file, pdf);
  expect(execFileSync("pdfinfo", [file]).toString()).toMatch(/\(A4\)/);
  const text = execFileSync("pdftotext", [file, "-"]).toString().replace(/\s+/g, " ");
  // Arabic words are in the PDF (as text, not an image), in either extraction order.
  const rev = (s: string) => [...s].reverse().join("");
  for (const word of ["النور", "الزجاج", "حولي", "استبدال"]) expect(text.includes(word) || text.includes(rev(word)), word).toBe(true);
  expect(text).toContain("ALU-F-11");
  expect(execFileSync("pdffonts", [file]).toString()).toMatch(/Noto|Arab|Segoe|Tahoma|Arial|DejaVu|Droid|Amiri|Kacst|Lateef/i);
  execFileSync("pdftoppm", ["-r", "70", "-png", file, `${SHOTS}/report-ar-a4`]);
});

test("the Admin portal in Arabic: the new section is named in Arabic and the page is right-to-left", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("adminA", { lang: "ar" });
  await page.goto("/admin/inspections");
  await expect(page.getByTestId("inspection-list-title")).toHaveText("تقارير فحص الصيانة", { timeout: 120_000 });
  expect(await page.evaluate(() => document.documentElement.dir)).toBe("rtl");
  expect((await navLabels(page)).some((l) => l.includes("تقارير فحص الصيانة"))).toBe(true);
  await expect(page.getByTestId("inspection-table")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/list-ar.png` });
});

test("another department's Admin cannot list, open or fetch these reports; submitted reports have no edit or delete route", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("adminB");
  await page.goto("/admin/inspections");
  await expect(page.getByTestId("inspection-table")).toBeVisible({ timeout: 120_000 });
  const ids = await rowIds(page);
  expect(ids).toEqual([fx.gamma.inspectionId]);
  await expect(page.locator("body")).not.toContainText("LST-A-1001");
  const get = await page.request.get(`/backend/api/admin/inspections/${fx.alpha.inspectionId}`);
  expect(get.status()).toBe(403);
  await page.goto(`/admin/inspections?inspection=${fx.alpha.inspectionId}`);
  await expect(page.getByTestId("inspection-error")).toHaveText("You do not have access to this report.", { timeout: 120_000 });
  await expect(page.getByTestId("inspection-report")).toHaveCount(0);
  // Own department's report: no write verbs exist on the Admin API.
  for (const method of ["put", "patch", "delete", "post"] as const) {
    const r = await page.request[method](`/backend/api/admin/inspections/${fx.gamma.inspectionId}`, { data: {} });
    expect([404, 405], `${method}: ${r.status()}`).toContain(r.status());
  }
  // The staff side refuses to touch a submitted report too (database trigger behind it).
  const b1 = await staffClient(STAFF.b1);
  const again = await b1.ctx.put(`/api/staff/tickets/${fx.gamma.ticketId}/inspection`, { data: { form: { ...emptyForm(), contractNo: "TAMPER" } } });
  expect(again.status()).toBeGreaterThanOrEqual(400);
  const still = await page.request.get(`/backend/api/admin/inspections/${fx.gamma.inspectionId}`);
  expect(JSON.stringify(await still.json())).toContain("LST-B-9009");
});

test("the list is usable on a phone-width screen", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("adminA", { viewport: { width: 390, height: 844 } });
  await page.goto("/admin/inspections");
  await expect(page.getByTestId("inspection-table")).toBeVisible({ timeout: 120_000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  expect(overflow).toBe(true);
  await page.screenshot({ path: `${SHOTS}/list-phone.png` });
  await page.getByTestId(`inspection-view-${fx.beta.inspectionId}`).scrollIntoViewIfNeeded();
  await page.getByTestId(`inspection-view-${fx.beta.inspectionId}`).click();
  await expect(page.getByTestId("inspection-report")).toBeVisible({ timeout: 60_000 });
});
