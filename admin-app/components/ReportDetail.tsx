"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Building2,
  CalendarDays,
  CheckCircle2,
  CircleStop,
  Loader2,
  WifiOff,
} from "lucide-react";
import {
  fmtClock,
  fmtDate,
  fmtDurLong,
  type Report,
} from "@/lib/data";
import { ApiError, stopTask, type StoppedTask } from "@/lib/api";
import { Btn, Modal, ModalHeader, Notice } from "@/components/super/SuperUI";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import LocationsCard from "./LocationsCard";
import AttachmentsCard from "./AttachmentsCard";
import TranscriptionsView from "./TranscriptionsView";
import TaskAudioSummary from "./TaskAudioSummary";

/**
 * ConnectivityCard is temporarily hidden per request — the connectivity
 * period list no longer renders on the report detail page. Restore by
 * re-adding the <ConnectivityCard /> block in the left column below.
 */

/** What became of the last Stop Task attempt, for the report it was made on. */
type StopOutcome =
  | { reportId: string; task: StoppedTask }
  | { reportId: string; alreadyEnded: true };

/** Details workspace for the selected report (two-column layout). */
/** `onRefresh` reloads the report's data in place (after summary generation or a stop). */
export default function ReportDetail({
  report,
  onBack,
  onRefresh,
  departmentName,
  canStopTask = false,
  showDeviceStatus = true,
}: {
  report: Report;
  onBack: () => void;
  onRefresh?: () => void;
  /**
   * Department the task was performed in. Only the Superadmin view passes
   * it; a Department Admin always sees their own department.
   */
  departmentName?: string | null;
  /**
   * Offers "Stop Task" on a running report. Only the Superadmin view
   * passes it; the server refuses the call from anyone else as well.
   */
  canStopTask?: boolean;
  /** Shows the live offline badge. Off on the Superadmin Reports page. */
  showDeviceStatus?: boolean;
}) {
  const { t } = useAdminI18n();
  const taskId = Number(report.id.replace("task-", ""));
  const running = report.status === "active";
  const taskLabel = report.taskNumber ? t("reports.taskHashLabel", { seq: report.taskNumber }) : `Task-${taskId}`;

  const [confirmStop, setConfirmStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  const stoppingRef = useRef(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<StopOutcome | null>(null);

  // The task ended while the dialog was open (the staff member ended it,
  // or it was stopped elsewhere): nothing is left to confirm — say so
  // and reload the report's real end.
  useEffect(() => {
    if (!confirmStop || running) return;
    setConfirmStop(false);
    setOutcome({ reportId: report.id, alreadyEnded: true });
    onRefresh?.();
  }, [confirmStop, running, report.id, onRefresh]);

  async function confirmStopTask() {
    // One request at a time: a second click is ignored until this one settles.
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    setStopping(true);
    setStopError(null);
    try {
      const res = await stopTask(taskId);
      setConfirmStop(false);
      setOutcome({ reportId: report.id, task: res.task });
      onRefresh?.();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        // It had already ended when the stop arrived: that end stands.
        setConfirmStop(false);
        setOutcome({ reportId: report.id, alreadyEnded: true });
        onRefresh?.();
      } else {
        setStopError(
          err instanceof ApiError ? err.message : t("reports.couldNotReachServerTryAgain"),
        );
      }
    } finally {
      stoppingRef.current = false;
      setStopping(false);
    }
  }

  const lastOutcome = outcome?.reportId === report.id ? outcome : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-[16px]">
      {/* Detail header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-[16px]">
          <button
            type="button"
            aria-label={t("common.back")}
            onClick={onBack}
            className="flex h-[42px] w-[42px] items-center justify-center rounded-full border border-[#E4E6F0] bg-white text-charcoal shadow-[0_1px_4px_rgba(30,41,82,0.06)] transition hover:border-[#c9cdda]"
          >
            <ArrowLeft className="rtl-flip h-[20px] w-[20px]" strokeWidth={2.2} />
          </button>
          <h2 className="text-[24px] font-bold text-charcoal">{t("reports.report")}</h2>
        </div>
      </div>

      {/* Staff info card — badges wrap below the name on mobile */}
      <div className="flex flex-wrap items-center justify-between gap-[12px] rounded-[20px] border border-[#E7E9F1] bg-white px-[18px] py-[14px] shadow-[0_2px_10px_rgba(20,26,46,0.05)]">
        <div className="flex min-w-0 items-center gap-[18px]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {/* Staff photo hidden per request — initial badge only. */}
          <span className="flex h-[76px] w-[76px] shrink-0 items-center justify-center rounded-[14px] bg-[#ECEEF6] text-[24px] font-bold text-charcoal/50">
            {report.staffName.slice(0, 1)}
          </span>
          <div>
            <p className="text-[24px] font-bold leading-tight text-charcoal">
              {report.staffName}
            </p>
            {report.taskNumber && (
              <p className="mt-[2px] text-[15px] font-bold text-accent">
                {t("reports.ticketSeq", { seq: report.taskNumber })}
              </p>
            )}
            {departmentName && (
              <p
                data-testid="report-department"
                className="mt-[4px] inline-flex items-center gap-[6px] rounded-full bg-[#EEF0F6] px-[10px] py-[2px] text-[13px] font-semibold text-charcoal/70"
              >
                <Building2 className="h-[13px] w-[13px]" strokeWidth={2.2} />
                {departmentName}
              </p>
            )}
            <p className="mt-[4px] flex items-center gap-[7px] text-[16px] text-charcoal/70">
              <CalendarDays className="h-[17px] w-[17px]" strokeWidth={2} />
              {t("common.dateAtTime", { date: fmtDate(report.startedAt), time: fmtClock(report.startedAt) })} ·{" "}
              {fmtDurLong(report.durationSec)}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-[10px]">
          {showDeviceStatus && running && report.isOffline && (
            <span className="flex items-center gap-[8px] rounded-full bg-[#B42318] px-[16px] py-[9px] text-[15px] font-bold text-white">
              <WifiOff className="h-[18px] w-[18px]" strokeWidth={2.2} />
              {t("reports.offline")}
              {report.offlineForSecs ? ` · ${fmtDurLong(report.offlineForSecs)}` : ""}
            </span>
          )}
          <span
            className={`flex items-center gap-[8px] rounded-full px-[16px] py-[9px] text-[15px] font-bold ${
              report.status === "completed"
                ? "bg-[#E9F9EE] text-[#1A8F36]"
                : "bg-[#ECE6FF] text-[#7C5CFF]"
            }`}
          >
            {report.status === "completed" ? (
              <>
                <CheckCircle2 className="h-[18px] w-[18px]" strokeWidth={2.2} />
                {t("reports.reportCompleted")}
              </>
            ) : (
              <>
                <Loader2 className="h-[18px] w-[18px] animate-spin" />
                {t("reports.taskActive")}
              </>
            )}
          </span>
          {report.endedByAdmin && (
            <span
              data-testid="report-stopped-by-admin"
              className="flex items-center gap-[8px] rounded-full bg-[#FDEBC8] px-[16px] py-[9px] text-[15px] font-bold text-[#B45309]"
            >
              <CircleStop className="h-[18px] w-[18px]" strokeWidth={2.2} />
              {t("reports.stoppedBySuperadmin")}
            </span>
          )}
          {/* Running task only: end it from here. The dialog names who and what. */}
          {canStopTask && running && (
            <Btn
              variant="dangerOutline"
              size="md"
              icon={<CircleStop className="h-[17px] w-[17px]" strokeWidth={2.2} />}
              onClick={() => {
                setStopError(null);
                setConfirmStop(true);
              }}
              data-testid="stop-task"
            >
              {t("reports.stopTask")}
            </Btn>
          )}
        </div>
      </div>

      {lastOutcome && (
        <div data-testid="stop-task-outcome">
          <Notice tone={"task" in lastOutcome ? "success" : "info"}>
            {"task" in lastOutcome
              ? t("reports.taskStoppedSuccess", {
                  label: taskLabel,
                  time: fmtClock(lastOutcome.task.endedAt),
                  duration: fmtDurLong(lastOutcome.task.durationSec),
                })
              : t("reports.taskAlreadyEnded")}
          </Notice>
        </div>
      )}

      {/* Two-column workspace */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-[16px] xl:grid-cols-[minmax(0,1fr)_minmax(0,0.92fr)]">
        <div className="flex min-h-0 flex-col gap-[16px] overflow-y-auto pe-1">
          <LocationsCard
            start={report.startLocation}
            end={report.endLocation}
            endTime={report.endedAt ? fmtClock(report.endedAt) : undefined}
            endNote={
              report.endedByAdmin
                ? t("reports.staffDetailNotRecorded")
                : undefined
            }
          />
          {/* Connectivity card hidden per request — see note above. */}
          <AttachmentsCard media={report.media} audio={report.audio} />
        </div>
        <div className="flex min-h-0 flex-col gap-[16px] overflow-y-auto pe-1">
          {/* Recording details + per-recording AI summaries. */}
          <TranscriptionsView audio={report.audio} />
          {/* Combined summary across ALL recordings of this task. */}
          <TaskAudioSummary
            taskId={taskId}
            sections={report.aiSections}
            audioCount={report.audio.length}
            onGenerated={onRefresh}
          />
        </div>
      </div>

      {confirmStop && running && (
        <Modal label={t("reports.stopTask")} onClose={() => setConfirmStop(false)} busy={stopping}>
          <ModalHeader title={t("reports.stopThisTaskTitle")} onClose={() => setConfirmStop(false)} busy={stopping} />
          <div className="mt-[18px] space-y-[16px]">
            <p className="text-[15px] leading-relaxed text-charcoal">
              {t("reports.stopTaskExplanation")}
            </p>
            <div className="space-y-[10px] rounded-[16px] border border-[#E7E9F1] bg-[#F7F8FC] p-[16px] text-[15px]">
              <div className="flex items-start justify-between gap-[16px]">
                <span className="text-charcoal/55">{t("common.staffMember")}</span>
                <span data-testid="stop-task-staff" className="font-bold text-charcoal">
                  {report.staffName}
                </span>
              </div>
              <div className="flex items-start justify-between gap-[16px]">
                <span className="text-charcoal/55">{t("reports.taskNumberHeading")}</span>
                <span data-testid="stop-task-number" className="font-bold text-charcoal">
                  {report.taskNumber ? t("reports.ticketSeq", { seq: report.taskNumber }) : "—"}
                </span>
              </div>
              <div className="flex items-start justify-between gap-[16px]">
                <span className="text-charcoal/55">{t("reports.startedHeading")}</span>
                <span className="text-end font-bold text-charcoal">
                  {t("common.dateAtTime", { date: fmtDate(report.startedAt), time: fmtClock(report.startedAt) })}
                  <span className="block font-semibold text-charcoal/60">
                    {t("reports.runningFor", { duration: fmtDurLong(report.durationSec) })}
                  </span>
                </span>
              </div>
            </div>
            <p className="text-[13px] leading-relaxed text-charcoal/55">
              {t("reports.uploadsKeptNote")}
            </p>
            {stopError && <Notice tone="error">{stopError}</Notice>}
            <div className="flex gap-[10px] pt-[4px]">
              <Btn
                variant="secondary"
                onClick={() => setConfirmStop(false)}
                disabled={stopping}
                autoFocus
                className="flex-1"
              >
                {t("common.cancel")}
              </Btn>
              <Btn
                variant="danger"
                busy={stopping}
                onClick={() => void confirmStopTask()}
                data-testid="confirm-stop-task"
                className="flex-1"
              >
                {t("reports.stopTask")}
              </Btn>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
