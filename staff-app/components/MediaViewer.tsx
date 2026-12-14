"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, X, Pause, Play, RotateCcw, FileText, Download, ExternalLink } from "lucide-react";
import { useI18n } from "./I18nProvider";
import type { Attachment } from "@/lib/types";
import { Tooltip } from "@/components/Tooltip";

/** MM:SS for player readouts. */
function fmt(total: number): string {
  const m = Math.floor(total / 60);
  const s = Math.floor(total % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** A media element's error in one readable line, for the browser console. */
function mediaError(el: HTMLMediaElement): string {
  const e = el.error;
  return e ? `media error ${e.code}${e.message ? ` (${e.message})` : ""}` : "no media error reported";
}

/**
 * Starts playback from a user tap and never leaves a rejected play()
 * unhandled. iOS Safari rejects play() (NotAllowedError, NotSupportedError,
 * a load interrupted by another request) in cases where desktop browsers
 * just carry on, and that rejection is the only signal that nothing will
 * play. It must be called synchronously from the tap handler — waiting on
 * anything asynchronous first voids the user gesture on iOS.
 */
function playNow(el: HTMLMediaElement | null, what: string): void {
  if (!el) return;
  el.play().catch((err: DOMException) => {
    console.error(`[media] ${what}: play() failed — ${err.name}: ${err.message}; ${mediaError(el)}`);
  });
}

/**
 * Full-screen media viewer overlay (photos / videos / audio).
 * - Photos: original image at its own aspect ratio, pinch-to-zoom and
 *   pan on touch, double-tap zoom toggle, prev/next navigation.
 * - Videos: native controls, plays inline.
 * - Audio: custom play/pause with progress + restart.
 * Playback requires an explicit user tap (iOS autoplay policy). Each
 * attachment keeps its own player state; opening a new one stops the
 * previous. No object URLs are created here (server paths are used
 * directly), so nothing needs revoking on close.
 */
export default function MediaViewer({
  items,
  initialIndex,
  onClose,
}: {
  items: Attachment[];
  initialIndex: number;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [index, setIndex] = useState(Math.min(Math.max(initialIndex, 0), items.length - 1));
  const current = items[index];

  const stopAllRef = useRef<(() => void) | null>(null);
  const registerStop = useCallback((fn: (() => void) | null) => {
    stopAllRef.current = fn;
  }, []);

  // Escape key closes; arrows navigate (desktop convenience).
  // onClose is read through a ref: the parent passes a new inline function
  // on every render (LaborPage re-renders each second for its clock), and
  // listing it as a dependency would re-run this effect's cleanup — which
  // stops playback — once a second, for audio and video alike.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
      const rtlDoc = document.documentElement.dir === "rtl";
      const step = e.key === "ArrowLeft" ? (rtlDoc ? 1 : -1) : e.key === "ArrowRight" ? (rtlDoc ? -1 : 1) : 0;
      if (step) setIndex((i) => Math.min(items.length - 1, Math.max(0, i + step)));
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      stopAllRef.current?.();
    };
  }, [items.length, stopAllRef]);

  const goTo = useCallback(
    (next: number) => {
      stopAllRef.current?.();
      setIndex(next);
    },
    [stopAllRef],
  );

  return (
    <div
      className="animate-fade-in fixed inset-0 z-[80] flex flex-col bg-black"
      // Safari iOS: stop page-level pinch/double-tap zoom from fighting
      // the viewer's own pinch-zoom on touch devices.
      style={{ touchAction: "none", overscrollBehavior: "contain" }}
    >
      {/* Top bar: close + counter */}
      <div className="relative z-30 flex items-center px-4 pl-[max(16px,env(safe-area-inset-left))] pr-[max(16px,env(safe-area-inset-right))] pt-[max(10px,env(safe-area-inset-top))]">
        <Tooltip label={t("close")}>
          <button
            type="button"
            aria-label={t("close")}
            onClick={() => {
              stopAllRef.current?.();
              onClose();
            }}
            className="flex h-[46px] w-[46px] items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-sm transition active:scale-95"
          >
            <X className="h-6 w-6" strokeWidth={2.2} />
          </button>
        </Tooltip>
        {/* pointer-events-none: the counter spans the full bar width and
            would otherwise sit on top of the close button and swallow its
            taps, leaving the viewer impossible to dismiss. */}
        <span className="pointer-events-none absolute inset-x-0 text-center text-[15px] font-semibold text-white/80">
          <bdi dir="ltr">{index + 1} / {items.length}</bdi>
        </span>
      </div>

      {/* Media area */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        {current?.kind === "photo" && (
          <ZoomableImage
            key={current.id}
            src={current.optimizedUrl ?? current.url}
            alt={t("a11yPhotoAttachment")}
            hasPrev={index > 0}
            hasNext={index < items.length - 1}
            onPrev={() => goTo(index - 1)}
            onNext={() => goTo(index + 1)}
          />
        )}
        {current?.kind === "video" && (
          <VideoPlayer key={current.id} src={current.url} registerStop={registerStop} />
        )}
        {current?.kind === "document" && <DocumentPanel key={current.id} item={current} />}
        {current?.kind === "audio" && (
          <AudioPlayer
            key={current.id}
            src={current.url}
            duration={current.duration ?? 0}
            name={current.id}
            registerStop={registerStop}
          />
        )}
      </div>

      {/* Prev / next for multi-item galleries */}
      {items.length > 1 && (
        <div className="z-30 flex items-center justify-center gap-[70px] pb-[max(18px,env(safe-area-inset-bottom))]">
          <Tooltip label={t("a11yPrevAttachment")}>
            <button
              type="button"
              aria-label={t("a11yPrevAttachment")}
              disabled={index === 0}
              onClick={() => goTo(index - 1)}
              className="flex h-[52px] w-[52px] items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-sm transition active:scale-95 disabled:opacity-30"
            >
              <ArrowLeft className="rtl-flip h-6 w-6" />
            </button>
          </Tooltip>
          <Tooltip label={t("a11yNextAttachment")}>
            <button
              type="button"
              aria-label={t("a11yNextAttachment")}
              disabled={index === items.length - 1}
              onClick={() => goTo(index + 1)}
              className="flex h-[52px] w-[52px] items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-sm transition active:scale-95 disabled:opacity-30"
            >
              <ArrowRight className="rtl-flip h-6 w-6" />
            </button>
          </Tooltip>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Photo: pinch-to-zoom + pan, double-tap toggle, tap zones navigate.  */
/* ------------------------------------------------------------------ */

function ZoomableImage({
  src,
  alt,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
}: {
  src: string;
  alt: string;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  const [scale, setScale] = useState(1);
  const [tx, setTx] = useState(0);
  const [ty, setTy] = useState(0);
  const state = useRef({
    mode: 0 as 0 | 1 | 2, // idle | pinch | pan
    startDist: 0,
    startScale: 1,
    startX: 0,
    startY: 0,
    startTx: 0,
    startTy: 0,
    lastTap: 0,
  });

  const clampPan = useCallback((s: number, x: number, y: number) => {
    const lim = ((s - 1) * 50) / s; // % of half-size, keeps image on screen
    return {
      x: Math.max(-lim, Math.min(lim, x)),
      y: Math.max(-lim, Math.min(lim, y)),
    };
  }, []);

  const onTouchStart = (e: React.TouchEvent) => {
    const st = state.current;
    if (e.touches.length === 2) {
      const [a, b] = [e.touches[0], e.touches[1]];
      st.mode = 1;
      st.startDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      st.startScale = scale;
    } else if (e.touches.length === 1) {
      const now = Date.now();
      if (now - st.lastTap < 300) {
        // double tap: toggle zoom
        const next = scale > 1 ? 1 : 2.5;
        setScale(next);
        setTx(0);
        setTy(0);
        st.mode = 0;
        st.lastTap = 0;
        return;
      }
      st.lastTap = now;
      if (scale > 1) {
        st.mode = 2;
        st.startX = e.touches[0].clientX;
        st.startY = e.touches[0].clientY;
        st.startTx = tx;
        st.startTy = ty;
      }
    }
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const st = state.current;
    if (st.mode === 1 && e.touches.length === 2) {
      const [a, b] = [e.touches[0], e.touches[1]];
      const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      const next = Math.max(1, Math.min(5, (st.startScale * dist) / (st.startDist || 1)));
      setScale(next);
      if (next <= 1) {
        setTx(0);
        setTy(0);
      }
    } else if (st.mode === 2 && e.touches.length === 1) {
      const dx = ((e.touches[0].clientX - st.startX) / window.innerWidth) * 100;
      const dy = ((e.touches[0].clientY - st.startY) / window.innerHeight) * 100;
      const c = clampPan(scale, st.startTx + dx, st.startTy + dy);
      setTx(c.x);
      setTy(c.y);
    }
  };

  const onTouchEnd = () => {
    const st = state.current;
    st.mode = 0;
    if (scale <= 1) {
      setScale(1);
      setTx(0);
      setTy(0);
    } else {
      const c = clampPan(scale, tx, ty);
      setTx(c.x);
      setTy(c.y);
    }
  };

  // Single taps near the edges navigate (only at 1x, so zoom gestures
  // never accidentally flip pages).
  const edgeTap = (e: React.MouseEvent, dir: -1 | 1) => {
    if (scale > 1) return;
    if (dir === -1 && hasPrev) onPrev();
    if (dir === 1 && hasNext) onNext();
  };

  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        draggable={false}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        className="max-h-full max-w-full select-none object-contain transition-transform duration-100"
        style={{
          transform: `translate(${tx}%, ${ty}%) scale(${scale})`,
          touchAction: "none",
        }}
      />
      {/* Edge tap zones for photo navigation */}
      <div className="absolute inset-y-0 start-0 w-[18%]" onClick={(e) => edgeTap(e, -1)} aria-hidden="true" />
      <div className="absolute inset-y-0 end-0 w-[18%]" onClick={(e) => edgeTap(e, 1)} aria-hidden="true" />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Video: native controls, inline playback on user action.             */
/* ------------------------------------------------------------------ */

function VideoPlayer({
  src,
  registerStop,
}: {
  src: string;
  registerStop: (fn: (() => void) | null) => void;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    registerStop(() => ref.current?.pause());
    return () => registerStop(null);
  }, [registerStop]);
  return (
    <video
      ref={ref}
      src={src}
      controls
      playsInline
      autoPlay
      onError={(e) => console.error(`[media] video: ${mediaError(e.currentTarget)}`)}
      className="max-h-full max-w-full"
    />
  );
}

/* ------------------------------------------------------------------ */
/* Audio: custom play/pause with real duration + progress + restart.   */
/* ------------------------------------------------------------------ */

function AudioPlayer({
  src,
  duration,
  name,
  registerStop,
}: {
  src: string;
  duration: number;
  name: string;
  registerStop: (fn: (() => void) | null) => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [total, setTotal] = useState(duration || 0);

  useEffect(() => {
    registerStop(() => {
      ref.current?.pause();
    });
    return () => registerStop(null);
  }, [registerStop]);

  const toggle = () => {
    const el = ref.current;
    if (!el) return;
    if (el.paused) playNow(el, "audio");
    else el.pause();
  };

  const restart = () => {
    const el = ref.current;
    if (!el) return;
    el.currentTime = 0;
    playNow(el, "audio restart");
  };

  return (
    <div className="flex w-full max-w-[340px] flex-col items-center gap-5 rounded-[28px] bg-[#EFEAFB] px-6 py-7">
      <AudioWave />
      <div className="flex items-center gap-6">
        <Tooltip label={t("a11yRestart")}>
          <button
            type="button"
            aria-label={t("a11yRestart")}
            onClick={restart}
            className="flex h-[48px] w-[48px] items-center justify-center rounded-full bg-white text-charcoal shadow transition active:scale-95"
          >
            <RotateCcw className="h-5 w-5" />
          </button>
        </Tooltip>
        <Tooltip label={playing ? t("pause") : t("play")}>
          <button
            type="button"
            aria-label={playing ? t("pause") : t("play")}
            onClick={toggle}
            className="flex h-[72px] w-[72px] items-center justify-center rounded-full bg-[#6C5CE7] text-white shadow-lg transition active:scale-95"
          >
            {playing ? (
              <Pause className="h-7 w-7 fill-white" />
            ) : (
              <Play className="ml-[3px] h-7 w-7 fill-white" />
            )}
          </button>
        </Tooltip>
      </div>
      {/* Progress */}
      <div className="w-full">
        <div className="h-[6px] w-full overflow-hidden rounded-full bg-white/70">
          <div
            className="h-full rounded-full bg-[#6C5CE7] transition-[width] duration-200"
            style={{ width: `${total > 0 ? Math.min(100, (pos / total) * 100) : 0}%` }}
          />
        </div>
        <div className="mt-2 flex justify-between text-[13px] font-semibold tabular-nums text-charcoal/70">
          <span>{fmt(pos)}</span>
          <span>{fmt(total)}</span>
        </div>
      </div>
      <audio
        ref={ref}
        src={src}
        preload="auto"
        aria-label={`Audio recording ${name}`}
        onError={(e) => console.error(`[media] audio: ${mediaError(e.currentTarget)}`)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setPos(0);
        }}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setTotal(d);
        }}
        onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)}
        style={{
          // iOS Safari suspends playback of display:none media elements —
          // keep the element rendered but visually invisible instead.
          position: "absolute",
          width: 1,
          height: 1,
          opacity: 0,
          pointerEvents: "none",
        }}
      />
    </div>
  );
}

function AudioWave() {
  return (
    <svg viewBox="0 0 40 20" className="h-[44px] w-[70px]" aria-hidden="true">
      {[3, 8, 13, 18, 23, 28, 33, 37].map((x, i) => (
        <line
          key={x}
          x1={x}
          x2={x}
          y1={i % 2 === 0 ? 4 : 2}
          y2={i % 2 === 0 ? 16 : 18}
          stroke="#6C5CE7"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      ))}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Document: name tile with open (inline where the browser can) and   */
/* download. Both go through the authorised media-source route.       */
/* ------------------------------------------------------------------ */

function DocumentPanel({ item }: { item: Attachment }) {
  const name = item.fileName ?? "Document";
  return (
    <div className="flex w-full max-w-[340px] flex-col items-center gap-5 rounded-[28px] bg-white px-6 py-7">
      <FileText className="h-[56px] w-[56px] text-charcoal" strokeWidth={1.6} />
      <p className="anywhere text-center text-[16px] font-semibold text-charcoal">{name}</p>
      <div className="flex w-full gap-3">
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className="flex flex-1 items-center justify-center gap-2 rounded-full bg-[#6C5CE7] px-4 py-3 text-[15px] font-semibold text-white"
        >
          <ExternalLink className="h-5 w-5" /> Open
        </a>
        <a
          href={item.downloadUrl ?? item.url}
          download={name}
          className="flex flex-1 items-center justify-center gap-2 rounded-full bg-[#ECEEF6] px-4 py-3 text-[15px] font-semibold text-charcoal"
        >
          <Download className="h-5 w-5" /> Download
        </a>
      </div>
    </div>
  );
}
