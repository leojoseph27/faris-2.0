import { defineConfig, devices } from "@playwright/test";

/**
 * E2E suite for the BLK Users staff application.
 *
 * - Runs against a DEDICATED local test database (`thirdeye_e2e`) so no
 *   real staff data is touched.
 * - Chromium is launched with fake camera/microphone devices and Kuwait
 *   geolocation, so camera, video, audio and GPS paths are exercised.
 * - The face-recognition service and translation endpoints are mocked at
 *   the network level (see e2e/helpers.ts) — the app's real DB logic,
 *   server actions and state management are NOT mocked.
 */

const E2E_PORT = 3301;
const E2E_DB = "postgresql://postgres:apple123@localhost:5432/thirdeye_e2e";

export default defineConfig({
  testDir: "./e2e",
  // Artifacts (traces, screenshots, .last-run.json) go OUTSIDE the app:
  // inside it, every write makes the `next dev` test server hot-reload and
  // rewrite its manifests mid-request, which fails tests at random.
  outputDir: "../e2e-test-results",
  globalSetup: "./e2e/global-setup.ts",
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false, // single shared test DB — run serially
  retries: 0,
  reporter: [["list"], ["html", { open: "never", outputFolder: "../e2e-report" }]],
  use: {
    baseURL: `http://localhost:${E2E_PORT}`,
    viewport: { width: 390, height: 844 }, // mobile primary
    permissions: ["camera", "microphone", "geolocation"],
    geolocation: { latitude: 29.3759, longitude: 47.9774 }, // Kuwait City
    launchOptions: {
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
      ],
    },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "mobile", use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } } },
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
  webServer: {
    command: `npx next dev -p ${E2E_PORT}`,
    port: E2E_PORT,
    timeout: 120_000,
    reuseExistingServer: false,
    env: {
      DATABASE_URL: E2E_DB,
      FACE_SERVICE_URL: "http://localhost:59999", // unreachable — routes are mocked
      AUTH_SECRET: "e2e-only-secret-not-for-production-x",
      // Own build directory so the test server never clobbers the `.next`
      // cache of a `next dev` server that is running at the same time.
      NEXT_DIST_DIR: ".next-e2e",
    },
  },
});
