"use client";

import { BLK_MARK_WHITE } from "@/lib/inspectionLogo";
import { FORM_COMPANY, fmtWallDate, fmtWallTime } from "@/lib/inspectionForm";
import {
  SIGN_DATE,
  SIGN_NAME,
  cellKey,
  countBad,
  isChoice,
  optionsOf,
  textKey,
  type Answers,
  type Block,
  type LText,
  type ResponseKind,
  type ShowLang,
  type TColumn,
  type TOption,
  type TQuestion,
  type TTable,
  type TemplateDefinition,
} from "@/lib/inspectionTemplate";

/**
 * A department inspection report drawn from its TEMPLATE: the submitted report
 * (the on-screen document and the A4 printout are the same markup), the Admin
 * editor's live preview, and - with `children` slots - the shape of the staff
 * form. It reuses the paper CSS of components/InspectionReport.tsx (the same
 * `ir-*` classes), so a report made with the default template looks like the
 * original ALU-F-11 report.
 *
 * Identical in staff-app and admin-app.
 */

export interface PaperMeta {
  label: string;
  value: string;
  testId?: string;
}

export interface TemplatePaperProps {
  definition: TemplateDefinition;
  answers: Answers;
  lang?: ShowLang;
  /** The strip under the title (report no., task, submitted, staff...). */
  meta?: PaperMeta[];
  /** "Template v2" in the document line. */
  versionLabel?: string | null;
  customerSignature?: string | null;
  technicianSignature?: string | null;
  /** The Admin's preview: blank answers, a sample banner. */
  preview?: boolean;
  testId?: string;
  /** Printable root id. */
  rootId?: string;
}

/* ------------------------------ small pieces ------------------------------ */

/** A bilingual text in the chosen language(s): "English / عربي". */
export function LBi({ t, lang = "both" }: { t: LText; lang?: ShowLang }) {
  const en = t.en.trim();
  const ar = t.ar.trim();
  if (lang === "en") return <span dir="auto">{en || ar}</span>;
  if (lang === "ar")
    return (
      <span className="ar" lang="ar">
        {ar || en}
      </span>
    );
  if (en && ar)
    return (
      <>
        <span dir="auto">{en}</span>
        <span aria-hidden="true">/</span>
        <span className="ar" lang="ar">
          {ar}
        </span>
      </>
    );
  return en ? <span dir="auto">{en}</span> : <span className="ar" lang="ar">{ar}</span>;
}

const has = (t: LText) => t.en.trim() !== "" || t.ar.trim() !== "";

function Check({ on }: { on: boolean }) {
  return (
    <span className={`ir-cb ${on ? "on" : ""}`} aria-hidden="true">
      {on && (
        <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 6.4 4.8 9 10 3" />
        </svg>
      )}
    </span>
  );
}

const NAVY = "#1B305C";

