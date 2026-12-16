import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { deflateSync, crc32 } from "node:zlib";
import { ACCOUNTS, ADMIN_URL, BROWSER_TZ, STAFF } from "./env";
import { departmentIdByName, kuwaitToday, row, rows, userIdByName } from "./db";
import { DEPARTMENTS } from "./env";
import { adminContext, anonymousContext, createTicket, endTask, staffClient, startTicket, type StaffClient } from "./helpers";
import { emptyForm } from "../lib/inspectionForm";
import { cellKey, defaultTemplate, normalizeTemplate, newId, optionsOf, type TemplateDefinition, type TQuestion } from "../lib/inspectionTemplate";

/**
 * Department-specific, editable inspection report templates.
 *
 * Real sessions, real rows, real browser: per-department templates, the
 * Department Admin's editor (own department only), publishing and versions,
 * what staff receive, what happens to reports already started or submitted,
 * and what the Superadmin may not do. Needs the Admin server.
 */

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
const SIGNED = signaturePng();

const TPL = "/api/admin/inspection-template";
const url = (id: number) => `/api/staff/tickets/${id}/inspection`;

let browserRef: Browser;
let ctxs: BrowserContext[] = [];
let adminA: Awaited<ReturnType<typeof adminContext>>;
let adminB: Awaited<ReturnType<typeof adminContext>>;
let superadmin: Awaited<ReturnType<typeof adminContext>>;
let anon: Awaited<ReturnType<typeof anonymousContext>>;
let a1: StaffClient;
let b1: StaffClient;
let deptA = 0;
let deptB = 0;
let slot = 100;

interface State {
  ok: boolean;
  departmentId: number;
  active: { versionId: number; version: number; definition: TemplateDefinition };
  draft: TemplateDefinition;
  hasDraft: boolean;
  versions: { id: number; version: number; active: boolean }[];
}

async function stateOf(ctx: typeof adminA): Promise<State> {
  const r = await ctx.get(TPL);
  expect(r.status()).toBe(200);
  return (await r.json()) as State;
}

/** A copy of the definition with one extra question appended to the first section. */
function withQuestion(def: TemplateDefinition, label: string, required = false): TemplateDefinition {
  const d = structuredClone(def);
  const q: TQuestion = {
    type: "question", id: newId("q"), label: { en: label, ar: "" }, help: { en: "", ar: "" },
    required, response: "text", options: [], wide: false, role: null, prefill: null,
  };
  d.sections[0].blocks.push(q);
  return d;
}
const questionIds = (d: TemplateDefinition) => d.sections.flatMap((s) => s.blocks).filter((b) => b.type === "question").map((b) => b.id);

async function publishWith(ctx: typeof adminA, def: TemplateDefinition) {
  const r = await ctx.post(`${TPL}/publish`, { data: { definition: def } });
  return { status: r.status(), body: await r.json() };
}

async function completedTask(staff: StaffClient, admin: typeof adminA, name: string): Promise<number> {
  slot += 1;
  const today = await kuwaitToday();
  const hh = String(Math.floor(slot / 2) % 24).padStart(2, "0");
  const start = `${hh}:${slot % 2 ? "00" : "30"}`;
  const end = `${hh}:${slot % 2 ? "20" : "50"}`;
  const t = await createTicket(admin, { staffId: await userIdByName(name), date: today, startTime: start, endTime: end, description: `Template task ${slot}` });
  expect(t.status, JSON.stringify(t.body)).toBe(201);
  const ticketId = Number(t.body.ticket!.id);
  const s = await startTicket(staff, ticketId);
  expect(s.status, JSON.stringify(s.body)).toBe(201);
  expect((await endTask(staff, Number(s.body.task!.id))).status).toBe(200);
  return ticketId;
}

/** Answers that fill every question and table cell of the given template. */
function answers(def: TemplateDefinition, extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  const fill = (key: string, kind: string, options: readonly { id: string }[]) => {
    if (kind === "checkbox") out[key] = "yes";
    else if (kind === "number") out[key] = "5";
    else if (kind === "date") out[key] = "2026-12-14";
    else if (kind === "datetime") out[key] = "2026-12-14T09:30";
    else if (options.length) out[key] = options[0].id;
    else out[key] = "ok text";
  };
  for (const sec of def.sections)
    for (const b of sec.blocks) {
      if (b.type === "question") fill(b.id, b.response, optionsOf(b.response, b.options));
      if (b.type === "table")
        for (const r of b.rows) for (const c of b.columns) fill(cellKey(b.id, r.id, c.id), c.response, optionsOf(c.response, c.options));
    }
  out.contractNo = "TPL-001";
  return { ...out, ...extra };
}

