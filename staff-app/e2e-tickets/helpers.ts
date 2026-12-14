import { request, type APIRequestContext, type APIResponse } from "@playwright/test";
import { ACCOUNTS, LOCATION, STAFF_URL } from "./env";
import { issueFaceToken, userIdByName } from "./db";

/**
 * Actors of the isolated stack, as real HTTP clients with real cookies:
 * an Admin logs in through the existing login route; a staff member checks
 * in through the new check-in route with a face-verification token.
 */

export type AdminKind = "superadmin" | "adminA" | "adminB";

export async function adminContext(kind: AdminKind): Promise<APIRequestContext> {
  const ctx = await request.newContext({ baseURL: STAFF_URL });
  const account = ACCOUNTS[kind];
  const res = await ctx.post("/api/admin/auth/login", {
    data: { email: account.email, password: account.password },
  });
  if (res.status() !== 200) {
    throw new Error(`login as ${kind} failed: ${res.status()} ${await res.text()}`);
  }
  return ctx;
}

/** No session at all. */
export async function anonymousContext(): Promise<APIRequestContext> {
  return request.newContext({ baseURL: STAFF_URL });
}

export interface StaffClient {
  ctx: APIRequestContext;
  userId: number;
  checkinId: number;
  /** The check-in token that was consumed. */
  token: string;
  body: Record<string, unknown>;
}

/**
 * Checks a member in on a fresh client. Pass `on` to check in on an
 * existing client — the device that already holds a session.
 */
export async function checkInAs(
  userName: string,
  options: { on?: APIRequestContext; location?: unknown; token?: string } = {},
): Promise<{ ctx: APIRequestContext; res: APIResponse; token: string; body: Record<string, unknown> }> {
  const userId = await userIdByName(userName);
  const ctx = options.on ?? (await request.newContext({ baseURL: STAFF_URL }));
  const token = options.token ?? (await issueFaceToken(userId, "check_in"));
  const res = await ctx.post("/api/staff/checkins", {
    data: { token, location: options.location === undefined ? LOCATION : options.location },
  });
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  return { ctx, res, token, body };
}

export async function staffClient(userName: string): Promise<StaffClient> {
  const { ctx, res, token, body } = await checkInAs(userName);
  if (res.status() !== 201) {
    throw new Error(`check-in as ${userName} failed: ${res.status()} ${JSON.stringify(body)}`);
  }
  return {
    ctx,
    userId: await userIdByName(userName),
    checkinId: Number(body.checkinId),
    token,
    body,
  };
}

/** A ticket as the API returns it (the fields the tests read). */
export interface TicketJson {
  id: number;
  staffId: number;
  staffName: string;
  departmentId: number;
  seq: number;
  description: string;
  issue: string;
  area: string | null;
  street: string | null;
  building: string | null;
  floor: string | null;
  apartment: string | null;
  callerName: string | null;
  callerPhone: string | null;
  scheduledDate: string;
  scheduledStart: string;
  scheduledEnd: string;
  originalScheduledStart: string;
  originalScheduledEnd: string;
  status: string;
  revision: number;
  cancellationReason: string | null;
  task: { id: number; taskNumber: string | null; startTime: string; endTime: string | null; endedByAdmin: boolean } | null;
}

export interface TicketBody {
  status: number;
  body: Record<string, unknown> & {
    ticket?: TicketJson;
    /** Returned by a successful start. */
    task?: { id: number; taskNumber: string; startTime: string };
    tickets?: TicketJson[];
    history?: Array<Record<string, unknown>>;
    created?: boolean;
    code?: string;
    error?: string;
    conflict?: Record<string, unknown> | null;
    nextSeq?: number;
    kuwaitDate?: string;
    scheduled?: number;
    inProgress?: number;
    delayed?: number;
    overdue?: number;
    needsAttention?: number;
  };
}

export async function postJson(
  ctx: APIRequestContext,
  url: string,
  data: unknown,
): Promise<TicketBody> {
  const res = await ctx.post(url, { data: data as Record<string, unknown> });
  return unwrap(res);
}

export async function patchJson(
  ctx: APIRequestContext,
  url: string,
  data: unknown,
): Promise<TicketBody> {
  const res = await ctx.patch(url, { data: data as Record<string, unknown> });
  return unwrap(res);
}

export async function getJson(ctx: APIRequestContext, url: string): Promise<TicketBody> {
  return unwrap(await ctx.get(url));
}

async function unwrap(res: APIResponse): Promise<TicketBody> {
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  return { status: res.status(), body };
}

export interface NewTicket {
  staffId: number;
  date: string;
  startTime: string;
  durationMinutes?: number | null;
  endTime?: string | null;
  /** The Issue; `description` is the older name of the same field. */
  description?: string;
  issue?: string;
  area?: string;
  street?: string;
  building?: string;
  floor?: string;
  apartment?: string;
  callerName?: string;
  callerPhone?: string;
  requestId?: string;
}

/** A complete set of task details: every new task needs all six fields. */
export const DETAILS = {
  area: "Salmiya",
  street: "Street 5",
  building: "Building 12",
  floor: "3",
  apartment: "14",
  callerName: "Test Caller",
  callerPhone: "+965 5000 0000",
} as const;

let ticketCounter = 0;

/** A distinct idempotency key per call, unless one is given. */
export function nextRequestId(): string {
  ticketCounter += 1;
  return `tickets-e2e-${process.pid}-${Date.now()}-${ticketCounter}`;
}

export async function createTicket(
  ctx: APIRequestContext,
  ticket: NewTicket,
): Promise<TicketBody> {
  return postJson(ctx, "/api/admin/tickets", {
    ...(ticket.issue === undefined ? { description: `Task ${ticketCounter + 1}` } : {}),
    ...DETAILS,
    ...ticket,
    requestId: ticket.requestId ?? nextRequestId(),
  });
}

export async function startTicket(
  staff: StaffClient,
  ticketId: number,
  options: { token?: string; revision?: number; location?: unknown } = {},
): Promise<TicketBody> {
  const token = options.token ?? (await issueFaceToken(staff.userId, "task_start"));
  return postJson(staff.ctx, `/api/staff/tickets/${ticketId}/start`, {
    token,
    location: options.location === undefined ? LOCATION : options.location,
    expectedRevision: options.revision ?? 1,
  });
}

export async function endTask(
  staff: StaffClient,
  taskId: number,
  location: unknown = LOCATION,
): Promise<TicketBody> {
  return postJson(staff.ctx, `/api/staff/tasks/${taskId}/end`, { location });
}
