"use client";

import { useState } from "react";
import { Image as ImageIcon, Mic, Play, X } from "lucide-react";
import { fmtDur, type MediaItem } from "@/lib/data";
import AudioItem from "./AudioItem";
import type { AudioRecording } from "@/lib/data";
import { useAdminI18n } from "@/components/AdminI18nProvider";

type Tab = "media" | "audio";

/**
 * Attachments card: Photos & Videos tab (horizontal thumbnail grid with
 * larger preview modal + in-app video playback) and Audio Recordings tab
 * (separate list with playback). Counts reflect the session data.
 */
export default function AttachmentsCard({
  media,
  audio,
}: {
  media: MediaItem[];
  audio: AudioRecording[];
}) {
  const { t } = useAdminI18n();
  const [tab, setTab] = useState<Tab>("media");
  const [preview, setPreview] = useState<MediaItem | null>(null);

  return (
    <div className="surface p-[18px]">
      <div className="flex items-center gap-[10px]">
        <span className="icon-tile h-[32px] w-[32px] rounded-[9px]"><ImageIcon className="h-[16px] w-[16px]" strokeWidth={2.1} /></span>
        <h2 className="text-[17px] font-bold tracking-[-0.015em] text-charcoal">{t("media.attachments")}</h2>
      </div>

      {/* Tabs */}
      <div className="segmented mt-[14px] grid w-full grid-cols-2">
        <button
          type="button"
          onClick={() => setTab("media")}
          aria-pressed={tab === "media"}
        >
          {t("transcriptions.photosVideos")} ({media.length})
        </button>
        <button
          type="button"
          onClick={() => setTab("audio")}
          aria-pressed={tab === "audio"}
        >
          {t("transcriptions.audioRecordings")} ({audio.length})
        </button>
      </div>

      {tab === "media" && (
        <div className="mt-[14px] flex gap-[12px] overflow-x-auto pb-1">
          {media.map((m) => (
            <button
              key={m.id}
              type="button"
              aria-label={t("media.previewKind", { kind: m.kind })}
              onClick={() => setPreview(m)}
              className="relative h-[104px] w-[148px] shrink-0 overflow-hidden rounded-[14px] transition hover:opacity-90"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={m.url} alt={t(m.kind === "video" ? "media.video" : "media.photo")} className="h-full w-full object-cover" />
              {m.kind === "photo" ? (
                <span className="absolute end-[6px] top-[6px] flex h-[20px] w-[20px] items-center justify-center rounded-full bg-black/45">
                  <ImageIcon className="h-[12px] w-[12px] text-white" strokeWidth={2.2} />
                </span>
              ) : (
                <>
                  <span className="absolute inset-0 bg-black/20" />
                  <span className="absolute inset-0 flex items-center justify-center">
                    <Play className="h-[30px] w-[30px] fill-white text-white drop-shadow" />
                  </span>
                  <span className="absolute bottom-[6px] end-[6px] rounded-full bg-black/65 px-[8px] py-[2px] text-[11px] font-semibold tabular-nums text-white">
                    {fmtDur(m.duration ?? 0)}
                  </span>
                </>
              )}
            </button>
          ))}
        </div>
      )}

      {tab === "audio" && (
        <div className="mt-[14px] flex flex-col gap-[10px]">
          {audio.map((rec) => (
            <AudioItem key={rec.id} rec={rec} />
          ))}
        </div>
      )}

      {/* Larger preview modal — photos inline, videos playable */}
      {preview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-8"
          role="dialog"
          aria-modal="true"
          onClick={() => setPreview(null)}
        >
          <div
            className="relative max-h-[86vh] max-w-[860px] overflow-hidden rounded-[20px] bg-black"
            onClick={(e) => e.stopPropagation()}
          >
            {preview.kind === "photo" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview.url} alt={t("media.photo")} className="max-h-[80vh] w-auto object-contain" />
            ) : (
              <video src={preview.url} controls autoPlay className="max-h-[80vh] w-auto" />
            )}
            <button
              type="button"
              aria-label={t("media.closePreview")}
              onClick={() => setPreview(null)}
              className="absolute end-[10px] top-[10px] flex h-[36px] w-[36px] items-center justify-center rounded-full bg-black/60 text-white transition active:scale-95"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
      )}

      {/* Audio tab indicator icon (kept for parity with reference header) */}
      {tab === "audio" && (
        <div className="sr-only">
          <Mic />
        </div>
      )}
    </div>
  );
}
