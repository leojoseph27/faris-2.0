"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Copy,
  Eye,
  GripVertical,
  History,
  Plus,
  RotateCcw,
  Save,
  Send,
  Trash2,
} from "lucide-react";
import Sidebar from "@/components/Sidebar";
import { Tooltip } from "@/components/Tooltip";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { Badge, Btn, Card, Modal, ModalHeader, Notice, PageHeader, Spinner, inputClass, selectClass } from "@/components/super/SuperUI";
import { INSPECTION_PAPER_CSS } from "@/components/InspectionReport";
import { TemplatePaper } from "@/components/InspectionTemplatePaper";
import {
  RESPONSE_KINDS,
  TLIMITS,
  isChoice,
  lt,
  newId,
  optionsOf,
  validateTemplate,
  type Block,
  type LText,
  type ResponseKind,
  type ShowLang,
  type TColumn,
  type TOption,
  type TQuestion,
  type TSection,
  type TTable,
  type TemplateDefinition,
  type TemplateIssue,
  type Tone,
} from "@/lib/inspectionTemplate";
import {
  discardDraft,
  loadTemplate,
  publish,
  saveDraft,
  type TemplateResult,
  type TemplateState,
} from "@/lib/inspectionTemplateApi";
import { fmtDate, fmtClock } from "@/lib/data";

/**
 * Update Inspection Report - the Department Admin's template editor.
 *
 * Edits the working DRAFT of the admin's own department template: report
 * information, sections, questions (with response types), tables with
 * dynamic rows and columns, notes. Preview shows the report as staff will
 * see it - including unsaved edits. Save Changes stores the draft; Publish
 * makes it the next version (only then do staff receive it).
 *
 * The department is never chosen here: the server edits the signed-in
 * admin's department and refuses everyone else.
 */

type Mutate = (fn: (d: TemplateDefinition) => void) => void;

const reorder = <T,>(list: T[], from: number, to: number) => {
  if (to < 0 || to >= list.length || from === to) return;
  const [item] = list.splice(from, 1);
  list.splice(to, 0, item);
};

/* ------------------------------ small controls ------------------------------ */

function IconBtn({ label, onClick, disabled, children, testId, danger }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode; testId?: string; danger?: boolean }) {
  return (
    <Tooltip label={label}>
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        disabled={disabled}
        data-testid={testId}
        className={`flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[10px] border border-[var(--g-hairline)] bg-white transition hover:bg-[#14182E]/[0.05] disabled:opacity-35 ${danger ? "text-[#B42318]" : "text-charcoal/70"}`}
      >
        {children}
      </button>
    </Tooltip>
  );
}

/** English + Arabic inputs of one bilingual text. */
function LTextField({
  label,
  value,
  onChange,
  multiline,
  testId,
  max,
  invalid,
  hint,
}: {
  label: string;
  value: LText;
  onChange: (v: LText) => void;
  multiline?: boolean;
  testId: string;
  max?: number;
  invalid?: boolean;
  hint?: string;
}) {
  const { t } = useAdminI18n();
  const T = (k: string) => t(`inspectionTemplate.${k}`);
  const common = (lang: "en" | "ar") => ({
    value: value[lang],
    maxLength: max ?? TLIMITS.label,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ ...value, [lang]: e.target.value }),
    dir: lang === "ar" ? ("rtl" as const) : ("ltr" as const),
    lang,
    placeholder: lang === "en" ? T("placeholderEn") : T("placeholderAr"),
    "aria-label": `${label} (${lang === "en" ? T("english") : T("arabic")})`,
    "aria-invalid": invalid || undefined,
    "data-testid": `${testId}-${lang}`,
    className: `${inputClass} text-[14.5px] ${invalid ? "!border-[#C21C12]" : ""}`,
  });
  return (
    <div>
      <p className="mb-[5px] text-[13.5px] font-semibold text-charcoal">{label}</p>
      <div className="grid gap-[8px] md:grid-cols-2">
        {multiline ? <textarea rows={2} {...common("en")} /> : <input type="text" {...common("en")} />}
        {multiline ? <textarea rows={2} {...common("ar")} /> : <input type="text" {...common("ar")} />}
      </div>
      {hint && <p className="mt-[4px] text-[12.5px] text-charcoal/55">{hint}</p>}
    </div>
  );
}

function Check({ checked, onChange, label, testId }: { checked: boolean; onChange: (v: boolean) => void; label: string; testId?: string }) {
  return (
    <label className="inline-flex min-h-[36px] cursor-pointer items-center gap-[8px] text-[14px] font-semibold text-charcoal">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={testId} className="h-[17px] w-[17px] accent-[#7C5CFF]" />
      {label}
    </label>
  );
}

/* --------------------------------- options --------------------------------- */

