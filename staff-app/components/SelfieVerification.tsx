"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { X, Check, Loader2 } from "lucide-react";
import { useI18n } from "./I18nProvider";
import {
  grabPreviewFrame,
  grabSquareFrame,
  grabDetectFrame,
  detectFaceRemote,
  verifyFaceRemote,
} from "@/lib/face";
import { useCamera } from "@/lib/useCamera";
import type { TKey } from "@/lib/i18n";
import { Tooltip } from "@/components/Tooltip";

type Stage = "camera" | "verifying" | "verified";
type Live = "searching" | "detected" | "holding";

/**
 * Gap between live detection passes. One detection is in flight at a
 * time, so this is only the breather between a reply and the next frame
 * (the request itself is the real pacing) — no request per camera frame.
 */
const DETECT_INTERVAL_MS = 60;
/** In-guide, motionless detections needed before a frame is captured… */
const HOLD_SAMPLES = 3;
/**
 * …spread over at least this long. Polling faster must not make the
 * stillness check any shorter in wall-clock terms, so stability is judged
 * on elapsed time as well as on the sample count.
 */
const HOLD_MIN_SPAN_MS = 300;
/** Allowed drift of the face SIZE during the countdown (fraction of its width). */
const COUNTDOWN_SIZE_TOLERANCE = 0.12;
/** Detections older than this no longer count towards the hold. */
const HOLD_MAX_AGE_MS = 1500;
/** Visible countdown before the capture: 3 → 2 → 1, one step per this long. */
const COUNTDOWN_FROM = 3;
const COUNTDOWN_STEP_MS = 800;
/**
 * The face must have been seen good (in the guide, no quality issue, still)
 * this recently when the countdown ends — otherwise nothing is captured.
 */
const COUNTDOWN_FRESH_MS = 700;
/** Minimum spacing of the burst frames sent for multi-frame agreement. */
const BURST_GAP_MS = 60;
/** Allowed drift of the face centre across the hold, as a frame fraction. */
const HOLD_TOLERANCE = 0.03;
/** Wait after a failed verification; grows with consecutive failures. */
const FAIL_COOLDOWN_MS = 1500;
const MAX_COOLDOWN_MS = 10000;
/** Back-off when the face service cannot be reached. */
const DETECT_ERROR_DELAY_MS = 1000;
/** How long "Welcome, name" stays up before the flow moves on. */
const WELCOME_MS = 650;

/** Larger screens get a sharper preview (the video fills the whole view). */
function idealCameraSize(): { width: number; height: number } {
  if (typeof window === "undefined") return { width: 1280, height: 720 };
  return Math.max(window.innerWidth, window.innerHeight) >= 900
    ? { width: 1920, height: 1080 }
    : { width: 1280, height: 720 };
}

/** Resolves once the video has presented a new frame (or after a short cap). */
function nextVideoFrame(video: HTMLVideoElement, minGapMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(() => {
      const v = video as HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: () => void) => number;
        cancelVideoFrameCallback?: (id: number) => void;
      };
      if (typeof v.requestVideoFrameCallback !== "function") return resolve();
      let done = false;
      const id = v.requestVideoFrameCallback(() => {
        done = true;
        resolve();
      });
      setTimeout(() => {
        if (!done) {
          v.cancelVideoFrameCallback?.(id);
          resolve();
        }
      }, 120);
    }, minGapMs);
  });
}

/**
 * Start → full-screen selfie verification (iPhone Safari tuned).
 * Layout per the BLK Users reference: dark camera view, gradient top,
 * oval guide with corner brackets, translucent panel with a live status.
 * There is no shutter: the camera streams, the real face pipeline (YuNet
 * detection + SFace verification via /api/face/detect and /verify) is
 * polled until a clear face sits still in the guide, then the frame is
 * captured and verified automatically — no bypasses, no fakes.
 */
