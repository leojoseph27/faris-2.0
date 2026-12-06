#!/usr/bin/env node
/**
 * Moves the media of a public Vercel Blob store to private copies and points
 * the database rows at them: task photos and videos, recordings, face photos
 * — everything stored in attachments.file_path, attachments.optimized_path,
 * audio_logs.audio_file_path, users.photo_path and users.face_images.
 *
 *   node --env-file=.env.local scripts/migrate-blobs-to-private.mjs                      # dry run (default)
 *   node --env-file=.env.local scripts/migrate-blobs-to-private.mjs --apply              # copy, verify, update rows
 *   node --env-file=.env.local scripts/migrate-blobs-to-private.mjs --resume <manifest>  # continue a run
 *   node --env-file=.env.local scripts/migrate-blobs-to-private.mjs --rollback <manifest>
 *   node --env-file=.env.local scripts/migrate-blobs-to-private.mjs --delete-originals <manifest> --confirm-delete-originals
 *
 * Options
 *   --apply                     really copy and update rows (a dry run otherwise)
 *   --manifest <file>           where the manifest goes (default blob-migration-manifest.json)
 *   --resume <file>             continue the run recorded in this manifest (implies --apply)
 *   --limit <n>                 migrate at most n blobs in this run, then stop (resume to continue)
 *   --rollback <file>           point the rows of this manifest back at their public originals
 *   --delete-originals <file>   delete the public originals this manifest kept
 *   --confirm-delete-originals  the explicit approval --delete-originals requires
 *   --confirm-production        required as well when VERCEL_ENV is "production"
 *
 * How one blob is migrated, one at a time and never half:
 *   1. copy it to "private/<pathname>" as a private object;
 *   2. verify the copy: it exists, it is private, it has the size and the
 *      content type of the original, and both downloads have the same SHA-256;
 *   3. update every row that references it, in one transaction;
 *   4. read the copy back: once with the token, once the way the application
 *      reads it (a signed address), and compare the content again.
 * The manifest is rewritten after every blob, so an interrupted run can be
 * resumed (--resume) and a finished one undone (--rollback). A blob whose
 * copy fails verification is reported and its rows are left untouched.
 *
 * The public originals are kept. Only --delete-originals removes them, and
 * it verifies each private copy once more first and skips every original a
 * row still points at: the only valid copy of a file is never deleted.
 *
 * Rollback restores the previous value of every row; it refuses once any
 * original of the manifest was deleted. The private copies then remain in
 * the store as orphans.
 *
 * Running the migration against production needs explicit approval; it is
 * never part of a development or test command.
 */
import {
  PRIVATE_PREFIX,
  blobStore,
  classifyStored,
  countByKind,
  databaseLabel,
  groupByPathname,
  inventory,
  openClient,
  parseArgs,
  readJson,
  referenceValue,
  scrubber,
  setReference,
  sizeText,
  storeIdOf,
  writeJsonAtomic,
} from "./lib/blob-media.mjs";

const DEFAULT_MANIFEST = "blob-migration-manifest.json";
const OPTIONS = {
  apply: "flag",
  manifest: "value",
  resume: "value",
  limit: "value",
  rollback: "value",
  "delete-originals": "value",
  "confirm-delete-originals": "flag",
  "confirm-production": "flag",
};

const now = () => new Date().toISOString();

/** Replaces the token in anything this script prints. */
let redact = (text) => String(text);

async function main() {
  const args = parseArgs(process.argv.slice(2), OPTIONS);
  const modes = [args.apply, args.resume, args.rollback, args.deleteOriginals].filter(Boolean);
  if (modes.length > 1) {
    throw new Error("--apply, --resume, --rollback and --delete-originals cannot be combined");
  }
  if (args.limit != null && !/^[1-9]\d*$/.test(args.limit)) {
    throw new Error("--limit needs a positive whole number");
  }
  if (args.resume && args.manifest && args.resume !== args.manifest) {
    throw new Error("--resume and --manifest name different files; a resumed run updates its own manifest");
  }
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) {
    throw new Error(
      "BLOB_READ_WRITE_TOKEN is not set. Media is migrated from a Vercel Blob store; media stored on disk needs no migration.",
    );
  }
  redact = scrubber([token]);
  const mutating = modes.length > 0;
  if (process.env.VERCEL_ENV === "production" && mutating && !args.confirmProduction) {
    throw new Error(
      'VERCEL_ENV is "production": --confirm-production is required as well, and the migration needs explicit approval first.',
    );
  }

  const mode = args.rollback ? "rollback" : args.deleteOriginals ? "delete originals" : mutating ? "apply" : "dry run";
  console.log(`database: ${databaseLabel()}`);
  console.log(`store: ${maskStore(storeIdOf(token))}   mode: ${mode}`);

  const store = await blobStore(token);
  const client = openClient();
  await client.connect();
  try {
    const context = { client, store, token };
    if (args.rollback) return await rollback({ ...context, file: args.rollback });
    if (args.deleteOriginals) {
      return await deleteOriginals({
        ...context,
        file: args.deleteOriginals,
        approved: Boolean(args.confirmDeleteOriginals),
      });
    }
    return await migrate({
      ...context,
      file: args.manifest ?? args.resume ?? DEFAULT_MANIFEST,
      resume: args.resume ?? null,
      apply: mutating,
      limit: args.limit ? Number(args.limit) : Infinity,
    });
  } finally {
    await client.end().catch(() => undefined);
  }
}

