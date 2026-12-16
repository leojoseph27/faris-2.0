import type { AdminT } from "./i18n";

/**
 * Superadmin Audit Log: one place that turns an audit record into words.
 *
 * Every action the system records (lib/auditLog.ts → AuditAction) has a
 * sentence and readable detail lines in English and Arabic. Raw metadata is
 * never shown: it is parsed defensively, only fields that have a label are
 * translated (booleans become sentences, department ids become names), and
 * anything credential-like - or anything without a label - is left out.
 * An action this build does not know still gets a sensible sentence.
 *
 * Pure functions: no React, no network. `t` is the admin dictionary lookup.
 */

export interface AuditEntryLike {
  action: string;
  actorEmail?: string | null;
  actorName?: string | null;
  targetType?: string | null;
  targetId?: number | null;
  targetLabel?: string | null;
  /** Normally an object; a JSON string, null or garbage is tolerated. */
  details?: unknown;
}

export interface AuditContext {
  /** Department id → name, resolved by the server from existing data. */
  departmentNames?: Record<string, string> | null;
  /** The server's English action labels (fallback for unknown actions). */
  serverLabels?: Record<string, string> | null;
  formatDateTime?: (iso: string) => string;
  formatDuration?: (seconds: number) => string;
}

export interface AuditMessage {
  /** Short action name: "Staff PIN reset". */
  title: string;
  /** What happened, who did it, to whom: "Leo reset the PIN of Ahmed." */
  summary: string;
  /** Secondary readable lines (never raw data). */
  details: string[];
  /** The actor as shown in the sentence. */
  actor: string;
  /** The affected record as shown in the sentence, when there is one. */
  target: string | null;
}

/** Action → dictionary key of its title. */
export const AUDIT_TITLE_KEY: Record<string, string> = {
  "department.create": "audit.actionDepartmentCreate",
  "department.update": "audit.actionDepartmentUpdate",
  "department.archive": "audit.actionDepartmentArchive",
  "department.restore": "audit.actionDepartmentRestore",
  "admin.create": "audit.actionAdminCreate",
  "admin.reassign": "audit.actionAdminReassign",
  "admin.activate": "audit.actionAdminActivate",
  "admin.deactivate": "audit.actionAdminDeactivate",
  "admin.reset_password": "audit.actionAdminResetPassword",
  "staff.reassign": "audit.actionStaffReassign",
  "task.stop": "audit.actionTaskStop",
  "staff.pin_reset": "audit.actionStaffPinReset",
};

/** Action → dictionary key stem of its sentence (`msg<Stem>` / `msg<Stem>NoTarget`). */
const MESSAGE_STEM: Record<string, string> = {
  "department.create": "DepartmentCreate",
  "department.update": "DepartmentUpdate",
  "department.archive": "DepartmentArchive",
  "department.restore": "DepartmentRestore",
  "admin.create": "AdminCreate",
  "admin.reassign": "AdminReassign",
  "admin.activate": "AdminActivate",
  "admin.deactivate": "AdminDeactivate",
  "admin.reset_password": "AdminResetPassword",
  "staff.reassign": "StaffReassign",
  "task.stop": "TaskStop",
  "staff.pin_reset": "StaffPinReset",
};

export const KNOWN_AUDIT_ACTIONS = Object.keys(MESSAGE_STEM);

/* ------------------------------ safe readers ------------------------------ */

type Bag = Record<string, unknown>;

/** Details as a plain object, whatever was stored. Never throws. */
export function parseDetails(raw: unknown): Bag {
  let v = raw;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return {};
    }
  }
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : {};
}

/** Keys that can carry a credential: never read, never shown. */
const SENSITIVE_KEY = /pass|hash|token|secret|cookie|authorization|otp|api.?key|signature|credential(?!generated)/i;
const PIN_VALUE_KEY = /^(new|old|current|temp|temporary)?_?pin(_?code|_?value)?$/i;
export const isSensitiveKey = (k: string) => SENSITIVE_KEY.test(k) || PIN_VALUE_KEY.test(k);

const text = (v: unknown): string | null => {
  if (typeof v === "string") {
    const s = v.trim();
    return s ? s : null;
  }
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
};
const count = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
const obj = (v: unknown): Bag | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : null);
const flag = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
const isoDate = (v: unknown): string | null => {
  const s = text(v);
  return s && !Number.isNaN(Date.parse(s)) ? s : null;
};

