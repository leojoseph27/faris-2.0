import type { Pool } from "pg";

/**
 * Kuwait time for scheduling.
 *
 * Every scheduled instant is stored as timestamptz. The Kuwait calendar day
 * and the wall-clock arithmetic (date + time → instant, instant → Kuwait
 * date) are done by PostgreSQL with the IANA zone Asia/Kuwait — never with
 * the server's timezone, never with the browser's timezone and never with a
 * hand-applied UTC offset. Kuwait has no daylight saving, but the zone name
 * is still used so the rule lives in one place.
 */
export const KUWAIT_TZ = "Asia/Kuwait";

/** Anything that can run a query: the pool or a client inside a transaction. */
export type Queryable = Pick<Pool, "query">;

/** SQL expression for the Kuwait calendar day of the current instant. */
export function kuwaitTodaySql(param?: string): string {
  return param ? `(now() AT TIME ZONE ${param})::date` : "(now() AT TIME ZONE 'Asia/Kuwait')::date";
}

/** YYYY-MM-DD of today in Kuwait, decided by the database. */
export async function kuwaitToday(q: Queryable): Promise<string> {
  const res = await q.query(`SELECT (now() AT TIME ZONE $1)::date::text AS day`, [KUWAIT_TZ]);
  return String(res.rows[0].day);
}

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** A real calendar day written as YYYY-MM-DD (years 2000–2099). */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const s = value.trim();
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(s)) return false;
  const time = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(s);
}

export interface ScheduleInput {
  /** Kuwait calendar day, YYYY-MM-DD. */
  date: string;
  /** Kuwait wall-clock start, HH:mm (24 h). */
  startTime: string;
  /** Expected duration in minutes — or give endTime instead. */
  durationMinutes?: number | null;
  /** Kuwait wall-clock end, HH:mm (24 h) — or give durationMinutes instead. */
  endTime?: string | null;
}

export interface ResolvedSchedule {
  start: Date;
  end: Date;
  /** The instant named by endTime, when an end time was given at all. */
  endFromTime: Date | null;
  /** Both instants fall on the same Kuwait calendar day. */
  sameKuwaitDay: boolean;
}

/**
 * Turns a Kuwait wall-clock schedule into instants. The database does the
 * conversion (`AT TIME ZONE 'Asia/Kuwait'`), so the result does not depend on
 * the timezone of the server process.
 *
 * Give a duration, an end time, or both (the caller checks that both agree by
 * comparing `end` with `endFromTime`). Validation of the resulting range is
 * left to the caller; the database CHECK constraints are the final guard.
 */
export async function resolveSchedule(
  q: Queryable,
  input: ScheduleInput,
): Promise<ResolvedSchedule | null> {
  if (!isIsoDate(input.date) || !TIME_RE.test(input.startTime)) return null;
  const endTime = input.endTime ?? null;
  if (endTime != null && !TIME_RE.test(endTime)) return null;
  const duration = input.durationMinutes ?? null;
  if (duration != null && (!Number.isInteger(duration) || duration <= 0)) return null;
  if (duration == null && endTime == null) return null;
  const res = await q.query(
    `WITH s AS (
       SELECT (($1::date + $2::time) AT TIME ZONE $5) AS start_at,
              CASE
                WHEN $3::int IS NOT NULL
                  THEN (($1::date + $2::time) AT TIME ZONE $5) + make_interval(mins => $3::int)
                ELSE (($1::date + $4::time) AT TIME ZONE $5)
              END AS end_at,
              (($1::date + $4::time) AT TIME ZONE $5) AS end_from_time
     )
     SELECT start_at, end_at, end_from_time,
            (start_at AT TIME ZONE $5)::date = (end_at AT TIME ZONE $5)::date AS same_day
     FROM s`,
    [input.date, input.startTime, duration, endTime, KUWAIT_TZ],
  );
  const row = res.rows[0];
  if (!row || !row.start_at || !row.end_at) return null;
  return {
    start: new Date(row.start_at),
    end: new Date(row.end_at),
    endFromTime: row.end_from_time ? new Date(row.end_from_time) : null,
    sameKuwaitDay: Boolean(row.same_day),
  };
}

export type Greeting = "morning" | "afternoon" | "evening" | "night";

/** The hour of day in Kuwait (0–23) for an instant. */
export function kuwaitHour(instant: Date = new Date()): number {
  const text = new Intl.DateTimeFormat("en-GB", {
    timeZone: KUWAIT_TZ,
    hour: "numeric",
    hourCycle: "h23",
  }).format(instant);
  return Number(text);
}

/** Good morning / afternoon / evening / night, by Kuwait local time. */
export function greetingFor(instant: Date = new Date()): Greeting {
  const hour = kuwaitHour(instant);
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 22) return "evening";
  return "night";
}

/** YYYY-MM-DD of an instant in Kuwait (for display only; scheduling uses SQL). */
export function kuwaitDateString(instant: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: KUWAIT_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}
