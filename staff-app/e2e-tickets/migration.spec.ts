import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { SCRATCH_DB, STAFF_DIR, databaseUrlFor, isLocalServer, mainDatabaseName } from "./env";

/**
 * Migration 009 against real databases — F1, F4 and S5 of the requirements:
 *
 *   - it applies to a database built from schema.sql and migrations 002–008;
 *   - it stops whole when it cannot finish: a role without the right to
 *     install btree_gist is refused by the preflight, which names the
 *     permission needed, and a statement that fails mid-way leaves nothing;
 *   - it is safe to run again, and a rollback removes exactly what 009 created;
 *   - the rollback refuses while ticket data exists unless a human passes
 *     --allow-data-loss, and migration 008 with tasks.ended_by_admin_id is
 *     never touched;
 *   - the same on a dump-and-restore copy of the main database, with its real
 *     rows: nothing in a pre-existing table or object changes;
 *   - the preflight's dry run on the main database itself changes nothing.
 *
 * Opt-in, because it creates and drops databases and a role on the local
 * server and dumps the main database into a copy:
 *
 *   TICKETS_MIGRATION_SPEC=1 npx playwright test --config playwright.tickets.config.ts e2e-tickets/migration.spec.ts
 *
 * The main database is only read: the copy is made with pg_dump, and the
 * session used to fingerprint the main database is read-only. The copy and
 * the built database are dropped at the end, and the dump is never written to
 * a file.
 */

const OPT_IN = process.env.TICKETS_MIGRATION_SPEC === "1";
const WHY = "opt-in: creates and drops databases and a role on the local server (TICKETS_MIGRATION_SPEC=1)";

const NEW_TABLES = ["task_tickets", "task_ticket_counters", "task_ticket_events", "staff_checkins", "staff_face_verifications"];
const NEW_COLUMNS: [string, string][] = [
  ["tasks", "ticket_id"],
  ["attachments", "client_upload_id"],
  ["audio_logs", "client_upload_id"],
];
const NEW_INDEXES = [
  "idx_attachments_file_path",
  "idx_attachments_optimized_path",
  "idx_audio_logs_audio_file_path",
  "idx_staff_checkins_user_time",
  "idx_staff_face_verifications_user",
  "idx_task_ticket_events_ticket",
  "idx_task_tickets_day",
  "idx_task_tickets_department_status",
  "idx_task_tickets_staff_open",
  "idx_users_face_images",
  "idx_users_photo_path",
  "uq_attachments_client_upload",
  "uq_audio_logs_client_upload",
  "uq_staff_checkins_one_open",
  "uq_task_tickets_staff_day_seq",
  "uq_tasks_one_active_per_labor",
  "uq_tasks_one_execution_per_ticket",
];
/** The two constraints 009 adds to an existing table (tasks). */
const NEW_CONSTRAINTS = ["tasks_ticket_number_required", "tasks_ticket_id_fkey"];
const NEW_FUNCTIONS = ["staff_checkins_guard", "task_ticket_events_append_only"];
const NEW_TRIGGERS = ["staff_checkins_guard", "task_ticket_events_append_only"];
/** Everything 009 creates, by kind. */
const ALL_009 = [
  ...NEW_TABLES.map((n) => `table:${n}`),
  ...NEW_COLUMNS.map(([t, c]) => `column:${t}.${c}`),
  ...NEW_INDEXES.map((n) => `index:${n}`),
  ...NEW_CONSTRAINTS.map((n) => `constraint:${n}`),
  ...NEW_FUNCTIONS.map((n) => `function:${n}`),
  ...NEW_TRIGGERS.map((n) => `trigger:${n}`),
].sort();

type Fingerprint = { data: Record<string, string>; catalog: string[]; columns: Record<string, string[]> };

let admin: Client;
const createdDatabases: string[] = [];
const createdRoles: string[] = [];
const url = databaseUrlFor(SCRATCH_DB);
const main = mainDatabaseName();
const stamp = randomBytes(3).toString("hex");

async function connect(name: string, readOnly = false): Promise<Client> {
  const client = new Client({ connectionString: databaseUrlFor(name), application_name: "faris-tickets-migration-spec" });
  await client.connect();
  // One time zone in every session, so values read the same before and after.
  await client.query(`SET TIME ZONE 'UTC'`);
  if (readOnly) await client.query(`SET default_transaction_read_only = on`);
  return client;
}

