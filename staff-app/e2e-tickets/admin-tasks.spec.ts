import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { ACCOUNTS, ADMIN_URL, BROWSER_TZ, DEPARTMENTS, STAFF } from "./env";
import {
  departmentIdByName,
  exec,
  kuwaitDay,
  kuwaitInstants,
  kuwaitMinuteOfDay,
  kuwaitMinutesAhead,
  kuwaitMinutesAgo,
  userIdByName,
} from "./db";
import {
  adminContext,
  createTicket,
  endTask,
  getJson,
  staffClient,
  startTicket,
  type StaffClient,
  type TicketJson,
} from "./helpers";

/**
 * The two Admin pages — /admin/tasks (Department Admin) and
 * /admin/super/tasks (Superadmin) — against the isolated Admin server on
 * :3221 and the isolated staff server on :3302.
 *
 * The browser signs in through the real login page. The server runs on
 * America/Los_Angeles and the browser on America/New_York, so every date
 * and time on the page that is not Kuwait's shows up as a failure.
 *
 * The staff members are this spec's own (OWN, added to the scratch database
 * here): the seeded ones stay exactly as the other specs expect them, and
 * the check-ins and tickets that cannot be deleted by design belong to
 * members nobody else looks at. What is still open for today is cancelled
 * at the end, so the day's attention count is zero again.
 *
 * The geocoder is answered by the test in the one test that shows an
 * address: the page must ask the staff server for one address at a time
 * and must never call the geocoding service itself. (The server cannot
 * reach it either — see e2e-tickets/network-guard.cjs.)
 *
 * Tickets that only have to exist are created through the API; creating,
 * editing, rescheduling, reassigning and cancelling through the page are
 * what the tests are about.
 */

/** Staff of this spec: three of Department A, one of Department B. */
const OWN = { a3: "Tickets Staff A3", a4: "Tickets Staff A4", a5: "Tickets Staff A5", b2: "Tickets Staff B2" };

test.skip(
  process.env.TICKETS_NO_ADMIN === "1",
  "needs the isolated Admin server — run without TICKETS_NO_ADMIN=1",
);

let browser: Browser;
/** A signed-in session as the browser stored it after the login page. */
type SavedSession = Awaited<ReturnType<BrowserContext["storageState"]>>;
let adminAState: SavedSession;
let superState: SavedSession;
let adminA: APIRequestContext;
let superadmin: APIRequestContext;
let a3 = 0;
let a4 = 0;
let a5 = 0;
let b2 = 0;
/** The Kuwait day on the server's clock. */
let today = "";
/** A far day no earlier attempt used (60, 63, 66 … days ahead), the day after it for parking tickets, and one two days on. */
let day = "";
let later = "";
let park = "";
/** A3 is checked in; A4 has checked in and signed out; A5 never checks in. */
let a3Staff: StaffClient;

let parked = 0;
let a3Today = 0;
let a4Overdue = 0;
let t1 = 0;
let t2 = 0;
const contexts: BrowserContext[] = [];

/* ------------------------------------------------------------------ */
/* Kuwait labels, computed here the way the page computes them         */
/* ------------------------------------------------------------------ */

const kuwaitClock = (iso: string): string =>
  new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kuwait", hour: "2-digit", minute: "2-digit", hour12: true }).format(
    new Date(iso),
  );

/** "23 Jan 2027" — the part of the day label that every ICU version writes the same. */
function dayText(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const month = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "short" }).format(new Date(Date.UTC(y, m - 1, 1)));
  return `${d} ${month} ${y}`;
}

/* ------------------------------------------------------------------ */
/* Arranging tickets                                                   */
/* ------------------------------------------------------------------ */

/**
 * Creates a ticket on the parking day, in a slot of its own, and moves it
 * where the test needs it (a time in the past can only be reached that way).
 * Numbers belong to a member's day, so the moved ticket takes the next
 * free number of its new day — the same rule the API applies.
 */
/** Fills the Issue and the five other details of the task form. */
async function fillTicketDetails(page: Page, issue: string) {
  await page.getByTestId("ticket-issue").fill(issue);
  await page.getByTestId("ticket-building").fill("Building 12");
  await page.getByTestId("ticket-floor").fill("3");
  await page.getByTestId("ticket-apartment").fill("14");
  await page.getByTestId("ticket-caller-name").fill("Test Caller");
  await page.getByTestId("ticket-caller-phone").fill("+965 5000 0000");
}

async function parkedTicket(staffId: number, date: string, start: string, end: string, description: string): Promise<number> {
  for (let tries = 0; tries < 24; tries++) {
    parked += 1;
    const hour = String(Math.floor(parked / 4)).padStart(2, "0");
    const parkStart = `${hour}:${String((parked % 4) * 15).padStart(2, "0")}`;
    const parkEnd = `${hour}:${String((parked % 4) * 15 + 10).padStart(2, "0")}`;
    const created = await createTicket(adminA, { staffId, date: park, startTime: parkStart, endTime: parkEnd, description });
    // A slot that is taken (an interrupted earlier attempt) is skipped.
    if (created.status !== 201) continue;
    const id = Number(created.body.ticket!.id);
    const { start: from, end: until } = await kuwaitInstants(date, start, end);
    await exec(
      `UPDATE task_tickets t
       SET seq = (SELECT coalesce(max(x.seq), 0) + 1 FROM task_tickets x
                  WHERE x.staff_id = t.staff_id AND x.scheduled_date = $4::date AND x.id <> t.id),
           scheduled_start = $2, scheduled_end = $3
       WHERE t.id = $1`,
      [id, from, until, date],
    );
    return id;
  }
  throw new Error(`no free parking slot on ${park}`);
}

