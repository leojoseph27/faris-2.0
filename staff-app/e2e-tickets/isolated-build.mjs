/**
 * Production build of one app into its own isolated build directory
 * (.next-tickets-build — not the .next-tickets of the test servers, so a
 * build and a test run never write into the same folder): proof that the app
 * builds, without touching the app's own .next directory and without leaving
 * tsconfig.json and next-env.d.ts pointing at the isolated one
 * (see shared-config-guard.mjs).
 *
 *   node e2e-tickets/isolated-build.mjs staff
 *   node e2e-tickets/isolated-build.mjs admin
 *
 * For the staff app the database of staff-app/.env.local is replaced by the
 * scratch database for the build (same schema, test data only), so nothing a
 * page does while it is built can reach the main local database. The
 * connection string is derived in memory and never printed.
 *
 * admin-app is built with `next build` directly, not `npm run build`: its
 * prebuild step copies a file into public/, which is not this check's to do.
 */

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { restoreSharedConfig, snapshotSharedConfig } from "./shared-config-guard.mjs";

const STAFF_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP_DIRS = { staff: STAFF_DIR, admin: path.resolve(STAFF_DIR, "..", "admin-app") };
const SCRATCH_DB = "thirdeye_e2e_tickets";

/** The named variable of a dotenv file, without its quotes. Never printed. */
function dotenvValue(file, name) {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  const match = new RegExp(`^\\s*${name}\\s*=\\s*(.*)$`, "m").exec(text);
  if (!match) return undefined;
  return match[1].trim().replace(/^(['"])(.*)\1$/, "$2");
}

const which = process.argv[2];
if (which !== "staff" && which !== "admin") {
  console.error("usage: node e2e-tickets/isolated-build.mjs staff|admin");
  process.exitCode = 2;
} else {
  const appDir = APP_DIRS[which];
  const env = { ...process.env, NEXT_DIST_DIR: ".next-tickets-build", NEXT_TELEMETRY_DISABLED: "1" };
  const configured = which === "staff" ? (process.env.TICKETS_DATABASE_URL ?? dotenvValue(path.join(STAFF_DIR, ".env.local"), "DATABASE_URL")) : undefined;
  if (which === "staff" && !configured) {
    console.error("DATABASE_URL is not set in staff-app/.env.local");
    process.exitCode = 2;
  } else {
    if (configured) {
      const url = new URL(configured);
      url.pathname = `/${SCRATCH_DB}`;
      env.DATABASE_URL = url.toString();
    }

    const nextBin = createRequire(path.join(appDir, "package.json")).resolve("next/dist/bin/next");
    snapshotSharedConfig([appDir]);
    console.log(`[isolated-build] ${which}: next build into ${env.NEXT_DIST_DIR}`);
    const child = spawn(process.execPath, [nextBin, "build"], { cwd: appDir, env, stdio: "inherit" });
    child.on("error", (error) => {
      restoreSharedConfig();
      console.error("[isolated-build] could not start the build:", error.message);
      process.exitCode = 1;
    });
    child.on("exit", (code) => {
      restoreSharedConfig();
      console.log(`[isolated-build] ${which}: next build exited with code ${code ?? "unknown"}`);
      process.exitCode = code ?? 1;
    });
  }
}