async function createDatabase(tag: string): Promise<string> {
  const name = `${SCRATCH_DB}_mig_${tag}_${stamp}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  createdDatabases.push(name);
  return name;
}

async function applyFile(client: Client, file: string): Promise<void> {
  const text = readFileSync(path.join(STAFF_DIR, file), "utf8");
  const ownTransaction = /^\s*BEGIN\s*;/im.test(text);
  if (!ownTransaction) {
    await client.query("BEGIN");
    await client.query(`SET LOCAL search_path = public`);
  }
  try {
    await client.query(text);
    if (!ownTransaction) await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw new Error(`${file} failed: ${(error as { message: string }).message}`);
  }
}

/** A SQL file applied the way an operator applies it: the file manages its own transaction. */
function applyWithHelper(database: string, file: string) {
  return run("tickets-db.mjs", ["--db", database, "apply", file]);
}

function run(script: string, args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, [path.join(STAFF_DIR, "scripts", script), ...args], {
    cwd: STAFF_DIR,
    env: { ...process.env, DATABASE_URL: url, ...env },
    encoding: "utf8",
    timeout: 240_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: result.status ?? -1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** The preflight, as the configured role or — with `asUrl` — as another login. */
function preflight(args: string[], asUrl?: string) {
  return run("migrate-preflight.mjs", args, asUrl ? { DATABASE_URL: asUrl } : {});
}

/** The objects of 009 that exist right now, as sorted "kind:name" strings. */
async function objects009(client: Client): Promise<string[]> {
  const names = async (sql: string, kind: string, params: unknown[] = []) =>
    (await client.query(sql, params)).rows.map((r: { n: string }) => `${kind}:${r.n}`);
  const schema = "public";
  return [
    ...(await names(
      `SELECT table_name AS n FROM information_schema.tables WHERE table_schema=$1 AND table_name = ANY($2::text[])`,
      "table",
      [schema, NEW_TABLES],
    )),
    ...(await names(
      `SELECT table_name || '.' || column_name AS n FROM information_schema.columns
        WHERE table_schema=$1 AND table_name || '.' || column_name = ANY($2::text[])`,
      "column",
      [schema, NEW_COLUMNS.map(([t, c]) => `${t}.${c}`)],
    )),
    ...(await names(`SELECT indexname AS n FROM pg_indexes WHERE schemaname=$1 AND indexname = ANY($2::text[])`, "index", [schema, NEW_INDEXES])),
    ...(await names(`SELECT conname AS n FROM pg_constraint WHERE connamespace=$1::regnamespace AND conname = ANY($2::text[])`, "constraint", [schema, NEW_CONSTRAINTS])),
    ...(await names(`SELECT proname AS n FROM pg_proc WHERE pronamespace=$1::regnamespace AND proname = ANY($2::text[])`, "function", [schema, NEW_FUNCTIONS])),
    ...(await names(
      `SELECT tgname AS n FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace=$1::regnamespace) AND tgname = ANY($2::text[])`,
      "trigger",
      [schema, NEW_TRIGGERS],
    )),
  ].sort();
}

/** The definitions in the public schema that 009 does not create: nothing that belongs to its tables, columns, constraints, indexes, functions or triggers. */
async function catalogOutside009(client: Client): Promise<string[]> {
  const out: string[] = [];
  const q = async (sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows.map((r: { n: string }) => r.n);
  const newColumnPairs = NEW_COLUMNS.map(([t, c]) => `${t}.${c}`);
  out.push(
    ...(await q(
      `SELECT 'table:' || c.relname AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT (c.relname = ANY($1::text[]))`,
      [NEW_TABLES],
    )),
    ...(await q(
      `SELECT 'column:' || table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') AS n
        FROM information_schema.columns WHERE table_schema='public'
          AND table_name NOT IN (SELECT unnest($1::text[])) AND NOT (table_name || '.' || column_name = ANY($2::text[]))`,
      [NEW_TABLES, newColumnPairs],
    )),
    ...(await q(
      `SELECT 'constraint:' || conrelid::regclass::text || '.' || conname || ':' || pg_get_constraintdef(oid) AS n
        FROM pg_constraint WHERE connamespace='public'::regnamespace
          AND conrelid NOT IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]))
          AND NOT (conname = ANY($2::text[]))`,
      [NEW_TABLES, NEW_CONSTRAINTS],
    )),
    ...(await q(
      `SELECT 'index:' || indexdef AS n FROM pg_indexes WHERE schemaname='public'
          AND tablename NOT IN (SELECT unnest($1::text[])) AND NOT (indexname = ANY($2::text[]))`,
      [NEW_TABLES, NEW_INDEXES],
    )),
    // Functions an extension installed (btree_gist brings its own) belong to the extension, not to the schema's own definitions.
    ...(await q(
      `SELECT 'function:' || p.proname || ':' || pg_get_functiondef(p.oid) AS n FROM pg_proc p
        WHERE p.pronamespace='public'::regnamespace AND NOT (p.proname = ANY($1::text[]))
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')`,
      [NEW_FUNCTIONS],
    )),
    ...(await q(
      `SELECT 'trigger:' || tgrelid::regclass::text || '.' || tgname || ':' || pg_get_triggerdef(oid) AS n
        FROM pg_trigger WHERE NOT tgisinternal
          AND tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace)
          AND NOT (tgname = ANY($1::text[]))`,
      [NEW_TRIGGERS],
    )),
    ...(await q(
      `SELECT 'sequence:' || sequencename AS n FROM pg_sequences
        WHERE schemaname='public' AND NOT (sequencename LIKE ANY($1::text[]))`,
      [NEW_TABLES.map((t) => `${t}_%`)],
    )),
  );
  return out.sort();
}

