/**
 * Pending media on the device — photos, videos and recordings that were
 * captured but are not confirmed on the server yet (browser, IndexedDB,
 * no dependencies).
 *
 * Guarantees the staff app builds on:
 *
 *   - An item counts as saved ONLY when its IndexedDB transaction has
 *     completed. An interrupted write (tab closed, quota, crash) leaves no
 *     item, so the app can never believe a capture is safe when it is not.
 *   - Every item carries a client upload id that is reused on every retry,
 *     so a retried upload after a lost response never creates a second row.
 *   - A recording is written as one-second chunks, each with a sequence
 *     number and a timestamp, followed by a completion marker. After a
 *     reload the recording is rebuilt from exactly those chunks: a missing
 *     chunk in the middle or a missing marker makes the result "partial",
 *     which is labelled "Recovered — partial" and never presented as whole.
 *   - Capacity is estimated before a recording starts; a quota error, low
 *     space or a failed chunk write means "not protected" plus a warning.
 */

export type PendingKind = "photo" | "video" | "audio";

export type ProtectionWarning = "storage_unavailable" | "low_space" | "chunk_write_failed";

export type PendingMediaErrorCode =
  | "storage_unavailable"
  | "quota_exceeded"
  | "write_failed"
  | "not_found";

export class PendingMediaError extends Error {
  constructor(
    readonly code: PendingMediaErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PendingMediaError";
  }
}

const DB_NAME = "faris-pending-media";
const DB_VERSION = 1;
const ITEMS = "items";
const CHUNKS = "chunks";
const RECORDINGS = "recordings";

export interface PendingItemRecord {
  /** Client upload id — sent with every upload attempt of this item. */
  uploadId: string;
  taskId: number;
  kind: PendingKind;
  mime: string;
  name: string;
  size: number;
  durationSec: number | null;
  createdAt: number;
  /** Rebuilt from persisted chunks after a reload. */
  recovered: boolean;
  /** Some recorded material is missing. */
  partial: boolean;
  blob: Blob;
}

/** What the UI lists (the bytes stay in storage until upload). */
export type PendingItem = Omit<PendingItemRecord, "blob">;

export interface RecordingMeta {
  recordingId: string;
  taskId: number;
  mime: string;
  startedAt: number;
  /** Highest sequence number known to be written. */
  lastSeq: number;
  /** The completion marker was written. */
  completed: boolean;
  endedAt: number | null;
  durationSec: number | null;
}

export interface ChunkRecord {
  chunkId: string;
  recordingId: string;
  seq: number;
  /** When this chunk started, ms since epoch (device clock). */
  timestamp: number;
  blob: Blob;
}

export interface RecordingSnapshot {
  meta: RecordingMeta;
  chunks: ChunkRecord[];
  /** Sequence numbers absent between the first and last chunk. */
  missingSeq: number[];
  complete: boolean;
  partial: boolean;
}

export interface AssembledRecording {
  blob: Blob;
  mime: string;
  durationSec: number | null;
  partial: boolean;
  missingSeq: number[];
  chunkCount: number;
}

/* ------------------------------------------------------------------ */
/* IndexedDB plumbing                                                  */
/* ------------------------------------------------------------------ */

function factory(): IDBFactory | null {
  return typeof indexedDB === "undefined" ? null : indexedDB;
}

function toError(e: unknown): PendingMediaError {
  const name = (e as { name?: string } | null)?.name ?? "";
  const message = e instanceof Error ? e.message : String(e ?? "Unknown storage error");
  if (name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED") {
    return new PendingMediaError("quota_exceeded", message);
  }
  return new PendingMediaError(name === "NotFoundError" ? "not_found" : "write_failed", message);
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(toError(request.error));
  });
}

/**
 * The browser can refuse a storage call on the spot — a quota that is
 * exceeded, a value it cannot clone, a key it cannot accept — instead of
 * reporting the failure through the request. Such a refusal is turned into
 * the library's own error, so a caller never sees a raw DOMException.
 */
function attempt<T>(call: () => IDBRequest<T>): Promise<T> {
  try {
    return requestResult(call());
  } catch (e) {
    return Promise.reject(toError(e));
  }
}

