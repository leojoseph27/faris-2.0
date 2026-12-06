import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { ACCOUNTS, DEPARTMENTS, SCRATCH_DB, STAFF, STAFF_DIR } from "./env";
import { applyFile, exec, row, withDb } from "./db";

/**
 * Builds the deterministic seed of the scratch database before every run.
 *
 * Two departments, each with its own Department Admin and staff, plus a
 * Superadmin — the minimum for the role-isolation checks. All accounts and
 * passwords are test-only and exist in no other database.
 *
 * Refuses to run against anything but the scratch database.
 */

const EMBEDDING = Array.from({ length: 8 }, (_, i) => Number((0.1 * (i + 1)).toFixed(4)));

async function ensureScratchDatabase(): Promise<void> {
  await withDb(async (c) => {
    const res = await c.query("SELECT current_database() AS name");
    if (res.rows[0].name !== SCRATCH_DB) {
      throw new Error(`refusing to seed: connected to "${res.rows[0].name}", expected ${SCRATCH_DB}`);
    }
  });
}

/** schema.sql + migrations 002..009, only when the scratch database is still empty. */
async function ensureSchema(): Promise<void> {
  const present = await row<{ ok: boolean }>(`SELECT to_regclass('public.task_tickets') IS NOT NULL AS ok`);
  if (present?.ok) return;
  const read = (file: string) => readFileSync(path.join(STAFF_DIR, file), "utf8");
  await applyFile("schema.sql", read);
  const migrations = readdirSync(path.join(STAFF_DIR, "migrations"))
    .filter((f) => /^\d{3}_.*\.sql$/.test(f) && !f.endsWith("_down.sql"))
    .sort();
  for (const file of migrations) await applyFile(path.join("migrations", file), read);
}

async function seed(): Promise<void> {
  const hash = (password: string) => bcrypt.hashSync(password, 10);
  await exec(
    `TRUNCATE ai_reports, audio_logs, attachments, audio_processing, task_connectivity_events,
                 tasks, users, departments, audit_logs, task_ticket_events, task_ticket_counters,
                 task_tickets, staff_checkins, staff_face_verifications, geocode_cache
     RESTART IDENTITY CASCADE`,
  );

  const depts = await row<{ a: string; b: string }>(
    `WITH d AS (
       INSERT INTO departments (name, description)
       VALUES ($1, 'Seeded for the task-ticket tests'), ($2, 'Seeded for the task-ticket tests')
       RETURNING id, name
     )
     SELECT (SELECT id FROM d WHERE name = $1) AS a, (SELECT id FROM d WHERE name = $2) AS b`,
    [DEPARTMENTS.A, DEPARTMENTS.B],
  );
  const deptA = Number(depts!.a);
  const deptB = Number(depts!.b);

  await exec(
    `INSERT INTO users (name, role, email, password_hash, must_change_password, is_active, department_id)
     VALUES ('Tickets Superadmin', 'superadmin', $1, $2, false, true, NULL),
            ('Tickets Admin A', 'admin', $3, $4, false, true, $5),
            ('Tickets Admin B', 'admin', $6, $7, false, true, $8)`,
    [
      ACCOUNTS.superadmin.email,
      hash(ACCOUNTS.superadmin.password),
      ACCOUNTS.adminA.email,
      hash(ACCOUNTS.adminA.password),
      deptA,
      ACCOUNTS.adminB.email,
      hash(ACCOUNTS.adminB.password),
      deptB,
    ],
  );

  const embedding = JSON.stringify(EMBEDDING);
  const embeddings = JSON.stringify([EMBEDDING, EMBEDDING.map((v) => v + 0.01)]);
  await exec(
    `INSERT INTO users (name, role, face_embedding, face_embeddings, department_id, is_active)
     VALUES ($1, 'labor', $4::jsonb, $5::jsonb, $6, true),
            ($2, 'labor', $4::jsonb, $5::jsonb, $6, true),
            ($3, 'labor', $4::jsonb, $5::jsonb, $7, true)`,
    [STAFF.a1, STAFF.a2, STAFF.b1, embedding, embeddings, deptA, deptB],
  );
}

export default async function globalSetup(): Promise<void> {
  await ensureScratchDatabase();
  await ensureSchema();
  await seed();
}
