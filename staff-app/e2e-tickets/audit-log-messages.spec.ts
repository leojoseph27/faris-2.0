import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { ACCOUNTS, ADMIN_URL, BROWSER_TZ, STAFF } from "./env";
import { exec, rows, userIdByName } from "./db";
import { adminContext } from "./helpers";
import { adminTranslate, type AdminLang } from "../../admin-app/lib/i18n";
import {
  KNOWN_AUDIT_ACTIONS,
  formatAuditEntry,
  humanizeAction,
  parseDetails,
  type AuditEntryLike,
} from "../../admin-app/lib/auditMessages";

/**
 * Superadmin Audit Log: human-readable messages for every recorded action.
 * Part 1 drives the formatter directly (no browser). Part 2 seeds one entry
 * of every kind into the scratch database - plus a real staff PIN reset
 * through the API - and reads the real page in English, Arabic and on a phone.
 */

const tFor = (lang: AdminLang) => (key: string, params?: Record<string, string | number>) => adminTranslate(lang, key, params);
const ctx = {
  departmentNames: { "1": "Kitchen", "2": "Stores" },
  formatDuration: (s: number) => `${Math.floor(s / 60)} min`,
  formatDateTime: (iso: string) => iso.slice(0, 10),
};
const entry = (over: Partial<AuditEntryLike>): AuditEntryLike => ({
  action: "staff.pin_reset",
  actorEmail: "leo@example.test",
  actorName: "Leo",
  targetType: "staff",
  targetId: 7,
  targetLabel: "Ahmed",
  details: {},
  ...over,
});
const everything = (m: ReturnType<typeof formatAuditEntry>) => [m.title, m.summary, ...m.details].join(" | ");
const BAD = /\{|\}|\[object|undefined|null|NaN|wasPinSet|departmentId|credentialGenerated|sessionsInvalidated|phraseConfirmed|durationSec/;

/** One realistic record per action, the way the writers store them today. */
const SAMPLES: AuditEntryLike[] = [
  entry({ action: "department.create", targetType: "department", targetLabel: "Kitchen", details: { description: "Hot line" } }),
  entry({ action: "department.update", targetType: "department", targetLabel: "Kitchen", details: { before: { name: "Cafe", description: "a" }, after: { name: "Kitchen", description: "b" } } }),
  entry({ action: "department.archive", targetType: "department", targetLabel: "Kitchen", details: { id: 1, name: "Kitchen", movedTo: { id: 2, name: "Stores" }, movedAdmins: 1, movedStaff: 3, remainingAdmins: 0, remainingStaff: 0, tasksActive: 0, phraseConfirmed: true } }),
  entry({ action: "department.restore", targetType: "department", targetLabel: "Kitchen", details: {} }),
  entry({ action: "admin.create", targetType: "admin", targetLabel: "boss@example.test", details: { name: "Boss", departmentId: 1, departmentName: "Kitchen", credentialGenerated: true } }),
  entry({ action: "admin.reassign", targetType: "admin", targetLabel: "boss@example.test", details: { from: { departmentId: 1, departmentName: "Kitchen" }, to: { departmentId: 2, departmentName: "Stores" } } }),
  entry({ action: "admin.activate", targetType: "admin", targetLabel: "boss@example.test", details: { departmentId: 1, departmentName: "Kitchen" } }),
  entry({ action: "admin.deactivate", targetType: "admin", targetLabel: "boss@example.test", details: { departmentId: 1, departmentName: "Kitchen" } }),
  entry({ action: "admin.reset_password", targetType: "admin", targetLabel: "boss@example.test", details: { credentialGenerated: true, sessionsInvalidated: true } }),
  entry({ action: "staff.reassign", details: { from: { departmentId: 1, departmentName: "Kitchen" }, to: { departmentId: 2, departmentName: "Stores" } } }),
  entry({ action: "task.stop", targetType: "task", targetLabel: "#12", details: { staffId: 7, staffName: "Ahmed", taskNumber: 12, startedAt: "2026-12-01T05:00:00Z", endedAt: "2026-12-01T06:00:00Z", durationSec: 3600 } }),
  entry({ action: "staff.pin_reset", details: { departmentId: 1, wasPinSet: true } }),
];

test("formatter: every recorded action type has a message in English and Arabic, and never leaks raw data", () => {
  expect(SAMPLES.map((s) => s.action).sort()).toEqual([...KNOWN_AUDIT_ACTIONS].sort());
  for (const lang of ["en", "ar"] as const) {
    const t = tFor(lang);
    for (const s of SAMPLES) {
      const m = formatAuditEntry(s, t, ctx);
      const all = everything(m);
      expect(all, `${lang} ${s.action}`).not.toMatch(BAD);
      expect(m.title, s.action).not.toBe(humanizeAction(s.action)); // a real, translated title
      expect(m.title.startsWith("audit."), s.action).toBe(false);
      expect(m.summary.startsWith("audit."), s.action).toBe(false);
      expect(m.summary, `${lang} ${s.action} names the actor`).toContain("Leo");
      expect(m.summary, `${lang} ${s.action} names the record`).toContain(String(s.targetLabel));
      for (const line of m.details) expect(line.startsWith("audit."), `${s.action}: ${line}`).toBe(false);
    }
  }
  const en = (a: string) => formatAuditEntry(SAMPLES.find((s) => s.action === a)!, tFor("en"), ctx);
  expect(en("department.archive").details.join(" ")).toContain("4 member(s) moved to Stores");
  expect(en("admin.reassign").details).toContain("Department: Kitchen → Stores.");
  expect(en("task.stop").details.join(" ")).toContain("Worked for 60 min.");
  expect(en("task.stop").details.join(" ")).toContain("Staff member: Ahmed.");
});

test("formatter: staff PIN reset - wasPinSet true / false", () => {
  const t = tFor("en");
  const yes = formatAuditEntry(entry({ targetLabel: null, targetId: null, details: { wasPinSet: true, departmentId: 1 } }), t, ctx);
  expect(yes.title).toBe("Staff PIN reset");
  expect(yes.summary).toBe("Leo reset a staff member's PIN.");
  expect(yes.details).toEqual(["Previous PIN status: a PIN was already configured.", "Department: Kitchen."]);
  const no = formatAuditEntry(entry({ details: { wasPinSet: false, departmentId: 2 } }), t, ctx);
  expect(no.summary).toBe("Leo reset the PIN of the staff member Ahmed.");
  expect(no.details).toEqual(["Previous PIN status: no PIN had been configured.", "Department: Stores."]);
  // The id cannot be resolved: the line is left out rather than showing "1" or "unknown".
  const unresolved = formatAuditEntry(entry({ details: { wasPinSet: true, departmentId: 99 } }), t, {});
  expect(unresolved.details).toEqual(["Previous PIN status: a PIN was already configured."]);
});

test("formatter: missing, null, invalid and non-object details never throw or leak", () => {
  const t = tFor("en");
  for (const details of [undefined, null, "", "{not json", "[1,2]", 42, true, '{"wasPinSet":', ["x"]]) {
    for (const s of SAMPLES) {
      const m = formatAuditEntry({ ...s, details }, t, ctx);
      expect(everything(m), `${s.action} / ${JSON.stringify(details)}`).not.toMatch(BAD);
      expect(m.summary.length).toBeGreaterThan(5);
    }
  }
  // A JSON string is parsed; garbage becomes {}.
  expect(parseDetails('{"wasPinSet":true}')).toEqual({ wasPinSet: true });
  expect(parseDetails("{oops")).toEqual({});
  expect(parseDetails(null)).toEqual({});
  const noMeta = formatAuditEntry(entry({ details: undefined }), t, ctx);
  expect(noMeta.summary).toBe("Leo reset the PIN of the staff member Ahmed.");
  expect(noMeta.details).toEqual([]);
  // Wrong types inside known fields are ignored, not printed.
  const odd = formatAuditEntry(entry({ action: "task.stop", targetType: "task", targetLabel: "#3", details: { staffName: { a: 1 }, taskNumber: [], startedAt: "garbage", durationSec: "abc" } }), t, ctx);
  expect(everything(odd)).not.toMatch(BAD);
  expect(odd.details).toEqual([]);
});

test("formatter: unknown future action types get a sensible sentence and only labelled, non-sensitive details", () => {
  for (const lang of ["en", "ar"] as const) {
    const t = tFor(lang);
    const m = formatAuditEntry(
      entry({ action: "report.export_csv", targetType: "report", targetLabel: "Monthly", details: { name: "Q4", internal_flag: true, nested: { a: 1 }, password: "p@ss", newPin: "9999", sessionToken: "tok", weird: null } }),
      t,
      ctx,
    );
    expect(m.title).toBe("Report export csv");
    expect(m.summary).toContain("Leo");
    expect(m.summary).toContain("Monthly");
    expect(m.summary).toContain("Report export csv");
    const all = everything(m);
    expect(all).not.toMatch(BAD);
    expect(all).not.toMatch(/p@ss|9999|tok|internal_flag|weird|nested/);
    expect(m.details.join(" ")).toContain("Q4");
  }
  // The server's English label is preferred when it has one.
  const labelled = formatAuditEntry(entry({ action: "x.y" }), tFor("en"), { serverLabels: { "x.y": "Something happened" } });
  expect(labelled.title).toBe("Something happened");
  expect(humanizeAction("")).toBe("—");
  expect(humanizeAction("a.b_cD")).toBe("A b c d");
});

test("formatter: missing actor and missing target", () => {
  const t = tFor("en");
  const noActor = formatAuditEntry(entry({ actorName: null, actorEmail: "" }), t, ctx);
  expect(noActor.summary).toBe("An administrator reset the PIN of the staff member Ahmed.");
  const emailOnly = formatAuditEntry(entry({ actorName: null, actorEmail: "x@example.test" }), t, ctx);
  expect(emailOnly.summary).toContain("x@example.test");
  const noTarget = formatAuditEntry(entry({ targetLabel: null, targetId: null }), t, ctx);
  expect(noTarget.target).toBeNull();
  expect(noTarget.summary).toBe("Leo reset a staff member's PIN.");
  const idOnly = formatAuditEntry(entry({ targetLabel: null, targetId: 7 }), t, ctx);
  expect(idOnly.summary).toContain("#7");
  for (const s of SAMPLES) {
    const m = formatAuditEntry({ ...s, actorName: null, actorEmail: null, targetLabel: null, targetId: null }, t, ctx);
    expect(everything(m), s.action).not.toMatch(BAD);
  }
});

test("formatter: credentials and PIN values are never read, even when an old record holds them", () => {
  const t = tFor("en");
  const secrets = { password: "SuperSecret1", passwordHash: "$2b$10$abcdef", newPin: "4821", pin: "1234", token: "tok_live_1", cookie: "sess=abc", authorization: "Bearer zzz", wasPinSet: true, credentialGenerated: true };
  for (const s of SAMPLES) {
    const m = formatAuditEntry({ ...s, details: { ...(s.details as object), ...secrets } }, t, ctx);
    expect(everything(m), s.action).not.toMatch(/SuperSecret1|\$2b\$|4821|1234|tok_live_1|sess=abc|Bearer|zzz/);
  }
});

/* ------------------------------ real page ------------------------------ */

let browserRef: Browser;
let ctxs: BrowserContext[] = [];
let staffA1: number;
const TAG = "AuditFmt";

test.beforeAll(async ({ browser }) => {
  browserRef = browser;
  staffA1 = await userIdByName(STAFF.a1);
  await exec(`DELETE FROM audit_logs WHERE target_label LIKE $1 OR actor_email LIKE $1`, [`${TAG}%`]);
  const superId = await userIdByName("Tickets Superadmin");
  const ins = (actorId: number | null, email: string, action: string, type: string, id: number | null, label: string | null, details: unknown) =>
    exec(
      `INSERT INTO audit_logs (actor_id, actor_email, actor_role, action, target_type, target_id, target_label, details)
       VALUES ($1,$2,'superadmin',$3,$4,$5,$6,$7::jsonb)`,
      [actorId, email, action, type, id, label, JSON.stringify(details)],
    );
  for (const s of SAMPLES) {
    await ins(superId, `${TAG}-actor@example.test`, s.action, String(s.targetType), null, `${TAG} ${s.action}`, s.details);
  }
  await ins(superId, `${TAG}-actor@example.test`, "staff.pin_reset", "staff", null, `${TAG} pin false`, { departmentId: 1, wasPinSet: false });
  await ins(superId, `${TAG}-actor@example.test`, "staff.pin_reset", "staff", null, `${TAG} no meta`, {});
  await ins(superId, `${TAG}-actor@example.test`, "staff.pin_reset", "staff", null, `${TAG} invalid json`, "{not valid json");
  await ins(superId, `${TAG}-actor@example.test`, "staff.pin_reset", "staff", null, `${TAG} secret`, { wasPinSet: true, newPin: "7351", password: "HuntingPass9", token: "tok_zzz_91" });
  await ins(superId, `${TAG}-actor@example.test`, "report.export_csv", "report", null, `${TAG} future`, { name: "Q4 totals", internal_flag: true, apiKey: "KEY-ABC-123" });
  await ins(null, `${TAG}-gone@example.test`, "staff.pin_reset", "staff", null, null, { wasPinSet: true });
});
test.afterAll(async () => {
  await exec(`DELETE FROM audit_logs WHERE target_label LIKE $1 OR actor_email LIKE $1`, [`${TAG}%`]);
  for (const c of ctxs) await c.close().catch(() => undefined);
});

async function superPage(lang: "en" | "ar", viewport = { width: 1440, height: 900 }): Promise<Page> {
  const c = await browserRef.newContext({ baseURL: ADMIN_URL, timezoneId: BROWSER_TZ, locale: "en-US", viewport });
  ctxs.push(c);
  await c.addInitScript((l) => {
    try { localStorage.setItem("blk-admin-lang", l); } catch { /* ignore */ }
  }, lang);
  const page = await c.newPage();
  page.setDefaultNavigationTimeout(240_000);
  await page.goto("/admin/login");
  await page.fill("#admin-email", ACCOUNTS.superadmin.email);
  await page.fill("#admin-password", ACCOUNTS.superadmin.password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 240_000 });
  await page.goto("/admin/super/audit-log");
  await expect(page.getByTestId("audit-log-list")).toBeVisible({ timeout: 120_000 });
  return page;
}

