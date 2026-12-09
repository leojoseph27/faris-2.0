import { chromium } from "@playwright/test";
import { Pool } from "pg";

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
  viewport: { width: 360, height: 844 },
  ignoreHTTPSErrors: true,
  permissions: ["camera", "microphone"],
});
const p = await ctx.newPage();
await p.goto("https://172.20.10.4:3300/staff");
await p.evaluate(
  ([id]) => {
    localStorage.setItem("blk-users-user", JSON.stringify({ id, name: "QA Tester" }));
    localStorage.setItem("blk-lang", "ml");
  },
  [userId],
);
await p.reload();
await p.waitForLoadState("networkidle");
await p.evaluate(() => document.fonts.ready);
await p.waitForTimeout(2500);
await p.screenshot({ path: "qa-visual/fix-ml360-task.png" });
await p.locator("main button:has(svg.lucide-camera)").first().click();
await p.waitForTimeout(2500);
await p.screenshot({ path: "qa-visual/fix-ml360-camera.png" });
console.log("shots saved");
await b.close();
await pool.end();