/** Skips the test unless a time earlier and later today fits into the Kuwait day. */
async function requireTodayWindows(): Promise<void> {
  const minute = await kuwaitMinuteOfDay();
  test.skip(minute < 42 || minute > 21 * 60, `needs a Kuwait day between 42 min and 21 h old (now ${Math.floor(minute)} min)`);
}

/** Today's tickets as the server lists them for Admin A. */
async function ticketsOf(date: string): Promise<TicketJson[]> {
  return (await getJson(adminA, `/api/admin/tickets?date=${date}`)).body.tickets!;
}

/**
 * Today's two tickets: one still ahead of A3, one whose time has passed for
 * A4. Each is found by its description first — the worker (and with it every
 * variable of this file) starts again after a failed test, and nothing may
 * be created twice. A ticket cancelled at the end of an earlier attempt
 * does not count.
 */
async function ensureTodayTickets(): Promise<void> {
  let existing = await ticketsOf(today);
  const live = (description: string) => existing.find((t) => t.description === description && t.status !== "cancelled");
  if (!live("Count the deliveries")) {
    await parkedTicket(a3, today, await kuwaitMinutesAhead(90), await kuwaitMinutesAhead(120), "Count the deliveries");
    existing = await ticketsOf(today);
  }
  a3Today = live("Count the deliveries")!.id;
  if (!live("Prepare the weekly summary")) {
    await parkedTicket(a4, today, await kuwaitMinutesAgo(40), await kuwaitMinutesAgo(30), "Prepare the weekly summary");
    existing = await ticketsOf(today);
  }
  a4Overdue = live("Prepare the weekly summary")!.id;
}

/** The two tickets of A1 on the far day, created through the API when the page did not (found first, for the same reason). */
async function ensureDayTickets(): Promise<void> {
  let existing = await ticketsOf(day);
  if (!existing.some((t) => t.description === "Morning stock count")) {
    const first = await createTicket(adminA, { staffId: a3, date: day, startTime: "09:00", endTime: "10:30", description: "Morning stock count" });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    existing = await ticketsOf(day);
  }
  t1 = existing.find((t) => t.description === "Morning stock count")!.id;
  if (!existing.some((t) => t.id !== t1)) {
    const second = await createTicket(adminA, { staffId: a3, date: day, startTime: "11:00", endTime: "12:00", description: "Call the supplier about the late delivery" });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    existing = await ticketsOf(day);
  }
  t2 = existing.find((t) => t.id !== t1)!.id;
}

async function ticketJson(id: number): Promise<TicketJson> {
  return (await getJson(adminA, `/api/admin/tickets/${id}`)).body.ticket!;
}

/**
 * The first of the far days (60, 63, 66, … days ahead) that holds no ticket
 * at all. A failed test starts the worker — and with it every variable of
 * this file — again, and a slot can only be taken once: the next attempt
 * works on a day of its own, where the numbers start at 1 again.
 */
async function firstFreeDay(): Promise<{ day: string; offset: number }> {
  for (let offset = 60; offset <= 69; offset += 3) {
    const candidate = await kuwaitDay(offset);
    const list = await getJson(superadmin, `/api/admin/tickets?date=${candidate}`);
    if (list.status === 200 && list.body.tickets!.length === 0) return { day: candidate, offset };
  }
  throw new Error("no free day left for the far-day tests of this run");
}

/* ------------------------------------------------------------------ */
/* The browser                                                         */
/* ------------------------------------------------------------------ */

async function newContext(options: { storageState?: SavedSession } = {}): Promise<BrowserContext> {
  const context = await browser.newContext({
    baseURL: ADMIN_URL,
    timezoneId: BROWSER_TZ,
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
    ...options,
  });
  contexts.push(context);
  return context;
}

/** Signs in through the real login page and keeps the session for the other tests. */
async function signInThroughUi(account: { email: string; password: string }, landsOn: string): Promise<SavedSession> {
  const context = await newContext();
  const page = await context.newPage();
  // A page of the dev server is compiled on its first visit.
  page.setDefaultNavigationTimeout(240_000);
  await page.goto("/admin/login");
  await page.fill("#admin-email", account.email);
  await page.fill("#admin-password", account.password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => url.pathname === landsOn, { timeout: 240_000 });
  const state = await context.storageState();
  await context.close();
  expect(state.cookies.some((c) => c.name === "blk_admin_token"), "the login set the session cookie").toBe(true);
  return state;
}

/** Opens a Daily Tasks page as a signed-in admin, with `before` run ahead of the first request. */
async function open(state: SavedSession, path: string, before?: (page: Page) => void): Promise<Page> {
  const context = await newContext({ storageState: state });
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(240_000);
  before?.(page);
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1, name: "Daily Tasks" })).toBeVisible({ timeout: 240_000 });
  return page;
}

/** Waits until the tasks and the check-ins of the day are on screen. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByTestId("checkins-card").or(page.getByTestId("checkins-error"))).toBeVisible({ timeout: 120_000 });
  await expect(
    page.getByTestId("tasks-list").or(page.getByTestId("tasks-empty")).or(page.getByTestId("tasks-error")),
  ).toBeVisible({ timeout: 120_000 });
}

const row = (page: Page, id: number) => page.getByTestId(`task-row-${id}`);
const rows = (page: Page) => page.locator('[data-testid^="task-row-"]');
/** The ids of the task rows on screen, smallest first. */
const shownIds = (page: Page) =>
  rows(page).evaluateAll((els) =>
    els.map((e) => Number((e.getAttribute("data-testid") ?? "").replace("task-row-", ""))).sort((x, y) => x - y),
  );
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name });
/** The card's title: which Kuwait day the list shows. */
const tasksTitle = (page: Page) => page.getByRole("heading", { level: 2, name: /Tasks for/ });

