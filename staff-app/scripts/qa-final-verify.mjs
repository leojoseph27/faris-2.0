/* Final verification: log74 five views + duplicate + multi-rec checks. */
import { Pool } from "pg";
import fs from "node:fs";

const TOK = fs
  .readFileSync("qa-admin-cookie.txt", "utf8")
  .trim()
  .split("\n")
  .find((l) => l.includes("blk_admin_token"))
  .split(/\s+/)
  .slice(-1)[0];

(async () => {
  const res = await fetch("https://localhost:3300/api/admin/audio-processing?audioLogId=74", {
    headers: { cookie: "blk_admin_token=" + TOK },
  });
  const { rows } = await res.json();
  const r = rows[0];
  console.log(
    "log74:",
    r.status,
    "| transcript:",
    (r.original_transcript || "").length + "ch",
    "| transcript_en:",
    (r.transcript_en || "").length + "ch",
    "| transcript_ar:",
    (r.transcript_ar || "").length + "ch",
    "| report_en:",
    Array.isArray(r.report_en) ? r.report_en.length : typeof r.report_en,
    "| error:",
    r.error || "none",
  );

  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const dup = await pool.query(
    "SELECT audio_log_id, count(*) AS n FROM audio_processing GROUP BY audio_log_id HAVING count(*) > 1",
  );
  console.log("duplicate processing rows:", dup.rows.length);

  const multi = await pool.query(
    "SELECT task_id, count(*) AS n FROM audio_processing GROUP BY task_id HAVING count(*) > 1 LIMIT 1",
  );
  if (multi.rows.length) {
    const t = multi.rows[0].task_id;
    const sep = await pool.query(
      "SELECT audio_log_id, status, length(original_transcript) AS tl, length(transcript_en) AS enl FROM audio_processing WHERE task_id=$1 ORDER BY audio_log_id",
      [t],
    );
    console.log("task", t, "recordings (independent):");
    sep.rows.forEach((x) =>
      console.log("   log", x.audio_log_id, x.status, x.tl + "ch", "EN", x.enl + "ch"),
    );
  } else {
    console.log("no multi-recording task in processing table (all tasks have 1)");
  }
  await pool.end();
})();
