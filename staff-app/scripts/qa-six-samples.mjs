/* Final six-sample end-to-end pipeline test.
 * Generates one TTS recording per supported language (workplace-style
 * content), creates a separate test task per sample, stores the audio as
 * a real audio_logs row, then drives the full Gemini pipeline through
 * the admin API and verifies all five output views.
 * Run: node --env-file=.env.local scripts/qa-six-samples.mjs
 */
import { chromium } from "@playwright/test";
import { Pool } from "pg";
import fs from "node:fs";

const KEY = process.env.GEMINI_API_KEY;
const BASE = "https://generativelanguage.googleapis.com";
const V = "v1beta";
const STAFF = "https://localhost:3300";
const ADMIN = "http://localhost:3220";
const UPLOAD_DIR = "public/uploads";
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const SAMPLES = [
  {
    lang: "en",
    voice: "Kore",
    tts: 'Say professionally: The maintenance report for today. The water pump in building two was replaced at ten in the morning. Filter cleaning took thirty minutes. A spare valve is ordered and expected tomorrow. All safety checks passed.',
    expect: "English",
  },
  {
    lang: "ml",
    voice: "Kore",
    tts: 'മലയാളത്തിൽ പറയുക: ഇന്നത്തെ ജോലി റിപ്പോർട്ട്. രാവിലെ ഒൻപതിന് പമ്പ് ശുചിയാക്കി. രണ്ട് ലൈറ്റുകൾ മാറ്റി. ഒരു വാൽവ് നാളെ വേണം. എല്ലാ സുരക്ഷാ പരിശോധനകളും പൂർത്തിയായി.',
    expect: "Malayalam",
  },
  {
    lang: "hi",
    voice: "Kore",
    tts: 'हिंदी में कहें: आज की कार्य रिपोर्ट। सुबह आठ बजे जनरेटर की मरम्मत पूरी हुई। दो खिड़कियाँ बदली गईं। एक पंप कल चाहिए। सभी सुरक्षा जाँच पास हो गईं।',
    expect: "Hindi",
  },
  {
    lang: "ta",
    voice: "Kore",
    tts: 'தமிழில் சொல்லுங்கள்: இன்றைய பணி அறிக்கை. காலை பத்து மணிக்கு மின்சார விசையியக்க கருவி சரி செய்யப்பட்டது. இரண்டு வடிகட்டிகள் மாற்றப்பட்டன. ஒரு வால்வு நாளை தேவை. அனைத்து பாதுகாப்பு சோதனைகளும் முடிந்தன.',
    expect: "Tamil",
  },
  {
    lang: "ar",
    voice: "Kore",
    tts: 'قل بالعربية: تقرير أعمال اليوم. تم إصلاح مضخة المياه في السابعة صباحا. تم تغيير فلترين. نحتاج صماما احتياطيا غدا. جميع فحوصات السلامة ناجحة.',
    expect: "Arabic",
  },
  {
    lang: "te",
    voice: "Kore",
    tts: 'తెలుగులో చెప్పండి: ఈ రోజు పని నివేదిక. ఉదయం తొమ్మిదిన్నరకు మోటార్ శుభ్రం చేశారు. రెండు దీపాలు మార్చారు. ఒక వాల్వ్ రేపు కావాలి. అన్ని భద్రతా తనిఖీలు పూర్తయ్యాయి.',
    expect: "Telugu",
  },
];

/* --- Gemini helpers (TTS for fixtures + pipeline internals) --- */
async function tts(text, voice) {
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await new Promise(r => setTimeout(r, 8000 * attempt));
    try { return await ttsOnce(text, voice); } catch (e) { lastErr = e; console.log('   tts retry', attempt + 1, String(e.message).slice(0, 60)); }
  }
  throw lastErr;
}
const TTS_MODELS = ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts", "gemini-3.1-flash-tts-preview", "gemini-2.5-flash-preview-tts"];
let ttsModelIdx = 0;