/** The labelled facts of a task row: "Scheduled" → "09:00 AM – 10:30 AM", … */
async function facts(taskRow: Locator): Promise<Record<string, string>> {
  return taskRow.locator("dl > div").evaluateAll((divs) =>
    Object.fromEntries(
      divs.map((d) => {
        const dt = d.querySelector("dt");
        const dd = d.querySelector("dd");
        return [dt?.textContent?.trim() ?? "", dd?.textContent?.trim() ?? ""];
      }),
    ),
  );
}

async function pickStaff(page: Page, typed: string, userId: number): Promise<void> {
  const search = page.getByTestId("ticket-staff-search");
  await search.click();
  if (typed) await search.fill(typed);
  await page.locator(`[data-testid="ticket-staff-option"][data-user-id="${userId}"]`).click();
}

/** The three selects of a time: hour, minutes, AM or PM. */
async function setTime(page: Page, label: string, hour: string, minute: string, period: "AM" | "PM"): Promise<void> {
  await page.getByLabel(`${label} hour`, { exact: true }).selectOption(hour);
  await page.getByLabel(`${label} minutes`, { exact: true }).selectOption(minute);
  await page.getByLabel(`${label} AM or PM`, { exact: true }).selectOption(period);
}

async function pickDayInDialog(page: Page, date: string): Promise<void> {
  await page.locator("#ticket-date").click();
  const calendar = page.getByTestId("tasks-calendar");
  for (let i = 0; i < 3 && (await calendar.locator(`[data-date="${date}"]`).count()) === 0; i++) {
    await page.getByTestId("calendar-next").click();
  }
  await calendar.locator(`[data-date="${date}"]`).click();
}

async function pickDayInHeader(page: Page, date: string): Promise<void> {
  await page.getByTestId("tasks-date").click();
  const calendar = page.getByTestId("tasks-calendar");
  for (let i = 0; i < 3 && (await calendar.locator(`[data-date="${date}"]`).count()) === 0; i++) {
    await page.getByTestId("calendar-next").click();
  }
  await calendar.locator(`[data-date="${date}"]`).click();
  await expect(page).toHaveURL(new RegExp(`date=${date}`));
}

/** Saves the dialog, waits for the server's answer and returns the ticket it saved. */
async function save(page: Page, method: "POST" | "PATCH", path: string): Promise<TicketJson> {
  const answered = page.waitForResponse(
    (res) => new URL(res.url()).pathname === path && res.request().method() === method,
    { timeout: 120_000 },
  );
  await page.getByTestId("ticket-save").click();
  const res = await answered;
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return ((await res.json()) as { ticket: TicketJson }).ticket;
}

/** Searches and waits for the list that search asked for (an empty term sends no parameter). */
async function searchFor(page: Page, typed: string, term: string): Promise<void> {
  const loaded = page.waitForResponse(
    (res) => {
      const url = new URL(res.url());
      return url.pathname === "/backend/api/admin/tickets" && url.searchParams.get("search") === (term || null);
    },
    { timeout: 120_000 },
  );
  await page.getByTestId("tasks-search").fill(typed);
  await loaded;
}

/** Chooses a filter ("all" clears it) and waits for the list it asked for. */
async function filterFor(page: Page, testId: string, value: string, param: string): Promise<void> {
  const loaded = page.waitForResponse(
    (res) => {
      const url = new URL(res.url());
      return url.pathname === "/backend/api/admin/tickets" && url.searchParams.get(param) === (value === "all" ? null : value);
    },
    { timeout: 120_000 },
  );
  await page.getByTestId(testId).selectOption(value);
  await loaded;
}

/** No button that could still change the task; its history stays reachable. */
async function expectReadOnly(taskRow: Locator, id: number): Promise<void> {
  for (const action of ["task-edit", "task-reschedule", "task-reassign", "task-cancel"]) {
    await expect(taskRow.getByTestId(`${action}-${id}`)).toHaveCount(0);
  }
  await expect(taskRow.getByTestId(`task-history-${id}`)).toBeVisible();
}

/** A picture of the page, for a look by hand: TICKETS_SCREENSHOTS=1 keeps one per test. */
async function picture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (process.env.TICKETS_SCREENSHOTS !== "1") return;
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true });
}

async function eventTypes(page: Page): Promise<Array<string | null>> {
  return page.getByTestId("history-event").evaluateAll((els) => els.map((e) => e.getAttribute("data-event-type")));
}

/* ------------------------------------------------------------------ */
/* Session                                                             */
/* ------------------------------------------------------------------ */

/** Adds this spec's staff to the scratch database — once, however often the worker starts again. */
async function ensureOwnStaff(deptA: number, deptB: number): Promise<void> {
  await exec(
    `INSERT INTO users (name, role, department_id, is_active)
     SELECT v.name, 'labor', v.department, true
     FROM (VALUES ($1::text, $5::int), ($2::text, $5::int), ($3::text, $5::int), ($4::text, $6::int)) AS v(name, department)
     WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.name = v.name)`,
    [OWN.a3, OWN.a4, OWN.a5, OWN.b2, deptA, deptB],
  );
}

test.beforeAll(async ({ browser: b }) => {
  test.setTimeout(300_000);
  browser = b;
  adminA = await adminContext("adminA");
  superadmin = await adminContext("superadmin");
  await ensureOwnStaff(await departmentIdByName(DEPARTMENTS.A), await departmentIdByName(DEPARTMENTS.B));
  a3 = await userIdByName(OWN.a3);
  a4 = await userIdByName(OWN.a4);
  a5 = await userIdByName(OWN.a5);
  b2 = await userIdByName(OWN.b2);
  today = await kuwaitDay(0);
  const far = await firstFreeDay();
  day = far.day;
  later = await kuwaitDay(far.offset + 2);
  park = await kuwaitDay(far.offset + 1);

  // A running task would block the sign-out.
  await exec(`UPDATE tasks SET status = 'completed', end_time = now() WHERE labor_id = ANY($1::int[]) AND status = 'active'`, [
    [a3, a4],
  ]);
  a3Staff = await staffClient(OWN.a3);
  const a4Client = await staffClient(OWN.a4);
  const out = await a4Client.ctx.post("/api/staff/signout");
  expect(out.status()).toBe(200);
  await a4Client.ctx.dispose();

  adminAState = await signInThroughUi(ACCOUNTS.adminA, "/admin/dashboard");
  superState = await signInThroughUi(ACCOUNTS.superadmin, "/admin/super/dashboard");
});

