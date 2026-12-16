import { expect, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { deflateSync, crc32 } from "node:zlib";
import { STAFF } from "./env";
import { exec, kuwaitToday, row, rows, userIdByName } from "./db";
import {
  adminContext,
  anonymousContext,
  createTicket,
  endTask,
  staffClient,
  startTicket,
  type StaffClient,
} from "./helpers";
import { CHECKLIST, emptyForm, type InspectionForm } from "../lib/inspectionForm";

/**
 * Maintenance Inspection Form - the server, with real sessions and rows.
 *
 * Opening (own, completed tasks only), autosaved drafts, the submit rules,
 * the signature check, "submit once" (also under a double tap), the report
 * being final in the database, and who may read it: the Department Admin of
 * the member's department and the Superadmin - never another department, a
 * draft, another member or an anonymous caller.
 */

/* ---- a real PNG, built here, with or without ink, with any scanline filter ---- */

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

function png(width: number, height: number, ink: boolean, filter = 0): string {
  const bpp = 4;
  const stride = width * bpp;
  const pixels = Buffer.alloc(stride * height); // RGBA, fully transparent
  if (ink) {
    for (let y = height / 2 - 2; y < height / 2 + 2; y++) {
      for (let x = 10; x < width - 10; x++) {
        const i = y * stride + x * bpp;
        pixels[i] = 20; pixels[i + 1] = 40; pixels[i + 2] = 75; pixels[i + 3] = 255;
      }
    }
  }
  const lines: Buffer[] = [];
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const cur = pixels.subarray(y * stride, (y + 1) * stride);
    const out = Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let predictor = 0;
      if (filter === 1) predictor = a;
      else if (filter === 2) predictor = b;
      else if (filter === 3) predictor = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[i] = (cur[i] - predictor) & 0xff;
    }
    lines.push(Buffer.from([filter]), out);
    prev = Buffer.from(cur);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const file = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(lines))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${file.toString("base64")}`;
}

const SIGNED = png(120, 40, true);
const BLANK = png(120, 40, false);

function completeForm(over: Partial<InspectionForm> = {}): InspectionForm {
  const f = emptyForm();
  f.contractNo = "CT-2026-001";
  f.client = "Test Caller";
  f.location = "Salmiya, Street 5";
  f.requestReceivedAt = "2026-12-14T09:30";
  f.warranty = "no";
  f.via = "phone";
  f.technician = "Tickets Staff A1";
  for (const it of CHECKLIST) f.items[String(it.no)] = { status: "ok", findings: "" };
  return { ...f, ...over };
}

let adminA: APIRequestContext;
let adminB: APIRequestContext;
let superadmin: APIRequestContext;
let anon: APIRequestContext;
let a1: StaffClient;
let a2: StaffClient;
let slot = 0;

const url = (id: number) => `/api/staff/tickets/${id}/inspection`;

/** A completed task of `staff`: created by the Admin, started and ended by the member. */
async function completedTask(staff: StaffClient, name: string): Promise<{ ticketId: number; taskId: number }> {
  slot += 1;
  const today = await kuwaitToday();
  const start = `${String(1 + slot).padStart(2, "0")}:00`;
  const end = `${String(1 + slot).padStart(2, "0")}:30`;
  const staffId = await userIdByName(name);
  const t = await createTicket(adminA, { staffId, date: today, startTime: start, endTime: end, description: `Inspection task ${slot}` });
  expect(t.status, JSON.stringify(t.body)).toBe(201);
  const ticketId = Number(t.body.ticket!.id);
  const started = await startTicket(staff, ticketId);
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const taskId = Number(started.body.task!.id);
  expect((await endTask(staff, taskId)).status).toBe(200);
  return { ticketId, taskId };
}

test.beforeAll(async () => {
  adminA = await adminContext("adminA");
  adminB = await adminContext("adminB");
  superadmin = await adminContext("superadmin");
  anon = await anonymousContext();
  a1 = await staffClient(STAFF.a1);
  a2 = await staffClient(STAFF.a2);
});

test("opening: only the member's own COMPLETED task, with the task's details as the starting point", async () => {
  slot += 1;
  const today = await kuwaitToday();
  const staffId = await userIdByName(STAFF.a1);
  const t = await createTicket(adminA, { staffId, date: today, startTime: "01:00", endTime: "01:30", description: "Not done yet" });
  const openId = Number(t.body.ticket!.id);
  const notDone = await a1.ctx.get(url(openId));
  expect(notDone.status()).toBe(409);
  expect((await notDone.json()).code).toBe("task_not_completed");
  expect((await a1.ctx.put(url(openId), { data: { form: completeForm() } })).status()).toBe(409);
  expect((await a1.ctx.post(url(openId), { data: { form: completeForm(), customerSignature: SIGNED } })).status()).toBe(409);

  const { ticketId, taskId } = await completedTask(a1, STAFF.a1);
  expect((await anon.get(url(ticketId))).status()).toBe(401);
  expect((await a2.ctx.get(url(ticketId))).status()).toBe(404);
  expect((await anon.get("/api/staff/inspections")).status()).toBe(401);

  const res = await a1.ctx.get(url(ticketId));
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.inspection).toBeNull();
  expect(body.task.ticketId).toBe(ticketId);
  expect(body.task.taskId).toBe(taskId);
  // Prefilled from the task and the member.
  expect(body.prefill.location).toContain("Salmiya");
  expect(body.prefill.location).toContain("Street 5");
  expect(body.prefill.client).toBe("Test Caller");
  expect(body.prefill.technician).toBe(STAFF.a1);
  expect(body.prefill.requestReceivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  expect(body.prefill.contractNo).toBe("");
  expect(Object.keys(body.prefill.items)).toHaveLength(20);
});

test("a draft autosaves, is restored, never appears as a report, and signatures keep their own rules", async () => {
  const { ticketId } = await completedTask(a1, STAFF.a1);
  const f = completeForm({ contractNo: "DRAFT-1", notes: "half way" });
  f.items["3"] = { status: "not_ok", findings: "" }; // incomplete is fine for a draft
  const put = await a1.ctx.put(url(ticketId), { data: { form: f, customerSignature: SIGNED } });
  expect(put.status()).toBe(200);
  const reopened = await (await a1.ctx.get(url(ticketId))).json();
  expect(reopened.inspection.status).toBe("draft");
  expect(reopened.inspection.form.contractNo).toBe("DRAFT-1");
  expect(reopened.inspection.form.items["3"].status).toBe("not_ok");
  expect(reopened.inspection.customerSignature).toBe(SIGNED);

  // A later autosave without the signature field keeps the stored signature; null clears it.
  expect((await a1.ctx.put(url(ticketId), { data: { form: { ...f, notes: "more" } } })).status()).toBe(200);
  expect((await (await a1.ctx.get(url(ticketId))).json()).inspection.customerSignature).toBe(SIGNED);
  expect((await a1.ctx.put(url(ticketId), { data: { form: f, customerSignature: null } })).status()).toBe(200);
  expect((await (await a1.ctx.get(url(ticketId))).json()).inspection.customerSignature).toBeNull();
  // A blank canvas is the same as no signature.
  expect((await a1.ctx.put(url(ticketId), { data: { form: f, customerSignature: BLANK } })).status()).toBe(200);
  expect((await (await a1.ctx.get(url(ticketId))).json()).inspection.customerSignature).toBeNull();

  // One row per task, however many autosaves.
  const n = await row<{ n: string }>(`SELECT count(*) AS n FROM maintenance_inspections WHERE ticket_id = $1`, [ticketId]);
  expect(Number(n!.n)).toBe(1);

  // The task list marks it as a draft; a draft is not a report for management.
  const states = await (await a1.ctx.get("/api/staff/inspections")).json();
  expect(states.inspections.find((s: { ticketId: number }) => s.ticketId === ticketId).status).toBe("draft");
  const list = await (await adminA.get("/api/admin/inspections")).json();
  expect(list.inspections.some((i: { ticketId: number }) => i.ticketId === ticketId)).toBe(false);
  const draftId = Number(reopened.inspection.id);
  expect((await adminA.get(`/api/admin/inspections/${draftId}`)).status()).toBe(404);
  expect((await superadmin.get(`/api/admin/inspections/${draftId}`)).status()).toBe(404);
});

test("submitting: every rule is checked on the server, with all the problems at once", async () => {
  const { ticketId } = await completedTask(a1, STAFF.a1);
  // Nothing filled in: every starred field, 20 statuses and the signature.
  const empty = await a1.ctx.post(url(ticketId), { data: { form: emptyForm() } });
  expect(empty.status()).toBe(422);
  const e = await empty.json();
  expect(e.code).toBe("invalid_form");
  const fields: string[] = e.errors.map((x: { field: string }) => x.field);
  for (const f of ["contractNo", "client", "location", "requestReceivedAt", "warranty", "via", "technician", "signature"]) {
    expect(fields).toContain(f);
  }
  for (let n = 1; n <= 20; n++) expect(fields).toContain(`checklist:${n}:status`);

  // "Other" needs its text; Not OK needs an explanation; OK / N/A do not.
  const f = completeForm({ via: "other", viaOther: "" });
  f.items["4"] = { status: "not_ok", findings: "   " };
  f.items["5"] = { status: "na", findings: "" };
  const partial = await (await a1.ctx.post(url(ticketId), { data: { form: f, customerSignature: SIGNED } })).json();
  const pf: string[] = partial.errors.map((x: { field: string }) => x.field);
  expect(pf.sort()).toEqual(["checklist:4:findings", "via~text"].sort());

  // Signature: a blank canvas is no signature; garbage is refused outright.
  const blank = await a1.ctx.post(url(ticketId), { data: { form: completeForm(), customerSignature: BLANK } });
  expect(blank.status()).toBe(422);
  expect((await blank.json()).errors.map((x: { field: string }) => x.field)).toEqual(["signature"]);
  for (const bad of ["not an image", "data:image/png;base64,AAAA", "data:image/jpeg;base64,/9j/4AAQ", `${SIGNED}%%%`]) {
    const r = await a1.ctx.post(url(ticketId), { data: { form: completeForm(), customerSignature: bad } });
    expect(r.status(), bad.slice(0, 30)).toBe(400);
    expect((await r.json()).code).toBe("bad_signature");
  }
  expect((await a1.ctx.post(url(ticketId), { data: { customerSignature: SIGNED } })).status()).toBe(400);

  // Nothing above stored a submitted report.
  const none = await row(`SELECT 1 FROM maintenance_inspections WHERE ticket_id = $1 AND status = 'submitted'`, [ticketId]);
  expect(none).toBeNull();
});

test("a PNG is read correctly whatever scanline filter the browser used", async () => {
  for (const filter of [0, 1, 2, 3, 4]) {
    const { ticketId } = await completedTask(a1, STAFF.a1);
    const ok = await a1.ctx.put(url(ticketId), { data: { form: completeForm(), customerSignature: png(300, 100, true, filter) } });
    expect(ok.status(), `filter ${filter}`).toBe(200);
    expect((await (await a1.ctx.get(url(ticketId))).json()).inspection.customerSignature, `filter ${filter} ink`).not.toBeNull();
    const blank = await a1.ctx.put(url(ticketId), { data: { form: completeForm(), customerSignature: png(300, 100, false, filter) } });
    expect(blank.status()).toBe(200);
    expect((await (await a1.ctx.get(url(ticketId))).json()).inspection.customerSignature, `filter ${filter} blank`).toBeNull();
  }
});

test("a valid form submits once; the report is final, and a double tap makes one report", async () => {
  const { ticketId, taskId } = await completedTask(a1, STAFF.a1);
  const f = completeForm({ notes: "All good on site." });
  f.items["2"] = { status: "not_ok", findings: "Residue on the lower pane" };
  f.items["7"] = { status: "na", findings: "" };
  f.items["9"] = { status: "not_ok", findings: "Stay is loose" };
  f.actionRequired = "Return visit to tighten the stay";
  f.actionStatus = "open";

  // Two taps at the same time: exactly one report.
  const [r1, r2] = await Promise.all([
    a1.ctx.post(url(ticketId), { data: { form: f, customerSignature: SIGNED } }),
    a1.ctx.post(url(ticketId), { data: { form: f, customerSignature: SIGNED } }),
  ]);
  expect([r1.status(), r2.status()].sort()).toEqual([201, 409]);
  const lost = r1.status() === 409 ? r1 : r2;
  expect((await lost.json()).code).toBe("already_submitted");
  const created = await (r1.status() === 201 ? r1 : r2).json();

  const n = await row<{ n: string }>(`SELECT count(*) AS n FROM maintenance_inspections WHERE ticket_id = $1`, [ticketId]);
  expect(Number(n!.n)).toBe(1);

  // Linked to the right task and member, with the time of submission and the counts.
  const db = await row<Record<string, unknown>>(`SELECT * FROM maintenance_inspections WHERE ticket_id = $1`, [ticketId]);
  expect(db!.status).toBe("submitted");
  expect(Number(db!.staff_id)).toBe(a1.userId);
  expect(Number(db!.task_id)).toBe(taskId);
  expect(Number(db!.not_ok_count)).toBe(2);
  expect(db!.submitted_at).toBeTruthy();
  expect(db!.contract_no).toBe("CT-2026-001");
  expect(db!.customer_signature).toBe(SIGNED);

  // After submitting: no autosave, no second submit, no way to overwrite it.
  expect((await a1.ctx.put(url(ticketId), { data: { form: { ...f, notes: "changed" } } })).status()).toBe(409);
  const again = await a1.ctx.post(url(ticketId), { data: { form: { ...f, notes: "changed" }, customerSignature: SIGNED } });
  expect(again.status()).toBe(409);
  expect((await again.json()).inspectionId).toBe(created.id);
  const open = await (await a1.ctx.get(url(ticketId))).json();
  expect(open.inspection.status).toBe("submitted");
  expect(open.inspection.form.notes).toBe("All good on site.");
  expect(open.inspection.customerSignature).toBe(SIGNED);
  // The database itself refuses any change or removal of a submitted report.
  await expect(exec(`UPDATE maintenance_inspections SET no_such_column = 1 WHERE ticket_id = $1`, [ticketId])).rejects.toThrow();
  await expect(exec(`UPDATE maintenance_inspections SET client = 'tampered' WHERE ticket_id = $1`, [ticketId])).rejects.toThrow(/cannot be changed/);
  await expect(exec(`DELETE FROM maintenance_inspections WHERE ticket_id = $1`, [ticketId])).rejects.toThrow(/cannot be changed or deleted/);
  expect((await row<{ client: string }>(`SELECT client FROM maintenance_inspections WHERE ticket_id = $1`, [ticketId]))!.client).toBe("Test Caller");

  const states = await (await a1.ctx.get("/api/staff/inspections")).json();
  expect(states.inspections.find((s: { ticketId: number }) => s.ticketId === ticketId).status).toBe("submitted");
  // Another member's list never mentions it.
  const other = await (await a2.ctx.get("/api/staff/inspections")).json();
  expect(other.inspections.some((s: { ticketId: number }) => s.ticketId === ticketId)).toBe(false);
});

test("who can read a submitted report: own department's Admin and the Superadmin, nobody else", async () => {
  const { ticketId } = await completedTask(a2, STAFF.a2);
  const f = completeForm({ technician: STAFF.a2 });
  f.items["1"] = { status: "not_ok", findings: "Frame scratched" };
  expect((await a2.ctx.post(url(ticketId), { data: { form: f, customerSignature: SIGNED, technicianSignature: SIGNED } })).status()).toBe(201);
  const id = Number((await row<{ id: number }>(`SELECT id FROM maintenance_inspections WHERE ticket_id = $1`, [ticketId]))!.id);
  const staffId = a2.userId;

  // Department A's Admin: in the list, filtered by staff, full report with signatures.
  const listA = await (await adminA.get(`/api/admin/inspections?staffId=${staffId}`)).json();
  const item = listA.inspections.find((i: { id: number }) => i.id === id);
  expect(item).toBeTruthy();
  expect(item.staffName).toBe(STAFF.a2);
  expect(item.contractNo).toBe("CT-2026-001");
  expect(item.client).toBe("Test Caller");
  expect(item.notOkCount).toBe(1);
  expect(item.reportStatus).toBe("submitted");
  expect(item.taskSeq).toBeGreaterThan(0);
  expect(item.signature).toBeUndefined();
  expect(listA.inspections.every((i: { staffId: number }) => i.staffId === staffId)).toBe(true);
  const full = await (await adminA.get(`/api/admin/inspections/${id}`)).json();
  expect(full.inspection.customerSignature).toBe(SIGNED);
  expect(full.inspection.technicianSignature).toBe(SIGNED);
  expect(full.inspection.form.items["1"].findings).toBe("Frame scratched");
  expect(full.inspection.task.issue).toContain("Inspection task");

  // Superadmin: everything, or one department.
  const all = await (await superadmin.get("/api/admin/inspections")).json();
  expect(all.inspections.some((i: { id: number }) => i.id === id)).toBe(true);
  expect((await superadmin.get(`/api/admin/inspections/${id}`)).status()).toBe(200);
  const deptId = Number((await row<{ department_id: number }>(`SELECT department_id FROM maintenance_inspections WHERE id = $1`, [id]))!.department_id);
  const one = await (await superadmin.get(`/api/admin/inspections?departmentId=${deptId}`)).json();
  expect(one.inspections.some((i: { id: number }) => i.id === id)).toBe(true);

  // Department B's Admin: not in their list, 403 on the report, 403 asking for department A.
  const listB = await (await adminB.get("/api/admin/inspections")).json();
  expect(listB.inspections.some((i: { id: number }) => i.id === id)).toBe(false);
  expect((await adminB.get(`/api/admin/inspections/${id}`)).status()).toBe(403);
  expect((await adminB.get(`/api/admin/inspections?departmentId=${deptId}`)).status()).toBe(403);
  // Staff sessions are not management sessions; anonymous gets nothing.
  expect((await a2.ctx.get(`/api/admin/inspections/${id}`)).status()).toBe(401);
  expect((await a2.ctx.get("/api/admin/inspections")).status()).toBe(401);
  expect((await anon.get(`/api/admin/inspections/${id}`)).status()).toBe(401);
  expect((await anon.get("/api/admin/inspections")).status()).toBe(401);
  // Bad input.
  expect((await adminA.get("/api/admin/inspections/abc")).status()).toBe(400);
  expect((await adminA.get("/api/admin/inspections?staffId=abc")).status()).toBe(400);
  expect((await adminA.get("/api/admin/inspections/999999")).status()).toBe(404);
});

test("the report survives signing out and in, and lists are newest first", async () => {
  const before = await rows<{ id: number }>(`SELECT id FROM maintenance_inspections WHERE status = 'submitted' ORDER BY submitted_at DESC, id DESC`);
  const listed = await (await superadmin.get("/api/admin/inspections")).json();
  expect(listed.inspections.map((i: { id: number }) => i.id).slice(0, before.length)).toEqual(before.map((r) => Number(r.id)));
  expect((await a1.ctx.post("/api/staff/signout")).status()).toBe(200);
  expect((await a1.ctx.get("/api/staff/inspections")).status()).toBe(401);
  a1 = await staffClient(STAFF.a1);
  const states = await (await a1.ctx.get("/api/staff/inspections")).json();
  expect(states.inspections.some((s: { status: string }) => s.status === "submitted")).toBe(true);
});
