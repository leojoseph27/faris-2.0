import { execSync } from "child_process";
import { writeFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import bcrypt from "bcryptjs";
import { E2E_ADMIN, E2E_DEPARTMENT_ID, E2E_SUPERADMIN } from "./accounts";

/**
 * E2E environment setup.
 * The test database `thirdeye_e2e` (local PostgreSQL) is wiped and given
 * a deterministic seed before every run — no real staff data is touched.
 *
 * Migration 007 (departments) is applied to `thirdeye_e2e` the same way as
 * to any other database (psql -f migrations/007_departments_superadmin.sql).
 */

const E2E_DB_URL =
  "postgresql://postgres:apple123@localhost:5432/thirdeye_e2e";
const E2E_EMBEDDING = Array.from({ length: 8 }, (_, i) => Number((0.1 * (i + 1)).toFixed(4)));

async function psql(sql: string) {
  // psql is available on PATH in this environment.
  // SQL goes through a temp file: bcrypt hashes and JSON contain characters
  // that command-line quoting would mangle.
  const file = join(tmpdir(), `faris-e2e-setup-${process.pid}.sql`);
  writeFileSync(file, sql);
  try {
    execSync(`psql "${E2E_DB_URL}" -v ON_ERROR_STOP=1 -q -f "${file}"`, {
      stdio: "pipe",
    });
  } finally {
    rmSync(file, { force: true });
  }
}

export default async function globalSetup() {
  // Each account gets its own hash of its own e2e-only password.
  const superHash = bcrypt.hashSync(E2E_SUPERADMIN.password, 12);
  const adminHash = bcrypt.hashSync(E2E_ADMIN.password, 12);

  // The tables may hold data from an older schema generation (e.g. rows a
  // fresh role CHECK would now reject), so the wipe comes FIRST — over
  // whichever of these tables exist — and only then the schema is brought
  // up to date.
  await psql(`DO $$
  DECLARE
    t text;
  BEGIN
    FOREACH t IN ARRAY ARRAY[
      'task_ticket_events', 'task_ticket_counters', 'task_tickets',
      'staff_face_verifications', 'staff_checkins', 'audio_processing',
      'ai_reports', 'audio_logs', 'attachments', 'task_connectivity_events',
      'tasks', 'users', 'departments', 'audit_logs',
      'staff_pin_attempts', 'staff_verifications'
    ] LOOP
      IF to_regclass('public.' || t) IS NOT NULL THEN
        EXECUTE 'TRUNCATE TABLE public.' || t || ' RESTART IDENTITY CASCADE';
      END IF;
    END LOOP;
  END $$;`);

  // The full schema, in order — every file is additive and idempotent, so
  // a database that already has some of them just gets the missing pieces
  // (the ticketing tables of 009 included; 009 runs in one transaction).
  for (const file of [
    "002_face_media.sql",
    "003_admin_auth.sql",
    "004_heartbeats.sql",
    "005_staff_removal.sql",
    "006_task_number.sql",
    "007_departments_superadmin.sql",
    "008_superadmin_task_stop.sql",
    "009_task_tickets.sql",
    "010_staff_pin_verification.sql",
    "011_navigation_performance_indexes.sql",
  ]) {
    execSync(`psql "${E2E_DB_URL}" -v ON_ERROR_STOP=1 -q -f "migrations/${file}"`, {
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  await psql(`
    -- Wipe again on the up-to-date schema: this is the deterministic seed.
    TRUNCATE ai_reports, audio_logs, attachments, audio_processing,
             task_connectivity_events, tasks, users, departments, audit_logs,
             task_tickets, task_ticket_counters, task_ticket_events,
             staff_checkins, staff_face_verifications, staff_verifications,
             staff_pin_attempts
    RESTART IDENTITY CASCADE;

    INSERT INTO departments (id, name, description)
    VALUES (${E2E_DEPARTMENT_ID}, 'E2E Department', 'Seeded for the e2e suite');
    -- The id above was given explicitly, so the sequence must be moved past it:
    -- otherwise the first department the tests create would collide on the key.
    SELECT setval('departments_id_seq', (SELECT max(id) FROM departments));

    -- Deterministic staff identity the mocked face API matches against.
    -- A task can only start from an ACTIVE department, so the tester has one.
    INSERT INTO users (id, name, role, face_embedding, face_embeddings, department_id)
    VALUES (999, 'E2E Tester', 'labor',
            '${JSON.stringify(E2E_EMBEDDING)}'::jsonb,
            '${JSON.stringify(E2E_EMBEDDING)}'::jsonb,
            ${E2E_DEPARTMENT_ID});
    -- Same for the staff sequence (explicit id 999 above).
    SELECT setval('users_id_seq', (SELECT max(id) FROM users));

    -- The Superadmin starts on a temporary password (must be changed first);
    -- the Department Admin is ready to use and belongs to E2E Department.
    INSERT INTO users (name, role, email, password_hash, must_change_password, department_id)
    VALUES ('E2E Superadmin', 'superadmin', '${E2E_SUPERADMIN.email}', '${superHash}', true, NULL),
           ('E2E Admin', 'admin', '${E2E_ADMIN.email}', '${adminHash}', false, ${E2E_DEPARTMENT_ID});
  `);
}
