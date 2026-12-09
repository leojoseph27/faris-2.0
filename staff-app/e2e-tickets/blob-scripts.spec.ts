import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import type { Client } from "pg";
import { installBlobRedirect } from "./blob-redirect.mjs";
import { startBlobStandin } from "./blob-standin.mjs";
import { SCRATCH_DB, STAFF_DIR, scratchDatabaseUrl } from "./env";
import { exec, openClient, row } from "./db";
import { createVercelBlobMinter, fetchBlobWindow } from "../lib/mediaUrls";

/**
 * The two Blob media scripts, run as real processes against the real
 * @vercel/blob client — and a local stand-in for the Blob service, so no real
 * store is ever contacted:
 *
 *   scripts/migrate-blobs-to-private.mjs
 *   scripts/verify-blob-private.mjs
 *
 * The rows live in the scratch database, under a member and a task this
 * spec creates and removes. Nothing here reads a real token: the child
 * processes get the stand-in's token, the stand-in's API address, and a
 * preload (blob-redirect.mjs) that keeps every Blob address on 127.0.0.1.
 *
 * Part 17 of the requirements: dry run by default; every media column
 * including users.face_images; orphans listed; each copy verified by size,
 * content type and SHA-256 before its rows move, in one transaction, and
 * read back afterwards; resumable; a rollback procedure; the public
 * originals deleted only on an explicit confirmation, never while a row
 * still points at them or their private copy is not verified.
 */

const MIGRATE = "migrate-blobs-to-private.mjs";
const VERIFY = "verify-blob-private.mjs";
const MANIFEST = "manifest.json";
const MEMBER = "Tickets Blob Staff";
const PRELOAD = pathToFileURL(path.join(STAFF_DIR, "e2e-tickets", "blob-redirect.mjs")).href;

type Stored = { path: string; data: Buffer; type: string; url: string; sha256: string };
type Run = { code: number; stdout: string; stderr: string };
type ManifestEntry = {
  sourcePathname: string;
  targetPathname: string;
  status: string;
  error?: string;
  appRead?: string;
  sha256?: string;
  references: { key: string; previousValue: string }[];
  originalDeletedAt?: string;
};

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

let standin: Awaited<ReturnType<typeof startBlobStandin>>;
let workDir = "";
let prefix = "";
let client: Client;

let userId = 0;
let taskId = 0;
let audioLogId = 0;
let ids: Record<string, number> = {};
const files: Record<string, Stored> = {};

async function upload(name: string, data: Buffer, type = "image/jpeg", access: "public" | "private" = "public"): Promise<Stored> {
  const file = { path: `${prefix}/${name}`, data, type, sha256: sha256(data), url: "" };
  file.url = standin.upload(file.path, data, { access, contentType: type });
  files[name.replace(/\.[a-z0-9]+$/, "")] = file;
  return file;
}

const publicUrl = (file: Stored) => `https://${standin.storeId}.public.blob.vercel-storage.com/${file.path}`;
const privateUrl = (file: Stored) => `https://${standin.storeId}.private.blob.vercel-storage.com/private/${file.path}`;

async function addAttachment(filePath: string, fileType = "photo"): Promise<number> {
  const inserted = await row<{ id: string }>(
    `INSERT INTO attachments (task_id, file_path, file_type) VALUES ($1, $2, $3) RETURNING id::text AS id`,
    [taskId, filePath, fileType],
  );
  return Number(inserted!.id);
}

const stored = async (table: string, column: string, id: number) =>
  (await row<{ v: string | null }>(`SELECT ${column} AS v FROM ${table} WHERE id = $1`, [id]))!.v;
const faceImages = async () =>
  (await row<{ face_images: unknown }>(`SELECT face_images FROM users WHERE id = $1`, [userId]))!.face_images;

