import { defineConfig } from "@playwright/test";
import { randomBytes } from "node:crypto";
import path from "node:path";
import base from "./playwright.tickets.config";
import {
  ADMIN_PORT,
  ADMIN_URL,
  FACE_STANDIN_PORT,
  FACE_STANDIN_URL,
  STAFF_DIR,
  STAFF_PORT,
  STAFF_URL,
  adminServerEnv,
  staffServerEnv,
} from "./e2e-tickets/env";

/**
 * The media pipeline in Vercel Blob mode, against a LOCAL Blob stand-in
 * (e2e-tickets/blob-standin.mjs) — never the real Blob service. The staff
 * server gets a per-run fake read-write token and sends every Blob request
 * to the stand-in (e2e-tickets/blob-redirect.mjs), so private storage,
 * client-token direct uploads, presigned reads and range windows all run
 * through the real @vercel/blob client.
 *
 *   TICKETS_DATABASE_URL=… npx playwright test --config playwright.media-blob.config.ts
 *
 * Shares the tickets suite's ports and build directories: never run it at
 * the same time as playwright.tickets.config.ts.
 */

const STANDIN_PORT = 59997;
const STANDIN_URL = `http://127.0.0.1:${STANDIN_PORT}`;
const token = process.env.MEDIA_BLOB_TEST_TOKEN ?? `vercel_blob_rw_e2emedia_${randomBytes(16).toString("hex")}`;
process.env.MEDIA_BLOB_TEST_TOKEN = token;

// The test workers talk to the same stand-in (client-token uploads).
process.env.TICKETS_BLOB_STANDIN_URL = STANDIN_URL;
process.env.VERCEL_BLOB_API_URL = STANDIN_URL;

const redirect = path.join(STAFF_DIR, "e2e-tickets", "blob-redirect.mjs").replace(/\\/g, "/");
const staffEnv = staffServerEnv();

export default defineConfig({
  ...base,
  testMatch: /media-(pipeline|source)\.spec\.ts$/,
  outputDir: "../e2e-media-blob-test-results",
  webServer: [
    {
      command: "node e2e-tickets/blob-standin.mjs",
      url: `${STANDIN_URL}/_test/state`,
      timeout: 30_000,
      reuseExistingServer: false,
      env: { BLOB_STANDIN_MAIN: "1", BLOB_STANDIN_PORT: String(STANDIN_PORT), BLOB_STANDIN_TOKEN: token },
    },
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
      env: {
        ...staffEnv,
        NODE_OPTIONS: `${staffEnv.NODE_OPTIONS} --import=file:///${redirect.replace(/^\//, "")}`,
        BLOB_READ_WRITE_TOKEN: token,
        TICKETS_BLOB_STANDIN_URL: STANDIN_URL,
        VERCEL_BLOB_API_URL: STANDIN_URL,
      },
    },
    {
      command: `npx next dev -p ${ADMIN_PORT}`,
      cwd: "../admin-app",
      url: `${ADMIN_URL}/admin/login`,
      timeout: 240_000,
      reuseExistingServer: false,
      env: adminServerEnv(),
    },
  ],
});
