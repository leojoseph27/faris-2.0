import { NextResponse } from "next/server";
import { badRequest, resolveAdmin } from "@/lib/adminGuard";
import { readJson, positiveInt } from "@/lib/http";
import { getTicket, ticketErrorResponse, ticketHistory, updateTicket } from "@/lib/tickets";

/**
 * Admin API — one ticket.
 *
 *   GET    the ticket with its complete history
 *   PATCH  { expectedRevision, description?, staffId?, date?, startTime?,
 *            durationMinutes? | endTime? }
 *          Editing the description or the time keeps the number; a new member
 *          or a new day takes the next number of that schedule.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const id = positiveInt((await params).id);
  if (!id) return badRequest("Invalid ticket id.");
  try {
    const [ticket, history] = await Promise.all([getTicket(auth.admin, id), ticketHistory(auth.admin, id)]);
    return NextResponse.json({ ticket, history });
  } catch (e) {
    return ticketErrorResponse(e);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const id = positiveInt((await params).id);
  if (!id) return badRequest("Invalid ticket id.");
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request body.");
  try {
    return NextResponse.json({ ticket: await updateTicket(auth.admin, id, body) });
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
