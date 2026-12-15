import { expect, request, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { STAFF, STAFF_URL } from "./env";
import { exec, kuwaitDay, row, rows, userIdByName } from "./db";
import { adminContext, checkInAs, createTicket, staffClient } from "./helpers";

/**
 * The notification preference belongs to the member and the device, not to
 * the sign-in. Real server, real sessions, real rows:
 *
 * - signing out leaves the subscription (and its registration) alone, so the
 *   next sign-in finds it on, and a push raised while signed out is queued;
 * - the member's own "off" removes it and nothing turns it back on;
 * - devices and members are independent; a member never sees or removes
 *   another member's device;
 * - repeating sign-out / sign-in never creates a second subscription;
 * - a subscription that rotated while signed out is moved to the new
 *   endpoint, for its own member only (/api/staff/push/renew).
 */

const P = "https://fcm.googleapis.com/fcm/send/persist-";
const keys = { p256dh: "BPersistKeyForTestsOnly", auth: "persist-auth" };
const sub = (name: string) => ({ endpoint: `${P}${name}`, keys });

let a1: number;
let a2: number;
let day: string;

test.beforeAll(async () => {
  a1 = await userIdByName(STAFF.a1);
  a2 = await userIdByName(STAFF.a2);
  day = await kuwaitDay(120);
  await exec(`DELETE FROM push_subscriptions WHERE endpoint LIKE '${P}%'`);
});
test.afterAll(async () => {
  await exec(`DELETE FROM push_subscriptions WHERE endpoint LIKE '${P}%'`);
});

async function subscribe(ctx: APIRequestContext, name: string) {
  const res = await ctx.post("/api/staff/push/subscribe", { data: { subscription: sub(name) } });
  expect(res.status()).toBe(200);
}
async function registered(ctx: APIRequestContext, name: string): Promise<boolean> {
  const res = await ctx.post("/api/staff/push/status", { data: { endpoint: sub(name).endpoint } });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { registered: boolean }).registered;
}
async function signOut(ctx: APIRequestContext) {
  const res = await ctx.post("/api/staff/signout");
  expect(res.status()).toBe(200);
}
async function owner(name: string): Promise<number | null> {
  const r = await row<{ user_id: number }>(`SELECT user_id FROM push_subscriptions WHERE endpoint = $1`, [sub(name).endpoint]);
  return r ? Number(r.user_id) : null;
}
async function count(name: string): Promise<number> {
  return Number((await row<{ n: string }>(`SELECT count(*) AS n FROM push_subscriptions WHERE endpoint = $1`, [sub(name).endpoint]))!.n);
}
async function signIn(name: string): Promise<APIRequestContext> {
  const { ctx, res } = await checkInAs(name);
  expect(res.status()).toBe(201);
  return ctx;
}

test("1+2: enabling, signing out and signing in again leaves notifications on, with no re-enabling", async () => {
  const c1 = (await staffClient(STAFF.a1)).ctx;
  await subscribe(c1, "keep");
  expect(await registered(c1, "keep")).toBe(true);

  await signOut(c1);
  // Signing out ended the session …
  const after = await c1.post("/api/staff/push/status", { data: { endpoint: sub("keep").endpoint } });
  expect(after.status()).toBe(401);
  // … and nothing else: the device is still registered to the member.
  expect(await owner("keep")).toBe(a1);

  const c2 = await signIn(STAFF.a1);
  expect(await registered(c2, "keep")).toBe(true); // no subscribe call was made
  expect(await count("keep")).toBe(1);
});

test("3: a notification raised while the member is signed out is queued for their device", async () => {
  const adminA = await adminContext("adminA");
  const c = (await staffClient(STAFF.a1)).ctx;
  await subscribe(c, "offline");
  await signOut(c); // nobody is signed in on that device any more
  const made = await createTicket(adminA, { staffId: a1, date: day, startTime: "07:00", durationMinutes: 30, issue: "Assigned while signed out" });
  expect(made.status).toBe(201);
  const queued = await rows<{ status: string }>(
    `SELECT o.status FROM notification_outbox o
       JOIN push_subscriptions s ON s.id = o.subscription_id
      WHERE s.endpoint = $1`,
    [sub("offline").endpoint],
  );
  expect(queued.length).toBeGreaterThanOrEqual(1);
  expect(queued.every((q) => ["pending", "delivered", "failed", "expired"].includes(q.status))).toBe(true);
});

test("4: the member's own 'off' stays off through sign-out and sign-in, and nothing re-enables it", async () => {
  const c = (await staffClient(STAFF.a1)).ctx;
  await subscribe(c, "off");
  const res = await c.post("/api/staff/push/unsubscribe", { data: { endpoint: sub("off").endpoint } });
  expect(res.status()).toBe(200);
  expect(await count("off")).toBe(0);

  await signOut(c);
  const c2 = await signIn(STAFF.a1);
  expect(await registered(c2, "off")).toBe(false);
  expect(await count("off")).toBe(0); // signing in subscribes nothing
});

test("5: a member's devices are independent", async () => {
  const c = (await staffClient(STAFF.a1)).ctx;
  await subscribe(c, "phone");
  await subscribe(c, "tablet");
  await c.post("/api/staff/push/unsubscribe", { data: { endpoint: sub("tablet").endpoint } });
  expect(await registered(c, "phone")).toBe(true);
  expect(await registered(c, "tablet")).toBe(false);
  await signOut(c);
  const c2 = await signIn(STAFF.a1);
  expect(await registered(c2, "phone")).toBe(true);
  expect(await registered(c2, "tablet")).toBe(false);
});

