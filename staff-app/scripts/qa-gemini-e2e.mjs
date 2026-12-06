/* Live end-to-end test of the resumable audio pipeline with the
 * six real speech samples. Run: node --env-file=.env.local scripts/qa-gemini-e2e.mjs */
import { chromium } from "@playwright/test";
import { Pool } from "pg";
import fs from "node:fs";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const ADMIN = "http://localhost:3220";
const LANGS = ["en", "ml", "hi", "ta", "ar", "te"];
const results = [];

// fresh test staff user
const uu = await pool.query(
  "INSERT INTO users (name, role) VALUES ('Gemini Pipeline Tester','labor') RETURNING id",
);
const staffId = uu.rows[0].id;

// browser login once → capture admin cookie
const b = await chromium.launch({ headless: true });
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
const p = await ctx.newPage();
await p.goto(`${ADMIN}/admin/login`);
await p.fill("input[type=email]", "blk@gmail.com");
await p.fill("input[type=password]", "BlkAdmin#2026");
await p.locator("button[type=submit]").first().click();
await p.waitForTimeout(3000);
const cookies = await ctx.cookies(ADMIN);
const cookie = cookies.map((c) => `${c.name}=${c.value}`).join("; ");

for (const lang of LANGS) {
  const src = `test-samples/${lang}.wav`;
  const task = await pool.query(
    `INSERT INTO tasks (labor_id, status, start_location, start_time, end_location, end_time)
     VALUES ($1,'completed','{"lat":29.3759,"lng":47.9774}'::jsonb, now() - interval '1 hour',
             '{"lat":29.3759,"lng":47.9774}'::jsonb, now())
     RETURNING id`,
    [staffId],
  );
  const taskId = task.rows[0].id;
  const fname = `task${taskId}-audio-e2e-${lang}-${Date.now()}.wav`;
  fs.copyFileSync(src, `public/uploads/${fname}`);
  const ins = await pool.query(
    `INSERT INTO audio_logs (task_id, audio_file_path, duration_secs) VALUES ($1,$2,$3) RETURNING id`,
    [taskId, `/uploads/${fname}`, 60],
  );
  const audioLogId = ins.rows[0].id;
  console.log(`\n=== ${lang} === task ${taskId} audio ${audioLogId}`);

  // drive the pipeline: each POST advances one stage; poll until completed
  let status = "pending";
  let transcript = "", langDetected = "", en = "", ar = "", reportEn = 0, reportAr = 0;
  for (let i = 0; i < 40 && status !== "completed" && status !== "failed"; i++) {
    const res = await fetch(`${ADMIN}/backend/api/admin/audio-processing`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify({ audioLogId }),
    });
    const raw = await res.text();
    if (!res.ok) console.log("  POST:", res.status, raw.slice(0, 120));
    const data = JSON.parse(raw);
    const row = data?.rows?.find((r) => Number(r.audio_log_id) === audioLogId);
    if (!row) { console.log("  no row!", res.status, raw.slice(0, 120)); break; }
    status = row.status;
    if (row.original_transcript) transcript = row.original_transcript;
    if (row.detected_language) langDetected = row.detected_language;
    if (row.transcript_en) en = row.transcript_en;
    if (row.transcript_ar) ar = row.transcript_ar;
    if (row.report_en) { reportEn = row.report_en.length; reportAr = (row.report_ar ?? []).length; }
    await new Promise((r) => setTimeout(r, 2000));
  }
  console.log("  status:", status, "| lang:", langDetected || "(n/a)");
  console.log("  transcript:", transcript.slice(0, 90).replace(/\n/g, " "));
  console.log("  EN:", en.slice(0, 80).replace(/\n/g, " "));
  console.log("  AR:", ar.slice(0, 80).replace(/\n/g, " "));
  console.log("  report sections EN/AR:", reportEn, "/", reportAr);
  results.push({ lang, taskId, audioLogId, status, transcriptLen: transcript.length, reportEn, reportAr });
}

// duplicate prevention: re-POST on completed → no second job
const last = results[results.length - 1];
await fetch(`${ADMIN}/backend/api/admin/audio-processing`, {
  method: "POST",
  headers: { "Content-Type": "application/json", cookie },
  body: JSON.stringify({ audioLogId: last.audioLogId }),
});
const dup = await pool.query(
  "SELECT count(*) AS n FROM audio_processing WHERE task_id=$1",
  [last.taskId],
);
console.log("  dup check (rows for task):", dup.rows[0].n);

console.log("\nsummary:", JSON.stringify(results));
fs.writeFileSync("qa-gemini-e2e.json", JSON.stringify(results, null, 1));
await b.close();
await pool.end();
