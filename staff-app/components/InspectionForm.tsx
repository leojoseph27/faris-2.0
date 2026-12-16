"use client";

import { arrivedInApp } from "@/lib/staffNav";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BLK_MARK_WHITE } from "@/lib/inspectionLogo";
import SignaturePad from "@/components/SignaturePad";
import { Bi, Check, INSPECTION_EDIT_CSS, INSPECTION_PAPER_CSS, InspectionViewer, type InspectionReportData } from "@/components/InspectionReport";
import { LBi, OptionMark } from "@/components/InspectionTemplatePaper";
import { FORM_COMPANY, fmtWallDate, normalizeForm, type InspectionForm as LegacyForm } from "@/lib/inspectionForm";
import {
  SIGN_DATE,
  SIGN_NAME,
  TLIMITS,
  cellKey,
  defaultTemplate,
  isChoice,
  legacyFormToAnswers,
  normalizeAnswers,
  optionsOf,
  textKey,
  validateAnswers,
  type Answers,
  type FieldError,
  type TColumn,
  type TOption,
  type TQuestion,
  type TTable,
  type TemplateDefinition,
} from "@/lib/inspectionTemplate";

/**
 * The Aluminum & Glass Maintenance Inspection Form, as one continuous,
 * single-column page for Android tablets (landscape and portrait) - and
 * phones. Opened from the document icon of a COMPLETED task; the form is tied
 * to that task and starts with what the task already knows.
 *
 * Drafts autosave to the server (and to a local backup that survives a lost
 * connection), so nothing is lost if the tablet sleeps or the network drops.
 * Submitting validates everything, saves the report once and then shows it.
 */


interface TaskInfo {
  ticketId: number;
  taskId: number | null;
  seq: number;
  scheduledDate: string;
  issue: string;
  completedAt: string | null;
}
interface StoredInspection {
  id: number;
  status: "draft" | "submitted";
  form: LegacyForm;
  template?: TemplateDefinition | null;
  templateVersion?: { id: number | null; version: number | null } | null;
  answers?: Answers | null;
  notOkCount: number;
  customerSignature?: string | null;
  technicianSignature?: string | null;
  submittedAt: string | null;
  updatedAt: string;
  staffName: string;
  departmentName: string | null;
  task: TaskInfo;
}
interface OpenResponse {
  task: TaskInfo;
  inspection: StoredInspection | null;
  prefill: LegacyForm;
  /** The member's department template (or the version the draft began with). */
  template: { versionId: number | null; version: number | null; definition: TemplateDefinition } | null;
  prefillAnswers: Answers;
}

type Load =
  | { state: "loading" }
  | { state: "signed_out" }
  | { state: "not_completed" }
  | { state: "not_found" }
  | { state: "error"; message: string }
  | { state: "ready"; data: OpenResponse };

type SaveState =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "saving" }
  | { kind: "saved"; at: string }
  | { kind: "offline" }
  | { kind: "error"; message: string };

const backupKey = (ticketId: number) => `faris:inspection-draft:${ticketId}`;

function clock(d: Date): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuwait", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
}

/* ---------------------------- small UI pieces ----------------------------
 * The form is drawn with the SAME document layout as the submitted report
 * (components/InspectionReport.tsx: ir-* classes, Bi, Check, StatusMark); only
 * the values are replaced by controls. */

function Err({ id, msg }: { id: string; msg?: string }) {
  if (!msg) return null;
  return (
    <p id={id} role="alert" className="ir-err">
      {msg}
    </p>
  );
}

function SecHead({ en, ar, sep = "|" }: { en: string; ar: string; sep?: string }) {
  return (
    <div className="ir-sec-h">
      <span>{en}</span>
      <span aria-hidden="true">{sep}</span>
      <span className="ar" lang="ar">
        {ar}
      </span>
    </div>
  );
}

function Field({
  field,
  en,
  ar,
  required,
  error,
  children,
  full,
}: {
  field: string;
  en: string;
  ar: string;
  required?: boolean;
  error?: string;
  children: React.ReactNode;
  full?: boolean;
}) {
  return (
    <div data-field={field} className={`ir-f ${full ? "full" : ""}`} style={{ scrollMarginTop: 80 }}>
      <label htmlFor={field} className="ir-l">
        <Bi en={en} ar={ar} />
        {required && (
          <span className="ir-req" aria-hidden="true">
            *
          </span>
        )}
      </label>
      {children}
      <Err id={`${field}-error`} msg={error} />
    </div>
  );
}

/** A radio choice drawn as the report's checkbox + label; the real input fills it for touch. */
function Pick({
  name,
  value,
  checked,
  onChange,
  children,
  testId,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange: () => void;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <label className={`ir-pick ${checked ? "on" : ""}`}>
      <input type="radio" name={name} value={value} checked={checked} onChange={onChange} data-testid={testId} />
      <Check on={checked} />
      <span className="ir-opt">{children}</span>
    </label>
  );
}

/* --------------------------------- page --------------------------------- */

