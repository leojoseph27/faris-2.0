import { restoreSharedConfig } from "./shared-config-guard.mjs";

/**
 * Runs once after the last test. The dev servers rewrote tsconfig.json and
 * next-env.d.ts of both apps when they started; they are put back here, as
 * they were before the run.
 */
export default async function globalTeardown(): Promise<void> {
  restoreSharedConfig();
}
