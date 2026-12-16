import { CHECKLIST, FORM_DOC, emptyForm as emptyLegacyForm, type InspectionForm as LegacyForm } from "./inspectionForm";

/**
 * Department inspection report TEMPLATES - the data model every part of the
 * feature shares: the Admin editor builds one, the server stores and
 * versions it, the staff form is drawn from it, and the submitted report is
 * drawn from the snapshot of the exact version that was answered.
 *
 * Pure (no database, no React). Identical in staff-app and admin-app.
 *
 * A template is plain JSON:
 *   doc       title, subtitle, instructions, introduction, department line, doc no.
 *   sections  [{ title, blocks }]
 *   blocks    question (one answer), table (rows x columns of answers), note (text)
 *
 * Every text is bilingual `{ en, ar }` (Arabic is optional and falls back to
 * English). Answers are one flat map of string -> string:
 *   question           answers["<questionId>"]
 *   select "other" text answers["<questionId>~text"]
 *   table cell         answers["<tableId>:<rowId>:<columnId>"]
 *   signature block    answers["signName"], answers["signDate"]
 * Nothing is hardcoded to 20 questions, a fixed number of columns or a fixed
 * department: the original ALU-F-11 form is just the DEFAULT template.
 */

export interface LText {
  en: string;
  ar: string;
}
export const lt = (en = "", ar = ""): LText => ({ en, ar });

export type ResponseKind =
  | "yes_no"
  | "pass_fail"
  | "sat_unsat"
  | "yes_no_na"
  | "ok_notok_na"
  | "text"
  | "longtext"
  | "number"
  | "date"
  | "datetime"
  | "checkbox"
  | "select";

export const RESPONSE_KINDS: readonly ResponseKind[] = [
  "yes_no",
  "pass_fail",
  "sat_unsat",
  "yes_no_na",
  "ok_notok_na",
  "text",
  "longtext",
  "number",
  "date",
  "datetime",
  "checkbox",
  "select",
];

export type Tone = "good" | "bad" | "neutral";

export interface TOption {
  id: string;
  label: LText;
  tone: Tone;
  /** Choosing it asks for a short text (the "Other: ..." of the original form). */
  withText?: boolean;
}

const opt = (id: string, en: string, ar: string, tone: Tone = "neutral"): TOption => ({ id, label: lt(en, ar), tone });

/** The fixed answer sets (their option labels are part of the product, not of a template). */
export const PRESET_OPTIONS: Record<"yes_no" | "pass_fail" | "sat_unsat" | "yes_no_na" | "ok_notok_na", readonly TOption[]> = {
  yes_no: [opt("yes", "Yes", "نعم"), opt("no", "No", "لا")],
  pass_fail: [opt("pass", "Pass", "ناجح", "good"), opt("fail", "Fail", "راسب", "bad")],
  sat_unsat: [opt("satisfactory", "Satisfactory", "مُرضٍ", "good"), opt("unsatisfactory", "Unsatisfactory", "غير مُرضٍ", "bad")],
  yes_no_na: [opt("yes", "Yes", "نعم"), opt("no", "No", "لا"), opt("na", "N/A", "لا ينطبق")],
  ok_notok_na: [opt("ok", "OK", "سليم", "good"), opt("not_ok", "Not OK", "غير سليم", "bad"), opt("na", "N/A", "لا ينطبق")],
};

/** Kinds answered by picking one option. */
export const CHOICE_KINDS: readonly ResponseKind[] = ["yes_no", "pass_fail", "sat_unsat", "yes_no_na", "ok_notok_na", "select"];
export const isChoice = (k: ResponseKind): boolean => CHOICE_KINDS.includes(k);

export function optionsOf(kind: ResponseKind, custom: readonly TOption[] = []): readonly TOption[] {
  if (kind === "select") return custom;
  if (kind in PRESET_OPTIONS) return PRESET_OPTIONS[kind as keyof typeof PRESET_OPTIONS];
  return [];
}

