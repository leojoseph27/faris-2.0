/**
 * Render Cron Job runner — advances queued audio-processing jobs.
 *
 * Calls the staff app's cron endpoint (which claims jobs atomically and
 * advances up to 5 pending/stuck jobs per invocation). Run hourly from a
 * Render Cron Job:
 *
 *   node scripts/render-cron.mjs
 *
 * Required environment variables:
 *   STAFF_API_ORIGIN — staff app base URL (e.g. https://blk-staff.onrender.com)
 *   CRON_SECRET      — same value configured on the staff service
 */

const origin = process.env.STAFF_API_ORIGIN;
const secret = process.env.CRON_SECRET;

if (!origin || !secret) {
  console.error("[cron] STAFF_API_ORIGIN and CRON_SECRET are required.");
  process.exit(1);
}

const res = await fetch(`${origin}/api/admin/audio-processing/cron`, {
  method: "GET",
  headers: { Authorization: `Bearer ${secret}` },
});
const body = await res.text();
console.log(`[cron] status ${res.status}: ${body.slice(0, 300)}`);
if (!res.ok) process.exit(1);