export default function InspectionFormPage({ ticketId }: { ticketId: number }) {
  const router = useRouter();
  const [load, setLoad] = useState<Load>({ state: "loading" });

  // Back: one step back when the member came from the task list inside the
  // app; otherwise (link, reload, notification: no earlier page of ours)
  // straight to the task list, never a dead end or a blank page.
  const cameFromApp = useRef<boolean | null>(null);
  useEffect(() => {
    if (cameFromApp.current === null) cameFromApp.current = arrivedInApp();
  }, []);
  const goTasks = useCallback(() => {
    if (cameFromApp.current) router.back();
    else router.replace("/staff");
  }, [router]);

  const fetchOpen = useCallback(async () => {
    try {
      const res = await fetch(`/api/staff/tickets/${ticketId}/inspection`, { cache: "no-store" });
      if (res.status === 401) return setLoad({ state: "signed_out" });
      if (res.status === 404) return setLoad({ state: "not_found" });
      if (res.status === 409) return setLoad({ state: "not_completed" });
      if (!res.ok) return setLoad({ state: "error", message: "The form could not be loaded." });
      setLoad({ state: "ready", data: (await res.json()) as OpenResponse });
    } catch {
      setLoad({ state: "error", message: "No connection. Check the network and try again." });
    }
  }, [ticketId]);

  useEffect(() => {
    void fetchOpen();
  }, [fetchOpen]);

  const shell = (children: React.ReactNode) => (
    <div className="min-h-dvh bg-[#E9EDF5] pb-[40px]">
      <style>{INSPECTION_PAPER_CSS + INSPECTION_EDIT_CSS}</style>
      {children}
    </div>
  );

  if (load.state === "loading") {
    return shell(
      <p role="status" className="p-[40px] text-center text-[16px] text-[#47587B]">
        Loading the form...
      </p>,
    );
  }
  if (load.state !== "ready") {
    const msg =
      load.state === "signed_out"
        ? "You are signed out. Check in again to open this form."
        : load.state === "not_completed"
          ? "The inspection form is available once the task is completed."
          : load.state === "not_found"
            ? "This task could not be found."
            : load.message;
    return shell(
      <div className="mx-auto mt-[60px] max-w-[460px] rounded-[18px] border border-[#D9DEE8] bg-white p-[24px] text-center">
        <p role="alert" data-testid="inspection-unavailable" className="text-[17px] font-semibold text-[#14233F]">
          {msg}
        </p>
        <div className="mt-[18px] flex justify-center gap-[10px]">
          {load.state === "error" && (
            <button type="button" onClick={() => void fetchOpen()} className="min-h-[48px] rounded-[12px] border border-[#C9D1E3] px-[20px] font-semibold text-[#1B305C]">
              Try again
            </button>
          )}
          <button type="button" onClick={goTasks} className="min-h-[48px] rounded-[12px] bg-[#1B305C] px-[20px] font-semibold text-white">
            Back to my tasks
          </button>
        </div>
      </div>,
    );
  }

  return shell(<Editor ticketId={ticketId} data={load.data} onExit={goTasks} onReload={fetchOpen} />);
}

/* -------------------------------- editor -------------------------------- */