test.afterEach(async () => {
  for (const context of contexts) await context.close().catch(() => undefined);
  contexts.length = 0;
});

test.afterAll(async () => {
  try {
    // Nothing of this spec stays open for today: the day's attention count
    // belongs to the specs that follow. (Check-ins and history are never
    // deleted by design; they belong to this spec's own staff.)
    const own = new Set([a3, a4, a5, b2]);
    const open = ((await getJson(superadmin, `/api/admin/tickets?date=${today}&status=open`)).body.tickets ?? []) as TicketJson[];
    for (const t of open) {
      if (own.has(t.staffId)) await superadmin.post(`/api/admin/tickets/${t.id}/cancel`, { data: {} });
    }
  } finally {
    await adminA.dispose();
    await superadmin.dispose();
    await a3Staff.ctx.dispose();
  }
});

/* ------------------------------------------------------------------ */
/* Department Admin                                                    */
/* ------------------------------------------------------------------ */

test("the page opens on today in Kuwait and shows who is checked in, when and where", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const geocodeCalls: number[] = [];
  let inFlight = 0;
  let mostInFlight = 0;
  const requested: string[] = [];
  const page = await open(adminAState, "/admin/tasks", (p) => {
    // The geocoder is answered here; the page only ever talks to the staff server.
    p.on("request", (r) => requested.push(r.url()));
    p.route("**/backend/api/geocode**", async (route) => {
      geocodeCalls.push(Date.now());
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 250));
      inFlight -= 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ address: "Al Soor Street, Kuwait City" }),
      });
    });
  });
  await settled(page);

  // Today is the server's Kuwait day, and the day stays in the address.
  expect(new URL(page.url()).searchParams.get("date")).toBe(today);
  await expect(tasksTitle(page)).toContainText(dayText(today));

  const checkins = page.getByTestId("checkins-card");
  await expect(page.getByTestId(`checkin-status-${a3}`)).toHaveText("Checked in");
  await expect(page.getByTestId(`checkin-status-${a4}`)).toHaveText("Signed out");
  await expect(page.getByTestId(`checkin-status-${a5}`)).toHaveText("Not checked in");
  // Department B is not this Admin's.
  await expect(page.getByTestId(`checkin-status-${b2}`)).toHaveCount(0);
  // Who never checked in has neither time nor place.
  const a5Line = checkins.getByRole("row").filter({ hasText: OWN.a5 });
  expect(
    await a5Line.getByRole("cell").evaluateAll((cells) => cells.map((c) => (c as HTMLElement).innerText.replace(/\s+/g, " ").trim())),
  ).toEqual([
    `T ${OWN.a5}`,
    "Not checked in",
    "—",
    "—",
    "—",
    "No tasks assigned",
  ]);

  // The times are the Kuwait clock times of the check-in and the sign-out.
  const list = (await getJson(adminA, `/api/admin/checkins?date=${today}`)).body.staff as Array<{
    userId: number;
    checkin: { checkedInAt: string; signedOutAt: string | null } | null;
  }>;
  const a3Line = checkins.getByRole("row").filter({ hasText: OWN.a3 });
  const a4Line = checkins.getByRole("row").filter({ hasText: OWN.a4 });
  const a3Checkin = list.find((s) => s.userId === a3)!.checkin!;
  const a4Checkin = list.find((s) => s.userId === a4)!.checkin!;
  await expect(a3Line).toContainText(kuwaitClock(a3Checkin.checkedInAt));
  await expect(a4Line).toContainText(kuwaitClock(a4Checkin.signedOutAt!));

  // The coordinates stand in for the address until it arrives.
  const location = page.getByTestId(`checkin-location-${a3}`);
  await expect(location).toContainText("29.3759, 47.9774");
  await expect(location).toHaveAttribute("data-resolved", "true", { timeout: 20_000 });
  await expect(location).toContainText("Al Soor Street, Kuwait City");
  await expect(location).toContainText("29.3759, 47.9774");

  // One address at a time, never more than one a second, never the geocoder itself.
  await expect.poll(() => geocodeCalls.length, { timeout: 20_000 }).toBe(2);
  expect(mostInFlight).toBe(1);
  expect(geocodeCalls[1] - geocodeCalls[0]).toBeGreaterThanOrEqual(1000);
  expect(requested.filter((u) => /nominatim|openstreetmap/i.test(u))).toEqual([]);
  await expect(page.getByTestId(`checkin-location-${a4}`)).toHaveAttribute("data-resolved", "true");
  await picture(page, testInfo, "admin-today");
});