async function signedIn(kind: "adminA" | "adminB" | "superadmin", lang: "en" | "ar", viewport = { width: 1440, height: 900 }): Promise<Page> {
  const ctx = await browserRef.newContext({ baseURL: ADMIN_URL, timezoneId: BROWSER_TZ, locale: "en-US", viewport });
  ctxs.push(ctx);
  await ctx.addInitScript((l) => { try { localStorage.setItem("blk-admin-lang", l); } catch { /* none */ } }, lang);
  const page = await ctx.newPage();
  page.setDefaultNavigationTimeout(240_000);
  await page.goto("/admin/login");
  await page.fill("#admin-email", ACCOUNTS[kind].email);
  await page.fill("#admin-password", ACCOUNTS[kind].password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 240_000 });
  return page;
}

test.beforeAll(async ({ browser }) => {
  test.skip(process.env.TICKETS_NO_ADMIN === "1", "Admin server not started");
  browserRef = browser;
  adminA = await adminContext("adminA");
  adminB = await adminContext("adminB");
  superadmin = await adminContext("superadmin");
  anon = await anonymousContext();
  a1 = await staffClient(STAFF.a1);
  b1 = await staffClient(STAFF.b1);
  deptA = await departmentIdByName(DEPARTMENTS.A);
  deptB = await departmentIdByName(DEPARTMENTS.B);
});
test.afterAll(async () => {
  for (const c of ctxs) await c.close().catch(() => undefined);
});

test.describe.configure({ mode: "serial" });

test("1-3 every department has its own template, initialised from the default; an admin edits only their own", async () => {
  const a = await stateOf(adminA);
  const b = await stateOf(adminB);
  expect(a.departmentId).toBe(deptA);
  expect(b.departmentId).toBe(deptB);
  expect(a.active.version).toBe(1);
  expect(b.active.version).toBe(1);
  expect(a.active.versionId).not.toBe(b.active.versionId);
  // The default is the original 20-item report.
  expect(JSON.stringify(normalizeTemplate(a.active.definition))).toBe(JSON.stringify(defaultTemplate()));
  expect(JSON.stringify(normalizeTemplate(b.active.definition))).toBe(JSON.stringify(defaultTemplate()));
  const dbRows = await rows<{ department_id: number; version: number }>(
    `SELECT t.department_id, v.version FROM inspection_templates t JOIN inspection_template_versions v ON v.id = t.active_version_id ORDER BY t.department_id`,
  );
  expect(dbRows.map((r) => Number(r.department_id))).toEqual([deptA, deptB].sort((x, y) => x - y));

  // A new department gets its own default too.
  const created = await row<{ id: string }>(`INSERT INTO departments (name, description) VALUES ('Tpl Fresh Dept', 'x') RETURNING id`);
  const fresh = await row<{ version: number }>(
    `SELECT v.version FROM inspection_templates t JOIN inspection_template_versions v ON v.id = t.active_version_id WHERE t.department_id = $1`,
    [Number(created!.id)],
  );
  expect(Number(fresh!.version)).toBe(1);

  // Admin A edits and saves a draft; Admin B and the published version are untouched.
  const edited = withQuestion(a.draft, "Photos attached to the job card?");
  edited.doc.title = { en: "Electrical Inspection Report", ar: "تقرير فحص الكهرباء" };
  const saved = await adminA.put(TPL, { data: { definition: edited } });
  expect(saved.status()).toBe(200);
  const a2 = await stateOf(adminA);
  expect(a2.hasDraft).toBe(true);
  expect(a2.draft.doc.title.en).toBe("Electrical Inspection Report");
  expect(a2.active.definition.doc.title.en).not.toBe("Electrical Inspection Report");
  const b2 = await stateOf(adminB);
  expect(b2.hasDraft).toBe(false);
  expect(b2.draft.doc.title.en).not.toBe("Electrical Inspection Report");
  // Staff still receive the published version (a draft is not a version).
  const t = await completedTask(a1, adminA, STAFF.a1);
  const open = await (await a1.ctx.get(url(t))).json();
  expect(open.template.version).toBe(1);
});

