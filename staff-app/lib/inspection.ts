import { inflateSync } from "node:zlib";
import type { PoolClient } from "pg";
import pool from "@/lib/db";
import { TicketError, withTransaction } from "@/lib/tickets";
import { kuwaitToday } from "@/lib/kuwaitTime";
import { canAccessDepartment, type AdminPayload, type DepartmentScope } from "@/lib/adminGuard";
import {
  LIMITS,
  countNotOk,
  emptyForm,
  normalizeForm,
  validateForSubmit,
  type FieldError,
  type InspectionForm,
} from "@/lib/inspectionForm";

/**
 * The Maintenance Inspection Form - server side.
 *
 * One inspection per completed task (task_tickets row). The member who did
 * the task opens it, a draft is autosaved, and a valid form is submitted
 * once; after that it is final (the database refuses any later change).
 * Admins and the Superadmin read submitted reports of their own scope.
 *
 * Every rule is enforced here, whatever the browser sent: the caller is the
 * signed-in member (or a management role), the task must be theirs and
 * completed, the answers are normalised and re-validated, and the signature
 * must be a real PNG that actually contains ink.
 */

/* ------------------------------------------------------------------ */
/* Signature                                                           */
/* ------------------------------------------------------------------ */

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DATA_URL_PREFIX = "data:image/png;base64,";
const MAX_SIGNATURE_PIXELS = 2400 * 1200;

/**
 * Reads a PNG made by a browser canvas (8-bit RGBA, not interlaced) and says
 * whether any pixel is not fully transparent - i.e. somebody actually signed.
 * Anything else (another format, an unusual PNG, a corrupt file) is refused.
 */
export function pngHasInk(png: Buffer): { ok: true; ink: boolean } | { ok: false } {
  try {
    if (png.length < 33 || !png.subarray(0, 8).equals(PNG_MAGIC)) return { ok: false };
    let pos = 8;
    let width = 0;
    let height = 0;
    const idat: Buffer[] = [];
    let sawEnd = false;
    while (pos + 12 <= png.length) {
      const len = png.readUInt32BE(pos);
      const type = png.toString("latin1", pos + 4, pos + 8);
      const data = png.subarray(pos + 8, pos + 8 + len);
      if (data.length !== len) return { ok: false };
      if (type === "IHDR") {
        width = data.readUInt32BE(0);
        height = data.readUInt32BE(4);
        const depth = data[8];
        const colour = data[9];
        const interlace = data[12];
        if (depth !== 8 || colour !== 6 || interlace !== 0) return { ok: false };
        if (!width || !height || width * height > MAX_SIGNATURE_PIXELS) return { ok: false };
      } else if (type === "IDAT") {
        idat.push(data);
      } else if (type === "IEND") {
        sawEnd = true;
        break;
      }
      pos += 12 + len;
    }
    if (!sawEnd || !width || !height || idat.length === 0) return { ok: false };

    const raw = inflateSync(Buffer.concat(idat));
    const bpp = 4;
    const stride = width * bpp;
    if (raw.length !== (stride + 1) * height) return { ok: false };

    // Undo the PNG scanline filters; only the alpha byte of each pixel matters
    // at the end, but filters depend on neighbouring bytes of every channel.
    let prev = Buffer.alloc(stride);
    let cur = Buffer.alloc(stride);
    let ink = false;
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (stride + 1)];
      const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        let v = line[i];
        if (filter === 1) v += a;
        else if (filter === 2) v += b;
        else if (filter === 3) v += (a + b) >> 1;
        else if (filter === 4) {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        } else if (filter !== 0) return { ok: false };
        cur[i] = v & 0xff;
      }
      if (!ink) {
        for (let x = 3; x < stride; x += bpp) {
          if (cur[x] > 0) {
            ink = true;
            break;
          }
        }
      }
      [prev, cur] = [cur, prev];
    }
    return { ok: true, ink };
  } catch {
    return { ok: false };
  }
}

