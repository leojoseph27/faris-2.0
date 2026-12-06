import { NextResponse } from "next/server";
import { badRequest, resolveAdmin } from "@/lib/adminGuard";
import { readJson, positiveInt } from "@/lib/http";
import { cancelTicket, ticketErrorResponse } from "@/lib/tickets";

/**
 * Admin API — cancels a ticket that has not started. Its slot is released
 * and it keeps its number and history. There is no un-cancel: a cancelled
 * ticket is final, and the database rejects any attempt to give it back
 * its time range.
 *
 *   POST { reason? }
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const id = positiveInt((await params).id);
  if (!id) return badRequest("Invalid ticket id.");
  const body = (await readJson(request)) ?? {};
  try {
    return NextResponse.json({ ticket: await cancelTicket(auth.admin, id, body.reason) });
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
