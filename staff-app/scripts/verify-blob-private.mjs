#!/usr/bin/env node
/**
 * Checks that every media file the database points at is a private blob, and
 * that the application can read it. Read-only: nothing is copied, changed or
 * deleted. Run it after migrate-blobs-to-private.mjs and before the originals
 * are deleted, and once more after they are gone.
 *
 *   node --env-file=.env.local scripts/verify-blob-private.mjs
 *   node --env-file=.env.local scripts/verify-blob-private.mjs --manifest <file> --hash
 *
 * Options
 *   --manifest <file>   the manifest of migrate-blobs-to-private.mjs: the public
 *                       originals it still keeps are expected, not orphans
 *   --hash              download every private blob and compare its SHA-256
 *                       with the one the migration recorded (--manifest)
 *
 * Findings — the exit code is 1 when there is any:
 *   public_url      a row still points at a public blob
 *   external_url    a row points at a URL outside the Blob store: not private
 *                   as far as this store is concerned, and not checked here
 *   missing         a private blob a row points at is not in the store
 *   not_private     the address of a private blob can be read without any credential
 *   unreadable      the application's token cannot read the blob
 *   hash_mismatch   the content differs from the manifest's SHA-256 (--hash)
 *   unverified      a check could not be performed (network error) — never reported as a pass
 *   orphan_public   a public blob that no row references — still readable by anyone
 *
 * Information only: values stored on disk (not in the Blob store), private
 * blobs that no row references.
 */
import {
  blobStore,
  classifyStored,
  countByKind,
  databaseLabel,
  groupByPathname,
  inventory,
  openClient,
  parseArgs,
  readJson,
  scrubber,
  sizeText,
} from "./lib/blob-media.mjs";

const OPTIONS = { manifest: "value", hash: "flag" };

const CODES = [
  ["public_url", "a row points at a public blob"],
  ["external_url", "a row points at a URL outside the Blob store"],
  ["missing", "a private blob a row points at is not in the store"],
  ["not_private", "readable without any credential"],
  ["unreadable", "the application's token cannot read it"],
  ["hash_mismatch", "the content differs from the manifest"],
  ["unverified", "the check could not be performed"],
  ["orphan_public", "a public blob no row references"],
];

/** Replaces the token in anything this script prints. */
let redact = (text) => String(text);

