import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { ACCOUNTS, ADMIN_URL, BROWSER_TZ, DEPARTMENTS } from "./env";
import { departmentIdByName, exec, kuwaitDay, rows, userIdByName } from "./db";
import { adminContext, createTicket } from "./helpers";

/**
 * Tooltips on the Admin and Superadmin icon-only actions.
 *
 * Mouse: a styled tooltip after a short delay, gone on leave and on click.
 * Keyboard: shown on focus, dismissed by Escape. Touch: never shown, and the
 * tap still does exactly what it did. Never clipped, never over the control.
 */

const RUN = `${Date.now()}`;
const NAME = `Tooltip Member ${RUN}`;
let memberId = 0;
let taskId = 0;
let day = "";
let browserRef: Browser;
const states: Record<string, Awaited<ReturnType<BrowserContext["storageState"]>>> = {};
const contexts: BrowserContext[] = [];

const T = JSON.parse(readFileSync(path.resolve(__dirname, "../../admin-app/lib/admin-translations.json"), "utf8")) as Record<
  string,
  Record<string, { en: string; ar: string }>
>;
const tr = (lang: "en" | "ar", section: string, key: string) => T[section][key][lang];

test.beforeAll(async ({ browser }) => {
  browserRef = browser;
  const dept = await departmentIdByName(DEPARTMENTS.A);
  await exec(`INSERT INTO users (name, role, department_id, is_active) VALUES ($1, 'labor', $2, true)`, [NAME, dept]);
  memberId = await userIdByName(NAME);
  day = await kuwaitDay(95);
  const sup = await adminContext("superadmin");
  const made = await createTicket(sup, { staffId: memberId, date: day, startTime: "09:00", durationMinutes: 60, issue: "Tooltip target task" });
  expect(made.status).toBe(201);
  const [r] = await rows<{ id: number }>(`SELECT id FROM task_tickets WHERE staff_id = $1`, [memberId]);
  taskId = Number(r.id);
  for (const [kind, lands] of [["adminA", "/admin/dashboard"], ["superadmin", "/admin/super/dashboard"]] as const) {
    const context = await browser.newContext({ baseURL: ADMIN_URL, timezoneId: BROWSER_TZ, locale: "en-US" });
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(240_000);
    await page.goto("/admin/login");
    await page.fill("#admin-email", ACCOUNTS[kind].email);
    await page.fill("#admin-password", ACCOUNTS[kind].password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname === lands, { timeout: 240_000 });
    states[kind] = await context.storageState();
    await context.close();
  }
});

test.afterAll(async () => {
  for (const c of contexts) await c.close().catch(() => undefined);
});

async function open(
  kind: "adminA" | "superadmin",
  lang: "en" | "ar",
  opts: { width?: number; height?: number; touch?: boolean } = {},
) {
  const route = kind === "adminA" ? `/admin/tasks?date=${day}` : `/admin/super/tasks?date=${day}`;
  const context = await browserRef.newContext({
    baseURL: ADMIN_URL,
    storageState: states[kind],
    timezoneId: BROWSER_TZ,
    locale: lang === "ar" ? "ar" : "en-US",
    viewport: { width: opts.width ?? 1280, height: opts.height ?? 900 },
    ...(opts.touch ? { hasTouch: true, isMobile: true } : {}),
  });
  contexts.push(context);
  if (lang === "ar") await context.addInitScript(() => localStorage.setItem("blk-admin-lang", "ar"));
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(240_000);
  await page.goto(route);
  await expect(page.getByTestId(`task-history-${taskId}`)).toBeVisible({ timeout: 240_000 });
  return page;
}

