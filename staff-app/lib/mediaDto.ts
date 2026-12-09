/**
 * What the browser receives for a stored media row.
 *
 * A stored value (a disk path or a private Vercel Blob URL) never leaves the
 * server: every API response describes media by a same-origin reference to
 * /api/media-source, which resolves the row, authorises the caller and
 * serves the bytes. A private Blob URL handed to a browser loads nothing
 * (403) — that is why reports showed broken photos, silent audio and
 * missing videos once storage became private.
 */

import { mediaSourcePath, mimeForName } from "./mediaUrls";
import { displayFileName, storedBaseName, type StoredAttachmentKind } from "./mediaTypes";

export interface AttachmentRowLike {
  id: number | string;
  file_path: string | null;
  optimized_path?: string | null;
  file_type: string | null;
  duration_secs?: number | null;
}

export interface AudioRowLike {
  id: number | string;
  audio_file_path: string | null;
  duration_secs?: number | null;
}

export interface MediaDescriptor {
  /** Inline source (img/video/audio src, or a document preview). */
  url: string;
  /** Same file as a download (Content-Disposition: attachment). */
  downloadUrl: string;
  mime: string;
  fileName: string;
}

export interface AttachmentDto extends MediaDescriptor {
  id: string;
  kind: StoredAttachmentKind;
  /** Display derivative of a photo, when one exists. */
  optimizedUrl?: string;
  duration?: number;
}

export interface AudioDto extends MediaDescriptor {
  id: string;
  duration: number;
}

/** The stored kind of an attachment row; anything unknown is treated as a document. */
export function attachmentKind(fileType: string | null | undefined): StoredAttachmentKind {
  if (fileType === "photo" || fileType === "video") return fileType;
  return "document";
}

function hintOf(kind: StoredAttachmentKind): "image" | "video" | "document" {
  return kind === "photo" ? "image" : kind;
}

export function attachmentDto(row: AttachmentRowLike): AttachmentDto {
  const id = Number(row.id);
  const kind = attachmentKind(row.file_type);
  const stored = String(row.file_path ?? "");
  return {
    id: String(row.id),
    kind,
    url: mediaSourcePath("attachment", id),
    downloadUrl: mediaSourcePath("attachment", id, { download: true }),
    optimizedUrl: row.optimized_path ? mediaSourcePath("attachment_optimized", id) : undefined,
    mime: mimeForName(storedBaseName(stored), hintOf(kind)),
    fileName: displayFileName(stored, kind, id),
    duration: row.duration_secs ?? undefined,
  };
}

export function audioDto(row: AudioRowLike): AudioDto {
  const id = Number(row.id);
  const stored = String(row.audio_file_path ?? "");
  return {
    id: String(row.id),
    url: mediaSourcePath("audio_log", id),
    downloadUrl: mediaSourcePath("audio_log", id, { download: true }),
    mime: mimeForName(storedBaseName(stored), "audio"),
    fileName: displayFileName(stored, "audio", id),
    duration: row.duration_secs ?? 0,
  };
}

/** Registered face photo of a member, or null when none is stored. */
export function staffPhotoUrl(userId: number | string | null | undefined, photoPath: string | null | undefined): string | null {
  if (!photoPath || userId == null) return null;
  const id = Number(userId);
  return Number.isSafeInteger(id) && id > 0 ? mediaSourcePath("staff_photo", id) : null;
}
