import { NextResponse } from "next/server";
import { badRequest } from "@/lib/adminGuard";
import { readJson, positiveInt } from "@/lib/http";
import { resolveStaff } from "@/lib/staffAuth";
import { ticketErrorResponse } from "@/lib/tickets";
import { openInspection, saveDraft, submitInspection } from "@/lib/inspection";

/**
 * Staff API - the Maintenance Inspection Form of one of the member's own
 * COMPLETED tasks (task ticket :id).
 *
 *   GET   the task, the stored draft or submitted report (with signatures)
 *         and what a new form starts with
 *   PUT   { form, customerSignature?, technicianSignature? }  autosave a draft
 *   POST  the same body: validate everything and submit (once)
 *
 * The member comes from the session cookie; a task that is not theirs is 404,
 * one that is not completed 409, a report already submitted 409
 * (already_submitted) and an incomplete form 422 with every problem listed.
 * A signature field that is absent keeps the stored one; null clears it.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await resolveStaff();
  if (!auth.ok) return auth.response;
  const ticketId = positiveInt((await params).id);
  if (!ticketId) return badRequest("Invalid task id.");
  try {
    return NextResponse.json(await openInspection(auth.staff, ticketId));
  } catch (e) {
    return ticketErrorResponse(e);
  }
}

async function write(request: Request, params: Promise<{ id: string }>, submit: boolean) {
  const auth = await resolveStaff();
  if (!auth.ok) return auth.response;
  const ticketId = positiveInt((await params).id);
  if (!ticketId) return badRequest("Invalid task id.");
  const body = await readJson(request);
  const hasForm = typeof body?.form === "object" && body.form !== null;
  const hasAnswers = typeof body?.answers === "object" && body.answers !== null;
  if (!body || (!hasForm && !hasAnswers)) return badRequest("Invalid request body.");
  const input = {
    form: body.form,
    answers: body.answers,
    templateVersionId: body.templateVersionId,
    customerSignature: body.customerSignature,
    technicianSignature: body.technicianSignature,
  };
  try {
    if (submit) {
      return NextResponse.json({ ok: true, ...(await submitInspection(auth.staff, ticketId, input)) }, { status: 201 });
    }
    return NextResponse.json({ ok: true, ...(await saveDraft(auth.staff, ticketId, input)) });
  } catch (e) {
    return ticketErrorResponse(e);
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return write(request, params, false);
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return write(request, params, true);
}
