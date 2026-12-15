import { randomBytes } from "node:crypto";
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

/** Domains no push service can resolve: Apple rejects such a subject (403 BadJwtToken). */
const RESERVED_HOST = /(^|\.)(local|localhost|test|invalid|example|internal|lan|home|corp|localdomain)$/i;

function hostOf(subject: string): string {
  if (/^mailto:/i.test(subject)) return subject.slice(7).split("@").pop()?.split("?")[0] ?? "";
  try {
    return new URL(subject).hostname;
  } catch {
    return "";
  }
}

/** The app's own https origin (a valid VAPID subject), when one is known. */
function appOriginSubject(): string | null {
  for (const raw of [process.env.NEXT_PUBLIC_APP_URL, process.env.VAPID_APP_URL]) {
    const v = cleanEnv(raw);
    try {
      const u = new URL(v);
      if (u.protocol === "https:" && !RESERVED_HOST.test(u.hostname)) return u.origin;
    } catch {
      /* try next */
    }
  }
  const vercel = cleanEnv(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  return vercel && !RESERVED_HOST.test(vercel.split("/")[0]) ? `https://${vercel.split("/")[0]}` : null;
}

/**
 * The VAPID subject must be a clean mailto: or https: URL. Apple's push
 * service (iPhone) answers 403 BadJwtToken to a malformed subject or one on
 * a non-routable domain such as admin@blk.local, while Chrome/FCM accepts
 * it — so Android works and iPhone silently never receives anything. A
 * usable subject is kept as configured; an unusable one is replaced by the
 * app's own https origin. The keys are never touched.
 */
function normaliseSubject(raw: string): string {
  let s = cleanEnv(raw);
  if (/^mailto:/i.test(s)) s = "mailto:" + s.slice(7).replace(/[\s<>]/g, "");
  else if (s.includes("@") && !/^https?:/i.test(s)) s = "mailto:" + s.replace(/[\s<>]/g, "");
  const usable = /^(mailto:[^@\s]+@[^@\s]+\.[^@\s]+|https:\/\/\S+)$/i.test(s) && !RESERVED_HOST.test(hostOf(s));
  if (usable) return s;
  return appOriginSubject() ?? (s || "mailto:admin@blk.local");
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
  subjectAcceptable: boolean;
  subjectReplaced: boolean;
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
  return {
    configured: ok,
    error: configError,
    publicKeyOk,
    subjectScheme: subject.split(":")[0],
    // false = no valid, routable subject could be built: Apple will refuse every send.
    subjectAcceptable: !RESERVED_HOST.test(hostOf(subject)) && /^(mailto:|https:)/i.test(subject),
    subjectReplaced: subject !== cleanEnv(process.env.VAPID_SUBJECT),
  };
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
 * What the LOCK SCREEN shows. Deliberately generic: a locked phone must not
 * reveal task numbers, times or instructions to whoever is holding it. The
 * full details stay in the in-app notification history (staff_notifications)
 * and in the task itself, which the member sees after opening FARIS.
 */
const LOCK_SCREEN_TEXT: Record<PushNotificationType, { title: string; body: string }> = {
  task_assigned: { title: "New Task Assigned", body: "You have been assigned a new task. Open FARIS to view the details." },
  task_rescheduled: { title: "Task Rescheduled", body: "One of your tasks has been rescheduled. Open FARIS to view the details." },
  task_time_updated: { title: "Task Time Updated", body: "The time of one of your tasks has changed. Open FARIS to view the details." },
  task_reassigned_removed: { title: "Task Assignment Updated", body: "A task is no longer assigned to you. Open FARIS to view the details." },
  task_cancelled: { title: "Task Cancelled", body: "One of your tasks has been cancelled. Open FARIS to view the details." },
  task_details_updated: { title: "Task Details Updated", body: "The instructions of one of your tasks were updated. Open FARIS to view the details." },
};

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
            title: LOCK_SCREEN_TEXT[input.type]?.title ?? "FARIS",
            body: LOCK_SCREEN_TEXT[input.type]?.body ?? "You have a new update. Open FARIS to view the details.",
            ticketId: input.ticketId,
            url: input.ticketId ? `/staff?ticket=${input.ticketId}` : "/staff",
            ts: Date.now(),
            faris: true,
            // Unguessable per-delivery token: lets the service worker confirm
            // "shown"/"clicked" without a session (see recordReceipt).
            rt: randomBytes(16).toString("hex"),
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
        JSON.stringify({ ...(row.payload as Record<string, unknown>), oid: row.id }),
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

/**
 * The browser rotated this device's subscription (push-service expiry,
 * renewed keys) while the member may have been signed out. The new endpoint
 * replaces the old one ONLY when the old one belongs to the authenticated
 * member — so a device that someone else is signed into never hands its
 * notifications to that person. Notifications still waiting for the old
 * endpoint move to the new one. Returns false (and changes nothing) when
 * the old endpoint is not this member's.
 */
export async function renewSubscription(
  userId: number,
  replaces: string,
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  userAgent: string | null,
): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const old = await client.query(
      `SELECT id FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2 FOR UPDATE`,
      [replaces, userId],
    );
    if (!old.rows[0]) {
      await client.query("ROLLBACK");
      return false;
    }
    const oldId = Number(old.rows[0].id);
    if (replaces === sub.endpoint) {
      await client.query(
        `UPDATE push_subscriptions SET p256dh = $2, auth = $3, user_agent = $4, last_seen = now() WHERE id = $1`,
        [oldId, sub.keys.p256dh, sub.keys.auth, userAgent],
      );
    } else {
      const created = await client.query(
        `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (endpoint) DO UPDATE
           SET user_id = $1, p256dh = $3, auth = $4, user_agent = $5, last_seen = now()
         RETURNING id`,
        [userId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, userAgent],
      );
      const newId = Number(created.rows[0].id);
      await client.query(
        `UPDATE notification_outbox o SET subscription_id = $2
          WHERE o.subscription_id = $1 AND o.status = 'pending'
            AND NOT EXISTS (SELECT 1 FROM notification_outbox x
                             WHERE x.subscription_id = $2 AND x.notification_id = o.notification_id)`,
        [oldId, newId],
      );
      await client.query(`DELETE FROM push_subscriptions WHERE id = $1`, [oldId]);
    }
    await client.query("COMMIT");
    return true;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/** Removes a subscription (user-initiated or a 404/410 from the provider). */
export async function removeSubscription(endpoint: string): Promise<void> {
  await pool.query(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [endpoint]);
}

/**
 * Delivery receipt from the device's service worker: "shownAt" is stamped
 * when showNotification() resolved, "clickedAt" when the member tapped it.
 * Authenticated by the per-delivery token only (the worker has no session
 * while the app is closed). Written into the outbox row's JSON payload, so
 * no schema change is needed. Returns whether a row was stamped.
 */
export async function recordReceipt(
  id: number,
  token: string,
  stage: "shownAt" | "clickedAt",
): Promise<boolean> {
  if (!Number.isInteger(id) || id <= 0 || !/^[0-9a-f]{32}$/.test(token)) return false;
  const res = await pool.query(
    `UPDATE notification_outbox
        SET payload = payload || jsonb_build_object($3::text, to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
      WHERE id = $1 AND payload->>'rt' = $2 AND NOT (payload ? $3::text)`,
    [id, token, stage],
  );
  return (res.rowCount ?? 0) > 0;
}
