/* Extracts one genuine native-speech WAV + its HUMAN REFERENCE transcript
 * from an OpenSLR IndicTTS corpus zip (SLR63/65/66, CC-licensed).
 * Usage: node scripts/qa-corpus-validate.mjs <zip> <lang>
 * Then: run the pipeline and compare Gemini transcription vs reference. */
import { execFileSync } from "child_process";
import fs from "node:fs";
import path from "node:path";

const [zip, lang] = process.argv.slice(2);
const OUT = "test-samples";
fs.mkdirSync(OUT, { recursive: true });

const names = { ml: "malayalam-human", ta: "tamil-human", te: "telugu-human" };
const outBase = `${OUT}/${names[lang] ?? lang}`;

// list zip contents
const listing = execFileSync("unzip", ["-l", zip], { encoding: "utf8" });
const lines = listing.split("\n").filter((l) => l.includes(".wav"));
// entries look like: "  123456  2024-01-01 10:00   female/xxx.wav"
const wavEntries = lines
  .map((l) => {
    const parts = l.trim().split(/\s+/);
    return { size: Number(parts[0]), name: parts.slice(3).join(" ") };
  })
  .filter((e) => e.name && !e.name.includes("/spk/") && e.size > 150000 && e.size < 900000);

if (!wavEntries.length) {
  console.log("no suitable wav entry found");
  process.exit(2);
}
const pick = wavEntries[Math.floor(wavEntries.length / 2)]; // mid-length utterance
console.log("selected wav:", pick.name, pick.size + "B");

// extract wav
execFileSync("unzip", ["-o", zip, pick.name, "-d", `${OUT}/extract`], { stdio: "pipe" });
const extracted = path.join(`${OUT}/extract`, pick.name);
fs.copyFileSync(extracted, `${outBase}.wav`);
fs.rmSync(`${OUT}/extract`, { recursive: true, force: true });

// extract human reference transcript (line_index.tsv inside zip)
let ref = "";
try {
  const tsv = execFileSync("unzip", ["-p", zip, "line_index.tsv"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const base = path.basename(pick.name, ".wav");
  for (const line of tsv.split("\n")) {
    if (line.includes(base)) {
      ref = line.split("\t").slice(1).join(" ").trim();
      break;
    }
  }
} catch {
  console.log("no line_index.tsv");
}
fs.writeFileSync(`${outBase}-reference.txt`, ref || "(reference not found)");
console.log("reference transcript:", ref.slice(0, 120));
console.log("saved:", `${outBase}.wav`);