/**
 * undefined = the request does not mention this signature (keep the stored
 * one); null = clear it; a string = the new signature. A string that is not a
 * real, inked PNG within the size limit is a 400.
 */
function readSignature(value: unknown, label: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !value.startsWith(DATA_URL_PREFIX)) {
    throw new TicketError(400, "bad_signature", `The ${label} signature is not a valid image.`);
  }
  if (value.length > LIMITS.signatureBytes * 1.4) {
    throw new TicketError(400, "bad_signature", `The ${label} signature is too large.`);
  }
  const body = value.slice(DATA_URL_PREFIX.length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
    throw new TicketError(400, "bad_signature", `The ${label} signature is not a valid image.`);
  }
  const png = Buffer.from(body, "base64");
  if (png.length > LIMITS.signatureBytes) {
    throw new TicketError(400, "bad_signature", `The ${label} signature is too large.`);
  }
  const check = pngHasInk(png);
  if (!check.ok) throw new TicketError(400, "bad_signature", `The ${label} signature is not a valid image.`);
  if (!check.ink) return null; // an empty canvas is the same as no signature
  return value;
}

/* ------------------------------------------------------------------ */
/* Shapes                                                              */
/* ------------------------------------------------------------------ */

export interface InspectionTaskInfo {
  ticketId: number;
  taskId: number | null;
  /** The ticket's number for its day ("Task #3"). */
  seq: number;
  scheduledDate: string;
  issue: string;
  completedAt: string | null;
}

export interface InspectionDto {
  id: number;
  status: "draft" | "submitted";
  form: InspectionForm;
  notOkCount: number;
  hasCustomerSignature: boolean;
  hasTechnicianSignature: boolean;
  /** Present on a single-report read only (lists never carry signatures). */
  customerSignature?: string | null;
  technicianSignature?: string | null;
  submittedAt: string | null;
  updatedAt: string;
  staffId: number;
  staffName: string;
  departmentId: number | null;
  departmentName: string | null;
  task: InspectionTaskInfo;
}

export interface InspectionSummaryDto {
  id: number;
  ticketId: number;
  taskId: number | null;
  taskSeq: number;
  taskDate: string;
  staffId: number;
  staffName: string;
  departmentId: number | null;
  departmentName: string | null;
  contractNo: string;
  client: string;
  location: string;
  notOkCount: number;
  /** "Completed" for every submitted report; a draft is never listed. */
  reportStatus: "submitted";
  submittedAt: string;
}

const iso = (v: unknown): string => new Date(v as string).toISOString();

/* ------------------------------------------------------------------ */
/* Staff: open, autosave, submit                                       */
/* ------------------------------------------------------------------ */

interface OwnTicket {
  id: number;
  staffId: number;
  departmentId: number | null;
  seq: number;
  scheduledDate: string;
  issue: string;
  status: string;
  area: string | null;
  street: string | null;
  building: string | null;
  floor: string | null;
  apartment: string | null;
  callerName: string | null;
  createdAtWall: string;
  taskId: number | null;
  completedAt: string | null;
}