test("the banner names the tasks that need attention and leads to the open tasks", async () => {
  await requireTodayWindows();
  await ensureTodayTickets();
  const page = await open(adminAState, `/admin/tasks?date=${today}`);
  await settled(page);

  const summary = (await getJson(adminA, `/api/admin/tickets/summary?date=${today}`)).body;
  expect(summary.overdue!).toBeGreaterThanOrEqual(1);
  const banner = page.getByTestId("tasks-attention");
  await expect(banner).toContainText(
    `${summary.needsAttention} task${summary.needsAttention === 1 ? "" : "s"} need${summary.needsAttention === 1 ? "s" : ""} attention:`,
  );
  await expect(banner).toContainText(`${summary.delayed} delayed, ${summary.overdue} overdue.`);

  // The task whose time passed is marked; nothing pretends it was started.
  const overdue = row(page, a4Overdue);
  await expect(overdue).toContainText("Overdue");
  await expect(overdue).toContainText("Prepare the weekly summary");
  expect(await facts(overdue)).toMatchObject({ "Actual start": "—", "Actual duration": "—" });
  await expect(row(page, a3Today)).toContainText("Scheduled");

  // What the checked-in member has on this day.
  const a3Seq = (await ticketJson(a3Today)).seq;
  const assigned = page.getByTestId(`checkin-tasks-${a3}`);
  await expect(assigned).toContainText("0 of 1 done");
  await expect(assigned).toContainText(`#${a3Seq}`);

  await banner.getByRole("button", { name: /show the open tasks/i }).click();
  await expect(page.getByTestId("tasks-status-filter")).toHaveValue("open");
  await expect(row(page, a3Today)).toBeVisible();
  await expect(row(page, a4Overdue)).toBeVisible();
});

test("tasks are found by task number or by description and narrowed by status and staff member", async () => {
  await requireTodayWindows();
  await ensureTodayTickets();
  const page = await open(adminAState, `/admin/tasks?date=${today}`);
  await settled(page);
  // Everything the list can show today — including what an interrupted earlier attempt left.
  const all = await ticketsOf(today);
  const a3Seq = (await ticketJson(a3Today)).seq;
  const ids = (tickets: TicketJson[]) => tickets.map((t) => t.id).sort((x, y) => x - y);
  const shown = () => expect.poll(() => shownIds(page));

  // A number belongs to one member's day: "#1" shows every member's first task.
  const byNumber = all.filter((t) => t.seq === a3Seq);
  expect(byNumber.length).toBeGreaterThanOrEqual(2);
  const byNumberIds = ids(byNumber);
  for (const typed of [`#${a3Seq}`, `Task ${a3Seq}`, String(a3Seq)]) {
    // From an empty result, so that every spelling really asks the server again.
    await searchFor(page, "no such task", "no such task");
    await searchFor(page, typed, String(a3Seq));
    await shown().toEqual(byNumberIds);
    for (const taskRow of await rows(page).all()) await expect(taskRow).toContainText(`Task #${a3Seq}`);
  }
  // With the member, the number names one task.
  await filterFor(page, "tasks-staff-filter", String(a4), "staffId");
  await shown().toEqual([a4Overdue]);
  await filterFor(page, "tasks-staff-filter", "all", "staffId");
  await shown().toEqual(byNumberIds);

  // By description.
  await searchFor(page, "weekly summary", "weekly summary");
  await shown().toEqual(ids(all.filter((t) => /weekly summary/i.test(t.description))));
  await searchFor(page, "Count the deliveries", "Count the deliveries");
  await shown().toEqual(ids(all.filter((t) => /count the deliveries/i.test(t.description))));
  await searchFor(page, "nothing of that name", "nothing of that name");
  await expect(page.getByTestId("tasks-empty")).toBeVisible();

  // By status.
  await searchFor(page, "", "");
  await shown().toEqual(ids(all));
  await filterFor(page, "tasks-status-filter", "scheduled", "status");
  await shown().toEqual(ids(all.filter((t) => t.status === "scheduled")));
  await expect(row(page, a3Today)).toBeVisible();
  await filterFor(page, "tasks-status-filter", "completed", "status");
  await expect(page.getByTestId("tasks-empty")).toBeVisible();
  await filterFor(page, "tasks-status-filter", "all", "all");
  await shown().toEqual(ids(all));

  // By member.
  await filterFor(page, "tasks-staff-filter", String(a4), "staffId");
  await shown().toEqual(ids(all.filter((t) => t.staffId === a4)));
});