const entryFor = (page: Page, label: string) => page.getByTestId("audit-entry").filter({ hasText: label }).first();

test("page (English): readable titles, sentences and details for every action; real PIN reset; no raw data", async () => {
  test.setTimeout(400_000);
  // A real reset through the API so the stored record is the real thing.
  const sa = await adminContext("superadmin");
  const before = await rows(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'staff.pin_reset'`);
  const res = await sa.post("/api/admin/staff/reset-pin", { data: { userId: staffA1, pin: "4826" } });
  expect(res.status(), await res.text()).toBe(200);
  expect(Number((await rows(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'staff.pin_reset'`))[0].n)).toBe(Number(before[0].n) + 1);

  const page = await superPage("en");
  const list = page.getByTestId("audit-log-list");
  const first = page.getByTestId("audit-entry").first();
  await expect(first.getByTestId("audit-title")).toHaveText("Staff PIN reset");
  await expect(first.getByTestId("audit-summary")).toContainText(STAFF.a1);
  await expect(first.getByTestId("audit-details")).toContainText("Previous PIN status:");
  await expect(first.getByTestId("audit-details")).toContainText("Department: Tickets Department A.");
  await expect(first).toContainText(ACCOUNTS.superadmin.email);

  for (const s of SAMPLES) {
    const e = entryFor(page, `${TAG} ${s.action}`);
    await expect(e, s.action).toBeVisible();
    await expect(e.getByTestId("audit-summary")).toContainText("Tickets Superadmin");
    await expect(e.getByTestId("audit-summary")).toContainText(`${TAG} ${s.action}`);
  }
  const pinTrue = entryFor(page, `${TAG} staff.pin_reset`);
  await expect(pinTrue.getByTestId("audit-details")).toContainText("Previous PIN status: a PIN was already configured.");
  await expect(entryFor(page, `${TAG} pin false`).getByTestId("audit-details")).toContainText("no PIN had been configured");
  await expect(entryFor(page, `${TAG} no meta`).getByTestId("audit-summary")).toContainText("reset the PIN");
  await expect(entryFor(page, `${TAG} invalid json`).getByTestId("audit-summary")).toContainText("reset the PIN");
  await expect(entryFor(page, `${TAG} future`).getByTestId("audit-title")).toHaveText("Report export csv");
  await expect(entryFor(page, `${TAG} future`).getByTestId("audit-details")).toContainText("Name: Q4 totals");
  // Actor account no longer exists and there is no target label: still a sentence.
  const gone = page.getByTestId("audit-entry").filter({ hasText: `${TAG}-gone@example.test` }).first();
  await expect(gone.getByTestId("audit-summary")).toHaveText(`${TAG}-gone@example.test reset a staff member's PIN.`);

  const text = await list.innerText();
  expect(text).not.toMatch(/[{}]|\[object|undefined|\bnull\b|NaN|wasPinSet|departmentId|credentialGenerated|phraseConfirmed|durationSec|"[a-zA-Z]+":/);
  expect(text).not.toMatch(/4826|7351|HuntingPass9|tok_zzz_91|KEY-ABC-123|internal_flag|\$2b\$/);
  // The API itself never returns the credential-like fields either.
  const api = await (await sa.get("/api/admin/audit-logs?limit=500")).text();
  expect(api).not.toMatch(/HuntingPass9|tok_zzz_91|KEY-ABC-123|4826|7351|"newPin"|"password"|"token"|"apiKey"/);

  // Filters and sorting are unchanged: newest first, filter by action still works.
  const filter = page.getByTestId("audit-action-filter");
  await filter.selectOption("task.stop");
  await expect(page.getByTestId("audit-entry")).toHaveCount(1);
  await expect(page.getByTestId("audit-entry").first().getByTestId("audit-title")).toHaveText("Task stopped");
  await filter.selectOption("all");
  expect(await page.getByTestId("audit-entry").count()).toBeGreaterThan(12);
});

