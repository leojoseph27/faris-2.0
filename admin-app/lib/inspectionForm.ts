/**
 * The Aluminum & Glass Maintenance Inspection Form (ALU-F-11) - its content,
 * the shape of an answer, and the rules a form must satisfy to be submitted.
 *
 * Pure (no database, no React): the staff form checks it live, the server
 * checks it again before storing, and the Admin report reads the same types.
 * The wording of every label and the twenty checklist items is taken from the
 * company's Word document; nothing here is shortened or reworded.
 *
 * This file is identical in staff-app and admin-app (like Tooltip.tsx).
 */

export const FORM_DOC = {
  number: "ALU-F-11",
  revision: "00",
  date: "Oct/2026",
  titleEn: "ALUMINUM & GLASS MAINTENANCE INSPECTION FORM",
  titleAr: "نموذج فحص وصيانة الألمنيوم والزجاج",
  brandEn: "Banat Lok for Aluminum & Glass",
  brandAr: "بنت لوك للزجاج والألمنيوم",
} as const;

/** Company block of the Word document's footer. */
export const FORM_COMPANY = {
  addressEn: ["Sabhan Industrial Area", "Block 11 - Building 219", "P.O.Box: 53054 Al-Nuzha 73061 KUWAIT"],
  addressAr: ["صبحان الصناعية", "قطعة 11 – قسيمة 219", "ص.ب.: 53054 النزهة 73061 الكويت"],
  tel: "1820099",
  fax: "+965 22255959",
  capitalEn: "Paid Up Capital KD 5,000,000",
  capitalAr: "رأس المال المدفوع 5,000,000 دينار كويتي",
  crEn: "Commercial Registration No. 49522",
  crAr: "رقم السجل التجاري 49522",
} as const;

export interface ChecklistItem {
  no: number;
  en: string;
  ar: string;
}

/** The twenty checklist items of the Word document, in order. */
export const CHECKLIST: readonly ChecklistItem[] = [
  { no: 1, en: "General cleaning of aluminum profiles & frames", ar: "التنظيف العام لمقاطع وإطارات الألمنيوم" },
  { no: 2, en: "Glass cleaning; no residue or staining", ar: "تنظيف الزجاج والتأكد من خلوه من البقع والرواسب" },
  { no: 3, en: "Aluminum surface: scratches, dents, corrosion or coating damage", ar: "سطح الألمنيوم: خدوش أو انبعاجات أو تآكل أو تلف الطلاء" },
  { no: 4, en: "Glass: cracks, chips, scratches or breakage", ar: "الزجاج: شروخ أو كسور أو خدوش أو تفتت" },
  { no: 5, en: "Frame, sash and panel alignment", ar: "محاذاة الإطار والضلفة واللوح" },
  { no: 6, en: "Hinges: fixing, wear, noise & smooth movement", ar: "المفصلات: التثبيت والتآكل والضوضاء وسلاسة الحركة" },
  { no: 7, en: "Handles, locks, cylinders and key operation", ar: "المقابض والأقفال والأسطوانات وعمل المفاتيح" },
  { no: 8, en: "Rollers, wheels, tracks & sliding movement", ar: "البكرات والعجلات والمسارات وسلاسة الانزلاق" },
  { no: 9, en: "Friction stays, restrictors, pivots & support arms", ar: "أذرع الاحتكاك ومحددات الفتح والمحاور وأذرع الدعم" },
  { no: 10, en: "Fasteners, screws, brackets & fixing points", ar: "المثبتات والبراغي والزوايا ونقاط التثبيت" },
  { no: 11, en: "Gaskets, weather-stripping & glazing beads", ar: "الجوانات وشرائط العزل وحليات تثبيت الزجاج" },
  { no: 12, en: "Silicone, sealant & perimeter weather seals", ar: "السيليكون ومواد السد وعوازل المحيط" },
  { no: 13, en: "Drainage holes, channels & slots clear", ar: "فتحات وقنوات تصريف المياه خالية من الانسداد" },
  { no: 14, en: "Water ingress, air leakage or condensation signs", ar: "علامات تسرب المياه أو الهواء أو التكاثف" },
  { no: 15, en: "Opening, closing, locking & latching function", ar: "كفاءة الفتح والإغلاق والقفل والتعشيق" },
  { no: 16, en: "Curtain wall: pressure plates, caps & cover trims", ar: "الحائط الساتر: ألواح الضغط والأغطية وشرائح التغطية" },
  { no: 17, en: "Curtain wall: visible brackets, joints & sealant condition", ar: "الحائط الساتر: حالة الزوايا والوصلات ومواد السد الظاهرة" },
  { no: 18, en: "Louvers: blades, fixings, alignment & cleanliness", ar: "الشفرات: التثبيت والمحاذاة والنظافة" },
  { no: 19, en: "Sliding doors/windows: anti-lift blocks, stoppers and guides", ar: "الأبواب والنوافذ المنزلقة: مانعات الرفع والمصدات والموجهات" },
  { no: 20, en: "Final operational test and area left clean", ar: "الاختبار التشغيلي النهائي وترك المنطقة نظيفة" },
];