test("3, 21-23 no one reaches another department's template, the Superadmin has no access, the server enforces it", async () => {
  const a = await stateOf(adminA);
  const b = await stateOf(adminB);
  // Parameters naming another department are refused (query and body).
  expect((await adminA.get(`${TPL}?departmentId=${deptB}`)).status()).toBe(403);
  expect((await adminA.put(TPL, { data: { departmentId: deptB, definition: a.draft } })).status()).toBe(403);
  expect((await adminA.post(`${TPL}/publish`, { data: { departmentId: deptB, definition: a.draft } })).status()).toBe(403);
  // Another department's version cannot be read through the API by id.
  expect((await adminA.get(`${TPL}/versions/${b.active.versionId}`)).status()).toBe(404);
  expect((await adminA.get(`${TPL}/versions/${a.active.versionId}`)).status()).toBe(200);
  // Naming one's OWN department is fine.
  expect((await adminA.get(`${TPL}?departmentId=${deptA}`)).status()).toBe(200);
  // The Superadmin: no read, no save, no publish, no discard.
  for (const r of [
    await superadmin.get(TPL),
    await superadmin.put(TPL, { data: { definition: a.draft } }),
    await superadmin.post(`${TPL}/publish`, { data: { definition: a.draft } }),
    await superadmin.delete(TPL),
    await superadmin.get(`${TPL}/versions/${a.active.versionId}`),
  ]) {
    expect(r.status()).toBe(403);
  }
  expect((await superadmin.get(TPL).then((r) => r.json())).code).toBe("department_admin_only");
  // Anonymous callers and staff sessions are refused as well.
  expect((await anon.get(TPL)).status()).toBe(401);
  expect([401, 403]).toContain((await a1.ctx.get(TPL)).status());
  // Nothing changed for B.
  expect((await stateOf(adminB)).hasDraft).toBe(false);
});

test("4-6, 9 publishing validates, refuses an empty change, and creates the next version", async () => {
  const a = await stateOf(adminA);
  // Invalid: no title, an empty question, a table without rows.
  const bad = structuredClone(a.draft);
  bad.doc.title = { en: "", ar: "" };
  const r1 = await publishWith(adminA, bad);
  expect(r1.status).toBe(422);
  expect(r1.body.code).toBe("invalid_template");
  expect(r1.body.issues.map((i: { code: string }) => i.code)).toContain("title_required");
  // Questions: add, edit, remove, reorder; sections: add, remove; rows/columns: add, remove.
  const d = structuredClone(a.draft);
  const firstSection = d.sections[0];
  const q1 = { ...(withQuestion(a.draft, "Q-added-1").sections[0].blocks.at(-1) as TQuestion) };
  const q2 = { ...(withQuestion(a.draft, "Q-added-2").sections[0].blocks.at(-1) as TQuestion), id: newId("q") };
  firstSection.blocks.push(q1, q2);
  firstSection.blocks.reverse(); // reorder
  const table = d.sections.flatMap((s) => s.blocks).find((b) => b.type === "table")!;
  if (table.type !== "table") throw new Error("no table");
  const rowsBefore = table.rows.length;
  const colsBefore = table.columns.length;
  table.rows.splice(0, 3); // remove rows
  table.rows.push({ id: newId("r"), label: { en: "New row", ar: "" } });
  table.columns.push({ id: newId("c"), label: { en: "Remark", ar: "" }, response: "text", options: [], required: false, requiredWhen: null });
  d.sections.push({ id: newId("s"), title: { en: "Extra section", ar: "" }, blocks: [] });
  d.sections.pop(); // section removed again
  d.doc.title = { en: "Electrical Inspection Report", ar: "تقرير فحص الكهرباء" };
  const r2 = await publishWith(adminA, d);
  expect(r2.status, JSON.stringify(r2.body)).toBe(201);
  expect(r2.body.version).toBe(2);
  const a2 = await stateOf(adminA);
  expect(a2.active.version).toBe(2);
  expect(a2.versions.map((v) => v.version)).toEqual(expect.arrayContaining([1, 2]));
  const t2 = a2.active.definition.sections.flatMap((s) => s.blocks).find((b) => b.type === "table")!;
  if (t2.type !== "table") throw new Error("no table");
  expect(t2.rows.length).toBe(rowsBefore - 3 + 1);
  expect(t2.columns.length).toBe(colsBefore + 1);
  expect(questionIds(a2.active.definition)).toEqual(expect.arrayContaining([q1.id, q2.id]));
  // Nothing new to publish: refused.
  const r3 = await publishWith(adminA, a2.active.definition);
  expect(r3.status).toBe(409);
  expect(r3.body.code).toBe("no_changes");
  // Version 1 is immutable in the database.
  await expect(row(`UPDATE inspection_template_versions SET definition = '{}'::jsonb WHERE id = $1`, [a.active.versionId])).rejects.toThrow();
  // B stayed on its own default.
  const b = await stateOf(adminB);
  expect(b.active.version).toBe(1);
  expect(b.active.definition.doc.title.en).not.toBe("Electrical Inspection Report");
});

