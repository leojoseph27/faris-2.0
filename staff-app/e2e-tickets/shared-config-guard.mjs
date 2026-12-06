/**
 * Guard for two shared files of each app: tsconfig.json and next-env.d.ts.
 * Nothing here is part of either application.
 *
 * A Next server that starts with another build directory rewrites both: it
 * adds the build directory's types folder to "include" of tsconfig.json and
 * points next-env.d.ts at its routes.d.ts. The isolated stack uses
 * .next-tickets (test servers) and .next-tickets-build (production builds),
 * so every run and every isolated build would otherwise leave both apps
 * pointing at a folder that belongs to the tests.
 *
 *   snapshotSharedConfig(appDirs)  before the first server starts
 *   restoreSharedConfig()          after the last one stopped
 *
 * The copies are kept outside the apps, in the temp folder, with a manifest:
 * a run that never reaches its end (interrupted, crashed) is put back by the
 * next one. A file is only ever restored when it is exactly "as it was, plus
 * what Next adds for .next-tickets" — a file someone edited meanwhile is
 * left alone and reported.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** The build directories of the isolated stack: the test servers' and the isolated production build's (never the same one). */
const BUILD_DIRS = [".next-tickets", ".next-tickets-build"];
const FILES = ["next-env.d.ts", "tsconfig.json"];
/** Not inside the apps, and not inside the test output, which is emptied at every run. */
const STATE_DIR = path.join(os.tmpdir(), "faris-tickets-shared-config");
const MANIFEST = path.join(STATE_DIR, "manifest.json");

const ours = (entry) => BUILD_DIRS.some((dir) => entry.startsWith(`${dir}/`));
const same = (a, b) => Buffer.compare(a, b) === 0;
const lines = (text) => text.replace(/\r\n/g, "\n");

/** tsconfig.json with the isolated types folder and the formatting ignored. */
function withoutBuildDir(text) {
  /** @type {{ include?: string[] }} */
  const config = JSON.parse(text);
  const { include = [], ...rest } = config;
  return JSON.stringify({ ...rest, include: include.filter((entry) => !ours(entry)).sort() });
}

/** Whether `now` is `before` plus what Next adds for a build directory of the isolated stack — and nothing else. */
function rewrittenByNext(now, before, file) {
  const text = lines(now.toString("utf8"));
  if (!BUILD_DIRS.some((dir) => text.includes(dir))) return false;
  if (path.basename(file) === "tsconfig.json") {
    try {
      return withoutBuildDir(text) === withoutBuildDir(lines(before.toString("utf8")));
    } catch {
      return false;
    }
  }
  const reference = /^\/\/\/ <reference path="[^"]*" \/>$/m;
  const added = /^\/\/\/ <reference path="\.\/(\.next-tickets(?:-build)?)\/types\/routes\.d\.ts" \/>$/m.exec(text);
  if (!added) return false;
  const expected = lines(before.toString("utf8")).replace(reference, added[0]);
  return text === expected;
}

/** Puts back what the servers of a snapshot changed. */
export function restoreSharedConfig() {
  if (!existsSync(MANIFEST)) return;
  /** @type {Array<{ file: string, backup: string }>} */
  const entries = JSON.parse(readFileSync(MANIFEST, "utf8"));
  for (const { file, backup } of entries) {
    if (!existsSync(file) || !existsSync(backup)) continue;
    const before = readFileSync(backup);
    const now = readFileSync(file);
    if (same(before, now)) continue;
    if (rewrittenByNext(now, before, file)) {
      writeFileSync(file, before);
      console.log(`[shared-config] put back ${file}`);
    } else {
      console.warn(`[shared-config] ${file} was changed by something else during the run and is left as it is`);
    }
  }
  rmSync(STATE_DIR, { recursive: true, force: true });
}

/** Keeps the files as they are now. Call before any server or build starts. */
export function snapshotSharedConfig(appDirs) {
  // A run that never reached its end.
  restoreSharedConfig();
  mkdirSync(STATE_DIR, { recursive: true });
  /** @type {Array<{ file: string, backup: string }>} */
  const entries = [];
  for (const dir of appDirs) {
    for (const name of FILES) {
      const file = path.join(dir, name);
      if (!existsSync(file)) continue;
      const backup = path.join(STATE_DIR, `${path.basename(dir)}--${name}`);
      writeFileSync(backup, readFileSync(file));
      entries.push({ file, backup });
    }
  }
  writeFileSync(MANIFEST, JSON.stringify(entries));
  console.log(`[shared-config] keeping ${entries.length} files as they are (pid ${process.pid})`);
}
