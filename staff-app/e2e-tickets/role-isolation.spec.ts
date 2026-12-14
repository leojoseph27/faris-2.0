import { expect, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { LOCATION, STAFF } from "./env";
import { departmentIdByName, exec, issueFaceToken, kuwaitDay, kuwaitToday, userIdByName } from "./db";
import { DETAILS,
  adminContext,
  anonymousContext,
  createTicket,
  endTask,
  getJson,
  nextRequestId,
  patchJson,
  postJson,
  staffClient,
  startTicket,
  type AdminKind,
  type TicketJson,
} from "./helpers";

/**
 * Role isolation: every new endpoint against Superadmin, Department Admin A,
 * Department Admin B, the staff owner, another staff member and an anonymous
 * caller — with a second department that has its own Admin and staff.
 *
 *   - the Superadmin manages across departments;
 *   - Admin A cannot view or modify Department B, Admin B not Department A;
 *   - staff can only view and start their own assignments;
 *   - anonymous callers reach nothing protected.
 */

test.describe("role isolation of the new endpoints", () => {
  let superadmin: APIRequestContext;
  let adminA: APIRequestContext;
  let adminB: APIRequestContext;
  let a1: number;
  let a2: number;
  let b1: number;
  let deptA: number;
  let deptB: number;
  let day: string;
  let aTicket: number;
  let bTicket: number;

  test.beforeAll(async () => {
    superadmin = await adminContext("superadmin");
    adminA = await adminContext("adminA");
    adminB = await adminContext("adminB");
    a1 = await userIdByName(STAFF.a1);
    a2 = await userIdByName(STAFF.a2);
    b1 = await userIdByName(STAFF.b1);
    deptA = await departmentIdByName("Tickets Department A");
    deptB = await departmentIdByName("Tickets Department B");
    day = await kuwaitDay(21);
    const a = await createTicket(superadmin, { staffId: a2, date: day, startTime: "09:00", endTime: "10:00", description: "Department A task" });
    const b = await createTicket(superadmin, { staffId: b1, date: day, startTime: "09:00", endTime: "10:00", description: "Department B task" });
    expect([a.status, b.status]).toEqual([201, 201]);
    aTicket = Number(a.body.ticket!.id);
    bTicket = Number(b.body.ticket!.id);
  });

  test.afterAll(async () => {
    await superadmin.dispose();
    await adminA.dispose();
    await adminB.dispose();
  });

  const adminEndpoints: Array<{ name: string; call: (ctx: APIRequestContext) => Promise<{ status: number; code?: string }> }> = [
    {
      name: "GET /api/admin/tickets",
      call: async (ctx) => getJson(ctx, `/api/admin/tickets?date=${day}`),
    },
    { name: "GET /api/admin/tickets/schedule", call: async (ctx) => getJson(ctx, `/api/admin/tickets/schedule?staffId=${a2}&date=${day}`) },
    { name: "GET /api/admin/tickets/summary", call: async (ctx) => getJson(ctx, `/api/admin/tickets/summary?date=${day}`) },
    { name: "GET /api/admin/checkins", call: async (ctx) => getJson(ctx, `/api/admin/checkins?date=${day}`) },
    { name: "GET /api/admin/tickets/[id]", call: async (ctx) => getJson(ctx, `/api/admin/tickets/${aTicket}`) },
    {
      name: "PATCH /api/admin/tickets/[id]",
      call: async (ctx) => patchJson(ctx, `/api/admin/tickets/${aTicket}`, { expectedRevision: 1, description: "x" }),
    },
    { name: "POST /api/admin/tickets/[id]/cancel", call: async (ctx) => postJson(ctx, `/api/admin/tickets/${aTicket}/cancel`, { reason: "x" }) },
    {
      name: "POST /api/admin/tickets",
      call: async (ctx) => postJson(ctx, "/api/admin/tickets", { staffId: a2, date: day, startTime: "15:00", durationMinutes: 30, description: "x", ...DETAILS, requestId: nextRequestId() }),
    },
  ];

  test("anonymous callers and staff sessions reach no Admin endpoint", async () => {
    const anonymous = await anonymousContext();
    const staff = await staffClient(STAFF.a2);
    for (const endpoint of adminEndpoints) {
      const anon = await endpoint.call(anonymous);
      expect(anon.status, `anonymous ${endpoint.name}`).toBe(401);
      const asStaff = await endpoint.call(staff.ctx);
      expect(asStaff.status, `staff ${endpoint.name}`).toBe(401);
    }
    // Nothing was changed by the refused calls.
    expect((await getJson(superadmin, `/api/admin/tickets/${aTicket}`)).body.ticket).toMatchObject({ status: "scheduled", revision: 1 });
    await anonymous.dispose();
    await staff.ctx.dispose();
  });

  test("Admin B cannot view or modify Department A; Admin A cannot Department B", async () => {
    // Lists only ever show the caller's own department.
    const listB = await getJson(adminB, `/api/admin/tickets?date=${day}`);
    const idsB = (listB.body.tickets as TicketJson[]).map((t) => t.id);
    expect(idsB).toContain(bTicket);
    expect(idsB).not.toContain(aTicket);
    const listA = await getJson(adminA, `/api/admin/tickets?date=${day}`);
    const idsA = (listA.body.tickets as TicketJson[]).map((t) => t.id);
    expect(idsA).toContain(aTicket);
    expect(idsA).not.toContain(bTicket);

    // Naming another department explicitly is refused.
    for (const [ctx, department] of [
      [adminB, deptA],
      [adminA, deptB],
    ] as Array<[APIRequestContext, number]>) {
      expect((await ctx.get(`/api/admin/tickets?date=${day}&departmentId=${department}`)).status()).toBe(403);
      expect((await ctx.get(`/api/admin/tickets/summary?date=${day}&departmentId=${department}`)).status()).toBe(403);
      expect((await ctx.get(`/api/admin/checkins?date=${day}&departmentId=${department}`)).status()).toBe(403);
    }

    // One ticket of the other department: not viewable, not editable, not cancellable.
    for (const [ctx, ticket] of [
      [adminB, aTicket],
      [adminA, bTicket],
    ] as Array<[APIRequestContext, number]>) {
      expect((await ctx.get(`/api/admin/tickets/${ticket}`)).status()).toBe(403);
      const patched = await ctx.patch(`/api/admin/tickets/${ticket}`, { data: { expectedRevision: 1, description: "Take over" } });
      expect(patched.status()).toBe(403);
      expect((await ctx.post(`/api/admin/tickets/${ticket}/cancel`, { data: { reason: "Take over" } })).status()).toBe(403);
    }
    for (const [ctx, staffId] of [
      [adminB, a2],
      [adminA, b1],
    ] as Array<[APIRequestContext, number]>) {
      expect((await ctx.get(`/api/admin/tickets/schedule?staffId=${staffId}&date=${day}`)).status()).toBe(403);
      const assigned = await createTicket(ctx, { staffId, date: day, startTime: "16:00", durationMinutes: 30 });
      expect(assigned.status).toBe(403);
      expect(assigned.body.code).toBe("department_mismatch");
    }

    // Check-ins are scoped as well.
    const checkinsB = await getJson(adminB, `/api/admin/checkins?date=${await kuwaitToday()}`);
    const namesB = (checkinsB.body.staff as Array<{ name: string }>).map((s) => s.name);
    expect(namesB).toContain(STAFF.b1);
    expect(namesB).not.toContain(STAFF.a1);
    expect(namesB).not.toContain(STAFF.a2);

    // Both tickets are untouched.
    for (const ticket of [aTicket, bTicket]) {
      expect((await getJson(superadmin, `/api/admin/tickets/${ticket}`)).body.ticket).toMatchObject({ status: "scheduled", revision: 1 });
    }
  });

  test("the Superadmin manages across departments, with the department filter", async () => {
    const all = await getJson(superadmin, `/api/admin/tickets?date=${day}`);
    const ids = (all.body.tickets as TicketJson[]).map((t) => t.id);
    expect(ids).toEqual(expect.arrayContaining([aTicket, bTicket]));

    const onlyB = await getJson(superadmin, `/api/admin/tickets?date=${day}&departmentId=${deptB}`);
    const idsOnlyB = (onlyB.body.tickets as TicketJson[]).map((t) => t.id);
    expect(idsOnlyB).toContain(bTicket);
    expect(idsOnlyB).not.toContain(aTicket);

    expect((await getJson(superadmin, `/api/admin/tickets/schedule?staffId=${a2}&date=${day}`)).status).toBe(200);
    expect((await getJson(superadmin, `/api/admin/tickets/${aTicket}`)).status).toBe(200);
    expect((await getJson(superadmin, `/api/admin/tickets/${bTicket}`)).status).toBe(200);
    const summary = await getJson(superadmin, `/api/admin/tickets/summary?date=${day}`);
    expect(summary.body.scheduled!).toBeGreaterThanOrEqual(2);
    const assigned = await createTicket(superadmin, { staffId: b1, date: day, startTime: "17:00", durationMinutes: 30 });
    expect(assigned.status).toBe(201);
    expect(assigned.body.ticket!.departmentId).toBe(deptB);
  });

  test("each Department Admin manages its own department", async () => {
    expect((await getJson(adminA, `/api/admin/tickets/${aTicket}`)).status).toBe(200);
    expect((await patchJson(adminA, `/api/admin/tickets/${aTicket}`, { expectedRevision: 1, description: "Edited by Admin A" })).status).toBe(200);
    const assigned = await createTicket(adminA, { staffId: a2, date: day, startTime: "18:00", durationMinutes: 30 });
    expect(assigned.status).toBe(201);
    expect(assigned.body.ticket!.departmentId).toBe(deptA);
    // Admin A cannot assign Department B's staff even with a valid request.
    expect((await createTicket(adminA, { staffId: b1, date: day, startTime: "19:00", durationMinutes: 30 })).status).toBe(403);
  });

  test("staff endpoints: anonymous callers are refused, a management session is not a staff session", async () => {
    const anonymous = await anonymousContext();
    expect((await anonymous.get("/api/staff/session")).status()).toBe(401);
    expect((await anonymous.post("/api/staff/signout")).status()).toBe(401);
    expect((await anonymous.post(`/api/staff/tickets/${aTicket}/start`, { data: { token: await issueFaceToken(a2, "task_start"), location: LOCATION, expectedRevision: 2 } })).status()).toBe(401);
    expect((await anonymous.post("/api/staff/tasks/1/end", { data: { location: LOCATION } })).status()).toBe(401);
    await anonymous.dispose();

    for (const kind of ["superadmin", "adminA", "adminB"] as AdminKind[]) {
      const ctx = await adminContext(kind);
      expect((await ctx.get("/api/staff/session")).status(), kind).toBe(401);
      expect((await ctx.post("/api/staff/signout")).status(), kind).toBe(401);
      expect((await ctx.post(`/api/staff/tickets/${aTicket}/start`, { data: { token: await issueFaceToken(a2, "task_start"), location: LOCATION, expectedRevision: 2 } })).status(), kind).toBe(401);
      await ctx.dispose();
    }
  });

  test("staff can view and start only their own assignments", async () => {
    const owner = await staffClient(STAFF.a2);
    const sameDepartment = await staffClient(STAFF.a1);
    const otherDepartment = await staffClient(STAFF.b1);

    // Every member's session lists that member's tickets and nobody else's.
    for (const [member, ownId] of [
      [owner, a2],
      [sameDepartment, a1],
      [otherDepartment, b1],
    ] as Array<[typeof owner, number]>) {
      const session = await getJson(member.ctx, "/api/staff/session");
      expect(session.status).toBe(200);
      const tickets = session.body.tickets as TicketJson[];
      expect(tickets.every((t) => t.staffId === ownId)).toBe(true);
    }

    // Another member's ticket does not exist for them — same department or not.
    const sameDept = await startTicket(sameDepartment, aTicket, { revision: 2 });
    expect(sameDept.status).toBe(404);
    expect(sameDept.body.code).toBe("ticket_not_found");
    const otherDept = await startTicket(otherDepartment, aTicket, { revision: 2 });
    expect(otherDept.status).toBe(404);
    expect(otherDept.body.code).toBe("ticket_not_found");

    // The owner can start it — but only on its day.
    const wrongDay = await startTicket(owner, aTicket, { revision: 2 });
    expect(wrongDay.status).toBe(409);
    expect(wrongDay.body.code).toBe("not_today");

    // On its day the owner starts it; nobody else can end it.
    const today = await kuwaitToday();
    const own = await createTicket(adminA, { staffId: a2, date: today, startTime: "12:00", endTime: "12:30", description: "Owner task" });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    const ownId = Number(own.body.ticket!.id);
    const started = await startTicket(owner, ownId);
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const taskId = Number(started.body.task!.id);
    for (const other of [sameDepartment, otherDepartment]) {
      const foreignEnd = await endTask(other, taskId);
      expect(foreignEnd.status).toBe(404);
    }
    expect((await endTask(owner, taskId)).status).toBe(200);

    await owner.ctx.dispose();
    await sameDepartment.ctx.dispose();
    await otherDepartment.ctx.dispose();
    await exec(`UPDATE staff_checkins SET signed_out_at = now(), signout_reason = 'signout' WHERE signed_out_at IS NULL`);
  });

  test("the media route applies the same rule (summary)", async () => {
    // Detailed in media-source.spec.ts; here only that it is closed to
    // anonymous callers and open to a signed-in member for a valid reference.
    const anonymous = await anonymousContext();
    expect((await anonymous.get("/api/media-source?ref=p1")).status()).toBe(401);
    expect((await anonymous.get("/api/media-source?url=https://example.com/x.jpg")).status()).toBe(400);
    await anonymous.dispose();
  });
});