async function readManifest(): Promise<{ entries: ManifestEntry[]; orphans: { pathname: string; access: string }[] }> {
  return JSON.parse(await fs.readFile(path.join(workDir, MANIFEST), "utf8"));
}
const entryOf = async (file: Stored) => (await readManifest()).entries.find((e) => e.sourcePathname === file.path)!;

/** What the stand-in holds: pathnames by access. */
async function storeState() {
  const state = await standin.test("state");
  return {
    counters: state.counters as { copies: number; deletes: number; copiesHeld: number },
    object: (pathname: string) => (state.objects as { pathname: string; access: string; sha256: string }[]).find((o) => o.pathname === pathname),
  };
}

function childEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.VERCEL_ENV; // the production guard is tested with the value set explicitly
  return {
    ...env,
    DATABASE_URL: scratchDatabaseUrl(),
    BLOB_READ_WRITE_TOKEN: standin.token,
    VERCEL_BLOB_API_URL: standin.origin,
    TICKETS_BLOB_STANDIN_URL: standin.origin,
    ...extra,
  };
}

/**
 * Runs a script to the end and returns what it printed. The process is
 * awaited, never blocking: the stand-in lives in this process and has to
 * keep answering while the script runs.
 */
async function startScript(name: string, args: string[], extra: Record<string, string | undefined> = {}): Promise<Run> {
  const child: ChildProcess = spawn(process.execPath, ["--import", PRELOAD, path.join(STAFF_DIR, "scripts", name), ...args], {
    cwd: workDir,
    env: childEnv(extra),
  });
  let stdout = "";
  let stderr = "";
  child.stdout!.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<Run>((resolve) => {
    timer = setTimeout(() => {
      child.kill();
      resolve({ code: -1, stdout, stderr: `${stderr}
[the script did not end within 180 s]` });
    }, 180_000);
  });
  try {
    return await Promise.race([
      new Promise<Run>((resolve) => child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }))),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
const runScript = startScript;

async function until(condition: () => Promise<boolean>, what: string, timeoutMs = 20_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${what} did not happen within ${timeoutMs} ms`);
}

/** The member, the task and the rows of this spec — repeatable, so a fresh worker can run it again. */
async function seed(): Promise<void> {
  await exec(`DELETE FROM users WHERE name = $1`, [MEMBER]);
  const department = await row<{ id: string }>(`SELECT id::text AS id FROM departments ORDER BY id LIMIT 1`);
  const face1 = await upload("face-1.jpg", Buffer.concat([randomBytes(3000), Buffer.from("face-1")]));
  const face2 = await upload("face-2.jpg", Buffer.concat([randomBytes(3000), Buffer.from("face-2")]));
  const profile = await upload("profile.jpg", randomBytes(2200));
  const user = await row<{ id: string }>(
    `INSERT INTO users (name, role, face_images, photo_path, department_id)
     VALUES ($1, 'labor', $2::jsonb, $3, $4) RETURNING id::text AS id`,
    [MEMBER, JSON.stringify([face1.url, "/uploads/face-local.jpg", face2.url]), profile.url, Number(department!.id)],
  );
  userId = Number(user!.id);
  const task = await row<{ id: string }>(
    `INSERT INTO tasks (labor_id, status, start_location, end_location, start_time, end_time, task_number, department_id)
     VALUES ($1, 'completed', '{"lat": 29.3, "lng": 47.9}', '{"lat": 29.3, "lng": 47.9}',
             now() - interval '2 hours', now() - interval '1 hour', $2, $3)
     RETURNING id::text AS id`,
    [userId, `${prefix}-task`, Number(department!.id)],
  );
  taskId = Number(task!.id);

  // What the application uploaded while the store was public.
  const photo = await upload("photo-1.jpg", Buffer.concat([randomBytes(5000), Buffer.from("photo-1")]));
  const video = await upload("video-1.mp4", randomBytes(150_000), "video/mp4");
  const audio = await upload("audio-1.webm", randomBytes(40_000), "audio/webm");
  ids = {};
  ids.photo = await addAttachment(photo.url);
  ids.photoAgain = await addAttachment(photo.url); // one blob, two rows
  ids.video = await addAttachment(video.url, "video");
  ids.local = await addAttachment("/uploads/local-photo.jpg"); // disk: not in the store
  ids.external = await addAttachment("https://example.com/outside.jpg"); // not a Blob address
  ids.alreadyPrivate = await addAttachment((await upload("already-private.jpg", randomBytes(900), "image/jpeg", "private")).url);
  const log = await row<{ id: string }>(
    `INSERT INTO audio_logs (task_id, audio_file_path) VALUES ($1, $2) RETURNING id::text AS id`,
    [taskId, audio.url],
  );
  audioLogId = Number(log!.id);

  // In the store, referenced by no row.
  await upload("orphan-public.jpg", randomBytes(700));
  await upload("orphan-private.webm", randomBytes(800), "audio/webm", "private");
}

test.describe.configure({ mode: "serial" });
test.setTimeout(180_000);

test.beforeAll(async () => {
  standin = await startBlobStandin();
  process.env.VERCEL_BLOB_API_URL = standin.origin; // the client's own API address switch
  installBlobRedirect(standin.origin); // object addresses, for this process's requests
  workDir = await fs.mkdtemp(path.join(tmpdir(), "faris-blob-e2e-"));
  prefix = `tickets-blob-e2e-${randomBytes(3).toString("hex")}`;
  client = await openClient();
  await seed();
});

test.afterAll(async () => {
  await exec(`DELETE FROM users WHERE name = $1`, [MEMBER]).catch(() => 0);
  await client?.end().catch(() => undefined);
  await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  await standin?.close().catch(() => undefined);
});

test("the scripts only ever see the scratch database and a stand-in token", async () => {
  const name = await row<{ name: string }>(`SELECT current_database() AS name`);
  expect(name!.name).toBe(SCRATCH_DB);
  expect(standin.token).toMatch(/^vercel_blob_rw_/);
  // The child environment carries the stand-in's addresses, never a real one.
  const env = childEnv();
  expect(new URL(env.DATABASE_URL!).pathname).toBe(`/${SCRATCH_DB}`);
  expect(env.BLOB_READ_WRITE_TOKEN).toBe(standin.token);
  expect(env.VERCEL_BLOB_API_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
});

test("a dry run is the default: nothing is copied, no row changes, the plan and the orphans are in the manifest", async () => {
  const run = await runScript(MIGRATE, ["--manifest", MANIFEST]);
  expect(run.stderr, run.stdout).toBe("");
  expect(run.code, run.stdout).toBe(0);
  expect(run.stdout).toContain("mode: dry run");
  expect(run.stdout).toContain("Nothing was copied and no row was changed");
  expect(run.stdout).not.toContain(standin.token);

  const state = await storeState();
  expect(state.counters.copies).toBe(0);
  expect(state.object(files["already-private"].path)?.access).toBe("private");

  const manifest = await readManifest();
  expect(manifest.entries).toHaveLength(6);
  expect(manifest.entries.every((e) => e.status === "planned")).toBe(true);
  expect(manifest.entries.map((e) => e.sourcePathname).sort()).toEqual(
    ["photo-1", "video-1", "audio-1", "face-1", "face-2", "profile"].map((n) => files[n].path).sort(),
  );
  // Values that are not public blobs are not planned.
  expect(manifest.entries.map((e) => e.sourcePathname)).not.toContain(files["already-private"].path);
  // Blobs no row references are listed, with their visibility.
  expect(manifest.orphans.map((o) => `${o.pathname} ${o.access}`).sort()).toEqual([
    `${files["orphan-private"].path} private`,
    `${files["orphan-public"].path} public`,
  ]);

  // Every row still holds its public address.
  expect(await stored("attachments", "file_path", ids.photo)).toBe(publicUrl(files["photo-1"]));
  expect(await stored("attachments", "file_path", ids.video)).toBe(publicUrl(files["video-1"]));
  expect(await stored("audio_logs", "audio_file_path", audioLogId)).toBe(publicUrl(files["audio-1"]));
  expect(await faceImages()).toEqual([publicUrl(files["face-1"]), "/uploads/face-local.jpg", publicUrl(files["face-2"])]);
  expect(await stored("users", "photo_path", userId)).toBe(publicUrl(files.profile));
});

test("--apply takes the dry-run manifest over: every row moves to a verified private copy and the originals stay", async () => {
  const run = await runScript(MIGRATE, ["--apply", "--manifest", MANIFEST]);
  expect(run.stderr, run.stdout).toBe("");
  expect(run.code, run.stdout).toBe(0);
  expect(run.stdout).toContain("mode: apply");
  expect(run.stdout).toContain("6 applied, 0 failed, 0 missing");
  expect(run.stdout).toContain("Public originals kept: 6");
  expect(run.stdout).toContain("readable by the application");
  expect(run.stdout).not.toContain(standin.token);

  const state = await storeState();
  expect(state.counters.copies).toBe(6);
  for (const name of ["photo-1", "video-1", "audio-1", "face-1", "face-2", "profile"]) {
    const file = files[name];
    const original = state.object(file.path);
    const copy = state.object(`private/${file.path}`);
    expect(original, name).toMatchObject({ access: "public", sha256: file.sha256 });
    expect(copy, name).toMatchObject({ access: "private", sha256: file.sha256 });
  }

  // The rows point at the private copies: each column, and each element of face_images.
  expect(await stored("attachments", "file_path", ids.photo)).toBe(privateUrl(files["photo-1"]));
  expect(await stored("attachments", "file_path", ids.photoAgain)).toBe(privateUrl(files["photo-1"]));
  expect(await stored("attachments", "file_path", ids.video)).toBe(privateUrl(files["video-1"]));
  expect(await stored("audio_logs", "audio_file_path", audioLogId)).toBe(privateUrl(files["audio-1"]));
  expect(await faceImages()).toEqual([privateUrl(files["face-1"]), "/uploads/face-local.jpg", privateUrl(files["face-2"])]);
  expect(await stored("users", "photo_path", userId)).toBe(privateUrl(files.profile));

  // Values that are not public blobs are left exactly as they were.
  expect(await stored("attachments", "file_path", ids.local)).toBe("/uploads/local-photo.jpg");
  expect(await stored("attachments", "file_path", ids.external)).toBe("https://example.com/outside.jpg");
  expect(await stored("attachments", "file_path", ids.alreadyPrivate)).toBe(files["already-private"].url);

  const manifest = await readManifest();
  expect(manifest.entries.every((e) => e.status === "applied" && e.appRead === "ok")).toBe(true);
  for (const entry of manifest.entries) {
    const file = Object.values(files).find((f) => f.path === entry.sourcePathname)!;
    expect(entry.sha256).toBe(file.sha256);
    expect(entry.references.every((r) => r.previousValue === publicUrl(file))).toBe(true);
  }
  // The manifest records every previous value, which is what a rollback needs.
  expect(manifest.entries.find((e) => e.sourcePathname === files["photo-1"].path)!.references).toHaveLength(2);
});

test("running the migration again changes nothing, and a manifest of a real run is only continued with --resume", async () => {
  const before = (await storeState()).counters.copies;
  const again = await runScript(MIGRATE, ["--resume", MANIFEST]);
  expect(again.stderr, again.stdout).toBe("");
  expect(again.code, again.stdout).toBe(0);
  expect(again.stdout).toContain("Migrating 0 blob(s)");
  expect((await storeState()).counters.copies).toBe(before);

  const overwrite = await runScript(MIGRATE, ["--manifest", MANIFEST]);
  expect(overwrite.code, overwrite.stdout).toBe(2);
  expect(overwrite.stderr).toContain("already changed rows");
  expect((await storeState()).counters.copies).toBe(before);
});

test("--resume migrates what was uploaded since; a refused copy, a copy that differs and a missing original leave their rows alone", async () => {
  // Rows in this order: the migration walks them by id.
  const refused = await upload("refused-1.jpg", randomBytes(1100));
  ids.refused = await addAttachment(refused.url);
  const added = await upload("new-1.jpg", randomBytes(1300));
  ids.new = await addAttachment(added.url);
  const bad = await upload("bad-1.jpg", randomBytes(1500));
  ids.bad = await addAttachment(bad.url);
  // The leftover of an interrupted run: a private copy whose content is not the original's.
  const badCopy = "private/" + bad.path;
  standin.upload(badCopy, Buffer.from("not the original"), { access: "private", contentType: "image/jpeg" });
  // A row whose original is not in the store any more.
  ids.gone = await addAttachment(`https://${standin.storeId}.public.blob.vercel-storage.com/${prefix}/gone-1.jpg`);
  await standin.test("fail-copy", { times: 1 });

  const run = await runScript(MIGRATE, ["--resume", MANIFEST]);
  expect(run.stderr, run.stdout).toBe("");
  expect(run.code, run.stdout).toBe(1);
  expect(run.stdout).toContain("1 applied, 2 failed, 1 missing");
  expect(run.stdout).not.toContain(standin.token);

  expect(await stored("attachments", "file_path", ids.new)).toBe(privateUrl(added));
  expect(await stored("attachments", "file_path", ids.refused)).toBe(publicUrl(refused));
  expect(await stored("attachments", "file_path", ids.bad)).toBe(publicUrl(bad));
  expect(await stored("attachments", "file_path", ids.gone)).toContain("/gone-1.jpg");

  const state = await storeState();
  expect(state.object(`private/${refused.path}`)).toBeUndefined(); // nothing half-made
  expect(state.object(badCopy)).toMatchObject({ access: "private", sha256: sha256(Buffer.from("not the original")) }); // never overwritten

  expect((await entryOf(refused)).status).toBe("failed");
  expect((await entryOf(refused)).error).toMatch(/copy/i);
  expect((await entryOf(bad)).error).toContain("differs");
  expect((await entryOf(added)).status).toBe("applied");
  const gone = (await readManifest()).entries.find((e) => e.sourcePathname === `${prefix}/gone-1.jpg`)!;
  expect(gone.status).toBe("missing");
});

