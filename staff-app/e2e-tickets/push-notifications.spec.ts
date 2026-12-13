import { expect, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { STAFF } from "./env";
import { exec, kuwaitDay, rows, userIdByName } from "./db";
import { adminContext, createTicket, patchJson, postJson } from "./helpers";

/**
 * Admin actions create the right staff notifications and one delivery per
 * device of THAT member only (history + outbox, written in the admin
 * action's transaction). Delivery itself needs VAPID keys and is covered by
 * the push unit tests; here the rows must simply be correct and isolated.
 */

let adminA: APIRequestContext;
let a1: number;
let a2: number;
let b1: number;
let day: string;

const endpoint = (n: string) => `https://fcm.googleapis.com/fcm/send/e2e-${n}`;

test.beforeAll(async () => {
  adminA = await adminContext("adminA");
  a1 = await userIdByName(STAFF.a1);
  a2 = await userIdByName(STAFF.a2);
  b1 = await userIdByName(STAFF.b1);
  day = await kuwaitDay(3);
  await exec(`DELETE FROM push_subscriptions WHERE endpoint LIKE 'https://fcm.googleapis.com/fcm/send/e2e-%'`);
  for (const [uid, name, ua] of [
    [a1, "a1-iphone", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)"],
    [a1, "a1-android", "Mozilla/5.0 (Linux; Android 14)"],
    [a2, "a2-android", "Mozilla/5.0 (Linux; Android 13)"],
    [b1, "b1-android", "Mozilla/5.0 (Linux; Android 13)"],
  ] as const) {
    await exec(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent) VALUES ($1,$2,'p','a',$3)`, [uid, endpoint(name), ua]);
  }
});
test.afterAll(async () => {
  await exec(`DELETE FROM push_subscriptions WHERE endpoint LIKE 'https://fcm.googleapis.com/fcm/send/e2e-%'`);
  await adminA.dispose();
});

const notesFor = (uid: number, type: string) =>
  rows<{ id: number }>(`SELECT id FROM staff_notifications WHERE user_id = $1 AND type = $2`, [uid, type]);
const deliveries = (type: string) =>
  rows<{ endpoint: string; user_id: number; status: string }>(
    `SELECT s.endpoint, s.user_id, o.status FROM notification_outbox o
       JOIN staff_notifications n ON n.id = o.notification_id
       JOIN push_subscriptions s ON s.id = o.subscription_id
      WHERE n.type = $1 ORDER BY s.endpoint`,
    [type],
  );

test("assign, reschedule, reassign and cancel notify the right member and only that member's devices", async () => {
  const created = await createTicket(adminA, { staffId: a1, date: day, startTime: "09:00", durationMinutes: 60 });
  expect(created.status).toBe(201);
  const id = created.body.ticket!.id;

  expect((await notesFor(a1, "task_assigned")).length).toBe(1);
  expect((await notesFor(a2, "task_assigned")).length).toBe(0);
  expect((await notesFor(b1, "task_assigned")).length).toBe(0);
  const assigned = await deliveries("task_assigned");
  expect(assigned.map((d) => d.endpoint)).toEqual([endpoint("a1-android"), endpoint("a1-iphone")]);
  expect(assigned.every((d) => d.user_id === a1)).toBe(true);

  const moved = await patchJson(adminA, `/api/admin/tickets/${id}`, { expectedRevision: 1, staffId: a1, date: day, startTime: "11:00", durationMinutes: 60 });
  expect(moved.status).toBe(200);
  expect((await notesFor(a1, "task_time_updated")).length).toBe(1);
  expect((await deliveries("task_time_updated")).map((d) => d.user_id)).toEqual([a1, a1]);

  const re = await patchJson(adminA, `/api/admin/tickets/${id}`, { expectedRevision: 2, staffId: a2, date: day, startTime: "11:00", durationMinutes: 60 });
  expect(re.status).toBe(200);
  expect((await notesFor(a1, "task_reassigned_removed")).length).toBe(1);
  expect((await notesFor(a2, "task_assigned")).length).toBe(1);
  expect((await notesFor(b1, "task_reassigned_removed")).length).toBe(0);
  expect((await deliveries("task_assigned")).filter((d) => d.user_id === a2).map((d) => d.endpoint)).toEqual([endpoint("a2-android")]);

  const cancelled = await postJson(adminA, `/api/admin/tickets/${id}/cancel`, { reason: "e2e" });
  expect(cancelled.status).toBe(200);
  expect((await notesFor(a2, "task_cancelled")).length).toBe(1);
  expect((await deliveries("task_cancelled")).every((d) => d.user_id === a2)).toBe(true);

  // Nothing is ever recorded for a member who was not involved; history persists.
  expect((await rows(`SELECT 1 FROM staff_notifications WHERE user_id = $1`, [b1])).length).toBe(0);
});
