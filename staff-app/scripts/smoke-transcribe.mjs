/* Smoke test: TTS sample → Files upload → gemini-3.5-transcribe. */
const KEY = process.env.GEMINI_API_KEY;
const BASE = "https://generativelanguage.googleapis.com";
const V = "v1beta";

async function tts(text, voice) {
  const res = await fetch(`${BASE}/${V}/models/gemini-2.5-flash-preview-tts:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": KEY },
    body: JSON.stringify({
      contents: [{ parts: [{ text }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
    }),
  });
  if (!res.ok) throw new Error(`tts ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const inline = data.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  if (!inline?.data) throw new Error("no audio data");
  return { mime: inline.mimeType, b64: inline.data };
}

async function uploadFile(bytes, mime, display) {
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
  if (!init.ok) throw new Error(`upload init ${init.status}: ${(await init.text()).slice(0, 200)}`);
  const url = init.headers.get("x-goog-upload-url");
  const up = await fetch(url, {
    method: "PUT",
    headers: { "Content-Length": String(bytes.length), "X-Goog-Upload-Command": "upload, finalize", "X-Goog-Upload-Offset": "0" },
    body: bytes,
  });
  if (!up.ok) throw new Error(`upload ${up.status}: ${(await up.text()).slice(0, 200)}`);
  const j = JSON.parse(await up.text());
  return j.file;
}

async function waitActive(name) {
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const res = await fetch(`${BASE}/${V}/${name}`, { headers: { "x-goog-api-key": KEY } });
    if (!res.ok) continue;
    const f = await res.json();
    if (f.state === "ACTIVE") return f;
    if (f.state === "FAILED") throw new Error("file failed");
  }
  throw new Error("file never active");
}

async function transcribe(uri, mime) {
  let res = await fetch(`${BASE}/${V}/interactions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": KEY },
    body: JSON.stringify({
      model: "gemini-3.5-transcribe",
      input: [
        { type: "file", uri, mime_type: mime },
        { type: "text", text: "Transcribe this audio verbatim. Preserve every sentence." },
      ],
    }),
  });
  if (res.ok) {
    const data = await res.json();
    const text = data.output_text ?? JSON.stringify(data).slice(0, 400);
    return { via: "interactions", text };
  }
  const status = res.status;
  console.log("interactions status:", status, (await res.text()).slice(0, 150));
  res = await fetch(`${BASE}/${V}/models/gemini-3.5-transcribe:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": KEY },
    body: JSON.stringify({
      contents: [{ parts: [{ file_data: { file_uri: uri, mime_type: mime } }, { text: "Transcribe this audio verbatim." }] }],
    }),
  });
  const data = await res.json();
  return { via: `generateContent ${res.status}`, text: data.candidates?.[0]?.content?.parts?.[0]?.text ?? JSON.stringify(data).slice(0, 300) };
}

(async () => {
  console.log("1) tts…");
  const audio = await tts("Say cheerfully: The maintenance work is complete. We replaced the water pump and cleaned the filter. One valve still needs a spare part tomorrow.", "Kore");
  console.log("   mime:", audio.mime, "bytes:", Math.round(audio.b64.length * 0.75));
  const fs = await import("fs");
  const bytes = Buffer.from(audio.b64, "base64");
  fs.writeFileSync("test-audio-en.raw", bytes);
  console.log("2) upload…");
  const file = await uploadFile(bytes, audio.mime, "smoke-en-" + Date.now());
  console.log("   file:", file.name, file.state, file.mimeType);
  const active = await waitActive(file.name);
  console.log("   active:", (active.uri || "").slice(0, 60));
  console.log("3) transcribe…");
  const out = await transcribe(active.uri, active.mimeType);
  console.log("   via:", out.via);
  console.log("   text:", out.text.slice(0, 300));
})().catch(e => { console.error("SMOKE FAIL:", e.message); process.exit(1); });
