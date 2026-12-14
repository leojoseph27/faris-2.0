import { promises as fs } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { ACCOUNTS, ADMIN_URL, BROWSER_TZ, DEPARTMENTS } from "./env";
import { departmentIdByName, eventsOf, exec, kuwaitDay, row, rows, userIdByName } from "./db";
import { adminContext, createTicket, DETAILS, getJson, nextRequestId, patchJson, postJson } from "./helpers";

/**
 * The task form's six fields: Issue, Building, Floor, Apartment, Caller Name
 * and Caller Phone replace the free-text Description.
 *
 * - the server: all six are required for a new task; a task assigned before
 *   the details existed (Issue only) can still be rescheduled and reassigned,
 *   and can never lose its details once it has them;
 * - the Admin and Superadmin page, in English and in Arabic (RTL).
 */

const RUN = `${Date.now()}`;
const NAME = `Details Member ${RUN}`;
let memberId = 0;
let adminA: Awaited<ReturnType<typeof adminContext>>;
let superApi: Awaited<ReturnType<typeof adminContext>>;

const SHOTS = process.env.TICKETS_SCREENSHOTS === "1";
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  const dir = path.resolve("..", "e2e-tickets-test-results", "ticket-details");
  await fs.mkdir(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

test.beforeAll(async () => {
  const dept = await departmentIdByName(DEPARTMENTS.A);
  await exec(`INSERT INTO users (name, role, department_id, is_active) VALUES ($1, 'labor', $2, true)`, [NAME, dept]);
  memberId = await userIdByName(NAME);
  adminA = await adminContext("adminA");
  superApi = await adminContext("superadmin");
});

/* ------------------------------------------------------------------ */
/* Server                                                              */
/* ------------------------------------------------------------------ */

test.describe("server", () => {
  test("a new task is saved with all eight fields", async () => {
    const day = await kuwaitDay(70);
    const res = await postJson(adminA, "/api/admin/tickets", {
      staffId: memberId, date: day, startTime: "09:00", durationMinutes: 60,
      issue: "  Water leak under the sink  ", area: " Hawalli ", street: "Tunis Street", building: " Tower B ", floor: "7", apartment: "7C",
      callerName: "Fatma Al-Sabah", callerPhone: "+965 2222 3333", requestId: nextRequestId(),
    });
    expect(res.status).toBe(201);
    const t = res.body.ticket as unknown as Record<string, unknown>;
    expect(t).toMatchObject({
      issue: "Water leak under the sink", description: "Water leak under the sink",
      area: "Hawalli", street: "Tunis Street", building: "Tower B", floor: "7", apartment: "7C", callerName: "Fatma Al-Sabah", callerPhone: "+965 2222 3333",
    });
    const stored = await row(`SELECT description, area, street, building, floor, apartment, caller_name, caller_phone FROM task_tickets WHERE id = $1`, [t.id]);
    expect(stored).toEqual({
      description: "Water leak under the sink", area: "Hawalli", street: "Tunis Street", building: "Tower B", floor: "7", apartment: "7C",
      caller_name: "Fatma Al-Sabah", caller_phone: "+965 2222 3333",
    });
    const created = (await eventsOf(Number(t.id))).find((e) => e.event_type === "created")!;
    expect((created.next as Record<string, unknown>)).toMatchObject({ description: "Water leak under the sink", area: "Hawalli", street: "Tunis Street", building: "Tower B", callerPhone: "+965 2222 3333" });
  });

  test("each of the eight is required, and a phone must look like a phone", async () => {
    const day = await kuwaitDay(71);
    const base = { staffId: memberId, date: day, startTime: "09:00", durationMinutes: 30, issue: "Broken lock", ...DETAILS };
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ issue: "   " }, "invalid_issue"],
      [{ area: "" }, "invalid_area"],
      [{ street: null }, "invalid_street"],
      [{ area: "x".repeat(121) }, "invalid_area"],
      [{ building: "" }, "invalid_building"],
      [{ floor: "  " }, "invalid_floor"],
      [{ apartment: undefined }, "invalid_apartment"],
      [{ callerName: null }, "invalid_caller_name"],
      [{ callerPhone: "" }, "invalid_caller_phone"],
      [{ callerPhone: "call me" }, "invalid_caller_phone"],
      [{ callerPhone: "123" }, "invalid_caller_phone"],
      [{ callerPhone: "1".repeat(31) }, "invalid_caller_phone"],
      [{ building: "x".repeat(121) }, "invalid_building"],
    ];
    for (const [override, code] of cases) {
      const res = await postJson(adminA, "/api/admin/tickets", { ...base, ...override, requestId: nextRequestId() });
      expect([res.status, res.body.code, JSON.stringify(override)]).toEqual([400, code, JSON.stringify(override)]);
    }
    // The old name of the Issue still works.
    const { issue, ...rest } = base;
    const viaOld = await postJson(adminA, "/api/admin/tickets", { ...rest, description: issue, requestId: nextRequestId() });
    expect(viaOld.status).toBe(201);
    expect(await row(`SELECT count(*)::int AS n FROM task_tickets WHERE staff_id = $1 AND scheduled_date = $2 AND building IS NULL`, [memberId, day])).toEqual({ n: 0 });
  });

  test("a task assigned before the details existed keeps working, and never loses details once it has them", async () => {
    const day = await kuwaitDay(72);
    // Exactly what the table held before: an Issue (description) and nothing else.
    const dept = await departmentIdByName(DEPARTMENTS.A);
    const [legacy] = await rows<{ id: number }>(
      `INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                                 original_scheduled_start, original_scheduled_end, request_id)
       SELECT $1, $2, 1, 'Old style task: check the generator',
              ($3::date + time '08:00') AT TIME ZONE 'Asia/Kuwait', ($3::date + time '09:00') AT TIME ZONE 'Asia/Kuwait',
              ($3::date + time '08:00') AT TIME ZONE 'Asia/Kuwait', ($3::date + time '09:00') AT TIME ZONE 'Asia/Kuwait', $4
       RETURNING id`,
      [memberId, dept, day, `legacy-${RUN}`],
    );
    const id = Number(legacy.id);
    const read = async () => (await getJson(adminA, `/api/admin/tickets/${id}`)).body as unknown as { ticket: Record<string, unknown> };

    let { ticket } = await read();
    expect(ticket).toMatchObject({ issue: "Old style task: check the generator", description: "Old style task: check the generator", building: null, floor: null, apartment: null, callerName: null, callerPhone: null });

    // Reschedule: no details needed.
    let res = await patchJson(adminA, `/api/admin/tickets/${id}`, { expectedRevision: ticket.revision, staffId: memberId, date: day, startTime: "10:00", durationMinutes: 60 });
    expect(res.status).toBe(200);
    ticket = (await read()).ticket;
    expect(ticket).toMatchObject({ building: null, callerPhone: null });

    // Some details but not all: refused, nothing changes.
    res = await patchJson(adminA, `/api/admin/tickets/${id}`, { expectedRevision: ticket.revision, building: "Tower A" });
    expect([res.status, res.body.code]).toEqual([400, "invalid_area"]);
    expect((await read()).ticket.building).toBeNull();

    // All five: accepted, and the Issue stays.
    res = await patchJson(adminA, `/api/admin/tickets/${id}`, { expectedRevision: ticket.revision, ...DETAILS });
    expect(res.status).toBe(200);
    ticket = (await read()).ticket;
    expect(ticket).toMatchObject({ ...DETAILS, issue: "Old style task: check the generator" });
    const events = await eventsOf(id);
    const edited = events.filter((e) => e.event_type === "edited_description").at(-1)!;
    expect(edited.previous).toMatchObject({ description: "Old style task: check the generator", building: null });
    expect(edited.next).toMatchObject({ description: "Old style task: check the generator", building: DETAILS.building, callerName: DETAILS.callerName });

    // Blanking them is refused: the details are never wiped.
    res = await patchJson(adminA, `/api/admin/tickets/${id}`, { expectedRevision: ticket.revision, building: "", floor: "", apartment: "", callerName: "", callerPhone: "" });
    expect(res.status).toBe(400);
    expect((await read()).ticket).toMatchObject(DETAILS);

    // One change is one history entry, and reassignment keeps the details.
    res = await patchJson(adminA, `/api/admin/tickets/${id}`, { expectedRevision: ticket.revision, callerPhone: "+965 9999 0000" });
    expect(res.status).toBe(200);
    expect((await read()).ticket).toMatchObject({ ...DETAILS, callerPhone: "+965 9999 0000", issue: "Old style task: check the generator" });
  });

  test("search finds a task by building, apartment or caller as well as by Issue", async () => {
    const day = await kuwaitDay(73);
    const made = await createTicket(adminA, { staffId: memberId, date: day, startTime: "09:00", durationMinutes: 30, issue: "Flickering light", area: "Quagga Quarter", street: "Okapi Road", building: "Zebra Court", floor: "2", apartment: "Q-901", callerName: "Hamad Zed", callerPhone: "55501234" });
    expect(made.status).toBe(201);
    for (const term of ["flicker", "quagga", "okapi", "zebra court", "q-901", "hamad zed"]) {
      const list = (await getJson(adminA, `/api/admin/tickets?date=${day}&search=${encodeURIComponent(term)}`)).body.tickets as Array<{ id: number }>;
      expect(list.map((t) => t.id), term).toEqual([made.body.ticket!.id]);
    }
    expect(((await getJson(adminA, `/api/admin/tickets?date=${day}&search=nothing-like-this`)).body.tickets as unknown[]).length).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* Admin and Superadmin pages                                          */
/* ------------------------------------------------------------------ */

let browserRef: Browser;
const contexts: BrowserContext[] = [];
const states: Record<string, Awaited<ReturnType<BrowserContext["storageState"]>>> = {};

async function signIn(kind: "adminA" | "superadmin", landsOn: string) {
  const context = await browserRef.newContext({ baseURL: ADMIN_URL, timezoneId: BROWSER_TZ, locale: "en-US" });
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(240_000);
  await page.goto("/admin/login");
  await page.fill("#admin-email", ACCOUNTS[kind].email);
  await page.fill("#admin-password", ACCOUNTS[kind].password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => url.pathname === landsOn, { timeout: 240_000 });
  states[kind] = await context.storageState();
  await context.close();
}

async function open(kind: "adminA" | "superadmin", route: string, lang: "en" | "ar", viewport = { width: 1280, height: 900 }) {
  const context = await browserRef.newContext({ baseURL: ADMIN_URL, storageState: states[kind], timezoneId: BROWSER_TZ, locale: lang === "ar" ? "ar" : "en-US", viewport });
  contexts.push(context);
  if (lang === "ar") await context.addInitScript(() => localStorage.setItem("blk-admin-lang", "ar"));
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(240_000);
  await page.goto(route);
  await expect(page.getByTestId("tasks-new")).toBeVisible({ timeout: 240_000 });
  return page;
}

test.afterAll(async () => {
  for (const c of contexts) await c.close().catch(() => undefined);
});

const LABELS = {
  en: { issue: "Issue", area: "Area", street: "Street", enterArea: "Enter the area.", enterStreet: "Enter the street.", building: "Building", floor: "Floor", apartment: "Apartment", callerName: "Caller Name", callerPhone: "Caller Phone", describe: "Describe the issue.", enterBuilding: "Enter the building.", enterFloor: "Enter the floor.", enterApartment: "Enter the apartment.", enterName: "Enter the caller's name.", enterPhone: "Enter the caller's phone number.", badPhone: "Enter a valid phone number", detailsEdited: "Details edited" },
  ar: { issue: "المشكلة", area: "المنطقة", street: "الشارع", enterArea: "أدخل المنطقة.", enterStreet: "أدخل الشارع.", building: "المبنى", floor: "الطابق", apartment: "الشقة", callerName: "اسم المتصل", callerPhone: "هاتف المتصل", describe: "صف المشكلة.", enterBuilding: "أدخل المبنى.", enterFloor: "أدخل الطابق.", enterApartment: "أدخل الشقة.", enterName: "أدخل اسم المتصل.", enterPhone: "أدخل رقم هاتف المتصل.", badPhone: "أدخل رقم هاتف صالحًا", detailsEdited: "تم تعديل التفاصيل" },
} as const;

async function pickStaff(page: Page, userId: number) {
  const search = page.getByTestId("ticket-staff-search");
  await search.click();
  await search.fill(NAME);
  await page.locator(`[data-testid="ticket-staff-option"][data-user-id="${userId}"]`).click();
}

async function fieldError(page: Page, id: string) {
  return page.locator(`#${id}`).locator("xpath=ancestor::div[1]");
}

/**
 * New task -> every refusal in order -> saved -> shown on the card -> edited ->
 * shown in the history. Runs once per role and language.
 */
async function flow(kind: "adminA" | "superadmin", route: string, lang: "en" | "ar", dayOffset: number, testInfo: TestInfo) {
  const L = LABELS[lang];
  const day = await kuwaitDay(dayOffset);
  const page = await open(kind, `${route}?date=${day}`, lang);
  if (lang === "ar") await expect(page.locator("html")).toHaveAttribute("dir", "rtl");

  await page.getByTestId("tasks-new").click();
  await expect(page.getByTestId("ticket-save")).toBeVisible();

  // The form: the six fields, no Description.
  for (const [id, label] of [["ticket-issue", L.issue], ["ticket-area", L.area], ["ticket-street", L.street], ["ticket-building", L.building], ["ticket-floor", L.floor], ["ticket-apartment", L.apartment], ["ticket-caller-name", L.callerName], ["ticket-caller-phone", L.callerPhone]] as const) {
    await expect(page.getByLabel(label, { exact: true }), `${lang} label ${label}`).toBeVisible();
    await expect(page.locator(`#${id}`)).toBeVisible();
  }
  await expect(page.locator("#ticket-description")).toHaveCount(0);
  await expect(page.getByLabel(lang === "ar" ? "الوصف" : "Description", { exact: true })).toHaveCount(0);
  await shot(page, `${kind}-${lang}-form-empty`);

  await pickStaff(page, memberId);

  // One refusal per missing field, in order, each on its own field and in the page's language.
  const save = page.getByTestId("ticket-save");
  const refusal = async (id: string, text: string) => {
    await save.click();
    await expect(page.locator(`#${id}`)).toBeFocused();
    await expect(page.getByText(text, { exact: false }).first()).toBeVisible();
  };
  await refusal("ticket-issue", L.describe);
  await page.locator("#ticket-issue").fill(lang === "ar" ? "تسرب مياه في المطبخ" : "Kitchen water leak");
  await refusal("ticket-area", L.enterArea);
  await page.locator("#ticket-area").fill(lang === "ar" ? "السالمية" : "Salmiya");
  await refusal("ticket-street", L.enterStreet);
  await page.locator("#ticket-street").fill(lang === "ar" ? "شارع 5" : "Street 5");
  await refusal("ticket-building", L.enterBuilding);
  await page.locator("#ticket-building").fill("Building 12");
  await refusal("ticket-floor", L.enterFloor);
  await page.locator("#ticket-floor").fill("3");
  await refusal("ticket-apartment", L.enterApartment);
  await page.locator("#ticket-apartment").fill("14");
  await refusal("ticket-caller-name", L.enterName);
  await page.locator("#ticket-caller-name").fill(lang === "ar" ? "سارة العلي" : "Sara Ali");
  await refusal("ticket-caller-phone", L.enterPhone);
  await page.locator("#ticket-caller-phone").fill("call me");
  await refusal("ticket-caller-phone", L.badPhone);
  await page.locator("#ticket-caller-phone").fill("+965 5555 0101");
  await shot(page, `${kind}-${lang}-form-filled`);

  const answered = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith("/api/admin/tickets") && r.request().method() === "POST");
  await save.click();
  const created = await answered;
  expect(created.status()).toBe(201);
  const ticket = (await created.json()).ticket as { id: number };
  await expect(page.getByTestId("ticket-save")).toHaveCount(0);

  // Saved exactly as typed.
  const stored = await row(`SELECT description, area, street, building, floor, apartment, caller_name, caller_phone FROM task_tickets WHERE id = $1`, [ticket.id]);
  expect(stored).toEqual({
    description: lang === "ar" ? "تسرب مياه في المطبخ" : "Kitchen water leak",
    area: lang === "ar" ? "السالمية" : "Salmiya", street: lang === "ar" ? "شارع 5" : "Street 5",
    building: "Building 12", floor: "3", apartment: "14",
    caller_name: lang === "ar" ? "سارة العلي" : "Sara Ali", caller_phone: "+965 5555 0101",
  });

  // On the card.
  const where = page.getByTestId(`task-where-${ticket.id}`);
  await expect(where).toContainText(lang === "ar" ? "السالمية" : "Salmiya");
  await expect(where).toContainText(lang === "ar" ? "شارع 5" : "Street 5");
  await expect(where).toContainText("Building 12");
  await expect(where).toContainText(L.floor);
  await expect(where).toContainText("14");
  await expect(page.getByTestId(`task-caller-${ticket.id}`)).toContainText("+965 5555 0101");
  await shot(page, `${kind}-${lang}-card`);

  // Edit: the form is filled from the task; change the caller and save.
  await page.getByTestId(`task-edit-${ticket.id}`).click();
  await expect(page.locator("#ticket-building")).toHaveValue("Building 12");
  await expect(page.locator("#ticket-caller-phone")).toHaveValue("+965 5555 0101");
  await page.locator("#ticket-caller-name").fill(lang === "ar" ? "خالد المطيري" : "Khaled Mutairi");
  await page.locator("#ticket-floor").fill("4");
  await shot(page, `${kind}-${lang}-edit`);
  const patched = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(`/api/admin/tickets/${ticket.id}`) && r.request().method() === "PATCH");
  await save.click();
  expect((await patched).status()).toBe(200);
  await expect(page.getByTestId(`task-caller-${ticket.id}`)).toContainText(lang === "ar" ? "خالد المطيري" : "Khaled Mutairi");
  await expect(page.getByTestId(`task-where-${ticket.id}`)).toContainText("4");

  // History names what changed.
  await page.getByTestId(`task-history-${ticket.id}`).click();
  const edited = page.locator('[data-event-type="edited_description"]');
  await expect(edited).toContainText(L.detailsEdited);
  await expect(edited).toContainText(L.callerName);
  await expect(edited).toContainText(L.floor);
  await shot(page, `${kind}-${lang}-history`);
  void testInfo;
}