function maskStore(storeId) {
  if (!storeId) return "(not readable from the token)";
  return storeId.length <= 4 ? "…" : `${storeId.slice(0, 2)}…${storeId.slice(-2)}`;
}

function readManifest(file) {
  const manifest = readJson(file);
  if (manifest?.version !== 1 || !Array.isArray(manifest.entries)) {
    throw new Error(`${file} is not a manifest of this script (version 1)`);
  }
  return manifest;
}

/* ------------------------------------------------------------------ */
/* Dry run and apply                                                    */
/* ------------------------------------------------------------------ */

async function migrate({ client, store, token, file, resume, apply, limit }) {
  const startedAt = now();
  const references = await inventory(client);
  const groups = groupByPathname(references);
  const kinds = countByKind(references);
  console.log(
    `stored values: ${references.length} — ${kinds.blob_public} public blob, ${kinds.blob_private} private blob, ${kinds.disk} on disk, ${kinds.external} other URL`,
  );

  // The manifest of a resumed run, or a new one. A dry-run manifest may be
  // taken over by --apply (nothing was changed yet); the manifest of a real
  // run is only continued with --resume, so its rollback record is kept.
  let manifest;
  if (resume) {
    manifest = readManifest(resume);
  } else {
    manifest = { version: 1, createdAt: startedAt, database: databaseLabel(), store: storeIdOf(token), entries: [] };
    const existing = readExisting(file);
    if (existing?.entries?.some((e) => e.status === "applied" || e.status === "rolled_back" || e.originalDeletedAt)) {
      throw new Error(
        `${file} records a run that already changed rows: continue it with --resume ${file}, or choose another file with --manifest`,
      );
    }
  }
  const bySource = new Map(manifest.entries.map((entry) => [entry.sourcePathname, entry]));

  // One entry per public blob, carrying what an earlier run recorded. The
  // references still holding the public address get it as their previous value.
  const planned = [];
  for (const group of groups) {
    const publicReferences = group.references.filter((ref) => ref.kind === "blob_public");
    if (publicReferences.length === 0) continue;
    let entry = bySource.get(group.pathname);
    if (!entry) {
      entry = {
        sourcePathname: group.pathname,
        targetPathname: PRIVATE_PREFIX + group.pathname,
        status: "planned",
        createdAt: startedAt,
        references: [],
      };
      manifest.entries.push(entry);
      bySource.set(group.pathname, entry);
    }
    const merged = new Map(entry.references.map((ref) => [ref.key, ref]));
    for (const ref of publicReferences) {
      merged.set(ref.key, {
        key: ref.key,
        table: ref.table,
        column: ref.column,
        id: ref.id,
        index: ref.index,
        previousValue: ref.value,
      });
    }
    entry.references = [...merged.values()];
    planned.push(entry);
  }
  // Entries of an earlier run whose public references have all disappeared.
  for (const entry of manifest.entries) {
    if (!planned.includes(entry) && ["planned", "failed", "missing"].includes(entry.status)) {
      entry.status = "gone";
    }
  }

  if (!apply) {
    return await dryRun({ store, groups, file, manifest, planned, startedAt });
  }

  console.log(`\nMigrating ${planned.length} blob(s):`);
  const tally = { applied: 0, failed: 0, missing: 0 };
  let appliedNow = 0;
  let stopped = false;
  for (const entry of planned) {
    if (appliedNow >= limit) {
      stopped = true;
      break;
    }
    try {
      await migrateEntry({ client, store, token, entry });
    } catch (error) {
      entry.status = "failed";
      entry.error = redact(error?.message ?? error);
    }
    // Only a blob that really moved counts against --limit; one that failed is
    // reported every time until it is dealt with.
    if (entry.status === "applied") appliedNow += 1;
    tally[entry.status] = (tally[entry.status] ?? 0) + 1;
    manifest.lastRun = { at: startedAt, mode: "apply", ...tally };
    writeJsonAtomic(file, manifest);
    const note = entry.error
      ? ` — ${entry.error}`
      : entry.appRead === "ok"
        ? " — readable by the application"
        : entry.appRead
          ? ` — the application cannot read the copy: ${entry.appRead}`
          : "";
    console.log(`  ${entry.status.padEnd(8)} ${entry.sourcePathname} (${sizeText(entry.size)})${note}`);
  }

  // Copies of an earlier run that no public row points at any more must
  // still be there: rows depend on them.
  let copyMissing = 0;
  for (const entry of manifest.entries) {
    if (entry.status !== "applied" || planned.includes(entry)) continue;
    if (!(await store.head(entry.targetPathname))) {
      copyMissing += 1;
      entry.copyMissing = true;
    }
  }

  const kept = new Set(manifest.entries.filter((e) => e.status === "applied").map((e) => e.sourcePathname));
  const { orphans, pendingOriginals } = classifyStoredObjects(await store.list(), groups, kept);
  Object.assign(manifest, { orphans, pendingOriginals, updatedAt: now() });
  writeJsonAtomic(file, manifest);

  const appReadFailed = manifest.entries.filter((e) => e.status === "applied" && e.appRead && e.appRead !== "ok").length;
  const publicOrphans = orphans.filter((o) => o.access === "public").length;
  console.log(
    `\n${tally.applied} applied, ${tally.failed} failed, ${tally.missing} missing` +
      `${stopped ? `; stopped at --limit ${limit} — resume to continue` : ""}. Public originals kept: ${kept.size}. ` +
      `Blobs no row references: ${publicOrphans} public, ${orphans.length - publicOrphans} private.`,
  );
  console.log(`Manifest: ${file}.`);
  const problems = tally.failed + tally.missing + copyMissing + appReadFailed;
  if (problems) console.log(`${problems} problem(s) need attention before anything is deleted (see the manifest).`);
  return problems ? 1 : 0;
}