async function main() {
  const args = parseArgs(process.argv.slice(2), OPTIONS);
  if (args.hash && !args.manifest) {
    throw new Error("--hash needs --manifest: the reference SHA-256 values are recorded there");
  }
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) {
    throw new Error("BLOB_READ_WRITE_TOKEN is not set. This script checks a Vercel Blob store.");
  }
  redact = scrubber([token]);

  console.log(`database: ${databaseLabel()}`);
  const store = await blobStore(token);
  const client = openClient();
  await client.connect();
  try {
    return await verify({ store, client, manifestFile: args.manifest, hash: args.hash });
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function verify({ store, client, manifestFile, hash }) {
  const references = await inventory(client);
  const groups = groupByPathname(references);
  const kinds = countByKind(references);
  console.log(
    `stored values: ${references.length} — ${kinds.blob_public} public blob, ${kinds.blob_private} private blob, ${kinds.disk} on disk, ${kinds.external} other URL`,
  );
  if (kinds.disk) {
    console.log(`${kinds.disk} value(s) are stored paths, not in the Blob store: they are not checked here.`);
  }

  const findings = [];
  const note = (code, subject, detail = "") => findings.push({ code, subject, detail });
  for (const ref of references) {
    if (ref.kind === "blob_public") note("public_url", ref.key, ref.pathname);
    if (ref.kind === "external") note("external_url", ref.key, "");
  }

  // From the manifest: the SHA-256 recorded for each private copy, and the
  // public originals the migration still keeps. Those are expected to be
  // public and unreferenced until --delete-originals removes them — they are
  // not orphans.
  const expectedHashes = new Map();
  const keptOriginals = new Set();
  if (manifestFile) {
    const manifest = readJson(manifestFile);
    if (manifest?.version !== 1 || !Array.isArray(manifest.entries)) {
      throw new Error(`${manifestFile} is not a manifest of migrate-blobs-to-private.mjs (version 1)`);
    }
    for (const entry of manifest.entries) {
      if (entry.status !== "applied") continue;
      if (entry.targetPathname && entry.sha256) expectedHashes.set(entry.targetPathname, entry.sha256);
      if (!entry.originalDeletedAt) keptOriginals.add(entry.sourcePathname);
    }
  }

  const privateGroups = groups.filter((group) => group.access === "private");
  console.log(`\nChecking ${privateGroups.length} private blob(s)${hash ? " against the manifest's SHA-256" : ""}:`);
  for (const { pathname } of privateGroups) {
    let info;
    try {
      info = await store.head(pathname);
    } catch (error) {
      note("unverified", pathname, redact(String(error?.message ?? error)));
      continue;
    }
    if (!info) {
      note("missing", pathname, "");
      continue;
    }
    if (classifyStored(info.url).kind !== "blob_private") note("not_private", pathname, "the store reports the blob as public");

    // 1. Without any credential, the address must not be readable.
    try {
      const response = await fetch(info.url, {
        headers: { Range: "bytes=0-0" },
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
      await response.body?.cancel().catch(() => undefined);
      if (response.ok) note("not_private", pathname, `the address answered HTTP ${response.status} to a request without credentials`);
    } catch (error) {
      note("unverified", pathname, `the request without credentials failed: ${redact(String(error?.message ?? error))}`);
    }

    // 2. The application's token must be able to read it.
    try {
      if (hash) {
        const digest = await store.digest(pathname, "private");
        const expected = expectedHashes.get(pathname);
        if (expected && digest.sha256 !== expected) note("hash_mismatch", pathname, "the content differs from what the migration verified");
        if (Number(info.size) !== digest.size) {
          note("hash_mismatch", pathname, `the store reports ${sizeText(Number(info.size))}, the download has ${sizeText(digest.size)}`);
        }
      } else {
        const probe = await store.probe(pathname, "private");
        if (!probe || !probe.readable) note("unreadable", pathname, "");
        else if (probe.size !== Number(info.size)) {
          note("unreadable", pathname, `the store reports ${sizeText(Number(info.size))}, the read gives ${sizeText(probe.size)}`);
        }
      }
    } catch (error) {
      note("unreadable", pathname, redact(String(error?.message ?? error)));
    }
  }

  // 3. Blobs of the store that no row references.
  const referenced = new Set(groups.map((group) => group.pathname));
  const orphans = (await store.list()).filter((blob) => !referenced.has(blob.pathname));
  const isPublic = (blob) => classifyStored(blob.url).kind === "blob_public";
  const kept = orphans.filter((blob) => isPublic(blob) && keptOriginals.has(blob.pathname));
  const publicOrphans = orphans.filter((blob) => isPublic(blob) && !keptOriginals.has(blob.pathname));
  for (const blob of publicOrphans) note("orphan_public", blob.pathname, sizeText(blob.size));
  console.log(
    `\nBlobs no row references: ${publicOrphans.length} public, ${kept.length} public original(s) the migration keeps until they are deleted, ` +
      `${orphans.length - publicOrphans.length - kept.length} private.`,
  );
  if (publicOrphans.length && !manifestFile) {
    console.log(
      "(Without --manifest, the public originals a migration keeps look like orphans: pass the manifest to tell them apart.)",
    );
  }

  const count = (code) => findings.filter((f) => f.code === code).length;
  if (findings.length === 0) {
    console.log(
      `\nOK: no row points at a public blob, and every private blob a row points at is private and readable by the application` +
        (hash ? ", with the content the migration verified." : "."),
    );
    return 0;
  }
  console.log("\nFindings:");
  for (const [code, title] of CODES) {
    if (count(code) === 0) continue;
    console.log(`  ${code} × ${count(code)} — ${title}`);
    for (const finding of findings.filter((f) => f.code === code).slice(0, 20)) {
      console.log(`      ${finding.subject}${finding.detail ? ` — ${finding.detail}` : ""}`);
    }
    if (count(code) > 20) console.log(`      … and ${count(code) - 20} more`);
  }
  return 1;
}

// The process ends on its own once the connections it opened are closed; a
// forced exit trips an assertion in Node on Windows while a handle closes.
main().then(
  (code) => {
    process.exitCode = code ?? 0;
  },
  (error) => {
    console.error(`Error: ${redact(error?.message ?? error)}`);
    process.exitCode = 2;
  },
);
