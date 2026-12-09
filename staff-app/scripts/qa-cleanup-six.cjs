const { Pool } = require("pg");
const fs = require("fs");
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
(async () => {
  const keep = [84, 85, 86, 87, 88, 89];
  const p = await pool.query(
    "DELETE FROM audio_processing WHERE task_id <> ALL($1::int[]) RETURNING audio_log_id",
    [keep],
  );
  const logs = await pool.query(
    "DELETE FROM audio_logs WHERE task_id <> ALL($1::int[]) RETURNING audio_file_path",
    [keep],
  );
  for (const r of logs.rows) {
    try {
      fs.unlinkSync("public" + r.audio_file_path);
    } catch {}
  }
  const u = await pool.query("SELECT id FROM users WHERE name='Six-Sample Tester'");
  const staffId = u.rows[0].id;
  const t = await pool.query(
    "DELETE FROM tasks WHERE labor_id=$1 AND id <> ALL($2::int[]) RETURNING id",
    [staffId, keep],
  );
  console.log(
    "cleaned: processing",
    p.rows.length,
    "logs",
    logs.rows.length,
    "tasks",
    t.rows.length,
  );
  const f = await pool.query(
    "SELECT id FROM tasks WHERE labor_id=$1 ORDER BY id",
    [staffId],
  );
  console.log("kept tasks:", f.rows.map((r) => r.id).join(","));
  await pool.end();
})();