export default function SelfieVerification({
  onClose,
  onVerified,
  purpose,
  pinToken,
}: {
  onClose: () => void;
  onVerified: (result: {
    userId: number;
    name: string;
    photoDataUrl: string;
    similarity: number;
    /** Single-use verification token for `purpose`, issued by the server. */
    token: string;
    tokenExpiresAt: string;
  }) => void;
  /**
   * The operation the verified identity will be used for. The server
   * issues the token for exactly this purpose (check_in / task_start);
   * a token of one operation never authorises the other.
   */
  purpose: string;
  /**
   * The PIN-step token earned moments earlier on the PIN screen (two-step
   * identity). Sent with every frame; the server refuses to issue the
   * combined verification unless it completes a PIN-only authorization of
   * the SAME member the face matched.
   */
  pinToken?: string | null;
}) {
  const [cameraSize] = useState(idealCameraSize);
  const { videoRef, status, error, retry } = useCamera("user", true, cameraSize);
  const { t } = useI18n();
  const [stage, setStage] = useState<Stage>("camera");
  const [live, setLive] = useState<Live>("searching");
  const [shotUrl, setShotUrl] = useState<string | null>(null);
  const [identity, setIdentity] = useState<{
    userId: number;
    name: string;
    similarity: number;
  } | null>(null);
  /** Why the last attempt failed — shown for the length of the cooldown. */
  const [note, setNote] = useState<string | null>(null);
  /** The 3-2-1 step on screen (null = no countdown running). */
  const [countdown, setCountdown] = useState<number | null>(null);
  const countdownRef = useRef<{
    ref: { cx: number; cy: number; w: number };
    lastGoodAt: number;
    n: number;
    timer: number;
  } | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const guideRef = useRef<HTMLDivElement>(null);
  /** Face centres of the current hold attempt (normalised frame coords). */
  const holdRef = useRef<{ cx: number; cy: number; w: number; t: number }[]>([]);
  const cooldownUntilRef = useRef(0);
  const failuresRef = useRef(0);
  /** Only one verification may run at a time. */
  const verifyingRef = useRef(false);
  const verifyAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const onVerifiedRef = useRef(onVerified);
  onVerifiedRef.current = onVerified;
  const pinTokenRef = useRef(pinToken);
  pinTokenRef.current = pinToken;
  const handedOffRef = useRef(false);
  /** The token issued with the successful verification (purpose-bound). */
  const tokenRef = useRef<{ token: string; expiresAt: string } | null>(null);

  const cameraReady = status === "ready";
  const cameraError = status === "error" ? error : null;
  /** Camera errors are translated like every other label. */
  const errorKey: TKey | null = !cameraError
    ? null
    : (
        {
          denied: "cameraDenied",
          notfound: "cameraNotFound",
          inuse: "cameraInUse",
          insecure: "cameraInsecure",
          unsupported: "cameraUnsupported",
          timeout: "cameraTimeout",
          unknown: "cameraUnknown",
        } as const
      )[cameraError.kind];

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      // Leaving the screen cancels any request still in flight…
      mountedRef.current = false;
      verifyAbortRef.current?.abort();
      window.clearTimeout(countdownRef.current?.timer);
      countdownRef.current = null;
      // …and releases the camera outright: every track stopped and the
      // stream detached from the video element (useCamera also stops its
      // own reference; this covers the element whoever opened it).
      const video = videoRef.current;
      if (video) {
        const stream = video.srcObject as MediaStream | null;
        stream?.getTracks().forEach((track) => {
          if (track.readyState !== "ended") track.stop();
        });
        video.pause();
        video.srcObject = null;
      }
    };
  }, []);

  function handleRetryTap() {
    void retry();
  }

  /** Failed attempt → note + cooldown, then the live loop resumes. */
  const fail = useCallback(
    (message: string) => {
      failuresRef.current += 1;
      cooldownUntilRef.current =
        Date.now() +
        Math.min(FAIL_COOLDOWN_MS * failuresRef.current, MAX_COOLDOWN_MS);
      holdRef.current = [];
      setNote(message);
      setShotUrl(null);
      setLive("searching");
      setStage("camera");
    },
    [],
  );

  // Capture flash feedback (white overlay that fades out).
  const flash = useCallback(() => {
    const main = mainRef.current;
    if (!main) return;
    const el = document.createElement("div");
    el.className = "selfie-flash";
    main.appendChild(el);
    setTimeout(() => el.remove(), 320);
  }, []);

  /** Stops a running countdown (the face moved, left or became unsuitable). */
  const cancelCountdown = useCallback(() => {
    const c = countdownRef.current;
    if (!c) return;
    window.clearTimeout(c.timer);
    countdownRef.current = null;
    setCountdown(null);
  }, []);

  /**
   * Captures the current frame and sends it to the verification API.
   * Guarded so only one request can ever be in flight.
   */
  const verify = useCallback(
    async (video: HTMLVideoElement) => {
      if (verifyingRef.current) return;
      verifyingRef.current = true;
      const canvas = grabSquareFrame(video);
      if (!canvas) {
        verifyingRef.current = false;
        fail(t("noFace"));
        return;
      }
      // Two more frames a moment apart: the service averages the burst and
      // requires every frame to point at the same person. Each is a new
      // camera frame, not a copy of the first.
      const burst: HTMLCanvasElement[] = [];
      for (let i = 0; i < 2; i++) {
        await nextVideoFrame(video, BURST_GAP_MS);
        const f = grabSquareFrame(video);
        if (f) burst.push(f);
      }
      if (!mountedRef.current) {
        verifyingRef.current = false;
        return;
      }
      setStage("verifying");
      flash();

      const abort = new AbortController();
      verifyAbortRef.current = abort;
      try {
        // The request is dispatched first; the frozen display copy (framed
        // and mirrored exactly like the live preview) is built while it
        // is on its way, not before it.
        const request = verifyFaceRemote(canvas, abort.signal, purpose, pinTokenRef.current, burst);
        const preview = grabPreviewFrame(video);
        setShotUrl((preview ?? canvas).toDataURL("image/jpeg", 0.9));
        const result = await request;
        if (!mountedRef.current) return;
        if (!result || !result.faceFound) {
          fail(t("noFace"));
          return;
        }
        if (result.blocked) {
          // Recognised, but the account cannot work right now (removed, or
          // its department was deleted). Say why instead of "not recognised".
          fail(t("departmentUnavailable"));
          return;
        }
        if (result.status === "poor_quality") {
          fail(t(issueKey(result.issues?.[0])));
          return;
        }
        if (result.status === "uncertain") {
          // Close to someone, but not sure enough: never name anybody.
          fail(t("faceUncertain"));
          return;
        }
        if (!result.matched) {
          fail(
            t("faceNotRecognised").replace(
              "{s}",
              (result.similarity ?? 0).toFixed(2),
            ),
          );
          return;
        }
        if (!result.token) {
          // A matched face without a token means the server could not issue
          // one — fail closed instead of presenting an unverifiable step.
          fail(t("verifyUnreachable"));
          return;
        }
        setIdentity({
          userId: result.userId as number,
          name: result.name as string,
          similarity: result.similarity ?? 0,
        });
        tokenRef.current = { token: result.token, expiresAt: result.tokenExpiresAt ?? "" };
        setStage("verified");
      } catch {
        if (!mountedRef.current) return;
        fail(t("verifyUnreachable"));
      } finally {
        verifyingRef.current = false;
        if (verifyAbortRef.current === abort) verifyAbortRef.current = null;
      }
    },
    [fail, flash, t],
  );

  /**
   * Starts the visible 3-2-1. The live loop keeps checking the face the
   * whole time (see tick): any move, loss or quality problem cancels it.
   * When the "1" has been shown, a frame is captured ONLY if the face was
   * seen good moments ago — a finished countdown alone never captures.
   */
  const beginCountdown = useCallback(
    (video: HTMLVideoElement, ref: { cx: number; cy: number; w: number }) => {
      if (countdownRef.current || verifyingRef.current) return;
      const state = { ref, lastGoodAt: performance.now(), n: COUNTDOWN_FROM, timer: 0 };
      countdownRef.current = state;
      setCountdown(COUNTDOWN_FROM);
      const step = () => {
        if (countdownRef.current !== state || !mountedRef.current) return;
        state.n -= 1;
        if (state.n > 0) {
          setCountdown(state.n);
          state.timer = window.setTimeout(step, COUNTDOWN_STEP_MS);
          return;
        }
        const fresh = performance.now() - state.lastGoodAt <= COUNTDOWN_FRESH_MS;
        countdownRef.current = null;
        setCountdown(null);
        if (fresh) void verify(video);
        else holdRef.current = []; // not good at the end: keep detecting, capture nothing
      };
      state.timer = window.setTimeout(step, COUNTDOWN_STEP_MS);
    },
    [verify],
  );

  /**
   * Live loop while the camera stage is active: one detection at a time,
   * spaced by DETECT_INTERVAL_MS. The face must sit inside the guide
   * without moving for HOLD_SAMPLES passes before the 3-2-1 starts, and
   * must stay good through it before a frame is verified.
   */
  useEffect(() => {
    if (!cameraReady || stage !== "camera") return;
    let cancelled = false;
    let timer = 0;
    const abort = new AbortController();

    async function tick() {
      if (verifyingRef.current) return; // a capture is under way; this loop ends with the stage
      const video = videoRef.current;
      const frame = video ? grabDetectFrame(video) : null;
      let delay = DETECT_INTERVAL_MS;
      if (frame) {
        try {
          const cooldown = cooldownUntilRef.current - Date.now();
          if (cooldown > 0) {
            delay = cooldown;
          } else {
            // The previous guidance stays up until this reply replaces or
            // clears it (clearing here made it blink on every request).
            const result = await detectFaceRemote(frame, abort.signal);
            if (cancelled) return;
            const face = result.faceFound ? result.face : null;
            const issue = face ? result.issues?.[0] : undefined;
            const guide = guideRef.current?.getBoundingClientRect();
            // The face box is in the coordinates of the displayed video,
            // so it is mapped through that same box — the one the guide
            // is laid over — whatever the viewport or orientation.
            const view = video?.getBoundingClientRect();
            if (face && issue) {
              // Right frame, wrong conditions (light, head turn, 2nd face):
              // say what to fix instead of capturing a weak photo.
              holdRef.current = [];
              cancelCountdown();
              setNote(t(issueKey(issue)));
              setLive("detected");
            } else if (face && guide && view && fitsGuide(face, frame, guide, view)) {
              setNote(null);
              const now = performance.now();
              const sample = {
                cx: (face.x + face.w / 2) / frame.width,
                cy: (face.y + face.h / 2) / frame.height,
                w: face.w / frame.width,
                t: now,
              };
              const running = countdownRef.current;
              if (running) {
                // Mid-countdown: the face must stay where the countdown began.
                if (
                  Math.abs(sample.cx - running.ref.cx) <= HOLD_TOLERANCE &&
                  Math.abs(sample.cy - running.ref.cy) <= HOLD_TOLERANCE &&
                  Math.abs(sample.w - running.ref.w) <= running.ref.w * COUNTDOWN_SIZE_TOLERANCE
                ) {
                  running.lastGoodAt = now;
                } else {
                  cancelCountdown(); // moved: back to settling, then 3 again
                  holdRef.current = [sample];
                }
              } else {
                const hold = holdRef.current;
                hold.push(sample);
                while (hold.length > 1 && now - hold[0].t > HOLD_MAX_AGE_MS) hold.shift();
                // Judge stillness on the shortest recent window that has
                // enough samples over enough time, so an early wobble ages
                // out instead of delaying the countdown.
                while (hold.length > HOLD_SAMPLES && now - hold[1].t >= HOLD_MIN_SPAN_MS) hold.shift();
              }
              setLive("holding");
            } else if (face) {
              // Face in frame, but not properly inside the guide.
              setNote(null);
              cancelCountdown();
              holdRef.current = [];
              setLive("detected");
            } else {
              setNote(null);
              cancelCountdown();
              holdRef.current = [];
              failuresRef.current = 0; // person gone — start the cooldown ladder over
              setLive("searching");
            }
            // Only a face that has stayed in the guide without moving for
            // the whole window starts the countdown (the capture itself
            // happens when the countdown ends, if the face is still good).
            const hold = holdRef.current;
            if (
              video &&
              !countdownRef.current &&
              hold.length >= HOLD_SAMPLES &&
              hold[hold.length - 1].t - hold[0].t >= HOLD_MIN_SPAN_MS &&
              isStill(hold)
            ) {
              const n = hold.length;
              beginCountdown(video, {
                cx: hold.reduce((a, h) => a + h.cx, 0) / n,
                cy: hold.reduce((a, h) => a + h.cy, 0) / n,
                w: hold.reduce((a, h) => a + h.w, 0) / n,
              });
            }
          }
        } catch {
          if (cancelled) return;
          delay = DETECT_ERROR_DELAY_MS;
        }
      }
      timer = window.setTimeout(tick, delay);
    }

    void tick();
    return () => {
      cancelled = true;
      abort.abort();
      window.clearTimeout(timer);
      cancelCountdown();
    };
  }, [cameraReady, stage, verify, beginCountdown, cancelCountdown]);

  // Verified — hand the identity to the parent, which starts the task
  // (timer + geolocation) through the existing flow. The parent re-renders
  // on its own clock (a fresh `onVerified` each time), so the callback is
  // read through a ref: the delay must not restart, and the hand-off must
  // fire exactly once.
  useEffect(() => {
    if (stage !== "verified" || !identity || !shotUrl || !tokenRef.current) return;
    handedOffRef.current = false;
    const timer = setTimeout(() => {
      if (handedOffRef.current) return;
      handedOffRef.current = true;
      const token = tokenRef.current;
      tokenRef.current = null;
      onVerifiedRef.current({
        userId: identity.userId,
        name: identity.name,
        similarity: identity.similarity,
        photoDataUrl: shotUrl,
        token: token!.token,
        tokenExpiresAt: token!.expiresAt,
      });
    }, WELCOME_MS);
    return () => clearTimeout(timer);
  }, [stage, identity, shotUrl]);

  const liveKey: TKey =
    live === "holding"
      ? "holdStill"
      : live === "detected"
        ? "faceDetected"
        : "detectingFace";

  return (
    <main
      ref={mainRef}
      className="selfie-view fixed inset-0 z-50 flex h-[100dvh] w-full flex-col bg-black text-white"
    >
      {/* Live front-camera preview (replaces the design's green placeholder) */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className="absolute inset-0 z-0 h-full w-full scale-x-[-1] object-cover"
      />
      {/* Camera vignette for readable controls */}
      <div aria-hidden="true" className="camera-vignette pointer-events-none absolute inset-0 z-[5]" />

      {/* Top bar — close left, headings centred */}
      <header className="relative z-20 flex flex-col items-center px-6 pl-[max(24px,env(safe-area-inset-left))] pr-[max(24px,env(safe-area-inset-right))] pt-[max(10px,env(safe-area-inset-top))]">
        <div className="flex w-full items-center justify-start">
          <Tooltip label={t("close")}>
            <button
              type="button"
              aria-label={t("close")}
              onClick={onClose}
              className="selfie-close"
            >
              <X className="h-5 w-5" strokeWidth={2.5} />
            </button>
          </Tooltip>
        </div>
        <div className="mt-0.5 text-center">
          <h1 className="anywhere selfie-title text-white drop-shadow-md">
            {t("takeSelfie")}
          </h1>
          <p className="anywhere selfie-subtitle font-normal tracking-wide text-gray-200/90 drop-shadow-sm">
            {t("positionFace")}
          </p>
        </div>
      </header>

      {/* Camera states */}
      {status === "starting" && stage === "camera" && (
        <p className="absolute inset-x-0 top-1/2 z-10 -translate-y-1/2 text-center text-[15px] text-white/70">
          {t("startingCamera")}
        </p>
      )}
      {cameraError && errorKey && (
        <button
          type="button"
          onClick={handleRetryTap}
          className="absolute inset-x-10 top-1/2 z-10 -translate-y-1/2 rounded-xl bg-black/60 px-5 py-3 text-center text-[14px] leading-relaxed text-white/85"
        >
          {t(errorKey)}
        </button>
      )}

      {/* Face frame: oval guide + outer corner brackets.
          Sized by the leftover space (header + sheet) so it never
          overflows or gets cropped on short screens. */}
      <div className="selfie-guide-area relative z-10 flex w-full flex-1 items-center justify-center">
        <div ref={guideRef} aria-hidden="true" className="selfie-guide">
          <span className="pointer-events-none absolute -left-3.5 -top-3.5 h-10 w-10 rounded-tl-2xl border-l-[3.5px] border-t-[3.5px] border-white/95 drop-shadow-sm" />
          <span className="pointer-events-none absolute -right-3.5 -top-3.5 h-10 w-10 rounded-tr-2xl border-r-[3.5px] border-t-[3.5px] border-white/95 drop-shadow-sm" />
          <span className="pointer-events-none absolute -bottom-3.5 -left-3.5 h-10 w-10 rounded-bl-2xl border-b-[3.5px] border-l-[3.5px] border-white/95 drop-shadow-sm" />
          <span className="pointer-events-none absolute -bottom-3.5 -right-3.5 h-10 w-10 rounded-br-2xl border-b-[3.5px] border-r-[3.5px] border-white/95 drop-shadow-sm" />
          <div className="face-oval-frame pointer-events-none h-full w-full border-[3px] border-white/95" />
          {/* 3 → 2 → 1, centred in the guide; the capture follows the 1 */}
          {countdown !== null && stage === "camera" && (
            <div
              key={countdown}
              aria-hidden="true"
              data-testid="selfie-countdown"
              data-count={countdown}
              className="selfie-count pointer-events-none absolute inset-0 flex items-center justify-center"
              style={{ animationDuration: `${COUNTDOWN_STEP_MS}ms` }}
            >
              {countdown}
            </div>
          )}
        </div>
      </div>

      {/* Frozen frame + status pill while verifying/verified */}
      {stage === "verifying" && shotUrl && (
        <Review url={shotUrl} label={t("verifyingLabel")} icon={<Loader2 className="h-5 w-5 animate-spin text-white" />} />
      )}
      {stage === "verified" && shotUrl && identity && (
        <Review
          url={shotUrl}
          label={t("welcomeName").replace("{name}", identity.name)}
          icon={<Check className="h-6 w-6 text-white" strokeWidth={3} />}
        />
      )}

      {/* Bottom control sheet: live detection status (no capture button —
          verification starts on its own once the face is still). */}
      <footer className="relative z-20 w-full">
        <div
          className="selfie-sheet selfie-sheet-inner flex flex-col items-center px-8"
          style={{ paddingBottom: "max(20px, calc(env(safe-area-inset-bottom) + 10px))" }}
        >
          <div className="flex min-h-[96px] items-center justify-center">
            <div
              role="status"
              aria-live="polite"
              className={`selfie-status flex min-w-0 max-w-full items-center gap-2.5 rounded-2xl bg-black/60 px-5 py-2.5 backdrop-blur-sm${
                live === "holding" && !note ? " selfie-status-hold" : ""
              }`}
            >
              {note && stage === "camera" && (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-white/80" />
              )}
              <span className="anywhere text-center text-[15px] font-semibold leading-snug text-white">
                {note ?? t(liveKey)}
              </span>
            </div>
          </div>
          <div className="-mb-2 mt-2.5 h-1 w-32 rounded-full bg-white/20" />
        </div>
      </footer>
    </main>
  );
}