test("--limit stops after that many migrated blobs; --resume continues where it stopped", async () => {
  const lim1 = await upload("lim-1.jpg", randomBytes(1700));
  ids.lim1 = await addAttachment(lim1.url);
  const lim2 = await upload("lim-2.jpg", randomBytes(1900));
  ids.lim2 = await addAttachment(lim2.url);

  const first = await runScript(MIGRATE, ["--resume", MANIFEST, "--limit", "1"]);
  expect(first.stderr, first.stdout).toBe("");
  expect(first.code, first.stdout).toBe(0); // the exit code is this run's: the blobs not reached are reported when resumed
  expect(first.stdout).toContain("stopped at --limit 1");
  // The copy refused before succeeds now and is the one blob of this run.
  expect(await stored("attachments", "file_path", ids.refused)).toBe(privateUrl(files["refused-1"]));
  expect(await stored("attachments", "file_path", ids.lim1)).toBe(publicUrl(lim1));
  expect(await stored("attachments", "file_path", ids.lim2)).toBe(publicUrl(lim2));

  const rest = await runScript(MIGRATE, ["--resume", MANIFEST]);
  expect(rest.stderr, rest.stdout).toBe("");
  expect(rest.stdout).toContain("2 applied, 1 failed, 1 missing");
  expect(await stored("attachments", "file_path", ids.lim1)).toBe(privateUrl(lim1));
  expect(await stored("attachments", "file_path", ids.lim2)).toBe(privateUrl(lim2));
});

