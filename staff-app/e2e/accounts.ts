/**
 * E2E-ONLY management accounts and ids.
 *
 * They exist solely in the throw-away `thirdeye_e2e` database, which
 * global-setup rebuilds from scratch before every run. Never reuse these
 * values in any other environment.
 */

export const E2E_SUPERADMIN = {
  email: "e2e-superadmin@example.com",
  password: "E2eSuper!Pass2026",
};

export const E2E_ADMIN = {
  email: "e2e-admin@example.com",
  password: "E2eAdmin!Pass2026",
};

/** The department the E2E Admin and the E2E Tester belong to. */
export const E2E_DEPARTMENT_ID = 1;

/** Port of the e2e web server (see playwright.config.ts). */
export const E2E_BASE_URL = "http://localhost:3301";
