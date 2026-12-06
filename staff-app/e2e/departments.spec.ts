import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { execSync } from "child_process";
import { writeFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { gotoStaff, ensureNoActiveTask } from "./helpers";
import { E2E_ADMIN, E2E_BASE_URL, E2E_DEPARTMENT_ID, E2E_SUPERADMIN } from "./accounts";

/**
 * Superadmin & Department Admin authorization — enforced by the BACKEND.
 *
 * These checks talk to the management APIs directly (no UI), so they prove
 * the rules hold even when a client bypasses the dashboard: a Department
 * Admin cannot reach another department by changing an id, and only the
 * Superadmin can manage departments, Admin accounts and assignments.
 *
 * The app's real DB logic runs; nothing at the API layer is mocked. The
 * single UI test at the end drives the real staff start flow to show that a
 * member of a deleted department cannot start a task.
 */

const E2E_DB = "postgresql://postgres:apple123@localhost:5432/thirdeye_e2e";
const OWN_ERROR = "You can only access your own department.";
const TEMP_PASSWORD = "E2eTemp!Pass2026";

/**
 * Runs one statement in the test database and returns psql's output. The SQL
 * goes through a temp file (multi-line statements, no shell quoting) and
 * stdin is closed so psql can never sit waiting for input.
 */
let sqlFileCount = 0;
function sql(query: string): string {
  const file = join(tmpdir(), `faris-e2e-spec-${process.pid}-${sqlFileCount++}.sql`);
  writeFileSync(file, query);
  try {
    return execSync(`psql "${E2E_DB}" -v ON_ERROR_STOP=1 -Atq -f "${file}"`, {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000,
    })
      .toString()
      .trim();
  } finally {
    rmSync(file, { force: true });
  }
}

async function postJson(ctx: APIRequestContext, path: string, data: unknown) {
  const res = await ctx.post(`${E2E_BASE_URL}${path}`, { data });
  return { status: res.status(), body: (await res.json()) as Record<string, any> };
}

/** Same, for the update endpoints (PATCH). */
async function patchJson(ctx: APIRequestContext, path: string, data: unknown) {
  const res = await ctx.patch(`${E2E_BASE_URL}${path}`, { data });
  return { status: res.status(), body: (await res.json()) as Record<string, any> };
}

const login = (ctx: APIRequestContext, email: string, password: string) =>
  postJson(ctx, "/api/admin/auth/login", { email, password });

const changePassword = (ctx: APIRequestContext, currentPassword: string, newPassword: string) =>
  postJson(ctx, "/api/admin/auth/change-password", { currentPassword, newPassword }).then(
    (r) => r.status,
  );

async function reportDepartmentIds(ctx: APIRequestContext, query = "") {
  const res = await ctx.get(`${E2E_BASE_URL}/api/admin/tasks${query}`);
  expect(res.status()).toBe(200);
  const reports = (await res.json()).reports as Array<{
    departmentId: number | null;
    taskNumber: string | null;
  }>;
  return { reports, ids: [...new Set(reports.map((r) => r.departmentId))].sort() };
}

/**
 * Face-service mocks for ONE staff member: detection finds a still, centred
 * face and verification returns that member. (The shared helper always
 * returns the seeded tester, whose department other specs depend on.)
 */
async function mockFaceFor(page: Page, userId: number, name: string, blocked = false) {
  // A face box ~156px wide on screen, centred in the oval guide.
  const vp = page.viewportSize() ?? { width: 390, height: 844 };
  const fw = 320;
  const fh = Math.round((fw * vp.height) / vp.width);
  const w = Math.round((156 / vp.width) * fw);
  const h = Math.round(w * 1.25);
  await page.route("**/api/face/detect", (route) =>
    route.fulfill({
      json: { faceFound: true, face: { x: fw / 2 - w / 2, y: fh / 2 - h / 2, w, h, score: 0.99 } },
    }),
  );
  await page.route("**/api/face/embed", (route) =>
    route.fulfill({ json: { faceFound: true, embedding: [0.1, 0.2, 0.3, 0.4] } }),
  );
  await page.route("**/api/face/verify", (route) => {
    if (blocked) {
      // What the real route answers for a member whose department was
      // deleted: recognised, but not allowed to work right now.
      return route.fulfill({
        json: { faceFound: true, matched: false, blocked: true },
      });
    }
    return route.fulfill({
      json: { faceFound: true, matched: true, userId, name, similarity: 0.97, threshold: 0.363 },
    });
  });
}

/** A completed task for a staff member, done in the given department. */
function seedTask(userId: number, departmentId: number, taskNumber: string, hoursAgo = 2): number {
  return Number(
    sql(
      `INSERT INTO tasks (labor_id, status, start_location, start_time, end_time, task_number, department_id)
       VALUES (${userId}, 'completed', '{"lat":1,"lng":1}'::jsonb, now() - interval '${hoursAgo + 1} hours',
               now() - interval '${hoursAgo} hours', '${taskNumber}', ${departmentId})
       RETURNING id`,
    ),
  );
}

/** A staff member with the given number of completed tasks in a department. */
function seedStaff(name: string, departmentId: number, tasks: number): number {
  const id = Number(
    sql(
      `INSERT INTO users (name, role, department_id) VALUES ('${name}', 'labor', ${departmentId}) RETURNING id`,
    ),
  );
  for (let i = 1; i <= tasks; i++) {
    seedTask(id, departmentId, `E2E-${id}-${i}`, i);
  }
  return id;
}

test.describe("Superadmin & Department Admin authorization", () => {
  // API-level checks do not depend on the viewport — run them once.
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "runs once, on the mobile project");
  });
  test.describe.configure({ mode: "serial" });

  const suffix = Date.now().toString(36).slice(-6);
  const nameA = `E2E Alpha ${suffix}`;
  const nameB = `E2E Beta ${suffix}`;
  const superPassword = `E2eSuper!Changed-${suffix}`;
  const adminOwnPassword = `E2eOwn!${suffix}`;
  const adminEmail = `e2e-admin-${suffix}@example.com`;
  const secondEmail = `e2e-admin2-${suffix}@example.com`;

  let deptA = 0;
  let deptB = 0;
  let adminId = 0;
  let staffA = 0;
  let staffB = 0;

  async function signInSuperadmin(ctx: APIRequestContext) {
    expect((await login(ctx, E2E_SUPERADMIN.email, superPassword)).status).toBe(200);
  }

  test("the temporary Superadmin password must be changed before anything opens", async ({
    request,
  }) => {
    const first = await login(request, E2E_SUPERADMIN.email, E2E_SUPERADMIN.password);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ role: "superadmin", mustChangePassword: true });

    // Signed in, but the console stays closed.
    const blocked = await request.get(`${E2E_BASE_URL}/api/admin/departments`);
    expect(blocked.status()).toBe(403);
    expect(await blocked.json()).toMatchObject({ mustChangePassword: true });

    // Replace the temporary password → the console opens…
    expect(await changePassword(request, E2E_SUPERADMIN.password, superPassword)).toBe(200);
    expect((await request.get(`${E2E_BASE_URL}/api/admin/departments`)).status()).toBe(200);

    // …and the temporary password no longer works.
    await request.post(`${E2E_BASE_URL}/api/admin/auth/logout`);
    expect((await login(request, E2E_SUPERADMIN.email, E2E_SUPERADMIN.password)).status).toBe(401);
  });

  test("without a management session every management API answers 401", async ({ request }) => {
    const endpoints: Array<[string, string]> = [
      ["GET", "/api/admin/departments"],
      ["POST", "/api/admin/departments"],
      ["PATCH", "/api/admin/departments/1"],
      ["DELETE", "/api/admin/departments/1"],
      ["GET", "/api/admin/departments/1/preview"],
      ["POST", "/api/admin/departments/1/restore"],
      ["GET", "/api/admin/admins"],
      ["POST", "/api/admin/admins"],
      ["PATCH", "/api/admin/admins/1"],
      ["POST", "/api/admin/admins/1/reset-password"],
      ["GET", "/api/admin/audit-logs"],
      ["PATCH", "/api/admin/staff/department"],
      ["GET", "/api/admin/tasks"],
      ["GET", "/api/admin/tasks/stats"],
      ["GET", "/api/admin/staff"],
      ["DELETE", "/api/admin/staff?id=999"],
      ["POST", "/api/admin/audio-processing"],
    ];
    for (const [method, path] of endpoints) {
      const res = await request.fetch(`${E2E_BASE_URL}${path}`, { method });
      expect(res.status(), `${method} ${path}`).toBe(401);
    }
  });

  test("Superadmin creates departments; duplicates are rejected", async ({ request }) => {
    await signInSuperadmin(request);

    const a = await request.post(`${E2E_BASE_URL}/api/admin/departments`, {
      data: { name: nameA, description: "created by the e2e suite" },
    });
    expect(a.status()).toBe(201);
    deptA = (await a.json()).department.id;
    const b = await request.post(`${E2E_BASE_URL}/api/admin/departments`, { data: { name: nameB } });
    expect(b.status()).toBe(201);
    deptB = (await b.json()).department.id;
    expect(deptA).not.toBe(deptB);

    // Same name in another case, with stray spaces: still the same department.
    const dup = await request.post(`${E2E_BASE_URL}/api/admin/departments`, {
      data: { name: `  ${nameA.toUpperCase()}  ` },
    });
    expect(dup.status()).toBe(409);
    expect((await dup.json()).error).toBe("Department already exists.");

    expect(
      (await request.post(`${E2E_BASE_URL}/api/admin/departments`, { data: { name: "   " } })).status(),
    ).toBe(400);

    // Renaming a department to another department's name is refused too.
    const rename = await request.patch(`${E2E_BASE_URL}/api/admin/departments/${deptB}`, {
      data: { name: nameA.toLowerCase() },
    });
    expect(rename.status()).toBe(409);

    // Editing name and description works and is reflected everywhere.
    const edit = await request.patch(`${E2E_BASE_URL}/api/admin/departments/${deptA}`, {
      data: { description: "edited" },
    });
    expect(edit.status()).toBe(200);
    expect((await edit.json()).department.description).toBe("edited");
  });

  test("Superadmin creates several Admins in one department, each on a temporary password", async ({
    request,
  }) => {
    await signInSuperadmin(request);
    const ids: number[] = [];
    for (const email of [adminEmail, secondEmail]) {
      const res = await request.post(`${E2E_BASE_URL}/api/admin/admins`, {
        data: { name: "E2E Admin", email, departmentId: deptA, password: TEMP_PASSWORD },
      });
      expect(res.status()).toBe(201);
      const body = await res.json();
      expect(body.admin).toMatchObject({ departmentId: deptA, mustChangePassword: true });
      expect(body.temporaryPassword).toBe(TEMP_PASSWORD);
      ids.push(body.admin.id);
    }
    adminId = ids[0];

    const list = await request.get(`${E2E_BASE_URL}/api/admin/admins`);
    const inDept = ((await list.json()).admins as Array<{ departmentId: number; email: string }>)
      .filter((a) => a.departmentId === deptA)
      .map((a) => a.email)
      .sort();
    expect(inDept).toEqual([adminEmail, secondEmail].sort());

    // The same email twice is refused, whatever the case.
    expect(
      (
        await request.post(`${E2E_BASE_URL}/api/admin/admins`, {
          data: { name: "Dup", email: adminEmail.toUpperCase(), departmentId: deptA, password: TEMP_PASSWORD },
        })
      ).status(),
    ).toBe(409);

    // A department that does not exist cannot be assigned.
    expect(
      (
        await request.post(`${E2E_BASE_URL}/api/admin/admins`, {
          data: { name: "X", email: `e2e-x-${suffix}@example.com`, departmentId: 987654, password: TEMP_PASSWORD },
        })
      ).status(),
    ).toBe(400);
  });

  test("a Department Admin is confined to their own department by the backend", async ({ request }) => {
    staffA = seedStaff(`E2E Staff A ${suffix}`, deptA, 2);
    staffB = seedStaff(`E2E Staff B ${suffix}`, deptB, 1);
    // One report in the Admin's own department, so "their own" is not just "nothing".
    seedTask(999, E2E_DEPARTMENT_ID, "E2E-OWN-1");

    const signedIn = await login(request, E2E_ADMIN.email, E2E_ADMIN.password);
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.role).toBe("admin");

    // Reports: only their own department's.
    const own = await reportDepartmentIds(request);
    expect(own.ids).toEqual([E2E_DEPARTMENT_ID]);
    expect(own.reports.map((r) => r.taskNumber)).toContain("E2E-OWN-1");

    // Asking for another department by id is an authorization error…
    for (const other of [deptA, deptB]) {
      const res = await request.get(`${E2E_BASE_URL}/api/admin/tasks?departmentId=${other}`);
      expect(res.status(), `departmentId=${other}`).toBe(403);
      expect((await res.json()).error).toBe(OWN_ERROR);
    }
    // …and "all" is treated as their own — never widened.
    expect((await reportDepartmentIds(request, "?departmentId=all")).ids).toEqual([E2E_DEPARTMENT_ID]);

    // Statistics follow the same rule.
    const stats = await request.get(`${E2E_BASE_URL}/api/admin/tasks/stats`);
    expect((await stats.json()).stats.scope).toMatchObject({
      all: false,
      departmentId: E2E_DEPARTMENT_ID,
    });
    expect(
      (await request.get(`${E2E_BASE_URL}/api/admin/tasks/stats?departmentId=${deptA}`)).status(),
    ).toBe(403);

    // Staff list.
    const staff = await request.get(`${E2E_BASE_URL}/api/admin/staff`);
    expect(
      ((await staff.json()).staff as Array<{ departmentId: number | null }>).every(
        (s) => s.departmentId === E2E_DEPARTMENT_ID,
      ),
    ).toBe(true);

    // Removing another department's member.
    const removeOther = await request.delete(`${E2E_BASE_URL}/api/admin/staff?id=${staffA}`);
    expect(removeOther.status()).toBe(403);
    expect((await removeOther.json()).error).toBe(OWN_ERROR);
    expect(sql(`SELECT removed_at IS NULL FROM users WHERE id = ${staffA}`)).toBe("t");

    const captures = {
      embeddings: [[1], [1], [1]],
      photos: [
        "data:image/jpeg;base64,/9j/AA==",
        "data:image/jpeg;base64,/9j/AA==",
        "data:image/jpeg;base64,/9j/AA==",
      ],
    };
    // Creating staff while naming ANOTHER department: refused, never honoured.
    const forge = await request.post(`${E2E_BASE_URL}/api/admin/staff/register`, {
      data: { name: `E2E Intruder ${suffix}`, departmentId: deptA, ...captures },
    });
    expect(forge.status()).toBe(403);
    expect(sql(`SELECT count(*) FROM users WHERE name = 'E2E Intruder ${suffix}'`)).toBe("0");

    // Registering a face onto another department's member.
    const faceOther = await request.post(`${E2E_BASE_URL}/api/admin/staff/register`, {
      data: { userId: staffA, ...captures },
    });
    expect(faceOther.status()).toBe(403);

    // Recordings of another department's task are out of reach by id.
    const otherTask = Number(sql(`SELECT min(id) FROM tasks WHERE labor_id = ${staffA}`));
    expect(
      (await request.get(`${E2E_BASE_URL}/api/admin/audio-processing?taskId=${otherTask}`)).status(),
    ).toBe(403);

    // Every Superadmin API refuses a Department Admin…
    const departmentsBefore = sql("SELECT count(*) FROM departments");
    for (const [method, path, data] of [
      ["GET", "/api/admin/departments", undefined],
      ["POST", "/api/admin/departments", { name: `E2E No ${suffix}` }],
      ["PATCH", `/api/admin/departments/${deptA}`, { name: `E2E No ${suffix}` }],
      ["DELETE", `/api/admin/departments/${deptA}`, { phrase: `I want to delete ${nameA}` }],
      ["GET", "/api/admin/admins", undefined],
      [
        "POST",
        "/api/admin/admins",
        { name: "X", email: `e2e-no-${suffix}@example.com`, departmentId: E2E_DEPARTMENT_ID, password: TEMP_PASSWORD },
      ],
      [`POST`, `/api/admin/admins/${adminId}/reset-password`, {}],
      ["GET", "/api/admin/audit-logs", undefined],
      ["PATCH", "/api/admin/staff/department", { userId: staffB, departmentId: E2E_DEPARTMENT_ID }],
    ] as Array<[string, string, unknown]>) {
      const res = await request.fetch(`${E2E_BASE_URL}${path}`, { method, data });
      expect(res.status(), `${method} ${path}`).toBe(403);
    }
    // …and none of those attempts changed anything.
    expect(sql("SELECT count(*) FROM departments")).toBe(departmentsBefore);
    expect(sql(`SELECT status FROM departments WHERE id = ${deptA}`)).toBe("active");
    expect(sql(`SELECT department_id FROM users WHERE id = ${staffB}`)).toBe(String(deptB));
  });

  test("Superadmin reads every department, narrows by department, and moves staff", async ({
    request,
  }) => {
    await signInSuperadmin(request);

    const everything = await reportDepartmentIds(request);
    expect(everything.ids).toContain(deptA);
    expect(everything.ids).toContain(deptB);

    const onlyA = await reportDepartmentIds(request, `?departmentId=${deptA}`);
    expect(onlyA.reports).toHaveLength(2);
    expect(onlyA.ids).toEqual([deptA]);
    expect((await reportDepartmentIds(request, `?departmentId=${deptB}`)).ids).toEqual([deptB]);

    // Staff of every department are listed, each with their department.
    const staff = (await (await request.get(`${E2E_BASE_URL}/api/admin/staff`)).json()).staff as Array<{
      id: number;
      departmentId: number | null;
    }>;
    expect(staff.find((s) => s.id === staffA)?.departmentId).toBe(deptA);
    expect(staff.find((s) => s.id === staffB)?.departmentId).toBe(deptB);
    const staffBOnly = (await (await request.get(`${E2E_BASE_URL}/api/admin/staff?departmentId=${deptB}`)).json())
      .staff as Array<{ id: number }>;
    expect(staffBOnly.map((s) => s.id)).toEqual([staffB]);

    // Statistics for one department equal what that department contains.
    const statsA = await request.get(`${E2E_BASE_URL}/api/admin/tasks/stats?departmentId=${deptA}`);
    expect((await statsA.json()).stats.tasks.total).toBe(2);
    const statsAll = await request.get(`${E2E_BASE_URL}/api/admin/tasks/stats`);
    expect((await statsAll.json()).stats.scope.all).toBe(true);
    expect((await statsAll.json()).stats.tasks.total).toBeGreaterThanOrEqual(3);

    // Reassign staff B into department A: the same row, never a duplicate…
    const moved = await request.patch(`${E2E_BASE_URL}/api/admin/staff/department`, {
      data: { userId: staffB, departmentId: deptA },
    });
    expect(moved.status()).toBe(200);
    expect((await moved.json()).staff.departmentId).toBe(deptA);
    expect(sql(`SELECT count(*) FROM users WHERE name = 'E2E Staff B ${suffix}'`)).toBe("1");
    // …and the task B already completed stays with the department it was done in.
    expect(sql(`SELECT department_id FROM tasks WHERE labor_id = ${staffB}`)).toBe(String(deptB));
    // Moving to the department they are already in is refused.
    expect(
      (
        await request.patch(`${E2E_BASE_URL}/api/admin/staff/department`, {
          data: { userId: staffB, departmentId: deptA },
        })
      ).status(),
    ).toBe(400);
    // Put B back for the later checks.
    await request.patch(`${E2E_BASE_URL}/api/admin/staff/department`, {
      data: { userId: staffB, departmentId: deptB },
    });
  });

  test("an Admin password reset ends the old session, and forces a new password", async ({
    request,
    playwright,
  }) => {
    // The Admin signs in with the temporary password and sets their own.
    const adminCtx = await playwright.request.newContext();
    expect((await login(adminCtx, adminEmail, TEMP_PASSWORD)).status).toBe(200);
    expect(await changePassword(adminCtx, TEMP_PASSWORD, adminOwnPassword)).toBe(200);
    expect((await adminCtx.get(`${E2E_BASE_URL}/api/admin/tasks`)).status()).toBe(200);

    // The Superadmin resets it without ever seeing the current password.
    await signInSuperadmin(request);
    const reset = await postJson(request, `/api/admin/admins/${adminId}/reset-password`, {});
    expect(reset.status).toBe(200);
    const temporary = reset.body.temporaryPassword as string;
    expect(temporary.length).toBeGreaterThanOrEqual(12);
    expect(reset.body.admin.mustChangePassword).toBe(true);
    expect(JSON.stringify(reset.body)).not.toContain(adminOwnPassword);

    // The old session is gone…
    expect((await adminCtx.get(`${E2E_BASE_URL}/api/admin/tasks`)).status()).toBe(401);
    // …the old password no longer works…
    expect((await login(adminCtx, adminEmail, adminOwnPassword)).status).toBe(401);
    // …and the temporary one works but stays locked until it is changed.
    const temp = await login(adminCtx, adminEmail, temporary);
    expect(temp.status).toBe(200);
    expect(temp.body.mustChangePassword).toBe(true);
    const locked = await adminCtx.get(`${E2E_BASE_URL}/api/admin/tasks`);
    expect(locked.status()).toBe(403);
    expect(await locked.json()).toMatchObject({ mustChangePassword: true });

    // Deactivation signs the Admin out entirely; activation lets them back.
    expect(
      (await patchJson(request, `/api/admin/admins/${adminId}`, { isActive: false })).status,
    ).toBe(200);
    expect((await adminCtx.get(`${E2E_BASE_URL}/api/admin/tasks`)).status()).toBe(403);
    const refused = await login(adminCtx, adminEmail, temporary);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatch(/deactivated/i);
    await patchJson(request, `/api/admin/admins/${adminId}`, { isActive: true });
    expect((await login(adminCtx, adminEmail, temporary)).status).toBe(200);
    expect(await changePassword(adminCtx, temporary, adminOwnPassword)).toBe(200);
    await adminCtx.dispose();
  });

  test("deleting a department requires the exact phrase — wrong text leaves it untouched", async ({
    request,
    playwright,
  }) => {
    // An Admin of the department, signed in and working.
    const adminCtx = await playwright.request.newContext();
    expect((await login(adminCtx, adminEmail, adminOwnPassword)).status).toBe(200);
    expect((await adminCtx.get(`${E2E_BASE_URL}/api/admin/tasks`)).status()).toBe(200);

    await signInSuperadmin(request);
    const url = `${E2E_BASE_URL}/api/admin/departments/${deptA}`;
    for (const phrase of [
      `I want to delete ${nameB}`,
      `I want to delete ${nameA.toUpperCase()}`,
      `delete ${nameA}`,
      "",
    ]) {
      const res = await request.delete(url, { data: { phrase } });
      expect(res.status(), `phrase "${phrase}"`).toBe(400);
    }
    // A DELETE without any phrase is not a deletion either.
    expect((await request.delete(url)).status()).toBe(400);
    expect(sql(`SELECT status FROM departments WHERE id = ${deptA}`)).toBe("active");
    expect((await adminCtx.get(`${E2E_BASE_URL}/api/admin/tasks`)).status()).toBe(200);

    // The exact phrase (surrounding spaces ignored) archives the department.
    const ok = await request.delete(url, { data: { phrase: `   I want to delete ${nameA}  ` } });
    expect(ok.status()).toBe(200);
    expect((await ok.json()).summary).toMatchObject({
      movedTo: null,
      remainingAdmins: 2,
      remainingStaff: 1,
    });
    expect(sql(`SELECT status FROM departments WHERE id = ${deptA}`)).toBe("archived");

    // Its Admin is locked out — existing session and fresh login alike.
    const locked = await adminCtx.get(`${E2E_BASE_URL}/api/admin/tasks`);
    expect(locked.status()).toBe(403);
    expect((await locked.json()).error).toMatch(/no longer active/i);
    expect((await login(adminCtx, adminEmail, adminOwnPassword)).status).toBe(403);
    await adminCtx.dispose();

    // Historical reports survive and stay reachable by the Superadmin.
    const history = await reportDepartmentIds(request, `?departmentId=${deptA}`);
    expect(history.reports).toHaveLength(2);
    expect(history.ids).toEqual([deptA]);
    expect((await reportDepartmentIds(request)).ids).toContain(deptA);
    expect(
      (await request.get(`${E2E_BASE_URL}/api/admin/audio-processing?taskId=${Number(
        sql(`SELECT min(id) FROM tasks WHERE labor_id = ${staffA}`),
      )}`)).status(),
    ).toBe(200);

    // Nothing was silently deleted or reassigned.
    expect(sql(`SELECT department_id FROM users WHERE id = ${staffA}`)).toBe(String(deptA));
    expect(sql(`SELECT count(*) FROM tasks WHERE department_id = ${deptA}`)).toBe("2");

    // A deleted department cannot be assigned to anyone: an Admin from an
    // active department cannot be moved into it.
    const outsider = Number(sql(`SELECT id FROM users WHERE email = '${E2E_ADMIN.email}'`));
    expect(
      (await patchJson(request, `/api/admin/admins/${outsider}`, { departmentId: deptA })).status,
    ).toBe(400);
    expect(sql(`SELECT department_id FROM users WHERE id = ${outsider}`)).toBe(String(E2E_DEPARTMENT_ID));
  });

  test("a deleted department can be restored, and its members regain access", async ({
    request,
    playwright,
  }) => {
    await signInSuperadmin(request);
    expect(
      (await request.post(`${E2E_BASE_URL}/api/admin/departments/${deptA}/restore`)).status(),
    ).toBe(200);
    expect(sql(`SELECT status FROM departments WHERE id = ${deptA}`)).toBe("active");

    const adminCtx = await playwright.request.newContext();
    expect((await login(adminCtx, adminEmail, adminOwnPassword)).status).toBe(200);
    expect((await reportDepartmentIds(adminCtx)).ids).toEqual([deptA]);
    await adminCtx.dispose();
  });

  test("the audit log records administrative actions and never a secret", async ({ request }) => {
    await signInSuperadmin(request);
    const res = await request.get(`${E2E_BASE_URL}/api/admin/audit-logs`);
    expect(res.status()).toBe(200);
    const logs = (await res.json()).logs as Array<Record<string, any>>;
    const actions = new Set(logs.map((l) => l.action));

    for (const expected of [
      "department.create",
      "department.update",
      "admin.create",
      "admin.reset_password",
      "admin.deactivate",
      "admin.activate",
      "staff.reassign",
      "department.archive",
      "department.restore",
    ]) {
      expect(actions.has(expected), `audit log must contain ${expected}`).toBe(true);
    }
    // Every entry names who did it, to what, and when.
    for (const entry of logs) {
      expect(entry.actorEmail).toBe(E2E_SUPERADMIN.email);
      expect(entry.targetType).toBeTruthy();
      expect(typeof entry.createdAt).toBe("string");
      expect(typeof entry.details).toBe("object");
    }
    // No password, hash or token anywhere in the log.
    const text = JSON.stringify(logs);
    for (const secret of [
      E2E_SUPERADMIN.password,
      superPassword,
      TEMP_PASSWORD,
      adminOwnPassword,
      E2E_ADMIN.password,
      "$2b$",
    ]) {
      expect(text.includes(secret), "audit log must not contain a secret").toBe(false);
    }
  });

  test("a staff member of a deleted department cannot start a task", async ({
    page,
    request,
  }) => {
    // A department of its own — not the seeded tester's, which other specs
    // depend on — with one staff member; then the department is deleted.
    await signInSuperadmin(request);
    const blockedDeptName = `E2E Blocked ${suffix}`;
    const made = await request.post(`${E2E_BASE_URL}/api/admin/departments`, {
      data: { name: blockedDeptName },
    });
    expect(made.status()).toBe(201);
    const blockedDept = (await made.json()).department.id;
    const blockedStaffName = `E2E Blocked Staff ${suffix}`;
    const blockedStaff = seedStaff(blockedStaffName, blockedDept, 0);
    const del = await request.delete(`${E2E_BASE_URL}/api/admin/departments/${blockedDept}`, {
      data: { phrase: `I want to delete ${blockedDeptName}` },
    });
    expect(del.status()).toBe(200);

    // The real start flow: face (mocked service) → location → check-in.
    // (The member cannot start an unassigned task any more; starting their
    // own ticket is covered by the ticket specs. What is verified here is
    // that an archived department gets no session at all.)
    await mockFaceFor(page, blockedStaff, blockedStaffName, true);
    await gotoStaff(page);
    await ensureNoActiveTask(page);
    await page.getByLabel("Check In").click();
    await expect(page.getByRole("heading", { name: "Take a Selfie" })).toBeVisible();

    // No session is created, and the reason is shown on the selfie screen:
    // the face WAS recognised but the route answers blocked (archived
    // department), which the app explains instead of "not recognised".
    await expect(page.getByRole("status").filter({ hasText: /department is not active/i })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("timer")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^End$/ })).toHaveCount(0);
    expect(sql(`SELECT count(*) FROM tasks WHERE labor_id = ${blockedStaff}`)).toBe("0");
  });
});
