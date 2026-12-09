#!/usr/bin/env node
/**
 * Database helper for the isolated task-ticketing stack (Phase A).
 *
 * Reads DATABASE_URL from the environment (run with `node --env-file=.env.local`)
 * and targets the scratch database by default, so nothing here ever touches
 * the main database unless a different name is passed explicitly.
 *
 *   node --env-file=.env.local scripts/tickets-db.mjs reset
 *   node --env-file=.env.local scripts/tickets-db.mjs apply migrations/009_task_tickets.sql
 *   node --env-file=.env.local scripts/tickets-db.mjs sql "SELECT count(*) FROM tasks"
 *   node --env-file=.env.local scripts/tickets-db.mjs exec "UPDATE ..."
 *   node --env-file=.env.local scripts/tickets-db.mjs copy-from thirdeye
 *
 * Options: --db <name>   target database (default thirdeye_e2e_tickets)
 *
 * The connection string and credentials are never printed.
 */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Client } = require("pg");

export const DEFAULT_SCRATCH_DB = "thirdeye_e2e_tickets";

export function parseArgs(argv) {
  const args = argv.slice(2);
  let db = DEFAULT_SCRATCH_DB;
  let allowDataLoss = false;
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--db") {
      db = args[++i];
      if (!db) throw new Error("--db needs a database name");
    } else if (args[i] === "--allow-data-loss") {
      allowDataLoss = true;
    } else {
      positional.push(args[i]);
    }
  }
  return { db, command: positional[0], rest: positional.slice(1), allowDataLoss };
}

/** Parses DATABASE_URL into pg connection parameters (never logged). */
export function connectionConfig(url = process.env.DATABASE_URL) {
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

export function clientFor(dbName, url = process.env.DATABASE_URL) {
  const cfg = connectionConfig(url);
  return new Client({ ...cfg, database: dbName });
}

async function main() {
  const { db, command, rest, allowDataLoss } = parseArgs(process.argv);
  if (!command) {
    console.log("usage: tickets-db.mjs [--db name] <reset|apply <file>|sql <statement>|exec <statement>|copy-from <source>>");
    return 2;
  }

  if (command === "reset") {
    if (db === connectionConfig().database) {
      throw new Error("refusing to reset the database named in DATABASE_URL (the main database)");
    }
    const admin = clientFor("postgres");
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS "${db}"`);
    await admin.query(`CREATE DATABASE "${db}"`);
    await admin.end();
    console.log(`reset database ${db}`);
    return 0;
  }

  if (command === "copy-from") {
    const source = rest[0];
    if (!source) throw new Error("copy-from needs a source database name");
    if (db === connectionConfig().database) {
      throw new Error("refusing to overwrite the database named in DATABASE_URL (the main database)");
    }
    const cfg = connectionConfig();
    const env = { ...process.env, PGHOST: cfg.host, PGPORT: String(cfg.port), PGUSER: cfg.user, PGPASSWORD: cfg.password, PGDATABASE: source };
    const dump = spawnSync("pg_dump", ["--no-owner", "--no-privileges", "--format=p", source], { env, encoding: "utf8", maxBuffer: 1024 * 1024 * 512 });
    if (dump.status !== 0) throw new Error(`pg_dump failed: ${(dump.stderr || "").slice(0, 400)}`);
    const admin = clientFor("postgres");
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS "${db}"`);
    await admin.query(`CREATE DATABASE "${db}"`);
    await admin.end();
    const restoreEnv = { ...env, PGDATABASE: db };
    const restore = spawnSync("psql", ["--quiet", "--no-psqlrc", "--set", "ON_ERROR_STOP=1", "-d", db], { env: restoreEnv, input: dump.stdout, encoding: "utf8", maxBuffer: 1024 * 1024 * 512 });
    if (restore.status !== 0) throw new Error(`psql restore failed: ${(restore.stderr || "").slice(0, 400)}`);
    console.log(`copied ${source} -> ${db}`);
    return 0;
  }

  const client = clientFor(db);
  await client.connect();
  try {
    if (command === "apply") {
      const file = rest[0];
      if (!file) throw new Error("apply needs a .sql file path");
      const text = readFileSync(file, "utf8");
      const started = Date.now();
      // A file with its own BEGIN/COMMIT manages its transaction itself.
      const ownTransaction = /^\s*BEGIN\s*;/im.test(text);
      if (allowDataLoss) await client.query(`SET tickets.allow_data_loss = 'on'`);
      if (!ownTransaction) {
        await client.query("BEGIN");
        await client.query(`SET LOCAL search_path = public`);
      }
      try {
        await client.query(text);
        if (!ownTransaction) await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => undefined);
        const detail = e.detail ? ` (${e.detail})` : "";
        let where = "";
        if (e.position) {
          const upto = text.slice(0, Number(e.position) - 1);
          const line = upto.split("\n").length;
          where = ` [line ${line}: ${(text.split("\n")[line - 1] ?? "").trim().slice(0, 120)}]`;
        }
        throw new Error(`migration failed and was rolled back: ${e.message}${detail}${where} [code ${e.code}]`);
      }
      console.log(`applied ${file} to ${db} in ${Date.now() - started} ms`);
      return 0;
    }
    if (command === "apply-as") {
      // Runs a migration file as another role (SET ROLE) inside one
      // transaction: used to prove the migration stops without the privilege
      // to install btree_gist. Exits non-zero on failure, nothing is kept.
      const role = rest[0];
      const file = rest[1];
      if (!role || !file) throw new Error("apply-as needs a role name and a .sql file path");
      const text = readFileSync(file, "utf8").replace(/^\s*BEGIN\s*;/im, "").replace(/COMMIT\s*;?\s*$/, "");
      await client.query("BEGIN");
      try {
        await client.query(`SET LOCAL ROLE "${role.replace(/"/g, '""')}"`);
        await client.query(text);
        await client.query("COMMIT");
        console.log(`applied ${file} to ${db} as role ${role}`);
        return 0;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => undefined);
        console.error(`MIGRATION STOPPED as role ${role} [${e.code}]: ${e.message}`);
        return 3;
      }
    }
    if (command === "sql" || command === "exec") {
      const text = rest.join(" ");
      if (!text) throw new Error(`${command} needs a SQL statement`);
      const res = await client.query(text);
      if (command === "sql") console.log(JSON.stringify(res.rows, null, 2));
      else console.log(`done (rowCount ${res.rowCount ?? "n/a"})`);
      return 0;
    }
    if (command === "probe") {
      // Runs a script that must end in ROLLBACK; prints database notices and
      // the rows of every SELECT in the script.
      const file = rest[0];
      if (!file) throw new Error("probe needs a .sql file path");
      const text = readFileSync(file, "utf8");
      if (!/ROLLBACK\s*;?\s*$/.test(text)) {
        throw new Error("probe scripts must end with ROLLBACK so nothing is kept");
      }
      client.on("notice", (n) => console.log(`NOTICE: ${n.message}`));
      const res = await client.query(text);
      const results = Array.isArray(res) ? res : [res];
      for (const r of results) {
        if (r && Array.isArray(r.rows) && r.rows.length) console.log(JSON.stringify(r.rows, null, 2));
      }
      return 0;
    }
    throw new Error(`unknown command: ${command}`);
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, "/")}`).href) {
  main()
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(`ERROR: ${e.message}`);
      process.exit(1);
    });
}
