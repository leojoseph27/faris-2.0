import { NextResponse } from "next/server";
import { flushOutbox } from "@/lib/push";

/**
 * GET /api/push/cron — retry pending push deliveries (exponential backoff,
 * max attempts, dead-subscription cleanup). Guarded by CRON_SECRET, like
 * the other cron routes; safe to call as often as desired.
 *
 *   GET /api/push/cron?secret=<CRON_SECRET>
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const url = new URL(request.url);
  const provided =
    url.searchParams.get("secret") ??
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
    "";
  if (!secret || provided !== secret) {
    return NextResponse.json({ error: "Not authorized." }, { status: 401 });
  }
  const result = await flushOutbox(60);
  return NextResponse.json({ ok: true, ...result });
}