test("a task is assigned through the dialog: staff search, calendar, 12-hour clock, duration or end time, and the day's timeline", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const page = await open(adminAState, "/admin/tasks");
  await settled(page);

  // Another day through the calendar.
  await pickDayInHeader(page, day);
  await expect(tasksTitle(page)).toContainText(dayText(day));
  await expect(page.getByTestId("tasks-empty")).toBeVisible();

  // First task: by duration.
  await page.getByTestId("tasks-new").click();
  await expect(dialog(page, "New task")).toBeVisible();
  await expect(dialog(page, "New task")).toContainText("Choose a staff member and a day");
  await expect(page.getByTestId("ticket-mode-duration")).toHaveAttribute("aria-selected", "true");
  await pickStaff(page, "A3", a3);
  await expect(page.getByTestId("ticket-staff-search")).toHaveValue(OWN.a3);
  await expect(page.getByTestId("schedule-draft-hint")).toContainText("First task of the day.");
  await expect(page.getByTestId("schedule-draft-hint")).toContainText("No upcoming task.");
  await setTime(page, "Start time", "09", "00", "AM");
  await page.getByLabel("Duration hours").selectOption("1");
  await page.getByLabel("Duration minutes").selectOption("30");
  await fillTicketDetails(page, "Morning stock count");
  t1 = (await save(page, "POST", "/backend/api/admin/tickets")).id;
  await expect(page.getByTestId("tasks-notice")).toHaveText(`Task #1 assigned to ${OWN.a3}.`);
  await expect(dialog(page, "New task")).toHaveCount(0);

  const first = rows(page).filter({ hasText: "Morning stock count" });
  await expect(first).toHaveCount(1);
  await expect(first).toContainText("Task #1");
  await expect(first).toContainText("Scheduled");
  await expect(first).toContainText(OWN.a3);
  const firstFacts = await facts(first);
  expect(firstFacts.Date).toContain(dayText(day));
  expect(firstFacts).toMatchObject({
    Scheduled: "09:00 AM – 10:30 AM",
    "Expected duration": "1h 30m",
    "Actual start": "—",
    "Actual end": "—",
    "Actual duration": "—",
  });

  // Second task: by end time. The timeline names the free time before it.
  await page.getByTestId("tasks-new").click();
  await pickStaff(page, "A3", a3);
  await setTime(page, "Start time", "11", "00", "AM");
  await page.getByTestId("ticket-mode-end").click();
  await expect(page.getByTestId("ticket-mode-end")).toHaveAttribute("aria-selected", "true");
  await setTime(page, "End time", "12", "00", "PM");
  await expect(page.getByTestId("schedule-draft-hint")).toContainText("This will be the 2nd task of the day.");
  await expect(page.getByTestId("schedule-draft-hint")).toContainText("No upcoming task.");
  await expect(page.getByTestId("timeline-draft-row")).toContainText("New task");
  // The timeline keeps the page's 12-hour clock.
  await expect(page.getByTestId(`timeline-task-${t1}`)).toContainText("09:00 AM – 10:30 AM");
  await expect(page.getByTestId("timeline-draft-row")).toContainText("11:00 AM – 12:00 PM");
  await expect(page.locator('[data-testid="timeline-gap"]').last()).toHaveText("30m free");
  await picture(page, testInfo, "dialog-new-task");
  await fillTicketDetails(page, "Call the supplier about the late delivery");
  t2 = (await save(page, "POST", "/backend/api/admin/tickets")).id;
  await expect(page.getByTestId("tasks-notice")).toHaveText(`Task #2 assigned to ${OWN.a3}.`);
  const second = rows(page).filter({ hasText: "Call the supplier" });
  await expect(second).toContainText("Task #2");
  expect(await facts(second)).toMatchObject({ Scheduled: "11:00 AM – 12:00 PM", "Expected duration": "1h 00m" });

  // In schedule order, and the same on the server.
  await expect(rows(page).first()).toHaveAttribute("data-testid", `task-row-${t1}`);
  await expect(rows(page).last()).toHaveAttribute("data-testid", `task-row-${t2}`);
  const list = await ticketsOf(day);
  expect(list.map((t) => [t.id, t.seq, t.staffId, t.status])).toEqual([
    [t1, 1, a3, "scheduled"],
    [t2, 2, a3, "scheduled"],
  ]);
  // The page shows both, by number.
  await expect(row(page, t1)).toContainText("Task #1");
  await expect(row(page, t2)).toContainText("Task #2");
  await picture(page, testInfo, "admin-tasks-list");
});

test("an overlapping time is refused and the task in the way is marked; a wrong time never reaches the server", async ({}, testInfo) => {
  await ensureDayTickets();
  const page = await open(adminAState, `/admin/tasks?date=${day}`);
  await settled(page);
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/backend/api/admin/tickets") sent.push(r.postData() ?? "");
  });

  await page.getByTestId("tasks-new").click();
  await pickStaff(page, "A3", a3);
  await setTime(page, "Start time", "09", "30", "AM");

  // The end before the start is caught on the page.
  await page.getByTestId("ticket-mode-end").click();
  await setTime(page, "End time", "08", "00", "AM");
  await fillTicketDetails(page, "Overlapping work");
  await page.getByTestId("ticket-save").click();
  await expect(page.getByTestId("ticket-error")).toContainText("The end time must be after the start time");
  expect(sent).toEqual([]);

  // A time inside Task #1: the server refuses and names it.
  await setTime(page, "End time", "10", "30", "AM");
  const answered = page.waitForResponse(
    (res) => new URL(res.url()).pathname === "/backend/api/admin/tickets" && res.request().method() === "POST",
  );
  await page.getByTestId("ticket-save").click();
  const refused = await answered;
  expect(refused.status()).toBe(409);
  await expect(page.getByTestId("ticket-error")).toBeVisible();
  await expect(page.getByTestId(`timeline-task-${t1}`)).toContainText("Overlaps this time");
  await expect(page.getByTestId("timeline-draft-row")).toContainText("New task");
  expect(sent).toHaveLength(1);
  await expect(dialog(page, "New task")).toBeVisible();
  await picture(page, testInfo, "dialog-overlap");

  // Nothing was saved.
  expect((await getJson(adminA, `/api/admin/tickets?date=${day}`)).body.tickets).toHaveLength(2);
});

