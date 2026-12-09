/* Hands-on headed-browser QA walkthrough for BLK Users staff app.
 * Usage: node scripts/qa-hands-on.mjs
 * Saves screenshots to qa-shots/ and logs console/network errors.
 */
import { chromium } from "@playwright/test";
import { Pool } from "pg";
import fs from "node:fs";

const BASE = "https://172.20.10.4:3300";
const SHOTS = "qa-shots";
fs.mkdirSync(SHOTS, { recursive: true });

const errors = [];
let shotN = 0;
async function shot(page, name) {
  const file = `${SHOTS}/${String(++shotN).padStart(2, "0")}-${name}.png`;
  await page.screenshot({ path: file });
  console.log("  shot:", file);
}

/* ---- seed a QA user with an active task so we can reach the task UI ---- */
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const QA_NAME = "QA Tester";
let userId;
{
  const r = await pool.query(
    `INSERT INTO users (name, role) VALUES ($1,'labor')
     ON CONFLICT DO NOTHING RETURNING id`,
    [QA_NAME],
  );
  if (r.rows[0]) userId = r.rows[0].id;
  else {
    const e = await pool.query(`SELECT id FROM users WHERE name=$1 AND role='labor' LIMIT 1`, [QA_NAME]);
    userId = e.rows[0].id;
  }
  // Ensure an active task exists for this user (unique per labor).
  const t = await pool.query(
    `INSERT INTO tasks (labor_id, status, start_location, start_time)
     SELECT $1,'active','{"lat":29.3759,"lng":47.9774}'::jsonb, now()
     WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE labor_id=$1 AND status='active')
     RETURNING id`,
    [userId],
  );
  console.log("seeded user", userId, "task", t.rows[0]?.id ?? "(existing)");
}

const browser = await chromium.launch({
  // Headed Chromium on this Windows setup kills the fake camera track
  // (readyState 'ended' immediately) — headless streams correctly.
  headless: true,
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
});
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  ignoreHTTPSErrors: true,
  permissions: ["camera", "microphone", "geolocation"],
  geolocation: { latitude: 29.3759, longitude: 47.9774 },
});
const page = await ctx.newPage();
await page.addInitScript(() => {
  // Instrument getUserMedia so camera failures are diagnosable.
  const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => {
    try {
      const s = await orig(c);
      window.__camLog = (window.__camLog || []).concat(["ok"]);
      return s;
    } catch (e) {
      window.__camLog = (window.__camLog || []).concat([`${e.name}: ${e.message}`]);
      throw e;
    }
  };
});
page.on("console", (m) => {
  if (["error", "warning"].includes(m.type())) errors.push(`console ${m.type()}: ${m.text().slice(0, 160)}`);
});
page.on("pageerror", (e) => errors.push(`pageerror: ${String(e).slice(0, 160)}`));
page.on("requestfailed", (r) => errors.push(`reqfail: ${r.method()} ${r.url().slice(0, 90)} ${r.failure()?.errorText}`));
page.on("response", (r) => {
  if (r.status() >= 400) errors.push(`http ${r.status()}: ${r.url().slice(0, 90)}`);
});

async function setLang(lang) {
  await page.evaluate((l) => localStorage.setItem("blk-lang", l), lang);
  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(1800);
}

/* ---- 1. Home screen, all six languages ---- */
console.log("\n== Home screens (6 languages) ==");
await page.goto(`${BASE}/staff`);
await page.waitForLoadState("networkidle");
await page.waitForTimeout(1500);
for (const lang of ["en", "ml", "hi", "ta", "ar", "te"]) {
  await setLang(lang);
  await shot(page, `home-${lang}`);
}
// Arabic RTL sanity
await setLang("ar");
const dir = await page.evaluate(() => getComputedStyle(document.querySelector("main") || document.body).direction);
console.log("  ar direction:", dir);

/* ---- 2. Language sheet ---- */
console.log("\n== Language sheet ==");
await page.getByRole("button", { name: /selectLanguage|اختر اللغة|ഭാഷ/ }).first().click().catch(async () => {
  await page.locator('button[aria-label]').first();
});
await page.waitForTimeout(800);
await shot(page, "language-sheet");
await page.keyboard.press("Escape");
await page.mouse.click(10, 10);
await page.waitForTimeout(500);

/* ---- 4. Active task (seeded) — media tests run BEFORE the registration
 * overlay: on desktop Chromium the fake camera device does not survive a
 * release/re-acquire cycle, so camera tests need the untouched session.
 * Real iPhone Safari handles release/re-acquire routinely. */
console.log("\n== Active task (seeded session) ==");
await page.evaluate(
  ([id, name]) => localStorage.setItem("blk-users-user", JSON.stringify({ id, name })),
  [userId, QA_NAME],
);
await setLang("en");
await shot(page, "task-active-en");
const timer1 = await page.locator('[role="timer"]').first().innerText().catch(() => "(no timer)");
console.log("  timer:", timer1);
await page.waitForTimeout(3000);
const timer2 = await page.locator('[role="timer"]').first().innerText().catch(() => "(no timer)");
console.log("  timer +3s:", timer2, timer1 !== timer2 ? "(advancing ✓)" : "(STUCK!)");

