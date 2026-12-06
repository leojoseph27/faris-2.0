#!/usr/bin/env node
/**
 * Migration preflight for migration 009 (daily task tickets).
 *
 *   node --env-file=.env.local scripts/migrate-preflight.mjs                 # report + dry run
 *   node --env-file=.env.local scripts/migrate-preflight.mjs --apply         # really apply 009
 *   node --env-file=.env.local scripts/migrate-preflight.mjs --rollback      # dev rollback (guarded)
 *   node --env-file=.env.local scripts/migrate-preflight.mjs --rollback --allow-data-loss
 *
 * Options
 *   --db <name>          database to check (default: the one in DATABASE_URL)
 *   --apply              apply migration 009 after a clean preflight
 *   --rollback           run 009_task_tickets_down.sql (development only)
 *   --allow-data-loss    confirm that ticket data may be lost in a rollback
 *
 * What it reports (nothing is printed from the connection string):
 *   - server version and whether the connection looks like a connection pooler
 *   - the footprint of migrations 002–009 in the actual schema
 *   - schema drift: expected tables/columns missing, unexpected extras
 *   - whether THIS role can install btree_gist; if not, it stops and says what
 *     permission is required (there is no application-only overlap fallback)
 *   - whether THIS role owns the tables 009 alters, and can read tasks
 *   - members with more than one active task (would block the new unique index)
 *   - a dry run of 009 inside a rolled-back transaction, applied twice in a
 *     row to prove re-running it is harmless
 *
 * Production migrations are never applied by a development or test command:
 * --apply has to be passed explicitly.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Client } = require("pg");

const here = path.dirname(fileURLToPath(import.meta.url));
const UP = path.join(here, "..", "migrations", "009_task_tickets.sql");
const DOWN = path.join(here, "..", "migrations", "009_task_tickets_down.sql");

const FAIL = "FAIL";
const WARN = "WARN";
const OK = "OK";

function parseArgs(argv) {
  const args = argv.slice(2);
  const out = { db: null, apply: false, rollback: false, allowDataLoss: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--db") out.db = args[++i];
    else if (args[i] === "--apply") out.apply = true;
    else if (args[i] === "--rollback") out.rollback = true;
    else if (args[i] === "--allow-data-loss") out.allowDataLoss = true;
    else throw new Error(`unknown option: ${args[i]}`);
  }
  return out;
}

function connectionConfig(url = process.env.DATABASE_URL) {
  if (!url) throw new Error("DATABASE_URL is not set");
  const u = new URL(url);
  const sslMode = u.searchParams.get("sslmode");
  return {
    host: u.hostname,
    port: Number(u.port || 5432),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, "") || "postgres",
    ssl: sslMode && sslMode !== "disable" && sslMode !== "prefer" ? { rejectUnauthorized: false } : undefined,
  };
}

/*
 * Existence is read from the system catalog, not information_schema: that
 * view shows a role only what it has privileges on, so an unprivileged
 * migration role would see every table as missing.
 */
const inPublic = "n.nspname = 'public'";
const tableExists = (table) =>
  `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${inPublic} AND c.relname = '${table}' AND c.relkind IN ('r', 'p')`;
const columnExists = (table, column) =>
  `SELECT count(*)::int AS n FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE ${inPublic} AND c.relname = '${table}' AND a.attname = '${column}' AND a.attnum > 0 AND NOT a.attisdropped`;

/** Each migration is recognised by an object only that migration creates. */
const FOOTPRINT = [
  ["002_face_media.sql", columnExists("users", "face_images")],
  ["003_admin_auth.sql", columnExists("users", "email")],
  ["004_heartbeats.sql", columnExists("tasks", "last_heartbeat_at")],
  ["005_staff_removal.sql", columnExists("users", "removed_at")],
  ["006_task_number.sql", columnExists("tasks", "task_number")],
  ["007_departments_superadmin.sql", tableExists("departments")],
  ["008_superadmin_task_stop.sql", columnExists("tasks", "ended_by_admin_id")],
  ["009_task_tickets.sql", "SELECT count(*)::int AS n FROM pg_constraint WHERE conname='task_tickets_no_overlap'"],
];