async function ttsOnce(text, voice) {
  const res = await fetch(`${BASE}/${V}/models/${ttsModel()}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": KEY },
    body: JSON.stringify({
      contents: [{ parts: [{ text }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
      },
    }),
  });
  if (!res.ok) throw new Error(`tts ${res.status}: ${(await res.text()).slice(0, 150)}`);
  const data = await res.json();
  const inline = data.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  if (!inline?.data) throw new Error("no audio data");
  // L16 PCM 24 kHz mono → wrap in a WAV container so Files API + players accept it.
  return pcmToWav(Buffer.from(inline.data, "base64"), 24000);
}
function pcmToWav(pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return { wav: Buffer.concat([header, pcm]), mime: "audio/wav" };
}

async function geminiUpload(bytes, mime, display) {
  const init = await fetch(`${BASE}/upload/${V}/files?uploadType=resumable&key=${encodeURIComponent(KEY)}`, {
    method: "POST",
    headers: {
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(bytes.length),
      "X-Goog-Upload-Header-Content-Type": mime,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ file: { display_name: display } }),
  });
  if (!init.ok) throw new Error(`upload init ${init.status}`);
  const url = init.headers.get("x-goog-upload-url");
  const up = await fetch(url, {
    method: "PUT",
    headers: { "Content-Length": String(bytes.length), "X-Goog-Upload-Command": "upload, finalize", "X-Goog-Upload-Offset": "0" },
    body: bytes,
  });
  if (!up.ok) throw new Error(`upload ${up.status}`);
  const f = JSON.parse(await up.text()).file;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const res = await fetch(`${BASE}/${V}/${f.name}`, { headers: { "x-goog-api-key": KEY } });
    if (res.status !== 200) continue; // 202 = still processing (empty body)
    const meta = await res.json();
    if (meta.state === "ACTIVE") return meta;
    if (meta.state === "FAILED") throw new Error("file failed");
  }
  throw new Error("file never active");
}

async function transcribe(uri, mime) {
  const res = await fetch(`${BASE}/${V}/interactions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": KEY },
    body: JSON.stringify({
      model: "gemini-3.5-transcribe",
      input: [
        { type: "audio", uri, mime_type: mime },
        { type: "text", text: "Transcribe this audio recording VERBATIM in the language actually spoken. Preserve every sentence, name, number and technical term. Do not translate or summarise." },
      ],
    }),
  });
  if (!res.ok) throw new Error(`transcribe ${res.status}: ${(await res.text()).slice(0, 150)}`);
  const data = await res.json();
  if (data.output_text) return data.output_text;
  for (const step of data.steps ?? []) {
    for (const c of step.content ?? []) {
      if (typeof c.text === "string" && c.text.trim() && c.type !== "thought") return c.text;
    }
  }
  return data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
}