/** The member's own ticket, or 404 - a ticket of somebody else is never revealed. */
async function loadOwnTicket(
  q: Pick<PoolClient, "query">,
  staffId: number,
  ticketId: number,
  lock = false,
): Promise<OwnTicket> {
  const res = await q.query(
    `SELECT t.id, t.staff_id, t.department_id, t.seq, t.scheduled_date::text AS scheduled_date,
            t.description, t.status, t.area, t.street, t.building, t.floor, t.apartment, t.caller_name,
            to_char(t.created_at AT TIME ZONE 'Asia/Kuwait', 'YYYY-MM-DD"T"HH24:MI') AS created_wall,
            (SELECT k.id FROM tasks k WHERE k.ticket_id = t.id ORDER BY k.id DESC LIMIT 1) AS task_id,
            (SELECT k.end_time FROM tasks k WHERE k.ticket_id = t.id ORDER BY k.id DESC LIMIT 1) AS completed_at
     FROM task_tickets t WHERE t.id = $1 AND t.staff_id = $2${lock ? " FOR UPDATE OF t" : ""}`,
    [ticketId, staffId],
  );
  const r = res.rows[0];
  if (!r) throw new TicketError(404, "ticket_not_found", "Task not found.");
  return {
    id: Number(r.id),
    staffId: Number(r.staff_id),
    departmentId: r.department_id == null ? null : Number(r.department_id),
    seq: Number(r.seq),
    scheduledDate: String(r.scheduled_date),
    issue: String(r.description),
    status: String(r.status),
    area: r.area ?? null,
    street: r.street ?? null,
    building: r.building ?? null,
    floor: r.floor ?? null,
    apartment: r.apartment ?? null,
    callerName: r.caller_name ?? null,
    createdAtWall: String(r.created_wall),
    taskId: r.task_id == null ? null : Number(r.task_id),
    completedAt: r.completed_at == null ? null : iso(r.completed_at),
  };
}

function requireCompleted(t: OwnTicket): void {
  if (t.status !== "completed") {
    throw new TicketError(409, "task_not_completed", "The inspection form is available once the task is completed.");
  }
}

function taskInfo(t: OwnTicket): InspectionTaskInfo {
  return {
    ticketId: t.id,
    taskId: t.taskId,
    seq: t.seq,
    scheduledDate: t.scheduledDate,
    issue: t.issue,
    completedAt: t.completedAt,
  };
}

/** What the form starts with, taken from the task and the member. */
function prefillFor(t: OwnTicket, staffName: string, today: string): InspectionForm {
  const form = emptyForm();
  const place = [
    t.area,
    t.street,
    t.building ? `Building ${t.building}` : null,
    t.floor ? `Floor ${t.floor}` : null,
    t.apartment ? `Apartment ${t.apartment}` : null,
  ]
    .map((p) => (p ?? "").trim())
    .filter(Boolean)
    .join(", ");
  form.location = place.slice(0, LIMITS.location);
  form.client = (t.callerName ?? "").trim().slice(0, LIMITS.short);
  form.requestReceivedAt = t.createdAtWall;
  form.technician = staffName.slice(0, LIMITS.short);
  form.technicianSignName = staffName.slice(0, LIMITS.short);
  form.technicianSignDate = today;
  return form;
}

async function staffNameOf(q: Pick<PoolClient, "query">, staffId: number): Promise<string> {
  const r = await q.query(`SELECT name FROM users WHERE id = $1`, [staffId]);
  return String(r.rows[0]?.name ?? "");
}

const SELECT_ROW = `
  SELECT m.id, m.ticket_id, m.task_id, m.staff_id, m.department_id, m.status, m.form, m.not_ok_count,
         (m.customer_signature IS NOT NULL) AS has_customer_signature,
         (m.technician_signature IS NOT NULL) AS has_technician_signature,
         m.submitted_at, m.updated_at,
         u.name AS staff_name, d.name AS department_name,
         t.seq, t.scheduled_date::text AS scheduled_date, t.description AS issue,
         (SELECT k.end_time FROM tasks k WHERE k.ticket_id = t.id ORDER BY k.id DESC LIMIT 1) AS completed_at`;
const FROM_ROW = `
  FROM maintenance_inspections m
  JOIN task_tickets t ON t.id = m.ticket_id
  JOIN users u ON u.id = m.staff_id
  LEFT JOIN departments d ON d.id = m.department_id`;

