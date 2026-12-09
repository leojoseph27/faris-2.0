/**
 * Seeds an administrator account.
 *
 * Prefer creating Admins from the Superadmin dashboard (Admin Management),
 * which assigns the department and issues a temporary password. This script
 * is kept for first-time / recovery provisioning of the very first Admin.
 *
 * Credentials come from environment variables — NEVER hardcoded:
 *   ADMIN_EMAIL        (default: blk@gmail.com)
 *   ADMIN_PASSWORD     (required for first seed)
 *   ADMIN_DEPARTMENT   (optional: name of an ACTIVE department to place the
 *                       Admin in; default "Head Office")
 *
 * A Department Admin must belong to a department (migration 007). The
 * account is placed in ADMIN_DEPARTMENT when that department exists;
 * otherwise it is left unassigned and must be assigned by the Superadmin
 * before it can sign in.
 *
 * The password is hashed with bcrypt (12 rounds) before storage.
 * Idempotent: running it again never duplicates or overwrites the admin.
 *
 * Usage:
 *   npm run seed:admin
 */
import bcrypt from "bcryptjs";
import pg from "pg";

const EMAIL = (process.env.ADMIN_EMAIL ?? "blk@gmail.com").toLowerCase();
const PASSWORD = process.env.ADMIN_PASSWORD;
const DEPARTMENT = process.env.ADMIN_DEPARTMENT ?? "Head Office";
const BCRYPT_ROUNDS = 12;

if (!PASSWORD) {
  console.error(
    "ADMIN_PASSWORD is required (set it in .env.local before seeding).",
  );
  process.exit(1);
}
if (PASSWORD.length < 8) {
  console.error("ADMIN_PASSWORD must be at least 8 characters.");
  process.exit(1);
}

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set — run with: npm run seed:admin");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  const hash = await bcrypt.hash(PASSWORD, BCRYPT_ROUNDS);

  // Idempotent: create only if the email does not already exist.
  const existing = await pool.query(
    `SELECT id FROM users WHERE email = $1`,
    [EMAIL],
  );
  if (existing.rows.length > 0) {
    console.log(`Admin ${EMAIL} already exists — nothing to do.`);
    return;
  }

  const res = await pool.query(
    `INSERT INTO users (name, role, email, password_hash, must_change_password)
     VALUES ('Administrator', 'admin', $1, $2, true)
     RETURNING id`,
    [EMAIL, hash],
  );
  const adminId = res.rows[0].id;
  console.log(`Seeded admin account id=${adminId} (${EMAIL}).`);

  // Place the Admin in a department so the account can sign in.
  const department = await pool.query(
    `SELECT id, name FROM departments
     WHERE lower(btrim(name)) = lower(btrim($1)) AND status = 'active'`,
    [DEPARTMENT],
  );
  if (department.rows.length > 0) {
    await pool.query(`UPDATE users SET department_id = $2 WHERE id = $1`, [
      adminId,
      department.rows[0].id,
    ]);
    console.log(`Assigned to department "${department.rows[0].name}".`);
  } else {
    console.warn(
      `No active department named "${DEPARTMENT}" — the Admin is unassigned and cannot ` +
        "sign in until the Superadmin assigns one (Admin Management).",
    );
  }
}

/** A failed connection can leave pg's pool waiting forever; never rely on it draining. */
function hardExit(code) {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 1500).unref();
}

main()
  .catch((e) => {
    console.error("Seed failed:", e instanceof Error ? e.message : e);
    hardExit(1);
  })
  .finally(() => pool.end().catch(() => hardExit(1)));