/**
 * True when the face box sits inside the oval guide and is large enough
 * to verify. The detection frame is cover-cropped to the viewport, so its
 * pixels map linearly onto the screen; the preview is mirrored, hence the
 * flipped x. A face outside the guide never triggers verification.
 */
/** Quality-issue code from the face service -> guidance text key. */
function issueKey(issue?: string): TKey {
  switch (issue) {
    case "too_far":
      return "faceIssueTooFar";
    case "too_close":
      return "faceIssueTooClose";
    case "too_dark":
      return "faceIssueTooDark";
    case "too_bright":
      return "faceIssueTooBright";
    case "blurry":
      return "faceIssueBlurry";
    case "turn_head":
      return "faceIssueTurnHead";
    case "multiple_faces":
      return "faceIssueMultiple";
    default:
      return "faceUncertain";
  }
}

function fitsGuide(
  face: { x: number; y: number; w: number; h: number },
  frame: { width: number; height: number },
  guide: DOMRect,
  view: DOMRect,
): boolean {
  const vw = view.width;
  const vh = view.height;
  const cx = view.left + vw - ((face.x + face.w / 2) / frame.width) * vw;
  const cy = view.top + ((face.y + face.h / 2) / frame.height) * vh;
  const gx = guide.left + guide.width / 2;
  const gy = guide.top + guide.height / 2;
  // Oval radii match .face-oval-frame (50% x / 46% y).
  const rx = guide.width * 0.5;
  const ry = guide.height * 0.46;
  // Centre must be in the inner part of the oval (not hugging the edge).
  const inside =
    Math.abs(cx - gx) <= rx * 0.6 && Math.abs(cy - gy) <= ry * 0.6;
  // Face must be close enough to be clear, and not larger than the guide.
  const width = (face.w / frame.width) * vw;
  const clear = width >= guide.width * 0.4 && width <= guide.width * 0.95;
  return inside && clear;
}

