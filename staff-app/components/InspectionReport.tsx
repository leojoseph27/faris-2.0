"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { BLK_MARK_WHITE } from "@/lib/inspectionLogo";
import {
  CHECKLIST,
  FORM_COMPANY,
  FORM_DOC,
  fmtWallDate,
  fmtWallTime,
  type InspectionForm,
  type ItemStatus,
} from "@/lib/inspectionForm";
import type { Answers, TemplateDefinition } from "@/lib/inspectionTemplate";
import { TemplatePaper, fmtSubmittedAt } from "@/components/InspectionTemplatePaper";

/**
 * The submitted Maintenance Inspection report: the on-screen document and the
 * A4 printout are the same markup. Used by the staff app (own report) and
 * by the Admin / Superadmin reports. Identical in staff-app and admin-app.
 *
 * `InspectionViewer` shows the report in a full-screen layer attached to
 * <body>. When printing, every other child of <body> is hidden, so only the
 * report is printed - no menus, buttons, sidebars or browser chrome of the
 * app - and the page flows over as many A4 sheets as it needs (the brand
 * header and the company footer repeat on every sheet).
 */

export interface InspectionReportData {
  id: number;
  form: InspectionForm;
  notOkCount: number;
  submittedAt: string | null;
  customerSignature: string | null;
  technicianSignature: string | null;
  staffName: string;
  departmentName?: string | null;
  task: { seq: number; scheduledDate: string; issue: string };
  /**
   * A report answered with a department template: the exact definition it was
   * started with and the answers keyed by it. Absent for a report made before
   * templates existed (drawn with `form`, the original layout).
   */
  template?: TemplateDefinition | null;
  answers?: Answers | null;
  templateVersion?: number | null;
}

const NAVY = "#1B305C";
const GOLD = "#B8923A";

