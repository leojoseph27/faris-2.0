import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { resolveAdmin } from "@/lib/adminGuard";
import { readJson } from "@/lib/http";
import { pushConfigStatus } from "@/lib/push";
import { sendNotification } from "web-push";

/**
 * Superadmin-only push diagnostics (temporary tool).
 *
 *   GET /api/admin/push/diagnostics
 *     → VAPID health (never the keys), device counts per push service,
 *       delivery outcome counts for the last 7 days and the most recent
 *       delivery errors. Aggregated: no names, endpoints or keys.
 *
 *   POST /api/admin/push/diagnostics   { "testUserId": <staff id> }
 *     → sends ONE fixed, harmless test push ("FARIS test") straight to
 *       that member's registered devices (at most 10) and reports, per
 *       device, the push service and the HTTP result. The text cannot be
 *       chosen by the caller, nothing is written to the notification
 *       history and no task data is touched. POST-only so that a link or
 *       image on another site can never trigger it with the admin's cookie.
 */

/** Error text may echo a URL (an endpoint is a secret capability): strip them. */
function scrub(text: string): string {
  return text.replace(/https?:\/\/\S+/gi, "[url]").slice(0, 200);
}
function serviceOf(endpoint: string): string {
  try {
    const host = new URL(endpoint).hostname;
    if (host.endsWith("push.apple.com")) return "apple";
    if (host.endsWith("googleapis.com")) return "fcm";
    if (host.endsWith("mozilla.com") || host.endsWith("mozaws.net")) return "mozilla";
    if (host.endsWith("notify.windows.com")) return "windows";
    return "other";
  } catch {
    return "invalid";
  }
}

