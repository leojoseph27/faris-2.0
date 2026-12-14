"use client";

import { useState } from "react";
import { AlertTriangle, Download, ExternalLink, FileText, Image as ImageIcon, Play, X } from "lucide-react";
import { fmtDur, type MediaItem } from "@/lib/data";
import AudioItem from "./AudioItem";
import type { AudioRecording } from "@/lib/data";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { Tooltip } from "@/components/Tooltip";

type Tab = "media" | "documents" | "audio";

/**
 * Attachments card — the single media viewer shared by the Admin and
 * Super Admin report pages (both render ReportDetail).
 *
 * Every URL here is an authorised `/api/media-source?ref=…` reference: the
 * browser never sees a storage URL, and the server re-checks department
 * access on each request. Tabs: Photos & Videos (thumbnails + full-size
 * modal), Documents (open / download) and Audio Recordings.
 */
export default function AttachmentsCard({
  media,
  audio,
}: {
  media: MediaItem[];
  audio: AudioRecording[];
}) {
  const { t } = useAdminI18n();
  const visual = media.filter((m) => m.kind === "photo" || m.kind === "video");
  const documents = media.filter((m) => m.kind === "document");
  const [tab, setTab] = useState<Tab>("media");
  const [preview, setPreview] = useState<MediaItem | null>(null);

  return (
    <div className="surface p-[18px]">
      <div className="flex items-center gap-[10px]">
        <span className="icon-tile h-[32px] w-[32px] rounded-[9px]"><ImageIcon className="h-[16px] w-[16px]" strokeWidth={2.1} /></span>
        <h2 className="text-[17px] font-bold tracking-[-0.015em] text-charcoal">{t("media.attachments")}</h2>
      </div>

      {/* Tabs */}
      <div className="segmented mt-[14px] grid w-full grid-cols-3">
        <button type="button" onClick={() => setTab("media")} aria-pressed={tab === "media"}>
          {t("transcriptions.photosVideos")} ({visual.length})
        </button>
        <button type="button" onClick={() => setTab("documents")} aria-pressed={tab === "documents"}>
          {t("media.documentsTab")} ({documents.length})
        </button>
        <button type="button" onClick={() => setTab("audio")} aria-pressed={tab === "audio"}>
          {t("transcriptions.audioRecordings")} ({audio.length})
        </button>
      </div>

      {tab === "media" && (
        visual.length === 0 ? (
          <EmptyState />
        ) : (
          <div className="mt-[14px] flex gap-[12px] overflow-x-auto pb-1">
            {visual.map((m) => (
              <Thumbnail key={m.id} item={m} onOpen={() => setPreview(m)} />
            ))}
          </div>
        )
      )}

      {tab === "documents" && (
        documents.length === 0 ? (
          <EmptyState />
        ) : (
          <ul className="mt-[14px] flex flex-col gap-[10px]">
            {documents.map((d) => (
              <DocumentRow key={d.id} item={d} />
            ))}
          </ul>
        )
      )}

      {tab === "audio" && (
        audio.length === 0 ? (
          <EmptyState />
        ) : (
          <div className="mt-[14px] flex flex-col gap-[10px]">
            {audio.map((rec) => (
              <AudioItem key={rec.id} rec={rec} />
            ))}
          </div>
        )
      )}

      {preview && <PreviewModal item={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

function EmptyState() {
  const { t } = useAdminI18n();
  return <p className="mt-[14px] text-[14px] text-charcoal/50">{t("media.none")}</p>;
}

/** Thumbnail tile. Videos show their first frame via preload="metadata". */
function Thumbnail({ item, onOpen }: { item: MediaItem; onOpen: () => void }) {
  const { t } = useAdminI18n();
  const [failed, setFailed] = useState(false);
  const isVideo = item.kind === "video";
  const label = t(isVideo ? "media.video" : "media.photo");

  return (
    <Tooltip label={t("media.previewKind", { kind: label })}>
      <button
        type="button"
        aria-label={t("media.previewKind", { kind: label })}
        onClick={onOpen}
        className="relative h-[104px] w-[148px] shrink-0 overflow-hidden rounded-[14px] bg-[#1F2433] transition hover:opacity-90"
      >
        {failed ? (
          <span className="flex h-full w-full flex-col items-center justify-center gap-1 px-2 text-center text-[11px] font-semibold text-white/80">
            <AlertTriangle className="h-[18px] w-[18px]" />
            {t("media.loadFailed")}
          </span>
        ) : isVideo ? (
          <video
            // #t= nudges Safari to paint the first frame as a poster.
            src={`${item.url}#t=0.1`}
            preload="metadata"
            muted
            playsInline
            onError={() => setFailed(true)}
            className="pointer-events-none h-full w-full object-cover"
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={item.optimizedUrl ?? item.url}
            alt={label}
            loading="lazy"
            onError={() => setFailed(true)}
            className="h-full w-full object-cover"
          />
        )}
        {!isVideo ? (
          <span className="absolute end-[6px] top-[6px] flex h-[20px] w-[20px] items-center justify-center rounded-full bg-black/45">
            <ImageIcon className="h-[12px] w-[12px] text-white" strokeWidth={2.2} />
          </span>
        ) : (
          <>
            <span className="absolute inset-0 bg-black/20" />
            <span className="absolute inset-0 flex items-center justify-center">
              <Play className="h-[30px] w-[30px] fill-white text-white drop-shadow" />
            </span>
            {item.duration ? (
              <span className="absolute bottom-[6px] end-[6px] rounded-full bg-black/65 px-[8px] py-[2px] text-[11px] font-semibold tabular-nums text-white">
                {fmtDur(item.duration)}
              </span>
            ) : null}
          </>
        )}
      </button>
    </Tooltip>
  );
}

function DocumentRow({ item }: { item: MediaItem }) {
  const { t } = useAdminI18n();
  const name = item.fileName ?? t("media.document");
  return (
    <li className="flex items-center gap-[12px] rounded-[16px] border border-[var(--g-hairline)] bg-[#FBFBFE] px-[14px] py-[10px]">
      <FileText className="h-[22px] w-[22px] shrink-0 text-accent" strokeWidth={2} />
      <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-charcoal" title={name}>
        {name}
      </span>
      <a
        href={item.url}
        target="_blank"
        rel="noopener noreferrer"
        className="flex items-center gap-1 rounded-full bg-white px-[12px] py-[6px] text-[13px] font-semibold text-accent shadow-[0_2px_8px_rgba(30,41,82,0.10)]"
      >
        <ExternalLink className="h-[14px] w-[14px]" /> {t("media.open")}
      </a>
      <a
        href={item.downloadUrl ?? item.url}
        download={name}
        className="flex items-center gap-1 rounded-full bg-white px-[12px] py-[6px] text-[13px] font-semibold text-charcoal shadow-[0_2px_8px_rgba(30,41,82,0.10)]"
      >
        <Download className="h-[14px] w-[14px]" /> {t("media.download")}
      </a>
    </li>
  );
}

/** Full-size modal: the original photo at its own aspect ratio, or a playable video. */
function PreviewModal({ item, onClose }: { item: MediaItem; onClose: () => void }) {
  const { t } = useAdminI18n();
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const isVideo = item.kind === "video";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-8"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <div
        className="relative flex max-h-[90vh] max-w-[min(92vw,1100px)] flex-col items-center overflow-hidden rounded-[20px] bg-black"
        onClick={(e) => e.stopPropagation()}
      >
        {!loaded && !failed && (
          <p className="absolute inset-0 flex items-center justify-center text-[14px] text-white/70">{t("media.loading")}</p>
        )}
        {failed ? (
          <div className="flex min-h-[200px] min-w-[320px] flex-col items-center justify-center gap-2 p-8 text-white/85">
            <AlertTriangle className="h-6 w-6" />
            <p className="text-[14px]">{t("media.loadFailed")}</p>
          </div>
        ) : isVideo ? (
          <video
            src={item.url}
            controls
            autoPlay
            playsInline
            onLoadedMetadata={() => setLoaded(true)}
            onError={() => setFailed(true)}
            className="max-h-[80vh] w-auto"
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={item.url}
            alt={t("media.photo")}
            onLoad={() => setLoaded(true)}
            onError={() => setFailed(true)}
            className="max-h-[80vh] w-auto object-contain"
          />
        )}
        <div className="flex w-full justify-end gap-2 bg-black/80 px-3 py-2">
          <a
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1 rounded-full bg-white/15 px-3 py-1 text-[13px] font-semibold text-white"
          >
            <ExternalLink className="h-[14px] w-[14px]" /> {t("media.openOriginal")}
          </a>
          {item.downloadUrl && (
            <a
              href={item.downloadUrl}
              className="flex items-center gap-1 rounded-full bg-white/15 px-3 py-1 text-[13px] font-semibold text-white"
            >
              <Download className="h-[14px] w-[14px]" /> {t("media.download")}
            </a>
          )}
        </div>
        <Tooltip label={t("media.closePreview")}>
          <button
            type="button"
            aria-label={t("media.closePreview")}
            onClick={onClose}
            className="absolute end-[10px] top-[10px] flex h-[36px] w-[36px] items-center justify-center rounded-full bg-black/60 text-white transition active:scale-95"
          >
            <X className="h-5 w-5" />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}
