"use client";

import { useEffect, useRef, useState } from "react";
import { X, Camera, Video, Play, Check, Loader2, Paperclip, FileText } from "lucide-react";
import { useCamera, cameraErrorMessage } from "@/lib/useCamera";
import AttachmentReview, { fmtHMS } from "./AttachmentReview";
import { useI18n } from "./I18nProvider";
import FitText from "./FitText";
import type { Attachment } from "@/lib/types";
import { enqueuePendingItem, removePendingItem } from "@/lib/pendingMedia";
import type { CompressPhotoResult } from "@/lib/imageCompress";
import { DOCUMENT_ACCEPT, MAX_UPLOAD_BYTES, kindForPickedFile } from "@/lib/mediaTypes";
import { Tooltip } from "@/components/Tooltip";

export type CapturePayload = {
  blob: Blob;
  kind: "photo" | "video" | "document";
  /** Validated MIME type (a picked file may carry none). */
  mime?: string;
  /** Original name of a picked file (documents keep it). */
  fileName?: string;
  duration?: number;
  poster?: string;
  /**
   * The client upload id of this capture: persisted with the pending item,
   * sent with every upload attempt, so a retry never duplicates the row.
   */
  uploadId?: string;
  /** Photo only: compression has started (nothing is uploaded yet). */
  onCompressing?: () => void;
  /** Photo only: compression finished; `info.blob` is what gets uploaded. */
  onCompressed?: (info: CompressPhotoResult) => void;
};

/** "1.9 MB" / "640 KB" — the two sizes shown under the queue pill. */
function fmtSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

type Mode = "photo" | "video";

/**
 * Target video bitrate for a recording of the given height. Chosen for
 * H.264 (what iPhone Safari records) — the least efficient codec in use —
 * so the result is safe on every platform: comfortably sharp for faces,
 * plates, paperwork and site conditions at each size. VP8/VP9 recordings
 * (Chrome, Android, Firefox) come out at least as good at these rates.
 */
function videoBitsPerSecond(height: number): number {
  if (height >= 1440) return 6_000_000;
  if (height >= 1080) return 4_000_000;
  if (height >= 720) return 2_500_000;
  return 1_200_000;
}

/**
 * Add Attachment → live capture camera (photos + videos).
 * Every capture is handed to `onSaveCapture`, which persists it through
 * the upload pipeline and returns the stored record. Photos and videos are
 * live captures; the paperclip attaches an existing file (PDF, office
 * document, or a photo/video already on the device).
 */
