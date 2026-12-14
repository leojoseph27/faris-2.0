import { cached, invalidate } from "@/lib/apiCache";
import { API_BASE, ApiError } from "./api";

/**
 * Daily task tickets for the Admin app: the shapes of the staff backend's
 * ticket and check-in APIs, the calls, and the Kuwait clock.
 *
 * Every date and time shown comes from the server or is formatted for
 * Asia/Kuwait with Intl. Nothing is derived from the browser's own time
 * zone, and no offset is computed by hand.
 */

export type TicketStatus =
  | "scheduled"
  | "in_progress"
  | "completed"
  | "delayed"
  | "overdue"
  | "cancelled";

export const TICKET_STATUSES: TicketStatus[] = [
  "scheduled",
  "in_progress",
  "delayed",
  "overdue",
  "completed",
  "cancelled",
];

export const STATUS_LABEL: Record<TicketStatus, string> = {
  scheduled: "Scheduled",
  in_progress: "In Progress",
  delayed: "Delayed",
  overdue: "Overdue",
  completed: "Completed",
  cancelled: "Cancelled",
};

/** Dictionary key (admin-translations.json) of each status, for the UI. */
export const STATUS_KEY: Record<TicketStatus, string> = {
  scheduled: "statuses.scheduledStatus",
  in_progress: "statuses.inProgressStatus",
  delayed: "statuses.delayedStatus",
  overdue: "statuses.overdueStatus",
  completed: "statuses.completedStatus",
  cancelled: "statuses.cancelledStatus",
};

export interface TicketTask {
  id: number;
  taskNumber: string | null;
  startTime: string;
  endTime: string | null;
  /** A Superadmin, not the staff member, ended this task. */
  endedByAdmin: boolean;
}

export interface Ticket {
  id: number;
  staffId: number;
  staffName: string;
  departmentId: number;
  effectiveDepartmentId: number | null;
  /** The task's number in its member's day. */
  seq: number;
  /** The Issue (the same text as `issue`; kept under its stored name). */
  description: string;
  issue: string;
  /** null: the task was assigned before these details existed. */
  area: string | null;
  street: string | null;
  building: string | null;
  floor: string | null;
  apartment: string | null;
  callerName: string | null;
  callerPhone: string | null;
  /** Kuwait calendar day, YYYY-MM-DD. */
  scheduledDate: string;
  scheduledStart: string;
  scheduledEnd: string;
  originalScheduledStart: string;
  originalScheduledEnd: string;
  status: TicketStatus;
  revision: number;
  cancellationReason: string | null;
  createdAt: string;
  updatedAt: string;
  task: TicketTask | null;
}

/** The task a new or moved schedule would overlap, as the server names it. */
export interface TicketConflict {
  id: number;
  seq: number;
  description: string;
  status: TicketStatus;
  scheduledStart: string;
  scheduledEnd: string;
}

export interface TicketEvent {
  id: number;
  eventType: string;
  actorId: number | null;
  actorName: string | null;
  actorRole: string | null;
  previous: Record<string, unknown>;
  next: Record<string, unknown>;
  createdAt: string;
}

export interface TicketSummary {
  kuwaitDate: string;
  scheduled: number;
  inProgress: number;
  delayed: number;
  overdue: number;
  /** delayed + overdue */
  needsAttention: number;
}

/** One member's day: the timeline behind the assignment dialog. */
export interface StaffSchedule {
  date: string;
  staff: { id: number; name: string; departmentId: number | null };
  tickets: Ticket[];
  /** The number the next ticket of this member and day would receive. */
  nextSeq: number;
}

export type CheckinStatus = "checked_in" | "signed_out" | "not_checked_in";

export const CHECKIN_LABEL: Record<CheckinStatus, string> = {
  checked_in: "Checked in",
  signed_out: "Signed out",
  not_checked_in: "Not checked in",
};

/** Dictionary key (admin-translations.json) of each check-in status. */
export const CHECKIN_KEY: Record<CheckinStatus, string> = {
  checked_in: "statuses.checkedIn",
  signed_out: "statuses.signedOut",
  not_checked_in: "statuses.notCheckedIn",
};

