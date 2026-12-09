/**
 * Media kinds, allowed formats, size limits and stored-name rules.
 *
 * Pure (no Node or browser APIs), so the staff client, the upload routes and
 * the media route all apply exactly the same rules:
 *
 *   - which MIME types each kind accepts (validated on the server, never
 *     trusted from the client alone);
 *   - which file extension a MIME type is stored under;
 *   - how a stored name is built, and how the original file name of a
 *     document is recovered from it (no extra database column needed).
 */

export type StoredAttachmentKind = "photo" | "video" | "document";
export type UploadKind = StoredAttachmentKind | "audio";

/** Base MIME type without parameters, lower-cased ("audio/webm;codecs=opus" → "audio/webm"). */
export function baseMime(mime: string | null | undefined): string {
  return String(mime ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
}

/** Documents staff may attach, by base MIME type → stored extension. */
export const DOCUMENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/rtf": "rtf",
  "text/plain": "txt",
  "text/csv": "csv",
});

/** Extension → MIME type for documents (the reverse of DOCUMENT_TYPES). */
export const DOCUMENT_MIME_BY_EXT: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(Object.entries(DOCUMENT_TYPES).map(([mime, ext]) => [ext, mime])),
);

/** `accept` attribute of the staff file picker. */
export const DOCUMENT_ACCEPT = [
  ...Object.keys(DOCUMENT_TYPES),
  ...Object.values(DOCUMENT_TYPES).map((e) => `.${e}`),
].join(",");

const IMAGE_EXT: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heif",
};
const VIDEO_EXT: Readonly<Record<string, string>> = {
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "video/x-m4v": "m4v",
  "video/3gpp": "3gp",
};
const AUDIO_EXT: Readonly<Record<string, string>> = {
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/m4a": "m4a",
  "audio/aac": "aac",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  // iOS Safari can label an audio-only MediaRecorder take "video/mp4".
  "video/mp4": "m4a",
  "video/webm": "webm",
};

/** Upper bound per kind (bytes). Generous: evidence must never be refused for being long. */
export const MAX_UPLOAD_BYTES: Readonly<Record<UploadKind, number>> = Object.freeze({
  photo: 50 * 1024 * 1024,
  video: 2 * 1024 * 1024 * 1024,
  audio: 500 * 1024 * 1024,
  document: 100 * 1024 * 1024,
});

/** Stored extension for an accepted MIME type of `kind`, or null when the type is not accepted. */
export function extensionFor(kind: UploadKind, mime: string): string | null {
  const m = baseMime(mime);
  if (kind === "photo") return IMAGE_EXT[m] ?? null;
  if (kind === "video") return VIDEO_EXT[m] ?? null;
  if (kind === "audio") return AUDIO_EXT[m] ?? null;
  return DOCUMENT_TYPES[m] ?? null;
}

/** The MIME types a kind accepts (what a direct-upload token allows). */
export function allowedMimeTypes(kind: UploadKind): string[] {
  if (kind === "photo") return Object.keys(IMAGE_EXT);
  if (kind === "video") return Object.keys(VIDEO_EXT);
  if (kind === "audio") return Object.keys(AUDIO_EXT);
  return Object.keys(DOCUMENT_TYPES);
}

/**
 * MIME type of a document file the browser could not label (some Android
 * pickers send "" or application/octet-stream): taken from its extension,
 * and only when that extension is an accepted document type.
 */
export function documentMimeFromName(name: string): string | null {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(name);
  return m ? (DOCUMENT_MIME_BY_EXT[m[1].toLowerCase()] ?? null) : null;
}

/** Which stored kind a picked file belongs to, or null when it is not accepted. */
export function kindForPickedFile(mime: string, name: string): { kind: StoredAttachmentKind; mime: string } | null {
  const m = baseMime(mime);
  if (IMAGE_EXT[m]) return { kind: "photo", mime: m };
  if (VIDEO_EXT[m]) return { kind: "video", mime: m };
  if (DOCUMENT_TYPES[m]) return { kind: "document", mime: m };
  const byName = documentMimeFromName(name);
  return byName ? { kind: "document", mime: byName } : null;
}

/** A file name reduced to safe characters for use inside a stored name (no extension). */
export function safeNameStem(name: string): string {
  const stem = name.replace(/\.[^.]*$/, "");
  const cleaned = stem
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 80);
  return cleaned || "file";
}

/** Separator between the generated part of a stored name and a document's original name. */
export const NAME_SEPARATOR = "--";

/**
 * Stored file name (also the Blob pathname):
 *   task<id>-<kind>-<ms>-<rand>[--<original name>].<ext>
 * The "task<id>-<kind>-" prefix is what the server checks a direct upload
 * against, so a client can only ever write under its own task and kind.
 */
export function storedFileName(
  taskId: number,
  kind: UploadKind,
  ext: string,
  unique: string,
  originalName?: string | null,
): string {
  const original = kind === "document" && originalName ? `${NAME_SEPARATOR}${safeNameStem(originalName)}` : "";
  return `task${taskId}-${kind}-${unique}${original}.${ext}`;
}

/** The prefix every stored name of a task's kind starts with. */
export function storedNamePrefix(taskId: number, kind: UploadKind): string {
  return `task${taskId}-${kind}-`;
}

/** True when `name` is a well-formed stored name of this task and kind. */
export function isStoredNameFor(name: string, taskId: number, kind: UploadKind): boolean {
  if (!name.startsWith(storedNamePrefix(taskId, kind))) return false;
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}\.[a-z0-9]{1,5}$/.test(name);
}

/** File-name part of a stored value (a disk path or a Blob URL). */
export function storedBaseName(stored: string): string {
  const noQuery = stored.split(/[?#]/)[0] ?? "";
  const last = noQuery.slice(noQuery.lastIndexOf("/") + 1);
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** Lower-case extension of a stored value, or "" when it has none. */
export function storedExtension(stored: string): string {
  const base = storedBaseName(stored);
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(base);
  return m ? m[1].toLowerCase() : "";
}

/**
 * Display name of a stored attachment: a document's original name when the
 * stored name carries one, otherwise "<Kind> <id>.<ext>".
 */
export function displayFileName(stored: string, kind: StoredAttachmentKind | "audio", id: number | string): string {
  const base = storedBaseName(stored);
  const ext = storedExtension(stored);
  const sep = base.lastIndexOf(NAME_SEPARATOR);
  if (kind === "document" && sep > 0) {
    const stem = base.slice(sep + NAME_SEPARATOR.length).replace(/\.[^.]*$/, "");
    if (stem) return ext ? `${stem}.${ext}` : stem;
  }
  const label = kind === "photo" ? "Photo" : kind === "video" ? "Video" : kind === "audio" ? "Audio" : "Document";
  return ext ? `${label} ${id}.${ext}` : `${label} ${id}`;
}
