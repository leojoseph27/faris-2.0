import type { Report, AiSection } from "./data";

/**
 * Live data layer for the admin dashboard.
 * Fetches everything the staff app collected from the BLK Users backend
 * and maps it onto the admin `Report` shape. Replace API_BASE when the
 * backend moves behind a real domain.
 *
 * Daily Tasks (tickets, check-ins, schedules) live in ./tickets — a
 * separate module because it extends ApiError from THIS file (a re-export
 * here would be circular and crash the module graph).
 */

import { cached, invalidate } from "@/lib/apiCache";
import { normalizeForm } from "@/lib/inspectionForm";
import type { InspectionReportData } from "@/components/InspectionReport";
export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "/backend";

/** A backend refusal, carrying the server's own explanation when it sent one. */
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/**
 * Calls a management API and returns its JSON body. Non-2xx answers become
 * an ApiError whose message is the backend's reason — e.g. "Department
 * already exists." or "Your department is no longer active…" — so the UI
 * can show why something was refused instead of a bare status code.
 */
export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  // A write makes every remembered read possibly stale: forget them all,
  // including reads still in flight, before sending it.
  if (init.method && init.method.toUpperCase() !== "GET") invalidate("");
  const res = await fetch(`${API_BASE}${path}`, {
    cache: "no-store",
    ...init,
    headers: { Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
  });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const message =
      data && typeof data === "object" && "error" in data && typeof (data as { error?: unknown }).error === "string"
        ? (data as { error: string }).error
        : `The server responded ${res.status}.`;
    throw new ApiError(res.status, message);
  }
  return data as T;
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  body: JSON.stringify(body),
});

function absolute(path: string | null): string | null {
  if (!path) return null;
  return path.startsWith("http") ? path : `${API_BASE}${path}`;
}

interface AdminApiSection {
  id: string;
  titleEn: string;
  titleAr: string;
  bodyEn?: string;
  bodyAr?: string;
  bulletsEn?: string[];
  bulletsAr?: string[];
}

interface AdminApiTask {
  id: string;
  staffId: number;
  staffName: string;
  staffPhoto: string | null;
  departmentId?: number | null;
  departmentName?: string | null;
  startedAt: string;
  endedAt: string | null;
  durationSec: number;
  status: "active" | "completed";
  /** The Superadmin ended this task from the dashboard (it has no end location). */
  endedByAdmin?: boolean;
  /** Assignment-only row (ticket never started — no work session exists). */
  isAssignment?: boolean;
  /** A consolidated AI report exists for this task. */
  hasReport?: boolean;
  /** The linked assignment ticket (task_tickets row), when one exists. */
  ticketId?: number | null;
  ticketSeq?: number | null;
  description?: string | null;
  scheduledStart?: string | null;
  scheduledEnd?: string | null;
  /** Stored ticket status: scheduled | in_progress | completed | delayed | overdue | cancelled. */
  ticketStatus?: string | null;
  taskNumber: string | null;
  lastHeartbeatAt: string | null;
  isOffline: boolean;
  offlineForSecs: number;
  connectivityEvents: Array<{
    event: "went_offline" | "came_online";
    offlineSince: string | null;
    durationSecs: number;
    detectedAt: string;
  }>;
  startLocation: { lat: number; lng: number; time: string };
  endLocation: { lat: number; lng: number; time: string } | null;
  media: Array<{
    id: string;
    kind: "photo" | "video" | "document";
    url: string;
    downloadUrl?: string;
    optimizedUrl?: string | null;
    fileName?: string;
    mime?: string;
    duration?: number | null;
  }>;
  audio: Array<{
    id: string;
    name: string;
    durationSec: number;
    url: string;
    originalTranscript: string;
    transcriptEn: string;
    transcriptAr: string;
    audioLogId?: number;
    processing?: {
      audioLogId: number;
      status: string;
      stage?: string | null;
      detectedLanguage?: string | null;
      sttProvider?: string | null;
      languageConfidence?: number | null;
      multiLanguage?: boolean | null;
      reportEn?: Array<Record<string, unknown>> | null;
      reportAr?: Array<Record<string, unknown>> | null;
      mock?: boolean;
      error?: string | null;
      updatedAt?: string;
    } | null;
  }>;
  aiSections: AdminApiSection[];
}