export type ItemStatus = "ok" | "not_ok" | "na";
export type Warranty = "yes" | "no";
export type Via = "phone" | "email" | "other";
export type ActionStatus = "open" | "in_progress" | "completed";

export const ITEM_STATUSES: readonly ItemStatus[] = ["ok", "not_ok", "na"];
export const ACTION_STATUSES: readonly ActionStatus[] = ["open", "in_progress", "completed"];

export interface ItemAnswer {
  status: ItemStatus | null;
  findings: string;
}

/** Everything a person types or picks on the form (signatures are stored apart). */
export interface InspectionForm {
  contractNo: string;
  client: string;
  location: string;
  /** Kuwait wall time, "YYYY-MM-DDTHH:mm" (date AND time of the request). */
  requestReceivedAt: string;
  warranty: Warranty | null;
  via: Via | null;
  viaOther: string;
  technician: string;
  /** Keyed by the item number, "1".."20". */
  items: Record<string, ItemAnswer>;
  notes: string;
  actionRequired: string;
  actionStatus: ActionStatus | null;
  /** "YYYY-MM-DD" or "". */
  closedDate: string;
  technicianSignName: string;
  /** "YYYY-MM-DD" or "". */
  technicianSignDate: string;
}

export const LIMITS = {
  short: 200,
  location: 300,
  findings: 500,
  notes: 2000,
  action: 1000,
  signatureBytes: 400_000,
} as const;

export function emptyForm(): InspectionForm {
  const items: Record<string, ItemAnswer> = {};
  for (const it of CHECKLIST) items[String(it.no)] = { status: null, findings: "" };
  return {
    contractNo: "",
    client: "",
    location: "",
    requestReceivedAt: "",
    warranty: null,
    via: null,
    viaOther: "",
    technician: "",
    items,
    notes: "",
    actionRequired: "",
    actionStatus: null,
    closedDate: "",
    technicianSignName: "",
    technicianSignDate: "",
  };
}

const str = (v: unknown, max: number): string =>
  typeof v === "string" ? v.replace(/\u0000/g, "").slice(0, max) : "";
const pick = <T extends string>(v: unknown, allowed: readonly T[]): T | null =>
  typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : null;