const PAPER_CSS = `
.ir-layer{position:fixed;inset:0;z-index:2147483000;overflow:auto;background:#E9EDF5;-webkit-overflow-scrolling:touch}
.ir-bar{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 16px;padding-top:calc(10px + env(safe-area-inset-top,0px));padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px));background:#fff;border-bottom:1px solid #D9DEE8;box-shadow:0 1px 4px rgba(20,40,75,.08)}
.ir-bar button{min-width:44px;min-height:48px;touch-action:manipulation;border-radius:12px;padding:0 20px;font:600 15px/1 system-ui,sans-serif;cursor:pointer}
.ir-btn-ghost{border:1px solid #C9D1E3;background:#fff;color:${NAVY}}
.ir-btn-primary{border:0;background:${NAVY};color:#fff}
.ir-stage{padding:18px 12px 40px}
.ir-paper{margin:0 auto;max-width:860px;background:#fff;color:#14233F;box-shadow:0 6px 28px rgba(20,40,75,.16);border-radius:6px;overflow:hidden;font:14px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.ir-paper *{box-sizing:border-box}
.ir-sheet{width:100%;border-collapse:collapse}
.ir-sheet>thead>tr>td,.ir-sheet>tbody>tr>td,.ir-sheet>tfoot>tr>td{padding:0}
.ir-brand{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 26px;background:${NAVY};color:#fff;border-bottom:3px solid ${GOLD}}
.ir-brand img{height:44px;width:auto;display:block}
.ir-brand-text{text-align:end;line-height:1.25}
.ir-brand-text b{display:block;font-size:15px;font-weight:600;letter-spacing:.01em}
.ir-brand-text span{display:block;font-size:14px;opacity:.92}
.ir-body{padding:18px 26px 8px}
.ir-title{text-align:center;margin:2px 0 12px}
.ir-title h1{margin:0;font-size:21px;line-height:1.2;color:${NAVY};letter-spacing:.01em}
.ir-title h2{margin:6px 0 0;font-size:21px;line-height:1.3;color:${NAVY};font-weight:700}
.ir-rule{display:flex;align-items:center;gap:10px;margin:8px 0}
.ir-rule i{flex:1;height:1px;background:${GOLD}}
.ir-docline{display:flex;justify-content:center;flex-wrap:wrap;gap:6px 0;border:1px solid #D2D9E8;border-radius:999px;padding:6px 8px;font-size:13px;color:#2B3A5A;margin:8px auto 14px;max-width:560px}
.ir-docline span{padding:0 16px;border-inline-start:1px solid #D2D9E8}
.ir-docline span:first-child{border-inline-start:0}
.ir-meta{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:0 0 12px}
.ir-meta div{border:1px solid #DDE3EF;border-radius:8px;padding:6px 10px;background:#F7F9FD}
.ir-meta small{display:block;font-size:10.5px;letter-spacing:.04em;text-transform:uppercase;color:#60708F}
.ir-meta b{display:block;font-size:13px;overflow-wrap:anywhere}
.ir-sec{margin:12px 0 0;break-inside:avoid}
.ir-sec-h{display:inline-flex;gap:10px;align-items:center;background:${NAVY};color:#fff;font-weight:700;font-size:14px;padding:6px 18px;border-radius:10px 10px 0 0}
.ir-sec-h span.ar{font-weight:600}
.ir-box{border:1px solid #C9D1E3;border-radius:0 12px 12px 12px;padding:4px 12px}
.ir-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 24px}
.ir-f{display:flex;flex-direction:column;gap:2px;padding:7px 0;border-bottom:1px solid #EDF0F6;min-width:0}
.ir-f:last-child{border-bottom:0}
.ir-f.full{grid-column:1/-1}
.ir-l{font-size:12px;color:#47587B;font-weight:600;display:flex;gap:6px;flex-wrap:wrap}
.ir-v{font-size:14px;font-weight:600;overflow-wrap:anywhere;min-height:18px}
.ir-v.empty{color:#9AA6BF;font-weight:400}
.ar{font-family:var(--font-ar),"Noto Sans Arabic","Segoe UI",Tahoma,Arial,sans-serif;direction:rtl;unicode-bidi:isolate}
.ir-opts{display:flex;flex-wrap:wrap;gap:4px 18px}
.ir-opt{display:inline-flex;align-items:center;gap:6px;font-size:13.5px}
.ir-cb{width:15px;height:15px;border:1.6px solid #6B7894;border-radius:3px;display:inline-flex;align-items:center;justify-content:center;flex:none}
.ir-cb.on{background:${NAVY};border-color:${NAVY}}
.ir-table{width:100%;border-collapse:collapse;margin-top:12px;font-size:13px}
.ir-table caption{caption-side:top;background:${NAVY};color:#fff;font-weight:700;padding:8px 12px;border-radius:12px 12px 0 0;text-align:center;font-size:14px}
.ir-table th{background:#E6EBF5;color:${NAVY};font-size:12px;padding:6px 6px;border:1px solid #C9D1E3;text-align:center}
.ir-table td{border:1px solid #D2D9E8;padding:6px 8px;vertical-align:middle}
.ir-table tr{break-inside:avoid}
.ir-table .no{text-align:center;font-weight:700;width:38px}
.ir-table .st{text-align:center;width:54px}
.ir-table .desc small{display:block;margin-top:1px;color:#33456B}
.ir-table tr.bad td{background:#FDECEA}
.ir-table tr.bad td.no{box-shadow:inset 4px 0 0 #C0392B}
.ir-table .fnd{min-width:150px;overflow-wrap:anywhere}
.ir-mark{display:inline-block;vertical-align:middle}
.ir-pill{display:inline-block;border-radius:999px;padding:2px 12px;font-weight:700;font-size:12.5px}
.ir-pill.ok{background:#E3F6EA;color:#14703A}
.ir-pill.bad{background:#FDECEA;color:#B42318}
.ir-text{white-space:pre-wrap;overflow-wrap:anywhere;min-height:38px;font-size:14px;padding:8px 2px}
.ir-sign{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-top:2px}
.ir-sig-box{border:1px solid #C9D1E3;border-radius:12px;padding:8px 12px 10px;break-inside:avoid}
.ir-sig-img{height:110px;border:1px dashed #AEB8CF;border-radius:10px;display:flex;align-items:center;justify-content:center;background:#fff;margin-top:6px}
.ir-sig-img img{max-height:100%;max-width:100%;object-fit:contain}
.ir-foot{margin-top:18px;background:${NAVY};color:#fff;padding:12px 26px;display:grid;grid-template-columns:1fr auto 1fr;gap:16px;align-items:center;font-size:11.5px;line-height:1.45;border-top:3px solid ${GOLD}}
.ir-foot .mid{text-align:center}
.ir-foot .end{text-align:end}
@media (max-width:640px){
 .ir-body{padding:14px 12px 6px}.ir-brand{padding:12px 14px}.ir-foot{grid-template-columns:1fr;text-align:center;padding:12px 14px}.ir-foot .end{text-align:center}
 .ir-grid{grid-template-columns:1fr}.ir-meta{grid-template-columns:1fr 1fr}.ir-sign{grid-template-columns:1fr}
 .ir-title h1,.ir-title h2{font-size:17px}.ir-docline span{padding:0 10px}
 .ir-table{font-size:12px}.ir-table .st{width:42px}
}
`;