function mapSection(s: AdminApiSection): AiSection {
  const id = s.id || "notes";
  let icon: AiSection["icon"] = "notes";
  if (id.includes("summar")) icon = "summary";
  else if (id.includes("work") || id.includes("perform")) icon = "work";
  else if (id.includes("observ")) icon = "observations";
  else if (id.includes("issue") || id.includes("concern") || id.includes("warn")) icon = "warning";
  else if (id.includes("action") || id.includes("recommend")) icon = "action";
  return { ...s, icon };
}

function mapTask(t: AdminApiTask): Report {
  return {
    id: t.id,
    staffId: t.staffId,
    staffName: t.staffName,
    staffPhoto: absolute(t.staffPhoto) ?? "",
    departmentId: t.departmentId ?? null,
    departmentName: t.departmentName ?? null,
    startedAt: t.startedAt,
    endedAt: t.endedAt,
    durationSec: t.durationSec,
    status: t.status === "active" ? "active" : "completed",
    endedByAdmin: Boolean(t.endedByAdmin),
    // Assignment/report metadata (tickets and report availability).
    isAssignment: Boolean(t.isAssignment),
    hasReport: Boolean(t.hasReport),
    ticketId: t.ticketId ?? null,
    ticketSeq: t.ticketSeq ?? null,
    description: t.description ?? null,
    scheduledStart: t.scheduledStart ?? null,
    scheduledEnd: t.scheduledEnd ?? null,
    ticketStatus: t.ticketStatus ?? null,
    // Heartbeat connectivity (live OFFLINE badge/banner) + task number.
    lastHeartbeatAt: t.lastHeartbeatAt ?? null,
    isOffline: Boolean(t.isOffline),
    offlineForSecs: t.offlineForSecs ?? 0,
    connectivityEvents: t.connectivityEvents ?? [],
    taskNumber: t.taskNumber ?? null,
    startLocation: t.startLocation,
    // A running task has no end point yet and is shown at its start; a
    // task that ended without one (stopped by the Superadmin) has none.
    endLocation: t.endLocation
      ? { lat: t.endLocation.lat, lng: t.endLocation.lng, time: t.endLocation.time }
      : t.status === "active"
        ? { ...t.startLocation }
        : null,
    media: t.media.map((m) => ({
      id: m.id,
      kind: m.kind,
      url: absolute(m.url) ?? m.url,
      downloadUrl: absolute(m.downloadUrl ?? null) ?? undefined,
      optimizedUrl: absolute(m.optimizedUrl ?? null),
      fileName: m.fileName,
      mime: m.mime,
      duration: m.duration ?? undefined,
    })),
    audio: t.audio.map((a, i) => ({
      id: a.id,
      kind: "audio" as const,
      name: `Audio ${i + 1}`,
      durationSec: a.durationSec,
      url: absolute(a.url) ?? a.url,
      originalTranscript: a.originalTranscript,
      transcriptEn: a.transcriptEn,
      transcriptAr: a.transcriptAr,
      audioLogId: a.audioLogId,
      processing: a.processing ?? null,
    })),
    aiSections: (t.aiSections ?? []).map(mapSection),
  };
}

/**
 * Loads all collected reports from the backend.
 * Throws on failure so the UI can show an error/retry state.
 */
export async function startAudioProcessing(audioLogId: number): Promise<boolean> {
  const res = await fetch(`${API_BASE}/api/admin/audio-processing`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ audioLogId }),
  });
  return res.ok;
}

/**
 * Loads all collected reports from the backend.
 *
 * Department isolation is decided by the backend: a Department Admin always
 * receives their own department no matter what is passed here. Only the
 * Superadmin may narrow the result by passing `departmentId`; omitting it
 * returns every department.
 * Throws on failure so the UI can show an error/retry state.
 */
export const reportsKey = (departmentId?: number | null) =>
  `GET /api/admin/tasks${departmentId == null ? "" : `?departmentId=${encodeURIComponent(departmentId)}`}`;
export async function fetchReports(departmentId?: number | null): Promise<Report[]> {
  const query = departmentId == null ? "" : `?departmentId=${encodeURIComponent(departmentId)}`;
  return cached(reportsKey(departmentId), async () => {
    const data = await apiFetch<{ reports: AdminApiTask[] }>(`/api/admin/tasks${query}`);
    return data.reports.map(mapTask);
  });
}