function put(store: IDBObjectStore, value: unknown): void {
  try {
    store.put(value);
  } catch (e) {
    throw toError(e);
  }
}

function removeKey(store: IDBObjectStore, key: IDBValidKey): void {
  try {
    store.delete(key);
  } catch (e) {
    throw toError(e);
  }
}

/** Resolves when the transaction has committed; rejects when it was aborted. */
function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(toError(tx.error ?? new Error("The write was interrupted.")));
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;

/** Opens (once) the database holding pending items, chunks and recordings. */
export function openPendingMedia(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const idb = factory();
      if (!idb) {
        reject(new PendingMediaError("storage_unavailable", "IndexedDB is not available."));
        return;
      }
      const request = idb.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(ITEMS)) {
          db.createObjectStore(ITEMS, { keyPath: "uploadId" }).createIndex("byTask", "taskId", {
            unique: false,
          });
        }
        if (!db.objectStoreNames.contains(CHUNKS)) {
          db
            .createObjectStore(CHUNKS, { keyPath: "chunkId" })
            .createIndex("byRecording", "recordingId", { unique: false });
        }
        if (!db.objectStoreNames.contains(RECORDINGS)) {
          db
            .createObjectStore(RECORDINGS, { keyPath: "recordingId" })
            .createIndex("byTask", "taskId", { unique: false });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () =>
        reject(
          new PendingMediaError(
            "storage_unavailable",
            request.error?.message ?? "Could not open device storage.",
          ),
        );
      request.onblocked = () =>
        reject(new PendingMediaError("storage_unavailable", "Device storage is locked by another tab."));
    }).catch((e: unknown) => {
      dbPromise = null; // a later call may succeed (e.g. after the other tab closed)
      throw e;
    });
  }
  return dbPromise;
}

/** A fresh client upload id (UUID v4 where available). */
export function newUploadId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/ogg": "ogg",
};

export function extensionForMime(mime: string): string {
  return EXT_BY_MIME[(mime || "").toLowerCase()] ?? "bin";
}

/** File name of an item; a recording rebuilt after a reload is suffixed "-recovered". */
export function pendingItemName(
  kind: PendingKind,
  taskId: number,
  createdAt: number,
  mime: string,
  recovered = false,
): string {
  return `${kind}-task${taskId}-${createdAt}${recovered ? "-recovered" : ""}.${extensionForMime(mime)}`;
}

function toPublic(record: PendingItemRecord): PendingItem {
  const { blob: _blob, ...rest } = record;
  return rest;
}

/* ------------------------------------------------------------------ */
/* Availability and capacity                                           */
/* ------------------------------------------------------------------ */

export interface StorageProbe {
  available: boolean;
  /** no_indexeddb: the browser has no usable IndexedDB (or blocks it); write_failed: a record could not be saved. */
  reason: "no_indexeddb" | "write_failed" | null;
}

function probeRecord(key: string): PendingItemRecord {
  return {
    uploadId: key,
    taskId: 0,
    kind: "photo",
    mime: "application/octet-stream",
    name: "probe",
    size: 1,
    durationSec: null,
    createdAt: Date.now(),
    recovered: false,
    partial: false,
    blob: new Blob(["x"]),
  };
}

/** Proves that a record can be written, read back and removed — not just that the API exists. */
export async function probePendingStorage(): Promise<StorageProbe> {
  const key = `probe-${Date.now()}-${newUploadId().slice(0, 8)}`;
  try {
    const db = await openPendingMedia();
    const write = db.transaction(ITEMS, "readwrite");
    put(write.objectStore(ITEMS), probeRecord(key));
    await committed(write);
    const read = db.transaction(ITEMS, "readonly");
    const found = await attempt(() => read.objectStore(ITEMS).get(key));
    await committed(read);
    const del = db.transaction(ITEMS, "readwrite");
    removeKey(del.objectStore(ITEMS), key);
    await committed(del);
    return { available: found !== undefined, reason: found !== undefined ? null : "write_failed" };
  } catch (e) {
    const code = e instanceof PendingMediaError ? e.code : "write_failed";
    return {
      available: false,
      reason: code === "storage_unavailable" ? "no_indexeddb" : "write_failed",
    };
  }
}

