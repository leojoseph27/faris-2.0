"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play, Trash2 } from "lucide-react";
import { useI18n } from "./I18nProvider";
import {
  appendChunk,
  assembleRecording,
  completeRecording,
  discardRecording,
  enqueuePendingItem,
  readRecording,
  startRecording,
  type ProtectionWarning,
} from "@/lib/pendingMedia";
import { Tooltip } from "@/components/Tooltip";

/**
 * Explicit MediaRecorder state machine — React state is always derived
 * from real recorder events (onpause/onresume/onstop), never assumed:
 *
 *   inactive → recording ⇄ paused → stopping → stopped
 *
 * pause() only from "recording", resume() only from "paused",
 * stop() only from recording/paused. Guards make rapid double-taps and
 * unmount races no-ops instead of InvalidStateError crashes.
 */
type Status = "inactive" | "recording" | "paused" | "stopping" | "stopped";

/**
 * Picks the first audio MIME the browser can actually record.
 * WebM/Opus first — universally recordable AND decodable on Chromium/
 * Firefox/Android. iOS Safari reports webm as unsupported and falls
 * through to audio/mp4 (AAC), which Safari records and decodes natively.
 */
function pickAudioMime(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4;codecs=mp4a.40.2",
    "audio/mp4",
    "audio/aac",
  ];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t));
}

/** Target bitrate for a voice recording in the given format. */
function audioBitsPerSecond(mimeType: string | undefined): number {
  // Opus in WebM/Ogg: 32 k/s is transparent for speech.
  if (!mimeType || /opus|webm|ogg/i.test(mimeType)) return 32_000;
  // AAC in MP4 (iOS Safari): needs more for the same intelligibility.
  return 48_000;
}

/**
 * Inline circular audio recorder (Upgrade 10).
 * Replaces the idle blue Record button while a recording is active:
 * light-grey circle with a live black waveform, HH:MM:SS timer, and
 * pause / stop / discard controls. Stopping hands the finished blob to
 * the parent's UPLOAD QUEUE and returns immediately — the recorder
 * never waits for upload/transcription, so the next recording can
 * start right away.
 */