test("a row changed while the migration ran is left alone; the other rows still move", async () => {
  const held1 = await upload("held-1.jpg", randomBytes(2100));
  ids.held1 = await addAttachment(held1.url);
  const held2 = await upload("held-2.jpg", randomBytes(2300));
  ids.held2 = await addAttachment(held2.url);
  const elsewhere = await upload("held-2b.jpg", randomBytes(2500));

  // The first copy waits; meanwhile somebody saves a different file for the second row.
  await standin.test("hold-copy", { times: 1 });
  const running = startScript(MIGRATE, ["--resume", MANIFEST]);
  await until(async () => (await storeState()).counters.copiesHeld === 1, "the held copy");
  await exec(`UPDATE attachments SET file_path = $1 WHERE id = $2`, [publicUrl(elsewhere), ids.held2]);
  await standin.test("release");
  const run = await running;

  expect(run.stderr, run.stdout).toBe("");
  expect(run.code, run.stdout).toBe(1);
  expect(run.stdout).toContain("1 applied, 2 failed, 1 missing"); // bad-1 is reported again, held-2 is the new failure
  expect(await stored("attachments", "file_path", ids.held1)).toBe(privateUrl(held1));
  expect(await stored("attachments", "file_path", ids.held2)).toBe(publicUrl(elsewhere)); // untouched
  const entry = await entryOf(held2);
  expect(entry.status).toBe("failed");
  expect(entry.error).toContain("no longer holds the original address");
});