function OptionsEditor({ options, onChange, testId }: { options: TOption[]; onChange: (o: TOption[]) => void; testId: string }) {
  const { t } = useAdminI18n();
  const T = (k: string, p?: Record<string, string | number>) => t(`inspectionTemplate.${k}`, p);
  const patch = (i: number, p: Partial<TOption>) => onChange(options.map((o, x) => (x === i ? { ...o, ...p } : o)));
  const move = (i: number, to: number) => {
    const next = [...options];
    reorder(next, i, to);
    onChange(next);
  };
  return (
    <div className="space-y-[8px]" data-testid={testId}>
      <p className="text-[13.5px] font-semibold text-charcoal">{T("fldOptions")}</p>
      {options.map((o, i) => (
        <div key={o.id} className="rounded-[12px] border border-[var(--g-hairline)] bg-white/70 p-[10px]" data-testid={`${testId}-o${i}`}>
          <LTextField label={T("optionN", { n: i + 1 })} value={o.label} onChange={(v) => patch(i, { label: v })} testId={`${testId}-o${i}-label`} />
          <div className="mt-[8px] flex flex-wrap items-center gap-[12px]">
            <label className="flex items-center gap-[6px] text-[13.5px] font-semibold text-charcoal">
              {T("optionTone")}
              <select
                className={`${selectClass} h-[36px] w-auto text-[13.5px]`}
                value={o.tone}
                onChange={(e) => patch(i, { tone: e.target.value as Tone })}
                data-testid={`${testId}-o${i}-tone`}
              >
                <option value="neutral">{T("toneNeutral")}</option>
                <option value="good">{T("toneGood")}</option>
                <option value="bad">{T("toneBad")}</option>
              </select>
            </label>
            <Check checked={Boolean(o.withText)} onChange={(v) => patch(i, { withText: v || undefined })} label={T("optionAsksText")} />
            <span className="ms-auto flex gap-[6px]">
              <IconBtn label={T("moveUp")} onClick={() => move(i, i - 1)} disabled={i === 0}>
                <ArrowUp className="h-[15px] w-[15px]" />
              </IconBtn>
              <IconBtn label={T("moveDown")} onClick={() => move(i, i + 1)} disabled={i === options.length - 1}>
                <ArrowDown className="h-[15px] w-[15px]" />
              </IconBtn>
              <IconBtn label={T("delete")} onClick={() => onChange(options.filter((_, x) => x !== i))} danger testId={`${testId}-o${i}-del`}>
                <Trash2 className="h-[15px] w-[15px]" />
              </IconBtn>
            </span>
          </div>
        </div>
      ))}
      {options.length < TLIMITS.options && (
        <Btn size="sm" variant="secondary" icon={<Plus className="h-[14px] w-[14px]" />} onClick={() => onChange([...options, { id: newId("o"), label: lt(), tone: "neutral" }])} data-testid={`${testId}-add`}>
          {T("addOption")}
        </Btn>
      )}
    </div>
  );
}

function KindSelect({ value, onChange, testId, label }: { value: ResponseKind; onChange: (k: ResponseKind) => void; testId: string; label: string }) {
  const { t } = useAdminI18n();
  return (
    <label className="block">
      <span className="mb-[5px] block text-[13.5px] font-semibold text-charcoal">{label}</span>
      <select className={`${selectClass} h-[40px] text-[14px]`} value={value} onChange={(e) => onChange(e.target.value as ResponseKind)} data-testid={testId}>
        {RESPONSE_KINDS.map((k) => (
          <option key={k} value={k}>
            {t(`inspectionTemplate.kind_${k}`)}
          </option>
        ))}
      </select>
    </label>
  );
}

/* -------------------------------- question block -------------------------------- */

function QuestionEditor({ q, tid, mutate, issues }: { q: TQuestion; tid: string; mutate: (fn: (q: TQuestion) => void) => void; issues: Set<string> }) {
  const { t } = useAdminI18n();
  const T = (k: string) => t(`inspectionTemplate.${k}`);
  return (
    <div className="space-y-[10px]">
      <LTextField label={T("fldQuestion")} value={q.label} onChange={(v) => mutate((x) => (x.label = v))} testId={`${tid}-label`} invalid={issues.has(q.id)} />
      <LTextField label={T("fldHelp")} value={q.help} onChange={(v) => mutate((x) => (x.help = v))} testId={`${tid}-help`} max={TLIMITS.help} />
      <div className="grid gap-[12px] md:grid-cols-[minmax(220px,320px)_1fr] md:items-end">
        <KindSelect
          label={T("fldResponse")}
          value={q.response}
          testId={`${tid}-response`}
          onChange={(k) =>
            mutate((x) => {
              x.response = k;
              if (k === "select" && x.options.length === 0) x.options = [{ id: newId("o"), label: lt("Option 1", ""), tone: "neutral" }, { id: newId("o"), label: lt("Option 2", ""), tone: "neutral" }];
              if (k !== "select") x.options = [];
            })
          }
        />
        <div className="flex flex-wrap gap-x-[18px]">
          <Check checked={q.required} onChange={(v) => mutate((x) => (x.required = v))} label={T("fldRequired")} testId={`${tid}-required`} />
          <Check checked={q.wide} onChange={(v) => mutate((x) => (x.wide = v))} label={T("fldWide")} testId={`${tid}-wide`} />
        </div>
      </div>
      {q.response === "select" && <OptionsEditor options={q.options} onChange={(o) => mutate((x) => (x.options = o))} testId={`${tid}-options`} />}
      {isChoice(q.response) && q.response !== "select" && (
        <p className="text-[13px] text-charcoal/60">
          {optionsOf(q.response).map((o) => o.label.en).join(" / ")}
        </p>
      )}
    </div>
  );
}

/* --------------------------------- table block --------------------------------- */

