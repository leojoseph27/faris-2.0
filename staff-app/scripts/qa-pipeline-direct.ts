/* Direct-drive six-sample pipeline test — no HTTP, no server lifecycle
 * dependency. Imports the real pipeline functions and runs them against
 * the same database the app uses.
 * Run: node --env-file=.env.local ./node_modules/tsx/dist/cli.mjs scripts/qa-pipeline-direct.ts
 */
import { promises as fs } from "fs";
import path from "path";
import { Pool } from "pg";
import { advanceProcessing, ensureProcessingRow } from "../lib/audioProcessing";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");

const LANGS = ["en", "ml", "hi", "ta", "ar", "te"];
const results: Array<Record<string, unknown>> = [];

async function main() {
  const resumeIds = process.argv.slice(2).map(Number).filter(Number.isFinite);
  if (resumeIds.length) {
    for (const audioLogId of resumeIds) {
      console.log("=== resume audio", audioLogId, "===");
      const tid = await pool.query("SELECT task_id FROM audio_logs WHERE id=$1", [audioLogId]);
      if (tid.rows.length) await ensureProcessingRow(audioLogId, tid.rows[0].task_id);
      for (let i = 0; i < 8; i++) {
        await advanceProcessing(audioLogId);
        const r = await pool.query('SELECT status, stage, error, original_transcript, transcript_en, transcript_ar, report_en, detected_language, mock FROM audio_processing WHERE audio_log_id=$1', [audioLogId]);
        const row = r.rows[0];
        console.log('  ', i, row.status, row.stage, '|', (row.original_transcript || '').length, 'ch | report:', Array.isArray(row.report_en) ? row.report_en.length : typeof row.report_en);
        if (row.status === 'completed' || row.status === 'failed') {
          console.log('   final:', row.status, row.error || '', '| transcript:', (row.original_transcript || '').slice(0, 90));
          break;
        }
        await new Promise(r2 => setTimeout(r2, 3000));
      }
    }
    await pool.end();
    return;
  }
  // fresh test staff user
  const uu = await pool.query(
    "INSERT INTO users (name, role) VALUES ('Gemini Pipeline Tester','labor') RETURNING id",
  );
  const staffId = uu.rows[0].id;

  for (const lang of LANGS) {
    console.log(`\n=== ${lang} ===`);
    const src = path.join("test-samples", `${lang}.wav`);
    const task = await pool.query(
      `INSERT INTO tasks (labor_id, status, start_location, start_time, end_location, end_time)
       VALUES ($1,'completed','{"lat":29.3759,"lng":47.9774}'::jsonb, now() - interval '1 hour',
               '{"lat":29.3759,"lng":47.9774}'::jsonb, now())
       RETURNING id`,
      [staffId],
    );
    const taskId = task.rows[0].id as number;
    const fname = `task${taskId}-audio-e2e-${lang}-${Date.now()}.wav`;
    await fs.copyFile(src, path.join(UPLOAD_DIR, fname));
    const ins = await pool.query(
      `INSERT INTO audio_logs (task_id, audio_file_path, duration_secs) VALUES ($1,$2,$3) RETURNING id`,
      [taskId, `/uploads/${fname}`, 60],
    );
    const audioLogId = ins.rows[0].id as number;
    await ensureProcessingRow(audioLogId, taskId);

    // drive stage-by-stage (each advance = one stage; quota → pending)
    let status = "pending";
    let stage = "";
    let transcript = "";
    let detected = "";
    let en = "";
    let ar = "";
    let sections = 0;
    let mock = false;
    for (let i = 0; i < 10 && status !== "completed" && status !== "failed"; i++) {
      await advanceProcessing(audioLogId);
      const r = await pool.query(
        `SELECT status, stage, original_transcript, detected_language,
                transcript_en, transcript_ar, report_en, mock
         FROM audio_processing WHERE audio_log_id=$1`,
        [audioLogId],
      );
      const row = r.rows[0];
      status = row.status;
      stage = row.stage ?? "";
      transcript = row.original_transcript ?? "";
      detected = row.detected_language ?? "";
      en = row.transcript_en ?? "";
      ar = row.transcript_ar ?? "";
      sections = row.report_en ? (row.report_en as unknown[]).length : 0;
      mock = row.mock;
      console.log(`  ${i}: status=${status} stage=${stage} transcript=${transcript.length}ch`);
    }

    console.log(
      `  ${lang}: status=${status} lang=${detected || "?"} transcript=${transcript.length}ch EN=${en.length}ch AR=${ar.length}ch sections=${sections} mock=${mock}`,
    );
    console.log(`   transcript: ${transcript.slice(0, 100).replace(/\n/g, " ")}`);
    console.log(`   EN: ${en.slice(0, 90)}`);
    console.log(`   AR: ${ar.slice(0, 90)}`);
    results.push({
      lang, taskId, audioLogId, status, detected,
      transcriptLen: transcript.length, enLen: en.length, arLen: ar.length,
      sections, mock,
    });
  }

  console.log("\n=== summary ===");
  console.log(JSON.stringify(results, null, 1));
  fs.writeFile("qa-pipeline-results.json", JSON.stringify(results, null, 1));
  await pool.end();
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