/** The round mark of a chosen option: tick (good), cross (bad), dash (N/A), dot (other). */
export function OptionMark({ shown, option, label }: { shown: boolean; option: TOption; label: string }) {
  if (!shown) {
    return (
      <svg className="ir-mark" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="8" fill="none" stroke="#B5BFD4" strokeWidth="1.6" />
      </svg>
    );
  }
  const na = option.id === "na";
  const fill = option.tone === "bad" ? "#C0392B" : option.tone === "good" ? NAVY : "#6B7894";
  return (
    <svg className="ir-mark" width="20" height="20" viewBox="0 0 20 20" role="img" aria-label={`Selected: ${label}`}>
      <circle cx="10" cy="10" r="9" fill={fill} />
      {option.tone === "good" && !na && <path d="M5.5 10.4 8.6 13.4 14.5 7" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
      {option.tone === "bad" && <path d="M6.5 6.5 13.5 13.5M13.5 6.5 6.5 13.5" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" />}
      {na && <path d="M6 10h8" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" />}
      {option.tone === "neutral" && !na && <circle cx="10" cy="10" r="3.2" fill="#fff" />}
    </svg>
  );
}

const optLabel = (o: TOption, lang: ShowLang): string => (lang === "ar" ? o.label.ar || o.label.en : o.label.en || o.label.ar);

/** The answer of a question or cell, as the report shows it. */
function Value({ kind, options, value, extra, lang }: { kind: ResponseKind; options: readonly TOption[]; value: string; extra: string; lang: ShowLang }) {
  if (isChoice(kind)) {
    return (
      <div className="ir-opts">
        {options.map((o) => (
          <span className="ir-opt" key={o.id} data-selected={value === o.id ? "true" : "false"}>
            <Check on={value === o.id} /> <LBi t={o.label} lang={lang} />
            {value === o.id && o.withText && extra.trim() ? <b dir="auto">: {extra}</b> : null}
          </span>
        ))}
      </div>
    );
  }
  if (kind === "checkbox")
    return (
      <div className="ir-opts">
        <span className="ir-opt">
          <Check on={value === "1"} />
        </span>
      </div>
    );
  const shown = kind === "datetime" ? fmtWallTime(value) : kind === "date" ? fmtWallDate(value) : value;
  if (kind === "longtext")
    return (
      <div className="ir-text" dir="auto" style={{ minHeight: 24, padding: "2px 0" }}>
        {shown.trim() || <span className="ir-v empty">-</span>}
      </div>
    );
  return shown.trim() ? (
    <div className="ir-v" dir="auto">
      {shown}
    </div>
  ) : (
    <div className="ir-v empty">-</div>
  );
}

function QuestionField({ q, answers, lang }: { q: TQuestion; answers: Answers; lang: ShowLang }) {
  const options = optionsOf(q.response, q.options);
  const full = q.wide || q.response === "longtext";
  return (
    <div className={`ir-f ${full ? "full" : ""}`} data-testid={`report-answer-${q.id}`} data-report-field={q.id}>
      <div className="ir-l">
        <LBi t={q.label} lang={lang} />
      </div>
      {has(q.help) && (
        <div className="ir-help" style={{ fontSize: 12, color: "#60708F" }}>
          <LBi t={q.help} lang={lang} />
        </div>
      )}
      <div data-testid={q.id === "notes" ? "report-notes" : undefined}>
        <Value kind={q.response} options={options} value={answers[q.id] ?? ""} extra={answers[textKey(q.id)] ?? ""} lang={lang} />
      </div>
    </div>
  );
}

/** Choice columns with a few options are drawn as one mark column per option (like the original OK / Not OK / N/A). */
const expanded = (c: TColumn): boolean => isChoice(c.response) && optionsOf(c.response, c.options).length <= 4 && optionsOf(c.response, c.options).length > 0;

function TableBlock({ t, answers, lang }: { t: TTable; answers: Answers; lang: ShowLang }) {
  const pre = t.id === "checklist" ? "report" : `report-${t.id}`;
  return (
    <table className="ir-table" data-testid={t.id === "checklist" ? "report-checklist" : `report-table-${t.id}`}>
      {has(t.title) && (
        <caption>
          <LBi t={t.title} lang={lang} />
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
          <th>{has(t.rowHeader) ? <LBi t={t.rowHeader} lang={lang} /> : null}</th>
          {t.columns.flatMap((c) =>
            expanded(c)
              ? optionsOf(c.response, c.options).map((o) => (
                  <th key={`${c.id}-${o.id}`}>
                    <LBi t={o.label} lang={lang} />
                  </th>
                ))
              : [
                  <th key={c.id}>
                    <LBi t={c.label} lang={lang} />
                  </th>,
                ],
          )}
        </tr>
      </thead>
      <tbody>
        {t.rows.map((r, i) => {
          const firstChoice = t.columns.find((c) => isChoice(c.response));
          const sel = firstChoice ? (answers[cellKey(t.id, r.id, firstChoice.id)] ?? "") : "";
          const bad = t.columns.some((c) => optionsOf(c.response, c.options).find((o) => o.id === answers[cellKey(t.id, r.id, c.id)])?.tone === "bad");
          return (
            <tr key={r.id} className={bad ? "bad" : ""} data-testid={`${pre === "report" ? "report-item" : `${pre}-row`}-${r.id}`} data-status={sel}>
              {t.numbered && <td className="no">{String(i + 1).padStart(2, "0")}</td>}
              <td className="desc">
                <LBi t={r.label} lang={lang} />
              </td>
              {t.columns.flatMap((c) => {
                const v = answers[cellKey(t.id, r.id, c.id)] ?? "";
                const options = optionsOf(c.response, c.options);
                if (expanded(c)) {
                  return options.map((o) => (
                    <td className="st" key={`${c.id}-${o.id}`}>
                      <OptionMark shown={v === o.id} option={o} label={optLabel(o, "en")} />
                    </td>
                  ));
                }
                if (isChoice(c.response)) {
                  const o = options.find((x) => x.id === v);
                  return [
                    <td className="fnd" key={c.id} dir="auto">
                      {o ? optLabel(o, lang) : ""}
                    </td>,
                  ];
                }
                if (c.response === "checkbox")
                  return [
                    <td className="st" key={c.id}>
                      <Check on={v === "1"} />
                    </td>,
                  ];
                const shown = c.response === "datetime" ? fmtWallTime(v) : c.response === "date" ? fmtWallDate(v) : v;
                return [
                  <td className="fnd" key={c.id} dir="auto">
                    {shown}
                  </td>,
                ];
              })}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function SectionBlocks({ blocks, answers, lang }: { blocks: Block[]; answers: Answers; lang: ShowLang }) {
  // Consecutive questions share one box (a two-column grid); tables and notes stand alone.
  const out: React.ReactNode[] = [];
  let run: TQuestion[] = [];
  const flush = (key: string) => {
    if (run.length === 0) return;
    const items = run;
    run = [];
    out.push(
      <div className="ir-box" key={`q-${key}`}>
        <div className="ir-grid">
          {items.map((q) => (
            <QuestionField key={q.id} q={q} answers={answers} lang={lang} />
          ))}
        </div>
      </div>,
    );
  };
  for (const b of blocks) {
    if (b.type === "question") {
      run.push(b);
      continue;
    }
    flush(b.id);
    if (b.type === "table") out.push(<TableBlock key={b.id} t={b} answers={answers} lang={lang} />);
    else
      out.push(
        <p key={b.id} className="ir-note-text" style={{ margin: "8px 0", fontSize: 13.5, color: "#33456B" }} dir="auto">
          <LBi t={b.text} lang={lang} />
        </p>,
      );
  }
  flush("end");
  return <>{out}</>;
}

/* --------------------------------- paper ---------------------------------- */

export function fmtSubmittedAt(iso: string | null): string {
  if (!iso) return "-";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kuwait",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(new Date(iso))
    .replace(",", "");
}

export function TemplatePaper({
  definition: def,
  answers,
  lang = "both",
  meta = [],
  versionLabel,
  customerSignature = null,
  technicianSignature = null,
  preview = false,
  testId = "inspection-report",
  rootId = "inspection-print-root",
}: TemplatePaperProps) {
  const d = def.doc;
  const bad = countBad(def, answers);
  const hasChoiceWithTone = def.sections.some((s) =>
    s.blocks.some(
      (b) =>
        (b.type === "question" && optionsOf(b.response, b.options).some((o) => o.tone === "bad")) ||
        (b.type === "table" && b.columns.some((c) => optionsOf(c.response, c.options).some((o) => o.tone === "bad"))),
    ),
  );
  const titleEn = d.title.en.trim();
  const titleAr = d.title.ar.trim();
  const docline = [d.number && `Doc #: ${d.number}`, d.revision && `Rev.: ${d.revision}`, d.date && `Date: ${d.date}`, versionLabel].filter(Boolean) as string[];
  return (
    <div className="ir-paper" id={rootId} data-testid={testId} dir="ltr">
      <table className="ir-sheet">
        <thead>
          <tr>
            <td>
              <div className="ir-brand">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={BLK_MARK_WHITE} alt="BLK" />
                <div className="ir-brand-text">
                  {lang !== "ar" && <b>{d.brand.en}</b>}
                  {lang !== "en" && d.brand.ar && (
                    <span className="ar" lang="ar">
                      {d.brand.ar}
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
                <div className="ir-title" data-testid="report-title">
                  {lang !== "ar" && titleEn && <h1 dir="auto">{titleEn}</h1>}
                  {lang === "both" && titleEn && titleAr && (
                    <div className="ir-rule">
                      <i />
                      <i />
                    </div>
                  )}
                  {lang !== "en" && (titleAr || (lang === "ar" && titleEn)) && (
                    <h2 className="ar" lang="ar">
                      {titleAr || titleEn}
                    </h2>
                  )}
                  {has(d.departmentName) && (
                    <p style={{ margin: "6px 0 0", fontWeight: 600, color: "#2B3A5A" }} data-testid="report-department">
                      <LBi t={d.departmentName} lang={lang} />
                    </p>
                  )}
                  {has(d.subtitle) && (
                    <p style={{ margin: "4px 0 0", color: "#47587B" }} data-testid="report-subtitle">
                      <LBi t={d.subtitle} lang={lang} />
                    </p>
                  )}
                </div>
                {docline.length > 0 && (
                  <div className="ir-docline">
                    {docline.map((x) => (
                      <span key={x}>{x}</span>
                    ))}
                  </div>
                )}

                {meta.length > 0 && (
                  <div className="ir-meta" data-testid="report-meta" style={meta.length === 4 ? undefined : { gridTemplateColumns: `repeat(${Math.min(meta.length, 4)}, 1fr)` }}>
                    {meta.map((m) => (
                      <div key={m.label}>
                        <small>{m.label}</small>
                        <b data-testid={m.testId}>{m.value}</b>
                      </div>
                    ))}
                  </div>
                )}

                {(has(d.intro) || has(d.instructions)) && (
                  <div className="ir-box" style={{ borderRadius: 12, margin: "0 0 8px" }} data-testid="report-instructions">
                    {has(d.intro) && (
                      <p className="ir-text" style={{ minHeight: 0 }} dir="auto">
                        <LBi t={d.intro} lang={lang} />
                      </p>
                    )}
                    {has(d.instructions) && (
                      <p className="ir-text" style={{ minHeight: 0, fontWeight: 600 }} dir="auto">
                        <LBi t={d.instructions} lang={lang} />
                      </p>
                    )}
                  </div>
                )}

                {def.sections.map((s) => (
                  <section className="ir-sec" key={s.id} data-testid={`report-section-${s.id}`}>
                    {has(s.title) && (
                      <div className="ir-sec-h">
                        <LBi t={s.title} lang={lang} />
                      </div>
                    )}
                    <SectionBlocks blocks={s.blocks} answers={answers} lang={lang} />
                  </section>
                ))}

                {hasChoiceWithTone && (
                  <div style={{ margin: "10px 0 0" }}>
                    <span className={`ir-pill ${bad > 0 ? "bad" : "ok"}`} data-testid="report-outcome">
                      {bad > 0 ? `${bad} item${bad === 1 ? "" : "s"} Not OK` : "All items OK / N/A"}
                    </span>
                  </div>
                )}

                <section className="ir-sec" style={{ breakInside: "avoid" }} data-testid="report-signatures">
                  <div className="ir-sign">
                    <div className="ir-sig-box">
                      <div className="ir-l">
                        <span>Customer Signature</span>
                        <span aria-hidden="true">/</span>
                        <span className="ar" lang="ar">توقيع العميل</span>
                      </div>
                      <div className="ir-sig-img" data-testid="report-customer-signature">
                        {customerSignature ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={customerSignature} alt="Customer signature" />
                        ) : (
                          <span className="ir-v empty">{preview ? "" : "-"}</span>
                        )}
                      </div>
                    </div>
                    <div className="ir-sig-box">
                      <div className="ir-l">
                        <span>Technician Name</span>
                        <span aria-hidden="true">/</span>
                        <span className="ar" lang="ar">اسم الفني</span>
                      </div>
                      <div className={`ir-v ${(answers[SIGN_NAME] ?? "").trim() ? "" : "empty"}`} dir="auto">
                        {(answers[SIGN_NAME] ?? "").trim() || "-"}
                      </div>
                      <div className="ir-l" style={{ marginTop: 6 }}>
                        <span>Signature</span>
                        <span aria-hidden="true">/</span>
                        <span className="ar" lang="ar">التوقيع</span>
                      </div>
                      <div className="ir-sig-img" style={{ height: 70 }} data-testid="report-technician-signature">
                        {technicianSignature ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={technicianSignature} alt="Technician signature" />
                        ) : (
                          <span className="ir-v empty">{preview ? "" : "-"}</span>
                        )}
                      </div>
                      <div className="ir-l" style={{ marginTop: 6 }}>
                        <span>Date</span>
                        <span aria-hidden="true">/</span>
                        <span className="ar" lang="ar">التاريخ</span>
                      </div>
                      <div className={`ir-v ${answers[SIGN_DATE] ? "" : "empty"}`}>{fmtWallDate(answers[SIGN_DATE] ?? "") || "-"}</div>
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
  );
}
