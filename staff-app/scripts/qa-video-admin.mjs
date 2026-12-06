/* Quick video-capture + admin QA. Run: node --env-file=.env.local scripts/qa-video-admin.mjs */
import { chromium } from "@playwright/test";
import { Pool } from "pg";
import fs from "node:fs";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const u = await pool.query("SELECT id FROM users WHERE name='QA Tester' LIMIT 1");
const userId = u.rows[0].id;
await pool.query(
  `UPDATE tasks SET status='active', end_time=NULL
   WHERE labor_id=$1 AND id=(SELECT max(id) FROM tasks WHERE labor_id=$1)`,
  [userId],
);

const b = await chromium.launch({
  headless: true,
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
});
const ctx = await b.newContext({
  viewport: { width: 390, height: 844 },
  ignoreHTTPSErrors: true,
  permissions: ["camera", "microphone", "geolocation"],
});
const p = await ctx.newPage();
const errs = [];
p.on("pageerror", (e) => errs.push(String(e).slice(0, 100)));

await p.goto("https://172.20.10.4:3300/staff");
await p.evaluate((id) => localStorage.setItem("blk-users-user", JSON.stringify({ id, name: "QA Tester" })), userId);
await p.reload();
await p.waitForLoadState("networkidle");
await p.waitForTimeout(2500);
console.log("screen:", (await p.evaluate(() => document.body.innerText.slice(0, 100))).replace(/\n/g, " | "));

await p.getByText("Add More").first().click();
await p.waitForTimeout(2500);
await p.locator('button[aria-label="Video"]').click();
await p.waitForTimeout(500);
await p.locator('button[aria-label="Start recording"]').click();
await p.waitForTimeout(3000);
await p.locator('button[aria-label="Stop recording"]').click();
await p.waitForTimeout(7000);
const state = await p.evaluate(() => ({
  videos: document.querySelectorAll("video").length,
  thumb: [...document.querySelectorAll("img")].map((i) => i.src.split("/").pop()).slice(0, 3),
  body: document.body.innerText.slice(0, 80).replace(/\n/g, " | "),
}));
console.log("after video record:", JSON.stringify(state).slice(0, 220));
await p.screenshot({ path: "qa-shots/26-video-saved.png" });
console.log("pageerrors:", errs.length ? errs : "none");
await b.close();
await pool.end();
