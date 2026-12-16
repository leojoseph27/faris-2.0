"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { fetchInspection } from "@/lib/api";
import { InspectionViewer, type InspectionReportData } from "@/components/InspectionReport";

/**
 * The full-screen read-only Maintenance Inspection report (with Print
 * Report), opened from Attachments → Inspection Reports. Only SUBMITTED
 * reports exist: the API never returns a draft, and it decides which
 * department's reports a viewer may open (403 otherwise).
 */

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