/* Malayalam active screen */
await setLang("ml");
await shot(page, "task-active-ml");

/* ---- 5. Attachments camera: photo capture ---- */
console.log("\n== Attachments camera ==");
await setLang("en");
const addMore = page.getByText("Add Attachments").first();
await addMore.click().catch(async () => { await page.getByText("Add").first().click(); });
await page.waitForTimeout(2500);
await shot(page, "camera-open");
console.log("  camLog:", JSON.stringify(await page.evaluate(() => window.__camLog ?? [])));
// capture photo (center shutter)
await page.locator('button[aria-label="Take photo"], button[aria-label*="hoto"]').first().click();
await page.waitForTimeout(700);
await shot(page, "photo-confirm");
// confirm save (green check)
await page.locator('button[aria-label="Save photo"]').click();
await page.waitForTimeout(3500);
await shot(page, "photo-saved");
// review gallery — use the CAPTURE OVERLAY's own thumbnail (scoped),
// the task-screen button behind the overlay is not clickable now
await page.locator('.fixed.inset-0.z-50 button[aria-label="Review attachments"]').click();
await page.waitForTimeout(1200);
await shot(page, "gallery-review");
const count = await page.locator("text=/\\(\\d+\\)/").first().innerText().catch(() => "?");
console.log("  attachment count label:", count);

/* ---- 6. Full-screen photo viewer ---- */
console.log("\n== Photo viewer ==");
await page.locator('[aria-label="View photo full screen"], [aria-label*="photo" i]').last().click();
await page.waitForTimeout(1200);
await shot(page, "photo-viewer");
await page.keyboard.press("Escape");
await page.waitForTimeout(600);
await page.waitForTimeout(600);
// close the capture overlay itself (X) so the task screen is reachable
await page.locator('button[aria-label="Close capture"]').click().catch(() => undefined);
await page.waitForTimeout(800);

/* ---- 7. Audio record + save ---- */
console.log("\n== Audio recorder ==");
await page.locator('button[aria-label="Review attachments"]').first().click().catch(() => undefined);
await page.waitForTimeout(400);
// close review via Done/back
const done = page.getByText("Done").first();
if (await done.isVisible().catch(() => false)) { await done.click(); await page.waitForTimeout(800); }
// back to task screen to find Record circle
await page.goto(`${BASE}/staff`);
await page.waitForLoadState("networkidle");
await page.waitForTimeout(2000);
await page.locator('button[aria-label="Record"]').first().click();
await page.waitForTimeout(4000);
await shot(page, "audio-recording");
await page.locator('button[aria-label="Pause recording"]').click();
await page.waitForTimeout(700);
await shot(page, "audio-paused");
await page.locator('button[aria-label="Resume recording"]').click();
await page.waitForTimeout(700);
await page.locator('button[aria-label="Stop and save recording"]').click();
await page.waitForTimeout(5000);
await shot(page, "audio-saved");

/* ---- 8. Gallery: audio player + delete flows ---- */
console.log("\n== Gallery audio player ==");
await page.locator('button[aria-label="Preview audio"]').first().click();
await page.waitForTimeout(1200);
await shot(page, "audio-player");
await page.locator('button[aria-label="Play"], button[aria-label="Pause"]').first().click();
await page.waitForTimeout(1500);
await shot(page, "audio-playing");
await page.keyboard.press("Escape");
await page.waitForTimeout(600);
await page.waitForTimeout(500);

/* ---- 9. End task flow ---- */
console.log("\n== End task ==");
const endPill = page.getByText("End").first();
await endPill.click();
await page.waitForTimeout(900);
await shot(page, "end-dialog");
// cancel first — timer must keep running
const cancel = page.getByText("Cancel").first();
if (await cancel.isVisible().catch(() => false)) {
  await cancel.click();
  await page.waitForTimeout(800);
  const t1 = await page.locator('[role="timer"]').first().innerText().catch(() => "?");
  console.log("  after cancel timer:", t1);
}
await endPill.click();
await page.waitForTimeout(800);
const confirmEnd = page.locator('button:has-text("End"), button:has-text("Confirm")').last();
await confirmEnd.click().catch(() => undefined);
await page.waitForTimeout(2500);
await shot(page, "completed");

/* ---- 10. Registration overlay (LAST — consumes the fake camera) ---- */
console.log("\n== Registration ==");
await setLang("en");
const regBtn = page.locator('button[aria-label="Register staff"], button[aria-label*="egister"]').first();
await regBtn.click();
await page.waitForTimeout(1500);
await shot(page, "register-open");
await shot(page, "register-name-empty");
const backBtn = page.locator('button[aria-label="Back"], button[aria-label="back"]').first();
if (await backBtn.isVisible().catch(() => false)) await backBtn.click();

console.log("\n== Errors captured ==");
const uniq = [...new Set(errors)];
uniq.slice(0, 25).forEach((e) => console.log("  -", e));
if (!uniq.length) console.log("  (none)");
fs.writeFileSync(`${SHOTS}/errors.log`, uniq.join("\n"));

await browser.close();
await pool.query(`UPDATE tasks SET status='completed', end_time=now() WHERE labor_id=$1 AND status='active'`, [userId]);
await pool.end();
console.log("done");