/** A task as the server reports it right after being stopped. */
export interface StoppedTask {
  id: number;
  taskNumber: string | null;
  staffName: string;
  startedAt: string;
  endedAt: string;
  durationSec: number;
}

/**
 * Stops a staff member's running task (Superadmin only). The server ends
 * it now and keeps everything recorded under it. A task that has already
 * ended — by the staff member or a previous stop — is refused with 409
 * ("This task has already ended."), surfaced as an ApiError like every
 * other backend refusal.
 */
export const stopTask = (taskId: number) =>
  apiFetch<{ ok: true; task: StoppedTask }>(`/api/admin/tasks/${taskId}/stop`, json({}));

export interface StaffMember {
  id: number;
  name: string;
  hasFace: boolean;
  createdAt: string;
  /** Department the member currently belongs to (null: predates departments). */
  departmentId?: number | null;
  departmentName?: string | null;
  departmentStatus?: "active" | "archived" | null;
}

/**
 * Staff list for Staff Management (admin-guarded endpoint). A Department
 * Admin always gets their own department; the Superadmin may filter.
 */
export const staffKey = (departmentId?: number | null) =>
  `GET /api/admin/staff${departmentId == null ? "" : `?departmentId=${encodeURIComponent(departmentId)}`}`;
export async function fetchStaff(departmentId?: number | null): Promise<StaffMember[]> {
  const query = departmentId == null ? "" : `?departmentId=${encodeURIComponent(departmentId)}`;
  return cached(staffKey(departmentId), async () => {
    const data = await apiFetch<{ staff: StaffMember[] }>(`/api/admin/staff${query}`);
    return data.staff ?? [];
  });
}

/** Removes a staff member (admin-guarded endpoint). Their face is cleared; reports are kept. */
export async function resetStaffPin(
  id: number,
  pin: string,
): Promise<{ ok: true } | { ok: false; error: string; errorKey?: string }> {
  try {
    await apiFetch(`/api/admin/staff/reset-pin`, {
      method: "POST",
      body: JSON.stringify({ userId: id, pin }),
    });
    return { ok: true };
  } catch (e) {
    if (!(e instanceof ApiError))
      return { ok: false, error: "Could not reach the server. Try again.", errorKey: "reports.couldNotReachServerTryAgain" };
    const signedOut = e.status === 401 || (e.status === 403 && e.message === "Forbidden.");
    return signedOut
      ? { ok: false, error: "Only an authenticated Admin can reset staff PINs.", errorKey: "permissions.onlyAdminCanRemoveStaff" }
      : { ok: false, error: e.message };
  }
}

export async function removeStaff(
  id: number,
): Promise<{ ok: true } | { ok: false; error: string; errorKey?: string }> {
  try {
    await apiFetch(`/api/admin/staff?id=${id}`, { method: "DELETE" });
    return { ok: true };
  } catch (e) {
    // `errorKey` lets the UI show its own translation of the fixed messages.
    if (!(e instanceof ApiError))
      return { ok: false, error: "Could not reach the server. Try again.", errorKey: "reports.couldNotReachServerTryAgain" };
    const signedOut = e.status === 401 || (e.status === 403 && e.message === "Forbidden.");
    return signedOut
      ? { ok: false, error: "Only an authenticated Admin can remove staff.", errorKey: "permissions.onlyAdminCanRemoveStaff" }
      : { ok: false, error: e.message };
  }
}

/* ------------------------------------------------------------------ */
/* Departments, Admin accounts, statistics, audit log (Superadmin).     */
/* ------------------------------------------------------------------ */

export interface DepartmentAdmin {
  id: number;
  name: string;
  email: string;
  isActive: boolean;
}

export interface Department {
  id: number;
  name: string;
  description: string;
  status: "active" | "archived";
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  staffActive: number;
  adminsActive: number;
  tasksTotal: number;
  tasksActive: number;
  admins: DepartmentAdmin[];
}

export interface AdminAccount {
  id: number;
  name: string;
  email: string;
  departmentId: number | null;
  departmentName: string | null;
  departmentStatus: "active" | "archived" | null;
  isActive: boolean;
  mustChangePassword: boolean;
  createdAt: string;
}

export interface ArchivePreview {
  id: number;
  name: string;
  description: string;
  admins: DepartmentAdmin[];
  staff: { id: number; name: string }[];
  tasksTotal: number;
  tasksActive: number;
}

