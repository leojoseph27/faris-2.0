import { NextResponse } from "next/server";
import { badRequest, resolveAdmin, resolveDepartmentScope } from "@/lib/adminGuard";
import { readJson, positiveInt } from "@/lib/http";
import {
  createTicket,
  isTicketStatus,
  listTickets,
  ticketErrorResponse,
} from "@/lib/tickets";

/**
 * Admin API — daily task tickets.
 *
 *   GET  ?date=YYYY-MM-DD&staffId=&status=&search=&departmentId=
 *        Tickets of one Kuwait day for the caller's department scope,
 *        chronological. `status` is one status or "open".
 *   POST { staffId, date, startTime, durationMinutes | endTime, description, requestId? }
 *        Assigns a ticket. The same requestId always yields the same ticket.
 *
 * Department isolation is enforced in SQL (list) and by object checks
 * (writes): a Department Admin sees and touches only their department.
 */

export async function GET(request: Request) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const scoped = await resolveDepartmentScope(auth.admin, url.searchParams.get("departmentId"));
  if (!scoped.ok) return scoped.response;

  const status = url.searchParams.get("status");
  if (status && status !== "open" && !isTicketStatus(status)) {
    return badRequest("Invalid status.");
  }
  try {
    const page = await listTickets({
      scope: scoped.scope,
      date: url.searchParams.get("date"),
      staffId: positiveInt(url.searchParams.get("staffId")),
      status,
      search: url.searchParams.get("search"),
    });
    return NextResponse.json(page);
  } catch (e) {
    return ticketErrorResponse(e);
  }
}

export async function POST(request: Request) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const body = await readJson(request);
  if (!body) return badRequest("Invalid request body.");
  try {
    const result = await createTicket(auth.admin, body);
    return NextResponse.json(result, { status: result.created ? 201 : 200 });
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
