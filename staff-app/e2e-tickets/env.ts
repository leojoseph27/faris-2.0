import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";

/**
 * Environment of the isolated task-ticketing test stack (Phase A).
 *
 * Everything here targets the scratch database and the separate ports; no
 * value of staff-app/.env.local is ever printed. The connection string is
 * only read to reuse its host and credentials for the scratch database.
 */

export const STAFF_PORT = 3302;
export const ADMIN_PORT = 3221;
export const FACE_STANDIN_PORT = 59998;

export const STAFF_URL = `http://localhost:${STAFF_PORT}`;
export const ADMIN_URL = `http://localhost:${ADMIN_PORT}`;
export const FACE_STANDIN_URL = `http://localhost:${FACE_STANDIN_PORT}`;

export const SCRATCH_DB = "thirdeye_e2e_tickets";
/** Own build directories so a running `next dev` is never disturbed. */
export const STAFF_DIST_DIR = ".next-tickets";
export const ADMIN_DIST_DIR = ".next-tickets";

/** The staff app's directory (the tests are started from it). */
export const STAFF_DIR = path.resolve(process.cwd());

function dotenvValues(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const text = readFileSync(file, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (!m) continue;
      let value = m[2];
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      out[m[1]] = value;
    }
  } catch {
    /* no file */
  }
  return out;
}

/** The connection string staff-app/.env.local names. Never printed. */
function configuredDatabaseUrl(): string {
  const local = dotenvValues(path.join(STAFF_DIR, ".env.local"));
  const raw = process.env.TICKETS_DATABASE_URL ?? local.DATABASE_URL;
  if (!raw) {
    throw new Error("DATABASE_URL is not set in staff-app/.env.local; cannot reach the test databases.");
  }
  return raw;
}

/** That connection string with another database. Never printed. */
export function databaseUrlFor(name: string): string {
  const url = new URL(configuredDatabaseUrl());
  url.pathname = `/${name}`;
  return url.toString();
}

/** Connection string of the scratch database, derived from staff-app/.env.local. */
export function scratchDatabaseUrl(): string {
  return databaseUrlFor(SCRATCH_DB);
}

/** The name of the database staff-app/.env.local names — the name only, never its credentials. */
export function mainDatabaseName(): string {
  return new URL(configuredDatabaseUrl()).pathname.replace(/^\/+/, "");
}

/** Whether that database runs on this machine (tests that create copies insist on it). */
export function isLocalServer(): boolean {
  return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(configuredDatabaseUrl()).hostname);
}

/**
 * Session secret of the isolated stack only: random per run, handed to both
 * servers and inherited by the test workers. Never the real AUTH_SECRET.
 */
export const TEST_AUTH_SECRET =
  process.env.TICKETS_TEST_AUTH_SECRET ?? randomBytes(32).toString("hex");

/** The server's timezone for the A2 checks: not Kuwait, not the browser's. */
export const SERVER_TZ = "America/Los_Angeles";
/** The browser's timezone for the A2 checks. */
export const BROWSER_TZ = "America/New_York";

export interface ServerEnv {
  [key: string]: string;
}

/**
 * Loads the network guard (e2e-tickets/network-guard.cjs) into a server and
 * every process it starts. The path is quoted because the repository's path
 * contains spaces.
 */
function nodeOptions(): string {
  const guard = path.join(STAFF_DIR, "e2e-tickets", "network-guard.cjs").replace(/\\/g, "/");
  return `--require="${guard}"`;
}

/** What both isolated servers get: the guard, and no telemetry. */
function isolatedServer(): ServerEnv {
  return { NODE_OPTIONS: nodeOptions(), NEXT_TELEMETRY_DISABLED: "1" };
}

/**
 * Environment for the isolated staff server. Every variable of .env.local
 * that could point elsewhere (database, secret, face service) or reach a
 * paid external service (transcription, AI) is overridden — API keys are
 * forced empty so no test can trigger a real external call, and the one
 * service that needs no key (the geocoder) is refused by the network guard.
 */
export function staffServerEnv(): ServerEnv {
  return {
    ...isolatedServer(),
    DATABASE_URL: scratchDatabaseUrl(),
    AUTH_SECRET: TEST_AUTH_SECRET,
    FACE_SERVICE_URL: FACE_STANDIN_URL,
    NEXT_DIST_DIR: STAFF_DIST_DIR,
    TZ: SERVER_TZ,
    NEXT_PUBLIC_APP_URL: STAFF_URL,
    BLOB_READ_WRITE_TOKEN: "",
    GEMINI_API_KEY: "",
    GEMINI_API_VERSION: "",
    GEMINI_MODEL: "",
    GEMINI_TRANSCRIPTION_MODEL: "",
    CLOUDFLARE_ACCOUNT_ID: "",
    CLOUDFLARE_API_TOKEN: "",
    CLOUDFLARE_STT_MODEL: "",
    CRON_SECRET: "",
    ADMIN_EMAIL: "",
    ADMIN_PASSWORD: "",
  };
}

/** Environment for the isolated Admin server. */
export function adminServerEnv(): ServerEnv {
  return {
    ...isolatedServer(),
    DATABASE_URL: scratchDatabaseUrl(),
    AUTH_SECRET: TEST_AUTH_SECRET,
    STAFF_API_ORIGIN: STAFF_URL,
    NEXT_DIST_DIR: ADMIN_DIST_DIR,
  };
}

/** Test-only accounts of the scratch database (never real credentials). */
export const ACCOUNTS = {
  superadmin: { email: "tickets-super@example.test", password: "Tickets-test-password-1" },
  adminA: { email: "tickets-admin-a@example.test", password: "Tickets-test-password-1" },
  adminB: { email: "tickets-admin-b@example.test", password: "Tickets-test-password-1" },
};

export const DEPARTMENTS = { A: "Tickets Department A", B: "Tickets Department B" };

export const STAFF = {
  a1: "Tickets Staff A1",
  a2: "Tickets Staff A2",
  b1: "Tickets Staff B1",
};

/** Kuwait City, as in the existing suite. */
export const LOCATION = { lat: 29.3759, lng: 47.9774 };
