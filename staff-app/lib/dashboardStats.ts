import pool from "@/lib/db";
import {
  TASK_DEPARTMENT_SQL,
  type DepartmentScope,
} from "@/lib/adminGuard";

/**
 * Dashboard statistics — every number is an SQL aggregate over the whole
 * scope, never a count of rows the frontend happens to have loaded.
 *
 * Scope:
 *   - Superadmin, "All Departments"  → whole organisation, archived history
 *     included (historical reports are part of the organisation's record)
 *   - Superadmin, one department     → that department only
 *   - Department Admin               → always their own department (decided
 *     by the caller's scope, which they cannot influence)
 *
 * Staff counts follow CURRENT membership (users.department_id); task and
 * media counts follow the department each task was started under
 * (tasks.department_id), so a moved member's earlier reports stay with the
 * department they were produced in.
 */

export interface StaffActivityRow {
  staffId: number;
  name: string;
  departmentId: number | null;
  departmentName: string | null;
  removed: boolean;
  tasksTotal: number;
  tasksCompleted: number;
  tasksActive: number;
  lastTaskAt: string | null;
  lastTaskNumber: string | null;
  totalDurationSec: number;
  onTask: boolean;
}

export interface DepartmentStatRow {
  id: number;
  name: string;
  status: "active" | "archived";
  staff: number;
  admins: number;
  tasksTotal: number;
  tasksCompleted: number;
  tasksActive: number;
  lastTaskAt: string | null;
}

export interface DashboardStats {
  scope: { all: boolean; departmentId: number | null; departmentName: string | null };
  staff: { total: number; active: number; removed: number; onTask: number };
  tasks: {
    total: number;
    completed: number;
    active: number;
    totalDurationSec: number;
    avgDurationSec: number;
    longestDurationSec: number;
  };
  media: { photos: number; videos: number; audio: number; transcribed: number };
  /** Tasks started per local day, oldest first (last `days` days). */
  daily: { date: string; tasks: number; completed: number }[];
  activity: StaffActivityRow[];
  departments: DepartmentStatRow[];
}

export const DAILY_DAYS = 14;
/** Maximum accepted UTC offset, in minutes (UTC+14). */
const MAX_TZ_OFFSET = 14 * 60;

function num(v: unknown): number {
  return v == null ? 0 : Number(v);
}

