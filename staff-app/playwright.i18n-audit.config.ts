import { defineConfig } from "@playwright/test";

/**
 * Config for the multilingual layout audit (e2e/i18n-audit.spec.ts).
 * Runs against a PRODUCTION build (`next build` + `next start`) because
 * the dev server's Fast Refresh aborts pages mid-test and produces
 * false containment failures.
 *
 * Usage:
 *   npx next build
 *   npx next start -p 3301 &      (with e2e env vars, see below)
 *   npx playwright test e2e/i18n-audit.spec.ts -c playwright.i18n-audit.config.ts
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 180_000, // full active-session flow per test
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:3305",
    viewport: { width: 390, height: 844 },
    permissions: ["camera", "microphone", "geolocation"],
    geolocation: { latitude: 29.3759, longitude: 47.9774 }, // Kuwait City (deterministic)
    launchOptions: {
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
      ],
    },
  },
  webServer: {
    command: `npx next start -p 3305`,
    port: 3305,
    timeout: 120_000,
    // Reuse a healthy orphaned server between chunked runs.
    reuseExistingServer: true,
    env: {
      DATABASE_URL: "postgresql://postgres:apple123@localhost:5432/thirdeye_e2e",
      FACE_SERVICE_URL: "http://localhost:59999",
      AUTH_SECRET: "e2e-only-secret-not-for-production-x",
      // Separate build output — a concurrently running `next dev` owns .next.
      NEXT_DIST_DIR: ".next-audit",
    },
  },
});