test("6: another member on the same device inherits nothing and can remove nothing", async () => {
  const cA = (await staffClient(STAFF.a1)).ctx;
  await subscribe(cA, "shared");
  await signOut(cA);

  const cB = (await staffClient(STAFF.a2)).ctx; // a different member, same device (same endpoint)
  expect(await registered(cB, "shared")).toBe(false); // does not inherit A's setting
  const del = await cB.post("/api/staff/push/unsubscribe", { data: { endpoint: sub("shared").endpoint } });
  expect(del.status()).toBe(200);
  expect(await owner("shared")).toBe(a1); // B could not remove A's registration
  await signOut(cB);

  const cA2 = await signIn(STAFF.a1);
  expect(await registered(cA2, "shared")).toBe(true); // A still has it
});

test("6b: a device holds one member at a time — turning it on as another member moves it to them", async () => {
  const cA = (await staffClient(STAFF.a1)).ctx;
  await subscribe(cA, "moves");
  await signOut(cA);
  const cB = (await staffClient(STAFF.a2)).ctx;
  await subscribe(cB, "moves"); // B explicitly turns notifications on, on this device
  expect(await owner("moves")).toBe(a2);
  expect(await count("moves")).toBe(1);
  await signOut(cB);
  const cA2 = await signIn(STAFF.a1);
  expect(await registered(cA2, "moves")).toBe(false); // A must turn it on again here
});

test("8: repeated sign-out / sign-in and re-subscribing never create a second subscription", async () => {
  let c = (await staffClient(STAFF.a1)).ctx;
  await subscribe(c, "dup");
  for (let i = 0; i < 4; i++) {
    await signOut(c);
    c = await signIn(STAFF.a1);
    expect(await registered(c, "dup")).toBe(true);
    await subscribe(c, "dup"); // the page re-registers the same browser subscription
  }
  expect(await count("dup")).toBe(1);
  const total = await row<{ n: string }>(`SELECT count(*) AS n FROM push_subscriptions WHERE user_id = $1 AND endpoint LIKE '${P}dup%'`, [a1]);
  expect(Number(total!.n)).toBe(1);
});

test("signing out still ends the session on the server", async () => {
  const c = await staffClient(STAFF.a1);
  await subscribe(c.ctx, "auth");
  await signOut(c.ctx);
  const open = await row<{ signed_out_at: string | null }>(`SELECT signed_out_at FROM staff_checkins WHERE id = $1`, [c.checkinId]);
  expect(open!.signed_out_at).not.toBeNull();
  expect((await c.ctx.post("/api/staff/push/subscribe", { data: { subscription: sub("auth2") } })).status()).toBe(401);
  expect(await count("auth2")).toBe(0);
});

test.describe("a subscription that rotated while signed out (/api/staff/push/renew)", () => {
  test("is moved to the new endpoint for its own member, with queued notifications", async () => {
    const adminA = await adminContext("adminA");
    const c = (await staffClient(STAFF.a1)).ctx;
    await subscribe(c, "old");
    await signOut(c);
    const made = await createTicket(adminA, { staffId: a1, date: day, startTime: "08:00", durationMinutes: 30, issue: "Waiting for the old endpoint" });
    expect(made.status).toBe(201);
    const before = await row<{ n: string }>(
      `SELECT count(*) AS n FROM notification_outbox o JOIN push_subscriptions s ON s.id = o.subscription_id WHERE s.endpoint = $1 AND o.status = 'pending'`,
      [sub("old").endpoint],
    );

    const c2 = await signIn(STAFF.a1);
    const res = await c2.post("/api/staff/push/renew", { data: { replaces: sub("old").endpoint, subscription: sub("new") } });
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ renewed: true });
    expect(await count("old")).toBe(0);
    expect(await owner("new")).toBe(a1);
    const moved = await row<{ n: string }>(
      `SELECT count(*) AS n FROM notification_outbox o JOIN push_subscriptions s ON s.id = o.subscription_id WHERE s.endpoint = $1 AND o.status = 'pending'`,
      [sub("new").endpoint],
    );
    expect(Number(moved!.n)).toBe(Number(before!.n));
    expect(await registered(c2, "new")).toBe(true);
  });

  test("is refused, and saves nothing, for any other member or an unknown endpoint", async () => {
    const cA = (await staffClient(STAFF.a1)).ctx;
    await subscribe(cA, "mine");
    await signOut(cA);
    const cB = (await staffClient(STAFF.a2)).ctx; // someone else signed in on that device
    const res = await cB.post("/api/staff/push/renew", { data: { replaces: sub("mine").endpoint, subscription: sub("hijack") } });
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ renewed: false });
    expect(await count("hijack")).toBe(0); // B was not linked to anything
    expect(await owner("mine")).toBe(a1); // A's registration is untouched

    const unknown = await cB.post("/api/staff/push/renew", { data: { replaces: sub("never-existed").endpoint, subscription: sub("hijack2") } });
    expect(await unknown.json()).toEqual({ renewed: false });
    expect(await count("hijack2")).toBe(0);
  });

  test("needs a session and a valid body", async () => {
    const anon = await request.newContext({ baseURL: STAFF_URL });
    expect((await anon.post("/api/staff/push/renew", { data: { replaces: "x", subscription: sub("x") } })).status()).toBe(401);
    const c = (await staffClient(STAFF.a1)).ctx;
    expect((await c.post("/api/staff/push/renew", { data: { replaces: "x", subscription: { endpoint: "http://insecure", keys } } })).status()).toBe(400);
    expect((await c.post("/api/staff/push/renew", { data: { subscription: sub("x") } })).status()).toBe(400);
  });
});