export interface ArchiveSummary {
  id: number;
  name: string;
  movedTo: { id: number; name: string } | null;
  movedAdmins: number;
  movedStaff: number;
  remainingAdmins: number;
  remainingStaff: number;
  tasksActive: number;
}

export interface AuditLogEntry {
  id: number;
  actorEmail: string;
  actorName?: string | null;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: number | null;
  targetLabel: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface StaffActivityRow {
  staffId: number;
  name: string;
  departmentId: number | null;
  departmentName: string | null;
  removed: boolean;
  tasksTotal: number;
  tasksCompleted: number;
  tasksActive: number;
  lastTaskAt: string | null;
  lastTaskNumber: string | null;
  totalDurationSec: number;
  onTask: boolean;
}

export interface DepartmentStatRow {
  id: number;
  name: string;
  status: "active" | "archived";
  staff: number;
  admins: number;
  tasksTotal: number;
  tasksCompleted: number;
  tasksActive: number;
  lastTaskAt: string | null;
}

/** Every figure is a server-side aggregate for the requested scope. */
export interface DashboardStats {
  scope: { all: boolean; departmentId: number | null; departmentName: string | null };
  staff: { total: number; active: number; removed: number; onTask: number };
  tasks: {
    total: number;
    completed: number;
    active: number;
    totalDurationSec: number;
    avgDurationSec: number;
    longestDurationSec: number;
  };
  media: { photos: number; videos: number; audio: number; transcribed: number };
  daily: { date: string; tasks: number; completed: number }[];
  activity: StaffActivityRow[];
  departments: DepartmentStatRow[];
}

const DEPTS = "/api/admin/departments";

export const departmentsKey = `GET ${DEPTS}`;
export const fetchDepartments = () =>
  cached(departmentsKey, () => apiFetch<{ departments: Department[] }>(DEPTS).then((d) => d.departments ?? []));

export const createDepartment = (input: { name: string; description: string }) =>
  apiFetch<{ department: Department }>(DEPTS, json(input)).then((d) => d.department);

export const updateDepartment = (
  id: number,
  input: { name: string; description: string },
) =>
  apiFetch<{ department: Department }>(`${DEPTS}/${id}`, {
    ...json(input),
    method: "PATCH",
  }).then((d) => d.department);

export const fetchArchivePreview = (id: number) =>
  apiFetch<{ preview: ArchivePreview }>(`${DEPTS}/${id}/preview`).then((d) => d.preview);

/** Archives the department. `phrase` must be exactly "I want to delete {name}". */
export const archiveDepartment = (
  id: number,
  phrase: string,
  moveMembersTo?: number | null,
) =>
  apiFetch<{ summary: ArchiveSummary }>(`${DEPTS}/${id}`, {
    method: "DELETE",
    body: JSON.stringify({ phrase, moveMembersTo: moveMembersTo ?? null }),
  }).then((d) => d.summary);

export const restoreDepartment = (id: number) =>
  apiFetch<{ department: Department }>(`${DEPTS}/${id}/restore`, { method: "POST" }).then(
    (d) => d.department,
  );

const ADMINS = "/api/admin/admins";

export const adminsKey = `GET ${ADMINS}`;
export const fetchAdmins = () =>
  cached(adminsKey, () => apiFetch<{ admins: AdminAccount[] }>(ADMINS).then((d) => d.admins ?? []));

/** The temporary password comes back once, in this response only. */
export const createAdmin = (input: {
  name: string;
  email: string;
  departmentId: number;
  password?: string;
}) =>
  apiFetch<{ admin: AdminAccount; temporaryPassword: string }>(ADMINS, json(input));

export const updateAdmin = (
  id: number,
  input: { departmentId?: number | null; isActive?: boolean },
) =>
  apiFetch<{ admin: AdminAccount }>(`${ADMINS}/${id}`, { ...json(input), method: "PATCH" }).then(
    (d) => d.admin,
  );

/** The temporary password comes back once, in this response only. */
export const resetAdminPassword = (id: number, password?: string) =>
  apiFetch<{ admin: AdminAccount; temporaryPassword: string }>(
    `${ADMINS}/${id}/reset-password`,
    json(password ? { password } : {}),
  );

/** Moves a staff member to another active department (same row, never a duplicate). */
export const reassignStaff = (userId: number, departmentId: number) =>
  apiFetch<{ staff: StaffMember }>("/api/admin/staff/department", {
    ...json({ userId, departmentId }),
    method: "PATCH",
  }).then((d) => d.staff);

/**
 * Dashboard statistics. Omit `departmentId` for the whole organisation
 * (Superadmin) or the caller's own department (Department Admin).
 * `tzOffset` (minutes) groups the per-day chart on the viewer's local days.
 */
export const fetchStats = (departmentId?: number | null) => {
  const tz = -new Date().getTimezoneOffset();
  const query = new URLSearchParams({ tzOffset: String(tz) });
  if (departmentId != null) query.set("departmentId", String(departmentId));
  // The cache key leaves out the time-zone offset, which never changes in a session.
  return cached(statsKey(departmentId), () =>
    apiFetch<{ stats: DashboardStats }>(`/api/admin/tasks/stats?${query}`).then((d) => d.stats),
  );
};
export const statsKey = (departmentId?: number | null) => `GET /api/admin/tasks/stats#${departmentId ?? "all"}`;

export const auditKey = (limit = 200) => `GET /api/admin/audit-logs?limit=${limit}`;
export const fetchAuditLogs = (limit = 200) =>
  cached(auditKey(limit), () =>
    apiFetch<{ logs: AuditLogEntry[]; actionLabels: Record<string, string>; departmentNames?: Record<string, string> }>(`/api/admin/audit-logs?limit=${limit}`),
  );

export interface Me {
  email: string;
  name: string;
  role: "admin" | "superadmin";
  mustChangePassword: boolean;
  departmentId: number | null;
  departmentName: string | null;
}

export const fetchMe = () => apiFetch<Me>("/api/admin/auth/me");

/* ------------------------------------------------------------------ */
/* Maintenance Inspection reports (submitted only; drafts never listed) */
/* ------------------------------------------------------------------ */

export interface InspectionSummary {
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
  reportStatus: "submitted";
  submittedAt: string;
}

/**
 * The submitted reports of ONE task (the Attachments "Inspection Reports"
 * tab). The server narrows them to the task's ticket / work session and to
 * the viewer's department - nothing here filters on the client. Never cached
 * across visits, so the tab count is always what is saved right now.
 */
export const taskInspectionsKey = (q: { staffId: number; ticketId?: number | null; taskId: number; departmentId?: number | null }) =>
  `GET /api/admin/inspections?staffId=${q.staffId}${q.ticketId ? `&ticketId=${q.ticketId}` : ""}&taskId=${q.taskId}${q.departmentId == null ? "" : `&departmentId=${q.departmentId}`}`;

export const fetchTaskInspections = (q: { staffId: number; ticketId?: number | null; taskId: number; departmentId?: number | null }): Promise<InspectionSummary[]> =>
  apiFetch<{ inspections: InspectionSummary[] }>(taskInspectionsKey(q).replace(/^GET /, "")).then((d) => d.inspections ?? []);

/** One full submitted report, signatures included. */
export async function fetchInspection(id: number): Promise<InspectionReportData> {
  const { inspection: i } = await apiFetch<{ inspection: InspectionApiReport }>(`/api/admin/inspections/${id}`);
  return {
    id: i.id,
    form: normalizeForm(i.form),
    notOkCount: i.notOkCount,
    submittedAt: i.submittedAt,
    customerSignature: i.customerSignature ?? null,
    technicianSignature: i.technicianSignature ?? null,
    staffName: i.staffName,
    departmentName: i.departmentName,
    task: { seq: i.task.seq, scheduledDate: i.task.scheduledDate, issue: i.task.issue },
    template: i.template ?? null,
    answers: i.answers ?? null,
    templateVersion: i.templateVersion?.version ?? null,
  };
}

interface InspectionApiReport {
  id: number;
  form: unknown;
  notOkCount: number;
  submittedAt: string | null;
  customerSignature?: string | null;
  technicianSignature?: string | null;
  staffName: string;
  departmentName: string | null;
  task: { seq: number; scheduledDate: string; issue: string };
  template?: import("@/lib/inspectionTemplate").TemplateDefinition | null;
  answers?: import("@/lib/inspectionTemplate").Answers | null;
  templateVersion?: { id: number | null; version: number | null } | null;
}