/** One check-in of a member, with the facts of THAT check-in only. */
export interface CheckinRecord {
  id: number;
  /** This check-in's own PIN+face verification (the source of its ID capture). */
  verificationId: number | null;
  /** True only when that verification is the member's own check-in verification and saved an image. */
  hasCapture: boolean;
  checkedInAt: string;
  signedOutAt: string | null;
  signoutReason: string | null;
  expiresAt: string;
  location: { lat: number; lng: number } | null;
}

export interface StaffCheckin {
  userId: number;
  name: string;
  departmentId: number | null;
  departmentName: string | null;
  status: CheckinStatus;
  checkin: {
    id: number;
    /** PIN+face verification authorizing this check-in (evidence photo). */
    verificationId?: number | null;
    checkedInAt: string;
    signedOutAt: string | null;
    signoutReason: string | null;
    expiresAt: string;
    location: { lat: number; lng: number } | null;
  } | null;
  /** Every check-in of the member that overlaps the day, newest first. */
  checkins?: CheckinRecord[];
  /** The member's tickets of the day. */
  tasks: { total: number; completed: number; inProgress: number; open: number; seqs: number[] };
}

export interface TicketInput {
  staffId: number;
  /** Kuwait calendar day, YYYY-MM-DD. */
  date: string;
  /** Kuwait wall-clock time, HH:MM (24 h). */
  startTime: string;
  /** Either the duration or the end time; both must agree when both are sent. */
  durationMinutes?: number;
  endTime?: string;
  issue: string;
  area: string;
  street: string;
  building: string;
  floor: string;
  apartment: string;
  callerName: string;
  callerPhone: string;
  /** The same id always yields the same ticket, so a retried request never assigns twice. */
  requestId?: string;
}

export type TicketChange = Partial<Omit<TicketInput, "requestId">>;

/** Digits, spaces and + - ( ) only, 5 to 15 digits (the server applies the same rule). */
export function isValidPhone(value: string): boolean {
  if (!/^\+?[0-9][0-9\s\-()]*$/.test(value)) return false;
  const digits = value.replace(/\D/g, "").length;
  return digits >= 5 && digits <= 15;
}

/** A refusal that keeps what the ticket API said besides the message. */
export class TicketApiError extends ApiError {
  code: string | null;
  conflict: TicketConflict | null;
  constructor(status: number, message: string, code: string | null, conflict: TicketConflict | null) {
    super(status, message);
    this.name = "TicketApiError";
    this.code = code;
    this.conflict = conflict;
  }
}

function isConflict(value: unknown): value is TicketConflict {
  if (!value || typeof value !== "object") return false;
  const c = value as Record<string, unknown>;
  return typeof c.id === "number" && typeof c.seq === "number";
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  // Writes clear the read cache first (see lib/apiCache).
  if (init.method && init.method.toUpperCase() !== "GET") invalidate("");
  const res = await fetch(`${API_BASE}${path}`, {
    cache: "no-store",
    ...init,
    headers: {
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const body = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
    throw new TicketApiError(
      res.status,
      typeof body.error === "string" ? body.error : `The server responded ${res.status}.`,
      typeof body.code === "string" ? body.code : null,
      isConflict(body.conflict) ? body.conflict : null,
    );
  }
  return data as T;
}

const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
const BASE = "/api/admin/tickets";

/** The query string of the parameters that carry a value; "" when none does. */
function query(params: object): string {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value != null && value !== "") q.set(key, String(value));
  }
  const text = q.toString();
  return text ? `?${text}` : "";
}

export interface TicketListQuery {
  date?: string;
  staffId?: number | null;
  /** One status, or "open" for everything that still needs the member. */
  status?: string;
  /** Task number, issue, building, apartment or caller name. */
  search?: string;
  departmentId?: number | null;
}

/** Tickets of one Kuwait day for the caller's scope, in schedule order. */
export const ticketsKey = (q: TicketListQuery) => `GET ${BASE}${query(q)}`;
export const fetchTickets = (q: TicketListQuery) =>
  cached(ticketsKey(q), () => call<{ tickets: Ticket[]; kuwaitDate: string }>(`${BASE}${query(q)}`));

