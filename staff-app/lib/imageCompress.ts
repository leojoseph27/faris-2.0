"use client";

/**
 * Compresses a photo before upload (photos are the one kind where a real
 * re-encode is both cheap and a large saving).
 *
 *   - Runs in a Web Worker, so decoding and encoding never block the
 *     staff interface. If the worker cannot be created or a job fails
 *     there, the same core runs on the main thread; if that fails too,
 *     the ORIGINAL file is uploaded — a photo is never lost to this.
 *   - One job at a time, however many photos are queued: two 12 MP
 *     decodes at once are what kills low-memory phones.
 *   - Never compresses twice: the compressed Blob is what gets uploaded,
 *     and a WebP is left alone by the core on any retry.
 *
 * See lib/imageCompressCore.ts for the encoding rules.
 */

export interface CompressPhotoResult {
  /** The file to upload: compressed when it helped, otherwise the source. */
  blob: Blob;
  mime: string;
  originalBytes: number;
  compressedBytes: number;
  /** 0–100; 0 when unchanged. */
  savedPercent: number;
  /** Wall time of the whole step, including the worker round trip. */
  ms: number;
  changed: boolean;
}

/** What the core (worker or main thread) reports for one image. */
interface Encoded {
  blob: Blob;
  mime: string;
  changed: boolean;
}

type Pending = {
  resolve: (value: Encoded) => void;
  reject: (error: unknown) => void;
};

let worker: Worker | null | undefined;
let nextId = 1;
const pending = new Map<number, Pending>();
/** Jobs run strictly one after another. */
let queue: Promise<unknown> = Promise.resolve();

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    const created = new Worker(new URL("./imageCompress.worker.ts", import.meta.url));
    created.onmessage = (event: MessageEvent) => {
      const message = event.data as {
        id: number;
        ok: boolean;
        buffer?: ArrayBuffer;
        mime?: string;
        changed?: boolean;
      };
      const job = pending.get(message.id);
      if (!job) return;
      pending.delete(message.id);
      if (message.ok && message.buffer) {
        job.resolve({
          blob: new Blob([message.buffer], { type: message.mime }),
          mime: message.mime ?? "image/webp",
          changed: message.changed !== false,
        });
      } else {
        job.reject(new Error("Compression failed in the worker."));
      }
    };
    created.onerror = () => {
      // Unusable worker (blocked script, old browser): fail its jobs and
      // run on the main thread from now on.
      created.terminate();
      worker = null;
      for (const job of pending.values()) job.reject(new Error("Compression worker failed."));
      pending.clear();
    };
    worker = created;
  } catch {
    worker = null;
  }
  return worker;
}

function runInWorker(blob: Blob): Promise<Encoded> {
  return new Promise((resolve, reject) => {
    const instance = getWorker();
    if (!instance) {
      reject(new Error("No worker."));
      return;
    }
    const id = nextId++;
    pending.set(id, { resolve, reject });
    instance.postMessage({ id, blob });
  });
}

async function runOnMainThread(blob: Blob): Promise<Encoded> {
  const result = await (await import("./imageCompressCore")).compressImage(blob);
  return { blob: result.blob, mime: result.mime, changed: result.changed };
}

/**
 * Compresses one photo. Always resolves — with the source untouched when
 * compression is unavailable or does not help.
 */
export function compressPhoto(source: Blob): Promise<CompressPhotoResult> {
  const started = performance.now();
  const job = async (): Promise<CompressPhotoResult> => {
    let encoded: Encoded = { blob: source, mime: source.type, changed: false };
    try {
      encoded = await runInWorker(source);
    } catch {
      try {
        encoded = await runOnMainThread(source);
      } catch {
        /* upload the original */
      }
    }
    const compressedBytes = encoded.blob.size;
    return {
      blob: encoded.blob,
      mime: encoded.mime,
      changed: encoded.changed,
      originalBytes: source.size,
      compressedBytes,
      savedPercent: Math.max(0, Math.round((1 - compressedBytes / Math.max(1, source.size)) * 100)),
      ms: Math.round(performance.now() - started),
    };
  };
  // Serial: the next photo starts only when this one is finished.
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}
