import { expect, request, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { SignJWT } from "jose";
import { LOCATION, STAFF, STAFF_URL } from "./env";
import {
  eventsOf,
  exec,
  issueFaceToken,
  kuwaitDay,
  kuwaitToday,
  row,
  rows,
  sha256,
  ticketById,
  userIdByName,
} from "./db";
import {
  adminContext,
  anonymousContext,
  checkInAs,
  createTicket,
  endTask,
  getJson,
  staffClient,
  startTicket,
  type StaffClient,
  type TicketJson,
} from "./helpers";

/**
 * Session security tests 44–50 of the specification and the rules for
 * verification tokens (S4), at API level with real cookies.
 *
 * The test workers inherit the per-run session secret of the isolated
 * servers, so they can forge cookies the way an attacker would — correctly
 * signed but expired, signed with another key, or naming another member.
 *
 * Every ticket of a member for today uses its own time slot, so the tests
 * do not depend on each other's leftovers.
 */

const SESSION_COOKIE = "blk_staff_session";

function secretKey(): Uint8Array {
  const secret = process.env.TICKETS_TEST_AUTH_SECRET;
  if (!secret) throw new Error("TICKETS_TEST_AUTH_SECRET is not set for the test worker");
  return new TextEncoder().encode(secret);
}

/** A staff session cookie with any claims the test chooses. */
async function forgeCookie(claims: { sub: number; cid: number; exp: Date }, key = secretKey()): Promise<string> {
  return new SignJWT({ cid: claims.cid })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(claims.sub))
    .setIssuedAt()
    .setExpirationTime(claims.exp)
    .sign(key);
}

function contextWithCookie(value: string): Promise<APIRequestContext> {
  return request.newContext({
    baseURL: STAFF_URL,
    storageState: {
      cookies: [
        {
          name: SESSION_COOKIE,
          value,
          domain: "localhost",
          path: "/",
          expires: Math.floor(Date.now() / 1000) + 3600,
          httpOnly: true,
          secure: false,
          sameSite: "Lax",
        },
      ],
      origins: [],
    },
  });
}

async function sessionCookieOf(ctx: APIRequestContext): Promise<string> {
  const cookie = (await ctx.storageState()).cookies.find((c) => c.name === SESSION_COOKIE);
  if (!cookie) throw new Error("the client holds no staff session cookie");
  return cookie.value;
}

async function openCheckinOf(userId: number): Promise<Record<string, unknown> | null> {
  return row(
    `SELECT id::text AS id, signed_out_at, signout_reason, location,
            extract(epoch FROM (session_expires_at - checked_in_at))::int AS lifetime
     FROM staff_checkins WHERE user_id = $1 AND signed_out_at IS NULL`,
    [userId],
  );
}

async function checkinCount(userId: number): Promise<number> {
  const r = await row<{ n: string }>(`SELECT count(*)::text AS n FROM staff_checkins WHERE user_id = $1`, [userId]);
  return Number(r!.n);
}

/** Ends anything running, closes every check-in and restores the account of a member. */
async function resetMember(userId: number): Promise<void> {
  await exec(`UPDATE tasks SET status = 'completed', end_time = now() WHERE labor_id = $1 AND status = 'active'`, [userId]);
  await exec(`UPDATE task_tickets SET status = 'completed' WHERE staff_id = $1 AND status = 'in_progress'`, [userId]);
  await exec(
    `UPDATE staff_checkins SET signed_out_at = now(), signout_reason = 'signout' WHERE user_id = $1 AND signed_out_at IS NULL`,
    [userId],
  );
  await exec(`UPDATE users SET is_active = true, removed_at = NULL WHERE id = $1`, [userId]);
  await exec(`UPDATE departments SET status = 'active' WHERE status <> 'active'`);
}