/** Counts of one Kuwait day (the server's today when no date is sent). */
export const summaryKey = (date?: string | null, departmentId?: number | null) =>
  `GET ${BASE}/summary${query({ date, departmentId })}`;
export const fetchTicketSummary = (date?: string | null, departmentId?: number | null, maxAgeMs = 0) =>
  cached(summaryKey(date, departmentId), () => call<TicketSummary>(`${BASE}/summary${query({ date, departmentId })}`), maxAgeMs);

export const fetchStaffSchedule = (staffId: number, date: string) =>
  call<StaffSchedule>(`${BASE}/schedule${query({ staffId, date })}`);

export const fetchTicket = (id: number) => call<{ ticket: Ticket; history: TicketEvent[] }>(`${BASE}/${id}`);

export const createTicket = (input: TicketInput) =>
  call<{ ticket: Ticket; created: boolean }>(BASE, post(input));

export const updateTicket = (id: number, change: TicketChange & { expectedRevision: number }) =>
  call<{ ticket: Ticket }>(`${BASE}/${id}`, { ...post(change), method: "PATCH" });

export const cancelTicket = (id: number, reason?: string) =>
  call<{ ticket: Ticket }>(`${BASE}/${id}/cancel`, post(reason ? { reason } : {}));

/** Every active staff member of the scope with their check-in state for one Kuwait day. */
export const checkinsKey = (date: string, departmentId?: number | null) =>
  `GET /api/admin/checkins${query({ date, departmentId })}`;
export const fetchCheckins = (date: string, departmentId?: number | null) =>
  cached(checkinsKey(date, departmentId), () =>
    call<{ date: string; staff: StaffCheckin[] }>(`/api/admin/checkins${query({ date, departmentId })}`),
  );

/** Today's calendar day in Kuwait from the browser clock — a first guess only; the server's answer wins. */
export function kuwaitTodayGuess(): string {
  return dayOf.format(new Date());
}

/** Coordinates as a street address, through the staff app's cached geocoder. */
export const fetchAddress = (lat: number, lng: number) =>
  call<{ address: string | null }>(`/api/geocode${query({ lat, lng })}`);

/* ------------------------------------------------------------------ */
/* The Kuwait clock                                                     */
/* ------------------------------------------------------------------ */

const KUWAIT = "Asia/Kuwait";
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Display locale for human-readable dates/times (switched with the app language). */
let displayLocale = "en-GB";
export function setDisplayLocale(locale: string): void {
  displayLocale = locale;
  // The 12-hour clock face stays "en-US" style in English; other locales
  // format in their own way (ar-KW gives Arabic digits and ص/م).
  const clockLocale = locale.startsWith("en") ? "en-US" : locale;
  clock = new Intl.DateTimeFormat(clockLocale, {
    timeZone: KUWAIT,
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
  shortDay = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  longDay = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  monthTitle = new Intl.DateTimeFormat(locale, { timeZone: "UTC", month: "long", year: "numeric" });
  wallClock = new Intl.DateTimeFormat(clockLocale, { timeZone: "UTC", hour: "2-digit", minute: "2-digit", hour12: true });
}

let clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: KUWAIT,
  hour: "2-digit",
  minute: "2-digit",
  hour12: true,
});
const dayOf = new Intl.DateTimeFormat("en-CA", {
  timeZone: KUWAIT,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** "09:00 AM" — the wall-clock time in Kuwait. */
export function kuwaitClock(iso: string): string {
  return clock.format(new Date(iso));
}

/** The Kuwait calendar day of an instant, YYYY-MM-DD. */
export function kuwaitDay(iso: string): string {
  return dayOf.format(new Date(iso));
}

function isValidDay(date: string): boolean {
  if (!DAY.test(date)) return false;
  const [y, m, d] = date.split("-").map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

/**
 * A calendar day read as a UTC date, so a YYYY-MM-DD value is never moved by
 * a time zone: the server already decided which Kuwait day it is.
 */
function dayToDate(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

let shortDay = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
});
let longDay = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});
let monthTitle = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" });