function TableEditor({ b, tid, mutate, issues }: { b: TTable; tid: string; mutate: (fn: (t: TTable) => void) => void; issues: Set<string> }) {
  const { t } = useAdminI18n();
  const T = (k: string, p?: Record<string, string | number>) => t(`inspectionTemplate.${k}`, p);
  const [drag, setDrag] = useState<{ kind: "row" | "col"; index: number } | null>(null);

  const addColumn = () =>
    mutate((x) => {
      if (x.columns.length < TLIMITS.columns) x.columns.push({ id: newId("c"), label: lt(), response: "text", options: [], required: false, requiredWhen: null });
    });
  const addRow = () =>
    mutate((x) => {
      if (x.rows.length < TLIMITS.rows) x.rows.push({ id: newId("r"), label: lt() });
    });
  const patchCol = (ci: number, fn: (c: TColumn) => void) => mutate((x) => fn(x.columns[ci]));
  const choiceCols = (except: number) => b.columns.map((c, i) => ({ c, i })).filter(({ c, i }) => i !== except && isChoice(c.response) && optionsOf(c.response, c.options).length > 0);

  return (
    <div className="space-y-[12px]">
      <LTextField label={T("fldTableTitle")} value={b.title} onChange={(v) => mutate((x) => (x.title = v))} testId={`${tid}-title`} max={TLIMITS.title} />
      <LTextField label={T("fldRowHeader")} value={b.rowHeader} onChange={(v) => mutate((x) => (x.rowHeader = v))} testId={`${tid}-rowheader`} />
      <Check checked={b.numbered} onChange={(v) => mutate((x) => (x.numbered = v))} label={T("fldNumbered")} testId={`${tid}-numbered`} />

      <div>
        <div className="mb-[8px] flex items-center justify-between gap-[8px]">
          <h4 className="text-[15px] font-bold text-charcoal">
            {T("columns")} <span className="text-charcoal/50">({b.columns.length})</span>
          </h4>
          <Btn size="sm" variant="secondary" icon={<Plus className="h-[14px] w-[14px]" />} onClick={addColumn} disabled={b.columns.length >= TLIMITS.columns} data-testid={`${tid}-col-add`}>
            {T("addColumn")}
          </Btn>
        </div>
        <div className="space-y-[8px]">
          {b.columns.map((c, ci) => (
            <div
              key={c.id}
              data-testid={`${tid}-c${ci}`}
              draggable={drag?.kind === "col" && drag.index === ci}
              onDragOver={(e) => drag?.kind === "col" && e.preventDefault()}
              onDrop={() => {
                if (drag?.kind !== "col") return;
                mutate((x) => reorder(x.columns, drag.index, ci));
                setDrag(null);
              }}
              onDragEnd={() => setDrag(null)}
              className="rounded-[12px] border border-[var(--g-hairline)] bg-white/70 p-[10px]"
            >
              <div className="mb-[8px] flex items-center gap-[6px]">
                <span
                  className="flex h-[34px] w-[26px] cursor-grab items-center justify-center text-charcoal/40"
                  onPointerDown={() => setDrag({ kind: "col", index: ci })}
                  aria-hidden="true"
                >
                  <GripVertical className="h-[16px] w-[16px]" />
                </span>
                <span className="text-[13.5px] font-bold text-charcoal">{T("columnN", { n: ci + 1 })}</span>
                <span className="ms-auto flex gap-[6px]">
                  <IconBtn label={T("moveUp")} onClick={() => mutate((x) => reorder(x.columns, ci, ci - 1))} disabled={ci === 0} testId={`${tid}-c${ci}-up`}>
                    <ArrowUp className="h-[15px] w-[15px]" />
                  </IconBtn>
                  <IconBtn label={T("moveDown")} onClick={() => mutate((x) => reorder(x.columns, ci, ci + 1))} disabled={ci === b.columns.length - 1} testId={`${tid}-c${ci}-down`}>
                    <ArrowDown className="h-[15px] w-[15px]" />
                  </IconBtn>
                  <IconBtn
                    label={T("deleteColumn")}
                    onClick={() =>
                      mutate((x) => {
                        const gone = x.columns[ci].id;
                        x.columns.splice(ci, 1);
                        for (const o of x.columns) if (o.requiredWhen?.column === gone) o.requiredWhen = null;
                      })
                    }
                    danger
                    testId={`${tid}-c${ci}-del`}
                  >
                    <Trash2 className="h-[15px] w-[15px]" />
                  </IconBtn>
                </span>
              </div>
              <LTextField label={T("fldColumnLabel")} value={c.label} onChange={(v) => patchCol(ci, (x) => (x.label = v))} testId={`${tid}-c${ci}-label`} invalid={issues.has(`${b.id}.${c.id}`)} />
              <div className="mt-[8px] grid gap-[10px] md:grid-cols-[minmax(200px,300px)_1fr] md:items-end">
                <KindSelect
                  label={T("fldResponse")}
                  value={c.response}
                  testId={`${tid}-c${ci}-response`}
                  onChange={(k) =>
                    patchCol(ci, (x) => {
                      x.response = k;
                      if (k === "select" && x.options.length === 0) x.options = [{ id: newId("o"), label: lt("Option 1", ""), tone: "neutral" }, { id: newId("o"), label: lt("Option 2", ""), tone: "neutral" }];
                      if (k !== "select") x.options = [];
                    })
                  }
                />
                <Check checked={c.required} onChange={(v) => patchCol(ci, (x) => (x.required = v))} label={T("fldRequired")} testId={`${tid}-c${ci}-required`} />
              </div>
              {c.response === "select" && <div className="mt-[8px]"><OptionsEditor options={c.options} onChange={(o) => patchCol(ci, (x) => (x.options = o))} testId={`${tid}-c${ci}-options`} /></div>}
              {choiceCols(ci).length > 0 && (
                <label className="mt-[8px] block">
                  <span className="mb-[5px] block text-[13.5px] font-semibold text-charcoal">{T("requiredWhen")}</span>
                  <select
                    className={`${selectClass} h-[40px] text-[14px]`}
                    value={c.requiredWhen ? `${c.requiredWhen.column}|${c.requiredWhen.option}` : ""}
                    onChange={(e) =>
                      patchCol(ci, (x) => {
                        const [column, option] = e.target.value.split("|");
                        x.requiredWhen = column ? { column, option } : null;
                      })
                    }
                    data-testid={`${tid}-c${ci}-when`}
                  >
                    <option value="">{T("requiredWhenNone")}</option>
                    {choiceCols(ci).flatMap(({ c: other }) =>
                      optionsOf(other.response, other.options).map((o) => (
                        <option key={`${other.id}|${o.id}`} value={`${other.id}|${o.id}`}>
                          {T("requiredWhenOption", { column: other.label.en || other.label.ar || "—", option: o.label.en || o.label.ar || "—" })}
                        </option>
                      )),
                    )}
                  </select>
                </label>
              )}
            </div>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-[8px] flex items-center justify-between gap-[8px]">
          <h4 className="text-[15px] font-bold text-charcoal">
            {T("rows")} <span className="text-charcoal/50">({b.rows.length})</span>
          </h4>
          <Btn size="sm" variant="secondary" icon={<Plus className="h-[14px] w-[14px]" />} onClick={addRow} disabled={b.rows.length >= TLIMITS.rows} data-testid={`${tid}-row-add`}>
            {T("addRow")}
          </Btn>
        </div>
        <div className="space-y-[6px]">
          {b.rows.map((r, ri) => (
            <div
              key={r.id}
              data-testid={`${tid}-r${ri}`}
              draggable={drag?.kind === "row" && drag.index === ri}
              onDragOver={(e) => drag?.kind === "row" && e.preventDefault()}
              onDrop={() => {
                if (drag?.kind !== "row") return;
                mutate((x) => reorder(x.rows, drag.index, ri));
                setDrag(null);
              }}
              onDragEnd={() => setDrag(null)}
              className="flex items-start gap-[6px] rounded-[12px] border border-[var(--g-hairline)] bg-white/70 p-[8px]"
            >
              <span className="mt-[6px] flex h-[34px] w-[26px] cursor-grab items-center justify-center text-charcoal/40" onPointerDown={() => setDrag({ kind: "row", index: ri })} aria-hidden="true">
                <GripVertical className="h-[16px] w-[16px]" />
              </span>
              <span className="mt-[10px] w-[26px] shrink-0 text-center text-[13px] font-bold text-charcoal/55">{ri + 1}</span>
              <div className="min-w-0 flex-1">
                <LTextField label={T("fldRowLabel")} value={r.label} onChange={(v) => mutate((x) => (x.rows[ri].label = v))} testId={`${tid}-r${ri}-label`} invalid={issues.has(`${b.id}.${r.id}`)} />
              </div>
              <span className="mt-[26px] flex gap-[6px]">
                <IconBtn label={T("moveUp")} onClick={() => mutate((x) => reorder(x.rows, ri, ri - 1))} disabled={ri === 0} testId={`${tid}-r${ri}-up`}>
                  <ArrowUp className="h-[15px] w-[15px]" />
                </IconBtn>
                <IconBtn label={T("moveDown")} onClick={() => mutate((x) => reorder(x.rows, ri, ri + 1))} disabled={ri === b.rows.length - 1} testId={`${tid}-r${ri}-down`}>
                  <ArrowDown className="h-[15px] w-[15px]" />
                </IconBtn>
                <IconBtn label={T("deleteRow")} onClick={() => mutate((x) => x.rows.splice(ri, 1))} danger testId={`${tid}-r${ri}-del`}>
                  <Trash2 className="h-[15px] w-[15px]" />
                </IconBtn>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------- editor ----------------------------------- */

interface Confirm {
  title: string;
  body: string;
  label: string;
  danger?: boolean;
  run: () => void;
}

export default function InspectionTemplateEditor() {
  const { t } = useAdminI18n();
  const router = useRouter();
  const T = useCallback((k: string, p?: Record<string, string | number>) => t(`inspectionTemplate.${k}`, p), [t]);

  const [load, setLoad] = useState<"loading" | "ready" | "forbidden" | "error">("loading");
  const [state, setState] = useState<TemplateState | null>(null);
  const [def, setDef] = useState<TemplateDefinition | null>(null);
  const [savedJson, setSavedJson] = useState("");
  const [notice, setNotice] = useState<{ tone: "success" | "error" | "warning"; text: string } | null>(null);
  const [issues, setIssues] = useState<TemplateIssue[]>([]);
  const [busy, setBusy] = useState<null | "save" | "publish" | "discard">(null);
  const [preview, setPreview] = useState(false);
  const [previewLang, setPreviewLang] = useState<ShowLang>("both");
  const [history, setHistory] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [drag, setDrag] = useState<{ scope: string; index: number } | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const topRef = useRef<HTMLDivElement>(null);

  const fetchState = useCallback(async () => {
    setLoad("loading");
    const r = await loadTemplate();
    if (!r.ok) {
      setLoad(r.status === 403 || r.status === 401 ? "forbidden" : "error");
      return;
    }
    setState(r.data);
    setDef(r.data.draft);
    setSavedJson(JSON.stringify(r.data.draft));
    setSavedAt(r.data.draftUpdatedAt);
    setLoad("ready");
  }, []);
  useEffect(() => {
    void fetchState();
  }, [fetchState]);

  const mutate: Mutate = useCallback((fn) => {
    setDef((prev) => {
      if (!prev) return prev;
      const d = structuredClone(prev);
      fn(d);
      return d;
    });
    setNotice(null);
    setIssues([]);
  }, []);

  const dirty = def ? JSON.stringify(def) !== savedJson : false;
  const differsFromActive = def && state ? JSON.stringify(def) !== JSON.stringify(state.active.definition) : false;

  // Leaving with unsaved edits asks the browser to confirm.
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const issueRefs = useMemo(() => new Set(issues.map((i) => i.ref)), [issues]);

  const failure = (r: Extract<TemplateResult<unknown>, { ok: false }>, fallbackKey: string) => {
    if (r.code === "invalid_template" && r.issues.length) {
      setIssues(r.issues);
      setNotice({ tone: "error", text: T("issuesIntro") });
    } else if (r.code === "no_changes") setNotice({ tone: "warning", text: T("noChanges") });
    else if (r.status === 403) setNotice({ tone: "error", text: T("forbidden") });
    else if (r.code === "network" || r.status === 0) setNotice({ tone: "error", text: T("networkError") });
    else setNotice({ tone: "error", text: T(fallbackKey) });
  };

  const doSave = async () => {
    if (!def || busy) return;
    setBusy("save");
    const r = await saveDraft(def);
    setBusy(null);
    if (!r.ok) return failure(r, "saveError");
    setSavedJson(JSON.stringify(def));
    setSavedAt(r.data.draftUpdatedAt);
    setNotice({ tone: "success", text: T("savedOk") });
  };

  const askPublish = () => {
    if (!def || !state || busy) return;
    const local = validateTemplate(def);
    if (local.length > 0) {
      setIssues(local);
      setNotice({ tone: "error", text: T("issuesIntro") });
      topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (!differsFromActive) {
      setNotice({ tone: "warning", text: T("noChanges") });
      return;
    }
    setConfirm({
      title: T("publishTitle", { version: state.active.version + 1 }),
      body: T("publishBody"),
      label: T("publish"),
      run: async () => {
        setConfirm(null);
        setBusy("publish");
        const r = await publish(def);
        setBusy(null);
        if (!r.ok) return failure(r, "publishError");
        setNotice({ tone: "success", text: T("publishedOk", { version: r.data.version }) });
        await fetchState();
      },
    });
  };

  const askDiscard = () => {
    if (!state || busy) return;
    setConfirm({
      title: T("discardTitle"),
      body: T("discardBody", { version: state.active.version }),
      label: T("discard"),
      danger: true,
      run: async () => {
        setConfirm(null);
        setBusy("discard");
        const r = await discardDraft();
        setBusy(null);
        if (!r.ok) return failure(r, "saveError");
        setNotice({ tone: "success", text: T("discardedOk") });
        await fetchState();
      },
    });
  };

  const goBack = () => {
    if (dirty) {
      setConfirm({ title: T("leaveTitle"), body: T("leaveBody"), label: T("leave"), danger: true, run: () => router.push("/admin/reports") });
      return;
    }
    router.push("/admin/reports");
  };

  /* ---------------------------------- render ---------------------------------- */

  const shell = (children: React.ReactNode) => (
    <div className="min-h-screen">
      <Sidebar />
      <div className="anim-page mx-auto max-w-[1100px] px-[16px] pb-[60px] pt-[24px] md:px-[24px]">{children}</div>
    </div>
  );

  if (load === "loading") return shell(<Spinner label={T("loading")} />);
  if (load === "forbidden" || load === "error" || !def || !state) {
    return shell(
      <div className="mt-[40px] flex flex-col items-center gap-[14px]">
        <Notice tone="error">
          <span data-testid="template-unavailable">{load === "forbidden" ? T("forbidden") : T("loadError")}</span>
        </Notice>
        <div className="flex gap-[10px]">
          {load === "error" && (
            <Btn variant="secondary" size="md" onClick={() => void fetchState()}>
              {t("common.retry")}
            </Btn>
          )}
          <Btn size="md" onClick={() => router.push("/admin/reports")}>
            {T("back")}
          </Btn>
        </div>
      </div>,
    );
  }

  const setDoc = <K extends keyof TemplateDefinition["doc"]>(k: K, v: TemplateDefinition["doc"][K]) => mutate((d) => (d.doc[k] = v));
  const statusText = dirty ? T("statusUnsaved") : differsFromActive ? T("statusDraftSaved") : T("statusPublished");
  const questionCount = def.sections.reduce((n, s) => n + s.blocks.filter((b) => b.type === "question").length, 0);

  const sectionBlockButtons = (si: number) => (
    <div className="flex flex-wrap gap-[8px]">
      <Btn
        size="sm"
        variant="secondary"
        icon={<Plus className="h-[14px] w-[14px]" />}
        data-testid={`tpl-s${si}-add-question`}
        onClick={() =>
          mutate((d) => {
            if (d.sections[si].blocks.length < TLIMITS.blocksPerSection)
              d.sections[si].blocks.push({ type: "question", id: newId("q"), label: lt(), help: lt(), required: false, response: "yes_no", options: [], wide: false, role: null, prefill: null });
          })
        }
      >
        {T("addQuestion")}
      </Btn>
      <Btn
        size="sm"
        variant="secondary"
        icon={<Plus className="h-[14px] w-[14px]" />}
        data-testid={`tpl-s${si}-add-table`}
        onClick={() =>
          mutate((d) => {
            if (d.sections[si].blocks.length < TLIMITS.blocksPerSection)
              d.sections[si].blocks.push({
                type: "table",
                id: newId("t"),
                title: lt(),
                rowHeader: lt("Inspection item", "بند الفحص"),
                numbered: false,
                columns: [{ id: newId("c"), label: lt("Condition", "الحالة"), response: "pass_fail", options: [], required: false, requiredWhen: null }],
                rows: [{ id: newId("r"), label: lt() }],
              });
          })
        }
      >
        {T("addTable")}
      </Btn>
      <Btn
        size="sm"
        variant="secondary"
        icon={<Plus className="h-[14px] w-[14px]" />}
        data-testid={`tpl-s${si}-add-note`}
        onClick={() =>
          mutate((d) => {
            if (d.sections[si].blocks.length < TLIMITS.blocksPerSection) d.sections[si].blocks.push({ type: "note", id: newId("n"), text: lt() });
          })
        }
      >
        {T("addNote")}
      </Btn>
    </div>
  );

  const renderBlock = (s: TSection, si: number, b: Block, bi: number) => {
    const tid = `tpl-s${si}-b${bi}`;
    const kindLabel = b.type === "question" ? T("questionN", { n: s.blocks.slice(0, bi + 1).filter((x) => x.type === "question").length }) : b.type === "table" ? T("tableN", { n: s.blocks.slice(0, bi + 1).filter((x) => x.type === "table").length }) : T("noteN");
    return (
      <div
        key={b.id}
        data-testid={tid}
        data-kind={b.type}
        draggable={drag?.scope === s.id && drag.index === bi}
        onDragOver={(e) => drag?.scope === s.id && e.preventDefault()}
        onDrop={() => {
          if (drag?.scope !== s.id) return;
          mutate((d) => reorder(d.sections[si].blocks, drag.index, bi));
          setDrag(null);
        }}
        onDragEnd={() => setDrag(null)}
        className="rounded-[16px] border border-[var(--g-hairline)] bg-[#FAFAFF] p-[12px]"
      >
        <div className="mb-[10px] flex items-center gap-[6px]">
          <span
            className="flex h-[34px] w-[26px] cursor-grab items-center justify-center text-charcoal/40"
            onPointerDown={() => setDrag({ scope: s.id, index: bi })}
            data-testid={`${tid}-drag`}
            title={T("dragHandle")}
            aria-hidden="true"
          >
            <GripVertical className="h-[17px] w-[17px]" />
          </span>
          <Badge tone="info">{kindLabel}</Badge>
          <span className="ms-auto flex gap-[6px]">
            <IconBtn label={T("moveUp")} onClick={() => mutate((d) => reorder(d.sections[si].blocks, bi, bi - 1))} disabled={bi === 0} testId={`${tid}-up`}>
              <ArrowUp className="h-[15px] w-[15px]" />
            </IconBtn>
            <IconBtn label={T("moveDown")} onClick={() => mutate((d) => reorder(d.sections[si].blocks, bi, bi + 1))} disabled={bi === s.blocks.length - 1} testId={`${tid}-down`}>
              <ArrowDown className="h-[15px] w-[15px]" />
            </IconBtn>
            <IconBtn
              label={T("duplicate")}
              testId={`${tid}-dup`}
              onClick={() =>
                mutate((d) => {
                  const copy = structuredClone(b) as Block;
                  copy.id = newId(b.type === "question" ? "q" : b.type === "table" ? "t" : "n");
                  if (copy.type === "question") {
                    copy.role = null;
                    copy.prefill = null;
                  }
                  if (copy.type === "table") {
                    // New ids for the copy's rows (columns keep theirs: a rule refers to a sibling column).
                    for (const r of copy.rows) r.id = newId("r");
                  }
                  d.sections[si].blocks.splice(bi + 1, 0, copy);
                })
              }
            >
              <Copy className="h-[15px] w-[15px]" />
            </IconBtn>
            <IconBtn
              label={T("delete")}
              danger
              testId={`${tid}-del`}
              onClick={() => {
                if (b.type === "table")
                  setConfirm({ title: T("deleteTableTitle"), body: T("deleteTableBody"), label: T("delete"), danger: true, run: () => (setConfirm(null), mutate((d) => d.sections[si].blocks.splice(bi, 1))) });
                else mutate((d) => d.sections[si].blocks.splice(bi, 1));
              }}
            >
              <Trash2 className="h-[15px] w-[15px]" />
            </IconBtn>
          </span>
        </div>
        {b.type === "question" && (
          <QuestionEditor
            q={b}
            tid={tid}
            issues={issueRefs}
            mutate={(fn) => mutate((d) => fn(d.sections[si].blocks[bi] as TQuestion))}
          />
        )}
        {b.type === "table" && <TableEditor b={b} tid={tid} issues={issueRefs} mutate={(fn) => mutate((d) => fn(d.sections[si].blocks[bi] as TTable))} />}
        {b.type === "note" && (
          <LTextField label={T("fldNote")} value={b.text} onChange={(v) => mutate((d) => ((d.sections[si].blocks[bi] as Extract<Block, { type: "note" }>).text = v))} testId={`${tid}-text`} multiline max={TLIMITS.text} />
        )}
      </div>
    );
  };

  return shell(
    <>
      <div ref={topRef} />
      <PageHeader
        crumb={T("pageTitle")}
        crumbRoot={t("navigation.reports")}
        title={T("pageTitle")}
        subtitle={T("pageSubtitle", { department: state.departmentName ?? "" })}
        action={
          <Btn variant="secondary" size="md" icon={<ArrowLeft className="rtl-flip h-[16px] w-[16px]" />} onClick={goBack} data-testid="tpl-back">
            {T("back")}
          </Btn>
        }
      />

      {/* Toolbar */}
      <div className="sticky top-0 z-20 mt-[14px] flex flex-wrap items-center gap-[8px] rounded-[16px] border border-[var(--g-hairline)] bg-white/90 px-[12px] py-[10px] backdrop-blur" data-testid="tpl-toolbar">
        <Badge tone="info">
          <span data-testid="tpl-active-version">{T("activeVersion", { version: state.active.version })}</span>
        </Badge>
        <span data-testid="tpl-status" className="text-[13.5px] font-semibold text-charcoal/65">
          {statusText}
          {!dirty && savedAt && differsFromActive ? ` · ${fmtDate(savedAt)} ${fmtClock(savedAt)}` : ""}
        </span>
        <span className="ms-auto flex flex-wrap gap-[8px]">
          <Btn variant="secondary" size="md" icon={<Eye className="h-[16px] w-[16px]" />} onClick={() => setPreview(true)} data-testid="tpl-preview">
            {T("preview")}
          </Btn>
          <Btn variant="secondary" size="md" icon={<History className="h-[16px] w-[16px]" />} onClick={() => setHistory(true)} data-testid="tpl-history">
            {T("history")}
          </Btn>
          {(state.hasDraft || dirty) && (
            <Btn variant="dangerOutline" size="md" icon={<RotateCcw className="h-[16px] w-[16px]" />} onClick={askDiscard} disabled={busy !== null || (!state.hasDraft && !dirty)} data-testid="tpl-discard">
              {T("discard")}
            </Btn>
          )}
          <Btn variant="secondary" size="md" icon={<Save className="h-[16px] w-[16px]" />} onClick={() => void doSave()} busy={busy === "save"} disabled={busy !== null || !dirty} data-testid="tpl-save">
            {T("save")}
          </Btn>
          <Btn size="md" icon={<Send className="h-[16px] w-[16px]" />} onClick={askPublish} busy={busy === "publish"} disabled={busy !== null} data-testid="tpl-publish">
            {T("publish")}
          </Btn>
        </span>
      </div>

      <div className="mt-[12px] space-y-[8px]" aria-live="polite">
        {notice && (
          <div data-testid="tpl-notice">
            <Notice tone={notice.tone}>{notice.text}</Notice>
          </div>
        )}
        {issues.length > 0 && (
          <ul data-testid="tpl-issues" className="list-disc space-y-[3px] rounded-[14px] border border-[#C21C12]/15 bg-[#FFF7F7] py-[10px] pe-[14px] ps-[30px] text-[14px] font-medium text-[#B42318]">
            {issues.map((i, n) => (
              <li key={`${i.code}-${i.ref}-${n}`}>{T(`issue_${i.code}`)}</li>
            ))}
          </ul>
        )}
      </div>

      {/* Report information */}
      <div className="mt-[16px]">
        <Card title={T("infoTitle")} subtitle={T("infoSubtitle")}>
          <div className="space-y-[14px]" data-testid="tpl-info">
            <p className="text-[12.5px] text-charcoal/55">{T("arabicOptional")}</p>
            <LTextField label={T("fldTitle")} value={def.doc.title} onChange={(v) => setDoc("title", v)} testId="tpl-title" max={TLIMITS.title} invalid={issueRefs.has("doc.title")} />
            <LTextField label={T("fldDepartment")} value={def.doc.departmentName} onChange={(v) => setDoc("departmentName", v)} testId="tpl-department" max={TLIMITS.title} />
            <LTextField label={T("fldSubtitle")} value={def.doc.subtitle} onChange={(v) => setDoc("subtitle", v)} testId="tpl-subtitle" />
            <LTextField label={T("fldIntro")} value={def.doc.intro} onChange={(v) => setDoc("intro", v)} testId="tpl-intro" multiline max={TLIMITS.text} />
            <LTextField label={T("fldInstructions")} value={def.doc.instructions} onChange={(v) => setDoc("instructions", v)} testId="tpl-instructions" multiline max={TLIMITS.text} />
            <LTextField label={T("fldBrand")} value={def.doc.brand} onChange={(v) => setDoc("brand", v)} testId="tpl-brand" max={TLIMITS.title} />
            <div className="grid gap-[10px] sm:grid-cols-3">
              {(["number", "revision", "date"] as const).map((k) => (
                <label key={k} className="block">
                  <span className="mb-[5px] block text-[13.5px] font-semibold text-charcoal">{T(k === "number" ? "fldDocNo" : k === "revision" ? "fldRevision" : "fldDate")}</span>
                  <input
                    className={`${inputClass} text-[14.5px]`}
                    dir="ltr"
                    value={def.doc[k]}
                    maxLength={TLIMITS.docField}
                    onChange={(e) => setDoc(k, e.target.value)}
                    data-testid={`tpl-doc-${k}`}
                  />
                </label>
              ))}
            </div>
          </div>
        </Card>
      </div>

      {/* Sections */}
      <div className="mt-[16px] space-y-[14px]" data-testid="tpl-sections">
        <div className="flex items-center justify-between gap-[10px]">
          <h2 className="text-[19px] font-bold text-charcoal">
            {T("sectionsTitle")}{" "}
            <span className="text-[14px] font-semibold text-charcoal/50" data-testid="tpl-counts">
              {T("counts", { sections: def.sections.length, questions: questionCount })}
            </span>
          </h2>
        </div>
        {def.sections.length === 0 && <p className="rounded-[14px] border border-dashed border-[var(--g-hairline)] p-[18px] text-center text-[14.5px] text-charcoal/55">{T("noSections")}</p>}
        {def.sections.map((s, si) => (
          <div
            key={s.id}
            data-testid={`tpl-s${si}`}
            draggable={drag?.scope === "sections" && drag.index === si}
            onDragOver={(e) => drag?.scope === "sections" && e.preventDefault()}
            onDrop={() => {
              if (drag?.scope !== "sections") return;
              mutate((d) => reorder(d.sections, drag.index, si));
              setDrag(null);
            }}
            onDragEnd={() => setDrag(null)}
          >
            <Card
              title={
                <span className="flex items-center gap-[6px]">
                  <span className="flex h-[34px] w-[26px] cursor-grab items-center justify-center text-charcoal/40" onPointerDown={() => setDrag({ scope: "sections", index: si })} aria-hidden="true" title={T("dragHandle")}>
                    <GripVertical className="h-[17px] w-[17px]" />
                  </span>
                  {T("sectionN", { n: si + 1 })}
                </span>
              }
              action={
                <span className="flex gap-[6px]">
                  <IconBtn label={T("moveUp")} onClick={() => mutate((d) => reorder(d.sections, si, si - 1))} disabled={si === 0} testId={`tpl-s${si}-up`}>
                    <ArrowUp className="h-[15px] w-[15px]" />
                  </IconBtn>
                  <IconBtn label={T("moveDown")} onClick={() => mutate((d) => reorder(d.sections, si, si + 1))} disabled={si === def.sections.length - 1} testId={`tpl-s${si}-down`}>
                    <ArrowDown className="h-[15px] w-[15px]" />
                  </IconBtn>
                  <IconBtn
                    label={T("deleteSection")}
                    danger
                    testId={`tpl-s${si}-del`}
                    onClick={() =>
                      setConfirm({
                        title: T("deleteSectionTitle"),
                        body: T("deleteSectionBody", { n: s.blocks.length }),
                        label: T("delete"),
                        danger: true,
                        run: () => (setConfirm(null), mutate((d) => d.sections.splice(si, 1))),
                      })
                    }
                  >
                    <Trash2 className="h-[15px] w-[15px]" />
                  </IconBtn>
                </span>
              }
            >
              <div className="space-y-[12px]">
                <LTextField label={T("fldSectionTitle")} value={s.title} onChange={(v) => mutate((d) => (d.sections[si].title = v))} testId={`tpl-s${si}-title`} max={TLIMITS.title} />
                {s.blocks.length === 0 && <p className="text-[14px] text-charcoal/55">{T("emptySection")}</p>}
                {s.blocks.map((b, bi) => renderBlock(s, si, b, bi))}
                {sectionBlockButtons(si)}
              </div>
            </Card>
          </div>
        ))}
        <Btn
          variant="secondary"
          icon={<Plus className="h-[16px] w-[16px]" />}
          onClick={() => mutate((d) => void (d.sections.length < TLIMITS.sections && d.sections.push({ id: newId("s"), title: lt(), blocks: [] })))}
          data-testid="tpl-add-section"
        >
          {T("addSection")}
        </Btn>
      </div>

      {/* Preview: the report as staff see it, including unsaved edits */}
      {preview && (
        <div className="fixed inset-0 z-[80] overflow-auto bg-[#E9EDF5]" role="dialog" aria-modal="true" aria-label={T("previewTitle")} data-testid="tpl-preview-layer">
          <style>{INSPECTION_PAPER_CSS}</style>
          <div className="sticky top-0 z-10 flex flex-wrap items-center gap-[10px] border-b border-[#D9DEE8] bg-white px-[16px] py-[10px] shadow-sm">
            <h2 className="text-[17px] font-bold text-charcoal">{T("previewTitle")}</h2>
            <div role="group" aria-label={T("previewLang")} className="flex gap-[6px]">
              {(["both", "en", "ar"] as const).map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => setPreviewLang(l)}
                  aria-pressed={previewLang === l}
                  data-testid={`tpl-preview-lang-${l}`}
                  className={`min-h-[38px] rounded-full border px-[14px] text-[13.5px] font-semibold ${previewLang === l ? "border-accent bg-[#EEE9FF] text-[#5B3FD1]" : "border-[var(--g-hairline)] bg-white text-charcoal/70"}`}
                >
                  {l === "both" ? T("langBoth") : l === "en" ? T("english") : T("arabic")}
                </button>
              ))}
            </div>
            <span className="text-[13px] text-charcoal/55">{dirty ? T("previewUnsaved") : T("previewHint")}</span>
            <Btn size="md" className="ms-auto" onClick={() => setPreview(false)} data-testid="tpl-preview-close">
              {t("common.close")}
            </Btn>
          </div>
          <div className="ir-stage">
            <TemplatePaper
              definition={def}
              answers={{}}
              lang={previewLang}
              preview
              testId="template-preview"
              rootId="template-preview-root"
              versionLabel={T("previewVersion", { version: state.active.version + (differsFromActive ? 1 : 0) })}
              meta={[
                { label: T("metaReportNo"), value: "#—" },
                { label: T("metaTask"), value: "#— · —" },
                { label: T("metaSubmitted"), value: "—" },
                { label: T("metaStaff"), value: T("metaStaffSample") },
              ]}
            />
          </div>
        </div>
      )}

      {history && (
        <Modal label={T("history")} onClose={() => setHistory(false)} wide>
          <ModalHeader title={T("history")} onClose={() => setHistory(false)} />
          <ul className="mt-[14px] max-h-[60vh] space-y-[8px] overflow-y-auto" data-testid="tpl-versions">
            {state.versions.map((v) => (
              <li key={v.id} data-testid={`tpl-version-${v.version}`} className="flex flex-wrap items-center gap-[8px] rounded-[12px] border border-[var(--g-hairline)] bg-white px-[12px] py-[10px]">
                <span className="font-bold text-charcoal">{T("versionN", { version: v.version })}</span>
                {v.active && <Badge tone="success">{T("activeBadge")}</Badge>}
                <span className="text-[13.5px] text-charcoal/60">
                  {T("publishedOn", { date: `${fmtDate(v.publishedAt)} ${fmtClock(v.publishedAt)}` })}
                  {v.publishedBy ? ` · ${T("publishedBy", { name: v.publishedBy })}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </Modal>
      )}

      {confirm && (
        <Modal label={confirm.title} onClose={() => setConfirm(null)}>
          <ModalHeader title={confirm.title} onClose={() => setConfirm(null)} />
          <p className="mt-[10px] text-[15px] leading-relaxed text-charcoal/75" data-testid="tpl-confirm-body">
            {confirm.body}
          </p>
          <div className="mt-[18px] flex justify-end gap-[10px]">
            <Btn variant="secondary" size="md" onClick={() => setConfirm(null)} data-testid="tpl-confirm-cancel">
              {t("common.cancel")}
            </Btn>
            <Btn variant={confirm.danger ? "danger" : "primary"} size="md" onClick={confirm.run} data-testid="tpl-confirm-ok">
              {confirm.label}
            </Btn>
          </div>
        </Modal>
      )}
    </>,
  );
}