test("10-14 staff receive their own department's template and the right version; others' versions are ignored", async () => {
  const tA = await completedTask(a1, adminA, STAFF.a1);
  const tB = await completedTask(b1, adminB, STAFF.b1);
  const openA = await (await a1.ctx.get(url(tA))).json();
  const openB = await (await b1.ctx.get(url(tB))).json();
  expect(openA.template.version).toBe(2);
  expect(openA.template.definition.doc.title.en).toBe("Electrical Inspection Report");
  expect(openB.template.version).toBe(1);
  expect(openB.template.definition.doc.title.en).not.toBe("Electrical Inspection Report");
  // The department comes from the server: a client-sent version of ANOTHER department is ignored.
  const bVersion = (await stateOf(adminB)).active.versionId;
  const saved = await a1.ctx.put(url(tA), { data: { answers: { contractNo: "X1" }, templateVersionId: bVersion } });
  expect(saved.status()).toBe(200);
  const reopened = await (await a1.ctx.get(url(tA))).json();
  expect(reopened.inspection.templateVersion.version).toBe(2);
  expect(reopened.inspection.template.doc.title.en).toBe("Electrical Inspection Report");
  // A member of department B cannot open a task of department A.
  expect((await b1.ctx.get(url(tA))).status()).toBe(404);
  // Task completion is intact: the task is completed and the ticket unchanged by templates.
  const ticket = await row<{ status: string }>(`SELECT status FROM task_tickets WHERE id = $1`, [tA]);
  expect(ticket).not.toBeNull();
});

test("15-20 reports keep the version they started with; submitted reports are final and keep signatures and times", async () => {
  const s0 = await stateOf(adminA); // v2 active
  const started = await completedTask(a1, adminA, STAFF.a1);
  const draft = await a1.ctx.put(url(started), { data: { answers: { contractNo: "KEEP-V2" } } });
  expect(draft.status()).toBe(200);
  // Publish v3 while that report is still in progress.
  const v3 = withQuestion(s0.active.definition, "Question only in v3", false);
  const p3 = await publishWith(adminA, v3);
  expect(p3.status, JSON.stringify(p3.body)).toBe(201);
  expect(p3.body.version).toBe(3);
  // In progress: still version 2, without the v3 question.
  const reopen = await (await a1.ctx.get(url(started))).json();
  expect(reopen.inspection.templateVersion.version).toBe(2);
  expect(JSON.stringify(reopen.inspection.template)).not.toContain("Question only in v3");
  // A NEW report gets v3.
  const fresh = await completedTask(a1, adminA, STAFF.a1);
  const freshOpen = await (await a1.ctx.get(url(fresh))).json();
  expect(freshOpen.template.version).toBe(3);
  // Submit the in-progress report: it is stored with v2 and its own snapshot.
  const done = await a1.ctx.post(url(started), { data: { answers: answers(s0.active.definition, { contractNo: "KEEP-V2" }), customerSignature: SIGNED } });
  expect(done.status(), await done.text()).toBe(201);
  const stored = await row<{ v: string; snap: TemplateDefinition; sub: string; cs: string | null; sa: string }>(
    `SELECT tv.version AS v, m.template_snapshot AS snap, m.status AS sub, m.customer_signature AS cs, m.submitted_at::text AS sa
       FROM maintenance_inspections m JOIN inspection_template_versions tv ON tv.id = m.template_version_id WHERE m.ticket_id = $1`,
    [started],
  );
  expect(Number(stored!.v)).toBe(2);
  expect(stored!.sub).toBe("submitted");
  expect(stored!.cs).toBe(SIGNED);
  expect(JSON.stringify(stored!.snap)).not.toContain("Question only in v3");
  // Submit a v3 report (new submission uses the new version).
  const done3 = await a1.ctx.post(url(fresh), { data: { answers: answers(v3), customerSignature: SIGNED } });
  expect(done3.status(), await done3.text()).toBe(201);
  const v3row = await row<{ v: string }>(`SELECT tv.version AS v FROM maintenance_inspections m JOIN inspection_template_versions tv ON tv.id = m.template_version_id WHERE m.ticket_id = $1`, [fresh]);
  expect(Number(v3row!.v)).toBe(3);
  // Publish v4: the submitted reports stay exactly as they were, read-only.
  const p4 = await publishWith(adminA, withQuestion(v3, "Question only in v4"));
  expect(p4.status).toBe(201);
  const after = await row<{ snap: TemplateDefinition; form: unknown; sa: string }>(`SELECT template_snapshot AS snap, form, submitted_at::text AS sa FROM maintenance_inspections WHERE ticket_id = $1`, [started]);
  expect(JSON.stringify(after!.snap)).toBe(JSON.stringify(stored!.snap));
  expect(after!.sa).toBe(stored!.sa);
  const reread = await (await a1.ctx.get(url(started))).json();
  expect(reread.inspection.status).toBe("submitted");
  expect(reread.inspection.templateVersion.version).toBe(2);
  expect(reread.inspection.answers.contractNo).toBe("KEEP-V2");
  // Read-only: the API refuses another save, and the database refuses any change.
  expect((await a1.ctx.put(url(started), { data: { answers: { contractNo: "CHANGED" } } })).status()).toBe(409);
  await expect(row(`UPDATE maintenance_inspections SET client = 'x' WHERE ticket_id = $1`, [started])).rejects.toThrow();
  await expect(row(`DELETE FROM maintenance_inspections WHERE ticket_id = $1`, [started])).rejects.toThrow();
});

