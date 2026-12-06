import { Pool } from "pg";
import { advanceProcessing, ensureProcessingRow } from "../lib/audioProcessing";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  // collect every audio log that has non-empty audio + task, plus any
  // failed/reporting rows
  const targets: Array<{ audioLogId: number; taskId: number }> = [];
  const all = await pool.query(
    `SELECT l.id AS audio_log_id, l.task_id FROM audio_logs l
     JOIN tasks t ON t.id = l.task_id
     WHERE t.status = 'completed'
       AND (l.raw_transcript IS NULL OR l.raw_transcript = '')
     ORDER BY l.id`,
  );
  for (const r of all.rows) targets.push({ audioLogId: r.audio_log_id, taskId: r.task_id });
  const stuck = await pool.query(
    `SELECT audio_log_id, task_id FROM audio_processing
     WHERE status IN ('failed','reporting','translating','transcribing')`,
  );
  for (const r of stuck.rows) targets.push({ audioLogId: r.audio_log_id, taskId: r.task_id });

  const seen = new Set<string>();
  for (const { audioLogId, taskId } of targets) {
    const key = audioLogId + ':' + taskId;
    if (seen.has(key)) continue;
    seen.add(key);
    await ensureProcessingRow(audioLogId, taskId);
    console.log('resuming audio', audioLogId, 'task', taskId);
    for (let i = 0; i < 8; i++) {
      await advanceProcessing(audioLogId);
      const r = await pool.query('SELECT status, stage, error FROM audio_processing WHERE audio_log_id=$1', [audioLogId]);
      console.log('   ', i, r.rows[0].status, r.rows[0].stage);
      if (r.rows[0].status === 'completed' || r.rows[0].status === 'failed') break;
      await new Promise((r2) => setTimeout(r2, 1500));
    }
  }
  const done = await pool.query("SELECT status, count(*) FROM audio_processing GROUP BY status");
  console.log('status distribution:', JSON.stringify(done.rows));
  await pool.end();
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