test("edit, reschedule and reassign: the number follows the rules and the history records every step", async ({}, testInfo) => {
  test.setTimeout(240_000);
  await ensureDayTickets();
  const page = await open(adminAState, `/admin/tasks?date=${day}`);
  await settled(page);
  const row2 = row(page, t2);
  const patchPath = `/backend/api/admin/tickets/${t2}`;

  // Another description: the same number.
  await page.getByTestId(`task-edit-${t2}`).click();
  await expect(dialog(page, "Edit task #2")).toBeVisible();
  await expect(dialog(page, "Edit task #2")).toContainText(OWN.a3);
  await fillTicketDetails(page, "Call the supplier and the transport company");
  await save(page, "PATCH", patchPath);
  await expect(row2).toContainText("Call the supplier and the transport company");
  await expect(row2).toContainText("Task #2");

  // Reschedule: the dialog opens on the date; another time keeps the number.
  await page.getByTestId(`task-reschedule-${t2}`).click();
  await expect(dialog(page, "Edit task #2")).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("ticket-date");
  await setTime(page, "Start time", "01", "00", "PM");
  await setTime(page, "End time", "02", "00", "PM");
  await save(page, "PATCH", patchPath);
  await expect(row2).toContainText("Task #2");
  await expect(row2).toContainText(OWN.a3);
  await expect(row2).toContainText("originally 11:00 AM – 12:00 PM");
  expect((await facts(row2)).Date).toContain(dayText(day));
  expect(await facts(row2)).toMatchObject({ Scheduled: "01:00 PM – 02:00 PM" });

  // Another day: the next number of that day, and the page follows the task.
  await page.getByTestId(`task-reschedule-${t2}`).click();
  await pickDayInDialog(page, later);
  await save(page, "PATCH", patchPath);
  await expect(page).toHaveURL(new RegExp(`date=${later}`));
  await expect(tasksTitle(page)).toContainText(dayText(later));
  await expect(row2).toContainText("Task #1");
  expect((await facts(row2)).Date).toContain(dayText(later));
  expect(await facts(row2)).toMatchObject({ Scheduled: "01:00 PM – 02:00 PM" });

  // Another member: the dialog opens on the staff member; the next number of that day.
  await page.getByTestId(`task-reassign-${t2}`).click();
  await expect(dialog(page, "Edit task #1")).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("ticket-staff");
  await pickStaff(page, "A4", a4);
  await save(page, "PATCH", patchPath);
  await expect(row2).toContainText("Task #1");
  await expect(row2).toContainText(OWN.a4);

  // The history says what happened, oldest first.
  await page.getByTestId(`task-history-${t2}`).click();
  await expect(page.getByTestId("ticket-history")).toBeVisible();
  expect(await eventTypes(page)).toEqual(["created", "edited_description", "edited_time", "rescheduled", "reassigned"]);
  await expect(page.locator('[data-event-type="edited_time"]')).toContainText("11:00 AM – 12:00 PM → 01:00 PM – 02:00 PM");
  await expect(page.locator('[data-event-type="rescheduled"]')).toContainText(`Task #2 → #1`);
  await expect(page.locator('[data-event-type="reassigned"]')).toContainText(`${OWN.a3} → ${OWN.a4}`);
  await expect(page.locator('[data-event-type="edited_description"]')).toContainText(
    "“Call the supplier about the late delivery” → “Call the supplier and the transport company”",
  );
  // Every step was an Admin's.
  await expect(page.locator('[data-event-type="reassigned"]')).toContainText("by Tickets Admin A");
  await picture(page, testInfo, "history");

  // The ticket itself never changed its id.
  const api = await ticketJson(t2);
  expect(api).toMatchObject({
    id: t2,
    staffId: a4,
    scheduledDate: later,
    seq: 1,
    description: "Call the supplier and the transport company",
    status: "scheduled",
  });
  // The day it left still shows the other task under its own number.
  const leftBehind = (await getJson(adminA, `/api/admin/tickets?date=${day}`)).body.tickets!;
  expect(leftBehind.map((t) => [t.id, t.seq])).toEqual([[t1, 1]]);
});

test("a task is cancelled with its reason, becomes read-only and keeps its history", async () => {
  await ensureDayTickets();
  const page = await open(adminAState, `/admin/tasks?date=${day}`);
  await settled(page);
  const row1 = row(page, t1);

  await page.getByTestId(`task-cancel-${t1}`).click();
  await expect(dialog(page, "Cancel task #1")).toBeVisible();
  await page.getByTestId("cancel-reason").fill("The delivery was postponed");
  const answered = page.waitForResponse(
    (res) => new URL(res.url()).pathname === `/backend/api/admin/tickets/${t1}/cancel`,
  );
  await page.getByTestId("cancel-confirm").click();
  expect((await answered).ok()).toBe(true);
  await expect(page.getByTestId("tasks-notice")).toHaveText("Task #1 cancelled.");
  await expect(row1).toContainText("Cancelled");
  await expect(row1).toContainText("Reason: The delivery was postponed");
  await expect(row1).toContainText("Task #1");
  await expectReadOnly(row1, t1);

  await row1.getByTestId(`task-history-${t1}`).click();
  await expect(page.getByTestId("ticket-history")).toBeVisible();
  expect(await eventTypes(page)).toEqual(["created", "cancelled"]);
  await expect(page.locator('[data-event-type="cancelled"]')).toContainText("Reason: The delivery was postponed");

  // A cancelled task does not hold its time any more.
  expect(await ticketJson(t1)).toMatchObject({ id: t1, seq: 1, status: "cancelled", cancellationReason: "The delivery was postponed" });
});

test("a started task is read-only and shows the actual start, end and duration", async ({}, testInfo) => {
  await requireTodayWindows();
  await ensureTodayTickets();
  // A task can be started once: an earlier attempt of this test that failed after the start cannot be repeated.
  expect((await ticketJson(a3Today)).status, "the ticket must not have been started before").toBe("scheduled");
  const started = await startTicket(a3Staff, a3Today);
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const taskId = Number(started.body.task!.id);

  const page = await open(adminAState, `/admin/tasks?date=${today}`);
  await settled(page);
  const current = row(page, a3Today);
  await expect(current).toContainText("In Progress");
  await expect(current).toContainText(`Task #${(await ticketJson(a3Today)).seq}`);
  expect(await facts(current)).toMatchObject({
    "Actual start": kuwaitClock(started.body.task!.startTime),
    "Actual end": "Running",
    "Actual duration": "—",
  });
  await expectReadOnly(current, a3Today);
  const assigned = page.getByTestId(`checkin-tasks-${a3}`);
  await expect(assigned).toContainText("0 of 1 done");
  await expect(assigned).toContainText("1 running");
  await picture(page, testInfo, "admin-today-in-progress");

  // The member ends the task; the row shows what actually happened.
  const ended = await endTask(a3Staff, taskId);
  expect(ended.status, JSON.stringify(ended.body)).toBe(200);
  await exec(`UPDATE tasks SET end_time = start_time + interval '45 minutes' WHERE id = $1`, [taskId]);
  await page.reload();
  await settled(page);
  await expect(current).toContainText("Completed");
  const api = await ticketJson(a3Today);
  expect(await facts(current)).toMatchObject({
    "Actual start": kuwaitClock(api.task!.startTime),
    "Actual end": kuwaitClock(api.task!.endTime!),
    "Actual duration": "45m",
  });
  await expectReadOnly(current, a3Today);
  await expect(page.getByTestId(`checkin-tasks-${a3}`)).toContainText("1 of 1 done");
  // The banner stays as long as a task of the day still needs attention.
  await expect(page.getByTestId("tasks-attention")).toContainText("overdue.");
});

