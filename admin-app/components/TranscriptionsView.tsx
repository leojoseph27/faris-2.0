"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileText, Loader2, Sparkles, RotateCcw, TriangleAlert } from "lucide-react";
import type { AudioRecording } from "@/lib/data";
import { startAudioProcessing, API_BASE } from "@/lib/api";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { audioName } from "@/lib/i18n";

const STATUS_KEY: Record<string, string> = {
  pending: "statuses.pending",
  uploading: "transcriptions.uploadingAudio",
  transcribing: "transcriptions.transcribing",
  language: "transcriptions.identifyingLanguage",
  translating: "transcriptions.translating",
  reporting: "transcriptions.generatingAiReport",
  completed: "statuses.completedStatus",
  failed: "statuses.failed",
};

const ACTIVE_STATUSES = ["pending", "uploading", "transcribing", "language", "translating", "reporting"];

/**
 * Complete-transcription view with per-recording Gemini processing.
 * For every recording the five views are available: Original
 * transcription (with detected language), English (UK) translation,
 * Arabic translation (RTL), and the per-recording AI report in English
 * and Arabic. Processing status is polled live; failed stages can be
 * retried (finished stages are never recomputed). Simulated output
 * (no API key configured) is always visibly marked.
 */
export default function TranscriptionsView({
  audio,
}: {
  audio: AudioRecording[];
}) {
  const { t } = useAdminI18n();
  return (
    <div className="rounded-[20px] border border-[#E7E9F1] bg-white px-[18px] py-[16px] shadow-[0_2px_10px_rgba(20,26,46,0.05)]">
      <div className="flex items-center gap-[10px]">
        <Sparkles className="h-[22px] w-[22px] text-accent" strokeWidth={2} />
        <h2 className="text-[20px] font-bold text-accent">{t("transcriptions.audioLogs")}</h2>
      </div>
      <p className="mt-[2px] text-[13px] text-charcoal/50">
        {t("transcriptions.perRecordingSubtitle")}
      </p>
      {audio.map((rec) => (
        <RecordingCard key={rec.id} rec={rec} />
      ))}
    </div>
  );
}