/** "staff.pin_reset" → "Staff pin reset" (only for actions this build has never heard of). */
export function humanizeAction(action: string): string {
  const words = action
    .replace(/[^A-Za-z0-9]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "—";
}

/* -------------------------------- formatter -------------------------------- */

export function formatAuditEntry(entry: AuditEntryLike, t: AdminT, ctx: AuditContext = {}): AuditMessage {
  const d = parseDetails(entry.details);
  const action = String(entry.action ?? "");

  const actor = text(entry.actorName) ?? text(entry.actorEmail) ?? t("audit.unknownActor");
  const target = text(entry.targetLabel) ?? (entry.targetId != null ? t("audit.targetIdLabel", { id: entry.targetId }) : null);

  const deptName = (v: unknown): string | null => {
    const o = obj(v);
    const named = text(o?.departmentName) ?? text(o?.name);
    if (named) return named;
    const id = o ? (o.departmentId ?? o.id) : v;
    const n = count(id);
    return n != null ? text(ctx.departmentNames?.[String(n)]) : null;
  };
  const lines: string[] = [];
  const add = (s: string | null | undefined) => {
    if (s) lines.push(s);
  };
  const when = (iso: string) => (ctx.formatDateTime ? ctx.formatDateTime(iso) : iso);
  const dept = () => deptName(d);
  const deptLine = (name: string | null) => (name ? t("audit.detailDepartment", { department: name }) : null);
  const fromTo = () => {
    const from = deptName(d.from);
    const to = deptName(d.to);
    return from || to
      ? t("audit.detailDepartmentFromTo", { from: from ?? t("audit.noDepartmentLower"), to: to ?? t("audit.noDepartmentLower") })
      : null;
  };

  switch (action) {
    case "department.create": {
      const description = text(d.description);
      add(description ? t("audit.descriptionQuoted", { description }) : t("audit.noDescription"));
      break;
    }
    case "department.update": {
      const before = obj(d.before) ?? {};
      const after = obj(d.after) ?? {};
      const b = text(before.name);
      const a = text(after.name);
      if (b && a && b !== a) add(t("audit.detailRenamed", { before: b, after: a }));
      if ((text(before.description) ?? "") !== (text(after.description) ?? "")) add(t("audit.detailDescriptionChanged"));
      if (lines.length === 0) add(t("audit.detailNoVisibleChange"));
      break;
    }
    case "department.archive": {
      if (flag(d.phraseConfirmed)) add(t("audit.detailConfirmedPhrase"));
      const moved = (count(d.movedAdmins) ?? 0) + (count(d.movedStaff) ?? 0);
      const movedTo = deptName(d.movedTo);
      if (moved > 0 && movedTo) add(t("audit.detailMembersMoved", { count: moved, department: movedTo }));
      const left = (count(d.remainingAdmins) ?? 0) + (count(d.remainingStaff) ?? 0);
      add(left > 0 ? t("audit.detailMembersLeft", { count: left }) : t("audit.detailNoneLeft"));
      const running = count(d.tasksActive) ?? 0;
      if (running > 0) add(t("audit.detailTasksRunning", { count: running }));
      break;
    }
    case "department.restore":
      add(t("audit.departmentActiveAgain"));
      break;
    case "admin.create": {
      const name = text(d.name);
      if (name) add(t("audit.detailName", { name }));
      add(deptLine(dept()));
      if (flag(d.credentialGenerated) === true) add(t("audit.detailTempGenerated"));
      break;
    }
    case "admin.reassign":
      add(fromTo());
      break;
    case "admin.activate":
      add(deptLine(dept()));
      add(t("audit.detailCanSignIn"));
      break;
    case "admin.deactivate":
      add(deptLine(dept()));
      add(t("audit.detailCannotSignIn"));
      break;
    case "admin.reset_password":
      add(flag(d.credentialGenerated) === false ? t("audit.detailTempSet") : t("audit.detailTempGenerated"));
      if (flag(d.sessionsInvalidated) !== false) add(t("audit.detailSessionsEnded"));
      break;
    case "staff.reassign":
      add(fromTo());
      add(t("audit.detailEarlierReports"));
      break;
    case "task.stop": {
      const staff = text(d.staffName);
      if (staff) add(t("audit.detailStaffMember", { name: staff }));
      const num = text(d.taskNumber);
      if (num) add(t("audit.detailTask", { task: t("reports.taskHashLabel", { seq: num }) }));
      const started = isoDate(d.startedAt);
      if (started) add(t("audit.detailStarted", { when: when(started) }));
      const ended = isoDate(d.endedAt);
      if (ended) add(t("audit.detailEnded", { when: when(ended) }));
      const secs = count(d.durationSec);
      if (secs != null && secs >= 0 && ctx.formatDuration) add(t("audit.detailDuration", { duration: ctx.formatDuration(secs) }));
      break;
    }
    case "staff.pin_reset": {
      const was = flag(d.wasPinSet);
      if (was === true) add(t("audit.detailPinWasSet"));
      else if (was === false) add(t("audit.detailPinNotSet"));
      add(deptLine(dept()));
      break;
    }
    default:
      for (const [key, value] of Object.entries(d)) {
        if (isSensitiveKey(key)) continue;
        const label = GENERIC_FIELD_KEY[key];
        if (!label) continue;
        const b = flag(value);
        const shown = b !== null ? t(b ? "audit.yes" : "audit.no") : text(value);
        if (shown) add(t("audit.detailGeneric", { label: t(label), value: shown }));
      }
  }

  const stem = MESSAGE_STEM[action];
  let summary: string;
  if (stem) {
    summary = target ? t(`audit.msg${stem}`, { actor, target }) : t(`audit.msg${stem}NoTarget`, { actor });
  } else {
    const label = text(ctx.serverLabels?.[action]) ?? humanizeAction(action);
    summary = target ? t("audit.msgUnknown", { actor, action: label, target }) : t("audit.msgUnknownNoTarget", { actor, action: label });
  }

  const title = AUDIT_TITLE_KEY[action] ? t(AUDIT_TITLE_KEY[action]) : text(ctx.serverLabels?.[action]) ?? humanizeAction(action);
  return { title, summary, details: lines, actor, target };
}

/** Labelled fields an unknown future action may show (everything else is omitted). */
const GENERIC_FIELD_KEY: Record<string, string> = {
  name: "audit.fieldName",
  description: "audit.fieldDescription",
  departmentName: "audit.fieldDepartment",
  staffName: "audit.fieldStaffMember",
  taskNumber: "audit.fieldTask",
  reason: "audit.fieldReason",
  status: "audit.fieldStatus",
  count: "audit.fieldCount",
};