export type Role = "contractNo" | "client" | "location" | "technician" | "requestReceivedAt";
export const ROLES: readonly Role[] = ["contractNo", "client", "location", "technician", "requestReceivedAt"];
export type Prefill = "client" | "location" | "requestReceivedAt" | "staffName" | "today";
export const PREFILLS: readonly Prefill[] = ["client", "location", "requestReceivedAt", "staffName", "today"];

export interface TQuestion {
  type: "question";
  id: string;
  label: LText;
  help: LText;
  required: boolean;
  response: ResponseKind;
  /** Custom options (response "select" only). */
  options: TOption[];
  /** Spans the full width of the section. */
  wide: boolean;
  /** Feeds a list column of the report (contract no., client, location). */
  role: Role | null;
  /** What a new form starts with, taken from the task or the staff member. */
  prefill: Prefill | null;
}

export interface TColumn {
  id: string;
  label: LText;
  response: ResponseKind;
  options: TOption[];
  required: boolean;
  /** This cell is required when the row's `column` cell is `option` (the Not OK -> findings rule). */
  requiredWhen: { column: string; option: string } | null;
}
export interface TRow {
  id: string;
  label: LText;
}
export interface TTable {
  type: "table";
  id: string;
  title: LText;
  /** Header of the first (row label) column. */
  rowHeader: LText;
  numbered: boolean;
  columns: TColumn[];
  rows: TRow[];
}
export interface TNote {
  type: "note";
  id: string;
  text: LText;
}
export type Block = TQuestion | TTable | TNote;

export interface TSection {
  id: string;
  title: LText;
  blocks: Block[];
}

export interface TemplateDoc {
  title: LText;
  subtitle: LText;
  instructions: LText;
  intro: LText;
  departmentName: LText;
  number: string;
  revision: string;
  date: string;
  brand: LText;
}

export interface TemplateDefinition {
  schema: 1;
  doc: TemplateDoc;
  sections: TSection[];
}

export type Answers = Record<string, string>;

export const TLIMITS = {
  sections: 30,
  blocksPerSection: 60,
  rows: 200,
  columns: 12,
  options: 20,
  title: 300,
  label: 400,
  help: 600,
  text: 2000,
  shortAnswer: 500,
  longAnswer: 4000,
  optionText: 200,
  docField: 60,
} as const;

/** The cell / question key in the flat answers map. */
export const cellKey = (tableId: string, rowId: string, colId: string) => `${tableId}:${rowId}:${colId}`;
export const textKey = (key: string) => `${key}~text`;

/* --------------------------------- default -------------------------------- */

