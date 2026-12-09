/**
 * Types of shared-config-guard.mjs for the TypeScript files of the isolated
 * suite (the Playwright config and its teardown). The script itself stays a
 * plain .mjs so node can run it without a transpiler.
 */

/** Keeps tsconfig.json and next-env.d.ts of these app folders as they are now; call before any server starts. */
export declare function snapshotSharedConfig(appDirs: string[]): void;

/** Puts back what the servers changed in them; call after the last server stopped. */
export declare function restoreSharedConfig(): void;
