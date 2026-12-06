import { NextResponse } from "next/server";
import { badRequest } from "@/lib/adminGuard";
import { readJson, positiveInt } from "@/lib/http";
import { resolveStaff } from "@/lib/staffAuth";
import { startTicket } from "@/lib/ticketStaff";
import { ticketErrorResponse } from "@/lib/tickets";

/**
 * Staff API — start an assigned ticket.
 *
 *   POST { token, location: { lat, lng }, expectedRevision }
 *
 * `token` is the single-use "task_start" face-verification token of the
 * signed-in member (a check-in token, another member's token, a used or an
 * expired one is refused). `expectedRevision` is the revision of the ticket
 * as the member saw it: a ticket that was edited or cancelled since then is
 * refused (409 stale_revision) and must be reloaded first.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await resolveStaff();
  if (!auth.ok) return auth.response;
  const ticketId = positiveInt((await params).id);
  if (!ticketId) return badRequest("Invalid ticket id.");
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request body.");
  try {
    return NextResponse.json(
      {
        ok: true,
        ...(await startTicket(auth.staff, {
          ticketId,
          token: body.token,
          location: body.location,
          expectedRevision: body.expectedRevision,
        })),
      },
      { status: 201 },
    );
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
