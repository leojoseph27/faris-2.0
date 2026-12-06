import { execSync } from "child_process";
import { writeFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import bcrypt from "bcryptjs";
import { E2E_SUPERADMIN } from "./accounts";

/**
 * Direct access to the throw-away e2e database, for specs that need to
 * seed or inspect rows the APIs do not expose (task timing, audit rows).
 * Nothing here may ever point at another database.
 */

const E2E_DB = "postgresql://postgres:apple123@localhost:5432/thirdeye_e2e";

let sqlFileCount = 0;

/**
 * Runs SQL in the test database and returns psql's output. The SQL goes
 * through a temp file (multi-line statements, no shell quoting) and stdin
 * is closed so psql can never sit waiting for input.
 */
export function sql(query: string): string {
  const file = join(tmpdir(), `faris-e2e-db-${process.pid}-${sqlFileCount++}.sql`);
  writeFileSync(file, query);
  try {
    return execSync(`psql "${E2E_DB}" -v ON_ERROR_STOP=1 -Atq -f "${file}"`, {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000,
    })
      .toString()
      .trim();
  } finally {
    rmSync(file, { force: true });
  }
}

/** The seeded Superadmin, exactly as global-setup leaves it (temporary password). */
export function seedSuperadmin(): void {
  const hash = bcrypt.hashSync(E2E_SUPERADMIN.password, 12);
  sql(
    `UPDATE users
     SET password_hash = '${hash}', must_change_password = true
     WHERE email = '${E2E_SUPERADMIN.email}'`,
  );
}

/**
 * Puts the seeded Superadmin on a ready session: its password is put back
 * to the seeded one and the forced password change is cleared, whatever an
 * earlier spec did to the account. Tests then simply sign in with
 * E2E_SUPERADMIN.
 */
export function readySuperadmin(): void {
  const hash = bcrypt.hashSync(E2E_SUPERADMIN.password, 12);
  sql(
    `UPDATE users
     SET password_hash = '${hash}', must_change_password = false
     WHERE email = '${E2E_SUPERADMIN.email}'`,
  );
}