function rowToDto(r: Record<string, unknown>, withSignatures = false): InspectionDto {
  const dto: InspectionDto = {
    id: Number(r.id),
    status: r.status === "submitted" ? "submitted" : "draft",
    form: normalizeForm(r.form),
    notOkCount: Number(r.not_ok_count),
    hasCustomerSignature: Boolean(r.has_customer_signature),
    hasTechnicianSignature: Boolean(r.has_technician_signature),
    submittedAt: r.submitted_at == null ? null : iso(r.submitted_at),
    updatedAt: iso(r.updated_at),
    staffId: Number(r.staff_id),
    staffName: String(r.staff_name),
    departmentId: r.department_id == null ? null : Number(r.department_id),
    departmentName: r.department_name == null ? null : String(r.department_name),
    task: {
      ticketId: Number(r.ticket_id),
      taskId: r.task_id == null ? null : Number(r.task_id),
      seq: Number(r.seq),
      scheduledDate: String(r.scheduled_date),
      issue: String(r.issue),
      completedAt: r.completed_at == null ? null : iso(r.completed_at),
    },
  };
  if (withSignatures) {
    dto.customerSignature = (r.customer_signature as string | null) ?? null;
    dto.technicianSignature = (r.technician_signature as string | null) ?? null;
  }
  return dto;
}

export interface OpenInspection {
  task: InspectionTaskInfo;
  /** The stored draft or the submitted report; null before anything was saved. */
  inspection: InspectionDto | null;
  /** What a new form starts with (always sent; ignored once a draft exists). */
  prefill: InspectionForm;
}

/** Opens the form of one of the member's completed tasks. */
export async function openInspection(staff: { userId: number }, ticketId: number): Promise<OpenInspection> {
  const ticket = await loadOwnTicket(pool, staff.userId, ticketId);
  requireCompleted(ticket);
  const [row, name, today] = await Promise.all([
    pool.query(
      `${SELECT_ROW}, m.customer_signature, m.technician_signature ${FROM_ROW} WHERE m.ticket_id = $1`,
      [ticketId],
    ),
    staffNameOf(pool, staff.userId),
    kuwaitToday(pool),
  ]);
  return {
    task: taskInfo(ticket),
    inspection: row.rows[0] ? rowToDto(row.rows[0], true) : null,
    prefill: prefillFor(ticket, name, today),
  };
}

export interface InspectionInput {
  form: unknown;
  customerSignature?: unknown;
  technicianSignature?: unknown;
}

/** Autosave: stores the answers as a draft. Never submits; refuses a submitted report. */
export async function saveDraft(staff: { userId: number }, ticketId: number, input: InspectionInput) {
  const form = normalizeForm(input.form);
  const customer = readSignature(input.customerSignature, "customer");
  const technician = readSignature(input.technicianSignature, "technician");
  return withTransaction(async (c) => {
    const ticket = await loadOwnTicket(c, staff.userId, ticketId, true);
    requireCompleted(ticket);
    const existing = await c.query(
      `SELECT id, status FROM maintenance_inspections WHERE ticket_id = $1 FOR UPDATE`,
      [ticketId],
    );
    if (existing.rows[0]?.status === "submitted") {
      throw new TicketError(409, "already_submitted", "This report was already submitted.", {
        inspectionId: Number(existing.rows[0].id),
      });
    }
    const res = await c.query(
      `INSERT INTO maintenance_inspections
         (ticket_id, task_id, staff_id, department_id, status, form, contract_no, client, location,
          not_ok_count, customer_signature, technician_signature)
       VALUES ($1, $2, $3, $4, 'draft', $5::jsonb, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (ticket_id) DO UPDATE SET
         form = EXCLUDED.form, contract_no = EXCLUDED.contract_no, client = EXCLUDED.client,
         location = EXCLUDED.location, not_ok_count = EXCLUDED.not_ok_count,
         customer_signature = CASE WHEN $12 THEN EXCLUDED.customer_signature ELSE maintenance_inspections.customer_signature END,
         technician_signature = CASE WHEN $13 THEN EXCLUDED.technician_signature ELSE maintenance_inspections.technician_signature END,
         task_id = COALESCE(maintenance_inspections.task_id, EXCLUDED.task_id),
         updated_at = now()
       RETURNING id, updated_at`,
      [
        ticketId,
        ticket.taskId,
        staff.userId,
        ticket.departmentId,
        JSON.stringify(form),
        form.contractNo.trim(),
        form.client.trim(),
        form.location.trim(),
        countNotOk(form),
        customer ?? null,
        technician ?? null,
        customer !== undefined,
        technician !== undefined,
      ],
    );
    return { id: Number(res.rows[0].id), savedAt: iso(res.rows[0].updated_at) };
  });
}