/** The original ALU-F-11 report as a template: what every department starts with. */
export function defaultTemplate(): TemplateDefinition {
  const q = (
    id: string,
    en: string,
    ar: string,
    response: ResponseKind,
    more: Partial<TQuestion> = {},
  ): TQuestion => ({
    type: "question",
    id,
    label: lt(en, ar),
    help: lt(),
    required: true,
    response,
    options: [],
    wide: false,
    role: null,
    prefill: null,
    ...more,
  });
  return {
    schema: 1,
    doc: {
      title: lt(FORM_DOC.titleEn, FORM_DOC.titleAr),
      subtitle: lt(),
      instructions: lt(),
      intro: lt(),
      departmentName: lt(),
      number: FORM_DOC.number,
      revision: FORM_DOC.revision,
      date: FORM_DOC.date,
      brand: lt(FORM_DOC.brandEn, FORM_DOC.brandAr),
    },
    sections: [
      {
        id: "job",
        title: lt("Job Information", "معلومات العمل"),
        blocks: [
          q("contractNo", "Contract No.", "رقم العقد", "text", { role: "contractNo" }),
          q("client", "Client", "العميل", "text", { role: "client", prefill: "client" }),
          q("location", "Location", "الموقع", "text", { role: "location", prefill: "location", wide: true }),
        ],
      },
      {
        id: "request",
        title: lt("Request & Service Details", "تفاصيل الطلب والخدمة"),
        blocks: [
          q("requestReceivedAt", "Request Received Date", "تاريخ ووقت استلام الطلب", "datetime", {
            role: "requestReceivedAt",
            prefill: "requestReceivedAt",
          }),
          q("warranty", "Warranty Coverage", "شمول الضمان", "yes_no"),
          q("via", "Request Received Via", "طريقة استلام طلب الصيانة", "select", {
            options: [
              opt("phone", "Phone Call", "اتصال هاتفي"),
              opt("email", "Email", "البريد الإلكتروني"),
              { ...opt("other", "Other", "أخرى"), withText: true },
            ],
          }),
          q("technician", "Technician", "الفني", "text", { role: "technician", prefill: "staffName" }),
        ],
      },
      {
        id: "checklist-section",
        title: lt(),
        blocks: [
          {
            type: "table",
            id: "checklist",
            title: lt("INSPECTION CHECKLIST", "قائمة الفحص"),
            rowHeader: lt("DESCRIPTION", "البيان"),
            numbered: true,
            columns: [
              { id: "status", label: lt("Result", "النتيجة"), response: "ok_notok_na", options: [], required: true, requiredWhen: null },
              {
                id: "findings",
                label: lt("Condition / Findings", "الحالة / الملاحظات"),
                response: "text",
                options: [],
                required: false,
                requiredWhen: { column: "status", option: "not_ok" },
              },
            ],
            rows: CHECKLIST.map((it) => ({ id: String(it.no), label: lt(it.en, it.ar) })),
          },
        ],
      },
      {
        id: "action",
        title: lt("Action Required", "الإجراء المطلوب"),
        blocks: [
          q("actionRequired", "Action Required", "الإجراء المطلوب", "longtext", { required: false, wide: true }),
          q("actionStatus", "Status", "الحالة", "select", {
            required: false,
            options: [
              opt("open", "Open", "مفتوح"),
              opt("in_progress", "In Progress", "قيد التنفيذ"),
              opt("completed", "Completed / Closed", "مكتمل أو مغلق"),
            ],
          }),
          q("closedDate", "Closed Date", "الإغلاق", "date", { required: false }),
        ],
      },
      {
        id: "notes-section",
        title: lt("Additional Notes", "ملاحظات إضافية"),
        blocks: [q("notes", "Additional Notes", "ملاحظات إضافية", "longtext", { required: false, wide: true })],
      },
    ],
  };
}

/* ------------------------------- normalizing ------------------------------ */

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const cap = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\u0000/g, "").slice(0, max) : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const ltext = (v: unknown, max: number): LText => {
  const o = obj(v);
  return { en: cap(o.en, max), ar: cap(o.ar, max) };
};
const kindOf = (v: unknown): ResponseKind => (RESPONSE_KINDS as readonly string[]).includes(v as string) ? (v as ResponseKind) : "text";
const toneOf = (v: unknown): Tone => (v === "good" || v === "bad" ? v : "neutral");

