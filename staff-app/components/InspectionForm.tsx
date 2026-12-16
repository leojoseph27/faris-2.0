"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BLK_MARK_WHITE } from "@/lib/inspectionLogo";
import SignaturePad from "@/components/SignaturePad";
import {
  ACTION_LABEL,
  Bi,
  Check,
  INSPECTION_EDIT_CSS,
  INSPECTION_PAPER_CSS,
  InspectionViewer,
  StatusMark,
  type InspectionReportData,
} from "@/components/InspectionReport";
import {
  CHECKLIST,
  FORM_COMPANY,
  FORM_DOC,
  ITEM_STATUSES,
  LIMITS,
  countNotOk,
  emptyForm,
  fmtWallDate,
  normalizeForm,
  validateForSubmit,
  type ActionStatus,
  type FieldError,
  type InspectionForm as FormState,
  type ItemStatus,
} from "@/lib/inspectionForm";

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
  form: FormState;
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
  prefill: FormState;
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

  const goTasks = useCallback(() => router.push("/"), [router]);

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

  // Start from the server draft, or from the task's details. A local backup
  // newer than the server's copy (edits made while offline) wins.
  const initial = useMemo(() => {
    let form = stored ? normalizeForm(stored.form) : normalizeForm(data.prefill);
    let cust = stored?.customerSignature ?? null;
    let tech = stored?.technicianSignature ?? null;
    let fromBackup = false;
    if (!submittedAlready) {
      try {
        const raw = localStorage.getItem(backupKey(ticketId));
        if (raw) {
          const b = JSON.parse(raw) as { form: unknown; cust: string | null; tech: string | null; at: number };
          const serverAt = stored ? Date.parse(stored.updatedAt) : 0;
          if (b && typeof b.at === "number" && b.at > serverAt) {
            form = normalizeForm(b.form);
            cust = typeof b.cust === "string" ? b.cust : null;
            tech = typeof b.tech === "string" ? b.tech : null;
            fromBackup = true;
          }
        }
      } catch {
        /* no local backup available */
      }
    }
    return { form, cust, tech, fromBackup };
    // Computed once per opening of the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [form, setForm] = useState<FormState>(initial.form);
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
  const latest = useRef({ form, cust, tech });
  latest.current = { form, cust, tech };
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
          form: snap.form,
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
      if (latest.current.form === snap.form) dirty.current = false;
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
      localStorage.setItem(backupKey(ticketId), JSON.stringify({ form, cust, tech, at: Date.now() }));
    } catch {
      /* storage full or blocked: the server draft still works */
    }
    setSave({ kind: "pending" });
    if (timer.current) clearTimeout(timer.current);
    retries.current = 0;
    timer.current = setTimeout(() => void flush(), 1200);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, cust, tech]);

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
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));
  const setItem = (no: number, patch: Partial<{ status: ItemStatus; findings: string }>) =>
    setForm((f) => ({ ...f, items: { ...f.items, [String(no)]: { ...f.items[String(no)], ...patch } } }));

  // Once the form has been checked, each fix clears its own message live.
  useEffect(() => {
    if (!showErrors) return;
    setErrors(validateForSubmit(form, Boolean(cust)));
  }, [form, cust, showErrors]);

  /* ---- submit ---- */
  function focusFirst(list: FieldError[]) {
    const first = list[0];
    if (!first) return;
    const key = first.field.startsWith("item-") ? first.field.replace(/-(status|findings)$/, "") : first.field;
    const holder = document.querySelector<HTMLElement>(`[data-field="${key}"]`);
    if (!holder) return;
    holder.scrollIntoView({ block: "center", behavior: "smooth" });
    const target = holder.querySelector<HTMLElement>(
      first.field.endsWith("-findings") ? "input[type=text],textarea" : "input,textarea,canvas",
    );
    target?.focus({ preventScroll: true });
  }

  async function submit() {
    if (submitting) return;
    setSubmitMsg(null);
    const found = validateForSubmit(form, Boolean(cust));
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
        body: JSON.stringify({ form, customerSignature: cust, technicianSignature: tech }),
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

  const notOk = countNotOk(form);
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
                        <b>{FORM_DOC.brandEn}</b>
                        <span className="ar" lang="ar">
                          {FORM_DOC.brandAr}
                        </span>
                      </div>
                    </div>
                  </td>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    <div className="ir-body">
                      <div className="ir-title">
                        <h1>{FORM_DOC.titleEn}</h1>
                        <div className="ir-rule">
                          <i />
                          <i />
                        </div>
                        <h2 className="ar" lang="ar">
                          {FORM_DOC.titleAr}
                        </h2>
                      </div>
                      <div className="ir-docline">
                        <span>Doc #: {FORM_DOC.number}</span>
                        <span>Rev.: {FORM_DOC.revision}</span>
                        <span>Date: {FORM_DOC.date}</span>
                      </div>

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

                      {/* Job information */}
                      <section className="ir-sec" aria-label="Job Information">
                        <SecHead en="Job Information" ar="معلومات العمل" />
                        <div className="ir-box">
                          <div className="ir-grid">
                            <Field field="contractNo" en="Contract No." ar="رقم العقد" required error={errMap.contractNo}>
                              <input id="contractNo" name="contractNo" className="ir-in" dir="auto" placeholder="Enter contract number" value={form.contractNo} maxLength={LIMITS.short} onChange={(e) => set("contractNo", e.target.value)} aria-invalid={Boolean(errMap.contractNo)} aria-describedby={errMap.contractNo ? "contractNo-error" : undefined} autoComplete="off" enterKeyHint="next" />
                            </Field>
                            <Field field="client" en="Client" ar="العميل" required error={errMap.client}>
                              <input id="client" name="client" className="ir-in" dir="auto" placeholder="Enter client name" value={form.client} maxLength={LIMITS.short} onChange={(e) => set("client", e.target.value)} aria-invalid={Boolean(errMap.client)} aria-describedby={errMap.client ? "client-error" : undefined} autoComplete="off" enterKeyHint="next" />
                            </Field>
                            <Field field="location" en="Location" ar="الموقع" required error={errMap.location} full>
                              <input id="location" name="location" className="ir-in" dir="auto" placeholder="Enter location" value={form.location} maxLength={LIMITS.location} onChange={(e) => set("location", e.target.value)} aria-invalid={Boolean(errMap.location)} aria-describedby={errMap.location ? "location-error" : undefined} autoComplete="off" enterKeyHint="next" />
                            </Field>
                          </div>
                        </div>
                      </section>

                      {/* Request & service */}
                      <section className="ir-sec" aria-label="Request and Service Details">
                        <SecHead en="Request & Service Details" ar="تفاصيل الطلب والخدمة" />
                        <div className="ir-box">
                          <div className="ir-grid">
                            <Field field="requestReceivedAt" en="Request Received Date" ar="تاريخ ووقت استلام الطلب" required error={errMap.requestReceivedAt}>
                              <input id="requestReceivedAt" name="requestReceivedAt" type="datetime-local" className="ir-in" value={form.requestReceivedAt} onChange={(e) => set("requestReceivedAt", e.target.value)} aria-invalid={Boolean(errMap.requestReceivedAt)} aria-describedby={errMap.requestReceivedAt ? "requestReceivedAt-error" : undefined} />
                            </Field>
                            <div data-field="warranty" className="ir-f" style={{ scrollMarginTop: 80 }}>
                              <div id="warranty-label" className="ir-l">
                                <Bi en="Warranty Coverage" ar="شمول الضمان" />
                                <span className="ir-req" aria-hidden="true">*</span>
                              </div>
                              <div role="radiogroup" aria-labelledby="warranty-label" aria-describedby={errMap.warranty ? "warranty-error" : undefined} className="ir-opts">
                                <Pick name="warranty" value="yes" checked={form.warranty === "yes"} onChange={() => set("warranty", "yes")} testId="warranty-yes">
                                  <Bi en="Yes" ar="نعم" />
                                </Pick>
                                <Pick name="warranty" value="no" checked={form.warranty === "no"} onChange={() => set("warranty", "no")} testId="warranty-no">
                                  <Bi en="No" ar="لا" />
                                </Pick>
                              </div>
                              <Err id="warranty-error" msg={errMap.warranty} />
                            </div>
                            <div data-field="via" className="ir-f" style={{ scrollMarginTop: 80 }}>
                              <div id="via-label" className="ir-l">
                                <Bi en="Request Received Via" ar="طريقة استلام طلب الصيانة" />
                                <span className="ir-req" aria-hidden="true">*</span>
                              </div>
                              <div role="radiogroup" aria-labelledby="via-label" aria-describedby={errMap.via ? "via-error" : undefined} className="ir-opts">
                                <Pick name="via" value="phone" checked={form.via === "phone"} onChange={() => set("via", "phone")} testId="via-phone">
                                  <Bi en="Phone Call" ar="اتصال هاتفي" />
                                </Pick>
                                <Pick name="via" value="email" checked={form.via === "email"} onChange={() => set("via", "email")} testId="via-email">
                                  <Bi en="Email" ar="البريد الإلكتروني" />
                                </Pick>
                                <Pick name="via" value="other" checked={form.via === "other"} onChange={() => set("via", "other")} testId="via-other">
                                  <Bi en="Other" ar="أخرى" />
                                </Pick>
                              </div>
                              <Err id="via-error" msg={errMap.via} />
                              {form.via === "other" && (
                                <div data-field="viaOther" style={{ marginTop: 8, scrollMarginTop: 80 }}>
                                  <input id="viaOther" name="viaOther" className="ir-in" dir="auto" placeholder="Specify / حدد" aria-label="Specify how the request was received" value={form.viaOther} maxLength={LIMITS.short} onChange={(e) => set("viaOther", e.target.value)} aria-invalid={Boolean(errMap.viaOther)} aria-describedby={errMap.viaOther ? "viaOther-error" : undefined} autoComplete="off" />
                                  <Err id="viaOther-error" msg={errMap.viaOther} />
                                </div>
                              )}
                            </div>
                            <Field field="technician" en="Technician" ar="الفني" required error={errMap.technician}>
                              <input id="technician" name="technician" className="ir-in" dir="auto" placeholder="Enter technician name" value={form.technician} maxLength={LIMITS.short} onChange={(e) => set("technician", e.target.value)} aria-invalid={Boolean(errMap.technician)} aria-describedby={errMap.technician ? "technician-error" : undefined} autoComplete="off" enterKeyHint="next" />
                            </Field>
                          </div>
                        </div>
                      </section>

                      {/* Checklist: the report's table, with the marks as touch targets */}
                      <div className="ir-tscroll" data-testid="checklist">
                        <table className="ir-table">
                          <caption>
                            INSPECTION CHECKLIST | <span className="ar" lang="ar">قائمة الفحص</span>
                          </caption>
                          <thead>
                            <tr>
                              <th>ITEM<br />NO.</th>
                              <th>DESCRIPTION | <span className="ar" lang="ar">البيان</span></th>
                              <th>OK<br /><span className="ar" lang="ar">سليم</span></th>
                              <th>Not OK<br /><span className="ar" lang="ar">غير سليم</span></th>
                              <th>N/A<br /><span className="ar" lang="ar">لا ينطبق</span></th>
                              <th>Condition / Findings<br /><span className="ar" lang="ar">الحالة / الملاحظات</span></th>
                            </tr>
                          </thead>
                          <tbody>
                            {CHECKLIST.map((it) => {
                              const a = form.items[String(it.no)];
                              const bad = a.status === "not_ok";
                              const statusErr = errMap[`item-${it.no}-status`];
                              const findErr = errMap[`item-${it.no}-findings`];
                              return (
                                <tr key={it.no} data-field={`item-${it.no}`} data-testid={`item-${it.no}`} data-status={a.status ?? ""} className={bad ? "bad" : ""} style={{ scrollMarginTop: 80 }}>
                                  <td className="no">{String(it.no).padStart(2, "0")}</td>
                                  <td className="desc">
                                    {it.en} /
                                    <small className="ar" lang="ar">
                                      {it.ar}
                                    </small>
                                  </td>
                                  {ITEM_STATUSES.map((s) => (
                                    <td className="st" key={s}>
                                      <label className="ir-stcell">
                                        <input
                                          type="radio"
                                          name={`item-${it.no}`}
                                          value={s}
                                          checked={a.status === s}
                                          onChange={() => setItem(it.no, { status: s })}
                                          data-testid={`item-${it.no}-${s}`}
                                          aria-label={`Item ${it.no}: ${s === "ok" ? "OK" : s === "not_ok" ? "Not OK" : "N/A"}`}
                                          aria-describedby={statusErr ? `item-${it.no}-status-error` : undefined}
                                        />
                                        <StatusMark shown={a.status === s} kind={s} />
                                      </label>
                                    </td>
                                  ))}
                                  <td className="fnd">
                                    <input
                                      type="text"
                                      name={`item-${it.no}-findings`}
                                      data-testid={`item-${it.no}-findings`}
                                      className="ir-in"
                                      dir="auto"
                                      placeholder={bad ? "Explain the issue (required)" : "Condition / findings"}
                                      aria-label={`Item ${it.no} condition / findings`}
                                      aria-required={bad}
                                      aria-invalid={Boolean(findErr)}
                                      aria-describedby={findErr ? `item-${it.no}-findings-error` : undefined}
                                      value={a.findings}
                                      maxLength={LIMITS.findings}
                                      onChange={(e) => setItem(it.no, { findings: e.target.value })}
                                      autoComplete="off"
                                    />
                                    {(statusErr || findErr) && <Err id={statusErr ? `item-${it.no}-status-error` : `item-${it.no}-findings-error`} msg={statusErr ?? findErr} />}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                      <p data-testid="not-ok-count" className={`ir-note ${notOk > 0 ? "bad" : ""}`}>
                        {notOk > 0 ? `${notOk} item${notOk === 1 ? "" : "s"} marked Not OK - each needs an explanation.` : "No item is marked Not OK."}
                      </p>

                      {/* Action required */}
                      <section className="ir-sec" aria-label="Action Required">
                        <SecHead en="Action Required" ar="الإجراء المطلوب" />
                        <div className="ir-box">
                          <div className="ir-grid">
                            <Field field="actionRequired" en="Action Required" ar="الإجراء المطلوب" full>
                              <textarea id="actionRequired" name="actionRequired" rows={3} className="ir-in" dir="auto" placeholder="Enter any action required" value={form.actionRequired} maxLength={LIMITS.action} onChange={(e) => set("actionRequired", e.target.value)} />
                            </Field>
                            <div data-field="actionStatus" className="ir-f">
                              <div id="actionStatus-label" className="ir-l">
                                <Bi en="Status" ar="الحالة" />
                              </div>
                              <div role="radiogroup" aria-labelledby="actionStatus-label" className="ir-opts">
                                {(["open", "in_progress", "completed"] as ActionStatus[]).map((v) => (
                                  <Pick key={v} name="actionStatus" value={v} checked={form.actionStatus === v} onChange={() => set("actionStatus", v)} testId={`action-${v}`}>
                                    <Bi en={ACTION_LABEL[v].en} ar={ACTION_LABEL[v].ar} />
                                  </Pick>
                                ))}
                              </div>
                            </div>
                            <Field field="closedDate" en="Closed Date" ar="الإغلاق">
                              <input id="closedDate" name="closedDate" type="date" className="ir-in" value={form.closedDate} onChange={(e) => set("closedDate", e.target.value)} />
                            </Field>
                          </div>
                        </div>
                      </section>

                      {/* Notes */}
                      <section className="ir-sec" aria-label="Additional Notes">
                        <SecHead en="Additional Notes" ar="ملاحظات إضافية" sep="/" />
                        <div className="ir-box" style={{ padding: "10px 12px" }}>
                          <textarea id="notes" name="notes" aria-label="Additional notes" rows={4} className="ir-in" dir="auto" placeholder="Enter any additional notes..." value={form.notes} maxLength={LIMITS.notes} onChange={(e) => set("notes", e.target.value)} />
                        </div>
                      </section>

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
                            <Field field="technicianSignName" en="Technician Name" ar="اسم الفني">
                              <input id="technicianSignName" name="technicianSignName" className="ir-in" dir="auto" value={form.technicianSignName} maxLength={LIMITS.short} onChange={(e) => set("technicianSignName", e.target.value)} autoComplete="off" />
                            </Field>
                            <div className="ir-l" style={{ margin: "6px 0" }}>
                              <Bi en="Signature" ar="التوقيع" /> <span style={{ fontWeight: 400, color: "#60708F" }}>(optional)</span>
                            </div>
                            <SignaturePad testId="technician-signature" value={tech} onChange={onTech} label="Technician signature drawing area" placeholder={<>Sign Here / <span className="ar" lang="ar">وقع هنا</span></>} clearLabel="Clear / مسح" />
                            <Field field="technicianSignDate" en="Date" ar="التاريخ">
                              <input id="technicianSignDate" name="technicianSignDate" type="date" className="ir-in" value={form.technicianSignDate} onChange={(e) => set("technicianSignDate", e.target.value)} />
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
  };
}

export { emptyForm };