test("the pages keep their guards: a Department Admin and an anonymous visitor", async () => {
  // A Department Admin has no Superadmin console.
  const admin = await open(adminAState, "/admin/tasks");
  await admin.goto("/admin/super/tasks");
  // The Superadmin layout sends a Department Admin back to their own dashboard.
  await admin.waitForURL((url) => url.pathname === "/admin/dashboard", { timeout: 120_000 });

  // Without a session: the login page, and nothing of the tasks on the way.
  const context = await newContext();
  const anonymous = await context.newPage();
  anonymous.setDefaultNavigationTimeout(240_000);
  const data: Array<{ url: string; status: number }> = [];
  anonymous.on("response", (res) => {
    if (new URL(res.url()).pathname.startsWith("/backend/api/admin/")) data.push({ url: res.url(), status: res.status() });
  });
  await anonymous.goto("/admin/tasks");
  await anonymous.waitForURL((url) => url.pathname === "/admin/login", { timeout: 240_000 });
  await expect(anonymous.locator("#admin-email")).toBeVisible();
  expect(data).toEqual([]);
});

/* ------------------------------------------------------------------ */
/* Superadmin                                                          */
/* ------------------------------------------------------------------ */

test("the Superadmin page shows every department, follows the department filter and offers the departments in the dialog", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const page = await open(superState, `/admin/super/tasks?date=${today}`);
  await settled(page);
  await expect(page.getByTestId("superadmin-nav")).toBeVisible();

  // Everyone, with their department.
  const checkins = page.getByTestId("checkins-card");
  await expect(page.getByTestId(`checkin-status-${b2}`)).toHaveText("Not checked in");
  await expect(checkins.getByRole("row").filter({ hasText: OWN.b2 })).toContainText(DEPARTMENTS.B);
  await expect(checkins.getByRole("row").filter({ hasText: OWN.a3 })).toContainText(DEPARTMENTS.A);
  await expect(page.getByTestId(`checkin-status-${a3}`)).toHaveText("Checked in");
  await picture(page, testInfo, "super-today");

  // The filter of the console narrows both lists.
  const deptB = await departmentIdByName(DEPARTMENTS.B);
  const deptA = await departmentIdByName(DEPARTMENTS.A);
  const reloaded = page.waitForResponse((res) => {
    const url = new URL(res.url());
    return url.pathname === "/backend/api/admin/checkins" && url.searchParams.get("departmentId") === String(deptB);
  });
  await page.getByTestId("department-filter").selectOption({ label: DEPARTMENTS.B });
  await reloaded;
  await expect(page.getByTestId(`checkin-status-${b2}`)).toBeVisible();
  await expect(page.getByTestId(`checkin-status-${a3}`)).toHaveCount(0);
  await expect(page.getByTestId(`checkin-status-${a4}`)).toHaveCount(0);
  await expect(checkins.getByRole("row").filter({ hasText: DEPARTMENTS.A })).toHaveCount(0);

  // A task for a member of Department B on the far day.
  await pickDayInHeader(page, day);
  await expect(page.getByTestId("tasks-empty")).toBeVisible();
  await page.getByTestId("tasks-new").click();
  await expect(dialog(page, "New task")).toBeVisible();
  await page.getByTestId("ticket-staff-department").selectOption({ label: DEPARTMENTS.B });
  await picture(page, testInfo, "dialog-super-departments");
  await page.getByTestId("ticket-staff-search").click();
  const offered = page.locator('[data-testid="ticket-staff-option"]');
  // Every member of Department B — and nobody of Department A.
  const seededB1 = await userIdByName(STAFF.b1);
  const offeredIds = await offered.evaluateAll((els) => els.map((e) => Number(e.getAttribute("data-user-id"))));
  expect(offeredIds.sort((x, y) => x - y)).toEqual([seededB1, b2].sort((x, y) => x - y));
  await page.locator(`[data-testid="ticket-staff-option"][data-user-id="${b2}"]`).click();
  await setTime(page, "Start time", "02", "00", "PM");
  await page.getByLabel("Duration hours").selectOption("0");
  await page.getByLabel("Duration minutes").selectOption("30");
  await fillTicketDetails(page, "Check the cold storage");
  await save(page, "POST", "/backend/api/admin/tickets");
  await expect(page.getByTestId("tasks-notice")).toHaveText(`Task #1 assigned to ${OWN.b2}.`);

  // Department B's list holds the new task; Department A's list holds no member of B.
  const bTickets = (await getJson(superadmin, `/api/admin/tickets?date=${day}&departmentId=${deptB}`)).body.tickets!;
  expect(bTickets.map((t) => [t.seq, t.staffId, t.description])).toEqual([[1, b2, "Check the cold storage"]]);
  const aTickets = (await getJson(superadmin, `/api/admin/tickets?date=${day}&departmentId=${deptA}`)).body.tickets!;
  expect(aTickets.map((t) => t.staffId)).not.toContain(b2);
  await picture(page, testInfo, "super-tasks-list");
});

test("a Superadmin who opens the Department Admin page is moved to the Superadmin page", async () => {
  const context = await newContext({ storageState: superState });
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(240_000);
  await page.goto("/admin/tasks");
  await page.waitForURL((url) => url.pathname === "/admin/super/tasks", { timeout: 240_000 });
  await expect(page.getByRole("heading", { level: 1, name: "Daily Tasks" })).toBeVisible();
  await expect(page.getByTestId("superadmin-nav")).toBeVisible();
  await settled(page);
});