/** A check-in row whose own lifetime is already over (25 hours old). */
async function insertExpiredCheckin(userId: number): Promise<number> {
  const r = await row<{ id: string }>(
    `INSERT INTO staff_checkins (user_id, location, checked_in_at, session_expires_at)
     VALUES ($1, '{"lat": 29.3, "lng": 47.9}', now() - interval '25 hours', now() - interval '1 hour')
     RETURNING id::text AS id`,
    [userId],
  );
  return Number(r!.id);
}

/** The greeting the server must give right now, by the clock in Kuwait. */
function expectedGreeting(): "morning" | "afternoon" | "evening" | "night" {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuwait", hour: "numeric", hourCycle: "h23" }).format(new Date()),
  );
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 22) return "evening";
  return "night";
}

test.describe("session security tests 44–50", () => {
  let a2: number;
  let b1: number;
  let adminA: APIRequestContext;
  let superadmin: APIRequestContext;
  let today: string;

  test.beforeAll(async () => {
    a2 = await userIdByName(STAFF.a2);
    b1 = await userIdByName(STAFF.b1);
    adminA = await adminContext("adminA");
    superadmin = await adminContext("superadmin");
    today = await kuwaitToday();
    await resetMember(a2);
    await resetMember(b1);
  });

  test.afterAll(async () => {
    await resetMember(a2);
    await resetMember(b1);
    await adminA.dispose();
    await superadmin.dispose();
  });

  test("44. an expired cookie is rejected", async () => {
    await resetMember(a2);
    const before = await checkinCount(a2);

    // Correctly signed, but expired.
    const expired = await contextWithCookie(await forgeCookie({ sub: a2, cid: 1, exp: new Date(Date.now() - 60_000) }));
    const res = await expired.get("/api/staff/session");
    expect(res.status()).toBe(401);
    expect((await res.json()).code).toBe("invalid_session");
    await expired.dispose();

    // Signed with another key, tampered with, or naming an unknown row.
    const otherKey = new TextEncoder().encode("another-secret-another-secret");
    const forged = [
      await forgeCookie({ sub: a2, cid: 1, exp: new Date(Date.now() + 3_600_000) }, otherKey),
      "not.a.jwt",
      await forgeCookie({ sub: a2, cid: 999999, exp: new Date(Date.now() + 3_600_000) }),
    ];
    for (const cookie of forged) {
      const ctx = await contextWithCookie(cookie);
      const r = await ctx.get("/api/staff/session");
      expect(r.status(), cookie.slice(0, 12)).toBe(401);
      expect((await r.json()).code).toBe("invalid_session");
      await ctx.dispose();
    }

    // Correctly signed and not expired, but the check-in's own lifetime is over.
    const staleId = await insertExpiredCheckin(a2);
    const ctx = await contextWithCookie(await forgeCookie({ sub: a2, cid: staleId, exp: new Date(Date.now() + 3_600_000) }));
    const r = await ctx.get("/api/staff/session");
    expect(r.status()).toBe(401);
    expect((await r.json()).code).toBe("session_expired");
    await ctx.dispose();
    // The dead session is closed, so the Admin sees the truth.
    const closed = await row(`SELECT signout_reason FROM staff_checkins WHERE id = $1`, [staleId]);
    expect(closed!.signout_reason).toBe("session_expired");
    expect(await checkinCount(a2)).toBe(before + 1);
  });

  test("45. a server-side sign-out invalidates the cookie everywhere", async () => {
    await resetMember(a2);
    const staff = await staffClient(STAFF.a2);
    const cookie = await sessionCookieOf(staff.ctx);
    expect((await getJson(staff.ctx, "/api/staff/session")).status).toBe(200);

    expect((await staff.ctx.post("/api/staff/signout")).status()).toBe(200);
    // The browser's copy is cleared and the row is closed.
    expect((await staff.ctx.storageState()).cookies.filter((c) => c.name === SESSION_COOKIE)).toHaveLength(0);
    expect((await staff.ctx.get("/api/staff/session")).status()).toBe(401);
    const stored = await row(`SELECT signed_out_at, signout_reason FROM staff_checkins WHERE id = $1`, [staff.checkinId]);
    expect(stored!.signed_out_at).toBeTruthy();
    expect(stored!.signout_reason).toBe("signout");

    // A copy taken before the sign-out — another device, a backup — is dead too.
    const copy = await contextWithCookie(cookie);
    const replay = await copy.get("/api/staff/session");
    expect(replay.status()).toBe(401);
    expect((await replay.json()).code).toBe("session_expired");
    expect((await copy.post("/api/staff/signout")).status()).toBe(401);
    await copy.dispose();
    await staff.ctx.dispose();
  });

  test("46. a replayed verification token is rejected", async () => {
    await resetMember(a2);
    const before = await checkinCount(a2);
    const first = await checkInAs(STAFF.a2);
    expect(first.res.status(), JSON.stringify(first.body)).toBe(201);

    const replay = await checkInAs(STAFF.a2, { token: first.token });
    expect(replay.res.status()).toBe(400);
    expect(replay.body.code).toBe("token_used");
    expect(await checkinCount(a2)).toBe(before + 1);
    await first.ctx.dispose();
    await replay.ctx.dispose();

    // The same for a task start: one token, one task.
    const created = await createTicket(adminA, { staffId: a2, date: today, startTime: "22:00", endTime: "22:30" });
    const other = await createTicket(adminA, { staffId: a2, date: today, startTime: "23:00", endTime: "23:30" });
    expect([created.status, other.status]).toEqual([201, 201]);
    const staff = await staffClient(STAFF.a2);
    const token = await issueFaceToken(a2, "task_start");
    const started = await startTicket(staff, Number(created.body.ticket!.id), { token });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const reused = await startTicket(staff, Number(other.body.ticket!.id), { token });
    expect(reused.status).toBe(400);
    expect(reused.body.code).toBe("token_used");
    // Of the two tickets, exactly one has a task.
    const tasks = await row<{ n: string }>(
      `SELECT count(*)::text AS n FROM tasks WHERE ticket_id = ANY($1::int[])`,
      [[Number(created.body.ticket!.id), Number(other.body.ticket!.id)]],
    );
    expect(Number(tasks!.n)).toBe(1);
    await staff.ctx.dispose();
  });

  test("47. another staff member checking in closes the previous device session", async () => {
    await resetMember(a2);
    await resetMember(b1);

    // The device holds A2's session; B1 checks in on it.
    const device = await request.newContext({ baseURL: STAFF_URL });
    const a2Checkin = await checkInAs(STAFF.a2, { on: device });
    expect(a2Checkin.res.status(), JSON.stringify(a2Checkin.body)).toBe(201);
    expect(await openCheckinOf(a2)).toBeTruthy();

    const b1Checkin = await checkInAs(STAFF.b1, { on: device });
    expect(b1Checkin.res.status(), JSON.stringify(b1Checkin.body)).toBe(201);
    const closed = await row(`SELECT signed_out_at, signout_reason FROM staff_checkins WHERE id = $1`, [a2Checkin.body.checkinId]);
    expect(closed!.signout_reason).toBe("account_switch");
    expect(closed!.signed_out_at).toBeTruthy();
    expect(await openCheckinOf(b1)).toBeTruthy();
    expect(await openCheckinOf(a2)).toBeNull();

    // The device is now B1's: it shows B1, never A2.
    const session = await getJson(device, "/api/staff/session");
    expect(session.status).toBe(200);
    expect(session.body.user).toMatchObject({ name: STAFF.b1 });

    // The same member again on the same device: the previous row is closed as a re-authentication.
    const again = await checkInAs(STAFF.b1, { on: device });
    expect(again.res.status()).toBe(201);
    const previous = await row(`SELECT signout_reason FROM staff_checkins WHERE id = $1`, [b1Checkin.body.checkinId]);
    expect(previous!.signout_reason).toBe("reauthenticated");
    await device.dispose();
  });

  test("47. a second device takes the session over; the first one is closed", async () => {
    await resetMember(b1);
    const first = await staffClient(STAFF.b1);
    const second = await checkInAs(STAFF.b1);
    expect(second.res.status()).toBe(201);
    const firstRow = await row(`SELECT signout_reason FROM staff_checkins WHERE id = $1`, [first.checkinId]);
    expect(firstRow!.signout_reason).toBe("reauthenticated");
    expect((await first.ctx.get("/api/staff/session")).status()).toBe(401);
    expect((await second.ctx.get("/api/staff/session")).status()).toBe(200);
    await first.ctx.dispose();
    await second.ctx.dispose();
  });

  test("48. the new staff member sees only their own assignments", async () => {
    await resetMember(a2);
    await resetMember(b1);
    // A ticket on a day no other spec schedules for this member, so the
    // suites can run in any order without taking each other's slots.
    const otherDay = await kuwaitDay(45);
    const forA2 = await createTicket(adminA, { staffId: a2, date: today, startTime: "20:00", endTime: "21:00" });
    const forB1 = await createTicket(superadmin, { staffId: b1, date: today, startTime: "19:00", durationMinutes: 60 });
    const forB1Later = await createTicket(superadmin, { staffId: b1, date: today, startTime: "21:30", endTime: "22:00" });
    const forB1OtherDay = await createTicket(superadmin, { staffId: b1, date: otherDay, startTime: "09:00", durationMinutes: 60 });
    expect([forA2.status, forB1.status, forB1Later.status, forB1OtherDay.status]).toEqual([201, 201, 201, 201]);

    const b = await staffClient(STAFF.b1);
    const session = await getJson(b.ctx, "/api/staff/session");
    expect(session.status).toBe(200);
    expect(session.body.kuwaitDate).toBe(today);
    const mine = session.body.tickets as TicketJson[];
    // Today's tickets only, the member's own only, in schedule order.
    expect(mine.map((t) => t.id)).toEqual([Number(forB1.body.ticket!.id), Number(forB1Later.body.ticket!.id)]);
    expect(mine.every((t) => t.staffId === b1 && t.scheduledDate === today)).toBe(true);
    expect(mine[0].scheduledStart < mine[1].scheduledStart).toBe(true);
    expect(mine[0]).toMatchObject({ description: forB1.body.ticket!.description });

    // B1 cannot start A2's ticket: for B1 it does not exist.
    const foreign = await startTicket(b, Number(forA2.body.ticket!.id));
    expect(foreign.status).toBe(404);
    expect(foreign.body.code).toBe("ticket_not_found");
    expect((await ticketById(Number(forA2.body.ticket!.id)))!.status).toBe("scheduled");

    // A2, in turn, sees A2's and never B1's.
    const a = await staffClient(STAFF.a2);
    const aSession = await getJson(a.ctx, "/api/staff/session");
    const aIds = (aSession.body.tickets as TicketJson[]).map((t) => t.id);
    expect(aIds).toContain(Number(forA2.body.ticket!.id));
    expect(aIds).not.toContain(Number(forB1.body.ticket!.id));
    expect(aIds).not.toContain(Number(forB1Later.body.ticket!.id));
    await a.ctx.dispose();
    await b.ctx.dispose();
  });

  test("49. a deactivated, removed or archived account cannot continue with a stale session", async () => {
    await resetMember(a2);
    const staff = await staffClient(STAFF.a2);

    await exec(`UPDATE users SET is_active = false WHERE id = $1`, [a2]);
    const deactivated = await staff.ctx.get("/api/staff/session");
    expect(deactivated.status()).toBe(401);
    expect((await deactivated.json()).code).toBe("account_unavailable");
    const reason1 = await row(`SELECT signout_reason FROM staff_checkins WHERE id = $1`, [staff.checkinId]);
    expect(reason1!.signout_reason).toBe("account_removed");
    await exec(`UPDATE users SET is_active = true WHERE id = $1`, [a2]);

    const removedSession = await staffClient(STAFF.a2);
    await exec(`UPDATE users SET removed_at = now() WHERE id = $1`, [a2]);
    const removed = await removedSession.ctx.get("/api/staff/session");
    expect(removed.status()).toBe(401);
    expect((await removed.json()).code).toBe("account_unavailable");
    await exec(`UPDATE users SET removed_at = NULL WHERE id = $1`, [a2]);

    const archivedSession = await staffClient(STAFF.a2);
    const dept = await row<{ id: string }>(
      `SELECT d.id::text AS id FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1`,
      [a2],
    );
    await exec(`UPDATE departments SET status = 'archived' WHERE id = $1`, [dept!.id]);
    const archived = await archivedSession.ctx.get("/api/staff/session");
    expect(archived.status()).toBe(401);
    expect((await archived.json()).code).toBe("account_unavailable");
    const reason3 = await row(`SELECT signout_reason FROM staff_checkins WHERE id = $1`, [archivedSession.checkinId]);
    expect(reason3!.signout_reason).toBe("department_archived");
    await exec(`UPDATE departments SET status = 'active' WHERE id = $1`, [dept!.id]);

    // A removed member cannot check in again either, even with a valid token.
    await exec(`UPDATE users SET removed_at = now() WHERE id = $1`, [a2]);
    const blocked = await checkInAs(STAFF.a2);
    expect(blocked.res.status()).toBe(401);
    expect(blocked.body.code).toBe("account_unavailable");
    await exec(`UPDATE users SET removed_at = NULL WHERE id = $1`, [a2]);
    await resetMember(a2);
    await staff.ctx.dispose();
    await removedSession.ctx.dispose();
    await archivedSession.ctx.dispose();
    await blocked.ctx.dispose();
  });

  test("50. a session that expired during an active task can be recovered without a duplicate", async () => {
    await resetMember(a2);
    // A running task whose check-in is 25 hours old.
    const created = await createTicket(adminA, { staffId: a2, date: today, startTime: "18:00", endTime: "19:00" });
    expect(created.status).toBe(201);
    const ticketId = Number(created.body.ticket!.id);
    const staleId = await insertExpiredCheckin(a2);
    const task = await row<{ id: string }>(
      `INSERT INTO tasks (labor_id, status, start_location, start_time, task_number, ticket_id)
       VALUES ($1, 'active', '{"lat": 29.3, "lng": 47.9}', now() - interval '2 hours', $2, $3)
       RETURNING id::text AS id`,
      [a2, String(created.body.ticket!.seq), ticketId],
    );
    await exec(`UPDATE task_tickets SET status = 'in_progress' WHERE id = $1`, [ticketId]);

    // The expired session is refused …
    const old = await contextWithCookie(await forgeCookie({ sub: a2, cid: staleId, exp: new Date(Date.now() + 3_600_000) }));
    expect((await old.get("/api/staff/session")).status()).toBe(401);
    await old.dispose();

    // … and the member recovers by checking in again: the task is still there, once.
    const recovered = await staffClient(STAFF.a2);
    const session = await getJson(recovered.ctx, "/api/staff/session");
    expect(session.status).toBe(200);
    expect(session.body.lastTask).toMatchObject({ id: Number(task!.id), status: "active", ticketId });
    expect((session.body.tickets as TicketJson[]).find((t) => t.id === ticketId)!.status).toBe("in_progress");
    const count = await row<{ n: string }>(`SELECT count(*)::text AS n FROM tasks WHERE ticket_id = $1`, [ticketId]);
    expect(Number(count!.n)).toBe(1);

    // No second execution: the member is busy and the ticket cannot be started again.
    const other = await createTicket(adminA, { staffId: a2, date: today, startTime: "22:30", endTime: "23:00" });
    expect(other.status).toBe(201);
    const busy = await startTicket(recovered, Number(other.body.ticket!.id));
    expect(busy.status).toBe(409);
    expect(busy.body.code).toBe("member_busy");
    const again = await startTicket(recovered, ticketId);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("already_started");

    // The recovered session can finish the task normally.
    const ended = await endTask(recovered, Number(task!.id));
    expect(ended.status).toBe(200);
    expect((await ticketById(ticketId))!.status).toBe("completed");
    expect((await eventsOf(ticketId)).map((e) => e.event_type)).toContain("completed");
    await recovered.ctx.dispose();
  });

  test("the session lasts at most 24 hours and the cookie is HTTP-only", async () => {
    await resetMember(b1);
    const staff = await staffClient(STAFF.b1);
    const cookie = (await staff.ctx.storageState()).cookies.find((c) => c.name === SESSION_COOKIE)!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe("Lax");
    const lifetime = cookie.expires * 1000 - Date.now();
    expect(lifetime).toBeGreaterThan(24 * 3600 * 1000 - 120_000);
    expect(lifetime).toBeLessThanOrEqual(24 * 3600 * 1000);

    const stored = await row<{ lifetime: number }>(
      `SELECT extract(epoch FROM (session_expires_at - checked_in_at))::int AS lifetime FROM staff_checkins WHERE id = $1`,
      [staff.checkinId],
    );
    expect(Number(stored!.lifetime)).toBe(24 * 3600);
    expect(staff.body.greeting).toBe(expectedGreeting());
    await staff.ctx.dispose();
  });

  test("check-in needs a valid token AND a location; without them no record is written", async () => {
    await resetMember(b1);
    const before = await checkinCount(b1);
    const token = await issueFaceToken(b1, "check_in");

    const cases: Array<{ data: Record<string, unknown>; code: string }> = [
      { data: { location: LOCATION }, code: "token_invalid" },
      { data: { token: "x".repeat(43), location: LOCATION }, code: "token_invalid" },
      { data: { token: await issueFaceToken(b1, "task_start"), location: LOCATION }, code: "token_invalid" },
      { data: { token: await issueFaceToken(b1, "check_in", { expiresInSec: -30 }), location: LOCATION }, code: "token_expired" },
      { data: { token }, code: "location_required" },
      { data: { token, location: null }, code: "location_required" },
      { data: { token, location: { lat: 999, lng: 47 } }, code: "location_required" },
      { data: { token, location: { lat: "29.3", lng: "47.9" } }, code: "location_required" },
    ];
    for (const c of cases) {
      const ctx = await anonymousContext();
      const res = await ctx.post("/api/staff/checkins", { data: c.data });
      expect(res.status(), JSON.stringify(c.data)).toBe(400);
      expect((await res.json()).code, JSON.stringify(c.data)).toBe(c.code);
      await ctx.dispose();
    }
    expect(await checkinCount(b1)).toBe(before);

    // The location failures did not consume the token: the same verification still works.
    const ok = await checkInAs(STAFF.b1, { token });
    expect(ok.res.status(), JSON.stringify(ok.body)).toBe(201);
    expect(await checkinCount(b1)).toBe(before + 1);

    // Only a hash of the token is stored, and it is valid for ten minutes.
    const stored = await row<{ token_hash: string; used_at: unknown; lifetime: number }>(
      `SELECT token_hash, used_at, extract(epoch FROM (expires_at - created_at))::int AS lifetime
       FROM staff_face_verifications WHERE token_hash = $1`,
      [sha256(token)],
    );
    expect(stored).toBeTruthy();
    expect(stored!.token_hash).not.toBe(token);
    expect(stored!.used_at).toBeTruthy();
    expect(Number(stored!.lifetime)).toBe(600);
    await ok.ctx.dispose();
  });

  test("the Admin sees who is checked in, with location and the day's tasks", async () => {
    await resetMember(a2);
    await resetMember(b1);
    const created = await createTicket(adminA, { staffId: a2, date: today, startTime: "21:00", endTime: "21:30" });
    expect(created.status).toBe(201);
    const a = await staffClient(STAFF.a2);
    const b = await staffClient(STAFF.b1);

    type CheckinRow = {
      userId: number;
      name: string;
      status: string;
      checkin: { location: unknown; checkedInAt: string; signedOutAt: string | null; signoutReason: string | null } | null;
      tasks: { total: number; seqs: number[] };
    };
    const list = await getJson(adminA, `/api/admin/checkins?date=${today}`);
    expect(list.status).toBe(200);
    const staff = list.body.staff as CheckinRow[];
    const a2Row = staff.find((s) => s.userId === a2)!;
    expect(a2Row).toMatchObject({ name: STAFF.a2, status: "checked_in" });
    expect(a2Row.checkin!.location).toEqual(LOCATION);
    expect(a2Row.tasks.total).toBeGreaterThanOrEqual(1);
    expect(a2Row.tasks.seqs).toContain(created.body.ticket!.seq);
    // A Department Admin sees only their own department.
    expect(staff.find((s) => s.userId === b1)).toBeUndefined();
    expect(staff.find((s) => s.name === STAFF.a1)).toBeTruthy();

    const all = await getJson(superadmin, `/api/admin/checkins?date=${today}`);
    expect((all.body.staff as CheckinRow[]).map((s) => s.userId)).toEqual(expect.arrayContaining([a2, b1]));

    // Signing out is recorded and shown.
    expect((await a.ctx.post("/api/staff/signout")).status()).toBe(200);
    const after = (await getJson(adminA, `/api/admin/checkins?date=${today}`)).body.staff as CheckinRow[];
    const a2After = after.find((s) => s.userId === a2)!;
    expect(a2After.status).toBe("signed_out");
    expect(a2After.checkin!.signoutReason).toBe("signout");
    expect(a2After.checkin!.signedOutAt).toBeTruthy();
    await a.ctx.dispose();
    await b.ctx.dispose();
  });

  test("a member cannot end another member's task, and an ended task keeps its end time", async () => {
    await resetMember(a2);
    await resetMember(b1);
    const created = await createTicket(adminA, { staffId: a2, date: today, startTime: "14:00", endTime: "14:30" });
    expect(created.status).toBe(201);
    const a = await staffClient(STAFF.a2);
    const b = await staffClient(STAFF.b1);
    const started = await startTicket(a, Number(created.body.ticket!.id));
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const taskId = Number(started.body.task!.id);

    const foreign = await endTask(b, taskId);
    expect(foreign.status).toBe(404);
    expect((await row(`SELECT status FROM tasks WHERE id = $1`, [taskId]))!.status).toBe("active");

    const ended = await endTask(a, taskId);
    expect(ended.status).toBe(200);
    const first = await row<{ end_time: Date; ended_by_admin_id: unknown }>(`SELECT end_time, ended_by_admin_id FROM tasks WHERE id = $1`, [taskId]);
    expect(first!.end_time).toBeTruthy();
    expect(first!.ended_by_admin_id).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 1100));
    const late = await endTask(a, taskId);
    expect(late.status).toBe(409);
    expect(late.body.code).toBe("already_ended");
    const second = await row<{ end_time: Date }>(`SELECT end_time FROM tasks WHERE id = $1`, [taskId]);
    expect(new Date(second!.end_time).getTime()).toBe(new Date(first!.end_time).getTime());
    expect((await eventsOf(Number(created.body.ticket!.id))).filter((e) => e.event_type === "completed")).toHaveLength(1);
    await a.ctx.dispose();
    await b.ctx.dispose();
  });
});