/** A short random id for something the editor adds. */
export function newId(prefix: string): string {
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${prefix}${rnd}`;
}

function uniqueId(raw: unknown, used: Set<string>, prefix: string): string {
  let id = typeof raw === "string" && ID_RE.test(raw) ? raw : "";
  while (!id || used.has(id)) id = newId(prefix);
  used.add(id);
  return id;
}

function normOptions(raw: unknown): TOption[] {
  const used = new Set<string>();
  return arr(raw)
    .slice(0, TLIMITS.options)
    .map((o) => {
      const x = obj(o);
      const out: TOption = { id: uniqueId(x.id, used, "o"), label: ltext(x.label, TLIMITS.label), tone: toneOf(x.tone) };
      if (x.withText === true) out.withText = true;
      return out;
    });
}

/**
 * Coerces anything (a stored draft, a request body) into a well-formed
 * template: unknown keys dropped, strings capped, ids made safe and unique,
 * limits applied. Never throws. Completeness is `validateTemplate`'s job.
 */
export function normalizeTemplate(raw: unknown): TemplateDefinition {
  const r = obj(raw);
  const d = obj(r.doc);
  const used = new Set<string>();
  const sections: TSection[] = arr(r.sections)
    .slice(0, TLIMITS.sections)
    .map((s) => {
      const so = obj(s);
      const blocks: Block[] = arr(so.blocks)
        .slice(0, TLIMITS.blocksPerSection)
        .map((b): Block | null => {
          const bo = obj(b);
          if (bo.type === "question") {
            const response = kindOf(bo.response);
            return {
              type: "question",
              id: uniqueId(bo.id, used, "q"),
              label: ltext(bo.label, TLIMITS.label),
              help: ltext(bo.help, TLIMITS.help),
              required: bo.required === true,
              response,
              options: response === "select" ? normOptions(bo.options) : [],
              wide: bo.wide === true,
              role: (ROLES as readonly string[]).includes(bo.role as string) ? (bo.role as Role) : null,
              prefill: (PREFILLS as readonly string[]).includes(bo.prefill as string) ? (bo.prefill as Prefill) : null,
            };
          }
          if (bo.type === "table") {
            const colUsed = new Set<string>();
            const rowUsed = new Set<string>();
            const columns: TColumn[] = arr(bo.columns)
              .slice(0, TLIMITS.columns)
              .map((c) => {
                const co = obj(c);
                const response = kindOf(co.response);
                const rw = obj(co.requiredWhen);
                return {
                  id: uniqueId(co.id, colUsed, "c"),
                  label: ltext(co.label, TLIMITS.label),
                  response,
                  options: response === "select" ? normOptions(co.options) : [],
                  required: co.required === true,
                  requiredWhen:
                    typeof rw.column === "string" && typeof rw.option === "string"
                      ? { column: cap(rw.column, 40), option: cap(rw.option, 40) }
                      : null,
                };
              });
            // A rule that points at a column or option that no longer exists is dropped.
            for (const c of columns) {
              if (!c.requiredWhen) continue;
              const target = columns.find((x) => x.id === c.requiredWhen!.column);
              const ok = target && target.id !== c.id && optionsOf(target.response, target.options).some((o) => o.id === c.requiredWhen!.option);
              if (!ok) c.requiredWhen = null;
            }
            return {
              type: "table",
              id: uniqueId(bo.id, used, "t"),
              title: ltext(bo.title, TLIMITS.title),
              rowHeader: ltext(bo.rowHeader, TLIMITS.label),
              numbered: bo.numbered === true,
              columns,
              rows: arr(bo.rows)
                .slice(0, TLIMITS.rows)
                .map((x) => ({ id: uniqueId(obj(x).id, rowUsed, "r"), label: ltext(obj(x).label, TLIMITS.label) })),
            };
          }
          if (bo.type === "note") return { type: "note", id: uniqueId(bo.id, used, "n"), text: ltext(bo.text, TLIMITS.text) };
          return null;
        })
        .filter((b): b is Block => b !== null);
      return { id: uniqueId(so.id, used, "s"), title: ltext(so.title, TLIMITS.title), blocks };
    });
  return {
    schema: 1,
    doc: {
      title: ltext(d.title, TLIMITS.title),
      subtitle: ltext(d.subtitle, TLIMITS.label),
      instructions: ltext(d.instructions, TLIMITS.text),
      intro: ltext(d.intro, TLIMITS.text),
      departmentName: ltext(d.departmentName, TLIMITS.title),
      number: cap(d.number, TLIMITS.docField),
      revision: cap(d.revision, TLIMITS.docField),
      date: cap(d.date, TLIMITS.docField),
      brand: ltext(d.brand, TLIMITS.title),
    },
    sections,
  };
}

/* -------------------------------- validating ------------------------------- */

export interface TemplateIssue {
  /** Stable code the Admin UI translates. */
  code:
    | "title_required"
    | "no_sections"
    | "no_content"
    | "question_label_required"
    | "options_required"
    | "option_label_required"
    | "table_no_rows"
    | "table_no_columns"
    | "column_label_required"
    | "row_label_required";
  /** The section / block / column / row the problem is in (for highlighting). */
  ref: string;
}

/** What must hold before a template can be PUBLISHED (a draft may be incomplete). */
export function validateTemplate(def: TemplateDefinition): TemplateIssue[] {
  const out: TemplateIssue[] = [];
  const need = (ok: boolean, code: TemplateIssue["code"], ref: string) => {
    if (!ok) out.push({ code, ref });
  };
  need(def.doc.title.en.trim() !== "" || def.doc.title.ar.trim() !== "", "title_required", "doc.title");
  need(def.sections.length > 0, "no_sections", "sections");
  let content = 0;
  for (const s of def.sections) {
    for (const b of s.blocks) {
      if (b.type === "question") {
        content += 1;
        need(b.label.en.trim() !== "" || b.label.ar.trim() !== "", "question_label_required", b.id);
        if (b.response === "select") {
          need(b.options.length >= 2, "options_required", b.id);
          for (const o of b.options) need(o.label.en.trim() !== "" || o.label.ar.trim() !== "", "option_label_required", `${b.id}.${o.id}`);
        }
      } else if (b.type === "table") {
        need(b.rows.length > 0, "table_no_rows", b.id);
        need(b.columns.length > 0, "table_no_columns", b.id);
        if (b.rows.length > 0 && b.columns.length > 0) content += 1;
        for (const c of b.columns) {
          need(c.label.en.trim() !== "" || c.label.ar.trim() !== "", "column_label_required", `${b.id}.${c.id}`);
          if (c.response === "select") {
            need(c.options.length >= 2, "options_required", `${b.id}.${c.id}`);
            for (const o of c.options) need(o.label.en.trim() !== "" || o.label.ar.trim() !== "", "option_label_required", `${b.id}.${c.id}.${o.id}`);
          }
        }
        for (const r of b.rows) need(r.label.en.trim() !== "" || r.label.ar.trim() !== "", "row_label_required", `${b.id}.${r.id}`);
      }
    }
  }
  need(content > 0, "no_content", "sections");
  return out;
}

/** Every answerable key of a template, in order, with its kind and options. */
export interface Slot {
  key: string;
  kind: ResponseKind;
  options: readonly TOption[];
  required: boolean;
  requiredWhen: { key: string; option: string } | null;
  /** For messages: the question label, or "row label - column label". */
  label: LText;
  /** The 1-based row number of a numbered table, else null. */
  rowNo: number | null;
  /** The question this slot belongs to / the table row it belongs to. */
  rowKey: string;
}

export function slotsOf(def: TemplateDefinition): Slot[] {
  const out: Slot[] = [];
  for (const s of def.sections) {
    for (const b of s.blocks) {
      if (b.type === "question") {
        out.push({
          key: b.id,
          kind: b.response,
          options: optionsOf(b.response, b.options),
          required: b.required,
          requiredWhen: null,
          label: b.label,
          rowNo: null,
          rowKey: b.id,
        });
      } else if (b.type === "table") {
        b.rows.forEach((r, i) => {
          for (const c of b.columns) {
            out.push({
              key: cellKey(b.id, r.id, c.id),
              kind: c.response,
              options: optionsOf(c.response, c.options),
              required: c.required,
              requiredWhen: c.requiredWhen ? { key: cellKey(b.id, r.id, c.requiredWhen.column), option: c.requiredWhen.option } : null,
              label: { en: `${r.label.en} - ${c.label.en}`, ar: `${r.label.ar || r.label.en} - ${c.label.ar || c.label.en}` },
              rowNo: b.numbered ? i + 1 : null,
              rowKey: `${b.id}:${r.id}`,
            });
          }
        });
      }
    }
  }
  return out;
}

/* --------------------------------- answers --------------------------------- */

const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const NUM_RE = /^-?\d{1,15}(\.\d{1,6})?$/;
const realDate = (v: string): boolean => {
  if (!DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const realDateTime = (v: string): boolean =>
  DATETIME_RE.test(v) && realDate(v.slice(0, 10)) && Number(v.slice(11, 13)) <= 23 && Number(v.slice(14, 16)) <= 59;

/** Reserved (not template-defined) answers: the technician's signature name and date. */
export const SIGN_NAME = "signName";
export const SIGN_DATE = "signDate";

/**
 * Keeps only the answers the template asks for, each checked against its
 * response type (an option that does not exist, a malformed date or number
 * becomes empty). Never throws.
 */
export function normalizeAnswers(def: TemplateDefinition, raw: unknown): Answers {
  const src = obj(raw);
  const out: Answers = {};
  for (const slot of slotsOf(def)) {
    const v = typeof src[slot.key] === "string" ? (src[slot.key] as string) : "";
    let val = "";
    switch (slot.kind) {
      case "text":
        val = cap(v, TLIMITS.shortAnswer);
        break;
      case "longtext":
        val = cap(v, TLIMITS.longAnswer);
        break;
      case "number":
        val = NUM_RE.test(v.trim()) ? v.trim() : "";
        break;
      case "date":
        val = realDate(v) ? v : "";
        break;
      case "datetime":
        val = realDateTime(v) ? v : "";
        break;
      case "checkbox":
        val = v === "1" ? "1" : "";
        break;
      default:
        val = slot.options.some((o) => o.id === v) ? v : "";
    }
    if (val !== "") out[slot.key] = val;
    const chosen = slot.options.find((o) => o.id === val);
    if (chosen?.withText) {
      const t = cap(src[textKey(slot.key)], TLIMITS.optionText);
      if (t !== "") out[textKey(slot.key)] = t;
    }
  }
  const sn = cap(src[SIGN_NAME], 200);
  if (sn) out[SIGN_NAME] = sn;
  const sd = typeof src[SIGN_DATE] === "string" ? (src[SIGN_DATE] as string) : "";
  if (realDate(sd)) out[SIGN_DATE] = sd;
  return out;
}

export interface FieldError {
  field: string;
  message: string;
}

const filled = (a: Answers, key: string) => (a[key] ?? "").trim() !== "";

/**
 * The rules for SUBMITTING (a draft may be incomplete): every required
 * question and cell, the conditional ones (e.g. an explanation on every
 * Not OK), a text for an option that asks for one, and the customer's signature.
 */
export function validateAnswers(def: TemplateDefinition, answers: Answers, hasCustomerSignature: boolean): FieldError[] {
  const errs: FieldError[] = [];
  const bare = (l: LText) => (l.en || l.ar || "").trim();
  for (const slot of slotsOf(def)) {
    const mustWhen = slot.requiredWhen && answers[slot.requiredWhen.key] === slot.requiredWhen.option;
    if ((slot.required || mustWhen) && !filled(answers, slot.key)) {
      const name = slot.rowNo != null ? `Item ${slot.rowNo}` : bare(slot.label);
      errs.push({
        field: slot.key,
        message: isChoice(slot.kind)
          ? `${name}: select an answer.`
          : mustWhen
            ? `${name}: explain the issue.`
            : slot.kind === "checkbox"
              ? `${name}: tick the box.`
              : `${name}: this field is required.`,
      });
    }
    const chosen = slot.options.find((o) => o.id === answers[slot.key]);
    if (chosen?.withText && !filled(answers, textKey(slot.key))) {
      errs.push({ field: textKey(slot.key), message: `${bare(slot.label)}: specify the details.` });
    }
  }
  if (!hasCustomerSignature) errs.push({ field: "signature", message: "The customer signature is required." });
  return errs;
}

/** How many questions / rows were answered with a "bad" option (Not OK, Fail, Unsatisfactory...). */
export function countBad(def: TemplateDefinition, answers: Answers): number {
  const bad = new Set<string>();
  for (const slot of slotsOf(def)) {
    const o = slot.options.find((x) => x.id === answers[slot.key]);
    if (o?.tone === "bad") bad.add(slot.rowKey);
  }
  return bad.size;
}

/** The three answers the report lists show and filter on. */
export function listFields(def: TemplateDefinition, answers: Answers): { contractNo: string; client: string; location: string } {
  const by = (role: Role): string => {
    for (const s of def.sections)
      for (const b of s.blocks) if (b.type === "question" && b.role === role) return (answers[b.id] ?? "").trim();
    return "";
  };
  return { contractNo: by("contractNo"), client: by("client"), location: by("location") };
}

export interface PrefillContext {
  client: string;
  location: string;
  requestReceivedAt: string;
  staffName: string;
  today: string;
}

/** What a new form starts with, taken from the task and the staff member. */
export function prefillAnswers(def: TemplateDefinition, ctx: PrefillContext): Answers {
  const out: Answers = {};
  for (const s of def.sections) {
    for (const b of s.blocks) {
      if (b.type !== "question" || !b.prefill) continue;
      const v = b.prefill === "staffName" ? ctx.staffName : b.prefill === "today" ? ctx.today : ctx[b.prefill];
      if (v) out[b.id] = v;
    }
  }
  out[SIGN_NAME] = ctx.staffName;
  out[SIGN_DATE] = ctx.today;
  return normalizeAnswers(def, out);
}

/* ------------------------------ legacy bridge ------------------------------ */

/**
 * The original (pre-template) answers use the ids of the DEFAULT template, so
 * an older client, or a draft started before templates existed, converts
 * exactly: contractNo -> "contractNo", item 3 -> "checklist:3:status" ...
 */
export function legacyFormToAnswers(f: LegacyForm): Answers {
  const a: Answers = {};
  const put = (k: string, v: string | null | undefined) => {
    if (v) a[k] = v;
  };
  put("contractNo", f.contractNo);
  put("client", f.client);
  put("location", f.location);
  put("requestReceivedAt", f.requestReceivedAt);
  put("warranty", f.warranty);
  put("via", f.via);
  put(textKey("via"), f.viaOther);
  put("technician", f.technician);
  put("notes", f.notes);
  put("actionRequired", f.actionRequired);
  put("actionStatus", f.actionStatus);
  put("closedDate", f.closedDate);
  put(SIGN_NAME, f.technicianSignName);
  put(SIGN_DATE, f.technicianSignDate);
  for (const it of CHECKLIST) {
    const x = f.items?.[String(it.no)];
    put(cellKey("checklist", String(it.no), "status"), x?.status);
    put(cellKey("checklist", String(it.no), "findings"), x?.findings);
  }
  return a;
}

/**
 * The original-shape view of template answers: what older API consumers read
 * as `form`. Only the answers whose ids match the original form carry over.
 */
export function answersToLegacyForm(a: Answers): LegacyForm {
  const f = emptyLegacyForm();
  const g = (k: string) => a[k] ?? "";
  f.contractNo = g("contractNo");
  f.client = g("client");
  f.location = g("location");
  f.requestReceivedAt = g("requestReceivedAt");
  f.warranty = (g("warranty") || null) as LegacyForm["warranty"];
  f.via = (g("via") || null) as LegacyForm["via"];
  f.viaOther = g(textKey("via"));
  f.technician = g("technician");
  f.notes = g("notes");
  f.actionRequired = g("actionRequired");
  f.actionStatus = (g("actionStatus") || null) as LegacyForm["actionStatus"];
  f.closedDate = g("closedDate");
  f.technicianSignName = g(SIGN_NAME);
  f.technicianSignDate = g(SIGN_DATE);
  for (const it of CHECKLIST) {
    const status = g(cellKey("checklist", String(it.no), "status"));
    const findings = g(cellKey("checklist", String(it.no), "findings"));
    if (status || findings) f.items[String(it.no)] = { status: (status || null) as never, findings };
  }
  return f;
}

/** True for the request body / stored form of the original form shape. */
export function looksLegacy(raw: unknown): boolean {
  const o = obj(raw);
  return typeof o.items === "object" && o.items !== null && !("answers" in o);
}

/* -------------------------------- text helpers ----------------------------- */

export type ShowLang = "both" | "en" | "ar";

/** The text of a bilingual value in one language, falling back to the other. */
export function pickText(t: LText, lang: "en" | "ar"): string {
  return (lang === "ar" ? t.ar || t.en : t.en || t.ar).trim();
}