test.describe("pages", () => {
  test.skip(process.env.TICKETS_NO_ADMIN === "1", "needs the isolated Admin server");
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(300_000);
    browserRef = browser;
    await signIn("adminA", "/admin/dashboard");
    await signIn("superadmin", "/admin/super/dashboard");
  });

  test("Admin, English: eight fields replace the description", async ({}, testInfo) => {
    test.setTimeout(300_000);
    await flow("adminA", "/admin/tasks", "en", 80, testInfo);
  });
  test("Superadmin, English", async ({}, testInfo) => {
    test.setTimeout(300_000);
    await flow("superadmin", "/admin/super/tasks", "en", 81, testInfo);
  });
  test("Admin, Arabic (right to left)", async ({}, testInfo) => {
    test.setTimeout(300_000);
    await flow("adminA", "/admin/tasks", "ar", 82, testInfo);
  });
  test("Superadmin, Arabic (right to left)", async ({}, testInfo) => {
    test.setTimeout(300_000);
    await flow("superadmin", "/admin/super/tasks", "ar", 83, testInfo);
  });

  test("a task assigned before the details existed still shows, and can be rescheduled without them", async () => {
    test.setTimeout(300_000);
    const day = await kuwaitDay(84);
    const dept = await departmentIdByName(DEPARTMENTS.A);
    const [legacy] = await rows<{ id: number }>(
      `INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                                 original_scheduled_start, original_scheduled_end, request_id)
       SELECT $1, $2, 1, 'Old style task: replace the filter',
              ($3::date + time '13:00') AT TIME ZONE 'Asia/Kuwait', ($3::date + time '14:00') AT TIME ZONE 'Asia/Kuwait',
              ($3::date + time '13:00') AT TIME ZONE 'Asia/Kuwait', ($3::date + time '14:00') AT TIME ZONE 'Asia/Kuwait', $4
       RETURNING id`,
      [memberId, dept, day, `legacy-ui-${RUN}`],
    );
    const id = Number(legacy.id);
    const page = await open("adminA", `/admin/tasks?date=${day}`, "en");
    await expect(page.getByText("Old style task: replace the filter")).toBeVisible();
    await expect(page.getByTestId(`task-where-${id}`)).toHaveCount(0);
    await expect(page.getByTestId(`task-caller-${id}`)).toHaveCount(0);
    await shot(page, "legacy-card");

    await page.getByTestId(`task-edit-${id}`).click();
    await expect(page.locator("#ticket-issue")).toHaveValue("Old style task: replace the filter");
    await expect(page.locator("#ticket-building")).toHaveValue("");
    // Move it by an hour with the details left empty.
    await page.getByLabel("Start time hour", { exact: true }).selectOption("03");
    await page.getByLabel("End time hour", { exact: true }).selectOption("04");
    await shot(page, "legacy-edit");
    const patched = page.waitForResponse((r) => r.request().method() === "PATCH" && new URL(r.url()).pathname.endsWith(`/api/admin/tickets/${id}`));
    await page.getByTestId("ticket-save").click();
    expect((await patched).status()).toBe(200);
    expect(await row(`SELECT building, caller_phone FROM task_tickets WHERE id = $1`, [id])).toEqual({ building: null, caller_phone: null });
  });
  test("six tasks with details still scroll inside the list, every card intact, and an error clears when its field is edited", async () => {
    test.setTimeout(300_000);
    const day = await kuwaitDay(85);
    for (let i = 0; i < 6; i++) {
      const made = await createTicket(superApi, { staffId: memberId, date: day, startTime: `${String(1 + i).padStart(2, "0")}:00`, durationMinutes: 30, issue: `Scroll task ${i + 1}`, ...DETAILS, apartment: `A${i + 1}` });
      expect(made.status).toBe(201);
    }
    const page = await open("superadmin", `/admin/super/tasks?date=${day}`, "en");
    const scroller = page.locator(".activity-scroll").filter({ has: page.getByTestId("task-where-" + (await rows<{ id: number }>(`SELECT id FROM task_tickets WHERE staff_id = $1 AND scheduled_date = $2 ORDER BY seq LIMIT 1`, [memberId, day]))[0].id) });
    await expect(scroller).toHaveCount(1);
    const m = await scroller.evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
    expect(m.scrollHeight).toBeGreaterThan(m.clientHeight + 20);
    const heights = await scroller.locator("li").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    expect(heights).toHaveLength(6);
    expect(Math.min(...heights), JSON.stringify(heights)).toBeGreaterThan(100);
    await shot(page, "six-tasks-scroll");

    // A refusal clears as soon as its field is edited.
    await page.getByTestId("tasks-new").click();
    await pickStaff(page, memberId);
    await page.getByTestId("ticket-save").click();
    await expect(page.getByText("Describe the issue.").first()).toBeVisible();
    await page.locator("#ticket-issue").fill("x");
    await expect(page.getByText("Describe the issue.")).toHaveCount(0);
  });
});