/** Free bytes on the device, or null when the browser does not report it. */
export async function estimateFreeBytes(): Promise<number | null> {
  const storage = (globalThis.navigator as (Navigator & { storage?: StorageManager }) | undefined)
    ?.storage;
  if (!storage || typeof storage.estimate !== "function") return null;
  try {
    const { usage = 0, quota = 0 } = await storage.estimate();
    if (!quota) return null;
    return Math.max(0, quota - usage);
  } catch {
    return null;
  }
}

/** Expected size of a recording: bit rate × time, rounded up. */
export function expectedRecordingBytes(bitsPerSecond: number, seconds: number): number {
  return Math.ceil((Math.max(0, bitsPerSecond) * Math.max(0, seconds)) / 8);
}

export interface CapacityAssessment {
  /** False when the browser did not report a quota. */
  known: boolean;
  ok: boolean;
  warning: ProtectionWarning | null;
  freeBytes: number | null;
  expectedBytes: number;
}

/** Low space when the expected recording plus a reserve would not fit. */
export function assessCapacity(
  freeBytes: number | null,
  expectedBytes: number,
  reserveBytes = 64 * 1024 * 1024,
): CapacityAssessment {
  if (freeBytes == null) {
    return { known: false, ok: true, warning: null, freeBytes: null, expectedBytes };
  }
  const ok = freeBytes >= expectedBytes + reserveBytes;
  return { known: true, ok, warning: ok ? null : "low_space", freeBytes, expectedBytes };
}

export interface ProtectionState {
  /** True only when every protection is in place. */
  protected: boolean;
  warnings: ProtectionWarning[];
}

/** The one place that decides whether a recording is protected on this device. */
export function protectionState(input: {
  storageAvailable: boolean;
  capacity: CapacityAssessment;
  chunkWriteFailed: boolean;
}): ProtectionState {
  const warnings: ProtectionWarning[] = [];
  if (!input.storageAvailable) warnings.push("storage_unavailable");
  if (input.capacity.warning) warnings.push(input.capacity.warning);
  if (input.chunkWriteFailed) warnings.push("chunk_write_failed");
  return { protected: warnings.length === 0, warnings };
}

/* ------------------------------------------------------------------ */
/* Items                                                               */
/* ------------------------------------------------------------------ */

export interface EnqueueInput {
  taskId: number;
  kind: PendingKind;
  blob: Blob;
  mime?: string;
  durationSec?: number | null;
  uploadId?: string;
  recovered?: boolean;
  partial?: boolean;
}

/**
 * Saves a capture on the device. The returned item exists only once the
 * write has committed; a failed or interrupted write throws and leaves
 * nothing behind.
 */
export async function enqueuePendingItem(input: EnqueueInput): Promise<PendingItem> {
  const db = await openPendingMedia();
  const mime = (input.mime || input.blob.type || "application/octet-stream").toLowerCase();
  const createdAt = Date.now();
  const recovered = Boolean(input.recovered);
  const record: PendingItemRecord = {
    uploadId: input.uploadId ?? newUploadId(),
    taskId: input.taskId,
    kind: input.kind,
    mime,
    name: pendingItemName(input.kind, input.taskId, createdAt, mime, recovered),
    size: input.blob.size,
    durationSec: input.durationSec ?? null,
    createdAt,
    recovered,
    partial: Boolean(input.partial),
    blob: input.blob,
  };
  const tx = db.transaction(ITEMS, "readwrite");
  put(tx.objectStore(ITEMS), record);
  await committed(tx);
  return toPublic(record);
}

/** The item with its bytes, or null. */
export async function getPendingItem(uploadId: string): Promise<PendingItemRecord | null> {
  const db = await openPendingMedia();
  const tx = db.transaction(ITEMS, "readonly");
  const record = (await attempt(() => tx.objectStore(ITEMS).get(uploadId))) as
    | PendingItemRecord
    | undefined;
  await committed(tx);
  return record ?? null;
}

