import { NextResponse } from "next/server";
import { badRequest, resolveAdmin } from "@/lib/adminGuard";
import { positiveInt } from "@/lib/http";
import { ticketErrorResponse } from "@/lib/tickets";
import { readSubmitted } from "@/lib/inspection";

/**
 * Admin API - one submitted Maintenance Inspection report with its
 * signatures. Another department's report is 403 for a Department Admin; a
 * missing report, or one that is still a draft, is 404.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const id = positiveInt((await params).id);
  if (!id) return badRequest("Invalid report id.");
  try {
    return NextResponse.json({ inspection: await readSubmitted(auth.admin, id) });
  } catch (e) {
    return ticketErrorResponse(e);
  }
}