export async function GET() {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  if (auth.admin.role !== "superadmin") {
    return NextResponse.json({ error: "Superadmin only." }, { status: 403 });
  }

  const config = pushConfigStatus();
  const subs = await pool.query(`SELECT endpoint, user_agent, user_id FROM push_subscriptions`);
  const perService: Record<string, number> = {};
  const perPlatform: Record<string, number> = {};
  const perUser = new Map<number, number>();
  for (const s of subs.rows as { endpoint: string; user_agent: string | null; user_id: number }[]) {
    const svc = serviceOf(String(s.endpoint));
    perService[svc] = (perService[svc] ?? 0) + 1;
    const ua = s.user_agent ?? "";
    const platform = /iPhone|iPad|iPod/.test(ua) ? "ios" : /Android/.test(ua) ? "android" : "other";
    perPlatform[platform] = (perPlatform[platform] ?? 0) + 1;
    perUser.set(s.user_id, (perUser.get(s.user_id) ?? 0) + 1);
  }
  const outbox = await pool.query(
    `SELECT status, count(*)::int AS n FROM notification_outbox
     WHERE created_at > now() - interval '7 days' GROUP BY status`,
  );
  // Delivery funnel (last 7 days), per push service: handed to Apple/FCM,
  // confirmed shown by the device's service worker, tapped.
  const funnel = await pool.query(
    `SELECT CASE WHEN s.id IS NULL THEN 'device-removed'
                 WHEN s.endpoint LIKE 'https://%.push.apple.com/%' THEN 'apple'
                 WHEN s.endpoint LIKE 'https://%.googleapis.com/%' THEN 'fcm'
                 WHEN s.endpoint LIKE 'https://%.mozilla.com/%' OR s.endpoint LIKE 'https://%.mozaws.net/%' THEN 'mozilla'
                 ELSE 'other' END AS service,
            count(*)::int AS queued,
            count(*) FILTER (WHERE o.status = 'sent')::int AS accepted_by_provider,
            count(*) FILTER (WHERE o.status = 'failed')::int AS failed,
            count(*) FILTER (WHERE o.payload ? 'shownAt')::int AS shown_on_device,
            count(*) FILTER (WHERE o.payload ? 'clickedAt')::int AS tapped
       FROM notification_outbox o
       LEFT JOIN push_subscriptions s ON s.id = o.subscription_id
      WHERE o.created_at > now() - interval '7 days'
      GROUP BY 1`,
  ).catch(() => ({ rows: [] as unknown[] }));
  // In-app notifications that never produced a delivery row: either the
  // member had no subscribed device at that moment, or queuing failed.
  const noQueue = await pool.query(
    `SELECT count(*)::int AS n FROM staff_notifications n
      WHERE n.created_at > now() - interval '7 days'
        AND NOT EXISTS (SELECT 1 FROM notification_outbox o WHERE o.notification_id = n.id)`,
  ).catch(() => ({ rows: [{ n: null }] }));
  const stuck = await pool.query(
    `SELECT count(*)::int AS n FROM notification_outbox
     WHERE status IN ('pending','processing') AND created_at < now() - interval '10 minutes'`,
  );
  const errors = await pool.query(
    `SELECT status, attempts, last_error, created_at FROM notification_outbox
     WHERE last_error IS NOT NULL ORDER BY id DESC LIMIT 10`,
  );
  // Migration 013 (statuses 'processing'/'sent') must be applied: without it
  // every delivery attempt fails on the status CHECK constraint.
  const constraint = await pool.query(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
     WHERE conname = 'notification_outbox_status_check'`,
  );
  const outboxMigrationApplied = /processing/.test(String(constraint.rows[0]?.def ?? ""));

  return NextResponse.json({
    config,
    devices: {
      total: subs.rows.length,
      staffWithDevices: perUser.size,
      maxDevicesPerStaff: Math.max(0, ...perUser.values()),
      perService,
      perPlatform,
    },
    outboxMigration013Applied: outboxMigrationApplied,
    deliveryFunnel7d: funnel.rows,
    inAppWithoutPushRows7d: noQueue.rows[0]?.n ?? null,
    outbox7d: Object.fromEntries((outbox.rows as { status: string; n: number }[]).map((r) => [r.status, r.n])),
    stuckOver10min: stuck.rows[0]?.n ?? 0,
    recentErrors: (errors.rows as { status: string; attempts: number; last_error: string; created_at: string }[]).map(
      (e) => ({ ...e, last_error: scrub(String(e.last_error)) }),
    ),
  });
}

export async function POST(request: Request) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  if (auth.admin.role !== "superadmin") {
    return NextResponse.json({ error: "Superadmin only." }, { status: 403 });
  }
  const body = await readJson(request);
  const testUserId = Number(body?.testUserId);
  if (!Number.isInteger(testUserId) || testUserId <= 0) {
    return NextResponse.json({ error: "testUserId is required." }, { status: 400 });
  }
  const config = pushConfigStatus();
  if (!config.configured) {
    return NextResponse.json({ error: config.error ?? "Push is not configured." }, { status: 503 });
  }
  const devices = await pool.query(
    `SELECT endpoint, p256dh, auth, user_agent FROM push_subscriptions WHERE user_id = $1 ORDER BY id LIMIT 10`,
    [testUserId],
  );
  const results: unknown[] = [];
  for (const d of devices.rows as { endpoint: string; p256dh: string; auth: string; user_agent: string | null }[]) {
    const ua = d.user_agent ?? "";
    const entry: Record<string, unknown> = {
      service: serviceOf(d.endpoint),
      platform: /iPhone|iPad|iPod/.test(ua) ? "ios" : /Android/.test(ua) ? "android" : "other",
    };
    try {
      const r = await sendNotification(
        { endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } },
        JSON.stringify({ title: "FARIS test", body: "Push delivery test.", url: "/staff", faris: true, ts: Date.now() }),
        { TTL: 300, urgency: "high", timeout: 10000 },
      );
      entry.result = "accepted";
      entry.status = r.statusCode;
    } catch (e) {
      const err = e as { statusCode?: number; body?: string; message?: string };
      // Report only; a diagnostic never deletes a subscription.
      entry.result = err.statusCode === 404 || err.statusCode === 410 ? "gone (a real send would remove it)" : "rejected";
      entry.status = err.statusCode ?? null;
      entry.error = scrub(String(err.body || err.message || ""));
    }
    results.push(entry);
  }
  return NextResponse.json({ devices: results.length, results });
}