/** Pending items, oldest first; optionally one task's. */
export async function listPendingItems(taskId?: number): Promise<PendingItem[]> {
  const db = await openPendingMedia();
  const tx = db.transaction(ITEMS, "readonly");
  const store = tx.objectStore(ITEMS);
  const records = (await attempt(() => (taskId == null ? store.getAll() : store.index("byTask").getAll(taskId)))) as PendingItemRecord[];
  await committed(tx);
  return records.sort((a, b) => a.createdAt - b.createdAt).map(toPublic);
}

/** Removes an item once the server has the row (or the user discarded it). */
export async function removePendingItem(uploadId: string): Promise<void> {
  const db = await openPendingMedia();
  const tx = db.transaction(ITEMS, "readwrite");
  removeKey(tx.objectStore(ITEMS), uploadId);
  await committed(tx);
}

/* ------------------------------------------------------------------ */
/* Recordings: one-second chunks with sequence number and timestamp    */
/* ------------------------------------------------------------------ */

export async function startRecording(input: {
  taskId: number;
  mime: string;
  recordingId?: string;
}): Promise<RecordingMeta> {
  const db = await openPendingMedia();
  const meta: RecordingMeta = {
    recordingId: input.recordingId ?? newUploadId(),
    taskId: input.taskId,
    mime: input.mime,
    startedAt: Date.now(),
    lastSeq: -1,
    completed: false,
    endedAt: null,
    durationSec: null,
  };
  const tx = db.transaction(RECORDINGS, "readwrite");
  put(tx.objectStore(RECORDINGS), meta);
  await committed(tx);
  return meta;
}

async function readMeta(tx: IDBTransaction, recordingId: string): Promise<RecordingMeta> {
  const existing = (await attempt(() => tx.objectStore(RECORDINGS).get(recordingId))) as RecordingMeta | undefined;
  if (!existing) throw new PendingMediaError("not_found", "The recording no longer exists.");
  return existing;
}

/**
 * Writes one chunk and advances the sequence in the same transaction. A
 * failed write throws (quota, interruption) and changes nothing: the caller
 * must then treat the recording as not protected. No chunk is accepted
 * after the completion marker.
 */
export async function appendChunk(
  recordingId: string,
  seq: number,
  timestamp: number,
  blob: Blob,
): Promise<RecordingMeta> {
  const db = await openPendingMedia();
  const tx = db.transaction([CHUNKS, RECORDINGS], "readwrite");
  const existing = await readMeta(tx, recordingId);
  if (existing.completed) {
    tx.abort();
    throw new PendingMediaError("write_failed", "The recording is already complete.");
  }
  const chunk: ChunkRecord = { chunkId: `${recordingId}:${seq}`, recordingId, seq, timestamp, blob };
  put(tx.objectStore(CHUNKS), chunk);
  const meta: RecordingMeta = { ...existing, lastSeq: Math.max(existing.lastSeq, seq) };
  put(tx.objectStore(RECORDINGS), meta);
  await committed(tx);
  return meta;
}

/** Writes the completion marker: everything up to the last chunk was recorded. */
export async function completeRecording(
  recordingId: string,
  durationSec: number | null,
): Promise<RecordingMeta> {
  const db = await openPendingMedia();
  const tx = db.transaction(RECORDINGS, "readwrite");
  const existing = await readMeta(tx, recordingId);
  const meta: RecordingMeta = { ...existing, completed: true, endedAt: Date.now(), durationSec };
  put(tx.objectStore(RECORDINGS), meta);
  await committed(tx);
  return meta;
}

/** Recordings that still exist on the device, oldest first. */
export async function listRecordings(taskId?: number): Promise<RecordingMeta[]> {
  const db = await openPendingMedia();
  const tx = db.transaction(RECORDINGS, "readonly");
  const store = tx.objectStore(RECORDINGS);
  const metas = (await attempt(() => (taskId == null ? store.getAll() : store.index("byTask").getAll(taskId)))) as RecordingMeta[];
  await committed(tx);
  return metas.sort((a, b) => a.startedAt - b.startedAt);
}

