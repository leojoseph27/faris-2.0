import { test, expect } from "@playwright/test";
import { mockFaceApi, gotoStaff } from "./helpers";

/**
 * Security & access control — staff origin must expose NO admin surface.
 * These run on the mobile project; assertions are origin-level.
 */
test.describe(() => {
  test.use({ viewport: { width: 390, height: 844 } });

  const ADMIN_PATHS = [
    "/admin",
    "/admin/login",
    "/admin/dashboard",
    "/admin/reports",
    "/admin/settings",
    "/manager",
  ];

  for (const path of ADMIN_PATHS) {
    test(`staff origin serves no route at ${path} (hard 404)`, async ({
      request,
    }) => {
      const res = await request.get(path, { maxRedirects: 0 });
      // 404 = route does not exist for staff. A 30x would be a failure —
      // staff must not be redirected into any admin flow either.
      expect(res.status(), `${path} must 404`).toBe(404);
    });
  }

  test("admin data API is unreachable from the staff origin without an admin session", async ({
    request,
  }) => {
    // No admin cookie exists on this origin → API middleware returns 401.
    const res = await request.get("/api/admin/tasks");
    expect([401, 403]).toContain(res.status());
  });

  test("forged admin cookies are rejected by the backend", async ({ page }) => {
    // Set a cookie pretending to be an admin session, signed with the
    // wrong secret — signature verification must reject it.
    await page.context().addCookies([
      {
        name: "blk_admin_token",
        value:
          "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI5OTkiLCJyb2xlIjoiYWRtaW4iLCJleHAiOjk5OTk5OTk5OTl9.invalid-signature",
        domain: "localhost",
        path: "/",
      },
    ]);
    const res = await page.request.get("/api/admin/tasks");
    expect([401, 403]).toContain(res.status());
  });

  test("staff role escalation payloads are rejected by the API", async ({ request }) => {
    // Self-registration no longer exists in the staff app; the admin-only
    // register endpoint sets the role server-side and rejects this session.
    const res = await request.post("/api/admin/staff/register", {
      data: {
        name: 'Hacker", "role": "admin',
        embeddings: [[1, 2], [1, 2], [1, 2]],
        photos: ["data:image/jpeg;base64,x", "data:image/jpeg;base64,x", "data:image/jpeg;base64,x"],
      },
    });
    expect([401, 403]).toContain(res.status());
  });

  test("admin data API rejects malformed bodies", async ({ request }) => {
    // No cookie → 401 before body parsing (auth comes first).
    const res = await request.post("/api/admin/auth/login", {
      data: "not-json",
      headers: { "Content-Type": "application/json" },
    });
    expect([400, 401]).toContain(res.status());
  });
});
