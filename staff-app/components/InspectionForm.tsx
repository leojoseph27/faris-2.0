"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BLK_MARK_WHITE } from "@/lib/inspectionLogo";
import SignaturePad from "@/components/SignaturePad";
import { InspectionViewer, type InspectionReportData } from "@/components/InspectionReport";
import {
  CHECKLIST,
  FORM_COMPANY,
  FORM_DOC,
  ITEM_STATUSES,
  LIMITS,
  countNotOk,
  emptyForm,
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

const NAVY = "#1B305C";
const GOLD = "#B8923A";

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

/* ---------------------------- small UI pieces ---------------------------- */

function Bi({ en, ar }: { en: string; ar: string }) {
  return (
    <>
      <span>{en}</span>
      <span aria-hidden="true"> / </span>
      <span className="ar" lang="ar">
        {ar}
      </span>
    </>
  );
}

function SectionTitle({ en, ar }: { en: string; ar: string }) {
  return (
    <h2
      className="inline-flex max-w-full items-center gap-[10px] rounded-t-[14px] px-[20px] py-[9px] text-[16px] font-bold text-white"
      style={{ background: NAVY }}
    >
      <span>{en}</span>
      <span aria-hidden="true" className="opacity-60">
        |
      </span>
      <span className="ar font-semibold" lang="ar">
        {ar}
      </span>
    </h2>
  );
}

function Req() {
  return (
    <span aria-hidden="true" className="ms-[3px] text-[#C0392B]">
      *
    </span>
  );
}

const inputCls =
  "h-[52px] w-full rounded-[12px] border border-[#C9D1E3] bg-white px-[14px] text-[16px] text-[#14233F] outline-none transition placeholder:text-[#8A96AF] focus:border-[#1B305C] focus:ring-2 focus:ring-[#1B305C]/20 disabled:bg-[#F3F5FA]";

function Err({ id, msg }: { id: string; msg?: string }) {
  if (!msg) return null;
  return (
    <p id={id} role="alert" className="mt-[5px] text-[14px] font-semibold text-[#C0392B]">
      {msg}
    </p>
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
    <div data-field={field} className={`scroll-mt-[96px] ${full ? "sm:col-span-2" : ""}`}>
      <label htmlFor={field} className="mb-[6px] block text-[15px] font-semibold text-[#1B305C]">
        <Bi en={en} ar={ar} />
        {required && <Req />}
      </label>
      {children}
      <Err id={`${field}-error`} msg={error} />
    </div>
  );
}

function Radio({
  name,
  value,
  checked,
  onChange,
  children,
  disabled,
  testId,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange: () => void;
  children: React.ReactNode;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <label
      className={`flex min-h-[52px] cursor-pointer items-center gap-[10px] rounded-[12px] border px-[14px] text-[16px] transition ${
        checked ? "border-[#1B305C] bg-[#EEF2FB] font-semibold" : "border-[#C9D1E3] bg-white"
      }`}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        data-testid={testId}
        className="h-[24px] w-[24px] shrink-0 accent-[#1B305C]"
      />
      <span>{children}</span>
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
    <div className="min-h-dvh bg-[#F4F6FB] pb-[40px]">
      <style>{`.ar{font-family:var(--font-ar),"Noto Sans Arabic","Segoe UI",Tahoma,Arial,sans-serif;direction:rtl;unicode-bidi:isolate}`}</style>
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
    <div data-testid="inspection-form" className="w-full">
      {/* Brand band + autosave bar */}
      <div className="sticky top-0 z-20 border-b-[3px] shadow-sm" style={{ background: NAVY, borderColor: GOLD }}>
        <div className="flex items-center justify-between gap-[12px] px-[16px] py-[10px]">
          <button
            type="button"
            onClick={onExit}
            data-testid="form-back"
            aria-label="Back to my tasks"
            className="flex min-h-[48px] items-center gap-[8px] rounded-[12px] bg-white/10 px-[14px] text-[15px] font-semibold text-white active:bg-white/20"
          >
            <span aria-hidden="true">←</span> My tasks
          </button>
          <p
            data-testid="autosave-status"
            data-state={save.kind}
            role="status"
            className={`min-w-0 text-end text-[13px] font-medium ${save.kind === "error" || save.kind === "offline" ? "text-[#FFD28A]" : "text-white/85"}`}
          >
            {saveText}
          </p>
        </div>
      </div>

      <header className="flex items-center justify-between gap-[16px] rounded-b-[28px] px-[20px] pb-[18px] pt-[14px] text-white" style={{ background: NAVY, borderBottom: `3px solid ${GOLD}` }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={BLK_MARK_WHITE} alt="BLK" className="h-[46px] w-auto" />
        <div className="text-end leading-tight">
          <div className="text-[16px] font-semibold">{FORM_DOC.brandEn}</div>
          <div className="ar text-[16px] opacity-95" lang="ar">
            {FORM_DOC.brandAr}
          </div>
        </div>
      </header>

      <div className="mx-auto w-full max-w-[1100px]">
      <div className="px-[16px] pt-[22px] text-center sm:px-[20px]">
        <h1 className="text-[clamp(20px,3.4vw,30px)] font-extrabold leading-tight" style={{ color: NAVY }}>
          {FORM_DOC.titleEn}
        </h1>
        <div className="my-[8px] flex items-center gap-[12px]" aria-hidden="true">
          <i className="h-px flex-1" style={{ background: GOLD }} />
          <i className="h-px flex-1" style={{ background: GOLD }} />
        </div>
        <p className="ar text-[clamp(20px,3.4vw,28px)] font-bold" lang="ar" style={{ color: NAVY }}>
          {FORM_DOC.titleAr}
        </p>
        <div className="mx-auto mt-[12px] flex max-w-[560px] flex-wrap justify-center gap-y-[6px] rounded-full border border-[#D2D9E8] bg-white py-[8px] text-[14px] text-[#2B3A5A]">
          <span className="border-[#D2D9E8] px-[16px]">Doc #: {FORM_DOC.number}</span>
          <span className="border-s border-[#D2D9E8] px-[16px]">Rev.: {FORM_DOC.revision}</span>
          <span className="border-s border-[#D2D9E8] px-[16px]">Date: {FORM_DOC.date}</span>
        </div>
        <p data-testid="task-banner" className="mt-[12px] text-[14px] font-medium text-[#47587B]">
          Task #{data.task.seq} · {data.task.issue}
        </p>
      </div>

      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="mt-[18px] flex flex-col gap-[22px] px-[12px] sm:px-[20px]"
      >
        {/* Job information */}
        <section aria-labelledby="sec-job">
          <div id="sec-job">
            <SectionTitle en="Job Information" ar="معلومات العمل" />
          </div>
          <div className="grid gap-[16px] rounded-b-[16px] rounded-tr-[16px] border border-[#C9D1E3] bg-white p-[16px] sm:grid-cols-2 sm:p-[20px]">
            <Field field="contractNo" en="Contract No." ar="رقم العقد" required error={errMap.contractNo}>
              <input id="contractNo" name="contractNo" className={inputCls} placeholder="Enter contract number" value={form.contractNo} maxLength={LIMITS.short} onChange={(e) => set("contractNo", e.target.value)} aria-invalid={Boolean(errMap.contractNo)} aria-describedby={errMap.contractNo ? "contractNo-error" : undefined} autoComplete="off" enterKeyHint="next" />
            </Field>
            <Field field="client" en="Client" ar="العميل" required error={errMap.client}>
              <input id="client" name="client" className={inputCls} placeholder="Enter client name" value={form.client} maxLength={LIMITS.short} onChange={(e) => set("client", e.target.value)} aria-invalid={Boolean(errMap.client)} aria-describedby={errMap.client ? "client-error" : undefined} autoComplete="off" enterKeyHint="next" />
            </Field>
            <Field field="location" en="Location" ar="الموقع" required error={errMap.location} full>
              <input id="location" name="location" className={inputCls} placeholder="Enter location" value={form.location} maxLength={LIMITS.location} onChange={(e) => set("location", e.target.value)} aria-invalid={Boolean(errMap.location)} aria-describedby={errMap.location ? "location-error" : undefined} autoComplete="off" enterKeyHint="next" />
            </Field>
          </div>
        </section>

        {/* Request & service */}
        <section aria-labelledby="sec-req">
          <div id="sec-req">
            <SectionTitle en="Request & Service Details" ar="تفاصيل الطلب والخدمة" />
          </div>
          <div className="grid gap-[18px] rounded-b-[16px] rounded-tr-[16px] border border-[#C9D1E3] bg-white p-[16px] sm:grid-cols-2 sm:p-[20px]">
            <Field field="requestReceivedAt" en="Request Received Date" ar="تاريخ ووقت استلام الطلب" required error={errMap.requestReceivedAt}>
              <input id="requestReceivedAt" name="requestReceivedAt" type="datetime-local" className={inputCls} value={form.requestReceivedAt} onChange={(e) => set("requestReceivedAt", e.target.value)} aria-invalid={Boolean(errMap.requestReceivedAt)} aria-describedby={errMap.requestReceivedAt ? "requestReceivedAt-error" : undefined} />
            </Field>
            <div data-field="warranty" className="scroll-mt-[96px]">
              <p id="warranty-label" className="mb-[6px] text-[15px] font-semibold text-[#1B305C]">
                <Bi en="Warranty Coverage" ar="شمول الضمان" />
                <Req />
              </p>
              <div role="radiogroup" aria-labelledby="warranty-label" aria-describedby={errMap.warranty ? "warranty-error" : undefined} className="grid grid-cols-2 gap-[10px]">
                <Radio name="warranty" value="yes" checked={form.warranty === "yes"} onChange={() => set("warranty", "yes")} testId="warranty-yes">
                  <Bi en="Yes" ar="نعم" />
                </Radio>
                <Radio name="warranty" value="no" checked={form.warranty === "no"} onChange={() => set("warranty", "no")} testId="warranty-no">
                  <Bi en="No" ar="لا" />
                </Radio>
              </div>
              <Err id="warranty-error" msg={errMap.warranty} />
            </div>
            <div data-field="via" className="scroll-mt-[96px]">
              <p id="via-label" className="mb-[6px] text-[15px] font-semibold text-[#1B305C]">
                <Bi en="Request Received Via" ar="طريقة استلام طلب الصيانة" />
                <Req />
              </p>
              <div role="radiogroup" aria-labelledby="via-label" aria-describedby={errMap.via ? "via-error" : undefined} className="grid gap-[10px]">
                <Radio name="via" value="phone" checked={form.via === "phone"} onChange={() => set("via", "phone")} testId="via-phone">
                  <Bi en="Phone Call" ar="اتصال هاتفي" />
                </Radio>
                <Radio name="via" value="email" checked={form.via === "email"} onChange={() => set("via", "email")} testId="via-email">
                  <Bi en="Email" ar="البريد الإلكتروني" />
                </Radio>
                <Radio name="via" value="other" checked={form.via === "other"} onChange={() => set("via", "other")} testId="via-other">
                  <Bi en="Other" ar="أخرى" />
                </Radio>
              </div>
              <Err id="via-error" msg={errMap.via} />
              {form.via === "other" && (
                <div data-field="viaOther" className="mt-[10px] scroll-mt-[96px]">
                  <input id="viaOther" name="viaOther" className={inputCls} placeholder="Specify / حدد" aria-label="Specify how the request was received" value={form.viaOther} maxLength={LIMITS.short} onChange={(e) => set("viaOther", e.target.value)} aria-invalid={Boolean(errMap.viaOther)} aria-describedby={errMap.viaOther ? "viaOther-error" : undefined} autoComplete="off" />
                  <Err id="viaOther-error" msg={errMap.viaOther} />
                </div>
              )}
            </div>
            <Field field="technician" en="Technician" ar="الفني" required error={errMap.technician}>
              <input id="technician" name="technician" className={inputCls} placeholder="Enter technician name" value={form.technician} maxLength={LIMITS.short} onChange={(e) => set("technician", e.target.value)} aria-invalid={Boolean(errMap.technician)} aria-describedby={errMap.technician ? "technician-error" : undefined} autoComplete="off" enterKeyHint="next" />
            </Field>
          </div>
        </section>

        {/* Checklist */}
        <section aria-labelledby="sec-check" data-testid="checklist">
          <div id="sec-check" className="rounded-t-[16px] px-[16px] py-[11px] text-center text-[17px] font-bold text-white" style={{ background: NAVY }}>
            INSPECTION CHECKLIST <span aria-hidden="true" className="opacity-60">|</span> <span className="ar" lang="ar">قائمة الفحص</span>
          </div>
          <div className="overflow-hidden rounded-b-[16px] border border-[#C9D1E3] bg-white">
            <div className="hidden grid-cols-[56px_minmax(0,1fr)_78px_78px_78px_minmax(230px,0.9fr)] items-center border-b border-[#C9D1E3] bg-[#E6EBF5] text-center text-[13px] font-bold lg:grid" style={{ color: NAVY }}>
              <div className="px-[4px] py-[10px]">ITEM<br />NO.</div>
              <div className="px-[8px] py-[10px]">DESCRIPTION | <span className="ar" lang="ar">البيان</span></div>
              <div className="py-[10px]">OK<br /><span className="ar" lang="ar">سليم</span></div>
              <div className="py-[10px]">Not OK<br /><span className="ar" lang="ar">غير سليم</span></div>
              <div className="py-[10px]">N/A<br /><span className="ar" lang="ar">لا ينطبق</span></div>
              <div className="px-[8px] py-[10px]">Condition / Findings<br /><span className="ar" lang="ar">الحالة / الملاحظات</span></div>
            </div>
            {CHECKLIST.map((it) => {
              const a = form.items[String(it.no)];
              const bad = a.status === "not_ok";
              const statusErr = errMap[`item-${it.no}-status`];
              const findErr = errMap[`item-${it.no}-findings`];
              return (
                <div
                  key={it.no}
                  data-field={`item-${it.no}`}
                  data-testid={`item-${it.no}`}
                  data-status={a.status ?? ""}
                  className={`scroll-mt-[96px] border-b border-[#E4E8F2] p-[14px] last:border-b-0 lg:grid lg:grid-cols-[56px_minmax(0,1fr)_78px_78px_78px_minmax(230px,0.9fr)] lg:items-center lg:gap-0 lg:p-0 ${
                    bad ? "bg-[#FDECEA] shadow-[inset_5px_0_0_#C0392B]" : ""
                  }`}
                >
                  <div className="flex items-baseline gap-[10px] lg:justify-center lg:p-[8px]">
                    <span className="text-[16px] font-bold" style={{ color: NAVY }}>{String(it.no).padStart(2, "0")}</span>
                    <p className="text-[15.5px] font-medium leading-snug lg:hidden">{it.en} /<span className="ar mt-[2px] block text-[15.5px]" lang="ar">{it.ar}</span></p>
                  </div>
                  <p className="hidden px-[8px] py-[10px] text-[15px] leading-snug lg:block">
                    {it.en} /<span className="ar mt-[1px] block" lang="ar">{it.ar}</span>
                  </p>
                  <div role="radiogroup" aria-label={`Item ${it.no} result`} aria-describedby={statusErr ? `item-${it.no}-status-error` : undefined} className="contents">
                    {ITEM_STATUSES.map((s) => (
                      <label
                        key={s}
                        className={`mt-[10px] flex min-h-[52px] cursor-pointer items-center justify-center gap-[8px] rounded-[12px] border text-[15px] lg:mt-0 lg:min-h-[60px] lg:rounded-none lg:border-0 ${
                          a.status === s ? "border-current font-bold" : "border-[#C9D1E3] bg-white"
                        } ${s === "ok" ? "text-[#14703A]" : s === "not_ok" ? "text-[#B42318]" : "text-[#4A5A7C]"} max-lg:inline-flex max-lg:w-[calc((100%-16px)/3)] ${s !== "ok" ? "max-lg:ms-[8px]" : ""}`}
                      >
                        <input
                          type="radio"
                          name={`item-${it.no}`}
                          value={s}
                          checked={a.status === s}
                          onChange={() => setItem(it.no, { status: s })}
                          data-testid={`item-${it.no}-${s}`}
                          className={`h-[26px] w-[26px] shrink-0 ${s === "ok" ? "accent-[#14703A]" : s === "not_ok" ? "accent-[#C0392B]" : "accent-[#6B7894]"}`}
                          aria-label={`Item ${it.no}: ${s === "ok" ? "OK" : s === "not_ok" ? "Not OK" : "N/A"}`}
                        />
                        <span className="lg:hidden">{s === "ok" ? "OK" : s === "not_ok" ? "Not OK" : "N/A"}</span>
                      </label>
                    ))}
                  </div>
                  <div className="mt-[10px] lg:mt-0 lg:px-[8px] lg:py-[8px]">
                    <input
                      type="text"
                      name={`item-${it.no}-findings`}
                      data-testid={`item-${it.no}-findings`}
                      className={`${inputCls} h-[48px] ${findErr ? "border-[#C0392B]" : ""}`}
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
                  </div>
                  {(statusErr || findErr) && (
                    <div className="lg:col-span-6 lg:px-[16px] lg:pb-[10px]">
                      <Err id={statusErr ? `item-${it.no}-status-error` : `item-${it.no}-findings-error`} msg={statusErr ?? findErr} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <p data-testid="not-ok-count" className={`mt-[10px] text-[15px] font-semibold ${notOk > 0 ? "text-[#B42318]" : "text-[#47587B]"}`}>
            {notOk > 0 ? `${notOk} item${notOk === 1 ? "" : "s"} marked Not OK - each needs an explanation.` : "No item is marked Not OK."}
          </p>
        </section>

        {/* Action required */}
        <section aria-labelledby="sec-action">
          <div id="sec-action">
            <SectionTitle en="Action Required" ar="الإجراء المطلوب" />
          </div>
          <div className="grid gap-[16px] rounded-b-[16px] rounded-tr-[16px] border border-[#C9D1E3] bg-white p-[16px] sm:grid-cols-2 sm:p-[20px]">
            <Field field="actionRequired" en="Action Required" ar="الإجراء المطلوب" full>
              <textarea id="actionRequired" name="actionRequired" rows={3} className={`${inputCls} h-auto resize-y py-[12px]`} placeholder="Enter any action required" value={form.actionRequired} maxLength={LIMITS.action} onChange={(e) => set("actionRequired", e.target.value)} />
            </Field>
            <div data-field="actionStatus">
              <p id="actionStatus-label" className="mb-[6px] text-[15px] font-semibold text-[#1B305C]"><Bi en="Status" ar="الحالة" /></p>
              <div role="radiogroup" aria-labelledby="actionStatus-label" className="grid gap-[10px]">
                {(
                  [
                    ["open", "Open", "مفتوح"],
                    ["in_progress", "In Progress", "قيد التنفيذ"],
                    ["completed", "Completed / Closed", "مكتمل أو مغلق"],
                  ] as Array<[ActionStatus, string, string]>
                ).map(([v, en, ar]) => (
                  <Radio key={v} name="actionStatus" value={v} checked={form.actionStatus === v} onChange={() => set("actionStatus", v)} testId={`action-${v}`}>
                    <Bi en={en} ar={ar} />
                  </Radio>
                ))}
              </div>
            </div>
            <Field field="closedDate" en="Closed Date" ar="الإغلاق">
              <input id="closedDate" name="closedDate" type="date" className={inputCls} value={form.closedDate} onChange={(e) => set("closedDate", e.target.value)} />
            </Field>
          </div>
        </section>

        {/* Notes */}
        <section aria-labelledby="sec-notes">
          <div id="sec-notes">
            <SectionTitle en="Additional Notes" ar="ملاحظات إضافية" />
          </div>
          <div className="rounded-b-[16px] rounded-tr-[16px] border border-[#C9D1E3] bg-white p-[16px] sm:p-[20px]">
            <textarea id="notes" name="notes" aria-label="Additional notes" rows={5} className={`${inputCls} h-auto resize-y py-[12px]`} placeholder="Enter any additional notes..." value={form.notes} maxLength={LIMITS.notes} onChange={(e) => set("notes", e.target.value)} />
          </div>
        </section>

        {/* Signatures */}
        <section aria-labelledby="sec-sign">
          <div id="sec-sign">
            <SectionTitle en="Customer Signature" ar="توقيع العميل" />
          </div>
          <div data-field="signature" className="scroll-mt-[96px] rounded-b-[16px] rounded-tr-[16px] border border-[#C9D1E3] bg-white p-[16px] sm:p-[20px]">
            <p className="mb-[8px] text-[15px] font-semibold text-[#1B305C]">
              <Bi en="Customer Signature" ar="توقيع العميل" />
              <Req />
            </p>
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

          <div className="mt-[16px] grid gap-[16px] rounded-[16px] border border-[#C9D1E3] bg-white p-[16px] sm:grid-cols-2 sm:p-[20px]">
            <Field field="technicianSignName" en="Technician Name" ar="اسم الفني">
              <input id="technicianSignName" name="technicianSignName" className={inputCls} value={form.technicianSignName} maxLength={LIMITS.short} onChange={(e) => set("technicianSignName", e.target.value)} autoComplete="off" />
            </Field>
            <Field field="technicianSignDate" en="Date" ar="التاريخ">
              <input id="technicianSignDate" name="technicianSignDate" type="date" className={inputCls} value={form.technicianSignDate} onChange={(e) => set("technicianSignDate", e.target.value)} />
            </Field>
            <div className="sm:col-span-2">
              <p className="mb-[8px] text-[15px] font-semibold text-[#1B305C]">
                <Bi en="Technician Signature" ar="توقيع الفني" /> <span className="font-normal text-[#60708F]">(optional)</span>
              </p>
              <SignaturePad testId="technician-signature" value={tech} onChange={onTech} label="Technician signature drawing area" placeholder={<>Sign Here / <span className="ar" lang="ar">وقع هنا</span></>} clearLabel="Clear / مسح" />
            </div>
          </div>
        </section>

        {/* Submit */}
        <div className="pb-[8px]">
          {submitMsg && (
            <p role="alert" data-testid="submit-message" className="mb-[12px] rounded-[12px] border border-[#F2B8B2] bg-[#FDECEA] px-[14px] py-[12px] text-[15px] font-semibold text-[#B42318]">
              {submitMsg}
            </p>
          )}
          <button
            type="submit"
            data-testid="submit-form"
            disabled={submitting}
            className="flex min-h-[64px] w-full items-center justify-center gap-[10px] rounded-[16px] text-[19px] font-extrabold tracking-[0.04em] text-white shadow-md transition active:scale-[0.99] disabled:opacity-70"
            style={{ background: NAVY, borderBottom: `4px solid ${GOLD}` }}
          >
            {submitting ? "SUBMITTING..." : "SUBMIT FORM"}
            {!submitting && <span className="ar text-[18px] font-bold" lang="ar">إرسال النموذج</span>}
          </button>
        </div>
      </form>

      <footer className="mx-[12px] mt-[10px] grid gap-[10px] rounded-[16px] px-[18px] py-[14px] text-[12.5px] leading-relaxed text-white sm:mx-[20px] sm:grid-cols-3 sm:items-center" style={{ background: NAVY, borderTop: `3px solid ${GOLD}` }}>
        <div>
          {FORM_COMPANY.addressEn.map((l) => (<div key={l}>{l}</div>))}
          <div>Tel: {FORM_COMPANY.tel} &nbsp; Fax: {FORM_COMPANY.fax}</div>
        </div>
        <div className="sm:text-center">
          <div>{FORM_COMPANY.capitalEn}</div>
          <div>{FORM_COMPANY.crEn}</div>
        </div>
        <div className="ar sm:text-end" lang="ar">
          {FORM_COMPANY.addressAr.map((l) => (<div key={l}>{l}</div>))}
        </div>
      </footer>
      </div>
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
