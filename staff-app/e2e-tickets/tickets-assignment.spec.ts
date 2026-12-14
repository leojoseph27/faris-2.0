import { expect, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { STAFF } from "./env";
import {
  eventsOf,
  exec,
  kuwaitDay,
  kuwaitInstants,
  openClient,
  row,
  rows,
  ticketById,
  userIdByName,
} from "./db";
import { DETAILS,
  adminContext,
  createTicket,
  getJson,
  nextRequestId,
  patchJson,
  postJson,
  type NewTicket,
  type TicketBody,
} from "./helpers";

/**
 * Assignment tests 1–16 of the specification, the numbering rules for a
 * member or date change, the database-level overlap rules (C1, S1) with real
 * concurrent requests, and tickets around Kuwait midnight while the server
 * runs on America/Los_Angeles (A2).
 *
 * Scheduling scenarios use other Kuwait days than today, so no status
 * evaluation interferes; every wall-clock time is Asia/Kuwait.
 */

let adminA: APIRequestContext;
let superadmin: APIRequestContext;
let a1: number;
let a2: number;
let b1: number;
let day: string;

/** The instant of a Kuwait wall-clock time, as the API returns it. */
async function iso(date: string, time: string): Promise<string> {
  return (await kuwaitInstants(date, time, time)).start.toISOString();
}

async function countTickets(): Promise<number> {
  const r = await row<{ n: string }>(`SELECT count(*)::text AS n FROM task_tickets`);
  return Number(r!.n);
}

/** The number the next ticket of this member and day would receive. */
async function nextSeqOf(staffId: number, date: string): Promise<number> {
  const r = await row<{ n: string }>(
    `SELECT coalesce(max(seq), 0)::text AS n FROM task_tickets WHERE staff_id = $1 AND scheduled_date = $2::date`,
    [staffId, date],
  );
  return Number(r!.n) + 1;
}

test.beforeAll(async () => {
  adminA = await adminContext("adminA");
  superadmin = await adminContext("superadmin");
  a1 = await userIdByName(STAFF.a1);
  a2 = await userIdByName(STAFF.a2);
  b1 = await userIdByName(STAFF.b1);
  day = await kuwaitDay(1);
});

test.afterAll(async () => {
  await adminA.dispose();
  await superadmin.dispose();
});

test.describe("assignment tests 1–16", () => {
  test("1–2. the first task of a member's day is Task #1", async () => {
    const before = await getJson(adminA, `/api/admin/tickets/schedule?staffId=${a1}&date=${day}`);
    expect(before.status).toBe(200);
    expect(before.body.nextSeq).toBe(1);

    const res = await createTicket(adminA, { staffId: a1, date: day, startTime: "09:00", durationMinutes: 120 });
    expect(res.status).toBe(201);
    expect(res.body.created).toBe(true);
    expect(res.body.ticket).toMatchObject({ staffId: a1, seq: 1, status: "scheduled", revision: 1, scheduledDate: day });
    expect(res.body.ticket!.scheduledStart).toBe(await iso(day, "09:00"));
    expect(res.body.ticket!.scheduledEnd).toBe(await iso(day, "11:00"));
    expect(res.body.ticket!.originalScheduledStart).toBe(res.body.ticket!.scheduledStart);

    const stored = await row(
      `SELECT scheduled_date::text AS scheduled_date, department_id, request_id FROM task_tickets WHERE id = $1`,
      [res.body.ticket!.id],
    );
    expect(stored!.scheduled_date).toBe(day);
    expect(stored!.department_id).toBeTruthy();

    const events = await eventsOf(Number(res.body.ticket!.id));
    expect(events.map((e) => e.event_type)).toEqual(["created"]);
    expect(events[0].actor_role).toBe("admin");
    expect(events[0].actor_id).toBeTruthy();
  });

  test("3–4. the second task continues the sequence and lists in schedule order", async () => {
    const res = await createTicket(adminA, { staffId: a1, date: day, startTime: "11:00", endTime: "13:00" });
    expect(res.status).toBe(201);
    expect(res.body.ticket).toMatchObject({ seq: 2, scheduledDate: day });
    expect(res.body.ticket!.scheduledEnd).toBe(await iso(day, "13:00"));

    const list = await getJson(adminA, `/api/admin/tickets?date=${day}&staffId=${a1}`);
    expect(list.status).toBe(200);
    expect(list.body.tickets!.map((t) => t.seq)).toEqual([1, 2]);
    expect(list.body.kuwaitDate).toBe(await kuwaitDay(0));
  });

  test("5–6. different staff members can be assigned the same time", async () => {
    const forA2 = await createTicket(adminA, { staffId: a2, date: day, startTime: "09:00", durationMinutes: 120 });
    const forB1 = await createTicket(superadmin, { staffId: b1, date: day, startTime: "09:00", durationMinutes: 120 });
    expect(forA2.status).toBe(201);
    expect(forB1.status).toBe(201);
    expect(forA2.body.ticket).toMatchObject({ staffId: a2, seq: 1 });
    expect(forB1.body.ticket).toMatchObject({ staffId: b1, seq: 1 });
  });

  test("7–8. an overlapping task for the same member is rejected and not stored", async () => {
    const before = await countTickets();
    const res = await createTicket(adminA, { staffId: a1, date: day, startTime: "10:30", endTime: "12:00" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("overlap");
    expect(res.body.conflict).toMatchObject({ seq: 1 });
    expect(res.body.error).toContain("#1");
    expect(await countTickets()).toBe(before);

    // Overlapping on the left, on the right and from inside are rejected too.
    const left = await createTicket(adminA, { staffId: a1, date: day, startTime: "08:00", endTime: "09:30" });
    const right = await createTicket(adminA, { staffId: a1, date: day, startTime: "12:30", endTime: "13:30" });
    const inside = await createTicket(adminA, { staffId: a1, date: day, startTime: "09:15", endTime: "09:45" });
    expect([left, right, inside].map((r) => r.body.code)).toEqual(["overlap", "overlap", "overlap"]);
  });

  test("9. back-to-back tasks are allowed", async () => {
    const atEnd = await createTicket(adminA, { staffId: a1, date: day, startTime: "13:00", durationMinutes: 60 });
    expect(atEnd.status).toBe(201);
    expect(atEnd.body.ticket).toMatchObject({ seq: 3 });
    const beforeStart = await createTicket(adminA, { staffId: a1, date: day, startTime: "08:00", endTime: "09:00" });
    expect(beforeStart.status).toBe(201);
    const after = await createTicket(adminA, { staffId: a1, date: day, startTime: "14:00", endTime: "15:00" });
    expect(after.status).toBe(201);
  });

  test("10. duration and end time are calculated, checked and must agree", async () => {
    const cases: Array<{ input: Pick<NewTicket, "startTime"> & Partial<NewTicket>; status: number; code?: string; end?: string }> = [
      { input: { startTime: "16:00", durationMinutes: 90 }, status: 201, end: "17:30" },
      { input: { startTime: "18:00", endTime: "18:45" }, status: 201, end: "18:45" },
      { input: { startTime: "19:00", durationMinutes: 30, endTime: "19:30" }, status: 201, end: "19:30" },
      { input: { startTime: "20:00", durationMinutes: 30, endTime: "21:00" }, status: 400, code: "schedule_mismatch" },
      { input: { startTime: "20:00", durationMinutes: 0 }, status: 400, code: "invalid_duration" },
      { input: { startTime: "20:00", endTime: "19:00" }, status: 400, code: "end_before_start" },
      { input: { startTime: "20:00" }, status: 400, code: "schedule_incomplete" },
      { input: { startTime: "9:00", durationMinutes: 60 }, status: 400, code: "invalid_start_time" },
      { input: { startTime: "20:00", durationMinutes: 60.5 }, status: 400, code: "invalid_duration" },
      { input: { startTime: "20:00", durationMinutes: 60, endTime: "20:60" }, status: 400, code: "invalid_end_time" },
      { input: { startTime: "23:30", durationMinutes: 60 }, status: 400, code: "cross_midnight" },
    ];
    for (const c of cases) {
      const res = await createTicket(adminA, { staffId: a2, date: day, ...c.input });
      expect(res.status, JSON.stringify(c.input)).toBe(c.status);
      if (c.code) expect(res.body.code, JSON.stringify(c.input)).toBe(c.code);
      if (c.end) expect(res.body.ticket!.scheduledEnd, c.end).toBe(await iso(day, c.end));
    }

    const badDate = await createTicket(adminA, { staffId: a2, date: "2026-13-40", startTime: "10:00", durationMinutes: 60 });
    expect(badDate.status).toBe(400);
    expect(badDate.body.code).toBe("invalid_date");

    const blank = await postJson(adminA, "/api/admin/tickets", {
      staffId: a2,
      date: day,
      startTime: "21:00",
      durationMinutes: 60,
      description: "   ",
      ...DETAILS,
      requestId: nextRequestId(),
    });
    expect(blank.status).toBe(400);
    expect(blank.body.code).toBe("invalid_issue");

    const nobody = await createTicket(adminA, { staffId: 999999, date: day, startTime: "21:00", durationMinutes: 60 });
    expect(nobody.status).toBe(404);
    expect(nobody.body.code).toBe("staff_not_found");
  });

  test("11. changing the date takes the next number of the new day and records the reschedule", async () => {
    const created = await createTicket(adminA, { staffId: a2, date: day, startTime: "17:45", durationMinutes: 15 });
    const id = Number(created.body.ticket!.id);
    const seqBefore = created.body.ticket!.seq;
    const startBefore = created.body.ticket!.scheduledStart;
    const later = await kuwaitDay(3);
    const laterSeq = await nextSeqOf(a2, later);
    expect(laterSeq).toBe(1);

    const res = await patchJson(adminA, `/api/admin/tickets/${id}`, {
      expectedRevision: 1,
      staffId: a2,
      date: later,
      startTime: "14:00",
      durationMinutes: 60,
    });
    expect(res.status).toBe(200);
    expect(res.body.ticket).toMatchObject({ id, staffId: a2, scheduledDate: later, seq: 1, revision: 2 });
    expect(res.body.ticket!.scheduledStart).toBe(await iso(later, "14:00"));
    // The schedule as first assigned is kept.
    expect(res.body.ticket!.originalScheduledStart).toBe(startBefore);

    const events = await eventsOf(id);
    expect(events.map((e) => e.event_type)).toEqual(["created", "rescheduled"]);
    const change = events[1];
    expect(change.actor_role).toBe("admin");
    expect(change.actor_id).toBeTruthy();
    expect(change.previous).toMatchObject({ staffId: a2, seq: seqBefore, scheduledDate: day });
    expect(change.next).toMatchObject({ staffId: a2, seq: 1, scheduledDate: later });
    expect((change.previous as { scheduledStart: string }).scheduledStart).toBe(startBefore);
    expect((change.next as { scheduledStart: string }).scheduledStart).toBe(await iso(later, "14:00"));

    // The number it left behind is never handed out again.
    const next = await createTicket(adminA, { staffId: a2, date: day, startTime: "21:30", durationMinutes: 30 });
    expect(next.status).toBe(201);
    expect(next.body.ticket!.seq).toBe(seqBefore + 1);
  });

  test("12–14. changing the staff member takes that member's next number and keeps the previous assignment", async () => {
    const created = await createTicket(adminA, { staffId: a1, date: day, startTime: "15:00", endTime: "16:00" });
    const id = Number(created.body.ticket!.id);
    const expectedSeq = await nextSeqOf(a2, day);

    const res = await patchJson(adminA, `/api/admin/tickets/${id}`, {
      expectedRevision: 1,
      staffId: a2,
      date: day,
      startTime: "15:00",
      endTime: "16:00",
    });
    expect(res.status).toBe(200);
    // Same ticket, new member, that member's next number.
    expect(res.body.ticket).toMatchObject({ id, staffId: a2, staffName: STAFF.a2, seq: expectedSeq, revision: 2 });
    expect(res.body.ticket!.scheduledStart).toBe(created.body.ticket!.scheduledStart);

    const events = await eventsOf(id);
    expect(events.map((e) => e.event_type)).toEqual(["created", "reassigned"]);
    expect(events[1].previous).toMatchObject({
      staffId: a1,
      staffName: STAFF.a1,
      scheduledDate: day,
      seq: created.body.ticket!.seq,
      scheduledStart: created.body.ticket!.scheduledStart,
      scheduledEnd: created.body.ticket!.scheduledEnd,
    });
    expect(events[1].next).toMatchObject({ staffId: a2, staffName: STAFF.a2, scheduledDate: day, seq: expectedSeq });

    // A new ticket for the first member does not reuse the vacated number.
    const fresh = await createTicket(adminA, { staffId: a1, date: day, startTime: "16:30", durationMinutes: 30 });
    expect(fresh.status).toBe(201);
    expect(fresh.body.ticket!.seq).not.toBe(created.body.ticket!.seq);
    expect(fresh.body.ticket!.seq).toBeGreaterThan(created.body.ticket!.seq);

    // The counter of the first member's day only moved forward.
    const counters = await rows(
      `SELECT last_seq FROM task_ticket_counters WHERE staff_id = $1 AND scheduled_date = $2::date`,
      [a1, day],
    );
    expect(Number(counters[0].last_seq)).toBeGreaterThanOrEqual(fresh.body.ticket!.seq);
  });

  test("editing only the time or the description keeps the number", async () => {
    const created = await createTicket(adminA, { staffId: a2, date: day, startTime: "20:30", durationMinutes: 20 });
    const id = Number(created.body.ticket!.id);

    const time = await patchJson(adminA, `/api/admin/tickets/${id}`, {
      expectedRevision: 1,
      staffId: a2,
      date: day,
      startTime: "21:00",
      durationMinutes: 20,
    });
    expect(time.status).toBe(200);
    expect(time.body.ticket).toMatchObject({ seq: created.body.ticket!.seq, scheduledDate: day, revision: 2 });

    const description = await patchJson(adminA, `/api/admin/tickets/${id}`, {
      expectedRevision: 2,
      description: "Updated description",
    });
    expect(description.status).toBe(200);
    expect(description.body.ticket).toMatchObject({
      seq: created.body.ticket!.seq,
      description: "Updated description",
      revision: 3,
    });

    const events = await eventsOf(id);
    expect(events.map((e) => e.event_type)).toEqual(["created", "edited_time", "edited_description"]);
    expect(events[1].next).toMatchObject({ seq: created.body.ticket!.seq });
    expect(events[2].previous).toMatchObject({ description: created.body.ticket!.description });
  });

  test("an edit based on an old revision is refused", async () => {
    const created = await createTicket(adminA, { staffId: a2, date: day, startTime: "22:30", durationMinutes: 10 });
    const id = Number(created.body.ticket!.id);
    const first = await patchJson(adminA, `/api/admin/tickets/${id}`, { expectedRevision: 1, description: "First" });
    expect(first.status).toBe(200);
    const stale = await patchJson(adminA, `/api/admin/tickets/${id}`, { expectedRevision: 1, description: "Second" });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("stale_revision");
    const after = await getJson(adminA, `/api/admin/tickets/${id}`);
    expect(after.status).toBe(200);
    expect(after.body.ticket).toMatchObject({ description: "First", revision: 2 });
    expect(after.body.history).toHaveLength(2);
  });

  test("15. concurrent conflicting assignments: exactly one wins", async () => {
    const attempts = await Promise.all([
      createTicket(adminA, { staffId: a1, date: day, startTime: "17:00", endTime: "18:00" }),
      createTicket(adminA, { staffId: a1, date: day, startTime: "17:30", endTime: "18:30" }),
    ]);
    expect(attempts.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(attempts.find((r) => r.status === 409)!.body.code).toBe("overlap");

    // Two Admins at once, for the same member and slot.
    const race = await Promise.all([
      createTicket(adminA, { staffId: a2, date: day, startTime: "23:00", durationMinutes: 20 }),
      createTicket(superadmin, { staffId: a2, date: day, startTime: "23:10", durationMinutes: 20 }),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  test("15. simultaneous assignments get distinct numbers", async () => {
    const anotherDay = await kuwaitDay(5);
    const times = ["08:00", "09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00"];
    const results = await Promise.all(
      times.map((startTime) => createTicket(adminA, { staffId: a1, date: anotherDay, startTime, durationMinutes: 60 })),
    );
    expect(results.map((r) => r.status)).toEqual(times.map(() => 201));
    const seqs = results.map((r) => r.body.ticket!.seq).sort((x, y) => x - y);
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const schedule = await getJson(adminA, `/api/admin/tickets/schedule?staffId=${a1}&date=${anotherDay}`);
    expect(schedule.body.nextSeq).toBe(9);
  });

  test("16. the same idempotency key yields one ticket", async () => {
    const requestId = nextRequestId();
    const body = {
      staffId: b1,
      date: day,
      startTime: "12:00",
      durationMinutes: 30,
      requestId,
      description: "Idempotent",
      ...DETAILS,
    };
    const both = await Promise.all([
      postJson(superadmin, "/api/admin/tickets", body),
      postJson(superadmin, "/api/admin/tickets", body),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(both[0].body.ticket!.id).toBe(both[1].body.ticket!.id);
    const again = await postJson(superadmin, "/api/admin/tickets", body);
    expect(again.status).toBe(200);
    expect(again.body.created).toBe(false);
    expect(again.body.ticket!.id).toBe(both[0].body.ticket!.id);

    const count = await row<{ n: string }>(`SELECT count(*)::text AS n FROM task_tickets WHERE request_id = $1`, [requestId]);
    expect(count!.n).toBe("1");
  });

  test("the database rejects a duplicate number (23505)", async () => {
    const existing = await row<{ staff_id: number; seq: number }>(
      `SELECT staff_id, seq FROM task_tickets WHERE staff_id = $1 AND scheduled_date = $2::date LIMIT 1`,
      [a1, day],
    );
    expect(existing).toBeTruthy();
    const { start, end } = await kuwaitInstants(day, "20:00", "20:30");
    await expect(
      exec(
        `INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                                   original_scheduled_start, original_scheduled_end, request_id)
         SELECT $1, department_id, $2, 'Duplicate number', $3, $4, $3, $4, $5 FROM users WHERE id = $1`,
        [existing!.staff_id, existing!.seq, start, end, nextRequestId()],
      ),
    ).rejects.toMatchObject({ code: "23505", constraint: "uq_task_tickets_staff_day_seq" });
  });
});

test.describe("overlap protection at the database level (C1, S1)", () => {
  const C1_DAY_OFFSET = 8;
  // Created by the first test that needs them: Playwright re-runs beforeAll
  // hooks in a fresh worker after a failure, so shared fixtures are made once,
  // inside a test, and looked up again afterwards.
  let slotTicket = 0;
  let other = 0;

  test("a cancelled ticket frees its slot, keeps its number and stays cancelled", async () => {
    const d = await kuwaitDay(C1_DAY_OFFSET);
    const a = await createTicket(adminA, { staffId: a1, date: d, startTime: "09:00", endTime: "11:00" });
    const b = await createTicket(adminA, { staffId: a1, date: d, startTime: "13:00", endTime: "14:00" });
    expect([a.status, b.status]).toEqual([201, 201]);
    slotTicket = Number(a.body.ticket!.id);
    other = Number(b.body.ticket!.id);

    // While A is active, a ticket in its slot is refused.
    const blocked = await createTicket(adminA, { staffId: a1, date: d, startTime: "10:00", endTime: "10:30" });
    expect(blocked.body.code).toBe("overlap");

    const cancel = await postJson(adminA, `/api/admin/tickets/${slotTicket}/cancel`, { reason: "Not needed" });
    expect(cancel.status).toBe(200);
    expect(cancel.body.ticket).toMatchObject({ id: slotTicket, status: "cancelled", cancellationReason: "Not needed" });
    const seqBefore = cancel.body.ticket!.seq;

    const now = await createTicket(adminA, { staffId: a1, date: d, startTime: "10:00", endTime: "10:30" });
    expect(now.status).toBe(201);

    const cancelled = await ticketById(slotTicket);
    expect(cancelled!.status).toBe("cancelled");
    expect(Number(cancelled!.seq)).toBe(seqBefore);
    expect(cancelled!.cancelled_by).toBeTruthy();

    // There is no un-cancel: the cancelled ticket is read-only.
    const edit = await patchJson(adminA, `/api/admin/tickets/${slotTicket}`, { expectedRevision: 2, description: "Revive" });
    expect(edit.status).toBe(409);
    expect(edit.body.code).toBe("ticket_cancelled");
    const again = await postJson(adminA, `/api/admin/tickets/${slotTicket}/cancel`, {});
    expect(again.status).toBe(200);
    const events = await eventsOf(slotTicket);
    expect(events.filter((e) => e.event_type === "cancelled")).toHaveLength(1);

    // The database itself refuses to give the cancelled ticket its range back.
    await expect(exec(`UPDATE task_tickets SET status = 'scheduled' WHERE id = $1`, [slotTicket])).rejects.toMatchObject({
      code: "23P01",
      constraint: "task_tickets_no_overlap",
    });
    const still = await ticketById(slotTicket);
    expect(still!.status).toBe("cancelled");
  });

  test("a completed ticket does not block its slot", async () => {
    const d = await kuwaitDay(C1_DAY_OFFSET);
    await exec(`UPDATE task_tickets SET status = 'completed' WHERE id = $1`, [other]);
    const res = await createTicket(adminA, { staffId: a1, date: d, startTime: "13:30", endTime: "14:00" });
    expect(res.status).toBe(201);
  });

  test("race: cancelling A while B is created in A's slot, in every order", async () => {
    const d = await kuwaitDay(9);
    const orders = ["cancel-first", "create-first", "simultaneous"] as const;
    for (const [index, order] of orders.entries()) {
      const hour = String(6 + index).padStart(2, "0");
      const a = await createTicket(adminA, { staffId: a1, date: d, startTime: `${hour}:00`, endTime: `${hour}:30` });
      expect(a.status, order).toBe(201);
      const aId = Number(a.body.ticket!.id);
      const inSlot = () => ({
        staffId: a1,
        date: d,
        startTime: `${hour}:10`,
        endTime: `${hour}:20`,
        description: "Inside the cancelled slot",
        ...DETAILS,
        requestId: nextRequestId(),
      });
      const cancelA = () => postJson(adminA, `/api/admin/tickets/${aId}/cancel`, { reason: order });

      let create: TicketBody;
      if (order === "cancel-first") {
        expect((await cancelA()).status).toBe(200);
        create = await postJson(adminA, "/api/admin/tickets", inSlot());
        expect(create.status).toBe(201);
      } else if (order === "create-first") {
        create = await postJson(adminA, "/api/admin/tickets", inSlot());
        expect(create.status).toBe(409);
        expect((await cancelA()).status).toBe(200);
        create = await postJson(adminA, "/api/admin/tickets", inSlot());
        expect(create.status).toBe(201);
      } else {
        const [c, k] = await Promise.all([postJson(adminA, "/api/admin/tickets", inSlot()), cancelA()]);
        expect(k.status).toBe(200);
        expect([201, 409], JSON.stringify(c.body)).toContain(c.status);
        create = c;
      }

      // Whatever the order, the invariant holds: a B in the slot can only
      // exist together with a cancelled A. When the create lost the race it
      // is simply refused (the Admin retries) and A ends cancelled or active.
      const aRow = await ticketById(aId);
      if (create.status === 201) {
        expect(aRow!.status, order).toBe("cancelled");
      } else {
        expect(create.body.code, order).toBe("overlap");
        expect(["scheduled", "cancelled"], order).toContain(aRow!.status);
        await cancelA();
      }
    }
  });

  test("S1: two cancelled overlapping tickets re-activated at once — only one succeeds", async () => {
    const d = await kuwaitDay(10);
    const first = await createTicket(adminA, { staffId: a1, date: d, startTime: "09:00", endTime: "10:00" });
    const firstId = Number(first.body.ticket!.id);
    expect((await postJson(adminA, `/api/admin/tickets/${firstId}/cancel`, { reason: "S1" })).status).toBe(200);
    const second = await createTicket(adminA, { staffId: a1, date: d, startTime: "09:30", endTime: "10:30" });
    const secondId = Number(second.body.ticket!.id);
    expect((await postJson(adminA, `/api/admin/tickets/${secondId}/cancel`, { reason: "S1" })).status).toBe(200);

    const c1 = await openClient();
    const c2 = await openClient();
    try {
      await c1.query("BEGIN");
      await c1.query(`UPDATE task_tickets SET status = 'scheduled' WHERE id = $1`, [firstId]);
      // Re-activating the overlapping ticket while the first change is still
      // uncommitted: the database makes the second transaction wait for the
      // first, and then rejects it.
      const secondAttempt = (async () => {
        await c2.query("BEGIN");
        await c2.query(`UPDATE task_tickets SET status = 'scheduled' WHERE id = $1`, [secondId]);
        await c2.query("COMMIT");
      })();
      await new Promise((resolve) => setTimeout(resolve, 400));
      await c1.query("COMMIT");
      await expect(secondAttempt).rejects.toMatchObject({ code: "23P01", constraint: "task_tickets_no_overlap" });
      await c2.query("ROLLBACK").catch(() => undefined);
    } finally {
      await c1.end();
      await c2.end();
    }
    const states = await rows<{ id: string; status: string }>(
      `SELECT id::text AS id, status FROM task_tickets WHERE id = ANY($1::int[]) ORDER BY id`,
      [[firstId, secondId]],
    );
    expect(states.map((s) => s.status)).toEqual(["scheduled", "cancelled"]);
  });
});

test.describe("around Kuwait midnight, server on America/Los_Angeles (A2)", () => {
  test("late and early tickets belong to different days and are numbered independently", async () => {
    const today = await kuwaitDay(11);
    const tomorrow = await kuwaitDay(12);
    const late = await createTicket(adminA, { staffId: a2, date: today, startTime: "23:30", endTime: "23:59" });
    const early = await createTicket(adminA, { staffId: a2, date: tomorrow, startTime: "00:00", endTime: "00:30" });
    expect(late.status).toBe(201);
    expect(early.status).toBe(201);
    expect(late.body.ticket).toMatchObject({ scheduledDate: today, seq: 1 });
    expect(early.body.ticket).toMatchObject({ scheduledDate: tomorrow, seq: 1 });
    // On the server's clock the early ticket is still the previous day.
    const laDate = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(early.body.ticket!.scheduledStart));
    expect(laDate).not.toBe(tomorrow);

    const crossDuration = await createTicket(adminA, { staffId: a2, date: today, startTime: "23:30", durationMinutes: 60 });
    expect(crossDuration.status).toBe(400);
    expect(crossDuration.body.code).toBe("cross_midnight");
    const crossEnd = await createTicket(adminA, { staffId: a2, date: today, startTime: "23:30", endTime: "00:15" });
    expect(crossEnd.status).toBe(400);
    expect(["cross_midnight", "end_before_start"]).toContain(crossEnd.body.code);

    const todayList = await getJson(adminA, `/api/admin/tickets?date=${today}&staffId=${a2}`);
    expect(todayList.body.tickets!.map((t) => t.scheduledStart)).toEqual([late.body.ticket!.scheduledStart]);
    const tomorrowList = await getJson(adminA, `/api/admin/tickets?date=${tomorrow}&staffId=${a2}`);
    expect(tomorrowList.body.tickets!.map((t) => t.scheduledStart)).toEqual([early.body.ticket!.scheduledStart]);

    // The next-number hints follow the Kuwait day, not the server's.
    const lateSchedule = await getJson(adminA, `/api/admin/tickets/schedule?staffId=${a2}&date=${today}`);
    expect(lateSchedule.body.nextSeq).toBe(2);
    const earlySchedule = await getJson(adminA, `/api/admin/tickets/schedule?staffId=${a2}&date=${tomorrow}`);
    expect(earlySchedule.body.nextSeq).toBe(2);
  });
});