export default function AudioRecorder({
  onSaveCapture,
  onDone,
  taskId,
  onProtection,
}: {
  /** Hands the FINALIZED clip to the parent queue (fire-and-forget). */
  onSaveCapture: (payload: { blob: Blob; duration: number; uploadId: string }) => void;
  /** Called after save or discard so the parent can restore the idle button. */
  onDone: () => void;
  /** The running task the recording belongs to (chunks persist per task). */
  taskId: number;
  /** Surface storage-protection warnings (C4/S2) to the parent's banner. */
  onProtection?: (warnings: ProtectionWarning[]) => void;
}) {
  const [status, setStatus] = useState<Status>("inactive");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const secondsRef = useRef(0);
  const { t } = useI18n();

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** True once a stop/discard/unmount has claimed this recorder. */
  const finishingRef = useRef(false);
  const disposedRef = useRef(false);
  /**
   * Persistent recording (S3a/C4): the id of the recording whose one-second
   * chunks are written to IndexedDB as they arrive, and the next sequence
   * number. After a reload the chunks rebuild the recording — a take that
   * was on screen is never lost entirely.
   */
  const recordingIdRef = useRef<string | null>(null);
  const seqRef = useRef(0);
  const protectionRef = useRef<ProtectionWarning[]>([]);

  const noteProtection = useCallback(
    (warning: ProtectionWarning) => {
      if (protectionRef.current.includes(warning)) return;
      protectionRef.current = [...protectionRef.current, warning];
      onProtection?.(protectionRef.current);
    },
    [onProtection],
  );

  const startTimer = useCallback(() => {
    if (timerRef.current) return;
    timerRef.current = setInterval(() => {
      secondsRef.current += 1;
      setSeconds(secondsRef.current);
    }, 1000);
  }, []);

  const stopTimer = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
  }, []);

  // Start capture on mount.
  useEffect(() => {
    let cancelled = false;
    // StrictMode double-mount: the first mount's cleanup marks us
    // disposed; the second (real) mount must clear that flag or every
    // state update below is silently discarded.
    disposedRef.current = false;

    async function start() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (cancelled || disposedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;

        const mimeType = pickAudioMime();
        // Explicit bitrate — MediaRecorder's default is tuned for music,
        // not speech. 32 k/s Opus is full-band, mono/stereo, and keeps
        // every word intelligible; it is what speech codecs are designed
        // for. AAC (iOS) gets 48 k/s because it is less efficient at low
        // rates. The format itself is never changed here: Opus stays
        // Opus, AAC stays AAC, so playback and transcription are
        // unaffected. No bitrate is forced if the browser cannot record
        // with one (the take matters more than its size).
        const bitrate = audioBitsPerSecond(mimeType);
        let recorder: MediaRecorder;
        try {
          recorder = new MediaRecorder(stream, {
            ...(mimeType ? { mimeType } : {}),
            ...(bitrate ? { audioBitsPerSecond: bitrate } : {}),
          });
        } catch {
          recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        }
        chunksRef.current = [];
        // Persistent chunks: the recording exists on the device from its
        // first second on (S3a). A failed first write means "not protected".
        try {
          const meta = await startRecording({ taskId, mime: mimeType ?? "audio/webm" });
          recordingIdRef.current = meta.recordingId;
          seqRef.current = 0;
        } catch {
          recordingIdRef.current = null;
          noteProtection("storage_unavailable");
        }
        // React state follows real recorder events, not assumed success.
        recorder.onstart = () => {
          if (!disposedRef.current) setStatus("recording");
        };
        recorder.ondataavailable = (e) => {
          if (e.data.size <= 0) return;
          chunksRef.current.push(e.data);
          const recordingId = recordingIdRef.current;
          if (recordingId) {
            const seq = seqRef.current++;
            void appendChunk(recordingId, seq, Date.now(), e.data).catch(() => {
              // A chunk that could not be written breaks the protection:
              // the take may be partial after a reload (S2 warning).
              noteProtection("chunk_write_failed");
            });
          }
        };
        recorder.onpause = () => {
          if (!disposedRef.current) {
            stopTimer();
            setStatus("paused");
          }
        };
        recorder.onresume = () => {
          if (!disposedRef.current) {
            startTimer();
            setStatus("recording");
          }
        };
        recorder.onerror = () => {
          if (!disposedRef.current) setError(true);
        };
        recorder.start();
        recorderRef.current = recorder;

        // Live waveform driven by real microphone levels.
        const audioCtx = new AudioContext();
        audioCtxRef.current = audioCtx;
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.72;
        audioCtx.createMediaStreamSource(stream).connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);

        const draw = () => {
          rafRef.current = requestAnimationFrame(draw);
          const canvas = canvasRef.current;
          const ctx = canvas?.getContext("2d");
          if (!canvas || !ctx) return;
          analyser.getByteFrequencyData(data);

          const w = canvas.width;
          const h = canvas.height;
          ctx.clearRect(0, 0, w, h);
          const bars = 26;
          const step = Math.floor(data.length / bars);
          const barW = 5;
          const gap = (w - bars * barW) / (bars - 1);
          const mid = h / 2;

          ctx.fillStyle = "#111114";
          for (let i = 0; i < bars; i++) {
            const v = data[i * step] / 255;
            const barH = Math.max(7, v * (h * 0.78));
            const x = i * (barW + gap);
            ctx.beginPath();
            ctx.roundRect(x, mid - barH / 2, barW, barH, barW / 2);
            ctx.fill();
          }
        };
        draw();

        startTimer();
      } catch {
        if (!cancelled && !disposedRef.current) setError(true);
      }
    }

    void start();
    return () => {
      cancelled = true;
      disposedRef.current = true;
      cancelAnimationFrame(rafRef.current);
      stopTimer();
      // Unmount during recording: stop safely, then release everything.
      const rec = recorderRef.current;
      if (rec && (rec.state === "recording" || rec.state === "paused")) {
        rec.onstop = null;
        try {
          rec.stop();
        } catch {
          /* recorder already inactive */
        }
      }
      recorderRef.current = null;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      void audioCtxRef.current?.close();
      audioCtxRef.current = null;
    };
  }, [startTimer, stopTimer]);

  const teardown = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    stopTimer();
    const rec = recorderRef.current;
    if (rec && (rec.state === "recording" || rec.state === "paused")) {
      try {
        rec.stop();
      } catch {
        /* recorder already inactive */
      }
    }
    recorderRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    // Close once: teardown can run from both rec.onstop and unmount.
    const ctx = audioCtxRef.current;
    audioCtxRef.current = null;
    void ctx?.close().catch(() => undefined);
  }, [stopTimer]);

  function togglePause() {
    // Guard on the recorder's ACTUAL state — React state may lag behind
    // during rapid taps, and pause() on an inactive recorder throws
    // InvalidStateError on iOS Safari.
    const rec = recorderRef.current;
    if (!rec || disposedRef.current || finishingRef.current) return;
    if (rec.state === "recording") {
      rec.pause(); // onpause updates status/timer
    } else if (rec.state === "paused") {
      rec.resume(); // onresume updates status/timer
    }
    // state "inactive"/"stopping"/"stopped": deliberately a no-op.
  }

  function stopAndSave() {
    const rec = recorderRef.current;
    if (!rec || finishingRef.current || disposedRef.current) return;
    if (rec.state !== "recording" && rec.state !== "paused") return; // never stop() inactive
    finishingRef.current = true;
    const duration = secondsRef.current;
    const mimeType = rec.mimeType || pickAudioMime() || "audio/mp4";
    setStatus("stopping");
    stopTimer();
    // onstop fires only after ALL data is flushed into chunks — the blob
    // assembled inside it therefore contains the complete recording
    // (the 50 ms defer guards the iOS Safari queued-onstop quirk).
    rec.onstop = async () => {
      setStatus("stopped");
      await new Promise((r) => setTimeout(r, 50));
      let blob = new Blob(chunksRef.current, { type: mimeType });
      chunksRef.current = [];
      // The persisted copy is the truth: assemble from the chunks that
      // actually reached the device storage, and file the take as a
      // pending item that survives a reload until the server has it.
      let uploadId: string | null = null;
      const recordingId = recordingIdRef.current;
      if (recordingId) {
        try {
          await completeRecording(recordingId, duration);
          const snapshot = await readRecording(recordingId);
          if (snapshot && snapshot.chunks.length > 0) {
            const assembled = assembleRecording(snapshot);
            if (assembled.partial) {
              // Some chunks never reached storage: the persisted copy is
              // the whole truth there is; label it accordingly upstream.
              blob = assembled.blob.type ? assembled.blob : blob;
            }
            const item = await enqueuePendingItem({
              taskId,
              kind: "audio",
              blob: assembled.blob.size > 0 ? assembled.blob : blob,
              mime: assembled.mime || mimeType,
              durationSec: assembled.durationSec ?? duration,
            });
            uploadId = item.uploadId;
          }
          await discardRecording(recordingId);
        } catch {
          noteProtection("chunk_write_failed");
        }
        recordingIdRef.current = null;
      }
      // Hand the finalized clip to the parent queue and hand control
      // back immediately — upload/transcription happen in the queue
      // worker, independent of this recorder.
      if (blob.size > 0)
        onSaveCapture({
          blob,
          duration,
          uploadId: uploadId ?? `mem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        });
      teardown();
      onDone();
    };
    try {
      rec.stop();
    } catch {
      // Recorder died between the state check and stop() — bail out.
      teardown();
      onDone();
    }
  }

  function discard() {
    if (finishingRef.current) return;
    finishingRef.current = true;
    const rec = recorderRef.current;
    if (rec && (rec.state === "recording" || rec.state === "paused")) {
      rec.onstop = null; // discard: no save on stop
      try {
        rec.stop();
      } catch {
        /* already inactive */
      }
    }
    // The persisted chunks of a discarded take are removed with it.
    const recordingId = recordingIdRef.current;
    recordingIdRef.current = null;
    if (recordingId) void discardRecording(recordingId).catch(() => undefined);
    setStatus("stopped");
    teardown();
    onDone();
  }

  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const clock = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;

  if (error) {
    return (
      <div className="mt-[42px] flex h-[min(237px,61vw)] w-[min(237px,61vw)] flex-col items-center justify-center rounded-full bg-[#ECEEF6] px-8 text-center">
        <p className="anywhere text-[14px] leading-snug text-charcoal/70">{t("micUnavailable")}</p>
        <button
          type="button"
          onClick={() => {
            finishingRef.current = true;
            teardown();
            onDone();
          }}
          className="btn-adaptive mt-4 flex min-h-[36px] rounded-full bg-white px-5 py-2 text-[14px] font-bold text-charcoal shadow"
        >
          {t("close")}
        </button>
      </div>
    );
  }

  const canPause =
    status === "recording" || status === "paused";

  return (
    <div className="mt-[42px] flex w-full items-center justify-center gap-[18px]">
      {/* Pause — left of the recording circle, same size/style as before */}
      <Tooltip label={status === "recording" ? t("a11yPauseRec") : t("a11yResumeRec")}>
        <button
          type="button"
          aria-label={status === "recording" ? t("a11yPauseRec") : t("a11yResumeRec")}
          onClick={togglePause}
          disabled={!canPause}
          className="flex h-[58px] w-[58px] shrink-0 items-center justify-center rounded-full border border-[#D7DAE3] bg-white text-charcoal shadow-[0_4px_12px_rgba(30,41,82,0.10)] transition active:scale-95 disabled:opacity-40"
        >
          {status === "paused" ? (
            <Play className="ml-[2px] h-[22px] w-[22px] fill-charcoal" />
          ) : (
            <Pause className="h-[22px] w-[22px] fill-charcoal" />
          )}
        </button>
      </Tooltip>

      {/* Recording circle: Stop pill → waveform → timer. Slightly smaller
          diameter (52vw cap) so the side buttons keep a clear margin on
          narrow screens. */}
      <div className="flex h-[min(210px,52vw)] w-[min(210px,52vw)] shrink-0 flex-col items-center justify-center rounded-full border-[3px] border-[#FF2D20] bg-[radial-gradient(circle_at_50%_35%,#FFF5F4_0%,#FCE4E2_100%)] shadow-[0_14px_34px_rgba(30,41,82,0.14)]">
        <button
          type="button"
          aria-label={t("a11yStopSave")}
          onClick={stopAndSave}
          disabled={!canPause}
          className="btn-adaptive flex h-[56px] w-[66%] items-center justify-center rounded-full bg-[#FF2D20] text-[23px] font-bold text-white shadow-[0_8px_20px_rgba(255,45,32,0.45)] transition active:scale-95 disabled:opacity-40"
        >
          {t("recStop")}
        </button>

        <canvas ref={canvasRef} width={170} height={60} className="mt-[9px] w-[58%]" aria-hidden="true" />

        <span className="mt-[9px] flex items-center gap-[6px] rounded-full bg-[#ECECF0]/80 px-[12px] py-[5px] text-[15px] font-bold tabular-nums leading-none text-[#111114]">
          <span className="h-[7px] w-[7px] rounded-full bg-[#FF2D20]" aria-hidden="true" />
          {clock}
        </span>
      </div>

      {/* Delete — right of the recording circle, same size/style as before */}
      <Tooltip label={t("a11yDiscardRec")}>
        <button
          type="button"
          aria-label={t("a11yDiscardRec")}
          onClick={() => setConfirmDiscard(true)}
          disabled={!canPause}
          className="flex h-[58px] w-[58px] shrink-0 items-center justify-center rounded-full border border-[#D7DAE3] bg-white text-charcoal shadow-[0_4px_12px_rgba(30,41,82,0.10)] transition active:scale-95 disabled:opacity-40"
        >
          <Trash2 className="h-[22px] w-[22px]" strokeWidth={2} />
        </button>
      </Tooltip>

      {/* Discard confirmation */}
      {confirmDiscard && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40"
          role="dialog"
          aria-modal="true"
          aria-label={t("a11yDiscardRecConfirm")}
          onClick={() => setConfirmDiscard(false)}
        >
          <div
            className="mx-6 w-full max-w-[300px] rounded-[28px] bg-white p-6 text-center shadow-[0_24px_60px_rgba(0,0,0,0.25)]"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="anywhere text-[20px] font-bold leading-snug text-charcoal">{t("discardTitle")}</h2>
            <p className="anywhere mt-2 text-[14px] leading-snug text-charcoal/60">
              {t("discardBody")}
            </p>
            <button
              type="button"
              onClick={discard}
              className="btn-adaptive mt-6 flex min-h-[50px] w-full rounded-full bg-end-red text-[17px] font-semibold text-white transition active:scale-[0.98]"
            >
              {t("discard")}
            </button>
            <button
              type="button"
              onClick={() => setConfirmDiscard(false)}
              className="btn-adaptive mt-2 flex min-h-[50px] w-full rounded-full bg-[#F2F3F8] text-[17px] font-semibold text-charcoal/70 transition active:scale-[0.98]"
            >
              {t("cancel")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