test("verify-blob-private names what is still public and what is missing, and passes once the migration is complete", async () => {
  // Three rows still hold public addresses (bad, gone, held-2 → held-2b).
  const before = await runScript(VERIFY, ["--manifest", MANIFEST]);
  expect(before.stderr, before.stdout).toBe("");
  expect(before.code, before.stdout).toBe(1);
  expect(before.stdout).toContain("public_url × 3");
  expect(before.stdout).not.toContain("missing ×");
  // The seed orphan, and the original of the row that was changed meanwhile.
  expect(before.stdout).toContain("orphan_public × 2");
  // The originals the migration keeps are public by design until they are deleted;
  // with the manifest they are told apart from orphans, without it they are not.
  expect(before.stdout).toContain("11 public original(s) the migration keeps");
  expect(before.stdout).not.toContain(standin.token);
  const withoutManifest = await runScript(VERIFY, []);
  expect(withoutManifest.code, withoutManifest.stdout).toBe(1);
  expect(withoutManifest.stdout).toContain("Without --manifest");

  // Those rows go away, and so does the value that is not a Blob address. What
  // they left behind in the store is public and referenced by nobody; the
  // verifier names it, and it is removed by hand before the run is called clean.
  await exec(`DELETE FROM attachments WHERE id = ANY($1::int[])`, [[ids.bad, ids.gone, ids.held2, ids.external]]);
  await runScript(MIGRATE, ["--resume", MANIFEST]);
  const leftovers = await runScript(VERIFY, ["--manifest", MANIFEST]);
  expect(leftovers.code, leftovers.stdout).toBe(1);
  expect(leftovers.stdout).toContain("orphan_public × 4");
  expect(leftovers.stdout).toContain(files["bad-1"].path);
  for (const leftover of [files["bad-1"], files["held-2"], files["held-2b"], files["orphan-public"]]) {
    await standin.test("remove", { pathname: leftover.path });
  }

  const after = await runScript(VERIFY, ["--manifest", MANIFEST]);
  expect(after.stderr, after.stdout).toBe("");
  expect(after.code, after.stdout).toBe(0);
  expect(after.stdout).toContain("OK: no row points at a public blob");

  // Against the manifest: every private copy still has the content that was verified…
  const hashed = await runScript(VERIFY, ["--manifest", MANIFEST, "--hash"]);
  expect(hashed.stderr, hashed.stdout).toBe("");
  expect(hashed.code, hashed.stdout).toBe(0);
  expect(hashed.stdout).toContain("OK:");

  // …and one whose content changed is named.
  const check = await upload("hashcheck.jpg", randomBytes(2700));
  const id = await addAttachment(check.url);
  await runScript(MIGRATE, ["--resume", MANIFEST]);
  await standin.test("corrupt", { pathname: `private/${check.path}` });
  const changed = await runScript(VERIFY, ["--manifest", MANIFEST, "--hash"]);
  expect(changed.code, changed.stdout).toBe(1);
  expect(changed.stdout).toContain("hash_mismatch × 1");
  await exec(`DELETE FROM attachments WHERE id = $1`, [id]);
});