/** True when the face barely moved or changed size across the hold window. */
function isStill(samples: { cx: number; cy: number; w: number }[]): boolean {
  const n = samples.length;
  const mean = samples.reduce(
    (acc, s) => ({ cx: acc.cx + s.cx / n, cy: acc.cy + s.cy / n, w: acc.w + s.w / n }),
    { cx: 0, cy: 0, w: 0 },
  );
  return samples.every(
    (s) =>
      Math.abs(s.cx - mean.cx) <= HOLD_TOLERANCE &&
      Math.abs(s.cy - mean.cy) <= HOLD_TOLERANCE &&
      Math.abs(s.w - mean.w) <= mean.w * 0.1,
  );
}

/** Frozen frame with status pill while verifying/verified. */
function Review({
  url,
  label,
  icon,
}: {
  url: string;
  label: string;
  icon?: React.ReactNode;
}) {
  const { t } = useI18n();
  return (
    <>
      <img
        src={url}
        alt={t("a11yCapturedSelfie")}
        className="absolute inset-0 h-full w-full object-cover"
      />
      <div className="absolute inset-x-0 top-[max(120px,calc(env(safe-area-inset-top)+90px))] z-10 flex justify-center px-6">
        <div className="flex min-w-0 max-w-full items-center gap-2.5 rounded-2xl bg-black/60 px-5 py-2.5 backdrop-blur-sm">
          {icon}
          <span className="anywhere text-center text-[15px] font-semibold leading-snug text-white">
            {label}
          </span>
        </div>
      </div>
    </>
  );
}
