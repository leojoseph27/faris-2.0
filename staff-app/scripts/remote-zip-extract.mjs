/* Remote-zip partial extractor: reads the central directory via HTTP
 * Range requests and fetches ONE small entry without downloading the
 * whole archive. Usage: node scripts/remote-zip-extract.mjs <zipUrl> <suffix> <outFile>
 * Picks the first entry whose name ends with <suffix>. */
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const [zipUrl, suffix, outFile] = process.argv.slice(2);

// curl-based range read — Node fetch hit connect timeouts to openslr.
async function range(url, start, end) {
  const spec = end === "" ? `${start}` : `${start}-${end}`;
  execFileSync("curl", ["-sL", "-m", "240", "-H", `Range: bytes=${spec}`, "-o", "range.bin", url]);
  return fs.readFileSync("range.bin");
}

const tail = await range(zipUrl, -65557, "");
// EOCD: find signature 0x06054b50 scanning backwards
let eocd = -1;
for (let i = tail.length - 22; i >= 0; i--) {
  if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
}
if (eocd < 0) throw new Error("EOCD not found");
const totalEntries = tail.readUInt16LE(eocd + 10);
const cdSize = tail.readUInt32LE(eocd + 12);
const cdOffset = tail.readUInt32LE(eocd + 16);
console.log("entries:", totalEntries, "cdSize:", cdSize);

const cd = await range(zipUrl, cdOffset, cdOffset + cdSize - 1);

// Parse central directory entries
let p = 0;
const entries = [];
while (p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50) {
  const method = cd.readUInt16LE(p + 10);
  const compSize = cd.readUInt32LE(p + 20);
  const nameLen = cd.readUInt16LE(p + 28);
  const extraLen = cd.readUInt16LE(p + 30);
  const commentLen = cd.readUInt16LE(p + 32);
  const localOffset = cd.readUInt32LE(p + 42);
  const name = cd.slice(p + 46, p + 46 + nameLen).toString("utf8");
  entries.push({ name, method, compSize, localOffset });
  p += 46 + nameLen + extraLen + commentLen;
}
console.log("parsed entries:", entries.length);

const target = entries.find(
  (e) => e.name.toLowerCase().endsWith(suffix.toLowerCase()) && e.compSize > 10000,
) ?? entries.find((e) => e.name.toLowerCase().endsWith(suffix.toLowerCase()));
if (!target) {
  const candidates = entries
    .filter((e) => e.name.toLowerCase().includes(suffix.toLowerCase()))
    .slice(0, 10)
    .map((e) => e.name);
  console.log("candidates:", candidates.join("\n") || "none matching suffix " + suffix);
  process.exit(2);
}
console.log("selected:", target.name, "compressed:", target.compSize, "method:", target.method);

// Fetch local header to get the true data offset (name/extra lengths vary)
const lh = await range(zipUrl, target.localOffset, target.localOffset + 30);
if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error("bad local header");
const nameLen = lh.readUInt16LE(26);
const extraLen = lh.readUInt16LE(28);
const dataStart = target.localOffset + 30 + nameLen + extraLen;

const data = await range(zipUrl, dataStart, dataStart + target.compSize - 1);
if (target.method === 0) {
  fs.writeFileSync(outFile, data);
  console.log("stored ->", outFile, data.length + "B");
} else if (target.method === 8) {
  const zlib = await import("node:zlib");
  const out = zlib.inflateRawSync(data);
  fs.writeFileSync(outFile, out);
  console.log("deflated ->", outFile, out.length + "B");
} else {
  throw new Error("unsupported compression method " + target.method);
}
