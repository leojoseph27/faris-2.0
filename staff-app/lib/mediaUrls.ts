/**
 * Media references and signed-URL handling.
 *
 * The browser never receives a storage path or a storage URL. It receives a
 * reference to a database row — "a<attachmentId>" (original), "o<attachmentId>"
 * (display derivative), "l<audioLogId>" (recording), "p<userId>" (face
 * photo) — as /api/media-source?ref=... That route resolves the reference
 * against the database, authorises the caller, and only then serves the
 * file. A reference that names no row, or somebody else's row, is 404; the
 * route never accepts a URL or a path.
 *
 * With Vercel Blob:
 *   - images: one redirect to a presigned GET URL valid for one hour;
 *   - audio and video: this server streams the file itself in bounded range
 *     windows. Every window request is authorised again and gets a freshly
 *     minted signature, so no signed URL ever reaches the browser and
 *     playback or seeking cannot fail because a URL expired.
 *
 * This module has no dependency on the request context or the database, so
 * its logic can be unit-tested directly.
 */

import { DOCUMENT_MIME_BY_EXT } from "./mediaTypes";

export type MediaRefKind =
  | "attachment"
  | "attachment_optimized"
  | "audio_log"
  | "staff_photo"
  | "verification_evidence";

/** The environment as the validity overrides see it (the real process.env, or a literal in tests). */
export type EnvLike = Readonly<Record<string, string | undefined>>;

export interface MediaRef {
  kind: MediaRefKind;
  id: number;
}

const REF_RE = /^(a|o|l|p|v)([1-9]\d{0,9})$/;
const KIND_BY_PREFIX: Record<string, MediaRefKind> = {
  a: "attachment",
  o: "attachment_optimized",
  l: "audio_log",
  p: "staff_photo",
  v: "verification_evidence",
};
const PREFIX_BY_KIND: Record<MediaRefKind, string> = {
  attachment: "a",
  attachment_optimized: "o",
  audio_log: "l",
  staff_photo: "p",
  verification_evidence: "v",
};

/** Accepts exactly one reference form; anything else (URL, path, text) is null. */
export function parseMediaRef(value: unknown): MediaRef | null {
  if (typeof value !== "string") return null;
  const m = REF_RE.exec(value);
  if (!m) return null;
  return { kind: KIND_BY_PREFIX[m[1]] as MediaRefKind, id: Number(m[2]) };
}

export function mediaRefString(kind: MediaRefKind, id: number): string {
  return `${PREFIX_BY_KIND[kind]}${id}`;
}

export interface MediaSourceQuery {
  inline?: boolean;
  download?: boolean;
}

/** Same-origin path of the media route for one reference. */
export function mediaSourcePath(kind: MediaRefKind, id: number, query: MediaSourceQuery = {}): string {
  const params = new URLSearchParams({ ref: mediaRefString(kind, id) });
  if (query.inline) params.set("inline", "1");
  if (query.download) params.set("download", "1");
  return `/api/media-source?${params.toString()}`;
}

/* ------------------------------------------------------------------ */
/* Stored values                                                        */
/* ------------------------------------------------------------------ */

