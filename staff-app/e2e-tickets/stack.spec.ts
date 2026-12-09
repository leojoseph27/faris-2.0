import { expect, request, test } from "@playwright/test";
import { ACCOUNTS, LOCATION, STAFF, STAFF_URL } from "./env";
import { rows } from "./db";
import { adminContext, getJson, staffClient } from "./helpers";

/**
 * The isolated stack itself: the staff server under test runs on :3302
 * against the scratch database, with the seed of this run, and the two
 * session types of the ticketing work (Admin login, staff check-in) work.
 */
test.describe("the isolated ticket stack", () => {
  test("the server answers and is connected to the scratch database", async () => {
    const ctx = await request.newContext({ baseURL: STAFF_URL });
    const health = await ctx.get("/api/health");
    expect(health.status()).toBe(200);

    const dbs = await rows<{ name: string }>(`SELECT current_database() AS name`);
    expect(dbs[0].name).toBe("thirdeye_e2e_tickets");
    const superadmins = await rows(
      `SELECT id FROM users WHERE email = $1 AND role = 'superadmin'`,
      [ACCOUNTS.superadmin.email],
    );
    expect(superadmins).toHaveLength(1);
    const staff = await rows(`SELECT id FROM users WHERE name = ANY($1::text[]) AND role = 'labor'`, [
      Object.values(STAFF),
    ]);
    expect(staff).toHaveLength(Object.values(STAFF).length);
  });

  test("each management role logs in through the existing login route", async () => {
    for (const kind of ["superadmin", "adminA", "adminB"] as const) {
      const ctx = await adminContext(kind);
      const res = await getJson(ctx, "/api/admin/tickets/summary");
      expect(res.status, kind).toBe(200);
      expect(res.body.needsAttention, kind).toBe(0);
      await ctx.dispose();
    }
  });

  test("a staff member checks in with a face token and has a session", async () => {
    const staff = await staffClient(STAFF.a1);
    const session = await getJson(staff.ctx, "/api/staff/session");
    expect(session.status).toBe(200);
    expect(session.body.user).toMatchObject({ name: STAFF.a1 });
    expect(session.body.checkin).toMatchObject({ id: staff.checkinId });
    expect(session.body.tickets).toEqual([]);
    expect(["morning", "afternoon", "evening", "night"]).toContain(session.body.greeting);
    await staff.ctx.dispose();
  });

  test("the stack cannot reach the geocoding service: no address, and the coordinates stand", async () => {
    const admin = await adminContext("adminA");
    const res = await getJson(admin, `/api/geocode?lat=${LOCATION.lat}&lng=${LOCATION.lng}`);
    expect(res.status).toBe(200);
    // Not an invented address and not a cached one from the real service: the guard refused the request.
    expect(res.body).toEqual({ address: null });
    const cached = await rows<{ address: string | null }>(`SELECT address FROM geocode_cache WHERE cache_key = $1`, [
      `${LOCATION.lat.toFixed(5)},${LOCATION.lng.toFixed(5)}`,
    ]);
    expect(cached.map((c) => c.address)).toEqual([null]);
    await admin.dispose();
  });
});