export async function getDashboardStats(
  scope: DepartmentScope,
  tzOffsetMinutes = 0,
): Promise<DashboardStats> {
  const tz = Math.max(-MAX_TZ_OFFSET, Math.min(MAX_TZ_OFFSET, Math.round(tzOffsetMinutes) || 0));
  const params: number[] = [];
  let staffFilter = "";
  let taskFilter = "";
  let deptFilter = "";
  if (!scope.all) {
    params.push(scope.departmentId);
    staffFilter = " AND u.department_id = $1";
    taskFilter = ` AND ${TASK_DEPARTMENT_SQL} = $1`;
    deptFilter = " AND d.id = $1";
  }

  // The scope's name is read together with the statistics (one round trip).
  const [scopeRes, staffRes, taskRes, mediaRes, dailyRes, activityRes, deptRes] = await Promise.all([
    scope.all
      ? Promise.resolve({ rows: [] as Record<string, unknown>[] })
      : pool.query(`SELECT id, name FROM departments WHERE id = $1`, [scope.departmentId]),
    pool.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE u.removed_at IS NULL)::int AS not_removed,
              count(*) FILTER (WHERE u.removed_at IS NULL AND d.status = 'active')::int AS active
       FROM users u LEFT JOIN departments d ON d.id = u.department_id
       WHERE u.role = 'labor'${staffFilter}`,
      params,
    ),
    pool.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE t.status = 'completed')::int AS completed,
              count(*) FILTER (WHERE t.status = 'active')::int AS active,
              count(DISTINCT t.labor_id) FILTER (WHERE t.status = 'active')::int AS on_task,
              COALESCE(sum(extract(epoch FROM (COALESCE(t.end_time, now()) - t.start_time))), 0)::bigint AS total_secs,
              COALESCE(avg(extract(epoch FROM (t.end_time - t.start_time)))
                       FILTER (WHERE t.status = 'completed'), 0)::bigint AS avg_secs,
              COALESCE(max(extract(epoch FROM (t.end_time - t.start_time)))
                       FILTER (WHERE t.status = 'completed'), 0)::bigint AS longest_secs
       FROM tasks t JOIN users u ON u.id = t.labor_id
       WHERE true${taskFilter}`,
      params,
    ),
    pool.query(
      `SELECT
         (SELECT count(*)::int FROM attachments a
           JOIN tasks t ON t.id = a.task_id JOIN users u ON u.id = t.labor_id
           WHERE a.file_type = 'photo'${taskFilter}) AS photos,
         (SELECT count(*)::int FROM attachments a
           JOIN tasks t ON t.id = a.task_id JOIN users u ON u.id = t.labor_id
           WHERE a.file_type = 'video'${taskFilter}) AS videos,
         (SELECT count(*)::int FROM audio_logs al
           JOIN tasks t ON t.id = al.task_id JOIN users u ON u.id = t.labor_id
           WHERE true${taskFilter}) AS audio,
         (SELECT count(*)::int FROM audio_logs al
           JOIN tasks t ON t.id = al.task_id JOIN users u ON u.id = t.labor_id
           WHERE (COALESCE(al.raw_transcript, '') <> ''
              OR COALESCE(al.english_translation, '') <> ''
              OR COALESCE(al.arabic_translation, '') <> '')${taskFilter}) AS transcribed`,
      params,
    ),
    pool.query(
      // Bucket by the viewer's local day: shift by the browser's UTC offset.
      // `AT TIME ZONE 'UTC'` makes the arithmetic independent of the database
      // session's TimeZone (date_trunc on a timestamptz would otherwise use it).
      `SELECT to_char(date_trunc('day', t.start_time AT TIME ZONE 'UTC' + make_interval(mins => $${params.length + 1})), 'YYYY-MM-DD') AS day,
              count(*)::int AS tasks,
              count(*) FILTER (WHERE t.status = 'completed')::int AS completed
       FROM tasks t JOIN users u ON u.id = t.labor_id
       WHERE t.start_time >= (
               (date_trunc('day', now() AT TIME ZONE 'UTC' + make_interval(mins => $${params.length + 1}))
                  - make_interval(days => $${params.length + 2})
                  - make_interval(mins => $${params.length + 1}))
               AT TIME ZONE 'UTC'
             )${taskFilter}
       GROUP BY 1 ORDER BY 1`,
      [...params, tz, DAILY_DAYS - 1],
    ),
    pool.query(
      `SELECT u.id, u.name, u.department_id, d.name AS department_name,
              u.removed_at IS NOT NULL AS removed,
              count(t.id)::int AS tasks_total,
              count(t.id) FILTER (WHERE t.status = 'completed')::int AS tasks_completed,
              count(t.id) FILTER (WHERE t.status = 'active')::int AS tasks_active,
              max(t.start_time) AS last_task_at,
              COALESCE(sum(extract(epoch FROM (COALESCE(t.end_time, now()) - t.start_time))), 0)::bigint AS duration_secs
       FROM users u
       LEFT JOIN departments d ON d.id = u.department_id
       LEFT JOIN tasks t ON t.labor_id = u.id${
         scope.all ? "" : ` AND ${TASK_DEPARTMENT_SQL} = $1`
       }
       WHERE u.role = 'labor' AND u.removed_at IS NULL${staffFilter}
       GROUP BY u.id, d.name
       ORDER BY max(t.start_time) DESC NULLS LAST, lower(u.name)
       LIMIT 8`,
      params,
    ),
    pool.query(
      `SELECT d.id, d.name, d.status,
         (SELECT count(*)::int FROM users
           WHERE role = 'labor' AND removed_at IS NULL AND department_id = d.id) AS staff,
         (SELECT count(*)::int FROM users
           WHERE role = 'admin' AND is_active AND department_id = d.id) AS admins,
         (SELECT count(*)::int FROM tasks t JOIN users u ON u.id = t.labor_id
           WHERE ${TASK_DEPARTMENT_SQL} = d.id) AS tasks_total,
         (SELECT count(*)::int FROM tasks t JOIN users u ON u.id = t.labor_id
           WHERE ${TASK_DEPARTMENT_SQL} = d.id AND t.status = 'completed') AS tasks_completed,
         (SELECT count(*)::int FROM tasks t JOIN users u ON u.id = t.labor_id
           WHERE ${TASK_DEPARTMENT_SQL} = d.id AND t.status = 'active') AS tasks_active,
         (SELECT max(t.start_time) FROM tasks t JOIN users u ON u.id = t.labor_id
           WHERE ${TASK_DEPARTMENT_SQL} = d.id) AS last_task_at
       FROM departments d
       WHERE true${deptFilter}
       ORDER BY (d.status = 'active') DESC, tasks_total DESC, lower(d.name)`,
      params,
    ),
  ]);

  // Fill the days that had no tasks so the chart has a continuous axis.
  // Bucket keys are LOCAL calendar dates (the same strings the SQL buckets
  // produce), so the label is read from the instant shifted back by tz.
  const byDay = new Map<string, { tasks: number; completed: number }>();
  const scopeName = scope.all
    ? null
    : scopeRes.rows[0]
      ? String(scopeRes.rows[0].name)
      : null;

  for (const r of dailyRes.rows) {
    byDay.set(String(r.day), { tasks: num(r.tasks), completed: num(r.completed) });
  }
  const daily: DashboardStats["daily"] = [];
  const tzMs = tz * 60_000;
  // Local midnight today, as a UTC instant: read "now" on the viewer's
  // wall clock, drop the time of day, and move back to UTC.
  const localNow = new Date(Date.now() + tzMs);
  localNow.setUTCHours(0, 0, 0, 0);
  const cursor = new Date(localNow.getTime() - tzMs);
  cursor.setUTCDate(cursor.getUTCDate() - (DAILY_DAYS - 1));
  for (let i = 0; i < DAILY_DAYS; i++) {
    const key = new Date(cursor.getTime() + tzMs).toISOString().slice(0, 10);
    daily.push({ date: key, ...(byDay.get(key) ?? { tasks: 0, completed: 0 }) });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  // The most recent task number per listed member (for the activity rows).
  const memberIds = activityRes.rows.map((r) => Number(r.id));
  const lastNumbers = new Map<number, string>();
  if (memberIds.length) {
    const lnParams: unknown[] = [memberIds];
    const lnScope = scope.all ? "" : ` AND ${TASK_DEPARTMENT_SQL} = $2`;
    if (!scope.all) lnParams.push(scope.departmentId);
    const ln = await pool.query(
      `SELECT DISTINCT ON (t.labor_id) t.labor_id, t.task_number
       FROM tasks t JOIN users u ON u.id = t.labor_id
       WHERE t.labor_id = ANY($1)${lnScope}
       ORDER BY t.labor_id, t.start_time DESC`,
      lnParams,
    );
    for (const r of ln.rows) lastNumbers.set(Number(r.labor_id), String(r.task_number ?? ""));
  }

  return {
    scope: {
      all: scope.all,
      departmentId: scope.all ? null : scope.departmentId,
      departmentName: scopeName,
    },
    staff: {
      total: num(staffRes.rows[0].total),
      active: num(staffRes.rows[0].active),
      removed: num(staffRes.rows[0].total) - num(staffRes.rows[0].not_removed),
      onTask: num(taskRes.rows[0].on_task),
    },
    tasks: {
      total: num(taskRes.rows[0].total),
      completed: num(taskRes.rows[0].completed),
      active: num(taskRes.rows[0].active),
      totalDurationSec: num(taskRes.rows[0].total_secs),
      avgDurationSec: num(taskRes.rows[0].avg_secs),
      longestDurationSec: num(taskRes.rows[0].longest_secs),
    },
    media: {
      photos: num(mediaRes.rows[0].photos),
      videos: num(mediaRes.rows[0].videos),
      audio: num(mediaRes.rows[0].audio),
      transcribed: num(mediaRes.rows[0].transcribed),
    },
    daily,
    activity: activityRes.rows.map((r) => ({
      staffId: Number(r.id),
      name: String(r.name),
      departmentId: r.department_id == null ? null : Number(r.department_id),
      departmentName: r.department_name == null ? null : String(r.department_name),
      removed: Boolean(r.removed),
      tasksTotal: num(r.tasks_total),
      tasksCompleted: num(r.tasks_completed),
      tasksActive: num(r.tasks_active),
      lastTaskAt: r.last_task_at ? new Date(r.last_task_at).toISOString() : null,
      lastTaskNumber: lastNumbers.get(Number(r.id)) || null,
      totalDurationSec: num(r.duration_secs),
      onTask: num(r.tasks_active) > 0,
    })),
    departments: deptRes.rows.map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      status: r.status === "archived" ? "archived" : "active",
      staff: num(r.staff),
      admins: num(r.admins),
      tasksTotal: num(r.tasks_total),
      tasksCompleted: num(r.tasks_completed),
      tasksActive: num(r.tasks_active),
      lastTaskAt: r.last_task_at ? new Date(r.last_task_at).toISOString() : null,
    })),
  };
}
