/* Downloads real human speech samples (spoken Wikipedia articles) from
 * Wikimedia Commons, trims to the first 75 seconds, converts to
 * 16 kHz mono WAV via ffmpeg. Run with FFMPEG env var set to ffmpeg.exe. */
const fs = require("fs");
const { execFileSync } = require("child_process");

const FF = process.env.FFMPEG;
const OUT = "test-samples";

const QUERIES = {
  en: "english spoken wikipedia dengue",
  ml: "malayalam dengue article",
  hi: "hindi dengue introduction",
  ta: "tamil spoken wikipedia india",
  ar: "arabic wikipedia spoken article internet",
  te: "dengue telugu intro symptoms",
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function search(query) {
  const url =
    "https://commons.wikimedia.org/w/api.php?action=query&list=search&format=json&srnamespace=6&srlimit=4&srsearch=" +
    encodeURIComponent(query + " filetype:audio");
  await wait(4000);
  const res = await fetch(url, { headers: { "User-Agent": "BLK-QA/1.0" } });
  const data = await res.json();
  return (data.query?.search ?? []).map((s) => s.title);
}

async function fileInfo(title) {
  const url =
    "https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=url|size|mime&titles=" +
    encodeURIComponent(title);
  await wait(4000);
  const res = await fetch(url, { headers: { "User-Agent": "BLK-QA/1.0" } });
  const data = await res.json();
  const page = Object.values(data.query.pages)[0];
  return page.imageinfo?.[0] ?? null;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [lang, query] of Object.entries(QUERIES)) {
    const titles = await search(query);
    let done = false;
    for (const title of titles) {
      if (done) break;
      try {
        const info = await fileInfo(title);
        if (!info || info.size > 30 * 1024 * 1024) continue;
        if (!/\.(ogg|oga|mp3|wav|flac|opus)$/i.test(info.url)) continue;
        console.log(`${lang}: downloading ${title} (${Math.round(info.size / 1024)} KB)`);
        await wait(4000);
        const dl = await fetch(info.url, { headers: { "User-Agent": "BLK-QA/1.0" } });
        if (!dl.ok) continue;
        const buf = Buffer.from(await dl.arrayBuffer());
        const tmp = `${OUT}/${lang}-source.tmp`;
        fs.writeFileSync(tmp, buf);
        // trim to first 75 s, 16 kHz mono WAV
        execFileSync(FF, [
          "-y", "-i", tmp, "-t", "75", "-ac", "1", "-ar", "16000",
          `${OUT}/${lang}.wav`,
        ], { stdio: "pipe" });
        fs.unlinkSync(tmp);
        const size = fs.statSync(`${OUT}/${lang}.wav`).size;
        if (size < 500000) { console.log(`  too short (${size}), trying next file`); continue; }
        console.log(`  saved ${lang}.wav (${Math.round(size / 1024)} KB)`);
        done = true;
      } catch (e) {
        console.log(`  error: ${String(e).slice(0, 80)}`);
      }
    }
    if (!done) console.log(`FAILED to obtain a sample for ${lang}`);
  }
})();
