import { expect, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { LOCATION, STAFF } from "./env";
import {
  eventsOf,
  exec,
  kuwaitDay,
  kuwaitInstants,
  kuwaitMinuteOfDay,
  kuwaitMinutesAhead,
  kuwaitMinutesAgo,
  moveTicket,
  row,
  rows,
  ticketById,
  userIdByName,
} from "./db";
import {
  adminContext,
  createTicket,
  endTask,
  getJson,
  patchJson,
  staffClient,
  startTicket,
  type StaffClient,
  type TicketJson,
} from "./helpers";

/**
 * Delayed and overdue tests 17–25 of the specification, at API level with the
 * real database clock.
 *
 * The tickets are created for today in Kuwait through the API and then moved
 * into the past directly in the database (the only way a ticket can be in the
 * past right after creation); every rule under test is then applied by the
 * server. The windows need the Kuwait day to be between 42 minutes and 21
 * hours old; outside that range the tests are skipped, not failed.
 */

let adminA: APIRequestContext;
let a1: number;
let today: string;
let parkDay = "";
let parked = 0;
let staff: StaffClient;

/** Skips the test unless past and future windows fit into the Kuwait day. */
async function requireWindows(): Promise<void> {
  const minute = await kuwaitMinuteOfDay();
  test.skip(minute < 42 || minute > 21 * 60, `needs a Kuwait day between 42 min and 21 h old (now ${Math.floor(minute)} min)`);
}

/**
 * Leaves only what a test needs: no running task, no open ticket of the
 * member today. Earlier tests of this spec (or a failed one) never interfere.
 */
async function cleanSlate(): Promise<void> {
  await exec(`UPDATE tasks SET status = 'completed', end_time = now() WHERE labor_id = $1 AND status = 'active'`, [a1]);
  await exec(`UPDATE task_tickets SET status = 'completed' WHERE staff_id = $1 AND status = 'in_progress'`, [a1]);
  await exec(
    `UPDATE task_tickets SET status = 'cancelled', revision = revision + 1
     WHERE staff_id = $1 AND scheduled_date = $2::date AND status IN ('scheduled', 'delayed', 'overdue')`,
    [a1, today],
  );
}

/** Creates a ticket for the member and moves it today to [start, end). */
async function ticketAt(start: string, end: string): Promise<number> {
  // New tickets are created on a far day, each in its own parking slot, so
  // two of them can never collide while being created.
  parked += 1;
  const hour = String(Math.floor(parked / 4)).padStart(2, "0");
  const parkStart = `${hour}:${String((parked % 4) * 15).padStart(2, "0")}`;
  const parkEnd = `${hour}:${String((parked % 4) * 15 + 10).padStart(2, "0")}`;
  const created = await createTicket(adminA, { staffId: a1, date: parkDay, startTime: parkStart, endTime: parkEnd });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = Number(created.body.ticket!.id);
  await moveTicket(id, today, start, end);
  return id;
}

async function instant(time: string): Promise<string> {
  return (await kuwaitInstants(today, time, time)).start.toISOString();
}

async function statusOf(id: number): Promise<string> {
  return (await ticketById(id))!.status as string;
}

async function ticketInList(id: number): Promise<TicketJson> {
  const list = await getJson(adminA, `/api/admin/tickets?date=${today}`);
  expect(list.status).toBe(200);
  return list.body.tickets!.find((t) => t.id === id)!;
}

async function taskCountFor(ticketId: number): Promise<number> {
  const r = await row<{ n: string }>(`SELECT count(*)::text AS n FROM tasks WHERE ticket_id = $1`, [ticketId]);
  return Number(r!.n);
}

test.beforeAll(async () => {
  adminA = await adminContext("adminA");
  a1 = await userIdByName(STAFF.a1);
  today = await kuwaitDay(0);
  parkDay = await kuwaitDay(30);
  staff = await staffClient(STAFF.a1);
});

test.afterAll(async () => {
  await adminA.dispose();
  await staff.ctx.dispose();
});

test.describe("delayed and overdue tests 17–25", () => {
  test("17–18. an unstarted task that passed its scheduled end time becomes Overdue", async () => {
    await requireWindows();
    await cleanSlate();
    const id = await ticketAt(await kuwaitMinutesAgo(30), await kuwaitMinutesAgo(20));
    expect(await statusOf(id)).toBe("scheduled");

    const shown = await ticketInList(id);
    expect(shown.status).toBe("overdue");

    const events = await eventsOf(id);
    expect(events.map((e) => e.event_type)).toEqual(["created", "overdue"]);
    expect(events[1].actor_role).toBe("system");
    expect(events[1].previous).toEqual({ status: "scheduled" });
    expect(events[1].next).toEqual({ status: "overdue" });

    // It is never completed or started on its own.
    expect(await taskCountFor(id)).toBe(0);
    expect(await statusOf(id)).toBe("overdue");

    const summary = await getJson(adminA, `/api/admin/tickets/summary?date=${today}`);
    expect(summary.body.overdue!).toBeGreaterThanOrEqual(1);
    expect(summary.body.needsAttention).toBe(summary.body.overdue! + summary.body.delayed!);
  });

  test("19–22. an earlier task that overruns makes the next ones Delayed; they recover to Scheduled or Overdue", async () => {
    await requireWindows();
    await cleanSlate();
    // T1: the task that will overrun.  T3 and T2: the later assignments.
    const t1 = await ticketAt(await kuwaitMinutesAgo(40), await kuwaitMinutesAgo(32));
    const t3 = await ticketAt(await kuwaitMinutesAgo(32), await kuwaitMinutesAgo(24));
    const t2Start = await kuwaitMinutesAgo(15);
    const t2End = await kuwaitMinutesAhead(45);
    const t2 = await ticketAt(t2Start, t2End);
    const t2ScheduledStart = await instant(t2Start);

    // Nothing has started; tickets are only evaluated.
    expect(await taskCountFor(t1)).toBe(0);

    const started = await startTicket(staff, t1);
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    expect(started.body.ticket).toMatchObject({ id: t1, status: "in_progress", revision: 2 });

    // 19–20. The later assignments have reached their start time while the
    // member is still working on T1: both are delayed.
    expect((await ticketInList(t3)).status).toBe("delayed");
    expect((await ticketInList(t2)).status).toBe("delayed");
    expect((await eventsOf(t2)).map((e) => e.event_type)).toContain("delayed");

    const summary = await getJson(adminA, `/api/admin/tickets/summary?date=${today}`);
    expect(summary.body.delayed!).toBeGreaterThanOrEqual(2);

    // The staff member sees the delay, and the schedule itself is not moved.
    const session = await getJson(staff.ctx, "/api/staff/session");
    expect(session.status).toBe(200);
    const mine = session.body.tickets as TicketJson[];
    expect(mine.find((t) => t.id === t2)!.status).toBe("delayed");
    expect(mine.find((t) => t.id === t1)!.status).toBe("in_progress");
    expect(mine.find((t) => t.id === t2)!.scheduledStart).toBe(t2ScheduledStart);

    // 21. The earlier task ends.
    const ended = await endTask(staff, Number(started.body.task!.id));
    expect(ended.status).toBe(200);
    expect(await statusOf(t1)).toBe("completed");
    expect((await eventsOf(t1)).map((e) => e.event_type)).toEqual(["created", "started", "completed"]);

    // 22. T2 is still inside its window → Scheduled.  T3 has passed its end → Overdue.
    expect((await ticketInList(t2)).status).toBe("scheduled");
    expect((await ticketInList(t3)).status).toBe("overdue");
    expect((await eventsOf(t2)).map((e) => e.event_type)).toContain("delay_cleared");
    expect((await ticketInList(t2)).scheduledStart).toBe(t2ScheduledStart);

    // 23. Still nothing started by itself.
    expect(await taskCountFor(t2)).toBe(0);
    expect(await taskCountFor(t3)).toBe(0);
  });

  test("23. an overdue or delayed ticket can still be started on its day, one at a time", async () => {
    await requireWindows();
    await cleanSlate();
    // Two assignments whose time has passed: overdue once evaluated.
    const first = await ticketAt(await kuwaitMinutesAgo(30), await kuwaitMinutesAgo(20));
    const second = await ticketAt(await kuwaitMinutesAgo(18), await kuwaitMinutesAgo(10));
    expect((await ticketInList(first)).status).toBe("overdue");
    expect((await ticketInList(second)).status).toBe("overdue");

    const res = await startTicket(staff, first, { revision: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.ticket).toMatchObject({ id: first, status: "in_progress" });
    // The task carries the ticket's number.
    expect(res.body.task!.taskNumber).toBe(String((await ticketById(first))!.seq));

    // While it runs, no other ticket of the member can be started, and the
    // member cannot sign out.
    const busy = await startTicket(staff, second, { revision: 1 });
    expect(busy.status).toBe(409);
    expect(busy.body.code).toBe("member_busy");
    const signout = await staff.ctx.post("/api/staff/signout");
    expect(signout.status()).toBe(409);

    const ended = await endTask(staff, Number(res.body.task!.id));
    expect(ended.status).toBe(200);
    expect(await statusOf(first)).toBe("completed");
    // The second one was never touched by the first one's start or end.
    expect(await statusOf(second)).toBe("overdue");
    expect(await taskCountFor(second)).toBe(0);
  });

  test("24–25. a delayed ticket can be rescheduled, with history and overlap validation", async () => {
    await requireWindows();
    await cleanSlate();
    // A running task again, and a later assignment whose start has passed.
    const running = await ticketAt(await kuwaitMinutesAgo(40), await kuwaitMinutesAgo(32));
    expect((await startTicket(staff, running, { revision: 1 })).status).toBe(201);

    const delayed = await ticketAt(await kuwaitMinutesAgo(20), await kuwaitMinutesAhead(20));
    expect((await ticketInList(delayed)).status).toBe("delayed");
    const before = await ticketInList(delayed);
    const eventsBefore = (await eventsOf(delayed)).map((e) => e.event_type);

    // 24. A future slot today, free of the running task.
    const newStart = await kuwaitMinutesAhead(70);
    const newEnd = await kuwaitMinutesAhead(100);
    const ok = await patchJson(adminA, `/api/admin/tickets/${delayed}`, {
      expectedRevision: 1,
      staffId: a1,
      date: today,
      startTime: newStart,
      endTime: newEnd,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    // Number and original schedule are kept; the status is evaluated again.
    expect(ok.body.ticket).toMatchObject({ id: delayed, seq: before.seq, status: "scheduled", revision: 2 });
    expect(ok.body.ticket!.scheduledStart).toBe(await instant(newStart));
    expect(ok.body.ticket!.originalScheduledStart).toBe(before.originalScheduledStart);

    // 25. History: the change is recorded with previous and next times.
    const events = await eventsOf(delayed);
    expect(events.map((e) => e.event_type)).toEqual([...eventsBefore, "edited_time"]);
    const change = events[events.length - 1];
    expect(change.actor_role).toBe("admin");
    expect(change.previous).toMatchObject({ seq: before.seq, scheduledStart: before.scheduledStart });
    expect(change.next).toMatchObject({ seq: before.seq, scheduledStart: await instant(newStart) });

    // A reschedule into the running task's time is refused.
    const clash = await patchJson(adminA, `/api/admin/tickets/${delayed}`, {
      expectedRevision: 2,
      staffId: a1,
      date: today,
      startTime: await kuwaitMinutesAgo(38),
      endTime: await kuwaitMinutesAgo(34),
    });
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe("overlap");

    // A ticket that has started cannot be edited or cancelled.
    const editRunning = await patchJson(adminA, `/api/admin/tickets/${running}`, { expectedRevision: 2, description: "No" });
    expect(editRunning.status).toBe(409);
    expect(editRunning.body.code).toBe("not_editable");
    const cancelRunning = await adminA.post(`/api/admin/tickets/${running}/cancel`, { data: { reason: "No" } });
    expect(cancelRunning.status()).toBe(409);

    // Another day: the ticket cannot be started, the Admin must reschedule.
    const yesterday = await kuwaitDay(-1);
    await moveTicket(delayed, yesterday, "09:00", "10:00");
    const wrongDay = await startTicket(staff, delayed, { revision: 2 });
    expect(wrongDay.status).toBe(409);
    expect(wrongDay.body.code).toBe("not_today");

    const runningTask = await row<{ id: string }>(`SELECT id::text AS id FROM tasks WHERE ticket_id = $1`, [running]);
    expect((await endTask(staff, Number(runningTask!.id))).status).toBe(200);
  });

  test("the start is refused when the ticket changed after the member saw it", async () => {
    await requireWindows();
    await cleanSlate();
    const created = await createTicket(adminA, { staffId: a1, date: today, startTime: "23:50", endTime: "23:55" });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = Number(created.body.ticket!.id);
    const edited = await patchJson(adminA, `/api/admin/tickets/${id}`, { expectedRevision: 1, description: "Changed" });
    expect(edited.status).toBe(200);
    const stale = await startTicket(staff, id, { revision: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("stale_revision");

    const cancelled = await adminA.post(`/api/admin/tickets/${id}/cancel`, { data: { reason: "Done elsewhere" } });
    expect(cancelled.status()).toBe(200);
    const gone = await startTicket(staff, id, { revision: 3 });
    expect(gone.status).toBe(409);
    expect(gone.body.code).toBe("ticket_cancelled");
    expect(await taskCountFor(id)).toBe(0);
  });

  test("check-in location and task-start location are stored separately", async () => {
    await requireWindows();
    await cleanSlate();
    const res = await startTicket(staff, await ticketAt(await kuwaitMinutesAgo(40), await kuwaitMinutesAgo(30)), {
      revision: 1,
      location: { lat: 29.1, lng: 47.5 },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const taskId = Number(res.body.task!.id);
    const task = await row<{ start_location: unknown; department_id: unknown }>(
      `SELECT start_location, department_id FROM tasks WHERE id = $1`,
      [taskId],
    );
    expect(task!.start_location).toEqual({ lat: 29.1, lng: 47.5 });
    expect(task!.department_id).toBeTruthy();

    const checkin = await row<{ location: unknown }>(`SELECT location FROM staff_checkins WHERE id = $1`, [staff.checkinId]);
    expect(checkin!.location).toEqual(LOCATION);
    expect((await endTask(staff, taskId, { lat: 29.2, lng: 47.6 })).status).toBe(200);
  });
});