test("rollback puts every previous value back, and the run can be applied again from the same manifest", async () => {
  const copiesBefore = (await storeState()).counters.copies;
  const run = await runScript(MIGRATE, ["--rollback", MANIFEST]);
  expect(run.stderr, run.stdout).toBe("");
  expect(run.code, run.stdout).toBe(0);
  expect(run.stdout).toContain("point at their public originals again");

  // Rows, and the elements of face_images, hold their previous values again.
  expect(await stored("attachments", "file_path", ids.photo)).toBe(publicUrl(files["photo-1"]));
  expect(await stored("attachments", "file_path", ids.video)).toBe(publicUrl(files["video-1"]));
  expect(await stored("audio_logs", "audio_file_path", audioLogId)).toBe(publicUrl(files["audio-1"]));
  expect(await faceImages()).toEqual([publicUrl(files["face-1"]), "/uploads/face-local.jpg", publicUrl(files["face-2"])]);
  expect(await stored("users", "photo_path", userId)).toBe(publicUrl(files.profile));
  // The originals were never touched, the copies stay behind.
  const state = await storeState();
  expect(state.object(files["photo-1"].path)?.access).toBe("public");
  expect(state.object(`private/${files["photo-1"].path}`)?.access).toBe("private");
  expect((await readManifest()).entries.filter((e) => e.status === "rolled_back").length).toBeGreaterThan(10);
  expect((await runScript(VERIFY, [])).stdout).toContain("public_url × 12");

  // Applied again: the existing copies are verified once more, nothing is copied twice.
  const again = await runScript(MIGRATE, ["--resume", MANIFEST]);
  expect(again.stderr, again.stdout).toBe("");
  expect(again.code, again.stdout).toBe(0);
  expect(again.stdout).toContain("11 applied, 0 failed, 0 missing");
  expect((await storeState()).counters.copies).toBe(copiesBefore);
  expect(await stored("attachments", "file_path", ids.photoAgain)).toBe(privateUrl(files["photo-1"]));
});

