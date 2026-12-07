import pool from "@/lib/db";
import type { PoolClient } from "pg";

/**
 * Device connectivity heartbeats.
 *
 * Staff phones POST /api/tasks/[id]/heartbeat every HEARTBEAT_INTERVAL_SECS
 * while a task is active. If nothing arrives for OFFLINE_THRESHOLD_SECS the
 * device is considered offline:
 *   - went_offline is recorded when the expiry is detected (dashboard poll),
 *     idempotently — exactly one open event per outage.
 *   - came_online is recorded when the next heartbeat arrives; duration_secs
 *     is measured offline_since → reconnect heartbeat, never from detection
 *     time.
 *
 * Everything runs in a transaction with the task row locked (FOR UPDATE)
 * so concurrent heartbeats/polls can never duplicate or split events.
 * A task with last_heartbeat_at NULL has never been online and is never
 * marked offline. Completion while offline leaves the went_offline event
 * open — completion never synthesises or closes events.
 *
 * Connectivity interruptions are informational: they record that the
 * device lost its internet connection, not that the staff member stopped
 * working. The task timer is independent of connectivity.
 */

export const OFFLINE_THRESHOLD_SECS = 120;
export const HEARTBEAT_INTERVAL_SECS = 30;

export type HeartbeatFailure =
  | { ok: true; lastHeartbeatAt: string }
  | { ok: false; reason: "not_found" | "not_active" }
  | { ok: false; reason: "error"; message: string };

/**
 * The open (unclosed) went_offline event for a task, if any — i.e. the
 * latest went_offline with no later came_online. Caller must hold the
 * task row lock.
 */
async function openOfflineEvent(client: PoolClient, taskId: number) {
  const res = await client.query(
    `SELECT e.id, e.offline_since
     FROM task_connectivity_events e
     WHERE e.task_id = $1
       AND e.event = 'went_offline'
       AND NOT EXISTS (
         SELECT 1 FROM task_connectivity_events c
         WHERE c.task_id = e.task_id
           AND c.event = 'came_online'
           AND c.detected_at > e.detected_at
       )
     ORDER BY e.detected_at DESC
     LIMIT 1`,
    [taskId],
  );
  return res.rows[0] ?? null;
}

/**
 * Records a heartbeat for an active task. Rejects missing tasks (404
 * semantics) and tasks that are no longer active (409 semantics) — no
 * connectivity events are ever created for inactive tasks. Pairs a
 * came_online with any open went_offline, measuring the duration from
 * offline_since to this reconnect heartbeat.
 */
export async function recordHeartbeat(taskId: number): Promise<HeartbeatFailure> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Lock the task row before checking or inserting any events.
    const task = await client.query(
      `SELECT id, status FROM tasks WHERE id = $1 FOR UPDATE`,
      [taskId],
    );
    if (!task.rows[0]) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "not_found" };
    }
    if (task.rows[0].status !== "active") {
      await client.query("ROLLBACK");
      return { ok: false, reason: "not_active" };
    }

    const open = await openOfflineEvent(client, taskId);
    if (open) {
      const durationSecs = Math.max(
        0,
        Math.round((Date.now() - new Date(open.offline_since).getTime()) / 1000),
      );
      await client.query(
        `INSERT INTO task_connectivity_events
           (task_id, event, offline_since, duration_secs, detected_at)
         VALUES ($1, 'came_online', $2, $3, now())`,
        [taskId, open.offline_since, durationSecs],
      );
    }

    const upd = await client.query(
      `UPDATE tasks SET last_heartbeat_at = now()
       WHERE id = $1 RETURNING last_heartbeat_at`,
      [taskId],
    );
    await client.query("COMMIT");
    return {
      ok: true,
      lastHeartbeatAt: new Date(upd.rows[0].last_heartbeat_at).toISOString(),
    };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    return { ok: false, reason: "error", message: String(e) };
  } finally {
    client.release();
  }
}

/**
 * Detects expired heartbeats and records exactly one open went_offline
 * event per outage (idempotent — safe to call on every admin poll).
 * Locks each expired task's row so a concurrent heartbeat cannot
 * interleave. Returns the number of events written; throws on DB
 * failure so callers can propagate rather than silently return
 * incorrect data.
 */
export async function detectExpiredHeartbeats(): Promise<number> {
  // Fast path: one read without a transaction. When no active task has an
  // expired heartbeat (the usual case) there is nothing to lock or record,
  // and the BEGIN / SELECT FOR UPDATE / COMMIT round trips are skipped.
  // A task that expires just after this check is caught by the next poll,
  // exactly as one that expires just after the transaction would be.
  const any = await pool.query(
    `SELECT 1 FROM tasks
     WHERE status = 'active'
       AND last_heartbeat_at IS NOT NULL
       AND last_heartbeat_at < now() - ($1 || ' seconds')::interval
     LIMIT 1`,
    [String(OFFLINE_THRESHOLD_SECS)],
  );
  if (any.rowCount === 0) return 0;

  const client = await pool.connect();
  let written = 0;
  try {
    await client.query("BEGIN");
    // Only tasks that were online before (last_heartbeat_at NOT NULL) and
    // whose heartbeat has expired. Row-locked to serialise against
    // recordHeartbeat.
    const expired = await client.query(
      `SELECT id, last_heartbeat_at FROM tasks
       WHERE status = 'active'
         AND last_heartbeat_at IS NOT NULL
         AND last_heartbeat_at < now() - ($1 || ' seconds')::interval
       ORDER BY id
       FOR UPDATE`,
      [String(OFFLINE_THRESHOLD_SECS)],
    );
    for (const row of expired.rows) {
      const open = await openOfflineEvent(client, row.id);
      if (open) continue; // outage already recorded — do not duplicate
      await client.query(
        `INSERT INTO task_connectivity_events
           (task_id, event, offline_since, detected_at)
         VALUES ($1, 'went_offline', $2, now())`,
        [row.id, row.last_heartbeat_at],
      );
      written += 1;
    }
    await client.query("COMMIT");
    return written;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