/**
 * Every row of every pre-existing table (as a checksum over the columns that
 * existed before 009), and every definition 009 does not create. Taken once
 * before 009 and compared after each step.
 */
async function fingerprint(client: Client, columns?: Record<string, string[]>): Promise<Fingerprint> {
  const cols = columns ?? {};
  const tables = (
    await client.query(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema='public' AND table_type='BASE TABLE' AND NOT (table_name = ANY($1::text[])) ORDER BY 1`,
      [NEW_TABLES],
    )
  ).rows.map((r: { table_name: string }) => r.table_name);
  const data: Record<string, string> = {};
  for (const table of tables) {
    cols[table] ??= (
      await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`,
        [table],
      )
    ).rows.map((r: { column_name: string }) => r.column_name);
    const row = `row(${cols[table].map((c) => `t."${c}"::text`).join(", ")})::text`;
    const result = await client.query(
      `SELECT count(*)::int AS n, coalesce(md5(string_agg(${row}, '|' ORDER BY ${row})), '') AS h FROM public."${table}" t`,
    );
    data[table] = `${result.rows[0].n} rows ${result.rows[0].h}`;
  }
  return { data, columns: cols, catalog: await catalogOutside009(client) };
}

/** tasks.ended_by_admin_id as 008 made it: its definition, its rule, and who it points at. */
async function endedByAdmin(client: Client) {
  const definition = (
    await client.query(
      `SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema='public' AND table_name='tasks' AND column_name='ended_by_admin_id'`,
    )
  ).rows[0];
  const rule = (
    await client.query(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid='public.tasks'::regclass AND pg_get_constraintdef(oid) LIKE '%ended_by_admin_id%' ORDER BY conname`,
    )
  ).rows;
  const values = (await client.query(`SELECT id, ended_by_admin_id FROM tasks ORDER BY id`)).rows;
  return { definition, rule, values };
}

async function extensionInstalled(client: Client): Promise<boolean> {
  return (
    (await client.query(`SELECT installed_version IS NOT NULL AS on FROM pg_available_extensions WHERE name='btree_gist'`)).rows[0]?.on ??
    false
  );
}

/** Rows of the shape the application wrote before tickets existed. */
async function seedLegacyRows(client: Client): Promise<void> {
  const department = await client.query(`INSERT INTO departments (name) VALUES ('Tickets Migration Department') RETURNING id`);
  const dept = department.rows[0].id;
  const adminUser = await client.query(
    `INSERT INTO users (name, role, email, password_hash, department_id) VALUES ('Tickets Migration Admin', 'admin', 'tickets-migration-admin@example.test', 'x', $1) RETURNING id`,
    [dept],
  );
  const staff = await client.query(
    `INSERT INTO users (name, role, department_id) VALUES ('Tickets Migration Staff', 'labor', $1) RETURNING id`,
    [dept],
  );
  // A task the Superadmin stopped: 008 recorded who ended it.
  const task = await client.query(
    `INSERT INTO tasks (labor_id, status, start_location, start_time, end_time, task_number, department_id, ended_by_admin_id)
     VALUES ($1, 'completed', '{"lat": 29.3, "lng": 47.9}', now() - interval '2 hours', now() - interval '1 hour', 'MIGRATION-1', $2, $3)
     RETURNING id`,
    [staff.rows[0].id, dept, adminUser.rows[0].id],
  );
  await client.query(`INSERT INTO attachments (task_id, file_path, file_type) VALUES ($1, '/uploads/migration-photo.jpg', 'photo')`, [
    task.rows[0].id,
  ]);
  await client.query(`INSERT INTO audio_logs (task_id, audio_file_path) VALUES ($1, '/uploads/migration-audio.webm')`, [task.rows[0].id]);
}

test.describe.configure({ mode: "serial" });
test.setTimeout(300_000);
test.skip(!OPT_IN, WHY);
test.skip(!isLocalServer(), "the database in staff-app/.env.local is not on this machine: nothing is copied or created remotely");

test.beforeAll(async () => {
  admin = await connect("postgres");
});

test.afterAll(async () => {
  // Nothing of this spec may stay behind; a cleanup that fails is reported, not hidden.
  const problems: string[] = [];
  for (const name of createdDatabases) {
    await admin?.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch((error: Error) => problems.push(error.message));
  }
  for (const role of createdRoles) {
    await admin?.query(`DROP ROLE IF EXISTS "${role}"`).catch((error: Error) => problems.push(error.message));
  }
  await admin?.end().catch(() => undefined);
  if (problems.length) throw new Error(`cleanup left something behind: ${problems.join("; ")}`);
});

test("009 on a database built from schema.sql and 002–008: stops whole, applies, re-runs, rolls back guarded, applies again", async () => {
  const built = await createDatabase("built");
  const client = await connect(built);
  try {
    await applyFile(client, "schema.sql");
    for (const file of [
      "002_face_media.sql",
      "003_admin_auth.sql",
      "004_heartbeats.sql",
      "005_staff_removal.sql",
      "006_task_number.sql",
      "007_departments_superadmin.sql",
      "008_superadmin_task_stop.sql",
    ]) {
      await applyFile(client, path.join("migrations", file));
    }
    await seedLegacyRows(client);
    const before = await fingerprint(client);
    const endedBefore = await endedByAdmin(client);
    expect(endedBefore.definition.data_type).toBe("integer");
    expect(endedBefore.values.filter((v: { ended_by_admin_id: number | null }) => v.ended_by_admin_id !== null)).toHaveLength(1);

    // F4: a login with nothing but CONNECT. It is refused, told what is needed,
    // and nothing is applied. Existence is read from the catalog, so a role
    // without privileges on the tables does not see them as missing.
    const role = `tickets_mig_unpriv_${stamp}`;
    const password = randomBytes(16).toString("hex");
    await admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
    createdRoles.push(role);
    await admin.query(`GRANT CONNECT ON DATABASE "${built}" TO "${role}"`);
    const asRole = new URL(url);
    asRole.username = role;
    asRole.password = password;
    const roleUrl = asRole.toString();
    const refused = preflight(["--apply", "--db", built], roleUrl);
    expect(refused.code, refused.stdout + refused.stderr).toBe(2);
    expect(refused.stdout).toContain("[OK] 008_superadmin_task_stop.sql: applied");
    expect(refused.stdout).toContain("[FAIL] migration role can NOT install it");
    // The permission that is needed is named; there is no other way around it.
    expect(refused.stdout).toContain("GRANT CREATE ON DATABASE");
    expect(refused.stdout).toContain("does not own");
    expect(refused.stdout).toContain("NOT applied");
    expect(await objects009(client)).toEqual([]);
    expect(await extensionInstalled(client)).toBe(false);

    // With the right to install the extension, but not the tables: still refused.
    await admin.query(`GRANT CREATE ON DATABASE "${built}" TO "${role}"`);
    const notOwner = preflight(["--apply", "--db", built], roleUrl);
    expect(notOwner.code, notOwner.stdout).toBe(2);
    expect(notOwner.stdout).toContain("[OK] migration role can install it");
    expect(notOwner.stdout).toContain("this role does not own users");
    expect(notOwner.stdout).toContain("NOT applied");
    expect(await objects009(client)).toEqual([]);

    // F4: one transaction or nothing. A foreign table makes a later statement
    // of 009 fail; everything before it must disappear with it.
    await client.query(`CREATE TABLE staff_checkins (id int)`);
    const drift = preflight(["--apply", "--db", built]);
    expect(drift.code, drift.stdout).toBe(2);
    expect(drift.stdout).toContain("partial or foreign state");
    expect(drift.stdout).toContain("NOT applied");
    const direct = applyWithHelper(built, path.join("migrations", "009_task_tickets.sql"));
    expect(direct.code, direct.stdout + direct.stderr).not.toBe(0);
    expect(direct.stderr).toContain("migration failed and was rolled back");
    expect(await objects009(client)).toEqual(["table:staff_checkins"]); // only the foreign table
    expect(await extensionInstalled(client)).toBe(false);
    await client.query(`DROP TABLE staff_checkins`);

    // With everything the migration needs — the right to install a trusted
    // extension, the tables it alters, the schema, the one table it references
    // — the least-privileged role applies it through the preflight.
    for (const table of ["users", "tasks", "attachments", "audio_logs"]) {
      await client.query(`ALTER TABLE ${table} OWNER TO "${role}"`);
    }
    await client.query(`GRANT USAGE, CREATE ON SCHEMA public TO "${role}"`);
    await client.query(`GRANT REFERENCES ON departments TO "${role}"`);
    const appliedByRole = preflight(["--apply", "--db", built], roleUrl);
    expect(appliedByRole.code, appliedByRole.stdout + appliedByRole.stderr).toBe(0);
    expect(appliedByRole.stdout).toContain("[OK] this role owns every table 009 alters");
    expect(appliedByRole.stdout).not.toContain("[FAIL]");
    expect(appliedByRole.stdout).toContain("Migration 009 applied.");
    expect(await objects009(client)).toEqual(ALL_009);
    expect(await extensionInstalled(client)).toBe(true);
    const afterApply = await fingerprint(client, before.columns);
    expect(afterApply.data).toEqual(before.data); // every row as it was
    expect(afterApply.catalog).toEqual(before.catalog); // and nothing added outside 009's own objects
    expect(await endedByAdmin(client)).toEqual(endedBefore); // 008 untouched

    // The database-level rules hold here too.
    const probe = run("tickets-db.mjs", ["--db", built, "probe", path.join("scripts", "tickets-verify-009.sql")]);
    expect(probe.code, probe.stdout + probe.stderr).toBe(0);
    const summary = /"outcome": "(\d+) of (\d+) checks passed"/.exec(probe.stdout);
    expect(summary, probe.stdout).not.toBeNull();
    expect(summary![1], probe.stdout).toBe(summary![2]);
    expect(Number(summary![2])).toBeGreaterThanOrEqual(31);
    expect(probe.stdout).not.toContain('"ok": false');

    // S1 / idempotence: running it again, by the owner, changes nothing.
    const again = preflight(["--apply", "--db", built]);
    expect(again.code, again.stdout).toBe(0);
    expect(again.stdout).toContain("already applied");
    expect(await objects009(client)).toEqual(ALL_009);
    expect((await fingerprint(client, before.columns)).data).toEqual(before.data);

    // S5: the rollback refuses while ticket data exists.
    const staff = (await client.query(`SELECT id FROM users WHERE name = 'Tickets Migration Staff'`)).rows[0].id;
    const adminId = (await client.query(`SELECT id FROM users WHERE name = 'Tickets Migration Admin'`)).rows[0].id;
    const dept = (await client.query(`SELECT id FROM departments WHERE name = 'Tickets Migration Department'`)).rows[0].id;
    await client.query(
      `INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                                 original_scheduled_start, original_scheduled_end, request_id, created_by)
       VALUES ($1, $2, 1, 'A ticket that must not be lost silently', now() + interval '1 day', now() + interval '1 day 2 hours',
               now() + interval '1 day', now() + interval '1 day 2 hours', 'migration-spec-1', $3)`,
      [staff, dept, adminId],
    );
    await client.query(`INSERT INTO staff_checkins (user_id, location, session_expires_at) VALUES ($1, '{"lat": 29.3, "lng": 47.9}', now() + interval '24 hours')`, [
      staff,
    ]);
    const guarded = preflight(["--rollback", "--db", built]);
    expect(guarded.code, guarded.stdout).toBe(2);
    expect(guarded.stdout).toContain("Rollback refused");
    expect(guarded.stdout).toContain("--allow-data-loss");
    expect(await objects009(client)).toEqual(ALL_009);
    expect((await client.query(`SELECT count(*)::int AS n FROM task_tickets`)).rows[0].n).toBe(1);

    // …and removes exactly what 009 created once a human confirms.
    const forced = preflight(["--rollback", "--allow-data-loss", "--db", built]);
    expect(forced.code, forced.stdout).toBe(0);
    expect(forced.stdout).toContain("rollback applied: 009 tables remaining 0, tasks.ended_by_admin_id still present 1");
    expect(await objects009(client)).toEqual([]);
    const afterRollback = await fingerprint(client, before.columns);
    expect(afterRollback.data).toEqual(before.data);
    expect(afterRollback.catalog).toEqual(before.catalog);
    expect(await endedByAdmin(client)).toEqual(endedBefore);
    // 009 cannot know whether the extension existed before, so it stays (documented in the down script).
    expect(await extensionInstalled(client)).toBe(true);

    const reapplied = preflight(["--apply", "--db", built]);
    expect(reapplied.code, reapplied.stdout).toBe(0);
    expect(await objects009(client)).toEqual(ALL_009);
    expect((await fingerprint(client, before.columns)).data).toEqual(before.data);
  } finally {
    await client.end();
  }
});

test("009 on a dump-and-restore copy of the main database: real rows and migration 008 stay exactly as they are", async () => {
  const copy = await (async () => {
    // The helper dumps the main database and restores it into a new one; the dump is never written to disk.
    const made = run("tickets-db.mjs", ["copy-from", main, "--db", `${SCRATCH_DB}_mig_copy_${stamp}`]);
    expect(made.code, made.stdout + made.stderr).toBe(0);
    const name = `${SCRATCH_DB}_mig_copy_${stamp}`;
    createdDatabases.push(name);
    return name;
  })();
  const client = await connect(copy);
  try {
    const before = await fingerprint(client);
    const endedBefore = await endedByAdmin(client);
    expect(Object.keys(before.data).length).toBeGreaterThan(5); // the real tables came across
    // The main database has not had 009 applied — if it has, this copy is no test of applying it.
    expect(await objects009(client)).toEqual([]);

    const dry = preflight(["--db", copy]);
    expect(dry.code, dry.stdout + dry.stderr).toBe(0);
    expect(dry.stdout).not.toContain("[FAIL]");
    expect(dry.stdout).toContain("no member has more than one active task");
    expect(dry.stdout).toContain("ended_by_admin_id still present 1");
    expect(dry.stdout).toContain("Nothing was changed.");

    const applied = preflight(["--apply", "--db", copy]);
    expect(applied.code, applied.stdout + applied.stderr).toBe(0);
    expect(await objects009(client)).toEqual(ALL_009);
    const afterApply = await fingerprint(client, before.columns);
    expect(afterApply.data).toEqual(before.data);
    expect(afterApply.catalog).toEqual(before.catalog);
    expect(await endedByAdmin(client)).toEqual(endedBefore);

    // No ticket data in the copy: the rollback needs no confirmation, and leaves what was there.
    const rolled = preflight(["--rollback", "--db", copy]);
    expect(rolled.code, rolled.stdout).toBe(0);
    expect(await objects009(client)).toEqual([]);
    const afterRollback = await fingerprint(client, before.columns);
    expect(afterRollback.data).toEqual(before.data);
    expect(afterRollback.catalog).toEqual(before.catalog);
    expect(await endedByAdmin(client)).toEqual(endedBefore);

    const again = preflight(["--apply", "--db", copy]);
    expect(again.code, again.stdout).toBe(0);
    expect(await objects009(client)).toEqual(ALL_009);
    expect((await fingerprint(client, before.columns)).data).toEqual(before.data);
  } finally {
    await client.end();
  }
});

test("the preflight's dry run on the main database changes nothing there", async () => {
  const client = await connect(main, true); // read-only session
  try {
    const before = await fingerprint(client);
    const dry = preflight(["--db", main]);
    expect(dry.code, dry.stdout + dry.stderr).toBe(0);
    expect(dry.stdout).not.toContain("[FAIL]");
    expect(dry.stdout).toContain("Nothing was changed.");
    const after = await fingerprint(client, before.columns);
    expect(after.data).toEqual(before.data);
    expect(after.catalog).toEqual(before.catalog);
    expect(await objects009(client)).toEqual([]);
  } finally {
    await client.end();
  }
});
