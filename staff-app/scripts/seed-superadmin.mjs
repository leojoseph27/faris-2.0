/**
 * Creates the initial Superadmin account.
 *
 * This script is the ONLY way a Superadmin comes to exist. There is no
 * public registration page and no API that can create or promote a
 * Superadmin, so an ordinary Admin or Staff member can never become one.
 * Run it on a machine that has direct database access (DATABASE_URL).
 *
 * Credentials are never hardcoded:
 *   SUPERADMIN_EMAIL     (default: superadmin@blk.local)
 *   SUPERADMIN_PASSWORD  (optional — set it for unattended runs; otherwise
 *                         you are prompted for it and nothing is echoed)
 *
 * The password is hashed with bcrypt (12 rounds) before storage and the
 * account starts with must_change_password = true, so it must be replaced
 * at the first login.
 *
 * Usage:
 *   npm run seed:superadmin                       # create the initial Superadmin
 *   npm run seed:superadmin -- --reset-password   # recover a lost Superadmin password
 *
 * Safe to re-run: it refuses to create a second Superadmin while one exists.
 */
import bcrypt from "bcryptjs";
import pg from "pg";

const EMAIL = (process.env.SUPERADMIN_EMAIL ?? "superadmin@blk.local").trim().toLowerCase();
const MIN_LENGTH = 12;
const BCRYPT_ROUNDS = 12;
const RESET = process.argv.includes("--reset-password");

/** Reads a line without echoing it (raw terminal mode). */
function promptHidden(question) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
      reject(new Error("not-a-terminal"));
      return;
    }
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    process.stdout.write(question);
    const finish = (fn, arg) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
      fn(arg);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return finish(resolve, value);
        if (ch === "\u0003") return finish(reject, new Error("Cancelled."));
        if (ch === "\u007f" || ch === "\b") {
          value = value.slice(0, -1);
          process.stdout.write("\b \b");
          continue;
        }
        value += ch;
        process.stdout.write("*");
      }
    };
    stdin.on("data", onData);
  });
}

async function readPassword() {
  if (process.env.SUPERADMIN_PASSWORD) {
    if (process.env.SUPERADMIN_PASSWORD.length < MIN_LENGTH) fail(
      `SUPERADMIN_PASSWORD must be at least ${MIN_LENGTH} characters.`,
    );
    return process.env.SUPERADMIN_PASSWORD;
  }
  try {
    const first = await promptHidden(`New Superadmin password (${EMAIL}, ${MIN_LENGTH}+ chars): `);
    const second = await promptHidden("Repeat password: ");
    if (first !== second) fail("The two passwords do not match.");
    if (first.length < MIN_LENGTH) fail(`Password must be at least ${MIN_LENGTH} characters.`);
    return first;
  } catch (e) {
    if (e instanceof Error && e.message === "not-a-terminal") {
      fail("No terminal for a prompt — set SUPERADMIN_PASSWORD in the environment for this run.");
    }
    fail(e instanceof Error ? e.message : String(e));
  }
}

function fail(message) {
  console.error(`\nSeed failed: ${message}`);
  process.exit(1);
}

if (!process.env.DATABASE_URL) {
  fail("DATABASE_URL is not set — run with: npm run seed:superadmin");
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  if (!EMAIL.includes("@")) fail("SUPERADMIN_EMAIL is not a valid email address.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const existing = await client.query(
      `SELECT id, email FROM users WHERE role = 'superadmin' ORDER BY id LIMIT 1 FOR UPDATE`,
    );
    const current = existing.rows[0];

    if (current && !RESET) {
      await client.query("ROLLBACK");
      console.error(
        `A Superadmin already exists (${current.email}) — nothing to do.\n` +
          "This script only creates the initial account. To manage Admins, use the Superadmin dashboard.\n" +
          "Lost the Superadmin password? Run: npm run seed:superadmin -- --reset-password",
      );
      process.exitCode = 1;
      return;
    }
    if (!current && RESET) {
      await client.query("ROLLBACK");
      console.error("No Superadmin exists yet — run without --reset-password to create one.");
      process.exitCode = 1;
      return;
    }
    if (current && current.email !== EMAIL) {
      await client.query("ROLLBACK");
      console.error(
        `The existing Superadmin is ${current.email}. Set SUPERADMIN_EMAIL to that address to reset its password.`,
      );
      process.exitCode = 1;
      return;
    }

    const password = await readPassword();
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    if (current) {
      await client.query(
        `UPDATE users
         SET password_hash = $2, must_change_password = true,
             admin_token_version = admin_token_version + 1
         WHERE id = $1`,
        [current.id, hash],
      );
      await client.query("COMMIT");
      console.log(`Superadmin password for ${current.email} was reset. Existing sessions were signed out.`);
      return;
    }

    const clash = await client.query(`SELECT id, role FROM users WHERE email = $1`, [EMAIL]);
    if (clash.rows.length) {
      await client.query("ROLLBACK");
      fail(`${EMAIL} already belongs to a ${clash.rows[0].role} account. Choose a different SUPERADMIN_EMAIL.`);
      return;
    }

    const res = await client.query(
      `INSERT INTO users (name, role, email, password_hash, must_change_password)
       VALUES ('Superadmin', 'superadmin', $1, $2, true)
       RETURNING id`,
      [EMAIL, hash],
    );
    await client.query("COMMIT");
    console.log(`Seeded Superadmin account id=${res.rows[0].id} (${EMAIL}).`);
    console.log("The password must be changed at the first login.");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/**
 * A failed database connection can leave pg's pool waiting forever; never
 * rely on it draining to end the process. The timer is unref'd, so it does
 * not keep a healthy run alive — it only fires if something else does.
 */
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