test.describe("verification tokens are bound to one member and one operation (S4)", () => {
  let a2: number;
  let b1: number;
  let adminA: APIRequestContext;
  let today: string;

  test.beforeAll(async () => {
    a2 = await userIdByName(STAFF.a2);
    b1 = await userIdByName(STAFF.b1);
    adminA = await adminContext("adminA");
    today = await kuwaitToday();
  });

  test.afterAll(async () => {
    await adminA.dispose();
  });

  /** Two tickets of the member for today, in the given free slots. */
  async function twoTickets(
    first: [string, string],
    second: [string, string],
  ): Promise<[number, number]> {
    const one = await createTicket(adminA, { staffId: a2, date: today, startTime: first[0], endTime: first[1] });
    const two = await createTicket(adminA, { staffId: a2, date: today, startTime: second[0], endTime: second[1] });
    expect([one.status, two.status], JSON.stringify([one.body, two.body])).toEqual([201, 201]);
    return [Number(one.body.ticket!.id), Number(two.body.ticket!.id)];
  }

  test("a token of another member, or for another operation, never starts a task", async () => {
    await resetMember(a2);
    await resetMember(b1);
    const [first] = await twoTickets(["19:00", "19:30"], ["19:45", "19:59"]);
    const staff = await staffClient(STAFF.a2);

    const crossMember = await startTicket(staff, first, { token: await issueFaceToken(b1, "task_start") });
    expect(crossMember.status).toBe(403);
    expect(crossMember.body.code).toBe("token_member");

    const checkinToken = await issueFaceToken(a2, "check_in");
    const crossOperation = await startTicket(staff, first, { token: checkinToken });
    expect(crossOperation.status).toBe(400);
    expect(crossOperation.body.code).toBe("token_invalid");

    const expired = await startTicket(staff, first, { token: await issueFaceToken(a2, "task_start", { expiresInSec: -10 }) });
    expect(expired.status).toBe(400);
    expect(expired.body.code).toBe("token_expired");

    // Without a session even a valid token starts nothing.
    const anonymous = await anonymousContext();
    const anon = await anonymous.post(`/api/staff/tickets/${first}/start`, {
      data: { token: await issueFaceToken(a2, "task_start"), location: LOCATION, expectedRevision: 1 },
    });
    expect(anon.status()).toBe(401);
    await anonymous.dispose();

    // Nothing was started by the refused attempts; a real verification works.
    expect(await row(`SELECT status FROM tasks WHERE ticket_id = $1`, [first])).toBeNull();
    const ok = await startTicket(staff, first);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);

    // A task_start token is not a check-in token either.
    const startToken = await issueFaceToken(a2, "task_start");
    const asCheckin = await checkInAs(STAFF.a2, { token: startToken });
    expect(asCheckin.res.status()).toBe(400);
    expect(asCheckin.body.code).toBe("token_invalid");
    await asCheckin.ctx.dispose();
    await staff.ctx.dispose();
  });

  test("two simultaneous uses of one token create exactly one task", async () => {
    await resetMember(a2);
    const [first, second] = await twoTickets(["16:00", "16:20"], ["16:30", "16:40"]);
    const staff = await staffClient(STAFF.a2);
    const token = await issueFaceToken(a2, "task_start");

    const both = await Promise.all([startTicket(staff, first, { token }), startTicket(staff, second, { token })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 400]);
    expect(both.find((r) => r.status === 400)!.body.code).toBe("token_used");
    const tasks = await rows<{ ticket_id: string }>(
      `SELECT ticket_id::text AS ticket_id FROM tasks WHERE ticket_id = ANY($1::int[])`,
      [[first, second]],
    );
    expect(tasks).toHaveLength(1);
    expect([String(first), String(second)]).toContain(tasks[0].ticket_id);
    const tokenRow = await row(`SELECT used_at FROM staff_face_verifications WHERE token_hash = $1`, [sha256(token)]);
    expect(tokenRow!.used_at).toBeTruthy();
    await staff.ctx.dispose();
  });

  test("the second face verification needs its own token — the first was consumed by the check-in", async () => {
    await resetMember(a2);
    const [first] = await twoTickets(["15:00", "15:20"], ["15:30", "15:40"]);
    const checkedIn = await checkInAs(STAFF.a2);
    expect(checkedIn.res.status()).toBe(201);
    const client: StaffClient = {
      ctx: checkedIn.ctx,
      userId: a2,
      checkinId: Number(checkedIn.body.checkinId),
      token: checkedIn.token,
      body: checkedIn.body,
    };
    const reused = await startTicket(client, first, { token: checkedIn.token });
    expect(reused.status).toBe(400);
    expect(reused.body.code).toBe("token_used");
    expect(await row(`SELECT status FROM tasks WHERE ticket_id = $1`, [first])).toBeNull();
    await checkedIn.ctx.dispose();
  });
});