test("the originals are deleted only on confirmation, never while a row points at them or their copy is not verified; then rollback is impossible", async () => {
  const unconfirmed = await runScript(MIGRATE, ["--delete-originals", MANIFEST]);
  expect(unconfirmed.code, unconfirmed.stdout).toBe(2);
  expect(unconfirmed.stderr).toContain("--confirm-delete-originals");
  expect((await storeState()).counters.deletes).toBe(0);

  // One original is in use again; one private copy is gone.
  const inUse = await addAttachment(publicUrl(files["video-1"]), "video");
  await standin.test("remove", { pathname: `private/${files["audio-1"].path}` });

  const run = await runScript(MIGRATE, ["--delete-originals", MANIFEST, "--confirm-delete-originals"]);
  expect(run.stderr, run.stdout).toBe("");
  expect(run.code, run.stdout).toBe(1);
  expect(run.stdout).toContain("9 original(s) deleted");
  expect(run.stdout).toContain(`${files["video-1"].path} — still referenced`);
  expect(run.stdout).toContain(`${files["audio-1"].path} — copy missing`);
  expect(run.stdout).not.toContain(standin.token);

  const state = await storeState();
  // The only valid copy of the recording is still there.
  expect(state.object(files["audio-1"].path)?.access).toBe("public");
  expect(state.object(files["video-1"].path)?.access).toBe("public");
  expect(state.object(files["photo-1"].path)).toBeUndefined();
  expect(state.object(files["face-1"].path)).toBeUndefined();
  expect(state.object(`private/${files["photo-1"].path}`)?.access).toBe("private");
  expect(state.counters.deletes).toBe(9);

  // Every deleted original is recorded, and rollback refuses.
  const manifest = await readManifest();
  expect(manifest.entries.filter((e) => e.originalDeletedAt)).toHaveLength(9);
  const refused = await runScript(MIGRATE, ["--rollback", MANIFEST]);
  expect(refused.code, refused.stdout).toBe(2);
  expect(refused.stderr).toContain("Rollback refused");

  const verify = await runScript(VERIFY, []);
  expect(verify.code, verify.stdout).toBe(1);
  expect(verify.stdout).toContain(`public_url × 1`);
  expect(verify.stdout).toContain(`missing × 1`);
  await exec(`DELETE FROM attachments WHERE id = $1`, [inUse]);
});