/** Pathname inside the Blob store when the stored value is a Blob URL, else null. */
export function blobPathnameOf(stored: string): string | null {
  if (!/^https:\/\//i.test(stored)) return null;
  try {
    const u = new URL(stored);
    if (!/(^|\.)blob\.vercel-storage\.com$/i.test(u.hostname)) return null;
    const p = decodeURIComponent(u.pathname.replace(/^\/+/, ""));
    return p || null;
  } catch {
    return null;
  }
}

/** A stored disk path (/uploads/x.jpg or /api/media/x.jpg) reduced to its file name, or null. */
export function diskFileNameOf(stored: string): string | null {
  const m = /^\/(?:uploads|api\/media)\/([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(stored);
  return m ? m[1] : null;
}

const MIME_BY_EXT: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".aac": "audio/aac",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
  ".3gp": "video/3gpp",
};

export type MediaHint = "audio" | "image" | "video" | "document";

/** Content type from the file extension; webm/mp4/m4a depend on what the file is. */
export function mimeForName(name: string, hint: MediaHint = "video"): string {
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot).toLowerCase() : "";
  if (ext === ".webm") return hint === "audio" ? "audio/webm" : "video/webm";
  if (ext === ".mp4" || ext === ".m4a") return hint === "audio" ? "audio/mp4" : "video/mp4";
  const doc = DOCUMENT_MIME_BY_EXT[ext.slice(1)];
  if (doc) return doc;
  if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  return hint === "document" ? "application/octet-stream" : `${hint}/octet-stream`;
}

/**
 * The content type to serve for a stored object. Storage infers a type from
 * the extension, which for a recording is wrong in one direction only: an
 * ".mp4"/".webm" recording is labelled video/*. A recording is always served
 * as audio/*, so every browser hands it to its audio pipeline.
 */
export function servedContentType(stored: string | null | undefined, name: string, hint: MediaHint): string {
  const s = String(stored ?? "").split(";")[0].trim().toLowerCase();
  const known = s && s !== "application/octet-stream" && s !== "binary/octet-stream" ? s : mimeForName(name, hint);
  if (hint === "audio" && known.startsWith("video/")) return `audio/${known.slice("video/".length)}`;
  return known;
}

export function isImageMime(mime: string): boolean {
  return mime.toLowerCase().startsWith("image/");
}

/* ------------------------------------------------------------------ */
/* Byte ranges                                                          */
/* ------------------------------------------------------------------ */

/** Largest window this server forwards from Blob storage in one response. */
export const MEDIA_WINDOW_BYTES = 4 * 1024 * 1024;
/** Validity of the presigned URL an image is redirected to. */
export const SIGNED_IMAGE_TTL_MS = 60 * 60 * 1000;
export const WINDOW_TTL_MS = 10 * 60 * 1000;

export interface ByteRange {
  start: number;
  end: number;
}

export type ParsedRange = ByteRange | "unsatisfiable";

/** Parses a single "bytes=" range against a file size; no header means the whole file. */
export function parseByteRange(header: string | null, size: number): ParsedRange {
  if (size <= 0) return "unsatisfiable";
  const last = size - 1;
  if (!header) return { start: 0, end: last };
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return "unsatisfiable";
  if (m[1] === "") {
    const suffix = Number(m[2]);
    if (suffix === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: last };
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? last : Math.min(Number(m[2]), last);
  if (!Number.isSafeInteger(start) || start > last || start > end) return "unsatisfiable";
  return { start, end };
}

/** The end of the bounded window that begins at `start` (inclusive). */
export function windowEnd(start: number, size: number, windowBytes = MEDIA_WINDOW_BYTES): number {
  return Math.min(start + windowBytes - 1, size - 1);
}

/**
 * Signature validity in milliseconds: null when the environment sets no
 * override (images SIGNED_IMAGE_TTL_MS, windows WINDOW_TTL_MS), otherwise
 * BLOB_SIGNED_URL_TTL_SECONDS for both — used to test expiry quickly.
 */
export function signedUrlTtlOverrideMs(env: EnvLike = process.env): number | null {
  if (env.BLOB_SIGNED_URL_TTL_SECONDS == null || env.BLOB_SIGNED_URL_TTL_SECONDS === "") return null;
  const raw = Number(env.BLOB_SIGNED_URL_TTL_SECONDS);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return Math.min(Math.max(raw, 30), 3600) * 1000;
}

/** Validity of the presigned URL an image is redirected to. */
export function imageTtlMs(env: EnvLike = process.env): number {
  return signedUrlTtlOverrideMs(env) ?? SIGNED_IMAGE_TTL_MS;
}

/** Validity of the presigned URL behind one streamed range window. */
export function windowTtlMs(env: EnvLike = process.env): number {
  return signedUrlTtlOverrideMs(env) ?? WINDOW_TTL_MS;
}

/* ------------------------------------------------------------------ */
/* Signing with a re-mint cache                                         */
/* ------------------------------------------------------------------ */

export interface SignedDelegation {
  delegationToken: string;
  clientSigningToken: string;
  /** ms since epoch; no URL signed with this delegation is valid after it */
  validUntil: number;
}

export type DelegationIssuer = (pathname: string, validUntil: number) => Promise<SignedDelegation>;
export type UrlSigner = (
  delegation: SignedDelegation,
  pathname: string,
  validUntil: number,
) => Promise<string>;

/**
 * How long a delegation lives. A delegation never leaves the server (it is
 * the secret the URLs are minted with), so it is kept much longer than any
 * URL derived from it: without that, every request would need a fresh
 * delegation from the Blob control API. Vercel's own default is one hour.
 */
export const DELEGATION_LIFETIME_MS = 60 * 60 * 1000;

/**
 * Mints presigned URLs while hiding when a delegation is issued.
 *
 * A delegation (one network call) is kept per pathname for its whole
 * lifetime and reused for every URL while it still covers the requested
 * validity; the moment it would not, a new one is issued — a "re-mint".
 * Each URL is valid for exactly the requested time. Nothing here depends on
 * the wall clock of the machine: time comes from `now`, so the behaviour is
 * testable with a fake clock.
 */
export class SignedUrlMinter {
  private readonly delegations = new Map<string, SignedDelegation>();
  private issued = 0;

  constructor(
    private readonly issue: DelegationIssuer,
    private readonly sign: UrlSigner,
    private readonly now: () => number = () => Date.now(),
    private readonly delegationLifetimeMs = DELEGATION_LIFETIME_MS,
  ) {}

  /** A GET URL for `pathname` that stays valid for `validForMs` from now. */
  async urlFor(pathname: string, validForMs: number): Promise<{ url: string; validUntil: number }> {
    const now = this.now();
    const wanted = now + validForMs;
    let delegation = this.delegations.get(pathname);
    if (!delegation || delegation.validUntil < wanted) {
      delegation = await this.issue(pathname, now + Math.max(validForMs, this.delegationLifetimeMs));
      this.delegations.set(pathname, delegation);
      this.issued += 1;
    }
    const validUntil = Math.min(delegation.validUntil, wanted);
    const url = await this.sign(delegation, pathname, validUntil);
    return { url, validUntil };
  }

  /** How many delegations have been issued (tests, diagnostics). */
  get issuedCount(): number {
    return this.issued;
  }

  forget(pathname?: string): void {
    if (pathname) this.delegations.delete(pathname);
    else this.delegations.clear();
  }
}

/**
 * When a delegation ends. The service confirms a delegation with its two
 * tokens only; the end that was granted is in the token's own payload — the
 * same place the client reads it before signing. What was asked for stands
 * when the payload cannot be read.
 */
function delegationValidUntil(delegationToken: string, askedFor: number): number {
  try {
    const payload = delegationToken.split(".")[0] ?? "";
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const granted = (JSON.parse(Buffer.from(base64, "base64").toString("utf8")) as { validUntil?: unknown })
      .validUntil;
    return typeof granted === "number" && Number.isFinite(granted) ? granted : askedFor;
  } catch {
    return askedFor;
  }
}

/** The real minter on top of @vercel/blob (loaded lazily; only used in Blob mode). */
export function createVercelBlobMinter(
  now: () => number = () => Date.now(),
  token: string | undefined = process.env.BLOB_READ_WRITE_TOKEN,
): SignedUrlMinter {
  return new SignedUrlMinter(
    async (pathname, validUntil) => {
      const { issueSignedToken } = await import("@vercel/blob");
      const issued = await issueSignedToken({ pathname, operations: ["get"], validUntil, token });
      return { ...issued, validUntil: delegationValidUntil(issued.delegationToken, validUntil) };
    },
    async (delegation, pathname, validUntil) => {
      const { presignUrl } = await import("@vercel/blob");
      const result = await presignUrl(
        {
          delegationToken: delegation.delegationToken,
          clientSigningToken: delegation.clientSigningToken,
        },
        { operation: "get", pathname, validUntil, access: "private" },
      );
      return result.presignedUrl;
    },
    now,
  );
}

/* ------------------------------------------------------------------ */
/* Object metadata with a short cache                                   */
/* ------------------------------------------------------------------ */

export interface BlobObjectInfo {
  size: number;
  contentType: string;
}

/** Size and content type per pathname, refreshed at most every `ttlMs`. */
export class BlobInfoCache {
  private readonly entries = new Map<string, { info: BlobObjectInfo; fetchedAt: number }>();

  constructor(
    private readonly head: (pathname: string) => Promise<BlobObjectInfo>,
    private readonly now: () => number = () => Date.now(),
    private readonly ttlMs = 5 * 60 * 1000,
  ) {}

  async get(pathname: string): Promise<BlobObjectInfo> {
    const cached = this.entries.get(pathname);
    if (cached && this.now() - cached.fetchedAt < this.ttlMs) return cached.info;
    const info = await this.head(pathname);
    this.entries.set(pathname, { info, fetchedAt: this.now() });
    return info;
  }

  invalidate(pathname: string): void {
    this.entries.delete(pathname);
  }
}

/** HEAD via @vercel/blob. */
export async function headVercelBlob(pathname: string): Promise<BlobObjectInfo> {
  const { head } = await import("@vercel/blob");
  const info = await head(pathname);
  return { size: Number(info.size), contentType: String(info.contentType || "application/octet-stream") };
}

/** One bounded range read from Blob storage through a freshly signed URL. */
export async function fetchBlobWindow(
  url: string,
  start: number,
  end: number,
  size: number,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const response = await fetchImpl(url, {
    headers: { Range: `bytes=${start}-${end}` },
    cache: "no-store",
  });
  // The storage must answer with exactly the requested window: a 200 would
  // stream the whole object, a different range would corrupt the response.
  const expected = `bytes ${start}-${end}/${size}`;
  const got = response.headers.get("content-range");
  if (response.status !== 206 || !got || !got.startsWith(expected)) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`storage answered ${response.status} ${got ?? ""} for range ${expected}`);
  }
  return response;
}