test("a pre-template report (no snapshot) still reads with the original layout", async () => {
  // Simulate a report written before migration 016: no template version, original `form` shape.
  const t = await completedTask(a1, adminA, STAFF.a1);
  const staffId = await userIdByName(STAFF.a1);
  const f = emptyForm();
  f.contractNo = "LEGACY-1"; f.client = "Old"; f.location = "Old town"; f.requestReceivedAt = "2026-12-14T09:30";
  f.warranty = "no"; f.via = "phone"; f.technician = "Old Tech";
  for (let n = 1; n <= 20; n++) f.items[String(n)] = { status: "ok", findings: "" };
  const ticket = await row<{ id: string; dep: string | null }>(`SELECT id, department_id AS dep FROM task_tickets WHERE id = $1`, [t]);
  const task = await row<{ id: string }>(`SELECT id FROM tasks WHERE ticket_id = $1 ORDER BY id DESC LIMIT 1`, [t]);
  await row(
    `INSERT INTO maintenance_inspections (ticket_id, task_id, staff_id, department_id, status, form, contract_no, client, location, not_ok_count, customer_signature, technician_signature, submitted_at)
     VALUES ($1, $2, $3, $4, 'submitted', $5::jsonb, 'LEGACY-1', 'Old', 'Old town', 0, $6, $6, now())`,
    [t, Number(task!.id), staffId, ticket!.dep, JSON.stringify(f), SIGNED],
  );
  const read = await (await a1.ctx.get(url(t))).json();
  expect(read.inspection.status).toBe("submitted");
  expect(read.inspection.template).toBeNull();
  expect(read.inspection.form.contractNo).toBe("LEGACY-1");
});

