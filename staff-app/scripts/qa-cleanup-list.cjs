const { Pool } = require("pg");
const fs = require("fs");
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
(async () => {
  const TEST_USERS = "('QA Tester','Gemini Pipeline Tester','Six-Sample Tester','E2E Tester')";
  const qa = await pool.query(
    `SELECT ap.audio_log_id AS log, ap.task_id, ap.status, ap.mock,
            length(ap.original_transcript) AS tl, u.name AS staff, l.audio_file_path AS file
     FROM audio_processing ap
     JOIN audio_logs l ON l.id = ap.audio_log_id
     JOIN tasks t ON t.id = ap.task_id
     JOIN users u ON u.id = t.labor_id
     WHERE u.name IN ${TEST_USERS} OR ap.mock = TRUE
     ORDER BY ap.audio_log_id`,
  );
  console.log("== QA/test processing rows ==");
  qa.rows.forEach((r) => console.log(r.log, r.task_id, r.staff, r.status, (r.tl || 0) + "ch", r.file));

  const failed = await pool.query(
    `SELECT ap.audio_log_id AS log, ap.task_id, ap.error, u.name AS staff
     FROM audio_processing ap
     JOIN audio_logs l ON l.id = ap.audio_log_id
     JOIN tasks t ON t.id = ap.task_id
     JOIN users u ON u.id = t.labor_id
     WHERE ap.status = 'failed' ORDER BY ap.audio_log_id`,
  );
  console.log("\n== failed rows ==");
  failed.rows.forEach((r) => console.log(r.log, r.task_id, r.staff, (r.error || "").slice(0, 70)));

  const real = await pool.query(
    `SELECT l.id AS log, l.task_id, u.name AS staff, l.audio_file_path AS file,
            l.duration_secs AS dur, (l.raw_transcript IS NOT NULL) AS has_transcript
     FROM audio_logs l
     JOIN tasks t ON t.id = l.task_id
     JOIN users u ON u.id = t.labor_id
     WHERE u.name NOT IN ${TEST_USERS}
     ORDER BY l.id`,
  );
  console.log("\n== genuine staff audio recordings (preserve) ==");
  real.rows.forEach((r) =>
    console.log(r.log, r.task_id, r.staff, r.file, r.dur + "s", "transcript:" + r.has_transcript),
  );
  // Dry-run: physical files that WOULD be deleted for the QA logs/tasks
  const files = [];
  for (const r of qa.rows) {
    const p = 'public' + r.file;
    if (fs.existsSync(p)) files.push({ log: r.log, file: p, bytes: fs.statSync(p).size });
  }
  const logIds = qa.rows.map((r) => r.log).join(",");
  const cascades = await pool.query(
    `SELECT 'attachments' AS tbl, count(*) AS n FROM attachments WHERE task_id IN (SELECT task_id FROM audio_processing WHERE audio_log_id IN (${logIds}))
     UNION ALL SELECT 'audio_logs', count(*) FROM audio_logs WHERE id IN (${logIds})
     UNION ALL SELECT 'tasks', count(*) FROM tasks WHERE id IN (SELECT task_id FROM audio_processing WHERE audio_log_id IN (${logIds}))`,
  );
  console.log('== dry-run (NO deletion performed) ==');
  files.forEach(f => console.log('  would delete file:', f.file, f.bytes + 'B'));
  cascades.rows.forEach(r => console.log('  would delete rows:', r.tbl, r.n));
  await pool.end();
})().catch((e) => {
  console.error("ERR", e.message);
  process.exit(1);
});