test("production needs its own confirmation; a missing token or database is refused", async () => {
  const guard = await runScript(MIGRATE, ["--manifest", "other.json"], { VERCEL_ENV: "production" });
  expect(guard.code, guard.stdout).toBe(0); // a dry run changes nothing and needs no confirmation
  const refused = await runScript(MIGRATE, ["--apply", "--manifest", "other.json"], { VERCEL_ENV: "production" });
  expect(refused.code, refused.stdout).toBe(2);
  expect(refused.stderr).toContain("--confirm-production");
  const confirmed = await runScript(MIGRATE, ["--apply", "--manifest", "other.json", "--confirm-production"], { VERCEL_ENV: "production" });
  expect(confirmed.stderr, confirmed.stdout).toBe("");
  expect(confirmed.stdout).toContain("0 applied, 0 failed, 0 missing"); // everything is private already
  const noToken = await runScript(MIGRATE, ["--manifest", "none.json"], { BLOB_READ_WRITE_TOKEN: "" });
  expect(noToken.code, noToken.stdout).toBe(2);
  expect(noToken.stderr).toContain("BLOB_READ_WRITE_TOKEN is not set");
  const noDatabase = await runScript(VERIFY, [], { DATABASE_URL: "" });
  expect(noDatabase.code, noDatabase.stdout).toBe(2);
  expect(noDatabase.stderr).toContain("DATABASE_URL is not set");
});

test("the addresses the application signs are honoured for exactly one pathname, until they expire", async () => {
  const video = files["video-1"];
  const minter = createVercelBlobMinter(() => Date.now(), standin.token);
  const { url, validUntil } = await minter.urlFor(`private/${video.path}`, 60_000);
  expect(new URL(url).hostname).toBe(`${standin.storeId}.private.blob.vercel-storage.com`);
  expect(validUntil).toBeLessThanOrEqual(Date.now() + 60_000);

  // The window the media route streams comes back byte-exact.
  const window = await fetchBlobWindow(url, 100, 199, video.data.length);
  expect(window.status).toBe(206);
  expect(window.headers.get("content-range")).toBe(`bytes 100-199/${video.data.length}`);
  expect(Buffer.from(await window.arrayBuffer())).toEqual(video.data.subarray(100, 200));

  // Without credentials the address is closed; for another object it is refused.
  const bare = await fetch(url.split("?")[0], { headers: { Range: "bytes=0-0" } });
  expect(bare.status).toBe(401);
  const elsewhere = await fetch(url.replace(`private/${video.path}`, `private/${files["photo-1"].path}`), { headers: { Range: "bytes=0-0" } });
  expect(elsewhere.status).toBe(403);

  // An address is refused once its validity is over.
  const short = await minter.urlFor(`private/${video.path}`, 1500);
  expect(new URL(short.url).searchParams.get("vercel-blob-valid-until")).not.toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 2200));
  const expired = await fetch(short.url, { headers: { Range: "bytes=0-0" } });
  expect(expired.status).toBe(403);
});