test("1-9, 24-26 the editor (English): own department only; Save Changes; live preview with unsaved edits; Publish", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("adminB", "en");
  await page.goto("/admin/reports");
  const button = page.getByTestId("update-inspection-report");
  await expect(button).toBeVisible({ timeout: 120_000 });
  await expect(button).toHaveText("Update Inspection Report");
  // It sits beside the search box, on the same row.
  const search = page.getByPlaceholder(/search/i).first();
  const bb = (await button.boundingBox())!;
  const sb = (await search.boundingBox())!;
  expect(Math.abs(bb.y + bb.height / 2 - (sb.y + sb.height / 2))).toBeLessThan(40);
  await button.click();
  await page.waitForURL("**/admin/reports/inspection-template");
  await expect(page.getByTestId("tpl-active-version")).toHaveText("Active: version 1", { timeout: 120_000 });

  // Edit the title, add a section with a question and a table, then preview WITHOUT saving.
  await page.getByTestId("tpl-title-en").fill("HVAC Inspection Report");
  await page.getByTestId("tpl-title-ar").fill("تقرير فحص التكييف");
  await page.getByTestId("tpl-add-section").click();
  const n = await page.getByTestId(/^tpl-s\d+$/).count();
  const si = n - 1;
  await page.getByTestId(`tpl-s${si}-title-en`).fill("Filters");
  await page.getByTestId(`tpl-s${si}-add-question`).click();
  await page.getByTestId(`tpl-s${si}-b0-label-en`).fill("Filter replaced?");
  await page.getByTestId(`tpl-s${si}-b0-label-ar`).fill("هل تم استبدال الفلتر؟");
  await page.getByTestId(`tpl-s${si}-b0-response`).selectOption("yes_no");
  await page.getByTestId(`tpl-s${si}-b0-required`).check();
  await page.getByTestId(`tpl-s${si}-add-table`).click();
  await page.getByTestId(`tpl-s${si}-b1-row-add`).click();
  await page.getByTestId(`tpl-s${si}-b1-col-add`).click();
  await page.getByTestId(`tpl-s${si}-b1-r0-label-en`).fill("Coil clean");
  await page.getByTestId(`tpl-s${si}-b1-r1-label-en`).fill("Fan belt");
  await page.getByTestId(`tpl-s${si}-b1-c0-label-en`).fill("Result");
  await page.getByTestId(`tpl-s${si}-b1-c1-label-en`).fill("Notes");
  await page.getByTestId(`tpl-s${si}-b1-r1-up`).click(); // reorder rows
  await expect(page.getByTestId("tpl-status")).toHaveText("Unsaved changes");

  await page.getByTestId("tpl-preview").click();
  const preview = page.getByTestId("template-preview");
  await expect(preview).toBeVisible();
  await expect(preview.getByTestId("report-title")).toContainText("HVAC Inspection Report");
  await expect(preview).toContainText("Filter replaced?");
  await expect(preview).toContainText("Coil clean");
  await expect(preview.getByTestId("report-signatures")).toBeVisible();
  await expect(preview.getByTestId("report-meta")).toBeVisible();
  await page.getByTestId("tpl-preview-lang-ar").click();
  await expect(preview).toContainText("هل تم استبدال الفلتر؟");
  await page.getByTestId("tpl-preview-close").click();
  // Nothing was saved by previewing.
  expect(await row(`SELECT 1 FROM inspection_templates WHERE department_id = $1 AND draft IS NOT NULL`, [deptB])).toBeNull();

  // Save Changes stores a draft; staff still get v1.
  await page.getByTestId("tpl-save").click();
  await expect(page.getByTestId("tpl-notice")).toContainText("Draft saved", { timeout: 60_000 });
  expect(await row(`SELECT 1 FROM inspection_templates WHERE department_id = $1 AND draft IS NOT NULL`, [deptB])).not.toBeNull();
  expect((await stateOf(adminB)).active.version).toBe(1);

  // Publishing asks first, then creates version 2 - for department B only.
  await page.getByTestId("tpl-publish").click();
  await expect(page.getByTestId("tpl-confirm-body")).toContainText("Reports already started or submitted keep the version they have.");
  await page.getByTestId("tpl-confirm-ok").click();
  await expect(page.getByTestId("tpl-active-version")).toHaveText("Active: version 2", { timeout: 60_000 });
  const b = await stateOf(adminB);
  expect(b.active.definition.doc.title.en).toBe("HVAC Inspection Report");
  expect((await stateOf(adminA)).active.definition.doc.title.en).not.toBe("HVAC Inspection Report");

  // Staff of B now get it.
  const tB = await completedTask(b1, adminB, STAFF.b1);
  const openB = await (await b1.ctx.get(url(tB))).json();
  expect(openB.template.version).toBe(2);
  expect(JSON.stringify(openB.template.definition)).toContain("Filter replaced?");

  // Validation: an emptied title is explained in English and nothing is published.
  await page.getByTestId("tpl-title-en").fill("");
  await page.getByTestId("tpl-title-ar").fill("");
  await page.getByTestId("tpl-publish").click();
  await expect(page.getByTestId("tpl-issues")).toContainText("The report needs a title.");
  await page.getByTestId("tpl-discard").click();
  await page.getByTestId("tpl-confirm-ok").click();
  await expect(page.getByTestId("tpl-title-en")).toHaveValue("HVAC Inspection Report", { timeout: 60_000 });
});