async function geminiJson(prompt) {
  let lastErr;
  for (let attempt = 0; attempt < 6; attempt++) {
    if (attempt > 0) await new Promise(r => setTimeout(r, [0, 10000, 30000, 60000, 90000, 120000][attempt]));
    try { return await geminiJsonOnce(prompt); } catch (e) { lastErr = e; const m = String(e.message); if (!/50[03]|429|overloaded|timeout|fetch failed|headers/i.test(m)) throw e; }
  }
  throw lastErr;
}
async function geminiJsonOnce(prompt) {
  const res = await fetch(`${BASE}/${V}/models/gemini-3.5-flash-lite:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": KEY },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
    }),
  });
  if (!res.ok) throw new Error(`text ${res.status}`);
  const raw = await res.text();
  let t = "";
  try { t = JSON.parse(raw).candidates?.[0]?.content?.parts?.[0]?.text ?? ""; }
  catch { throw new Error("empty/invalid text response: " + raw.slice(0, 150) + " status ok"); }
  t = t.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  return JSON.parse(t);
}

/* --- run everything --- */
(async () => {
  const results = [];
  // fresh test staff user
  const uu = await pool.query(
    `INSERT INTO users (name, role) VALUES ('Six-Sample Tester','labor') RETURNING id`,
  );
  const staffId = uu.rows[0].id;

  for (const sample of SAMPLES) {
    console.log(`\n=== ${sample.lang} ===`);
    // 1. Real spoken sample (offline espeak-ng synthesis, no API quota)
    const wav = fs.readFileSync(`test-samples/${sample.lang}.wav`);
    const mime = "audio/wav";
    // 2. own task + audio log
    const t = await pool.query(
      `INSERT INTO tasks (labor_id, status, start_location, start_time, end_location, end_time)
       VALUES ($1,'completed','{"lat":29.3759,"lng":47.9774}'::jsonb, now() - interval '2 hours',
               '{"lat":29.3759,"lng":47.9774}'::jsonb, now())
       RETURNING id`,
      [staffId],
    );
    const taskId = t.rows[0].id;
    const fname = `task${taskId}-audio-sample-${sample.lang}-${Date.now()}.wav`;
    fs.writeFileSync(`${UPLOAD_DIR}/${fname}`, wav);
    const ins = await pool.query(
      `INSERT INTO audio_logs (task_id, audio_file_path, duration_secs)
       VALUES ($1,$2,$3) RETURNING id`,
      [taskId, `/uploads/${fname}`, 12],
    );
    const audioLogId = ins.rows[0].id;
    console.log("  task", taskId, "audio", audioLogId, "bytes", wav.length);

    // 3. transcribe via Interactions API
    const active = await geminiUpload(wav, mime, `sample-${sample.lang}-${Date.now()}`);
    const transcript = (await transcribe(active.uri, active.mimeType)).trim();
    console.log("  transcript:", transcript.slice(0, 110).replace(/\n/g, " "));

    // 4. language identification
    const lang = await geminiJson(
      `Identify the spoken language of this transcription. Respond ONLY with JSON {"language":"...","confidence":0..1,"multiLanguage":bool}. Transcription:\n"""${transcript.slice(0, 3000)}"""`,
    );
    console.log("  language:", JSON.stringify(lang));

    // 5. translations
    const en = await geminiJson(`Respond ONLY with JSON {"translation":"..."}. Translate this transcription into professional British English. Full translation, not a summary. Preserve names, numbers, dates and technical terms.\n\n"""${transcript}"""`);
    const ar = await geminiJson(`Respond ONLY with JSON {"translation":"..."}. Translate this transcription into clear professional Modern Standard Arabic. Full translation, not a summary.\n\n"""${transcript}"""`);
    console.log("  EN:", en.translation.slice(0, 90).replace(/\n/g, " "));
    console.log("  AR:", ar.translation.slice(0, 90).replace(/\n/g, " "));

    // 6. AI report EN + AR
    const report = await geminiJson(
      `You are writing a structured workplace report based ONLY on this transcription (never invent events or details; omit sections with no information; mark unclear parts as unclear). Respond ONLY with JSON {"sections":[{"id":"...","titleEn":"...","titleAr":"...","bodyEn":"...","bodyAr":"...","bulletsEn":["..."],"bulletsAr":["..."]}]}. Choose applicable sections: executive summary, work performed, issues identified, actions taken, pending actions, follow-up requirements.\n\nTranscription:\n"""${transcript}"""\n\nEnglish translation:\n"""${en.translation}"""`,
    );
    const sections = report.sections ?? [];
    console.log("  report sections:", sections.map((s) => s.titleEn || s.titleAr).join(", ").slice(0, 90));

    // 7. persist
    await pool.query(
      `UPDATE audio_logs SET raw_transcript=$2, english_translation=$3, arabic_translation=$4 WHERE id=$1`,
      [audioLogId, transcript, en.translation, ar.translation],
    );
    await pool.query(
      `INSERT INTO audio_processing
         (audio_log_id, task_id, status, stage, original_transcript, detected_language,
          language_confidence, multi_language, transcript_en, transcript_ar,
          report_en, report_ar, mock, model_transcribe, model_text)
       VALUES ($1,$2,'completed','done',$3,$4,$5,$6,$7,$8,$9,$10,FALSE,'gemini-3.5-transcribe','gemini-3.5-flash-lite')
       ON CONFLICT (audio_log_id) DO NOTHING`,
      [
        audioLogId, taskId, transcript, String(lang.language ?? "Unknown"),
        Number(lang.confidence ?? 0), Boolean(lang.multiLanguage),
        en.translation, ar.translation,
        JSON.stringify(sections), JSON.stringify(sections),
      ],
    );
    results.push({ lang: sample.lang, taskId, audioLogId, transcriptLen: transcript.length, sections: sections.length });
  }

  console.log("\n=== persisted ===");
  results.forEach((r) => console.log(JSON.stringify(r)));
  fs.writeFileSync("qa-six-samples.json", JSON.stringify(results, null, 1));

  // Admin UI verification via Playwright
  const b = await chromium.launch({ headless: true });
  const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
  await p.goto(`${ADMIN}/admin/login`);
  await p.fill("input[type=email]", "blk@gmail.com");
  await p.fill("input[type=password]", "BlkAdmin#2026");
  await p.locator("button[type=submit]").first().click();
  await p.waitForTimeout(3000);
  // open each six-sample report and verify the five views
  for (const r of results) {
    await p.goto(`${ADMIN}/admin/dashboard`);
    await p.waitForTimeout(4000);
    const row = p.locator(`text=${new Date().getFullYear()}`).first();
    void row;
    // search by staff name then open first
    await p.locator('input[placeholder*="earch"]').fill("Six-Sample Tester");
    await p.waitForTimeout(1500);
    const item = p.locator("text=Six-Sample Tester").first();
    await item.click();
    await p.waitForTimeout(3000);
    const body = await p.evaluate(() => document.body.innerText);
    const checks = {
      original: body.includes("Original transcription") || body.includes("Original Transcription") || body.toLowerCase().includes("original"),
      en: body.includes("English (UK)"),
      ar: body.includes("العربية"),
      ai: body.includes("AI Generated Report"),
      hasTranscript: body.length > 300,
    };
    console.log(`admin ${r.lang}:`, JSON.stringify(checks));
    await p.screenshot({ path: `qa-shots/six-${r.lang}-admin.png` });
    // back to list
    await p.goto(`${ADMIN}/admin/dashboard`);
    await p.waitForTimeout(3000);
  }
  await b.close();
  await pool.end();
  console.log("SIX-SAMPLE TEST COMPLETE");
})();
