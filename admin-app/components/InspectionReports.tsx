"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ClipboardCheck, Eye, Loader2 } from "lucide-react";
import { fetchInspection, fetchInspections, inspectionsKey, type InspectionSummary } from "@/lib/api";
import { peek } from "@/lib/apiCache";
import { outcomeOf } from "@/lib/inspectionForm";
import { fmtClock, fmtDate } from "@/lib/data";
import { InspectionViewer, type InspectionReportData } from "@/components/InspectionReport";

/**
 * Maintenance Inspection reports inside the Reports workspace.
 *
 * Only SUBMITTED reports exist here - the API never returns a draft. Which
 * reports a viewer may see is decided by the backend (a Department Admin: own
 * department; Superadmin: all, or the department chosen in the shell).
 */

/** The submitted reports of one staff member, as a table of rows. */
export function InspectionReportsPanel({
  staffId,
  ticketId,
  departmentId,
  showDepartment,
  onOpen,
  refreshKey = 0,
}: {
  staffId: number;
  /** Only the report of this task (the single-task view). */
  ticketId?: number | null;
  departmentId?: number | null;
  showDepartment?: boolean;
  onOpen: (inspectionId: number) => void;
  refreshKey?: number;
}) {
  const [all, setAll] = useState<InspectionSummary[] | null>(() => peek<InspectionSummary[]>(inspectionsKey(departmentId)) ?? null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    fetchInspections(departmentId)
      .then((rows) => setAll(rows))
      .catch(() => setFailed(true));
  }, [departmentId]);
  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const rows = useMemo(() => (all ?? []).filter((r) => r.staffId === staffId && (ticketId == null || r.ticketId === ticketId)), [all, staffId, ticketId]);

  if (all === null && !failed) {
    return (
      <div data-testid="inspection-panel" data-state="loading" className="mt-[14px] flex items-center gap-[8px] text-[13px] text-charcoal/50">
        <Loader2 className="h-[15px] w-[15px] animate-spin" /> Loading inspection reports…
      </div>
    );
  }
  if (failed && all === null) {
    return (
      <div data-testid="inspection-panel" data-state="error" className="mt-[14px] flex items-center gap-[10px] text-[13px] text-charcoal/55">
        Inspection reports could not be loaded.
        <button type="button" onClick={load} className="font-semibold text-accent hover:underline">
          Retry
        </button>
      </div>
    );
  }
  if (rows.length === 0) return null;

  return (
    <section data-testid="inspection-panel" data-state="ready" className="mt-[14px]" aria-label="Inspection reports">
      <h3 className="mb-[8px] flex items-center gap-[8px] text-[14px] font-bold text-charcoal">
        <ClipboardCheck className="h-[16px] w-[16px] text-[#1B305C]" strokeWidth={2.2} />
        Maintenance inspection reports
        <span className="rounded-full bg-[#1B305C]/[0.08] px-[8px] py-[1px] text-[12px] font-semibold text-[#1B305C]">{rows.length}</span>
      </h3>
      <div className="overflow-x-auto rounded-[14px] border border-[var(--g-hairline)] bg-white/70">
        <table className="w-full min-w-[860px] border-collapse text-start text-[13px]">
          <thead>
            <tr className="bg-[#1B305C]/[0.05] text-[11.5px] font-bold uppercase tracking-[0.04em] text-charcoal/60">
              {["Contract No.", "Client", "Location", "Staff", "Task", "Submitted", "Inspection", "Not OK", "Report", ""].map((h, i) => (
                <th key={i} scope="col" className="px-[10px] py-[8px] text-start">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const attention = outcomeOf(r.notOkCount) === "attention";
              return (
                <tr key={r.id} data-testid={`inspection-row-${r.id}`} className="border-t border-[var(--g-hairline)] align-top">
                  <td className="px-[10px] py-[9px] font-semibold text-charcoal">{r.contractNo}</td>
                  <td className="px-[10px] py-[9px]">{r.client}</td>
                  <td className="max-w-[240px] px-[10px] py-[9px] text-charcoal/75">{r.location}</td>
                  <td className="px-[10px] py-[9px]">
                    {r.staffName}
                    {showDepartment && r.departmentName ? <span className="block text-[11.5px] text-charcoal/50">{r.departmentName}</span> : null}
                  </td>
                  <td className="whitespace-nowrap px-[10px] py-[9px]">
                    #{r.taskSeq} · {fmtDate(`${r.taskDate}T12:00:00Z`)}
                  </td>
                  <td className="whitespace-nowrap px-[10px] py-[9px]">
                    {fmtDate(r.submittedAt)}, {fmtClock(r.submittedAt)}
                  </td>
                  <td className="px-[10px] py-[9px]">
                    <span
                      data-testid={`inspection-outcome-${r.id}`}
                      className={`inline-block whitespace-nowrap rounded-full px-[9px] py-[2px] text-[12px] font-semibold ring-1 ring-inset ${
                        attention ? "bg-[#FDECEA] text-[#B3261E] ring-[#B3261E]/20" : "bg-[#E3F6EA] text-[#13773A] ring-[#15803D]/15"
                      }`}
                    >
                      {attention ? "Needs attention" : "All OK"}
                    </span>
                  </td>
                  <td className="px-[10px] py-[9px] font-semibold tabular-nums" data-testid={`inspection-notok-${r.id}`}>
                    {r.notOkCount}
                  </td>
                  <td className="px-[10px] py-[9px]">
                    <span className="inline-block rounded-full bg-[#1B305C]/[0.08] px-[9px] py-[2px] text-[12px] font-semibold text-[#1B305C]">Completed</span>
                  </td>
                  <td className="px-[10px] py-[7px]">
                    <button
                      type="button"
                      data-testid={`inspection-view-${r.id}`}
                      onClick={() => onOpen(r.id)}
                      className="inline-flex h-[34px] items-center gap-[6px] rounded-[10px] border border-[#C9D1E3] bg-white px-[12px] text-[13px] font-semibold text-[#1B305C] transition hover:bg-[#F3F6FC]"
                    >
                      <Eye className="h-[15px] w-[15px]" strokeWidth={2.2} /> View
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Loads one submitted report and shows it full screen, with Print Report. */
export function InspectionOverlay({ inspectionId, onClose }: { inspectionId: number; onClose: () => void }) {
  const [data, setData] = useState<InspectionReportData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    fetchInspection(inspectionId)
      .then((d) => live && setData(d))
      .catch((e: unknown) => {
        if (!live) return;
        const status = (e as { status?: number }).status;
        setError(
          status === 403
            ? "You do not have access to this report."
            : status === 404
              ? "This report is not available."
              : "The report could not be loaded.",
        );
      });
    return () => {
      live = false;
    };
  }, [inspectionId]);

  if (data) return <InspectionViewer data={data} onClose={onClose} />;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[#14182E]/40 p-[16px]">
      <div data-testid="inspection-overlay-state" className="w-full max-w-[380px] rounded-[18px] bg-white p-[22px] text-center shadow-xl">
        {error ? (
          <>
            <p data-testid="inspection-error" className="text-[15px] font-semibold text-charcoal">
              {error}
            </p>
            <button type="button" onClick={onClose} className="btn btn-md btn-primary mt-[14px]">
              Back
            </button>
          </>
        ) : (
          <p className="flex items-center justify-center gap-[8px] text-[14px] text-charcoal/60">
            <Loader2 className="h-[16px] w-[16px] animate-spin" /> Loading report…
          </p>
        )}
      </div>
    </div>
  );
}