const tip = (page: Page) => page.getByRole("tooltip");
/** TICKETS_SCREENSHOTS=1: a close-up of the control and its tooltip, for looking at. */
async function shot(page: Page, name: string, around: Locator) {
  if (process.env.TICKETS_SCREENSHOTS !== "1") return;
  const dir = path.resolve("..", "e2e-tickets-test-results", "tooltips");
  mkdirSync(dir, { recursive: true });
  const a = await box(around);
  const vp = page.viewportSize()!;
  const x = Math.max(0, a.x - 360), y = Math.max(0, a.y - 70);
  await page.screenshot({ path: path.join(dir, `${name}.png`), clip: { x, y, width: Math.min(720, vp.width - x), height: Math.min(190, vp.height - y) } });
}
async function away(page: Page) {
  await page.mouse.move(2, 2);
  await expect(tip(page)).toHaveCount(0);
  await page.waitForTimeout(420); // out of the "next tip at once" window
}
const box = async (l: Locator) => (await l.boundingBox())!;

const ACTIONS = (lang: "en" | "ar") =>
  [
    ["task-edit", tr(lang, "tasks", "tipEdit")],
    ["task-reschedule", tr(lang, "tasks", "tipReschedule")],
    ["task-reassign", tr(lang, "tasks", "tipReassign")],
    ["task-history", tr(lang, "tasks", "tipHistory")],
    ["task-cancel", tr(lang, "tasks", "cancelTask")],
  ] as const;

for (const kind of ["adminA", "superadmin"] as const) {
  for (const lang of ["en", "ar"] as const) {
    test(`${kind} ${lang}: each task action shows its own tooltip after a delay and hides on leave`, async () => {
      test.setTimeout(240_000);
      const page = await open(kind, lang);
      for (const [id, text] of ACTIONS(lang)) {
        const btn = page.getByTestId(`${id}-${taskId}`);
        await expect(btn, `${id} has no native title any more`).not.toHaveAttribute("title", /.+/);
        await btn.hover();
        await page.waitForTimeout(150);
        await expect(tip(page), `${id}: not yet, the delay has not passed`).toHaveCount(0);
        await expect(tip(page), `${id}: appears`).toHaveText(text, { timeout: 2000 });

        if (id === "task-reassign" || id === "task-cancel") await shot(page, `${kind}-${lang}-${id}`, btn);
        // It lives on <body> (so no card, table or scroll area can clip it), stays on screen
        // and never sits on the control it describes.
        const t = tip(page);
        expect(await t.evaluate((el) => el.parentElement === document.body)).toBe(true);
        const tb = await box(t);
        const ab = await box(btn);
        const vp = page.viewportSize()!;
        expect(tb.x).toBeGreaterThanOrEqual(0);
        expect(tb.y).toBeGreaterThanOrEqual(0);
        expect(tb.x + tb.width).toBeLessThanOrEqual(vp.width);
        expect(tb.y + tb.height).toBeLessThanOrEqual(vp.height);
        const overlaps = tb.x < ab.x + ab.width && tb.x + tb.width > ab.x && tb.y < ab.y + ab.height && tb.y + tb.height > ab.y;
        expect(overlaps, `${id}: tooltip must not cover its own button`).toBe(false);
        expect(await t.evaluate((el) => getComputedStyle(el).direction)).toBe(lang === "ar" ? "rtl" : "ltr");
        // The tooltip text is exposed to assistive tech when it adds to the name.
        if (id !== "task-cancel") {
          const describedBy = await btn.getAttribute("aria-describedby");
          expect(describedBy).toBe(await t.getAttribute("id"));
        }
        await away(page);
        await expect(btn).not.toHaveAttribute("aria-describedby", /.+/);
      }
    });
  }
}

test("keyboard: focus shows the tooltip at once, Escape dismisses it, and the action still works", async () => {
  test.setTimeout(240_000);
  const page = await open("adminA", "en");
  const target = `task-reassign-${taskId}`;
  await page.getByTestId("tasks-new").focus();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    if ((await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))) === target) break;
  }
  await expect(page.getByTestId(target)).toBeFocused();
  await expect(tip(page)).toHaveText(tr("en", "tasks", "tipReassign"), { timeout: 400 }); // no hover delay for keyboard users
  await page.keyboard.press("Escape");
  await expect(tip(page)).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Tab on: the next control gets its own tip, the previous one is gone.
  await page.keyboard.press("Tab");
  await expect(tip(page)).toHaveText(tr("en", "tasks", "tipHistory"), { timeout: 400 });
  await expect(tip(page)).toHaveCount(1);

  // Enter activates the control and clears the tip.
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(tip(page)).toHaveCount(0);
});