async function dryRun({ store, groups, file, manifest, planned, startedAt }) {
  console.log(`\nDry run — ${planned.length} blob(s) to migrate:`);
  let bytes = 0;
  let missing = 0;
  for (const entry of planned) {
    const source = await store.head(entry.sourcePathname);
    if (!source) {
      entry.status = "missing";
      entry.error = "the original is not in the store";
      missing += 1;
      console.log(`  missing  ${entry.sourcePathname} — not in the store; its rows are left as they are`);
      continue;
    }
    entry.status = "planned";
    delete entry.error;
    entry.size = Number(source.size);
    entry.contentType = source.contentType;
    bytes += entry.size;
    console.log(`  would copy ${entry.sourcePathname} (${sizeText(entry.size)}), ${entry.references.length} row(s)`);
  }
  const kept = new Set(manifest.entries.filter((e) => e.status === "applied").map((e) => e.sourcePathname));
  const { orphans, pendingOriginals } = classifyStoredObjects(await store.list(), groups, kept);
  manifest.orphans = orphans;
  manifest.pendingOriginals = pendingOriginals;
  manifest.lastRun = { at: startedAt, mode: "dry-run", planned: planned.length, missing };
  writeJsonAtomic(file, manifest);
  const publicOrphans = orphans.filter((o) => o.access === "public").length;
  console.log(
    `\n${planned.length - missing} blob(s), ${sizeText(bytes)}. ${missing} original(s) missing. ${pendingOriginals} public original(s) kept from an earlier run. ` +
      `Blobs no row references: ${publicOrphans} public, ${orphans.length - publicOrphans} private.`,
  );
  console.log(`Manifest: ${file}. Nothing was copied and no row was changed.`);
  return missing ? 1 : 0;
}

function readExisting(file) {
  try {
    return readJson(file);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw new Error(`${file} exists but cannot be read as a manifest: ${error.message}`);
  }
}

