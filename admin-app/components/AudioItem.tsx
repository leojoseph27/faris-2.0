"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Pause, Play } from "lucide-react";
import { fmtDur, type AudioRecording } from "@/lib/data";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { audioName } from "@/lib/i18n";
import { Tooltip } from "@/components/Tooltip";

/** Deterministic decorative waveform bars (one per recording id). */
function waveform(seed: number, bars = 42): number[] {
  const heights: number[] = [];
  let x = seed * 7 + 3;
  for (let i = 0; i < bars; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    heights.push(6 + (x % 22));
  }
  return heights;
}

function hashId(id: string): number {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 9973;
  return h;
}

/**
 * One audio recording row: custom play/pause, waveform, name, duration.
 * Uses the recording's own source (mock silent WAV / server audio).
 */
export default function AudioItem({ rec }: { rec: AudioRecording }) {
  const { t } = useAdminI18n();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0); // 0..1
  const [failed, setFailed] = useState(false);
  const [durationSec, setDurationSec] = useState(rec.durationSec);
  const bars = waveform(hashId(rec.id));

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const onTime = () => {
      if (el.duration > 0) setProgress(el.currentTime / el.duration);
    };
    const onEnd = () => {
      setPlaying(false);
      setProgress(0);
    };
    // The element, not the button, is the source of truth for play state.
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onError = () => {
      setPlaying(false);
      setFailed(true);
    };
    const onMeta = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) setDurationSec(Math.round(el.duration));
    };
    el.addEventListener("timeupdate", onTime);
    el.addEventListener("ended", onEnd);
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("error", onError);
    el.addEventListener("loadedmetadata", onMeta);
    return () => {
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("ended", onEnd);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("error", onError);
      el.removeEventListener("loadedmetadata", onMeta);
    };
  }, []);

  function toggle() {
    const el = audioRef.current;
    if (!el) return;
    if (!el.paused) {
      el.pause();
      return;
    }
    if (failed) {
      // Retry: reload the source (a fresh authorised request).
      setFailed(false);
      el.load();
    }
    el.play().catch(() => {
      setPlaying(false);
      setFailed(true);
    });
  }

  return (
    <div className="flex items-center gap-[14px] rounded-[16px] border border-[var(--g-hairline)] bg-[#FBFBFE] px-[14px] py-[10px]">
      <Tooltip label={playing ? t("media.pause") : t("media.play")}>
        <button
          type="button"
          aria-label={playing ? t("media.pause") : t("media.play")}
          onClick={toggle}
          className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full bg-white text-accent shadow-[0_2px_8px_rgba(30,41,82,0.12)] transition active:scale-95"
        >
          {playing ? (
            <Pause className="h-[20px] w-[20px] fill-accent" />
          ) : (
            <Play className="ml-[2px] h-[20px] w-[20px] fill-accent" />
          )}
        </button>
      </Tooltip>

      <span className="shrink-0 text-[16px] font-bold text-charcoal">{audioName(rec.name, t)}</span>

      {/* Waveform with playback progress */}
      <div className="relative flex h-[30px] flex-1 items-center gap-[3px] overflow-hidden">
        {bars.map((h, i) => {
          const done = i / bars.length <= progress;
          return (
            <span
              key={i}
              className={`w-[4px] rounded-full ${done ? "bg-accent" : "bg-[#B9BDD1]"}`}
              style={{ height: `${h + 8}px` }}
            />
          );
        })}
      </div>

      <span className="shrink-0 text-[15px] font-semibold tabular-nums text-charcoal/70">
        {fmtDur(durationSec)}
      </span>
      {failed && (
        <span role="alert" className="flex shrink-0 items-center gap-1 text-[12px] font-semibold text-red-600">
          <AlertTriangle className="h-[14px] w-[14px]" /> {t("media.playFailed")}
        </span>
      )}

      <audio ref={audioRef} src={rec.url} preload="metadata" className="hidden-audio" />
    </div>
  );
}
