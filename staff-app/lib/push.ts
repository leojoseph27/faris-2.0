import { setVapidDetails, sendNotification } from "web-push";
import pool from "@/lib/db";
import type { Queryable } from "@/lib/kuwaitTime";

/**
 * Web Push for the Staff PWA — history first, delivery via outbox.
 *
 * Reliable delivery without blocking or duplicating:
 *
 *  1. `recordNotification()` runs INSIDE the admin action's transaction and
 *     writes the persistent history row (idempotent via dedupe_key) plus one
 *     outbox row per registered device. It commits WITH the action: an
 *     assignment that succeeds always has its notification recorded; one
 *     that fails records nothing.
 *  2. `flushOutbox()` runs AFTER commit (fire-and-forget) and attempts Web
 *     Push delivery for due rows. Failures stay `pending` with backoff; the
 *     cron (GET /api/push/cron, CRON_SECRET) retries them. Push provider
 *     problems therefore never affect the admin action itself.
 *
 * Payloads carry no sensitive data: type, title, short text, task number,
 * date and the deep-link path. The client authenticates before showing
 * anything.
 */

export type PushNotificationType =
  | "task_assigned"
  | "task_rescheduled"
  | "task_time_updated"
  | "task_reassigned_removed"
  | "task_cancelled"
  | "task_details_updated";

export interface PushNotificationInput {
  /** Staff member(s) who must receive it. */
  userIds: number[];
  type: PushNotificationType;
  title: string;
  body: string;
  ticketId: number | null;
  /** Idempotency: retried admin requests reuse the same key → no duplicates. */
  dedupeKey: string | null;
}

let configured = false;
function ensureConfigured(): boolean {
  if (configured) return true;
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) return false;
  setVapidDetails(VAPID_SUBJECT || "mailto:admin@blk.local", VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  configured = true;
  return true;
}

/**
 * Records the notification + delivery rows inside the caller's transaction.
 * Safe to call on every admin action: the dedupe index collapses retries,
 * and members without devices simply produce no outbox rows.
 */
export async function recordNotification(
  c: Queryable,
  input: PushNotificationInput,
): Promise<void> {
  const uniq = Array.from(new Set(input.userIds.filter((id) => Number.isInteger(id) && id > 0)));
  if (uniq.length === 0) return;
  for (const userId of uniq) {
    const ins = await c.query(
      `INSERT INTO staff_notifications (user_id, type, title, body, ticket_id, dedupe_key)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL
       DO NOTHING
       RETURNING id`,
      [userId, input.type, input.title, input.body, input.ticketId, input.dedupeKey],
    );
    if (!ins.rows[0]) continue; // duplicate (retried request): nothing new
    const notificationId = Number(ins.rows[0].id);
    const subs = await c.query(
      `SELECT id FROM push_subscriptions WHERE user_id = $1`,
      [userId],
    );
    for (const s of subs.rows) {
      await c.query(
        `INSERT INTO notification_outbox (notification_id, subscription_id, payload)
         VALUES ($1, $2, $3)
         ON CONFLICT (notification_id, subscription_id) DO NOTHING`,
        [
          notificationId,
          Number(s.id),
          JSON.stringify({
            type: input.type,
            title: input.title,
            body: input.body,
            ticketId: input.ticketId,
            url: input.ticketId ? `/staff?ticket=${input.ticketId}` : "/staff",
            ts: Date.now(),
            faris: true,
          }),
        ],
      );
    }
  }
}

const MAX_ATTEMPTS = 5;
const BACKOFF_SECONDS = [30, 120, 600, 1800];

/** Sends due outbox rows; safe to run repeatedly (cron + post-commit flush). */
export async function flushOutbox(limit = 30): Promise<{ sent: number; expired: number; retriable: number }> {
  if (!ensureConfigured()) return { sent: 0, expired: 0, retriable: 0 };
  // Rows are claimed atomically (pending -> processing) so two concurrent
  // senders (post-commit flush, cron, piggybacked retry) can never
  // double-deliver the same notification.
  const due = await pool.query(
    `UPDATE notification_outbox
     SET status = 'processing', attempts = attempts + 1
     WHERE id IN (
       SELECT id FROM notification_outbox
       WHERE status = 'pending' AND next_attempt_at <= now()
       ORDER BY next_attempt_at
       LIMIT $1
     )
     RETURNING id, subscription_id, payload, attempts`,
    [limit],
  );
  // Resolve the subscription at send time: it may have been removed
  // (sign-out, previous 404/410) after the claim.
  const subRes = await pool.query(
    `SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE id = ANY($1::int[])`,
    [due.rows.map((r) => r.subscription_id)],
  );
  const subs = new Map(subRes.rows.map((r) => [Number(r.id), r]));
  const claimed = due.rows
    .map((r) => ({ ...r, subscription_id: Number(r.subscription_id), sub: subs.get(Number(r.subscription_id)) }))
    .filter((r) => r.sub);

  let sent = 0, expired = 0, retriable = 0;
  for (const row of claimed) {
    const sub = row.sub as { endpoint: string; p256dh: string; auth: string };
    const attempts = Number(row.attempts);
    try {
      await sendNotification(
        { endpoint: String(sub.endpoint), keys: { p256dh: String(sub.p256dh), auth: String(sub.auth) } },
        JSON.stringify(row.payload),
      );
      await pool.query(
        `UPDATE notification_outbox SET status = 'sent', delivered_at = now(), last_error = NULL
         WHERE id = $1`,
        [row.id],
      );
      sent++;
    } catch (e) {
      const err = e as { statusCode?: number; message?: string };
      // 404/410: the subscription is gone — remove it and retire the delivery.
      if (err.statusCode === 404 || err.statusCode === 410) {
        await pool.query(`DELETE FROM push_subscriptions WHERE id = $1`, [row.subscription_id]);
        await pool.query(
          `UPDATE notification_outbox SET status = 'expired', last_error = $2 WHERE id = $1`,
          [row.id, String(err.message ?? "subscription gone").slice(0, 300)],
        );
        expired++;
        continue;
      }
      // attempts was already incremented by the claim; MAX_ATTEMPTS counts
      // total sends of this row.
      if (attempts >= MAX_ATTEMPTS) {
        await pool.query(
          `UPDATE notification_outbox SET status = 'failed', last_error = $2 WHERE id = $1`,
          [row.id, String(err.message ?? "push failed").slice(0, 300)],
        );
        continue;
      }
      const backoff = BACKOFF_SECONDS[Math.min(attempts - 1, BACKOFF_SECONDS.length - 1)];
      await pool.query(
        `UPDATE notification_outbox SET status = 'pending', next_attempt_at = now() + make_interval(secs => $2),
           last_error = $3 WHERE id = $1`,
        [row.id, backoff, String(err.message ?? "push failed").slice(0, 300)],
      );
      retriable++;
    }
  }
  return { sent, expired, retriable };
}

/** Upserts a device subscription for the authenticated staff member. */
export async function saveSubscription(
  userId: number,
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  userAgent: string | null,
): Promise<void> {
  await pool.query(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE
       SET user_id = $1, p256dh = $3, auth = $4, user_agent = $5, last_seen = now()`,
    [userId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, userAgent],
  );
}

/** Removes a subscription (user-initiated or a 404/410 from the provider). */
export async function removeSubscription(endpoint: string): Promise<void> {
  await pool.query(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [endpoint]);
}