/** The tables 009 adds a column, a constraint or an index to: their owner (or a superuser) must run it. */
const ALTERED_TABLES = ["users", "tasks", "attachments", "audio_logs"];

const NEW_TABLES = ["task_tickets", "task_ticket_counters", "task_ticket_events", "staff_checkins", "staff_face_verifications"];
const listIn = (names) => names.map((n) => `'${n}'`).join(", ");

/** What 009 relies on. Anything missing is drift that must be understood first. */
const EXPECTED_TABLES = ["users", "tasks", "attachments", "audio_logs", "departments", "audit_logs"];
const EXPECTED_COLUMNS = {
  users: ["id", "name", "role", "department_id", "is_active", "removed_at", "photo_path", "face_images"],
  tasks: ["id", "labor_id", "status", "start_time", "end_time", "task_number", "department_id", "ended_by_admin_id"],
  attachments: ["id", "task_id", "file_path", "file_type", "optimized_path"],
  audio_logs: ["id", "task_id", "audio_file_path"],
  departments: ["id", "name", "status"],
};

class Report {
  constructor() {
    this.blockers = 0;
    this.warnings = 0;
  }
  line(status, text) {
    if (status === FAIL) this.blockers++;
    if (status === WARN) this.warnings++;
    console.log(`[${status}] ${text}`);
  }
}

async function run(client, sql, params = []) {
  return client.query(sql, params);
}