/** Reads a recording back exactly as it was persisted, gaps included. */
export async function readRecording(recordingId: string): Promise<RecordingSnapshot | null> {
  const db = await openPendingMedia();
  const tx = db.transaction([RECORDINGS, CHUNKS], "readonly");
  const meta = (await attempt(() => tx.objectStore(RECORDINGS).get(recordingId))) as RecordingMeta | undefined;
  if (!meta) return null;
  const chunks = ((await attempt(() => tx.objectStore(CHUNKS).index("byRecording").getAll(recordingId))) as ChunkRecord[]).sort(
    (a, b) => a.seq - b.seq,
  );
  await committed(tx);
  const present = new Set(chunks.map((c) => c.seq));
  const missingSeq: number[] = [];
  for (let s = 0; s <= meta.lastSeq; s++) if (!present.has(s)) missingSeq.push(s);
  const complete = meta.completed && chunks.length > 0 && missingSeq.length === 0;
  return { meta, chunks, missingSeq, complete, partial: !complete };
}

/** Joins the persisted chunks in sequence order; the result is partial when anything is missing. */
export function assembleRecording(snapshot: RecordingSnapshot): AssembledRecording {
  const { chunks, meta } = snapshot;
  const type = meta.mime || chunks[0]?.blob.type || "application/octet-stream";
  const blob = new Blob(
    chunks.map((c) => c.blob),
    { type },
  );
  let durationSec = meta.durationSec;
  if (durationSec == null && chunks.length > 0) {
    const last = chunks[chunks.length - 1];
    const span = Math.max(0, last.timestamp - chunks[0].timestamp);
    // The last chunk has no successor: assume the interval before it, or one second.
    const lastChunkMs =
      chunks.length > 1 ? Math.max(250, last.timestamp - chunks[chunks.length - 2].timestamp) : 1000;
    durationSec = Math.round((span + lastChunkMs) / 1000);
  }
  return {
    blob,
    mime: type,
    durationSec,
    partial: snapshot.partial,
    missingSeq: snapshot.missingSeq,
    chunkCount: chunks.length,
  };
}

function deleteByIndex(tx: IDBTransaction, indexName: string, key: IDBValidKey): void {
  let request: IDBRequest<IDBCursorWithValue | null>;
  try {
    request = tx.objectStore(CHUNKS).index(indexName).openCursor(key);
  } catch (e) {
    throw toError(e);
  }
  request.onsuccess = () => {
    const cursor = request.result;
    if (cursor) {
      cursor.delete();
      cursor.continue();
    }
  };
}

function forgetRecording(db: IDBDatabase, recordingId: string): Promise<void> {
  const tx = db.transaction([CHUNKS, RECORDINGS], "readwrite");
  deleteByIndex(tx, "byRecording", recordingId);
  removeKey(tx.objectStore(RECORDINGS), recordingId);
  return committed(tx);
}

/** Removes a recording's chunks and marker from the device. */
export async function discardRecording(recordingId: string): Promise<void> {
  const db = await openPendingMedia();
  await forgetRecording(db, recordingId);
}

/**
 * Rebuilds a recording after a reload and files it as a pending item named
 * "-recovered" (partial when chunks or the marker are missing). The chunks
 * are removed only after the item has committed, so a failure leaves the
 * recording recoverable. Repeating the call with the same upload id yields
 * the same item.
 */
export async function materializeRecording(
  recordingId: string,
  kind: PendingKind = "audio",
  uploadId?: string,
): Promise<PendingItem | null> {
  const snapshot = await readRecording(recordingId);
  if (!snapshot || snapshot.chunks.length === 0) return null;
  const assembled = assembleRecording(snapshot);
  const item = await enqueuePendingItem({
    taskId: snapshot.meta.taskId,
    kind,
    blob: assembled.blob,
    mime: assembled.mime,
    durationSec: assembled.durationSec,
    uploadId,
    recovered: true,
    partial: assembled.partial,
  });
  const db = await openPendingMedia();
  await forgetRecording(db, recordingId);
  return item;
}
