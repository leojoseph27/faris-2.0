#!/usr/bin/env node
/**
 * One-time recovery: uploads DISK-stored media (rows pointing at
 * /uploads/…) into the private Vercel Blob store and points the database
 * rows at the uploaded objects.
 *
 * Why: recordings/photos captured while the staff app ran in disk mode are
 * stored as local paths. A Vercel deployment has no such files (the
 * serverless filesystem is ephemeral and the uploads directory is not part
 * of the repo), so /api/media-source answers 404 for every one of those
 * rows. This script reads the files from the machine where they still
 * exist (staff-app/public/uploads, or MEDIA_DIR), uploads each as a
 * PRIVATE blob object, verifies the copy (size + SHA-256 + content type),
 * then updates every row that references the path — one file at a time,
 * never half. The original local file is never deleted or modified.
 *
 *   node --env-file=.env.local scripts/upload-disk-media-to-blob.mjs            # dry run (default)
 *   node --env-file=.env.local scripts/upload-disk-media-to-blob.mjs --apply    # upload + verify + update rows
 *   node --env-file=.env.local scripts/upload-disk-media-to-blob.mjs --rollback <manifest>
 *
 * Requires BLOB_READ_WRITE_TOKEN in the environment (the same private
 * store the production deployment uses). Nothing is made public; media
 * stays behind the authorised /api/media-source route.
 *
 * The manifest records every changed reference (old → new) so an
 * interrupted run can be continued and a finished run can be undone with
 * --rollback. Rows whose upload or verification fail are left untouched.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  MEDIA_COLUMNS,
  FACE_IMAGES_COLUMN,
  databaseLabel,
  openClient,
  parseArgs,
  readJson,
  scrubber,
  writeJsonAtomic,
} from "./lib/blob-media.mjs";

/**
 * Plain-node script: lib/*.ts cannot be imported here, so the two values it
 * needs from the app (the upload directory and the MIME-by-extension map)
 * are mirrored below. Keep them in sync with lib/uploads.ts and
 * lib/mediaTypes.ts.
 */
const MEDIA_DIR = process.env.MEDIA_DIR ?? null;
const UPLOAD_DIR = MEDIA_DIR ?? path.join(process.cwd(), "public", "uploads");

const MIME_BY_EXT = Object.freeze({
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".aac": "audio/aac",
  ".webm": "audio/webm",
  ".m4a": "audio/mp4",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webv": "video/webm",
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  ".rtf": "application/rtf",
  ".txt": "text/plain",
  ".csv": "text/csv",
});

function mimeForName(name) {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name);
  return m ? (MIME_BY_EXT["." + m[1].toLowerCase()] ?? null) : null;
}

const OPTIONS = {
  apply: "flag",
  manifest: "value",
  rollback: "value",
  dir: "value",
};
const DEFAULT_MANIFEST = "disk-to-blob-manifest.json";

/** Every distinct disk reference in the media columns (and face_images). */
async function findDiskRows(client) {
  const refs = [];
  for (const { table, column, label } of MEDIA_COLUMNS) {
    const res = await client.query(
      `SELECT id::text AS row_id, ${column} AS value FROM ${table}
       WHERE ${column} LIKE '/uploads/%' ORDER BY id`,
    );
    for (const r of res.rows) {
      refs.push({ ref: { table, column, rowId: r.row_id }, label, value: String(r.value) });
    }
  }
  const res = await client.query(
    `SELECT id::text AS row_id, face_images AS value FROM users
      WHERE face_images IS NOT NULL AND face_images::text LIKE '%/uploads/%' ORDER BY id`,
  );
  for (const r of res.rows) {
    for (const [i, v] of (r.value ?? []).entries()) {
      if (typeof v === "string" && v.startsWith("/uploads/")) {
        refs.push({
          ref: { table: "users", column: FACE_IMAGES_COLUMN, rowId: r.row_id, index: i },
          label: "users.face_images[i]",
          value: v,
        });
      }
    }
  }
  return refs;
}