/** Blobs of the store that no row references, and the originals an earlier run is still keeping. */
function classifyStoredObjects(stored, groups, keptOriginals) {
  const referenced = new Set(groups.map((group) => group.pathname));
  const orphans = [];
  let pendingOriginals = 0;
  for (const blob of stored) {
    if (referenced.has(blob.pathname)) continue;
    if (keptOriginals.has(blob.pathname)) {
      pendingOriginals += 1;
      continue;
    }
    orphans.push({ pathname: blob.pathname, size: blob.size, access: classifyStored(blob.url).access ?? "unknown" });
  }
  return { orphans, pendingOriginals };
}

/**
 * Whether a reference may be changed from `from` to `to`:
 *   move    it still holds `from`
 *   done    it already holds `to`, or its row is gone
 *   refuse  it holds something else — somebody changed it, so it is left alone
 */
function decision(current, from, to) {
  if (current === "row_gone" || current === to) return "done";
  return current === from ? "move" : "refuse";
}

/** Says which step failed when a store call fails. */
async function step(what, call) {
  try {
    return await call();
  } catch (error) {
    throw new Error(`${what} — ${error?.message ?? error}`);
  }
}

async function migrateEntry({ client, store, token, entry }) {
  delete entry.error;
  delete entry.appRead;
  const source = await step("looking up the original failed", () => store.head(entry.sourcePathname));
  if (!source) {
    entry.status = "missing";
    entry.error = "the original is not in the store";
    return;
  }
  entry.size = Number(source.size);
  entry.contentType = source.contentType;

  let target = await step("looking up the copy failed", () => store.head(entry.targetPathname));
  if (!target) {
    await step("copying failed", () => store.copy(entry.sourcePathname, entry.targetPathname, source.contentType));
    target = await step("looking up the copy failed", () => store.head(entry.targetPathname));
    if (!target) throw new Error("the copy was not found in the store after copying");
  }
  if (classifyStored(target.url).kind !== "blob_private") throw new Error("the copy is not a private object");
  if (Number(target.size) !== entry.size) {
    throw new Error(`the copy differs from the original: it has ${sizeText(Number(target.size))}, the original ${sizeText(entry.size)}`);
  }
  if (source.contentType && target.contentType && String(source.contentType).toLowerCase() !== String(target.contentType).toLowerCase()) {
    throw new Error(`the copy differs from the original: it is "${target.contentType}", the original "${source.contentType}"`);
  }
  const original = await step("reading the original failed", () => store.digest(entry.sourcePathname, "public"));
  const copy = await step("reading the copy failed", () => store.digest(entry.targetPathname, "private"));
  if (original.sha256 !== copy.sha256) {
    throw new Error(
      "the copy differs from the original in its content — if it is the leftover of an interrupted run, delete that copy and resume",
    );
  }
  entry.sha256 = original.sha256;
  entry.sourceUrl = source.url;
  entry.targetUrl = target.url;
  entry.verifiedAt = now();

  // Every row of this blob moves in one transaction, and each only from the
  // value the inventory saw: a row somebody changed meanwhile stops the blob.
  await client.query("BEGIN");
  try {
    for (const ref of entry.references) {
      const current = await referenceValue(client, ref);
      if (decision(current, ref.previousValue, entry.targetUrl) === "refuse") {
        throw new Error(`${ref.key} no longer holds the original address; nothing was changed for this blob`);
      }
      if (current === ref.previousValue && (await setReference(client, ref, entry.targetUrl, ref.previousValue)) !== 1) {
        throw new Error(`${ref.key} was not changed`);
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
  entry.status = "applied";
  entry.appliedAt = now();

  // Read back: with the token, and over the signed address the application uses.
  try {
    const again = await store.digest(entry.targetPathname, "private");
    if (again.sha256 !== entry.sha256) throw new Error("the copy's content changed during the migration");
    await assertApplicationCanRead(entry.targetPathname, token, entry.size);
    entry.appRead = "ok";
  } catch (error) {
    entry.appRead = redact(String(error?.message ?? error));
  }
}

/**
 * Reads the first byte the way the staff application reads a private blob:
 * a delegation is issued, an address is signed for this one pathname, and the
 * address is fetched with a range request.
 */
async function assertApplicationCanRead(pathname, token, size) {
  const { issueSignedToken, presignUrl } = await import("@vercel/blob");
  const validUntil = Date.now() + 10 * 60 * 1000;
  const delegation = await issueSignedToken({ pathname, operations: ["get"], validUntil, token });
  const { presignedUrl } = await presignUrl(delegation, { operation: "get", pathname, validUntil, access: "private" });
  const response = await fetch(presignedUrl, {
    headers: size > 0 ? { Range: "bytes=0-0" } : {},
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });
  await response.body?.cancel().catch(() => undefined);
  if (response.status !== (size > 0 ? 206 : 200)) throw new Error(`its signed address answered ${response.status}`);
}

/* ------------------------------------------------------------------ */
/* Delete the originals                                                 */
/* ------------------------------------------------------------------ */

async function deleteOriginals({ client, store, file, approved }) {
  if (!approved) {
    throw new Error(
      "--delete-originals also needs --confirm-delete-originals. Run it only after verify-blob-private.mjs passed and the private copies were confirmed; deleting the originals cannot be undone.",
    );
  }
  const manifest = readManifest(file);
  const references = await inventory(client);
  const stillPublic = new Set(references.filter((ref) => ref.kind === "blob_public").map((ref) => ref.pathname));
  const kept = { stillReferenced: [], copyMissing: [], copyDiffers: [] };
  let deleted = 0;
  let alreadyGone = 0;
  console.log(`\nDeleting the public originals of ${file}:`);
  for (const entry of manifest.entries) {
    if (entry.status !== "applied") continue;
    // A row still points at the original: it is in use, whatever the manifest says.
    if (stillPublic.has(entry.sourcePathname)) {
      kept.stillReferenced.push(entry.sourcePathname);
      continue;
    }
    const target = await store.head(entry.targetPathname);
    if (!target) {
      kept.copyMissing.push(entry.sourcePathname);
      continue;
    }
    const copy = await store.digest(entry.targetPathname, "private");
    if (!entry.sha256 || copy.sha256 !== entry.sha256 || Number(target.size) !== copy.size) {
      kept.copyDiffers.push(entry.sourcePathname);
      continue;
    }
    if (await store.head(entry.sourcePathname)) {
      await store.del(entry.sourcePathname);
      deleted += 1;
      console.log(`  deleted ${entry.sourcePathname}`);
    } else {
      alreadyGone += 1;
    }
    entry.originalDeletedAt = now();
    writeJsonAtomic(file, manifest);
  }
  const problems = kept.stillReferenced.length + kept.copyMissing.length + kept.copyDiffers.length;
  const untouched = manifest.entries.filter((entry) => entry.status !== "applied").length;
  console.log(
    `\n${deleted} original(s) deleted${alreadyGone ? `, ${alreadyGone} already gone` : ""}; ${untouched} not migrated and therefore not touched.`,
  );
  for (const [why, pathnames] of Object.entries(kept)) {
    for (const pathname of pathnames) console.log(`  kept ${pathname} — ${why.replace(/([A-Z])/g, " $1").toLowerCase()}`);
  }
  if (deleted + alreadyGone > 0) console.log("Rollback is no longer possible for this manifest: originals were deleted.");
  return problems ? 1 : 0;
}

/* ------------------------------------------------------------------ */
/* Rollback                                                             */
/* ------------------------------------------------------------------ */

async function rollback({ client, store, file }) {
  const manifest = readManifest(file);
  const deleted = manifest.entries.filter((entry) => entry.originalDeletedAt).length;
  if (deleted) {
    throw new Error(
      `Rollback refused: ${deleted} original(s) of this manifest were deleted, so their private copies are the only valid copies.`,
    );
  }
  let restored = 0;
  const findings = [];
  console.log(`\nRolling back ${file}:`);
  for (const entry of manifest.entries) {
    if (entry.status !== "applied") continue;
    if (!(await store.head(entry.sourcePathname))) {
      findings.push(`${entry.sourcePathname}: its original is no longer in the store, so its rows were left on the private copy`);
      continue;
    }
    await client.query("BEGIN");
    try {
      for (const ref of entry.references) {
        const current = await referenceValue(client, ref);
        if (decision(current, entry.targetUrl, ref.previousValue) === "refuse") {
          throw new Error(`${ref.key} no longer holds the private copy's address; nothing was restored for this blob`);
        }
        if (current === entry.targetUrl && (await setReference(client, ref, ref.previousValue, entry.targetUrl)) !== 1) {
          throw new Error(`${ref.key} was not restored`);
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      findings.push(redact(String(error?.message ?? error)));
      continue;
    }
    entry.status = "rolled_back";
    entry.rolledBackAt = now();
    restored += 1;
    writeJsonAtomic(file, manifest);
  }
  console.log(`\n${restored} blob(s) point at their public originals again. Their private copies remain in the store, referenced by no row.`);
  for (const finding of findings) console.log(`  ${finding}`);
  console.log(`Manifest: ${file}.`);
  return findings.length ? 1 : 0;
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