const EDIT_CSS = `
/* Interactive form: the same paper, with controls where the report shows values. */
.ir-edit-page{min-height:100dvh;background:#E9EDF5;padding-bottom:40px}
.ir-edit-page .ir-bar{gap:10px}
.ir-save{min-width:0;text-align:end;font:500 13px/1.3 system-ui,sans-serif;color:#47587B}
.ir-save[data-state=offline],.ir-save[data-state=error]{color:#B54708}
.ir-paper.ir-edit{max-width:1000px}
.ir-edit .ir-sheet{table-layout:fixed}
.ir-edit .ir-sheet>tbody>tr>td,.ir-edit .ir-sheet>thead>tr>td,.ir-edit .ir-sheet>tfoot>tr>td{min-width:0}
.ir-edit .ir-l{align-items:baseline}
.ir-req{color:#C0392B;margin-inline-start:3px}
.ir-err{margin-top:4px;font-size:13px;font-weight:600;color:#C0392B}
.ir-in{display:block;width:100%;min-height:46px;border:1px solid #C9D1E3;border-radius:10px;padding:0 12px;background:#fff;color:#14233F;font:600 15px/1.25 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;outline:none;transition:border-color .15s,box-shadow .15s}
.ir-in::placeholder{color:#8A96AF;font-weight:400}
.ir-in:focus{border-color:${NAVY};box-shadow:0 0 0 3px rgba(27,48,92,.18)}
.ir-in[aria-invalid=true]{border-color:#C0392B}
textarea.ir-in{padding:10px 12px;resize:vertical;min-height:96px;font-weight:500}
.ir-pick{position:relative;display:inline-flex;align-items:center;gap:8px;min-height:44px;padding:0 14px;border:1px solid #C9D1E3;border-radius:10px;background:#fff;font-size:13.5px;cursor:pointer;transition:border-color .15s,background .15s}
.ir-pick.on{border-color:${NAVY};background:#EEF2FB;font-weight:600}
.ir-pick input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
.ir-pick:focus-within{box-shadow:0 0 0 3px rgba(27,48,92,.22)}
.ir-opts.stack{flex-direction:column;align-items:stretch;gap:6px}
.ir-tscroll{overflow-x:auto;-webkit-overflow-scrolling:touch;margin-top:12px}
.ir-edit .ir-table{margin-top:0;min-width:620px}
.ir-edit .ir-table .st{width:62px;padding:0;position:relative}
.ir-stcell{position:relative;display:flex;align-items:center;justify-content:center;min-height:52px;cursor:pointer}
.ir-stcell input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
.ir-stcell:focus-within{outline:2px solid ${NAVY};outline-offset:-3px;border-radius:6px}
.ir-edit .ir-table .fnd{min-width:200px;padding:5px 6px}
.ir-edit .ir-table .fnd .ir-in{min-height:42px;font-size:13.5px;font-weight:400}
.ir-edit .ir-table td.fnd .ir-err{margin-top:3px}
.ir-note{margin:10px 0 0;font-size:13.5px;font-weight:600;color:#47587B}
.ir-note.bad{color:#B42318}
.ir-edit .ir-sig-box .ir-f{padding:6px 0;border-bottom:0}
/* Side by side, the customer's pad takes the height the technician's box needs, so both boxes are filled. */
.ir-edit .ir-sig-fill{display:flex;flex-direction:column}
.ir-edit .ir-sig-fill>[data-testid=customer-signature]{flex:1 1 auto}
.ir-edit .ir-sig-fill>[data-testid=customer-signature]>div:first-child{flex:1 1 auto;height:auto!important;min-height:200px}
.ir-submit-wrap{max-width:1000px;margin:18px auto 0;padding:0 12px}
.ir-submit{display:flex;align-items:center;justify-content:center;gap:12px;width:100%;min-height:64px;border:0;border-bottom:4px solid ${GOLD};border-radius:14px;background:${NAVY};color:#fff;font:800 19px/1 system-ui,sans-serif;letter-spacing:.05em;cursor:pointer;box-shadow:0 4px 14px rgba(27,48,92,.25)}
.ir-submit:active{transform:scale(.99)}
.ir-submit:disabled{opacity:.7}
.ir-submit .ar{font-size:18px;letter-spacing:0}
.ir-submit-msg{margin:0 0 12px;border:1px solid #F2B8B2;border-radius:12px;background:#FDECEA;padding:12px 14px;font-size:15px;font-weight:600;color:#B42318}
`;