function RecordingCard({ rec }: { rec: AudioRecording }) {
  const { t } = useAdminI18n();
  const [processing, setProcessing] = useState(rec.processing ?? null);
  const [starting, setStarting] = useState(false);
  const [transView, setTransView] = useState<"en" | "ar">("en");
  const [origOpen, setOrigOpen] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioLogId = rec.audioLogId;

  // Poll the dedicated status endpoint while a job is active.
  const poll = useCallback(async () => {
    if (!audioLogId) return;
    try {
      // POST advances the job by one stage AND returns the current
      // status (resumable pipeline — each poll = one stage; works on
      // serverless hosting).
      const res = await fetch(`${API_BASE}/api/admin/audio-processing`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audioLogId }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        rows?: Array<{
          audio_log_id: number;
          status: string;
          stage?: string | null;
        }>;
      };
      const row = data.rows?.find((r) => r.audio_log_id === audioLogId);
      if (row && !ACTIVE_STATUSES.includes(row.status) && row.status !== "pending") {
        // Finished or failed — refresh page data once so the final views render.
        if (pollRef.current) clearInterval(pollRef.current);
        pollRef.current = null;
        setProcessing((prev) => ({
          ...(prev ?? { audioLogId }),
          audioLogId,
          status: row.status,
          stage: row.stage ?? null,
        }));
        window.location.reload();
      } else if (row) {
        setProcessing((prev) => ({
          ...(prev ?? { audioLogId }),
          audioLogId,
          status: row.status,
          stage: row.stage ?? null,
          mock: prev?.mock ?? false,
        }));
      }
    } catch {
      /* transient network error — next tick retries */
    }
  }, [audioLogId]);

  useEffect(() => {
    const st = processing?.status;
    if (st && ACTIVE_STATUSES.includes(st) && !pollRef.current) {
      pollRef.current = setInterval(poll, 3000);
      void poll();
    }
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
    };
  }, [processing?.status, poll]);

  // Auto-process recordings that have never been processed: opening the
  // report is enough — no manual "Process with AI" click needed. Only
  // fires when there is no processing state at all (completed/failed
  // recordings keep their manual retry buttons and are never re-run).
  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (!audioLogId || autoStartedRef.current) return;
    if (processing?.status === undefined || processing?.status === null) {
      autoStartedRef.current = true;
      void process();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioLogId]);

  async function process() {
    if (!audioLogId || starting) return;
    setStarting(true);
    await startAudioProcessing(audioLogId);
    setStarting(false);
    setProcessing((prev) => ({
      ...(prev ?? { audioLogId }),
      audioLogId,
      status: "uploading",
    }));
  }

  const st = processing?.status;
  const isMock = processing?.mock;

  return (
    <div className="mb-6 last:mb-0 border-b border-[#F0F2F8] pb-5 last:border-b-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-[8px]">
        <p className="text-[16px] font-bold text-charcoal">
          {audioName(rec.name, t)} —{" "}
          <bdi className="ltr-isolate">
            {Math.floor(rec.durationSec / 60)}:{String(rec.durationSec % 60).padStart(2, "0")}
          </bdi>
        </p>
        <div className="flex flex-wrap items-center gap-[8px]">
          {st === "completed" && (
            <span className="flex items-center gap-[4px] rounded-full bg-[#E9F9EE] px-[10px] py-[3px] text-[12px] font-semibold text-[#1A8F36]">
              ✓ {t("transcriptions.aiProcessed")}
              {isMock && (
                <span className="rounded-full bg-[#FFF3D6] px-[6px] py-[1px] text-[11px] font-semibold text-[#9A6B00]">
                  {t("statuses.simulated")}
                </span>
              )}
            </span>
          )}
          {st === "failed" && (
            <span className="flex items-center gap-[4px] rounded-full bg-[#FDE2E0] px-[10px] py-[3px] text-[12px] font-semibold text-[#C53030]">
              <TriangleAlert className="h-[13px] w-[13px]" /> {t("statuses.failed")}
            </span>
          )}
          {st && ACTIVE_STATUSES.includes(st) && (
            <span className="flex items-center gap-[6px] rounded-full bg-[#ECE6FF] px-[10px] py-[3px] text-[12px] font-semibold text-accent">
              <Loader2 className="h-[13px] w-[13px] animate-spin" />
              {STATUS_KEY[st] ? t(STATUS_KEY[st]) : st}
            </span>
          )}
                    {st === "failed" && (
            <button
              type="button"
              onClick={process}
              disabled={starting}
              className="flex items-center gap-[5px] rounded-full border border-[#E7E9F1] px-[10px] py-[3px] text-[12px] font-semibold text-accent transition hover:bg-[#F4F1FF] disabled:opacity-50"
            >
              <RotateCcw className="h-[13px] w-[13px]" /> {t("common.retry")}
            </button>
          )}
        </div>
      </div>

      {processing?.status === "failed" && processing.error && (
        <p className="mt-1 text-[12px] text-[#C53030]">{processing.error}</p>
      )}
      {processing?.sttProvider && (
        <p className="mt-1 text-[12px] font-semibold text-accent">
          {t("transcriptions.sttLabel")}{" "}
          {processing.sttProvider === "google-gemini"
            ? t("transcriptions.googleGemini")
            : t("transcriptions.cloudflareWhisper")}
        </p>
      )}
      {processing?.detectedLanguage && (
        <p className="mt-1 text-[12px] text-charcoal/50">
          {t("transcriptions.detectedLanguage", { language: processing.detectedLanguage })}
          {processing.multiLanguage ? ` ${t("transcriptions.multipleLanguages")}` : ""}
        </p>
      )}

      {/* View Original Transcription — collapsible; shows the verbatim
          transcript in the detected language. */}
      <button
        type="button"
        onClick={() => setOrigOpen((o) => !o)}
        aria-expanded={origOpen}
        className="mt-2 flex items-center gap-[6px] rounded-full border border-[#E7E9F1] px-[12px] py-[5px] text-[13px] font-semibold text-accent transition hover:bg-[#F4F1FF]"
      >
        <FileText className="h-[13px] w-[13px]" />
        {origOpen ? t("transcriptions.hideOriginalTranscription") : t("transcriptions.viewOriginalTranscription")}
      </button>
      {origOpen && (
        <>
          <p className="mt-2 text-[13px] font-semibold uppercase tracking-wide text-charcoal/45">
            {t("transcriptions.originalTranscription")}
          </p>
          <p dir="auto" className="mt-[2px] rounded-[10px] bg-[#F7F8FC] p-[10px] text-start text-[14px] leading-relaxed text-charcoal/80">
            {rec.originalTranscript || "—"}
          </p>
        </>
      )}

      {/* Translation — English (UK) / العربية toggle, English default.
          Only the selected language renders; Arabic is RTL. */}
      <div className="mt-3 flex items-center justify-between">
        <p className="text-[13px] font-semibold uppercase tracking-wide text-charcoal/45">
          {t("transcriptions.translation")}
        </p>
        <div className="flex overflow-hidden rounded-full border border-[#E7E9F1] text-[12px] font-bold">
          <button
            type="button"
            onClick={() => setTransView("en")}
            className={`px-[12px] py-[4px] ${transView === "en" ? "bg-accent text-white" : "text-charcoal/60"}`}
          >
            {t("aiReport.englishUk")}
          </button>
          <button
            type="button"
            onClick={() => setTransView("ar")}
            className={`px-[12px] py-[4px] ${transView === "ar" ? "bg-accent text-white" : "text-charcoal/60"}`}
          >
            {t("aiReport.arabicLanguage")}
          </button>
        </div>
      </div>
      {transView === "en" ? (
        <p dir={rec.transcriptEn ? "ltr" : undefined} className="mt-[6px] rounded-[10px] bg-[#F7F8FC] p-[10px] text-start text-[14px] leading-relaxed text-charcoal/80">
          {rec.transcriptEn || t("transcriptions.englishTranslationPending")}
        </p>
      ) : rec.transcriptAr ? (
        <p
          dir="rtl"
          className="mt-[6px] rounded-[10px] bg-[#F7F8FC] p-[10px] text-[14px] leading-loose text-charcoal/80"
        >
          {rec.transcriptAr}
        </p>
      ) : (
        <p className="mt-[6px] rounded-[10px] bg-[#FFF9E8] p-[10px] text-[13px] text-[#9A6B00]">
          {t("transcriptions.arabicNotAvailable")}
        </p>
      )}

    </div>
  );
}