export interface SubmitFailure {
  errors: FieldError[];
}

/**
 * Submits the form. Everything is validated against the data as it will be
 * stored (the signature included); on any problem nothing changes and the
 * list of problems is returned (422). A second submit - double tap, retry,
 * another tablet - finds the first one and is told so (409).
 */
export async function submitInspection(staff: { userId: number }, ticketId: number, input: InspectionInput) {
  const form = normalizeForm(input.form);
  const customer = readSignature(input.customerSignature, "customer");
  const technician = readSignature(input.technicianSignature, "technician");
  return withTransaction(async (c) => {
    const ticket = await loadOwnTicket(c, staff.userId, ticketId, true);
    requireCompleted(ticket);
    const existing = await c.query(
      `SELECT id, status, customer_signature FROM maintenance_inspections WHERE ticket_id = $1 FOR UPDATE`,
      [ticketId],
    );
    const row = existing.rows[0];
    if (row?.status === "submitted") {
      throw new TicketError(409, "already_submitted", "This report was already submitted.", {
        inspectionId: Number(row.id),
      });
    }
    const customerFinal = customer === undefined ? ((row?.customer_signature as string | null) ?? null) : customer;
    const errors = validateForSubmit(form, customerFinal !== null);
    if (errors.length > 0) {
      throw new TicketError(422, "invalid_form", "The form is incomplete.", { errors });
    }
    const res = await c.query(
      `INSERT INTO maintenance_inspections
         (ticket_id, task_id, staff_id, department_id, status, form, contract_no, client, location,
          not_ok_count, customer_signature, technician_signature, submitted_at)
       VALUES ($1, $2, $3, $4, 'submitted', $5::jsonb, $6, $7, $8, $9, $10, $11, now())
       ON CONFLICT (ticket_id) DO UPDATE SET
         status = 'submitted', form = EXCLUDED.form, contract_no = EXCLUDED.contract_no,
         client = EXCLUDED.client, location = EXCLUDED.location, not_ok_count = EXCLUDED.not_ok_count,
         customer_signature = EXCLUDED.customer_signature,
         technician_signature = CASE WHEN $12 THEN EXCLUDED.technician_signature ELSE maintenance_inspections.technician_signature END,
         task_id = COALESCE(maintenance_inspections.task_id, EXCLUDED.task_id),
         submitted_at = now(), updated_at = now()
       RETURNING id, submitted_at`,
      [
        ticketId,
        ticket.taskId,
        staff.userId,
        ticket.departmentId,
        JSON.stringify(form),
        form.contractNo.trim(),
        form.client.trim(),
        form.location.trim(),
        countNotOk(form),
        customerFinal,
        technician ?? null,
        technician !== undefined,
      ],
    );
    return { id: Number(res.rows[0].id), submittedAt: iso(res.rows[0].submitted_at) };
  });
}

/** Staff: the member's own submitted/draft state per task, for the task list icons. */
export async function inspectionStates(staff: { userId: number }): Promise<Array<{ ticketId: number; id: number; status: "draft" | "submitted" }>> {
  const res = await pool.query(
    `SELECT id, ticket_id, status FROM maintenance_inspections
     WHERE staff_id = $1 ORDER BY id DESC LIMIT 300`,
    [staff.userId],
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    ticketId: Number(r.ticket_id),
    status: r.status === "submitted" ? "submitted" : "draft",
  }));
}