async function main() {
  const opts = parseArgs(process.argv);
  const cfg = connectionConfig();
  const db = opts.db || cfg.database;
  const report = new Report();

  const client = new Client({ ...cfg, database: db });
  await client.connect();
  try {
    console.log(`== Migration preflight for 009_task_tickets.sql ==`);
    console.log(`database: ${db}`);

    // --- server -----------------------------------------------------------
    const v = (await run(client, "SELECT version() AS v, current_setting('TimeZone') AS tz")).rows[0];
    const m = /PostgreSQL ([0-9.]+)/.exec(v.v);
    const major = Number((m ? m[1] : "0").split(".")[0]);
    report.line(major >= 13 ? OK : FAIL, `server ${m ? m[1] : v.v} (generated columns need 9.x, EXCLUDE needs 9.x; btree_gist trusted from 13)`);

    const host = cfg.host.toLowerCase();
    const looksPooled = host.includes("pooler") || host.includes("-pooler") || cfg.port === 6543 || cfg.port === 6432;
    report.line(looksPooled ? WARN : OK, looksPooled
      ? "the connection looks like a connection pooler; run the migration on the direct (unpooled) endpoint if DDL is refused"
      : "the connection does not look like a connection pooler");

    // --- migration footprint ---------------------------------------------
    console.log("-- migration footprint (from the actual schema) --");
    let previous = true;
    for (const [file, sql] of FOOTPRINT) {
      const n = (await run(client, sql)).rows[0].n;
      const present = Number(n) > 0;
      if (!present) previous = false;
      report.line(present ? OK : (previous ? FAIL : WARN), `${file}: ${present ? "applied" : "NOT applied"}`);
    }
    const has009 = Number((await run(client, FOOTPRINT[FOOTPRINT.length - 1][1])).rows[0].n) > 0;

    // --- schema drift -----------------------------------------------------
    console.log("-- schema drift --");
    const tables = (await run(client, `SELECT c.relname AS table_name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${inPublic} AND c.relkind IN ('r', 'p')`)).rows.map((r) => r.table_name);
    for (const t of EXPECTED_TABLES) {
      if (!tables.includes(t)) report.line(FAIL, `expected table ${t} is missing`);
    }
    const newTables = NEW_TABLES;
    for (const t of newTables) {
      if (tables.includes(t) && !has009) report.line(FAIL, `table ${t} exists without the 009 constraint — partial or foreign state, resolve by hand`);
    }
    for (const [table, cols] of Object.entries(EXPECTED_COLUMNS)) {
      if (!tables.includes(table)) continue;
      const live = (await run(client, `SELECT a.attname AS column_name FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE ${inPublic} AND c.relname = $1 AND a.attnum > 0 AND NOT a.attisdropped`, [table])).rows.map((r) => r.column_name);
      for (const c of cols) if (!live.includes(c)) report.line(FAIL, `expected column ${table}.${c} is missing`);
    }
    const tasksStatus = (await run(client, `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname='tasks_status_check' AND conrelid='public.tasks'::regclass`)).rows[0];
    if (tasksStatus && !/completed/.test(tasksStatus.def)) report.line(WARN, "tasks.status has an unexpected CHECK definition");
    report.line(OK, "schema compared with what 009 relies on (tables and columns)");

    // --- extension and the role's right to install it ---------------------
    console.log("-- btree_gist --");
    const ext = (await run(client, "SELECT default_version, installed_version FROM pg_available_extensions WHERE name='btree_gist'")).rows[0];
    // pg_roles lost its rolsuper column in PostgreSQL 18, and pg_authid is
    // closed to everybody but superusers — exactly the roles this check is
    // for. The session reports whether it is a superuser; no catalog is read.
    const role = (await run(client, `SELECT current_user AS name,
        current_setting('is_superuser', true) = 'on' AS rolsuper,
        has_database_privilege(current_user, current_database(), 'CREATE') AS can_create_in_db,
        (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) AS db_owner`)).rows[0];
    const installed = Boolean(ext && ext.installed_version);
    const canInstall = role.rolsuper || role.name === role.db_owner || role.can_create_in_db;
    report.line(ext ? OK : FAIL, ext ? `btree_gist available on this server (version ${ext.default_version}${installed ? `, installed ${ext.installed_version}` : ", not installed"})` : "btree_gist is not available on this server");
    report.line(canInstall ? OK : FAIL, `migration role can ${canInstall ? "" : "NOT "}install it (superuser: ${role.rolsuper}, database owner: ${role.name === role.db_owner}, CREATE on database: ${role.can_create_in_db})`);
    if (!installed && (!ext || !canInstall)) {
      report.line(FAIL, "STOP: the exclusion constraint cannot be created. Required: run the migration as a superuser or the database owner, or grant the role CREATE on the database (GRANT CREATE ON DATABASE <db> TO <role>;). There is no application-only overlap fallback.");
    }

    // --- ownership of the tables 009 alters --------------------------------
    console.log("-- ownership of the tables 009 alters --");
    const owners = (await run(client, `SELECT c.relname AS name, pg_get_userbyid(c.relowner) AS owner
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE ${inPublic} AND c.relkind IN ('r', 'p') AND c.relname = ANY($1::text[])`, [ALTERED_TABLES])).rows;
    const found = new Set(owners.map((t) => t.name));
    const foreign = ALTERED_TABLES.map((name) => owners.find((t) => t.name === name)).filter((t) => t && !role.rolsuper && t.owner !== role.name);
    const missing = ALTERED_TABLES.filter((t) => !found.has(t));
    report.line(
      foreign.length ? FAIL : OK,
      foreign.length
        ? `this role does not own ${foreign.map((t) => `${t.name} (owner: ${t.owner})`).join(", ")}: adding a column, a constraint or an index needs the table's owner or a superuser`
        : `this role owns every table 009 alters (${found.size} of ${ALTERED_TABLES.length}${missing.length ? `; missing: ${missing.join(", ")}` : ""})`,
    );

    // --- active tasks -----------------------------------------------------
    console.log("-- active tasks --");
    let dups = [];
    let readable = true;
    try {
      dups = (await run(client, "SELECT labor_id::int, count(*)::int AS n FROM tasks WHERE status='active' GROUP BY labor_id HAVING count(*) > 1")).rows;
    } catch (e) {
      readable = false;
      report.line(FAIL, `this role cannot read tasks (${e.message}): it could not create the index on tasks either — run the migration as the owner of the tables or as a superuser`);
    }
    if (readable) report.line(dups.length ? FAIL : OK, dups.length
      ? `${dups.length} member(s) have more than one active task: ${dups.map((d) => `user ${d.labor_id} (${d.n})`).join(", ")} — the new unique index cannot be created until a human resolves these rows`
      : "no member has more than one active task");
    const active = readable ? Number((await run(client, "SELECT count(*) AS n FROM tasks WHERE status='active'")).rows[0].n) : null;
    if (active !== null) report.line(OK, `${active} active task(s) in the database (kept as they are; never auto-completed)`);

    // --- dry run ----------------------------------------------------------
    console.log("-- dry run of 009 (rolled back; applied twice to prove it is re-runnable) --");
    const up = readFileSync(UP, "utf8");
    const body = up.replace(/^\s*BEGIN\s*;/im, "").replace(/COMMIT\s*;?\s*$/, "");
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL search_path = public");
      await client.query(body);
      await client.query(body);
      const probes = (await run(client, `SELECT
          (SELECT count(*)::int FROM pg_constraint WHERE conname='task_tickets_no_overlap') AS exclusion,
          (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE ${inPublic} AND c.relkind IN ('r', 'p') AND c.relname IN (${listIn(NEW_TABLES)})) AS new_tables,
          (${columnExists("tasks", "ended_by_admin_id")}) AS col008`)).rows[0];
      report.line(probes.exclusion === 1 && probes.new_tables === 5 && probes.col008 === 1 ? OK : FAIL,
        `after the dry run: exclusion constraint ${probes.exclusion}, new tables ${probes.new_tables}/5, ended_by_admin_id still present ${probes.col008}`);
    } catch (e) {
      report.line(FAIL, `dry run failed (nothing was changed): ${e.message}${e.hint ? ` — ${e.hint}` : ""} [${e.code}]`);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
    }

    if (has009) report.line(WARN, "009 is already applied in this database; --apply would re-run it (it is idempotent)");

    // --- actions ----------------------------------------------------------
    if (opts.rollback) {
      if (report.blockers && !opts.allowDataLoss) {
        console.log("\nRollback NOT run: fix the failures above first.");
        return 2;
      }
      console.log("-- rollback (development only) --");
      if (opts.allowDataLoss) await client.query(`SET tickets.allow_data_loss = 'on'`);
      const down = readFileSync(DOWN, "utf8").replace(/^\s*BEGIN\s*;/im, "").replace(/COMMIT\s*;?\s*$/, "");
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL search_path = public");
        await client.query(down);
        await client.query("COMMIT");
        const left = Number((await run(client, `SELECT count(*) AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${inPublic} AND c.relkind IN ('r', 'p') AND c.relname IN (${listIn(NEW_TABLES)})`)).rows[0].n);
        const col008 = Number((await run(client, columnExists("tasks", "ended_by_admin_id"))).rows[0].n);
        console.log(`rollback applied: 009 tables remaining ${left}, tasks.ended_by_admin_id still present ${col008}`);
        return left === 0 && col008 === 1 ? 0 : 2;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => undefined);
        console.log(`\nRollback refused or failed, nothing was changed: ${e.message}`);
        if (!opts.allowDataLoss) console.log("If the ticket data really may be lost, re-run with --allow-data-loss.");
        return 2;
      }
    }

    if (opts.apply) {
      if (report.blockers) {
        console.log(`\nNOT applied: ${report.blockers} blocker(s) above must be resolved first.`);
        return 2;
      }
      await client.query("BEGIN");
      try {
        await client.query(up.replace(/^\s*BEGIN\s*;/im, "").replace(/COMMIT\s*;?\s*$/, ""));
        await client.query("COMMIT");
        console.log("\nMigration 009 applied.");
        return 0;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => undefined);
        console.log(`\nMigration 009 failed and was rolled back: ${e.message}`);
        return 2;
      }
    }

    console.log(`\nPreflight finished: ${report.blockers} blocker(s), ${report.warnings} warning(s). Nothing was changed.`);
    return report.blockers ? 2 : 0;
  } finally {
    await client.end();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(`ERROR: ${e.message}`);
    process.exit(1);
  });
