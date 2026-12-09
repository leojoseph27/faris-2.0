import { defineConfig } from "@playwright/test";
import path from "node:path";
import {
  ADMIN_DIST_DIR,
  ADMIN_PORT,
  ADMIN_URL,
  BROWSER_TZ,
  FACE_STANDIN_PORT,
  FACE_STANDIN_URL,
  STAFF_DIR,
  STAFF_DIST_DIR,
  STAFF_PORT,
  STAFF_URL,
  TEST_AUTH_SECRET,
  adminServerEnv,
  staffServerEnv,
} from "./e2e-tickets/env";
import { snapshotSharedConfig } from "./e2e-tickets/shared-config-guard.mjs";

/**
 * Isolated test suite of the task-ticketing work (Phase A).
 *
 * Nothing here is shared with the regular suite: its own specs directory
 * (e2e-tickets), scratch database (thirdeye_e2e_tickets), staff server on
 * :3302, Admin server on :3221, build directories (.next-tickets) and a
 * local stand-in for the face service. The servers start with a per-run
 * session secret, with every external API key forced empty and with a guard
 * that refuses the one external service that needs no key (the geocoder).
 *
 *   npx playwright test --config playwright.tickets.config.ts
 *   TICKETS_NO_ADMIN=1 npx playwright test --config playwright.tickets.config.ts   # API specs only
 *
 * The server runs on America/Los_Angeles and the browser on America/New_York
 * (neither is Kuwait) so every date and time that is not derived from
 * Asia/Kuwait on the server shows up as a failure.
 *
 * The dev servers rewrite tsconfig.json and next-env.d.ts of both apps when
 * they start; they are kept as they were (e2e-tickets/shared-config-guard.mjs)
 * and put back by the teardown after the run.
 */

// Workers inherit the runner's environment: the per-run secret lets tests
// forge cookies for the expiry checks.
process.env.TICKETS_TEST_AUTH_SECRET = TEST_AUTH_SECRET;

const withAdmin = process.env.TICKETS_NO_ADMIN !== "1";

// Before any server starts.
snapshotSharedConfig(withAdmin ? [STAFF_DIR, path.resolve(STAFF_DIR, "..", "admin-app")] : [STAFF_DIR]);

export default defineConfig({
  testDir: "./e2e-tickets",
  testMatch: /.*\.spec\.ts$/,
  // Artifacts outside the app: inside it, every write makes `next dev` reload.
  outputDir: "../e2e-tickets-test-results",
  globalSetup: "./e2e-tickets/global-setup.ts",
  globalTeardown: "./e2e-tickets/global-teardown.ts",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: STAFF_URL,
    viewport: { width: 1440, height: 900 },
    timezoneId: BROWSER_TZ,
    locale: "en-US",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: "node e2e-tickets/face-standin.mjs",
      url: `${FACE_STANDIN_URL}/health`,
      timeout: 30_000,
      reuseExistingServer: false,
      env: { PORT: String(FACE_STANDIN_PORT) },
    },
    {
      command: `npx next dev -p ${STAFF_PORT}`,
      url: `${STAFF_URL}/api/health`,
      timeout: 240_000,
      reuseExistingServer: false,
      env: staffServerEnv(),
    },
    ...(withAdmin
      ? [
          {
            command: `npx next dev -p ${ADMIN_PORT}`,
            cwd: "../admin-app",
            url: `${ADMIN_URL}/admin/login`,
            timeout: 240_000,
            reuseExistingServer: false,
            env: adminServerEnv(),
          },
        ]
      : []),
  ],
});