/** "Thu, 3 Dec 2026" for a YYYY-MM-DD day. */
export function dayLabel(date: string): string {
  return isValidDay(date) ? shortDay.format(dayToDate(date)) : date;
}

/** "Thursday, 3 December 2026" for a YYYY-MM-DD day. */
export function dayLabelLong(date: string): string {
  return isValidDay(date) ? longDay.format(dayToDate(date)) : date;
}

export function monthLabel(year: number, monthIndex: number): string {
  return monthTitle.format(new Date(Date.UTC(year, monthIndex, 1)));
}

/** The day `days` before or after a YYYY-MM-DD day. */
export function dayOffset(date: string, days: number): string {
  const d = dayToDate(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The days of one month as YYYY-MM-DD, Monday first, with the blanks before and after. */
export function monthGrid(year: number, monthIndex: number): (string | null)[] {
  const first = new Date(Date.UTC(year, monthIndex, 1));
  // 0 = Sunday → Monday-first offset
  const lead = (first.getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let day = 1; day <= length; day++) cells.push(new Date(Date.UTC(year, monthIndex, day)).toISOString().slice(0, 10));
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

/** Whole minutes from one instant to a later one. */
export function minutesBetween(startIso: string, endIso: string): number {
  return Math.round((new Date(endIso).getTime() - new Date(startIso).getTime()) / 60000);
}

/** "1h 30m", "45m", "—" for nothing. */
export function durationLabel(minutes: number | null | undefined): string {
  if (minutes == null || minutes <= 0) return "—";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  // Display only: Arabic uses س (hours) / د (minutes) with Latin digits.
  if (displayLocale.startsWith("ar")) return h ? `${h} س ${String(m).padStart(2, "0")} د` : `${m} د`;
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

/**
 * How long a task actually ran: "45m", "1h 30m", "<1m" for one that was
 * over in under a minute, "—" when it has not ended.
 */
export function elapsedLabel(minutes: number | null | undefined): string {
  if (minutes == null) return "—";
  return minutes > 0 ? durationLabel(minutes) : displayLocale.startsWith("ar") ? "<1 د" : "<1m";
}

/** "09:00 AM – 11:00 AM" for two instants. */
export function rangeLabel(startIso: string, endIso: string): string {
  return `${kuwaitClock(startIso)} – ${kuwaitClock(endIso)}`;
}

export const ordinal = (n: number): string => {
  // Arabic phrases the number as "رقم {n}" in the dictionary itself.
  if (displayLocale.startsWith("ar")) return String(n);
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]);
};

/** The wall-clock time of an instant in Kuwait as "HH:MM" (24 h; midnight is "00:00"). */
export function kuwaitHm(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: KUWAIT,
    hour: "2-digit",
    minute: "2-digit",
    // Not hour12: false — with it some engines print midnight as "24:00".
    hourCycle: "h23",
  }).format(new Date(iso));
}

let wallClock = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", hour12: true });

/** A wall-clock "HH:MM" as "09:00 AM" — the same clock face as kuwaitClock, for a time that is not an instant. */
export function clockLabel(hm: string): string {
  const date = hmToDate(hm);
  return Number.isNaN(date.getTime()) ? hm : wallClock.format(date);
}

function hmToDate(hm: string): Date {
  const [h, m] = hm.split(":").map(Number);
  // Read as UTC and printed as UTC: the wall-clock time is only formatted, never moved.
  return new Date(Date.UTC(2000, 0, 1, h, m));
}

/** "HH:MM" → minutes after midnight. */
export function hmToMinutes(hm: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(hm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : Number.NaN;
}

/** Minutes after midnight → "HH:MM". */
export function minutesToHm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** Whether a ticket can still be changed: only one that has not started. */
export function isEditable(ticket: Ticket): boolean {
  return ticket.status === "scheduled" || ticket.status === "delayed" || ticket.status === "overdue";
}

/** Whether a ticket can be cancelled: one that has not started. */
export function isCancellable(ticket: Ticket): boolean {
  return isEditable(ticket);
}
