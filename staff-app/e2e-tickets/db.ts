import { createHash, randomBytes } from "node:crypto";
import { Client } from "pg";
import { SCRATCH_DB, scratchDatabaseUrl } from "./env";

/**
 * Direct access to the scratch database for the tests: arranging scenarios
 * (times, accounts) and checking what the server really stored. Every
 * function refuses to run against any database other than the scratch one.
 */

function connect(): Client {
  const url = new URL(scratchDatabaseUrl());
  if (url.pathname.replace(/^\//, "") !== SCRATCH_DB) {
    throw new Error(`refusing to connect: the URL does not name the scratch database ${SCRATCH_DB}`);
  }
  const sslMode = url.searchParams.get("sslmode");
  const ssl =
    sslMode && sslMode !== "disable" && sslMode !== "prefer" ? { rejectUnauthorized: false } : undefined;
  return new Client({ connectionString: url.toString(), ssl });
}

export async function withDb<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = connect();
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export type Row = Record<string, unknown>;

/** A second, independent connection — for tests that hold two transactions open at once. */
export async function openClient(): Promise<Client> {
  const client = connect();
  await client.connect();
  return client;
}

export function rows<T extends Row = Row>(text: string, params: unknown[] = []): Promise<T[]> {
  return withDb(async (c) => (await c.query(text, params)).rows as T[]);
}

export function row<T extends Row = Row>(text: string, params: unknown[] = []): Promise<T | null> {
  return rows<T>(text, params).then((r) => r[0] ?? null);
}

export function exec(text: string, params: unknown[] = []): Promise<number> {
  return withDb(async (c) => (await c.query(text, params)).rowCount ?? 0);
}

/** A whole SQL file in one transaction (used to build the schema of a fresh scratch database). */
export async function applyFile(file: string, read: (f: string) => string): Promise<void> {
  const text = read(file);
  await withDb(async (c) => {
    const ownTransaction = /^\s*BEGIN\s*;/im.test(text);
    if (!ownTransaction) await c.query("BEGIN");
    await c.query(`SET LOCAL search_path = public`);
    try {
      await c.query(text);
      if (!ownTransaction) await c.query("COMMIT");
    } catch (e) {
      if (!ownTransaction) await c.query("ROLLBACK").catch(() => undefined);
      throw e;
    }
  });
}

/* ------------------------------------------------------------------ */
/* Face-verification tokens                                            */
/* ------------------------------------------------------------------ */

export function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Creates a verification token exactly as a successful face verification
 * would (the route that issues them is wired in Phase B): only the hash is
 * stored, the clear value is returned for the request.
 */
export async function issueFaceToken(
  userId: number,
  purpose: "check_in" | "task_start",
  options: { expiresInSec?: number; used?: boolean } = {},
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await exec(
    // The server consumes a combined PIN + face authorization (staff_verifications).
    `INSERT INTO staff_verifications (token_hash, user_id, purpose, pin_ok, face_ok, expires_at, used_at)
     VALUES ($1, $2, $3, TRUE, TRUE, now() + make_interval(secs => $4), CASE WHEN $5 THEN now() ELSE NULL END)`,
    [sha256(token), userId, purpose, options.expiresInSec ?? 600, Boolean(options.used)],
  );
  return token;
}

/* ------------------------------------------------------------------ */
/* Kuwait calendar helpers (decided by the database, like the server)   */
/* ------------------------------------------------------------------ */

export async function kuwaitToday(): Promise<string> {
  const r = await row<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Asia/Kuwait')::date)::text AS d`);
  return r!.d;
}

/** A Kuwait calendar day relative to today, YYYY-MM-DD. */
export async function kuwaitDay(offsetDays: number): Promise<string> {
  const r = await row<{ d: string }>(
    `SELECT (((now() AT TIME ZONE 'Asia/Kuwait')::date + $1::int))::text AS d`,
    [offsetDays],
  );
  return r!.d;
}

/** Instants of a Kuwait wall-clock range on a Kuwait day. */
export async function kuwaitInstants(date: string, start: string, end: string): Promise<{ start: Date; end: Date }> {
  const r = await row<{ s: Date; e: Date }>(
    `SELECT (($1::date + $2::time) AT TIME ZONE 'Asia/Kuwait') AS s,
            (($1::date + $3::time) AT TIME ZONE 'Asia/Kuwait') AS e`,
    [date, start, end],
  );
  return { start: r!.s, end: r!.e };
}

/** Current Kuwait wall-clock time, HH:mm. */
export async function kuwaitNow(): Promise<string> {
  const r = await row<{ t: string }>(`SELECT to_char(now() AT TIME ZONE 'Asia/Kuwait', 'HH24:MI') AS t`);
  return r!.t;
}

/** A Kuwait wall-clock time a number of minutes before now, HH:mm. */
export async function kuwaitMinutesAgo(minutes: number): Promise<string> {
  const r = await row<{ t: string }>(
    `SELECT to_char((now() AT TIME ZONE 'Asia/Kuwait') - make_interval(mins => $1), 'HH24:MI') AS t`,
    [minutes],
  );
  return r!.t;
}

/** A Kuwait wall-clock time a number of minutes after now, HH:mm. */
export async function kuwaitMinutesAhead(minutes: number): Promise<string> {
  return kuwaitMinutesAgo(-minutes);
}

/** How many minutes of the current Kuwait day have passed. */
export async function kuwaitMinuteOfDay(): Promise<number> {
  const r = await row<{ m: string }>(
    `SELECT extract(epoch from ((now() AT TIME ZONE 'Asia/Kuwait')::time - time '00:00'))::int::text AS m`,
  );
  return Number(r!.m) / 60;
}

/* ------------------------------------------------------------------ */
/* Lookups                                                             */
/* ------------------------------------------------------------------ */

export async function userIdByName(name: string): Promise<number> {
  const r = await row<{ id: string }>(`SELECT id FROM users WHERE name = $1`, [name]);
  if (!r) throw new Error(`no user named ${name}`);
  return Number(r.id);
}

export async function departmentIdByName(name: string): Promise<number> {
  const r = await row<{ id: string }>(`SELECT id FROM departments WHERE name = $1`, [name]);
  if (!r) throw new Error(`no department named ${name}`);
  return Number(r.id);
}

export async function ticketById(id: number): Promise<Row | null> {
  return row(`SELECT * FROM task_tickets WHERE id = $1`, [id]);
}

export async function eventsOf(ticketId: number): Promise<Row[]> {
  return rows(
    `SELECT id, event_type, actor_id, actor_role, previous, next, created_at
     FROM task_ticket_events WHERE ticket_id = $1 ORDER BY id`,
    [ticketId],
  );
}

/**
 * Moves a ticket in time directly in the database, to arrange a scenario
 * (the scheduled time of a real ticket is only changed through the API).
 * Respects every database rule: a collision raises.
 */
export async function moveTicket(ticketId: number, date: string, start: string, end: string): Promise<void> {
  const { start: s, end: e } = await kuwaitInstants(date, start, end);
  await exec(
    `UPDATE task_tickets SET scheduled_start = $2, scheduled_end = $3 WHERE id = $1`,
    [ticketId, s, e],
  );
}