const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isRealDate(v: string): boolean {
  if (!DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
export function isRealDateTime(v: string): boolean {
  if (!DATETIME_RE.test(v)) return false;
  if (!isRealDate(v.slice(0, 10))) return false;
  const h = Number(v.slice(11, 13));
  const m = Number(v.slice(14, 16));
  return h <= 23 && m <= 59;
}

/**
 * Coerces anything (a stored draft, a request body) into a well-formed form:
 * unknown keys dropped, strings capped, enums checked. Never throws; what is
 * missing or malformed becomes empty, so it is the submit rules - not this -
 * that decide whether the form is complete.
 */
export function normalizeForm(raw: unknown): InspectionForm {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const base = emptyForm();
  const itemsIn = (o.items && typeof o.items === "object" ? o.items : {}) as Record<string, unknown>;
  for (const it of CHECKLIST) {
    const a = (itemsIn[String(it.no)] && typeof itemsIn[String(it.no)] === "object"
      ? itemsIn[String(it.no)]
      : {}) as Record<string, unknown>;
    base.items[String(it.no)] = {
      status: pick(a.status, ITEM_STATUSES),
      findings: str(a.findings, LIMITS.findings),
    };
  }
  const requestReceivedAt = str(o.requestReceivedAt, 16);
  const closedDate = str(o.closedDate, 10);
  const technicianSignDate = str(o.technicianSignDate, 10);
  return {
    ...base,
    contractNo: str(o.contractNo, LIMITS.short),
    client: str(o.client, LIMITS.short),
    location: str(o.location, LIMITS.location),
    requestReceivedAt: isRealDateTime(requestReceivedAt) ? requestReceivedAt : "",
    warranty: pick(o.warranty, ["yes", "no"] as const),
    via: pick(o.via, ["phone", "email", "other"] as const),
    viaOther: str(o.viaOther, LIMITS.short),
    technician: str(o.technician, LIMITS.short),
    notes: str(o.notes, LIMITS.notes),
    actionRequired: str(o.actionRequired, LIMITS.action),
    actionStatus: pick(o.actionStatus, ACTION_STATUSES),
    closedDate: isRealDate(closedDate) ? closedDate : "",
    technicianSignName: str(o.technicianSignName, LIMITS.short),
    technicianSignDate: isRealDate(technicianSignDate) ? technicianSignDate : "",
  };
}

export function countNotOk(form: InspectionForm): number {
  return CHECKLIST.filter((it) => form.items[String(it.no)]?.status === "not_ok").length;
}

export interface FieldError {
  /** "contractNo", "item-3-status", "item-3-findings", "signature", ... */
  field: string;
  message: string;
}

/**
 * The rules for SUBMITTING (a draft may be incomplete):
 * every starred field, a status on all twenty items, an explanation on every
 * Not OK item, and the customer's signature. OK / N/A findings stay optional.
 */
export function validateForSubmit(form: InspectionForm, hasCustomerSignature: boolean): FieldError[] {
  const errs: FieldError[] = [];
  const need = (ok: boolean, field: string, message: string) => {
    if (!ok) errs.push({ field, message });
  };
  need(form.contractNo.trim() !== "", "contractNo", "Enter the contract number.");
  need(form.client.trim() !== "", "client", "Enter the client name.");
  need(form.location.trim() !== "", "location", "Enter the location.");
  need(form.requestReceivedAt !== "", "requestReceivedAt", "Select the date and time the request was received.");
  need(form.warranty !== null, "warranty", "Select whether the work is under warranty.");
  need(form.via !== null, "via", "Select how the request was received.");
  if (form.via === "other") need(form.viaOther.trim() !== "", "viaOther", "Specify how the request was received.");
  need(form.technician.trim() !== "", "technician", "Enter the technician name.");
  for (const it of CHECKLIST) {
    const a = form.items[String(it.no)];
    if (!a || a.status === null) {
      errs.push({ field: `item-${it.no}-status`, message: `Item ${it.no}: select OK, Not OK or N/A.` });
    } else if (a.status === "not_ok" && a.findings.trim() === "") {
      errs.push({ field: `item-${it.no}-findings`, message: `Item ${it.no}: explain the issue (Condition / Findings).` });
    }
  }
  need(hasCustomerSignature, "signature", "The customer signature is required.");
  return errs;
}

/** "YYYY-MM-DDTHH:mm" -> "15 Dec 2026, 14:30" (no timezone shift: it is already Kuwait wall time). */
export function fmtWallTime(v: string): string {
  if (!isRealDateTime(v)) return "";
  return `${fmtWallDate(v.slice(0, 10))}, ${v.slice(11, 16)}`;
}
export function fmtWallDate(v: string): string {
  if (!isRealDate(v)) return "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${Number(v.slice(8, 10))} ${months[Number(v.slice(5, 7)) - 1]} ${v.slice(0, 4)}`;
}

/** What the lists show: how the inspection came out. */
export type InspectionOutcome = "all_ok" | "attention";
export function outcomeOf(notOkCount: number): InspectionOutcome {
  return notOkCount > 0 ? "attention" : "all_ok";
}
