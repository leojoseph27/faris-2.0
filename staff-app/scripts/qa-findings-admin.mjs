/* Findings-only pass + admin screenshots (after qa-visual-audit crash). */
import { chromium } from "@playwright/test";
import { Pool } from "pg";
import fs from "node:fs";

const BASE = "https://localhost:3300";
const SHOTS = "qa-visual";
const LANGS = ["en", "ml", "hi", "ta", "ar", "te"];
const WIDTHS = [390, 360];
const findings = [];

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const u = await pool.query("SELECT id FROM users WHERE name='QA Tester' LIMIT 1");
const userId = u.rows[0].id;
await pool.query(
  `UPDATE tasks SET status='active', end_time=NULL
   WHERE labor_id=$1 AND id=(SELECT max(id) FROM tasks WHERE labor_id=$1)`,
  [userId],
);

async function labelLeaks(page) {
  return page.evaluate(() => {
    const out = [];
    document
      .querySelectorAll("main span, main p, main h1, main h2, main button, div span")
      .forEach((el) => {
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") return;
        if (!([...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()))) return;
        const r = el.getBoundingClientRect();
        if (!r.width) return;
        const pr = el.parentElement.getBoundingClientRect();
        const text = (el.innerText || "").trim().slice(0, 24);
        if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== "visible")
          out.push(`clip ${el.tagName.toLowerCase()} "${text}" sw=${el.scrollWidth} cw=${el.clientWidth}`);
        if (r.left < pr.left - 1 || r.right > pr.right + 1)
          out.push(`outside ${el.tagName.toLowerCase()} "${text}"`);
      });
    return out;
  });
}

const browser = await chromium.launch({
  headless: true,
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
});
for (const w of WIDTHS) {
  for (const lang of LANGS) {
    const ctx = await browser.newContext({
      viewport: { width: w, height: 844 },
      ignoreHTTPSErrors: true,
      permissions: ["camera", "microphone"],
    });
    const page = await ctx.newPage();
    try {
      await page.goto(`${BASE}/staff`);
      await page.evaluate((l) => localStorage.setItem("blk-lang", l), lang);
      await page.evaluate((id) => localStorage.setItem("blk-users-user", JSON.stringify({ id, name: "QA Tester" })), userId);
      await page.reload();
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(lang === "en" ? 800 : 2000);
      findings.push(...(await labelLeaks(page)).map((s) => `${lang}-${w} home ${s}`));
      await page.locator("main button:has(svg.lucide-camera)").first().click();
      await page.waitForTimeout(2200);
      findings.push(...(await labelLeaks(page)).map((s) => `${lang}-${w} camera ${s}`));
    } catch (e) {
      findings.push(`${lang}-${w} ERR ${String(e).slice(0, 80)}`);
    }
    await ctx.close();
    console.log("done", lang, w);
  }
}

// admin (localhost)
const p2 = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
await p2.goto("http://localhost:3220/admin/login");
await p2.waitForLoadState("networkidle");
await p2.screenshot({ path: `${SHOTS}/en-390-admin-login.png` });
await p2.fill("input[type=email]", "blk@gmail.com");
await p2.fill("input[type=password]", "BlkAdmin#2026");
await p2.locator("button[type=submit]").first().click();
await p2.waitForTimeout(6000);
await p2.screenshot({ path: `${SHOTS}/en-390-admin-dash.png` });
console.log("admin url:", p2.url());
await browser.close();
await pool.end();
fs.writeFileSync(`${SHOTS}/findings.json`, JSON.stringify(findings, null, 1));
console.log(`findings: ${findings.length}`);
findings.forEach((f) => console.log(" -", f));