/* ------------------------------------------------------------------ */
/* Admin / Superadmin: list and read submitted reports                 */
/* ------------------------------------------------------------------ */

/** Submitted reports in the caller's scope, newest first, optionally of one member. */
export async function listSubmitted(
  scope: DepartmentScope,
  filter: { staffId?: number | null; ticketId?: number | null; taskId?: number | null } = {},
): Promise<InspectionSummaryDto[]> {
  const params: unknown[] = [];
  const where = [`m.status = 'submitted'`];
  if (!scope.all) {
    params.push(scope.departmentId);
    where.push(`m.department_id = $${params.length}`);
  }
  if (filter.staffId) {
    params.push(filter.staffId);
    where.push(`m.staff_id = $${params.length}`);
  }
  // One task's reports: the ticket the task executes, or the work session
  // itself (maintenance_inspections.task_id). Never anything else.
  if (filter.ticketId || filter.taskId) {
    const either: string[] = [];
    if (filter.ticketId) {
      params.push(filter.ticketId);
      either.push(`m.ticket_id = $${params.length}`);
    }
    if (filter.taskId) {
      params.push(filter.taskId);
      either.push(`m.task_id = $${params.length}`);
    }
    where.push(`(${either.join(" OR ")})`);
  }
  const res = await pool.query(
    `SELECT m.id, m.ticket_id, m.task_id, m.staff_id, m.department_id, m.contract_no, m.client, m.location,
            m.not_ok_count, m.submitted_at, u.name AS staff_name, d.name AS department_name,
            t.seq, t.scheduled_date::text AS scheduled_date
     ${FROM_ROW}
     WHERE ${where.join(" AND ")}
     ORDER BY m.submitted_at DESC, m.id DESC LIMIT 500`,
    params,
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    ticketId: Number(r.ticket_id),
    taskId: r.task_id == null ? null : Number(r.task_id),
    taskSeq: Number(r.seq),
    taskDate: String(r.scheduled_date),
    staffId: Number(r.staff_id),
    staffName: String(r.staff_name),
    departmentId: r.department_id == null ? null : Number(r.department_id),
    departmentName: r.department_name == null ? null : String(r.department_name),
    contractNo: String(r.contract_no ?? ""),
    client: String(r.client ?? ""),
    location: String(r.location ?? ""),
    notOkCount: Number(r.not_ok_count),
    reportStatus: "submitted" as const,
    submittedAt: iso(r.submitted_at),
  }));
}

/**
 * One submitted report with its signatures. A draft is invisible to
 * management; a report outside the caller's department is a 403, a missing
 * one a 404 - the same answers the task reports give.
 */
export async function readSubmitted(admin: AdminPayload, id: number): Promise<InspectionDto> {
  const res = await pool.query(
    `${SELECT_ROW}, m.customer_signature, m.technician_signature ${FROM_ROW}
     WHERE m.id = $1 AND m.status = 'submitted'`,
    [id],
  );
  const row = res.rows[0];
  if (!row) throw new TicketError(404, "inspection_not_found", "Report not found.");
  const dept = row.department_id == null ? null : Number(row.department_id);
  if (!canAccessDepartment(admin, dept)) {
    throw new TicketError(403, "forbidden", "You can only access your own department.");
  }
  return rowToDto(row, true);
}

/** The member's own submitted report (read-only view in the staff app). */
export async function readOwnSubmitted(staff: { userId: number }, ticketId: number): Promise<InspectionDto | null> {
  const res = await pool.query(
    `${SELECT_ROW}, m.customer_signature, m.technician_signature ${FROM_ROW}
     WHERE m.ticket_id = $1 AND m.staff_id = $2 AND m.status = 'submitted'`,
    [ticketId, staff.userId],
  );
  return res.rows[0] ? rowToDto(res.rows[0], true) : null;
}