function Editor({
  ticketId,
  data,
  onExit,
  onReload,
}: {
  ticketId: number;
  data: OpenResponse;
  onExit: () => void;
  onReload: () => Promise<void>;
}) {
  const stored = data.inspection;
  const submittedAlready = stored?.status === "submitted";
  // The template this form is drawn from: fixed for the life of the report.
  const def: TemplateDefinition = useMemo(() => data.template?.definition ?? defaultTemplate(), [data.template]);
  const versionId = data.template?.versionId ?? null;

  // Start from the server draft, or from the task's details. A local backup
  // newer than the server's copy (edits made while offline) wins.
  const initial = useMemo(() => {
    let answers: Answers = stored?.answers ? normalizeAnswers(def, stored.answers) : normalizeAnswers(def, data.prefillAnswers);
    let cust = stored?.customerSignature ?? null;
    let tech = stored?.technicianSignature ?? null;
    let fromBackup = false;
    if (!submittedAlready) {
      try {
        const raw = localStorage.getItem(backupKey(ticketId));
        if (raw) {
          const b = JSON.parse(raw) as { answers?: unknown; form?: unknown; cust: string | null; tech: string | null; at: number; versionId?: number | null };
          const serverAt = stored ? Date.parse(stored.updatedAt) : 0;
          // A backup belongs to the template version it was typed in.
          const sameVersion = (b.versionId ?? null) === versionId || b.versionId === undefined;
          if (b && typeof b.at === "number" && b.at > serverAt && sameVersion) {
            answers = b.answers
              ? normalizeAnswers(def, b.answers)
              : normalizeAnswers(def, legacyFormToAnswers(normalizeForm(b.form)));
            cust = typeof b.cust === "string" ? b.cust : null;
            tech = typeof b.tech === "string" ? b.tech : null;
            fromBackup = true;
          }
        }
      } catch {
        /* no local backup available */
      }
    }
    return { answers, cust, tech, fromBackup };
    // Computed once per opening of the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [answers, setAnswers] = useState<Answers>(initial.answers);
  const [cust, setCust] = useState<string | null>(initial.cust);
  const [tech, setTech] = useState<string | null>(initial.tech);
  const [phase, setPhase] = useState<"form" | "success" | "report">(submittedAlready ? "report" : "form");
  const [report, setReport] = useState<InspectionReportData | null>(
    submittedAlready && stored ? toReport(stored) : null,
  );
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [showErrors, setShowErrors] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitMsg, setSubmitMsg] = useState<string | null>(null);
  const [save, setSave] = useState<SaveState>(stored ? { kind: "saved", at: clock(new Date(stored.updatedAt)) } : { kind: "idle" });

  const errMap = useMemo(() => {
    const m: Record<string, string> = {};
    for (const e of errors) m[e.field] = e.message;
    return m;
  }, [errors]);

  /* ---- autosave ---- */
  const dirty = useRef(initial.fromBackup);
  const custDirty = useRef(initial.fromBackup);
  const techDirty = useRef(initial.fromBackup);
  const latest = useRef({ answers, cust, tech });
  latest.current = { answers, cust, tech };
  const inFlight = useRef(false);
  const again = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retries = useRef(0);
  const locked = useRef(submittedAlready);
  // A 401 (signed out) will not fix itself by retrying: stop until the page is reopened.
  const halted = useRef(false);

  const flush = useCallback(async () => {
    if (locked.current || halted.current) return;
    if (inFlight.current) {
      again.current = true;
      return;
    }
    if (!dirty.current && !custDirty.current && !techDirty.current) return;
    inFlight.current = true;
    again.current = false;
    const snap = latest.current;
    const sendCust = custDirty.current;
    const sendTech = techDirty.current;
    setSave({ kind: "saving" });
    try {
      const res = await fetch(`/api/staff/tickets/${ticketId}/inspection`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          answers: snap.answers,
          templateVersionId: versionId,
          ...(sendCust ? { customerSignature: snap.cust } : {}),
          ...(sendTech ? { technicianSignature: snap.tech } : {}),
        }),
      });
      if (res.status === 409) {
        // Submitted elsewhere (another tablet, an earlier tap): show that report.
        locked.current = true;
        await onReload();
        return;
      }
      if (res.status === 401) {
        halted.current = true;
        setSave({ kind: "error", message: "You are signed out. Your entries are kept on this tablet - check in again." });
        return;
      }
      if (!res.ok) {
        setSave({ kind: "error", message: "Could not save the draft. Your entries are kept on this tablet." });
        scheduleRetry();
        return;
      }
      retries.current = 0;
      // Only what was sent is now saved; anything typed meanwhile stays dirty.
      if (latest.current.answers === snap.answers) dirty.current = false;
      if (sendCust && latest.current.cust === snap.cust) custDirty.current = false;
      if (sendTech && latest.current.tech === snap.tech) techDirty.current = false;
      setSave({ kind: "saved", at: clock(new Date()) });
    } catch {
      setSave({ kind: "offline" });
      scheduleRetry();
    } finally {
      inFlight.current = false;
      if (again.current || dirty.current || custDirty.current || techDirty.current) {
        if (retries.current === 0) void flush();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketId]);

  function scheduleRetry() {
    retries.current += 1;
    const wait = Math.min(30000, 3000 * 2 ** Math.min(retries.current - 1, 4));
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), wait);
  }

  // Every change: local backup at once, server draft shortly after typing stops.
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      if (initial.fromBackup) {
        setSave({ kind: "pending" });
        timer.current = setTimeout(() => void flush(), 600);
      }
      return;
    }
    if (locked.current) return;
    dirty.current = true;
    try {
      localStorage.setItem(backupKey(ticketId), JSON.stringify({ answers, cust, tech, at: Date.now(), versionId }));
    } catch {
      /* storage full or blocked: the server draft still works */
    }
    setSave({ kind: "pending" });
    if (timer.current) clearTimeout(timer.current);
    retries.current = 0;
    timer.current = setTimeout(() => void flush(), 1200);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answers, cust, tech]);

  // Signature changes are sent with the next save.
  const onCust = (v: string | null) => {
    custDirty.current = true;
    setCust(v);
  };
  const onTech = (v: string | null) => {
    techDirty.current = true;
    setTech(v);
  };

  // Back online: send what is waiting. Leaving the page: try once more.
  useEffect(() => {
    const online = () => {
      retries.current = 0;
      void flush();
    };
    const hide = () => {
      if (document.visibilityState === "hidden") void flush();
    };
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", hide);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [flush]);

  /* ---- editing helpers ---- */
  const setAns = (key: string, value: string) =>
    setAnswers((a) => {
      const next = { ...a };
      if (value === "") delete next[key];
      else next[key] = value;
      return next;
    });

  // Once the form has been checked, each fix clears its own message live.
  useEffect(() => {
    if (!showErrors) return;
    setErrors(validateAnswers(def, answers, Boolean(cust)));
  }, [answers, cust, showErrors]);

  /* ---- submit ---- */
  function focusFirst(list: FieldError[]) {
    const first = list[0];
    if (!first) return;
    // A table cell lives in its row ("table:row"); an "other" text in its question.
    const key = first.field.replace(/~text$/, "").split(":").slice(0, 2).join(":");
    const holder = document.querySelector<HTMLElement>(`[data-field="${key}"]`);
    if (!holder) return;
    holder.scrollIntoView({ block: "center", behavior: "smooth" });
    const target = holder.querySelector<HTMLElement>(
      first.field.includes(":") ? "input[type=text],input:not([type=radio]),textarea,select" : "input,textarea,select,canvas",
    );
    target?.focus({ preventScroll: true });
  }

  async function submit() {
    if (submitting) return;
    setSubmitMsg(null);
    const found = validateAnswers(def, answers, Boolean(cust));
    setErrors(found);
    setShowErrors(true);
    if (found.length > 0) {
      setSubmitMsg(`Please complete ${found.length} required ${found.length === 1 ? "item" : "items"} before submitting.`);
      requestAnimationFrame(() => focusFirst(found));
      return;
    }
    setSubmitting(true);
    if (timer.current) clearTimeout(timer.current);
    try {
      const res = await fetch(`/api/staff/tickets/${ticketId}/inspection`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers, templateVersionId: versionId, customerSignature: cust, technicianSignature: tech }),
      });
      const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string; errors?: FieldError[] };
      if (res.status === 201) {
        locked.current = true;
        try {
          localStorage.removeItem(backupKey(ticketId));
        } catch {
          /* nothing to remove */
        }
        // Load the stored report (what Admin will see) for the confirmation.
        const reopened = await fetch(`/api/staff/tickets/${ticketId}/inspection`, { cache: "no-store" });
        if (reopened.ok) {
          const o = (await reopened.json()) as OpenResponse;
          if (o.inspection) setReport(toReport(o.inspection));
        }
        setPhase("success");
        return;
      }
      if (res.status === 409 && body.code === "already_submitted") {
        locked.current = true;
        await onReload();
        return;
      }
      if (res.status === 422 && Array.isArray(body.errors)) {
        setErrors(body.errors);
        setShowErrors(true);
        setSubmitMsg(`Please complete ${body.errors.length} required ${body.errors.length === 1 ? "item" : "items"} before submitting.`);
        requestAnimationFrame(() => focusFirst(body.errors as FieldError[]));
        return;
      }
      if (res.status === 401) {
        setSubmitMsg("You are signed out. Your entries are kept on this tablet - check in again, then submit.");
        return;
      }
      setSubmitMsg(body.error ?? "The form could not be submitted. Your entries are kept - please try again.");
    } catch {
      setSubmitMsg("No connection. Your entries are kept - submit again when the network is back.");
    } finally {
      setSubmitting(false);
    }
  }

  /* ---- views ---- */
  if (phase === "report" && report) {
    return <InspectionViewer data={report} onClose={onExit} closeLabel="Back to my tasks" />;
  }
  if (phase === "success") {
    return (
      <div className="mx-auto mt-[60px] max-w-[520px] px-[16px]">
        <div role="status" data-testid="submit-success" className="rounded-[20px] border border-[#BFE3CC] bg-white p-[28px] text-center shadow-sm">
          <div className="mx-auto flex h-[64px] w-[64px] items-center justify-center rounded-full bg-[#E3F6EA]">
            <svg viewBox="0 0 24 24" className="h-[34px] w-[34px]" fill="none" stroke="#14703A" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12.5 10 17.5 19 7" />
            </svg>
          </div>
          <h1 className="mt-[16px] text-[22px] font-bold text-[#14233F]">Form submitted successfully</h1>
          <p className="ar mt-[4px] text-[18px] font-semibold text-[#14233F]" lang="ar">
            تم إرسال النموذج بنجاح
          </p>
          <p className="mt-[10px] text-[15px] text-[#47587B]">The report is saved and is now available to your Admin.</p>
          <div className="mt-[22px] flex flex-col gap-[10px] sm:flex-row sm:justify-center">
            <button type="button" onClick={() => setPhase("report")} data-testid="view-report" className="min-h-[52px] rounded-[12px] bg-[#1B305C] px-[22px] text-[16px] font-semibold text-white">
              View report
            </button>
            <button type="button" onClick={onExit} data-testid="back-to-tasks" className="min-h-[52px] rounded-[12px] border border-[#C9D1E3] px-[22px] text-[16px] font-semibold text-[#1B305C]">
              Back to my tasks
            </button>
          </div>
        </div>
      </div>
    );
  }

  const saveText =
    save.kind === "saving"
      ? "Saving..."
      : save.kind === "pending"
        ? "Unsaved changes..."
        : save.kind === "saved"
          ? `Draft saved ${save.at}`
          : save.kind === "offline"
            ? "Offline - saved on this tablet, will retry"
            : save.kind === "error"
              ? save.message
              : "Draft is saved automatically";

  return (
    <div data-testid="inspection-form" className="ir-edit-page">
      {/* Toolbar: the same bar as the report viewer (Back on the left, state on the right) */}
      <div className="ir-bar" style={{ zIndex: 20 }}>
        <button type="button" className="ir-btn-ghost" onClick={onExit} data-testid="form-back" aria-label="Back to my tasks">
          <span aria-hidden="true">←</span> My tasks
        </button>
        <p data-testid="autosave-status" data-state={save.kind} role="status" className="ir-save">
          {saveText}
        </p>
      </div>

      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="ir-stage">
          <div className="ir-paper ir-edit" dir="ltr">
            <table className="ir-sheet">
              <thead>
                <tr>
                  <td>
                    <div className="ir-brand">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={BLK_MARK_WHITE} alt="BLK" />
                      <div className="ir-brand-text">
                        <b>{def.doc.brand.en}</b>
                        {def.doc.brand.ar && (
                          <span className="ar" lang="ar">
                            {def.doc.brand.ar}
                          </span>
                        )}
                      </div>
                    </div>
                  </td>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    <div className="ir-body">
                      <div className="ir-title" data-testid="form-title">
                        {def.doc.title.en.trim() && <h1 dir="auto">{def.doc.title.en}</h1>}
                        {def.doc.title.en.trim() && def.doc.title.ar.trim() && (
                          <div className="ir-rule">
                            <i />
                            <i />
                          </div>
                        )}
                        {def.doc.title.ar.trim() && (
                          <h2 className="ar" lang="ar">
                            {def.doc.title.ar}
                          </h2>
                        )}
                        {(def.doc.departmentName.en.trim() || def.doc.departmentName.ar.trim()) && (
                          <p style={{ margin: "6px 0 0", fontWeight: 600, color: "#2B3A5A" }}>
                            <LBi t={def.doc.departmentName} />
                          </p>
                        )}
                        {(def.doc.subtitle.en.trim() || def.doc.subtitle.ar.trim()) && (
                          <p style={{ margin: "4px 0 0", color: "#47587B" }}>
                            <LBi t={def.doc.subtitle} />
                          </p>
                        )}
                      </div>
                      <div className="ir-docline">
                        {def.doc.number && <span>Doc #: {def.doc.number}</span>}
                        {def.doc.revision && <span>Rev.: {def.doc.revision}</span>}
                        {def.doc.date && <span>Date: {def.doc.date}</span>}
                        {data.template?.version ? <span data-testid="template-version">Template v{data.template.version}</span> : null}
                      </div>
                      {(def.doc.intro.en.trim() || def.doc.intro.ar.trim() || def.doc.instructions.en.trim() || def.doc.instructions.ar.trim()) && (
                        <div className="ir-box" style={{ borderRadius: 12, margin: "0 0 10px" }} data-testid="form-instructions">
                          {(def.doc.intro.en.trim() || def.doc.intro.ar.trim()) && (
                            <p className="ir-text" style={{ minHeight: 0 }} dir="auto">
                              <LBi t={def.doc.intro} />
                            </p>
                          )}
                          {(def.doc.instructions.en.trim() || def.doc.instructions.ar.trim()) && (
                            <p className="ir-text" style={{ minHeight: 0, fontWeight: 600 }} dir="auto">
                              <LBi t={def.doc.instructions} />
                            </p>
                          )}
                        </div>
                      )}

                      <div className="ir-meta" data-testid="task-banner" style={{ gridTemplateColumns: "1fr 2fr 1fr" }}>
                        <div>
                          <small>Task</small>
                          <b>
                            #{data.task.seq} · {fmtWallDate(data.task.scheduledDate)}
                          </b>
                        </div>
                        <div>
                          <small>Task details</small>
                          <b>{data.task.issue}</b>
                        </div>
                        <div>
                          <small>Status</small>
                          <b>Draft</b>
                        </div>
                      </div>

                      <TemplateFields def={def} answers={answers} setAns={setAns} errMap={errMap} />

                      {/* Signatures: the same two boxes as the report */}
                      <section className="ir-sec">
                        <div className="ir-sign">
                          <div className="ir-sig-box ir-sig-fill" data-field="signature" style={{ scrollMarginTop: 80 }}>
                            <div className="ir-l" style={{ marginBottom: 6 }}>
                              <Bi en="Customer Signature" ar="توقيع العميل" />
                              <span className="ir-req" aria-hidden="true">*</span>
                            </div>
                            <SignaturePad
                              testId="customer-signature"
                              value={cust}
                              onChange={onCust}
                              label="Customer signature drawing area"
                              placeholder={<>Sign Here / <span className="ar" lang="ar">وقع هنا</span></>}
                              clearLabel="Clear / مسح"
                              invalid={Boolean(errMap.signature)}
                            />
                            <Err id="signature-error" msg={errMap.signature} />
                          </div>
                          <div className="ir-sig-box">
                            <Field field={SIGN_NAME} en="Technician Name" ar="اسم الفني">
                              <input id="technicianSignName" name="technicianSignName" className="ir-in" dir="auto" value={answers[SIGN_NAME] ?? ""} maxLength={200} onChange={(e) => setAns(SIGN_NAME, e.target.value)} />
                            </Field>
                            <div className="ir-l" style={{ margin: "6px 0" }}>
                              <Bi en="Signature" ar="التوقيع" /> <span style={{ fontWeight: 400, color: "#60708F" }}>(optional)</span>
                            </div>
                            <SignaturePad testId="technician-signature" value={tech} onChange={onTech} label="Technician signature drawing area" placeholder={<>Sign Here / <span className="ar" lang="ar">وقع هنا</span></>} clearLabel="Clear / مسح" />
                            <Field field={SIGN_DATE} en="Date" ar="التاريخ">
                              <input id="technicianSignDate" name="technicianSignDate" type="date" className="ir-in" value={answers[SIGN_DATE] ?? ""} onChange={(e) => setAns(SIGN_DATE, e.target.value)} />
                            </Field>
                          </div>
                        </div>
                      </section>
                    </div>
                  </td>
                </tr>
              </tbody>
              <tfoot>
                <tr>
                  <td>
                    <div className="ir-foot">
                      <div>
                        {FORM_COMPANY.addressEn.map((l) => (
                          <div key={l}>{l}</div>
                        ))}
                        <div>
                          Tel: {FORM_COMPANY.tel} &nbsp; Fax: {FORM_COMPANY.fax}
                        </div>
                      </div>
                      <div className="mid">
                        <div>{FORM_COMPANY.capitalEn}</div>
                        <div>{FORM_COMPANY.crEn}</div>
                        <div className="ar" lang="ar">
                          {FORM_COMPANY.crAr}
                        </div>
                      </div>
                      <div className="end ar" lang="ar">
                        {FORM_COMPANY.addressAr.map((l) => (
                          <div key={l}>{l}</div>
                        ))}
                        <div>
                          تليفون: {FORM_COMPANY.tel} &nbsp; فاكس: {FORM_COMPANY.fax}
                        </div>
                      </div>
                    </div>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>

        {/* Submit: the last thing on the page */}
        <div className="ir-submit-wrap">
          {submitMsg && (
            <p role="alert" data-testid="submit-message" className="ir-submit-msg">
              {submitMsg}
            </p>
          )}
          <button type="submit" data-testid="submit-form" disabled={submitting} className="ir-submit">
            {submitting ? "SUBMITTING..." : "SUBMIT FORM"}
            {!submitting && (
              <span className="ar" lang="ar">
                إرسال النموذج
              </span>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}

function toReport(i: StoredInspection): InspectionReportData {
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

/* ----------------------- the template's questions ----------------------- */

type FieldProps = {
  def: TemplateDefinition;
  answers: Answers;
  setAns: (key: string, value: string) => void;
  errMap: Record<string, string>;
};

const optText = (o: TOption) => o.label;

/** One question: its label, a control for its response type and its error. */
function QuestionControl({ q, answers, setAns, errMap }: { q: TQuestion } & Omit<FieldProps, "def">) {
  const options = optionsOf(q.response, q.options);
  const value = answers[q.id] ?? "";
  const full = q.wide || q.response === "longtext";
  const err = errMap[q.id];
  const common = { id: q.id, name: q.id, "aria-invalid": Boolean(err) || undefined, "aria-required": q.required || undefined } as const;
  const labelEl = (
    <>
      <LBi t={q.label} />
      {q.required && (
        <span className="ir-req" aria-hidden="true">
          *
        </span>
      )}
    </>
  );
  const help = (q.help.en.trim() || q.help.ar.trim()) && (
    <div style={{ fontSize: 12, color: "#60708F" }}>
      <LBi t={q.help} />
    </div>
  );

  if (isChoice(q.response)) {
    const dropdown = options.length > 4;
    const chosen = options.find((o) => o.id === value);
    return (
      <div data-field={q.id} className={`ir-f ${full ? "full" : ""}`} style={{ scrollMarginTop: 80 }}>
        <div id={`${q.id}-label`} className="ir-l">
          {labelEl}
        </div>
        {help}
        {dropdown ? (
          <select {...common} className="ir-in" value={value} onChange={(e) => setAns(q.id, e.target.value)} data-testid={`${q.id}-select`}>
            <option value="">-</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label.en || o.label.ar}
                {o.label.en && o.label.ar ? ` / ${o.label.ar}` : ""}
              </option>
            ))}
          </select>
        ) : (
          <div role="radiogroup" aria-labelledby={`${q.id}-label`} aria-describedby={err ? `${q.id}-error` : undefined} className="ir-opts">
            {options.map((o) => (
              <Pick key={o.id} name={q.id} value={o.id} checked={value === o.id} onChange={() => setAns(q.id, o.id)} testId={`${q.id}-${o.id}`}>
                <LBi t={optText(o)} />
              </Pick>
            ))}
          </div>
        )}
        <Err id={`${q.id}-error`} msg={err} />
        {chosen?.withText && (
          <div data-field={`${q.id}`} style={{ marginTop: 8, scrollMarginTop: 80 }}>
            <input
              id={`${q.id}Other`}
              name={`${q.id}Other`}
              className="ir-in"
              dir="auto"
              placeholder="Specify / حدد"
              aria-label="Specify the details"
              value={answers[textKey(q.id)] ?? ""}
              maxLength={TLIMITS.optionText}
              onChange={(e) => setAns(textKey(q.id), e.target.value)}
              autoComplete="off"
            />
            <Err id={`${q.id}Other-error`} msg={errMap[textKey(q.id)]} />
          </div>
        )}
      </div>
    );
  }

  if (q.response === "checkbox") {
    return (
      <div data-field={q.id} className={`ir-f ${full ? "full" : ""}`} style={{ scrollMarginTop: 80 }}>
        <label className={`ir-pick ${value === "1" ? "on" : ""}`}>
          <input type="checkbox" {...common} checked={value === "1"} onChange={(e) => setAns(q.id, e.target.checked ? "1" : "")} data-testid={`${q.id}-checkbox`} />
          <span className={`ir-cb ${value === "1" ? "on" : ""}`} aria-hidden="true" />
          <span className="ir-opt">{labelEl}</span>
        </label>
        {help}
        <Err id={`${q.id}-error`} msg={err} />
      </div>
    );
  }

  const input =
    q.response === "longtext" ? (
      <textarea {...common} rows={3} className="ir-in" dir="auto" value={value} maxLength={TLIMITS.longAnswer} onChange={(e) => setAns(q.id, e.target.value)} />
    ) : (
      <input
        {...common}
        type={q.response === "number" ? "number" : q.response === "date" ? "date" : q.response === "datetime" ? "datetime-local" : "text"}
        inputMode={q.response === "number" ? "decimal" : undefined}
        step={q.response === "number" ? "any" : undefined}
        className="ir-in"
        dir="auto"
        value={value}
        maxLength={q.response === "text" ? TLIMITS.shortAnswer : undefined}
        onChange={(e) => setAns(q.id, e.target.value)}
        autoComplete="off"
      />
    );
  return (
    <div data-field={q.id} className={`ir-f ${full ? "full" : ""}`} style={{ scrollMarginTop: 80 }}>
      <label htmlFor={q.id} className="ir-l">
        {labelEl}
      </label>
      {help}
      {input}
      <Err id={`${q.id}-error`} msg={err} />
    </div>
  );
}