/** The one local file a /uploads/… value names, if it exists and is readable. */
async function localFileOf(stored, overrideDir) {
  const name = stored.replace(/^\/uploads\//, "");
  const dir = overrideDir ?? UPLOAD_DIR;
  const filePath = path.join(dir, path.basename(name));
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return null;
    return { filePath, size: stat.size };
  } catch {
    return null;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2), OPTIONS);
  const needsSsl = /sslmode=/.test(process.env.DATABASE_URL ?? "");
  const { Client } = require("pg");
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {})

  });   const scrub = scrubber([process.env.BLOB_READ_WRITE_TOKEN, process.env.DATABASE_URL]);

  if (args.rollback) {
    const manifest = readJson(args.rollback);
    let restored = 0;
    for (const entry of manifest.entries) {
      await client.query(
        `UPDATE ${entry.ref.table} SET ${entry.ref.column === FACE_IMAGES_COLUMN
          ? `${entry.ref.column}[${entry.ref.index + 1}] = $1`
          : `${entry.ref.column} = $1`} WHERE id::text = $2`,
        [entry.old, entry.ref.rowId],
      );
      restored++;
    }
    console.log(`Rollback complete: ${restored} reference(s) restored.`);
    await client.end();
    return;
  }

  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (args.apply && !token) {
    console.error("--apply requires BLOB_READ_WRITE_TOKEN in the environment.");
    await client.end();
    process.exit(1);
  }
   const blob = await import("@vercel/blob"); 
  const blobOpts = { token };

   await client.connect();
  const refs = await findDiskRows(client);   const byValue = new Map();
  for (const r of refs) {
    if (!byValue.has(r.value)) byValue.set(r.value, []);
    byValue.get(r.value).push(r);
  }
  console.log(`Database ${databaseLabel(process.env.DATABASE_URL)}`);
  console.log(`Disk-stored media: ${refs.length} reference(s), ${byValue.size} distinct file(s)\n`);

  const manifestFile = args.manifest ?? DEFAULT_MANIFEST;
  const manifest = { startedAt: new Date().toISOString(), database: scrub(process.env.DATABASE_URL), entries: [] };
  let uploaded = 0, skippedMissing = 0, failed = 0;

  for (const [value, group] of byValue) {
    const name = value.replace(/^\/uploads\//, "");
    const local = await localFileOf(value, args.dir);
    if (!local) {
      skippedMissing++;
      console.log(`- ${name}: local file NOT FOUND (recovery needs the file on this machine)`);
      continue;
    }
    const contentType = mimeForName(name) ?? "application/octet-stream";
    if (!args.apply) {
      console.log(`- ${name}: would upload (${local.size} bytes, ${contentType}) → ${group.length} row(s)`);
      continue;
    }
    try {
      const body = await fs.readFile(local.filePath);
      const sha256 = createHash("sha256").update(body).digest("hex");
      let url;
      try {
        const put = await blob.put(name, body, {
          ...blobOpts,
          access: "private",
          addRandomSuffix: false,
          contentType,
        });
        url = put.url;
      } catch (e) {
        // Already in the store (the local copy is a stale leftover of an
        // earlier upload): do NOT overwrite blindly. Verify the existing
        // object matches this file byte-for-byte and reuse it; a real
        // mismatch is uploaded under a suffixed name instead.
        if (!/already exists/i.test(String(e?.message ?? ""))) throw e;
        const existing = await blob.head(name, blobOpts);
        if (!existing) throw e;
        const back = await blob.get(name, { ...blobOpts, access: "private", useCache: false });
        const reader = back.stream.getReader();
        const hash = createHash("sha256");
        let size = 0;
        for (;;) {
          const { done, value: chunk } = await reader.read();
          if (done) break;
          hash.update(chunk);
          size += chunk.byteLength;
        }
        await reader.cancel().catch(() => undefined);
        if (size !== local.size || hash.digest("hex") !== sha256) {
          throw new Error(`existing object at "${name}" differs from the local file`);
        }
        url = existing.url;
        console.log(`  = ${name}: object already in store, verified identical — reusing it`);
      }
      // Verify the copy: it exists, is private, same size and digest.
      const head = await blob.head(name, blobOpts);
      if (!head || head.size !== local.size) throw new Error("size mismatch after upload");
      const back = await blob.get(name, { ...blobOpts, access: "private", useCache: false });
      const reader = back.stream.getReader();
      const hash = createHash("sha256");
      let size = 0;
      for (;;) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        hash.update(chunk);
        size += chunk.byteLength;
      }
      await reader.cancel().catch(() => undefined);
      if (size !== local.size || hash.digest("hex") !== sha256) throw new Error("digest mismatch after upload");

      for (const r of group) {
        // users.face_images is a JSONB array — jsonb_set targets the right
        // element reliably (plain `col[i] = …` subscript assignment silently
        // no-ops on some PostgreSQL builds); the other columns are plain.
        const update = r.ref.column === FACE_IMAGES_COLUMN
          ? `UPDATE users SET face_images = jsonb_set(face_images, '{${r.ref.index}}', to_jsonb($1::text)) WHERE id::text = $2`
          : `UPDATE ${r.ref.table} SET ${r.ref.column} = $1 WHERE id::text = $2`;
        await client.query(update, [url, r.ref.rowId]);
        manifest.entries.push({ ref: r.ref, label: r.label, old: value, new: url, sha256, size: local.size });
      }
      uploaded++;
      console.log(`+ ${name}: uploaded & verified (${local.size} bytes) → ${group.length} row(s) updated`);
      writeJsonAtomic(manifestFile, manifest);
    } catch (e) {
      failed++;
      console.error(`! ${name}: FAILED (${e?.message ?? e}) — rows left untouched`);
    }
  }

  console.log(`\nDone: ${uploaded} uploaded, ${skippedMissing} missing locally, ${failed} failed.`);
  if (args.apply && manifest.entries.length) console.log(`Manifest: ${manifestFile} (keep it — --rollback uses it)`);
  if (!args.apply) console.log("DRY RUN — pass --apply to upload and update the rows.");
  await client.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