const PRINT_CSS = `
@media print{
 @page{size:A4 portrait;margin:8mm 8mm}
 html,body{background:#fff!important;height:auto!important;overflow:visible!important}
 body>*:not(.ir-portal){display:none!important}
 .ir-portal,.ir-portal *{visibility:visible!important}
 .ir-layer{position:static!important;inset:auto!important;overflow:visible!important;background:#fff!important}
 .ir-bar,.no-print{display:none!important}
 .ir-stage{padding:0!important}
 .ir-paper{max-width:none!important;box-shadow:none!important;border-radius:0!important;overflow:visible!important;font-size:12px}
 .ir-sheet>thead{display:table-header-group}.ir-sheet>tfoot{display:table-footer-group}
 .ir-body{padding:10px 4mm 4px}.ir-brand{padding:8px 4mm}.ir-foot{padding:8px 4mm;margin-top:10px}
 .ir-docline{margin:6px auto 10px}.ir-meta{grid-template-columns:repeat(4,1fr)!important}
 .ir-grid{grid-template-columns:1fr 1fr!important}.ir-sign{grid-template-columns:1fr 1fr!important}
 .ir-foot{grid-template-columns:1fr auto 1fr!important}
 .ir-table td{padding:4px 6px}.ir-sig-img{height:90px}
}
`;

const CSS = PAPER_CSS + EDIT_CSS + PRINT_CSS;

function Bi({ en, ar }: { en: string; ar: string }) {
  return (
    <>
      <span>{en}</span>
      <span aria-hidden="true">/</span>
      <span className="ar" lang="ar">
        {ar}
      </span>
    </>
  );
}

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

