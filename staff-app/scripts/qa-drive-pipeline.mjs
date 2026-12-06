/* Drives the resumable pipeline to completion for the six sample
 * recordings, tolerating proxy aborts (work persists server-side).
 * Run: node --env-file=.env.local scripts/qa-drive-pipeline.mjs */
import fs from "node:fs";

const cookie = fs
  .readFileSync("qa-admin-cookie.txt", "utf8")
  .trim()
  .split("\n")
  .find((l) => l.includes("blk_admin_token"))
  ?.split(/\s+/)
  .slice(-1)[0];

const samples = [
  { lang: "en", audioLogId: 48, taskId: 108 },
  { lang: "ml", audioLogId: 49, taskId: 109 },
  { lang: "hi", audioLogId: 50, taskId: 110 },
  { lang: "ta", audioLogId: 51, taskId: 111 },
  { lang: "ar", audioLogId: 52, taskId: 112 },
  { lang: "te", audioLogId: 53, taskId: 113 },
];

async function advance(audioLogId) {
  const res = await fetch("https://localhost:3300/api/admin/audio-processing", {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: "blk_admin_token=" + cookie },
    body: JSON.stringify({ audioLogId }),
  });
  if (!res.ok) return { error: res.status };
  return res.json();
}

(async () => {
  const results = [];
  for (const s of samples) {
    let row = null;
    let attempts = 0;
    while (attempts < 30) {
      attempts += 1;
      const data = await advance(s.audioLogId).catch(() => null);
      row = data?.rows?.find((r) => Number(r.audio_log_id) === s.audioLogId) ?? row;
      if (row && (row.status === "completed" || row.status === "failed")) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
    if (!row) {
      console.log(`${s.lang}: NO ROW`);
      results.push({ ...s, status: "missing" });
      continue;
    }
    console.log(
      `${s.lang}: status=${row.status} lang=${row.detected_language ?? "?"} ` +
        `transcript=${(row.original_transcript || "").length}ch EN=${(row.transcript_en || "").length}ch ` +
        `AR=${(row.transcript_ar || "").length}ch sections=${(row.report_en ?? []).length} ` +
        `mock=${row.mock} attempts=${attempts}`,
    );
    console.log(`   transcript: ${(row.original_transcript || "").slice(0, 100).replace(/\n/g, " ")}`);
    console.log(`   EN: ${(row.transcript_en || "").slice(0, 90).replace(/\n/g, " ")}`);
    console.log(`   AR: ${(row.transcript_ar || "").slice(0, 90).replace(/\n/g, " ")}`);
    if (row.error) console.log(`   error: ${row.error.slice(0, 100)}`);
    results.push({
      lang: s.lang,
      taskId: row.task_id,
      audioLogId: s.audioLogId,
      status: row.status,
      detectedLanguage: row.detected_language,
      transcriptLen: (row.original_transcript || "").length,
      enLen: (row.transcript_en || "").length,
      arLen: (row.transcript_ar || "").length,
      sections: (row.report_en ?? []).length,
      mock: row.mock,
    });
  }
  fs.writeFileSync("qa-pipeline-results.json", JSON.stringify(results, null, 1));
  console.log("done");
})();
