#!/usr/bin/env node
/**
 * Read-only media integrity check, for disk and Blob storage alike.
 * Nothing is copied, changed or deleted — run it before and after any media
 * repair to see what the database points at and whether it is really there.
 *
 *   node --env-file=.env.local scripts/media-integrity-check.mjs
 *   node --env-file=.env.local scripts/media-integrity-check.mjs --json report.json
 *
 * Findings (exit code 1 when there is any):
 *   missing_disk     a row points at a disk file that does not exist
 *   empty_object     the stored file / blob has zero bytes
 *   missing_blob     a private blob a row points at is not in the store
 *   missing_public   a legacy public blob a row points at no longer exists
 *   kind_mismatch    attachments.file_type disagrees with the stored extension
 *   unverified       a check could not run (no token, network error) — never a pass
 *
 * Information only:
 *   duplicate_ref    the same stored value is referenced by more than one row
 *   orphan_disk      a file in the upload directory that no row references
 *   orphan_blob      a blob in the store that no row references (needs a token)
 *   public_blob      a row still points at a legacy public blob
 *                    (scripts/migrate-blobs-to-private.mjs moves them)
 *
 * Output names rows (attachments.file_path#12), never file paths, URLs,
 * tokens or connection strings.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  blobStore,
  countByKind,
  databaseLabel,
  inventory,
  openClient,
  parseArgs,
  writeJsonAtomic,
} from "./lib/blob-media.mjs";

const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "webp", "heic", "heif", "gif"]);
const VIDEO_EXT = new Set(["mp4", "mov", "webm", "m4v", "3gp", "mkv"]);

const args = parseArgs(process.argv.slice(2), { json: "value" });
const uploadDir = process.env.MEDIA_DIR ?? path.join(process.cwd(), "public", "uploads");
const token = process.env.BLOB_READ_WRITE_TOKEN;

function diskNameOf(value) {
  const m = /^\/(?:uploads|api\/media)\/([^/?#]+)$/.exec(value);
  return m ? decodeURIComponent(m[1]) : null;
}

function extOf(value) {
  const m = /\.([a-z0-9]{1,5})(?:[?#].*)?$/i.exec(value);
  return m ? m[1].toLowerCase() : "";
}

function expectedKind(ext) {
  if (IMAGE_EXT.has(ext)) return "photo";
  if (VIDEO_EXT.has(ext)) return "video";
  return "document";
}

function tally(list) {
  const out = {};
  for (const f of list) out[f.code] = (out[f.code] ?? 0) + 1;
  return out;
}

async function main() {
  const findings = [];
  const info = [];
  const add = (list, code, key, detail) => list.push(detail ? { code, key, detail } : { code, key });

  const client = openClient();
  await client.connect();
  let refs;
  let fileTypes;
  try {
    refs = await inventory(client);
    const ft = await client.query(`SELECT id, file_type FROM attachments`);
    fileTypes = new Map(ft.rows.map((r) => [String(r.id), String(r.file_type)]));
  } finally {
    await client.end();
  }

  // Duplicates: one stored value referenced by several rows.
  const byValue = new Map();
  for (const r of refs) {
    if (r.kind === "empty") continue;
    if (!byValue.has(r.value)) byValue.set(r.value, []);
    byValue.get(r.value).push(r.key);
  }
  for (const keys of byValue.values()) {
    if (keys.length > 1) add(info, "duplicate_ref", keys[0], `${keys.length} rows: ${keys.join(", ")}`);
  }

  const store = token ? await blobStore(token) : null;
  const referencedDisk = new Set();
  const referencedBlob = new Set();

  for (const r of refs) {
    if (r.kind === "empty") continue;

    if (r.table === "attachments" && r.column === "file_path") {
      const declared = fileTypes.get(String(r.id));
      const ext = extOf(r.pathname ?? r.value);
      if (declared && ext && declared !== expectedKind(ext)) {
        add(findings, "kind_mismatch", r.key, `file_type=${declared}, extension=.${ext}`);
      }
    }

    if (r.kind === "disk") {
      const name = diskNameOf(r.value);
      if (!name) {
        add(findings, "missing_disk", r.key, "unrecognised stored path");
        continue;
      }
      referencedDisk.add(name);
      try {
        const st = await fs.stat(path.join(uploadDir, name));
        if (!st.isFile()) add(findings, "missing_disk", r.key);
        else if (st.size === 0) add(findings, "empty_object", r.key);
      } catch {
        add(findings, "missing_disk", r.key);
      }
    } else if (r.kind === "blob_private") {
      referencedBlob.add(r.pathname);
      if (!store) {
        add(findings, "unverified", r.key, "BLOB_READ_WRITE_TOKEN not set");
        continue;
      }
      try {
        const head = await store.head(r.pathname);
        if (!head) add(findings, "missing_blob", r.key);
        else if (Number(head.size) === 0) add(findings, "empty_object", r.key);
      } catch (e) {
        add(findings, "unverified", r.key, e?.name ?? "error");
      }
    } else if (r.kind === "blob_public") {
      add(info, "public_blob", r.key);
      try {
        const res = await fetch(r.value, { method: "HEAD", cache: "no-store" });
        if (res.status === 404) add(findings, "missing_public", r.key);
        else if (Number(res.headers.get("content-length") ?? "1") === 0) add(findings, "empty_object", r.key);
        else if (!res.ok) add(findings, "unverified", r.key, `HTTP ${res.status}`);
      } catch (e) {
        add(findings, "unverified", r.key, e?.name ?? "error");
      }
    }
  }

  // Orphans (information only — nothing is ever deleted here).
  try {
    for (const name of await fs.readdir(uploadDir)) {
      if (name.startsWith(".")) continue;
      if (!referencedDisk.has(name)) add(info, "orphan_disk", name.replace(/--.*(\.[a-z0-9]+)$/i, "--…$1"));
    }
  } catch {
    // No upload directory (Blob-only deployment): nothing to list.
  }
  if (store) {
    try {
      for (const b of await store.list()) {
        if (!referencedBlob.has(b.pathname)) add(info, "orphan_blob", `${b.size} bytes`);
      }
    } catch (e) {
      add(findings, "unverified", "blob.list", e?.name ?? "error");
    }
  }

  const summary = {
    database: databaseLabel(),
    blobToken: token ? "set" : "not set",
    references: countByKind(refs),
    findings: tally(findings),
    info: tally(info),
  };
  console.log(JSON.stringify(summary, null, 2));
  for (const f of findings) console.log(`FINDING ${f.code} ${f.key}${f.detail ? ` — ${f.detail}` : ""}`);
  for (const f of info) console.log(`info    ${f.code} ${f.key}${f.detail ? ` — ${f.detail}` : ""}`);
  if (args.json) writeJsonAtomic(args.json, { summary, findings, info });
  process.exitCode = findings.length > 0 ? 1 : 0;
}

main().catch((e) => {
  console.error(`media-integrity-check failed: ${e?.message ?? e}`);
  process.exitCode = 2;
});