function StatusMark({ shown, kind }: { shown: boolean; kind: ItemStatus }) {
  const label = kind === "ok" ? "OK" : kind === "not_ok" ? "Not OK" : "N/A";
  if (!shown) {
    return (
      <svg className="ir-mark" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="8" fill="none" stroke="#B5BFD4" strokeWidth="1.6" />
      </svg>
    );
  }
  const fill = kind === "ok" ? NAVY : kind === "not_ok" ? "#C0392B" : "#6B7894";
  return (
    <svg className="ir-mark" width="20" height="20" viewBox="0 0 20 20" role="img" aria-label={`Selected: ${label}`}>
      <circle cx="10" cy="10" r="9" fill={fill} />
      {kind === "ok" && <path d="M5.5 10.4 8.6 13.4 14.5 7" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
      {kind === "not_ok" && <path d="M6.5 6.5 13.5 13.5M13.5 6.5 6.5 13.5" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" />}
      {kind === "na" && <path d="M6 10h8" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" />}
    </svg>
  );
}

function Field({ en, ar, children, full }: { en: string; ar: string; children: React.ReactNode; full?: boolean }) {
  return (
    <div className={`ir-f ${full ? "full" : ""}`}>
      <div className="ir-l">
        <Bi en={en} ar={ar} />
      </div>
      {children}
    </div>
  );
}

const V = ({ v }: { v: string }) => (v.trim() ? <div className="ir-v" dir="auto">{v}</div> : <div className="ir-v empty">-</div>);

function fmtSubmitted(iso: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kuwait",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(d);
  return parts.replace(",", "");
}

const ACTION_LABEL: Record<string, { en: string; ar: string }> = {
  open: { en: "Open", ar: "مفتوح" },
  in_progress: { en: "In Progress", ar: "قيد التنفيذ" },
  completed: { en: "Completed / Closed", ar: "مكتمل أو مغلق" },
};

/** The report itself (screen and A4 print). */
export function InspectionReportView({ data }: { data: InspectionReportData }) {
  if (data.template) {
    return (
      <TemplatePaper
        definition={data.template}
        answers={data.answers ?? {}}
        versionLabel={data.templateVersion ? `Template v${data.templateVersion}` : null}
        customerSignature={data.customerSignature}
        technicianSignature={data.technicianSignature}
        meta={[
          { label: "Report No.", value: `#${data.id}` },
          { label: "Task", value: `#${data.task.seq} · ${fmtWallDate(data.task.scheduledDate)}` },
          { label: "Submitted", value: fmtSubmittedAt(data.submittedAt) },
          { label: "Staff", value: data.staffName },
        ]}
      />
    );
  }
  const f = data.form;
  const notOk = data.notOkCount;
  return (
    <div className="ir-paper" id="inspection-print-root" data-testid="inspection-report" dir="ltr">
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

                <div className="ir-meta" data-testid="report-meta">
                  <div>
                    <small>Report No.</small>
                    <b>#{data.id}</b>
                  </div>
                  <div>
                    <small>Task</small>
                    <b>
                      #{data.task.seq} · {fmtWallDate(data.task.scheduledDate)}
                    </b>
                  </div>
                  <div>
                    <small>Submitted</small>
                    <b>{fmtSubmitted(data.submittedAt)}</b>
                  </div>
                  <div>
                    <small>Staff</small>
                    <b>{data.staffName}</b>
                  </div>
                </div>

                <section className="ir-sec">
                  <div className="ir-sec-h">
                    <span>Job Information</span>
                    <span aria-hidden="true">|</span>
                    <span className="ar" lang="ar">
                      معلومات العمل
                    </span>
                  </div>
                  <div className="ir-box">
                    <div className="ir-grid">
                      <Field en="Contract No." ar="رقم العقد">
                        <V v={f.contractNo} />
                      </Field>
                      <Field en="Client" ar="العميل">
                        <V v={f.client} />
                      </Field>
                      <Field en="Location" ar="الموقع" full>
                        <V v={f.location} />
                      </Field>
                    </div>
                  </div>
                </section>

                <section className="ir-sec">
                  <div className="ir-sec-h">
                    <span>Request &amp; Service Details</span>
                    <span aria-hidden="true">|</span>
                    <span className="ar" lang="ar">
                      تفاصيل الطلب والخدمة
                    </span>
                  </div>
                  <div className="ir-box">
                    <div className="ir-grid">
                      <Field en="Request Received Date" ar="تاريخ ووقت استلام الطلب">
                        <V v={fmtWallTime(f.requestReceivedAt)} />
                      </Field>
                      <Field en="Warranty Coverage" ar="شمول الضمان">
                        <div className="ir-opts">
                          <span className="ir-opt">
                            <Check on={f.warranty === "yes"} /> <Bi en="Yes" ar="نعم" />
                          </span>
                          <span className="ir-opt">
                            <Check on={f.warranty === "no"} /> <Bi en="No" ar="لا" />
                          </span>
                        </div>
                      </Field>
                      <Field en="Request Received Via" ar="طريقة استلام طلب الصيانة">
                        <div className="ir-opts">
                          <span className="ir-opt">
                            <Check on={f.via === "phone"} /> <Bi en="Phone Call" ar="اتصال هاتفي" />
                          </span>
                          <span className="ir-opt">
                            <Check on={f.via === "email"} /> <Bi en="Email" ar="البريد الإلكتروني" />
                          </span>
                          <span className="ir-opt">
                            <Check on={f.via === "other"} /> <Bi en="Other" ar="أخرى" />
                            {f.via === "other" && f.viaOther.trim() ? <b>: {f.viaOther}</b> : null}
                          </span>
                        </div>
                      </Field>
                      <Field en="Technician" ar="الفني">
                        <V v={f.technician} />
                      </Field>
                    </div>
                  </div>
                </section>

                <table className="ir-table" data-testid="report-checklist">
                  <caption>
                    INSPECTION CHECKLIST | <span className="ar" lang="ar">قائمة الفحص</span>
                  </caption>
                  <thead>
                    <tr>
                      <th>
                        ITEM
                        <br />
                        NO.
                      </th>
                      <th>
                        DESCRIPTION | <span className="ar" lang="ar">البيان</span>
                      </th>
                      <th>
                        OK
                        <br />
                        <span className="ar" lang="ar">سليم</span>
                      </th>
                      <th>
                        Not OK
                        <br />
                        <span className="ar" lang="ar">غير سليم</span>
                      </th>
                      <th>
                        N/A
                        <br />
                        <span className="ar" lang="ar">لا ينطبق</span>
                      </th>
                      <th>
                        Condition / Findings
                        <br />
                        <span className="ar" lang="ar">الحالة / الملاحظات</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {CHECKLIST.map((it) => {
                      const a = f.items[String(it.no)];
                      const s = a?.status ?? null;
                      return (
                        <tr key={it.no} className={s === "not_ok" ? "bad" : ""} data-testid={`report-item-${it.no}`} data-status={s ?? ""}>
                          <td className="no">{String(it.no).padStart(2, "0")}</td>
                          <td className="desc">
                            {it.en} /
                            <small className="ar" lang="ar">
                              {it.ar}
                            </small>
                          </td>
                          <td className="st">
                            <StatusMark shown={s === "ok"} kind="ok" />
                          </td>
                          <td className="st">
                            <StatusMark shown={s === "not_ok"} kind="not_ok" />
                          </td>
                          <td className="st">
                            <StatusMark shown={s === "na"} kind="na" />
                          </td>
                          <td className="fnd" dir="auto">{a?.findings?.trim() ? a.findings : ""}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>

                <div style={{ margin: "10px 0 0" }}>
                  <span className={`ir-pill ${notOk > 0 ? "bad" : "ok"}`} data-testid="report-outcome">
                    {notOk > 0 ? `${notOk} item${notOk === 1 ? "" : "s"} Not OK` : "All items OK / N/A"}
                  </span>
                </div>

                <section className="ir-sec">
                  <div className="ir-sec-h">
                    <span>Action Required</span>
                    <span aria-hidden="true">|</span>
                    <span className="ar" lang="ar">
                      الإجراء المطلوب
                    </span>
                  </div>
                  <div className="ir-box">
                    <div className="ir-grid">
                      <Field en="Action Required" ar="الإجراء المطلوب" full>
                        <div className="ir-text" dir="auto" style={{ minHeight: 24, padding: "2px 0" }}>
                          {f.actionRequired.trim() || <span className="ir-v empty">-</span>}
                        </div>
                      </Field>
                      <Field en="Status" ar="الحالة">
                        <div className="ir-opts">
                          {(["open", "in_progress", "completed"] as const).map((k) => (
                            <span className="ir-opt" key={k}>
                              <Check on={f.actionStatus === k} /> <Bi en={ACTION_LABEL[k].en} ar={ACTION_LABEL[k].ar} />
                            </span>
                          ))}
                        </div>
                      </Field>
                      <Field en="Closed Date" ar="الإغلاق">
                        <V v={fmtWallDate(f.closedDate)} />
                      </Field>
                    </div>
                  </div>
                </section>

                <section className="ir-sec">
                  <div className="ir-sec-h">
                    <span>Additional Notes</span>
                    <span aria-hidden="true">/</span>
                    <span className="ar" lang="ar">
                      ملاحظات إضافية
                    </span>
                  </div>
                  <div className="ir-box">
                    <div className="ir-text" dir="auto" data-testid="report-notes">
                      {f.notes.trim() || <span className="ir-v empty">-</span>}
                    </div>
                  </div>
                </section>

                <section className="ir-sec" style={{ breakInside: "avoid" }}>
                  <div className="ir-sign">
                    <div className="ir-sig-box">
                      <div className="ir-l">
                        <Bi en="Customer Signature" ar="توقيع العميل" />
                      </div>
                      <div className="ir-sig-img" data-testid="report-customer-signature">
                        {data.customerSignature ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={data.customerSignature} alt="Customer signature" />
                        ) : (
                          <span className="ir-v empty">-</span>
                        )}
                      </div>
                    </div>
                    <div className="ir-sig-box">
                      <div className="ir-l">
                        <Bi en="Technician Name" ar="اسم الفني" />
                      </div>
                      <V v={f.technicianSignName || f.technician} />
                      <div className="ir-l" style={{ marginTop: 6 }}>
                        <Bi en="Signature" ar="التوقيع" />
                      </div>
                      <div className="ir-sig-img" style={{ height: 70 }} data-testid="report-technician-signature">
                        {data.technicianSignature ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={data.technicianSignature} alt="Technician signature" />
                        ) : (
                          <span className="ir-v empty">-</span>
                        )}
                      </div>
                      <div className="ir-l" style={{ marginTop: 6 }}>
                        <Bi en="Date" ar="التاريخ" />
                      </div>
                      <V v={fmtWallDate(f.technicianSignDate)} />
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

/**
 * Full-screen viewer for a report: toolbar (Back, Print Report) and the
 * document. Attached to <body> so printing can isolate it.
 */
export function InspectionViewer({
  data,
  onClose,
  closeLabel = "Back",
}: {
  data: InspectionReportData;
  onClose: () => void;
  closeLabel?: string;
}) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const el = document.createElement("div");
    el.className = "ir-portal";
    document.body.appendChild(el);
    setHost(el);
    // The page behind must not scroll under the layer.
    const prev = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = prev;
      el.remove();
    };
  }, []);
  if (!host) return null;
  return createPortal(
    <div className="ir-layer" role="dialog" aria-modal="true" aria-label="Maintenance inspection report">
      <style>{CSS}</style>
      <div className="ir-bar no-print">
        <button type="button" className="ir-btn-ghost" onClick={onClose} data-testid="report-back">
          ← {closeLabel}
        </button>
        <button type="button" className="ir-btn-primary" onClick={() => window.print()} data-testid="report-print">
          Print Report
        </button>
      </div>
      <div className="ir-stage">
        <InspectionReportView data={data} />
      </div>
    </div>,
    host,
  );
}

export { CSS as INSPECTION_REPORT_CSS, PAPER_CSS as INSPECTION_PAPER_CSS, EDIT_CSS as INSPECTION_EDIT_CSS, Bi, Check, StatusMark, ACTION_LABEL };