test("page (Arabic): RTL, Arabic sentences, no English template text, no raw data", async () => {
  test.setTimeout(300_000);
  const page = await superPage("ar");
  expect(await page.evaluate(() => document.documentElement.dir)).toBe("rtl");
  const e = entryFor(page, `${TAG} staff.pin_reset`);
  await expect(e.getByTestId("audit-title")).toHaveText("إعادة تعيين رمز PIN للموظف");
  await expect(e.getByTestId("audit-summary")).toContainText("أعاد تعيين رمز PIN");
  await expect(e.getByTestId("audit-details")).toContainText("حالة رمز PIN السابقة");
  const t = await entryFor(page, `${TAG} task.stop`).innerText();
  expect(t).toContain("أوقف المهمة");
  expect(t).not.toMatch(/reset|stopped|Previous PIN/);
  const text = await page.getByTestId("audit-log-list").innerText();
  expect(text).not.toMatch(/[{}]|\[object|undefined|\bnull\b|wasPinSet|departmentId/);
  // Text starts at the right edge in RTL.
  const box = await e.getByTestId("audit-summary").boundingBox();
  const row = await e.boundingBox();
  expect(box!.x + box!.width).toBeGreaterThan(row!.x + row!.width / 2);
});

test("page (phone, English and Arabic): long text wraps, nothing scrolls sideways", async () => {
  test.setTimeout(300_000);
  const long = "L".repeat(10) + " very-long-department-name-".repeat(6) + "x".repeat(60);
  const superId = await userIdByName("Tickets Superadmin");
  await exec(
    `INSERT INTO audit_logs (actor_id, actor_email, actor_role, action, target_type, target_label, details)
     VALUES ($1,$2,'superadmin','department.create','department',$3,$4::jsonb)`,
    [superId, `${TAG}-actor@example.test`, `${TAG} ${long}`, JSON.stringify({ description: long })],
  );
  for (const lang of ["en", "ar"] as const) {
    const page = await superPage(lang, { width: 375, height: 760 });
    const e = entryFor(page, `${TAG} LLLLLLLLLL`);
    await expect(e).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${lang} horizontal overflow`).toBeLessThanOrEqual(1);
    const eb = await e.boundingBox();
    expect(eb!.width).toBeLessThanOrEqual(375);
    for (const id of ["audit-title", "audit-summary", "audit-details"]) {
      const b = await e.getByTestId(id).boundingBox();
      expect(b!.x, `${lang} ${id} left`).toBeGreaterThanOrEqual(-1);
      expect(b!.x + b!.width, `${lang} ${id} right`).toBeLessThanOrEqual(376);
    }
    await page.screenshot({ path: `/home/claude/work/shots/audit-log-${lang}-phone.png` });
  }
});