export default function AttachmentCapture({
  attachments,
  onSaveCapture,
  onDelete,
  onClose,
  saving,
  taskId,
}: {
  attachments: Attachment[];
  onSaveCapture: (payload: CapturePayload & {
    onProgress?: (percent: number) => void;
  }) => Promise<Attachment | null>;
  /** The running task captures belong to (pending persistence per task). */
  taskId: number;
  onDelete: (id: string, kind?: Attachment["kind"]) => void;
  onClose: () => void;
  saving?: boolean;
}) {
  const { videoRef, status, error: cameraError, retry } = useCamera("environment");
  const ready = status === "ready";
  const failed = status === "error";
  const { t } = useI18n();
  const [mode, setMode] = useState<Mode>("photo");
  const [flash, setFlash] = useState(false);
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const [pendingPhoto, setPendingPhoto] = useState<string | null>(null);
  /** Upload queue: captures saved in the background so the user can
   *  keep shooting without waiting for each upload to finish. */
  const [uploadQueue, setUploadQueue] = useState<CapturePayload[]>([]);
  /** Upload progress (0–100) of the item currently being uploaded. */
  const [progress, setProgress] = useState<number | null>(null);
  /**
   * Compression status of the item at the head of the queue — kept apart
   * from `progress`, which is upload progress. Photos only.
   */
  const [compressing, setCompressing] = useState<{
    stage: "compressing" | "done";
    info?: CompressPhotoResult;
  } | null>(null);
  const processingRef = useRef(false);
  /** Automatic retry: up to 3 attempts per item before surfacing an error. */
  const attemptsRef = useRef(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  /** Camera+mic stream captured for recording (released on stop/unmount). */
  const recordStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const secondsRef = useRef(0);
  const posterCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      const rec = recorderRef.current;
      if (rec && (rec.state === "recording" || rec.state === "paused")) {
        rec.onstop = null; // unmount: drop the save, release hardware
        try {
          rec.stop();
        } catch {
          /* already inactive */
        }
      }
      // Release the recording's camera+mic stream (replaces the preview
      // stream on the video element while recording).
      recordStreamRef.current?.getTracks().forEach((t) => t.stop());
      recordStreamRef.current = null;
    };
  }, [videoRef]);

  /** Sequential queue worker: uploads one capture at a time, with
   *  automatic retry (3 attempts) on failure. Nothing is silently
   *  discarded — after the final failed attempt the error surfaced by
   *  onSaveCapture (parent setError) tells the user, and they can
   *  re-capture. */
  useEffect(() => {
    if (processingRef.current || uploadQueue.length === 0) return;
    processingRef.current = true;
    const payload = uploadQueue[0];
    void (async () => {
      setCompressing(null);
      const saved = await onSaveCapture({
        ...payload,
        onProgress: (percent) => setProgress(percent),
        onCompressing: () => setCompressing({ stage: "compressing" }),
        onCompressed: (info) => setCompressing({ stage: "done", info }),
      });
      processingRef.current = false;
      setProgress(null);
      if (saved) {
        attemptsRef.current = 0;
        if (payload.uploadId) void removePendingItem(payload.uploadId).catch(() => undefined);
        setUploadQueue((q) => q.slice(1));
      } else if (attemptsRef.current < 2) {
        attemptsRef.current += 1;
        // Requeue at the tail so other captures aren't blocked by a
        // flaky upload, and the effect re-runs for a fresh attempt.
        setUploadQueue((q) => [...q.slice(1), q[0]]);
      } else {
        attemptsRef.current = 0;
        setUploadQueue((q) => q.slice(1));
      }
    })();
  }, [uploadQueue, onSaveCapture]);

  function startTimer() {
    setSeconds(0);
    secondsRef.current = 0;
    timerRef.current = setInterval(() => {
      secondsRef.current += 1;
      setSeconds(secondsRef.current);
    }, 1000);
  }

  function stopTimer() {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
  }

  /** Grabs the current preview frame as a poster thumbnail. */
  function grabPoster(): string | undefined {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return undefined;
    const canvas = posterCanvasRef.current ?? document.createElement("canvas");
    posterCanvasRef.current = canvas;
    canvas.width = 240;
    canvas.height = Math.round((240 * video.videoHeight) / video.videoWidth);
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.7);
  }

  async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
    const res = await fetch(dataUrl);
    return res.blob();
  }

  async function capturePhoto() {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth || 1080;
    canvas.height = video.videoHeight || 1920;
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    setFlash(true);
    window.setTimeout(() => setFlash(false), 180);
    setPendingPhoto(canvas.toDataURL("image/jpeg", 0.9));
  }

  async function confirmPhoto() {
    if (!pendingPhoto) return;
    const blob = await dataUrlToBlob(pendingPhoto);
    enqueue({ blob, kind: "photo" });
    // Back to the camera immediately — the upload runs in the queue.
    setPendingPhoto(null);
  }

  /**
   * Picks the first video MIME the browser can actually record.
   * WebM/VP8-9 first (recordable + decodable on Chromium/Firefox/Android);
   * iOS Safari reports webm unsupported and falls through to video/mp4.
   * Never force an unsupported type.
   */
  function pickVideoMime(): string | undefined {
    if (typeof MediaRecorder === "undefined") return undefined;
    const candidates = [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "video/mp4",
    ];
    return candidates.find((t) => MediaRecorder.isTypeSupported(t));
  }

  const toggleRecording = (() => {
    // One transition at a time: rapid double taps on Record/Stop are
    // ignored while a start/stop is still in flight.
    let transitioning = false;
    return async function toggleRecording() {
      if (transitioning) return;
      const rec = recorderRef.current;
      if (rec && (rec.state === "recording" || rec.state === "paused")) {
        // STOP — only from an active recorder; onstop flushes the final
        // data, validates the blob, then queues the save.
        transitioning = true;
        try {
          rec.stop();
        } catch {
          /* recorder already inactive */
        }
        transitioning = false;
      } else if (!rec || rec.state === "inactive") {
        // START — recorder absent or fully stopped (previous take done).
        transitioning = true;
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: "environment" } },
            audio: true,
          });
          if (!stream.active) throw new Error("stream inactive");
          recordStreamRef.current = stream;
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            await videoRef.current.play().catch(() => undefined);
          }
          chunksRef.current = [];
          const mimeType = pickVideoMime();
          // Explicit bitrates: MediaRecorder's defaults spend far more
          // than field evidence needs. Scaled to what the camera actually
          // delivers — resolution is never reduced — and both streams stay
          // in the one recorder, so audio and video cannot drift apart.
          const trackHeight = stream.getVideoTracks()[0]?.getSettings().height ?? 720;
          const recorder = new MediaRecorder(stream, {
            ...(mimeType ? { mimeType } : {}),
            videoBitsPerSecond: videoBitsPerSecond(trackHeight),
            audioBitsPerSecond: 64_000,
          });
          recorderRef.current = recorder;
          recorder.ondataavailable = (e) => {
            if (e.data.size > 0) chunksRef.current.push(e.data);
          };
          recorder.onstop = () => {
            const duration = secondsRef.current;
            const poster = grabPoster();
            // iOS Safari may queue the final ondataavailable behind
            // onstop — defer briefly so the recording tail is included.
            setTimeout(() => {
              const blob = new Blob(chunksRef.current, {
                type: recorder.mimeType || pickVideoMime() || "video/mp4",
              });
              chunksRef.current = [];
              stopTimer();
              // Never save empty/invalid videos; state from the real event.
              if (blob.size > 0) enqueue({ blob, kind: "video", duration, poster });
              setRecording(false);
              recorderRef.current = null;
            }, 50);
          };
          recorder.onerror = () => {
            setRecording(false);
            stopTimer();
          };
          recorder.start();
          setRecording(true);
          startTimer();
        } catch {
          recorderRef.current = null;
          setRecording(false);
          /* keep preview; the user can retry */
        } finally {
          transitioning = false;
        }
      }
    };
  })();

  /**
   * Adds a capture to the background upload queue. The capture is first
   * persisted on the device (C4): the pending item exists only once its
   * write committed, carries the upload id every attempt reuses, and is
   * removed the moment the server confirms the row.
   */
  function enqueue(payload: CapturePayload) {
    void (async () => {
      let uploadId = payload.uploadId;
      if (!uploadId && payload.kind === "document") {
        // A picked file already lives on the device: no copy is persisted.
        uploadId = `doc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      }
      if (!uploadId && payload.kind !== "document") {
        try {
          const item = await enqueuePendingItem({
            taskId,
            kind: payload.kind,
            blob: payload.blob,
            durationSec: payload.duration ?? null,
          });
          uploadId = item.uploadId;
        } catch {
          // Not persisted: the upload still proceeds, just unprotected.
          uploadId = `mem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        }
      }
      setUploadQueue((q) => [...q, { ...payload, uploadId }]);
    })();
  }

  /** Attaches files picked from the device (documents, existing photos/videos). */
  function onFilesPicked(list: FileList | null) {
    setFileError(null);
    for (const file of Array.from(list ?? [])) {
      const picked = kindForPickedFile(file.type, file.name);
      if (!picked || file.size === 0 || file.size > MAX_UPLOAD_BYTES[picked.kind]) {
        setFileError(t("unsupportedFile"));
        continue;
      }
      enqueue({ blob: file, kind: picked.kind, mime: picked.mime, fileName: file.name });
    }
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function switchMode(next: Mode) {
    if (recording) return;
    setMode(next);
  }

  const latest = attachments[attachments.length - 1];
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const clock = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;

  if (reviewing) {
    return (
      <AttachmentReview
        attachments={attachments}
        onRemove={onDelete}
        onClose={() => setReviewing(false)}
      />
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#111114]">
      {/* Live rear-camera preview */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className="absolute inset-0 h-full w-full object-cover"
      />

      {failed && cameraError && (
        // Specific message + tap-to-retry (matches the selfie screen) so
        // transient camera failures (e.g. device re-enumeration right
        // after another screen released it) are recoverable in-place.
        <button
          type="button"
          onClick={retry}
          className="absolute inset-x-10 top-1/2 z-10 -translate-y-1/2 rounded-xl bg-black/60 px-5 py-3 text-center text-[14px] leading-relaxed text-white/85 active:scale-[0.98]"
        >
          {cameraErrorMessage(cameraError.kind)}
        </button>
      )}
      {flash && <div className="absolute inset-0 z-10 animate-pulse bg-white/80" />}
      {/* Non-blocking queue indicator with live upload progress */}
      {uploadQueue.length > 0 && (
        <div className="absolute left-1/2 top-[calc(172px+env(safe-area-inset-top))] z-20 flex max-w-[86vw] -translate-x-1/2 items-center gap-[8px] rounded-full bg-black/60 px-[16px] py-[8px] backdrop-blur-sm">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-white" />
          <FitText
            max={14}
            min={11}
            nowrap
            className="text-center font-semibold text-white"
          >
            {compressing?.stage === "compressing"
              ? `${t("compressing")} (${uploadQueue.length})`
              : attemptsRef.current > 0
                ? `${t("retrying")} (${uploadQueue.length})`
                : `${t("saving")} (${uploadQueue.length})${progress !== null ? ` ${progress}%` : ""}`}
          </FitText>
        </div>
      )}
      {/* What compression did to the photo being uploaded: original →
          compressed size and the saving. Shown apart from the upload
          percentage so the two are never confused. */}
      {uploadQueue.length > 0 && compressing?.stage === "done" && compressing.info?.changed && (
        <div className="absolute left-1/2 top-[calc(218px+env(safe-area-inset-top))] z-20 max-w-[86vw] -translate-x-1/2 rounded-full bg-black/50 px-[14px] py-[6px] backdrop-blur-sm">
          <FitText max={12} min={10} nowrap className="text-center font-semibold text-white/85">
            {`${fmtSize(compressing.info.originalBytes)} → ${fmtSize(compressing.info.compressedBytes)} · −${compressing.info.savedPercent}%`}
          </FitText>
        </div>
      )}

      {/* Top navigation: close + heading — the heading lives IN the flex
          row (not absolutely positioned) so long translations shrink to
          one line instead of overlapping the close button and the
          Photo/Video selector below. */}
      <div className="safe-header relative z-20 flex items-center gap-[10px]">
        <Tooltip label={t("a11yCloseCapture")}>
          <button
            type="button"
            aria-label={t("a11yCloseCapture")}
            onClick={onClose}
            className="flex h-[50px] w-[50px] shrink-0 items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-sm transition active:scale-95"
          >
            <X className="h-6 w-6" strokeWidth={2.2} />
          </button>
        </Tooltip>
        <h1 className="min-w-0 flex-1 text-center text-[28px] font-bold text-white">
          <FitText max={28} min={13} nowrap className="text-center leading-tight">
            {t("addAttachments")}
          </FitText>
        </h1>
        {/* Spacer balances the close button so the title stays centred */}
        <span className="h-[50px] w-[50px] shrink-0" aria-hidden="true" />
      </div>

      {/* Photo / Video segmented selector */}
      <div className="relative z-20 mt-[12px] flex justify-center">
        <div className="flex h-[52px] w-[min(276px,80vw)] overflow-hidden rounded-full bg-[#3A3A3E]/90 backdrop-blur-sm">
          <Segment
            active={mode === "photo"}
            onClick={() => switchMode("photo")}
            icon={<Camera className="h-[20px] w-[20px]" strokeWidth={2} />}
            label={t("photo")}
            ariaLabel={t("photo")}
          />
          <Segment
            active={mode === "video"}
            onClick={() => switchMode("video")}
            icon={<Video className="h-[20px] w-[20px]" strokeWidth={2} />}
            label={t("video")}
            ariaLabel={t("video")}
          />
        </div>
      </div>

      {/* Photo confirm overlay */}
      {pendingPhoto && (
        <div className="absolute inset-0 z-30 flex flex-col bg-black/90">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={pendingPhoto} alt={t("a11yCapturedPhoto")} className="h-full w-full object-cover" />
          <div className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-10 bg-gradient-to-t from-black/70 to-transparent pb-10 pt-16">
            <Tooltip label={t("a11yRetake")}>
              <button
                type="button"
                aria-label={t("a11yRetake")}
                onClick={() => setPendingPhoto(null)}
                className="flex h-14 w-14 items-center justify-center rounded-full bg-white/15 text-white transition active:scale-95"
              >
                <X className="h-6 w-6" />
              </button>
            </Tooltip>
            <Tooltip label={t("a11ySavePhoto")}>
              <button
                type="button"
                aria-label={t("a11ySavePhoto")}
                onClick={confirmPhoto}
                className="flex h-14 w-14 items-center justify-center rounded-full bg-[#00A314] text-white shadow-lg transition active:scale-95"
              >
                <Check className="h-7 w-7" strokeWidth={2.5} />
              </button>
            </Tooltip>
          </div>
        </div>
      )}

      {/* Video timer pill */}
      {mode === "video" && (
        <div className="absolute left-1/2 top-[calc(150px+env(safe-area-inset-top))] z-20 flex -translate-x-1/2 items-center gap-[10px] rounded-full bg-black/60 px-[18px] py-[10px] backdrop-blur-sm">
          <span
            className={`h-[14px] w-[14px] rounded-full bg-[#FF2D20] ${
              recording ? "animate-pulse" : ""
            }`}
            aria-hidden="true"
          />
          <span className="text-[19px] font-semibold tabular-nums text-white">
            {fmtHMS(recording ? seconds : 0)}
          </span>
        </div>
      )}

      {/* Bottom control panel */}
      <div className="relative z-20 mt-auto flex h-[130px] items-center justify-between bg-[#161618]/95 px-[26px] pl-[max(26px,env(safe-area-inset-left))] pr-[max(26px,env(safe-area-inset-right))]">
        {/* Latest capture thumbnail + count badge */}
        <Tooltip label={t("a11yReviewAttachments")}>
          <button
            type="button"
            aria-label={t("a11yReviewAttachments")}
            onClick={() => setReviewing(true)}
            className="relative h-[58px] w-[58px] transition active:scale-95"
          >
            <span className="relative flex h-full w-full overflow-hidden rounded-[12px] border-[3px] border-white/90 bg-[#2A2A2E]">
              {latest?.kind === "document" ? (
                <span className="flex h-full w-full items-center justify-center text-white">
                  <FileText className="h-[24px] w-[24px]" strokeWidth={2} />
                </span>
              ) : latest && latest.kind !== "audio" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={latest.kind === "video" ? (latest.poster ?? latest.url) : latest.url}
                  alt={t("a11yLatestAttachment")}
                  className="h-full w-full object-cover"
                />
              ) : null}
              {latest?.kind === "video" && (
                <span className="absolute inset-0 flex items-center justify-center">
                  <Play className="h-[18px] w-[18px] fill-white text-white" />
                </span>
              )}
            </span>
            {attachments.length > 0 && (
              <span className="absolute -end-[10px] -top-[10px] flex h-[24px] min-w-[24px] items-center justify-center rounded-full bg-[#0A84FF] px-1 text-[13px] font-bold text-white">
                {attachments.length}
              </span>
            )}
          </button>
        </Tooltip>

        {/* Double-ring shutter / red record button */}
        <Tooltip label={mode === "photo" ? t("takePhoto") : recording ? t("stopRecording") : t("startRecording")}>
          <button
            type="button"
            aria-label={
              mode === "photo"
                ? t("takePhoto")
                : recording
                  ? t("stopRecording")
                  : t("startRecording")
            }
            onClick={mode === "photo" ? capturePhoto : toggleRecording}
            disabled={!ready}
            className="absolute left-1/2 -translate-x-1/2"
          >
            {mode === "photo" ? (
              <span className="flex h-[72px] w-[72px] items-center justify-center rounded-full border-[4px] border-white p-[5px] transition active:scale-95">
                <span className="h-full w-full rounded-full bg-white" />
              </span>
            ) : recording ? (
              <span className="flex h-[72px] w-[72px] items-center justify-center rounded-full border-[4px] border-white bg-[#FF2D20] p-[5px] transition active:scale-95">
                <span className="h-full w-full rounded-[7px] bg-white" />
              </span>
            ) : (
              <span className="flex h-[76px] w-[76px] items-center justify-center rounded-full border-[4px] border-white bg-[#111114] p-[6px] transition active:scale-95">
                <span className="h-full w-full rounded-full bg-[#FF2D20]" />
              </span>
            )}
          </button>
        </Tooltip>

        {/* Attach an existing file (PDF, office document, photo/video) */}
        <Tooltip label={t("attachFile")}>
          <button
            type="button"
            aria-label={t("attachFile")}
            onClick={() => fileInputRef.current?.click()}
            disabled={recording}
            className="flex h-[58px] w-[58px] items-center justify-center rounded-full bg-white/15 text-white transition active:scale-95 disabled:opacity-40"
          >
            <Paperclip className="h-[24px] w-[24px]" strokeWidth={2.1} />
          </button>
        </Tooltip>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={`${DOCUMENT_ACCEPT},image/*,video/*`}
          className="hidden"
          data-testid="attach-file-input"
          onChange={(e) => onFilesPicked(e.target.files)}
        />
      </div>
      {fileError && (
        <div role="alert" className="absolute inset-x-6 bottom-[146px] z-30 rounded-xl bg-black/75 px-4 py-3 text-center text-[14px] text-white">
          {fileError}
        </div>
      )}
    </div>
  );
}

/** One half of the Photo/Video segmented pill. */
function Segment({
  active,
  onClick,
  icon,
  label,
  ariaLabel,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      aria-pressed={active}
      className={`flex min-w-0 flex-1 items-center justify-center gap-[8px] font-bold transition ${
        active ? "bg-white text-black" : "text-white"
      }`}
    >
      {icon}
      <FitText max={17} min={11} nowrap className="max-w-[110px] text-center">
        {label}
      </FitText>
    </button>
  );
}
