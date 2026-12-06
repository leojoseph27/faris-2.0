/* Downloads one real spoken recording per language from Archive.org,
 * trims to 60 s, converts to 16 kHz mono WAV (ffmpeg). */
const { execFileSync } = require("child_process");
const fs = require("fs");

const FF = process.env.FFMPEG;
const OUT = "test-samples";

const PICKS = {
  ml: { id: "TArifaliDeliveringMalayalamSpeechOnArabSpringAtCalicut", max: 12 * 1024 * 1024 },
  hi: { id: "HindSwaraj-Speech-02-3", max: 12 * 1024 * 1024 },
  ta: { id: "SLHub.com_l-28086", max: 12 * 1024 * 1024 },
  ar: { id: "SuuratulAnkabuut", max: 12 * 1024 * 1024 },
  te: { id: "TranslationOfTheMeaningsOfTheNobleQuranInTelugu56kbMp3", max: 12 * 1024 * 1024 },
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [lang, { id, max }] of Object.entries(PICKS)) {
    try {
      const meta = await (await fetch(`https://archive.org/metadata/${id}`)).json();
      const files = (meta.files ?? []).filter((f) => /\.mp3$/i.test(f.name));
      if (!files.length) throw new Error("no mp3 files");
      files.sort((a, b) => Number(a.length ?? 9e9) - Number(b.length ?? 9e9));
      const pick = files.find((f) => Number(f.length ?? 0) < max) ?? files[0];
      if (Number(pick.length ?? 0) > max) throw new Error("all files too large");
      const url = `https://archive.org/download/${id}/${encodeURIComponent(pick.name)}`;
      console.log(`${lang}: ${pick.name} (${Math.round(Number(pick.length ?? 0) / 1024)} KB)`);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`download ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const tmp = `${OUT}/${lang}-source.mp3`;
      fs.writeFileSync(tmp, buf);
      execFileSync(FF, [
        "-y", "-i", tmp, "-t", "60", "-ac", "1", "-ar", "16000",
        `${OUT}/${lang}.wav`,
      ], { stdio: "pipe" });
      fs.unlinkSync(tmp);
      console.log(`  → ${lang}.wav (${Math.round(fs.statSync(`${OUT}/${lang}.wav`).size / 1024)} KB)`);
    } catch (e) {
      console.log(`${lang} FAILED: ${String(e).slice(0, 90)}`);
    }
  }
})();
