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
let configError: string | null = null;

/** Env values pasted into dashboards often carry quotes/whitespace/newlines. */
function cleanEnv(v: string | undefined): string {
  return (v ?? "").trim().replace(/^["']|["']$/g, "").trim();
}

/** Push services require the VAPID subject to be a mailto: or https: URL. */
function normaliseSubject(raw: string): string {
  const s = cleanEnv(raw);
  if (!s) return "mailto:admin@blk.local";
  if (/^(mailto:|https:\/\/)/i.test(s)) return s;
  return s.includes("@") ? `mailto:${s}` : "mailto:admin@blk.local";
}

/**
 * Configures web-push once. NEVER throws: a malformed key or subject used
 * to make every delivery fail silently (the caller swallows the error), so
 * the reason is kept and surfaced by the admin diagnostics instead.
 */
function ensureConfigured(): boolean {
  if (configured) return true;
  const pub = cleanEnv(process.env.VAPID_PUBLIC_KEY);
  const priv = cleanEnv(process.env.VAPID_PRIVATE_KEY);
  if (!pub || !priv) {
    configError = "VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are not set";
    return false;
  }
  try {
    setVapidDetails(normaliseSubject(process.env.VAPID_SUBJECT ?? ""), pub, priv);
    configured = true;
    configError = null;
    return true;
  } catch (e) {
    configError = `VAPID configuration is invalid: ${e instanceof Error ? e.message : "unknown error"}`;
    console.error("[push]", configError);
    return false;
  }
}

/** Non-secret VAPID/config health for the admin diagnostics. */
export function pushConfigStatus(): {
  configured: boolean;
  error: string | null;
  publicKeyOk: boolean;
  subjectScheme: string;
} {
  const ok = ensureConfigured();
  const pub = cleanEnv(process.env.VAPID_PUBLIC_KEY);
  let publicKeyOk = false;
  try {
    const raw = Buffer.from(pub.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    publicKeyOk = raw.length === 65 && raw[0] === 4;
  } catch {
    publicKeyOk = false;
  }
  const subject = normaliseSubject(process.env.VAPID_SUBJECT ?? "");
  return { configured: ok, error: configError, publicKeyOk, subjectScheme: subject.split(":")[0] };
}

/** The (public) VAPID key exactly as the browser must receive it. */
export function publicVapidKey(): string | null {
  const k = cleanEnv(process.env.VAPID_PUBLIC_KEY);
  return k || null;
}

/** Delivery options: task alerts are time-sensitive, so ask the push
 *  service for high urgency (wakes Android devices in Doze) and drop them
 *  after two days instead of delivering stale assignments. */
const SEND_OPTIONS = { TTL: 2 * 24 * 60 * 60, urgency: "high" as const, timeout: 10000 };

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
  if (!ensureConfigured()) {
    console.error("[push] delivery skipped:", configError);
    return { sent: 0, expired: 0, retriable: 0 };
  }
  // Rows are claimed atomically (pending -> processing) so two concurrent
  // senders (post-commit flush, cron, piggybacked retry) can never
  // double-deliver the same notification.
  // A claim is a 90-second LEASE (next_attempt_at is pushed forward). If the
  // serverless function is frozen or killed mid-send, the row used to stay
  // 'processing' forever and was never retried; once the lease lapses any
  // later flush picks it up again.
  const due = await pool.query(
    `UPDATE notification_outbox
     SET status = 'processing', attempts = attempts + 1,
         next_attempt_at = now() + interval '90 seconds'
     WHERE id IN (
       SELECT id FROM notification_outbox
       WHERE status IN ('pending', 'processing') AND next_attempt_at <= now()
       ORDER BY next_attempt_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED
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
  const mapped = due.rows.map((r) => ({
    ...r,
    subscription_id: Number(r.subscription_id),
    sub: subs.get(Number(r.subscription_id)),
  }));
  const claimed = mapped.filter((r) => r.sub);
  // Claimed rows whose device vanished in between can never be delivered.
  for (const gone of mapped.filter((r) => !r.sub)) {
    await pool.query(
      `UPDATE notification_outbox SET status = 'expired', last_error = 'subscription removed' WHERE id = $1`,
      [gone.id],
    );
  }

  let sent = 0, expired = 0, retriable = 0;
  for (const row of claimed) {
    const sub = row.sub as { endpoint: string; p256dh: string; auth: string };
    const attempts = Number(row.attempts);
    try {
      await sendNotification(
        { endpoint: String(sub.endpoint), keys: { p256dh: String(sub.p256dh), auth: String(sub.auth) } },
        JSON.stringify(row.payload),
        SEND_OPTIONS,
      );
      await pool.query(
        `UPDATE notification_outbox SET status = 'sent', delivered_at = now(), last_error = NULL
         WHERE id = $1`,
        [row.id],
      );
      sent++;
    } catch (e) {
      const err = e as { statusCode?: number; message?: string; body?: string };
      // Error text can echo the endpoint URL (a secret capability): never store it.
      const detail = `${err.statusCode ?? "net"}: ${String(err.body || err.message || "push failed").replace(/https?:\/\/\S+/gi, "[url]").slice(0, 240)}`;
      // 404/410: the subscription is gone — remove it and retire the delivery.
      if (err.statusCode === 404 || err.statusCode === 410) {
        await pool.query(`DELETE FROM push_subscriptions WHERE id = $1`, [row.subscription_id]);
        await pool.query(
          `UPDATE notification_outbox SET status = 'expired', last_error = $2 WHERE id = $1`,
          [row.id, detail],
        );
        expired++;
        continue;
      }
      // attempts was already incremented by the claim; MAX_ATTEMPTS counts
      // total sends of this row.
      if (attempts >= MAX_ATTEMPTS) {
        await pool.query(
          `UPDATE notification_outbox SET status = 'failed', last_error = $2 WHERE id = $1`,
          [row.id, detail],
        );
        continue;
      }
      const backoff = BACKOFF_SECONDS[Math.min(attempts - 1, BACKOFF_SECONDS.length - 1)];
      await pool.query(
        `UPDATE notification_outbox SET status = 'pending', next_attempt_at = now() + make_interval(secs => $2),
           last_error = $3 WHERE id = $1`,
        [row.id, backoff, detail],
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