test("clicking works exactly as before and a tooltip shows above an open dialog", async () => {
  test.setTimeout(240_000);
  const page = await open("superadmin", "en");
  const history = page.getByTestId(`task-history-${taskId}`);
  await history.hover();
  await expect(tip(page)).toBeVisible();
  await history.click();
  await expect(tip(page)).toHaveCount(0); // a click dismisses it
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();

  const close = dialog.locator('button[aria-label="Close"]');
  await close.hover();
  await expect(tip(page)).toHaveText("Close", { timeout: 2000 });
  // Painted above the dialog's backdrop: the tooltip, not the backdrop, is hit at its centre.
  const tb = await box(tip(page));
  const topmost = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x, y)?.closest('[role="tooltip"]') !== null,
    [tb.x + tb.width / 2, tb.y + tb.height / 2],
  );
  expect(topmost).toBe(true);
  await close.click();
  await expect(dialog).toHaveCount(0);
});

test("the header controls: Language and Account open their tip below, inside the screen", async () => {
  test.setTimeout(240_000);
  const page = await open("adminA", "en");
  for (const [testid, text] of [["admin-language-toggle", "Language"], ["account-menu", "Account"]] as const) {
    const btn = page.getByTestId(testid);
    await btn.hover();
    await expect(tip(page)).toHaveText(text, { timeout: 2000 });
    const tb = await box(tip(page));
    const ab = await box(btn);
    expect(tb.y, `${testid}: flips below the control instead of leaving the top of the screen`).toBeGreaterThanOrEqual(ab.y + ab.height);
    await expect(btn).not.toHaveAttribute("title", /.+/);
    await shot(page, `header-${testid}`, btn);
    await away(page);
  }
});

test("a narrow window keeps the tooltip inside the screen (RTL too)", async () => {
  test.setTimeout(240_000);
  for (const lang of ["en", "ar"] as const) {
    const page = await open("adminA", lang, { width: 390, height: 800 });
    const cancel = page.getByTestId(`task-cancel-${taskId}`);
    await cancel.scrollIntoViewIfNeeded();
    await cancel.hover();
    await expect(tip(page)).toHaveText(tr(lang, "tasks", "cancelTask"), { timeout: 2000 });
    const tb = await box(tip(page));
    expect(tb.x).toBeGreaterThanOrEqual(0);
    expect(tb.x + tb.width).toBeLessThanOrEqual(390);
  }
});

test("touch: a tap does what it always did and no tooltip ever appears", async () => {
  test.setTimeout(240_000);
  const page = await open("adminA", "en", { width: 390, height: 800, touch: true });
  const history = page.getByTestId(`task-history-${taskId}`);
  await history.scrollIntoViewIfNeeded();
  await history.tap();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.waitForTimeout(900); // longer than the hover delay
  await expect(tip(page)).toHaveCount(0);
  await page.getByRole("dialog").locator('button[aria-label="Close"]').tap();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.waitForTimeout(600);
  await expect(tip(page)).toHaveCount(0);
});

test("the show/hide password control on the sign-in page", async () => {
  test.setTimeout(240_000);
  const context = await browserRef.newContext({ baseURL: ADMIN_URL, timezoneId: BROWSER_TZ, locale: "en-US" });
  contexts.push(context);
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(240_000);
  await page.goto("/admin/login");
  const eye = page.getByRole("button", { name: "Show password" });
  await eye.hover();
  await expect(tip(page)).toHaveText("Show password", { timeout: 2000 });
  await eye.click();
  await expect(page.locator("#admin-password")).toHaveAttribute("type", "text");
  await expect(tip(page)).toHaveCount(0);
  await away(page);
  await page.getByRole("button", { name: "Hide password" }).hover();
  await expect(tip(page)).toHaveText("Hide password", { timeout: 2000 });
});