const expandedCol = (c: TColumn) => isChoice(c.response) && optionsOf(c.response, c.options).length > 0 && optionsOf(c.response, c.options).length <= 4;

/** A table block: the report's table with the marks as touch targets. */
function TableControl({ t, answers, setAns, errMap }: { t: TTable } & Omit<FieldProps, "def">) {
  const pre = t.id === "checklist" ? "item" : t.id;
  const badRows = t.rows.filter((r) =>
    t.columns.some((c) => optionsOf(c.response, c.options).find((o) => o.id === answers[cellKey(t.id, r.id, c.id)])?.tone === "bad"),
  ).length;
  const hasBadOption = t.columns.some((c) => optionsOf(c.response, c.options).some((o) => o.tone === "bad"));
  const hasRule = t.columns.some((c) => c.requiredWhen);
  return (
    <>
      <div className="ir-tscroll" data-testid={t.id === "checklist" ? "checklist" : `table-${t.id}`}>
        <table className="ir-table">
          {(t.title.en.trim() || t.title.ar.trim()) && (
            <caption>
              <LBi t={t.title} />
            </caption>
          )}
          <thead>
            <tr>
              {t.numbered && (
                <th>
                  ITEM
                  <br />
                  NO.
                </th>
              )}
              <th>{t.rowHeader.en.trim() || t.rowHeader.ar.trim() ? <LBi t={t.rowHeader} /> : null}</th>
              {t.columns.flatMap((c) =>
                expandedCol(c)
                  ? optionsOf(c.response, c.options).map((o) => (
                      <th key={`${c.id}-${o.id}`}>
                        <LBi t={o.label} />
                      </th>
                    ))
                  : [
                      <th key={c.id}>
                        <LBi t={c.label} />
                      </th>,
                    ],
              )}
            </tr>
          </thead>
          <tbody>
            {t.rows.map((r, i) => {
              const rowBad = t.columns.some((c) => optionsOf(c.response, c.options).find((o) => o.id === answers[cellKey(t.id, r.id, c.id)])?.tone === "bad");
              const firstChoice = t.columns.find((c) => isChoice(c.response));
              const rowNo = i + 1;
              const errs = t.columns.map((c) => errMap[cellKey(t.id, r.id, c.id)]).filter(Boolean);
              void errs;
              return (
                <tr
                  key={r.id}
                  data-field={`${t.id}:${r.id}`}
                  data-testid={`${pre}-${r.id}`}
                  data-status={firstChoice ? (answers[cellKey(t.id, r.id, firstChoice.id)] ?? "") : ""}
                  className={rowBad ? "bad" : ""}
                  style={{ scrollMarginTop: 80 }}
                >
                  {t.numbered && <td className="no">{String(rowNo).padStart(2, "0")}</td>}
                  <td className="desc">
                    <LBi t={r.label} />
                  </td>
                  {t.columns.flatMap((c) => {
                    const key = cellKey(t.id, r.id, c.id);
                    const v = answers[key] ?? "";
                    const err = errMap[key];
                    const options = optionsOf(c.response, c.options);
                    const name = `${t.id}-${r.id}-${c.id}`;
                    const ariaName = `${t.numbered ? `Item ${rowNo}` : r.label.en || r.label.ar}: ${c.label.en || c.label.ar}`;
                    if (expandedCol(c)) {
                      return options.map((o, oi) => (
                        <td className="st" key={`${c.id}-${o.id}`}>
                          <label className="ir-stcell">
                            <input
                              type="radio"
                              name={name}
                              value={o.id}
                              checked={v === o.id}
                              onChange={() => setAns(key, o.id)}
                              data-testid={`${pre}-${r.id}-${o.id}`}
                              aria-label={`${t.numbered ? `Item ${rowNo}` : r.label.en || r.label.ar}: ${o.label.en || o.label.ar}`}
                              aria-describedby={err ? `${pre}-${r.id}-${c.id}-error` : undefined}
                            />
                            <OptionMark shown={v === o.id} option={o} label={o.label.en || o.label.ar} />
                          </label>
                          
                        </td>
                      ));
                    }
                    const when = c.requiredWhen && answers[cellKey(t.id, r.id, c.requiredWhen.column)] === c.requiredWhen.option;
                    let control: React.ReactNode;
                    if (isChoice(c.response)) {
                      control = (
                        <select
                          className="ir-in"
                          value={v}
                          onChange={(e) => setAns(key, e.target.value)}
                          data-testid={`${pre}-${r.id}-${c.id}`}
                          aria-label={ariaName}
                          aria-invalid={Boolean(err) || undefined}
                        >
                          <option value="">-</option>
                          {options.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.label.en || o.label.ar}
                              {o.label.en && o.label.ar ? ` / ${o.label.ar}` : ""}
                            </option>
                          ))}
                        </select>
                      );
                    } else if (c.response === "checkbox") {
                      control = (
                        <label className="ir-stcell">
                          <input type="checkbox" checked={v === "1"} onChange={(e) => setAns(key, e.target.checked ? "1" : "")} data-testid={`${pre}-${r.id}-${c.id}`} aria-label={ariaName} />
                          <span className={`ir-cb ${v === "1" ? "on" : ""}`} aria-hidden="true" />
                        </label>
                      );
                    } else if (c.response === "longtext") {
                      control = (
                        <textarea
                          rows={2}
                          className="ir-in"
                          dir="auto"
                          data-testid={`${pre}-${r.id}-${c.id}`}
                          aria-label={ariaName}
                          aria-invalid={Boolean(err) || undefined}
                          value={v}
                          maxLength={TLIMITS.longAnswer}
                          onChange={(e) => setAns(key, e.target.value)}
                        />
                      );
                    } else {
                      control = (
                        <input
                          type={c.response === "number" ? "number" : c.response === "date" ? "date" : c.response === "datetime" ? "datetime-local" : "text"}
                          step={c.response === "number" ? "any" : undefined}
                          name={`${pre}-${r.id}-${c.id}`}
                          data-testid={`${pre}-${r.id}-${c.id}`}
                          className="ir-in"
                          dir="auto"
                          placeholder={when ? "Explain the issue (required)" : c.label.en || c.label.ar}
                          aria-label={ariaName}
                          aria-required={when || c.required || undefined}
                          aria-invalid={Boolean(err) || undefined}
                          aria-describedby={err ? `${pre}-${r.id}-${c.id}-error` : undefined}
                          value={v}
                          maxLength={c.response === "text" ? TLIMITS.shortAnswer : undefined}
                          onChange={(e) => setAns(key, e.target.value)}
                          autoComplete="off"
                        />
                      );
                    }
                    return [
                      <td className="fnd" key={c.id}>
                        {control}
                        {err && <Err id={`${pre}-${r.id}-${c.id}-error`} msg={err} />}
                      </td>,
                    ];
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {/* A choice column's own error (nothing selected) is shown under the row's first cell. */}
      {t.rows.map((r) =>
        t.columns
          .filter((c) => expandedCol(c) && errMap[cellKey(t.id, r.id, c.id)])
          .map((c) => <Err key={`${r.id}-${c.id}`} id={`${pre}-${r.id}-${c.id}-error`} msg={errMap[cellKey(t.id, r.id, c.id)]} />),
      )}
      {hasBadOption && (
        <p data-testid="not-ok-count" className={`ir-note ${badRows > 0 ? "bad" : ""}`}>
          {badRows > 0
            ? `${badRows} item${badRows === 1 ? "" : "s"} marked Not OK${hasRule ? " - each needs an explanation." : "."}`
            : "No item is marked Not OK."}
        </p>
      )}
    </>
  );
}

/** Every section of the template, in order: headings, question grids, tables, notes. */
function TemplateFields({ def, answers, setAns, errMap }: FieldProps) {
  return (
    <>
      {def.sections.map((s) => {
        const out: React.ReactNode[] = [];
        let run: TQuestion[] = [];
        const flush = (k: string) => {
          if (run.length === 0) return;
          const items = run;
          run = [];
          out.push(
            <div className="ir-box" key={`q-${k}`}>
              <div className="ir-grid">
                {items.map((q) => (
                  <QuestionControl key={q.id} q={q} answers={answers} setAns={setAns} errMap={errMap} />
                ))}
              </div>
            </div>,
          );
        };
        for (const b of s.blocks) {
          if (b.type === "question") {
            run.push(b);
            continue;
          }
          flush(b.id);
          if (b.type === "table") out.push(<TableControl key={b.id} t={b} answers={answers} setAns={setAns} errMap={errMap} />);
          else
            out.push(
              <p key={b.id} style={{ margin: "8px 0", fontSize: 13.5, color: "#33456B" }} dir="auto">
                <LBi t={b.text} />
              </p>,
            );
        }
        flush("end");
        return (
          <section className="ir-sec" key={s.id} data-testid={`form-section-${s.id}`}>
            {(s.title.en.trim() || s.title.ar.trim()) && (
              <div className="ir-sec-h">
                <LBi t={s.title} />
              </div>
            )}
            {out}
          </section>
        );
      })}
    </>
  );
}

export {};
