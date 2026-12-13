import { NextResponse } from "next/server";
import { readJson } from "@/lib/http";
import { recordReceipt } from "@/lib/push";

/**
 * POST /api/push/receipt — the service worker confirms that a push was
 * shown ("shown") or tapped ("clicked"). It runs while FARIS is closed, so
 * there is no session: the request is authorised by the unguessable
 * per-delivery token that was inside the encrypted push itself. It can only
 * stamp a timestamp on that one delivery, reveals nothing, and always
 * answers 204 so it cannot be used to probe which deliveries exist.
 *
 *   POST { oid: number, rt: string, stage: "shown" | "clicked" }
 */
export async function POST(request: Request) {
  const body = await readJson(request);
  const stage = body?.stage === "shown" ? "shownAt" : body?.stage === "clicked" ? "clickedAt" : null;
  if (body && stage && typeof body.oid === "number" && typeof body.rt === "string") {
    await recordReceipt(body.oid, body.rt, stage).catch(() => false);
  }
  return new NextResponse(null, { status: 204 });
}