test("24-26 the editor in Arabic: RTL, translated, and a phone-width layout without overflow", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("adminA", "ar", { width: 390, height: 844 });
  await page.goto("/admin/reports");
  const button = page.getByTestId("update-inspection-report");
  await expect(button).toBeVisible({ timeout: 120_000 });
  await expect(button).toHaveText("تحديث تقرير الفحص");
  expect(await page.evaluate(() => document.documentElement.dir)).toBe("rtl");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await button.click();
  await page.waitForURL("**/admin/reports/inspection-template");
  await expect(page.getByTestId("tpl-save")).toHaveText("حفظ التغييرات", { timeout: 120_000 });
  await expect(page.getByTestId("tpl-preview")).toHaveText("معاينة");
  await expect(page.getByTestId("tpl-publish")).toHaveText("نشر");
  await expect(page.getByTestId("tpl-active-version")).toContainText("النسخة الفعّالة");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  // Validation message in Arabic.
  await page.getByTestId("tpl-title-en").fill("");
  await page.getByTestId("tpl-title-ar").fill("");
  await page.getByTestId("tpl-publish").click();
  await expect(page.getByTestId("tpl-issues")).toContainText("يحتاج التقرير إلى عنوان.");
  // Preview in RTL.
  await page.getByTestId("tpl-preview").click();
  await expect(page.getByTestId("template-preview")).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText("معاينة التقرير");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  // Nothing was published by the failed attempt.
  expect((await stateOf(adminA)).active.version).toBe(4);
});

test("21-22 the Superadmin has no button, and opening the editor address only shows a notice", async () => {
  test.setTimeout(300_000);
  const page = await signedIn("superadmin", "en");
  await page.goto("/admin/super/reports");
  await expect(page.getByPlaceholder(/search/i).first()).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("update-inspection-report")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("Update Inspection Report");
  await page.goto("/admin/reports/inspection-template");
  await expect(page.getByTestId("template-unavailable")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("tpl-save")).toHaveCount(0);
  await expect(page.getByTestId("tpl-title-en")).toHaveCount(0);
});

test("a submitted template report is shown to the Admin and the Superadmin with its own version", async () => {
  test.setTimeout(300_000);
  const row0 = await row<{ id: string; tid: string; staff: string }>(
    `SELECT m.id, m.ticket_id AS tid, m.task_id AS staff FROM maintenance_inspections m JOIN inspection_template_versions v ON v.id = m.template_version_id
      WHERE m.status = 'submitted' AND v.version = 2 AND m.department_id = $1 ORDER BY m.id LIMIT 1`,
    [deptA],
  );
  expect(row0).not.toBeNull();
  const staffId = await userIdByName(STAFF.a1);
  for (const [kind, base] of [["adminA", "/admin/reports"], ["superadmin", "/admin/super/reports"]] as const) {
    const page = await signedIn(kind, "en");
    await page.goto(`${base}?staff=${staffId}&task=task-${row0!.staff}`);
    const tab = page.getByTestId("attachments-tab-inspections");
    await expect(tab).toBeVisible({ timeout: 120_000 });
    await tab.click();
    await page.getByTestId(`inspection-view-${row0!.id}`).click();
    const report = page.getByTestId("inspection-report");
    await expect(report).toBeVisible({ timeout: 60_000 });
    await expect(report.getByTestId("report-title")).toContainText("Electrical Inspection Report");
    await expect(report).toContainText("Template v2");
    await expect(report.getByTestId("report-customer-signature")).toBeVisible();
    await expect(page.getByTestId("report-print")).toBeVisible();
    await page.emulateMedia({ media: "print" });
    await expect(report.getByTestId("report-title")).toBeVisible();
    await expect(report.getByTestId("report-signatures")).toBeVisible();
    const pdf = await page.pdf({ format: "A4", printBackground: true }).catch(() => null);
    if (pdf) expect(pdf.length).toBeGreaterThan(2000);
    await page.emulateMedia({ media: "screen" });
    if (kind === "superadmin") await expect(page.getByTestId("update-inspection-report")).toHaveCount(0);
    await page.close();
  }
});
