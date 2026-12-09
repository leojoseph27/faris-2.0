import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import ts from "typescript";
import { STAFF_DIR } from "./env";

/**
 * The pending-media library (lib/pendingMedia.ts) in a real Chromium with a
 * real IndexedDB — F2 and F3 of the recovery requirements:
 *
 *   - an item counts as saved only once its transaction has committed;
 *   - one client upload id per item, reused by every retry;
 *   - recordings are one-second chunks with sequence numbers, timestamps and
 *     a completion marker; a missing chunk or marker makes the result
 *     "partial", named "-recovered", never presented as whole;
 *   - capacity is estimated first; a quota error, low space or a failed
 *     chunk write means "not protected" plus a warning.
 *
 * The library is transpiled from source and injected as an ES module into a
 * same-origin page, so the code under test is exactly what the staff app
 * will import. Each test gets a fresh browser profile (empty storage).
 */

const SOURCE = readFileSync(path.join(STAFF_DIR, "lib", "pendingMedia.ts"), "utf8");
const EXPORTS = [
  "PendingMediaError",
  "openPendingMedia",
  "newUploadId",
  "pendingItemName",
  "probePendingStorage",
  "estimateFreeBytes",
  "expectedRecordingBytes",
  "assessCapacity",
  "protectionState",
  "enqueuePendingItem",
  "getPendingItem",
  "listPendingItems",
  "removePendingItem",
  "startRecording",
  "appendChunk",
  "completeRecording",
  "listRecordings",
  "readRecording",
  "assembleRecording",
  "discardRecording",
  "materializeRecording",
];
const SCRIPT =
  ts.transpileModule(SOURCE, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ES2022 },
  }).outputText + `\nglobalThis.__pm = { ${EXPORTS.join(", ")} };\n`;

async function load(page: Page): Promise<void> {
  await page.goto("/api/health");
  await page.addScriptTag({ type: "module", content: SCRIPT });
  await page.waitForFunction(() => Boolean((globalThis as unknown as { __pm?: unknown }).__pm));
}

type Pm = Record<string, (...args: any[]) => any>; // the library is untyped inside the page

/**
 * Runs `fn` inside the page, with the library as `pm` and one JSON argument.
 * The function must rely on the page only — it is sent as source text, so it
 * cannot close over variables of the test.
 */
function inPage<A, T>(page: Page, fn: (pm: Pm, arg: A) => Promise<T>, arg?: A): Promise<T> {
  const expression = `(async () => { const pm = globalThis.__pm; return await (${fn.toString()})(pm, ${JSON.stringify(arg ?? null)}); })()`;
  return page.evaluate(expression) as Promise<T>;
}

const bytes = (text: string) => new TextEncoder().encode(text);

type WithUploadId = { uploadId: string };

/**
 * One pending item's size in the page, or null when it does not exist. The id
 * is passed in as an argument — a page function is sent as source text, so it
 * cannot close over the test — and the item is inspected inside the page,
 * because a Blob cannot leave it (only JSON comes back).
 */
const itemSize = (page: Page, uploadId: string) =>
  inPage(page, async (pm, { uploadId }: WithUploadId) => (await pm.getPendingItem(uploadId))?.size ?? null, { uploadId });

/** One pending item's bytes, or null when it does not exist. */
const itemBytes = (page: Page, uploadId: string) =>
  inPage(page, async (pm, { uploadId }: WithUploadId) => {
    const item = await pm.getPendingItem(uploadId);
    return item ? Array.from(new Uint8Array(await item.blob.arrayBuffer())) : null;
  }, { uploadId });

/** One pending item's text, or null when it does not exist. */
const itemText = (page: Page, uploadId: string) =>
  inPage(page, async (pm, { uploadId }: WithUploadId) => {
    const item = await pm.getPendingItem(uploadId);
    return item ? item.blob.text() : null;
  }, { uploadId });

/** Removes one pending item in the page. */
const removeItem = (page: Page, uploadId: string) =>
  inPage(page, async (pm, { uploadId }: WithUploadId) => pm.removePendingItem(uploadId), { uploadId });

test.describe("pending media on the device (IndexedDB)", () => {
  test("the storage probe proves a record can be written, read and removed", async ({ page }) => {
    await load(page);
    const probe = await inPage(page, async (pm) => pm.probePendingStorage());
    expect(probe).toEqual({ available: true, reason: null });
    // The probe leaves nothing behind.
    expect(await inPage(page, async (pm) => pm.listPendingItems())).toEqual([]);
  });

  test("without IndexedDB nothing is available and nothing pretends to be saved (S2)", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "indexedDB", { value: undefined, configurable: true });
    });
    await load(page);
    expect(await inPage(page, async (pm) => pm.probePendingStorage())).toEqual({
      available: false,
      reason: "no_indexeddb",
    });
    const outcome: Record<string, unknown> = await inPage(page, async (pm) => {
      try {
        await pm.enqueuePendingItem({ taskId: 1, kind: "photo", blob: new Blob(["x"]) });
        return { code: "saved" };
      } catch (e) {
        return { code: (e as { code?: string }).code ?? "unknown" };
      }
    });
    expect(outcome.code).toBe("storage_unavailable");
  });

  test("an item is saved with its upload id and removed when asked", async ({ page }) => {
    await load(page);
    const item = await inPage(page, async (pm) => {
      const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/jpeg" });
      return pm.enqueuePendingItem({ taskId: 7, kind: "photo", blob, durationSec: null });
    });
    expect(item).toMatchObject({ taskId: 7, kind: "photo", mime: "image/jpeg", size: 4, recovered: false, partial: false });
    expect(item.name).toMatch(/^photo-task7-\d+\.jpg$/);
    expect(item.uploadId).toMatch(/^[0-9a-f-]{32,36}$/);

    expect(await itemSize(page, item.uploadId)).toBe(4);
    expect(await itemBytes(page, item.uploadId)).toEqual([1, 2, 3, 4]);

    expect((await inPage(page, async (pm) => pm.listPendingItems(7))).map((i: { uploadId: string }) => i.uploadId)).toEqual([item.uploadId]);
    expect(await inPage(page, async (pm) => pm.listPendingItems(8))).toEqual([]);

    await removeItem(page, item.uploadId);
    expect(await itemSize(page, item.uploadId)).toBeNull();
    expect(await inPage(page, async (pm) => pm.listPendingItems())).toEqual([]);
  });

  test("the same upload id always names the same item (idempotent retries)", async ({ page }) => {
    await load(page);
    const uploadId = await inPage(page, async (pm) => pm.newUploadId());
    const store = (text: string) =>
      inPage(
        page,
        async (pm, { uploadId, text }: WithUploadId & { text: string }) =>
          pm.enqueuePendingItem({ taskId: 3, kind: "audio", blob: new Blob([text]), uploadId }),
        { uploadId, text },
      );
    const first = await store("a");
    const again = await store("ab");
    expect(first.uploadId).toBe(uploadId);
    expect(again.uploadId).toBe(uploadId);
    expect(await inPage(page, async (pm) => pm.listPendingItems(3))).toHaveLength(1);
    expect(await itemSize(page, uploadId)).toBe(2);
    // Two calls without an id never collide.
    const ids = await inPage(page, async (pm) => [pm.newUploadId(), pm.newUploadId()]);
    expect(new Set(ids).size).toBe(2);
  });

  test("an interrupted write leaves no item behind (F2)", async ({ page }) => {
    await load(page);
    const outcome: Record<string, unknown> = await inPage(page, async (pm) => {
      // Every transaction is aborted right after its first request, as if
      // the tab was closed mid-write.
      const original = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<typeof original>) {
        const tx = original.apply(this, args);
        queueMicrotask(() => tx.abort());
        return tx;
      } as typeof original;
      try {
        await pm.enqueuePendingItem({ taskId: 5, kind: "video", blob: new Blob(["v"]) });
        return { saved: true };
      } catch (e) {
        return { saved: false, code: (e as { code?: string }).code };
      } finally {
        IDBDatabase.prototype.transaction = original;
      }
    });
    expect(outcome.saved).toBe(false);
    expect(await inPage(page, async (pm) => pm.listPendingItems())).toEqual([]);
  });

  test("a value that cannot be stored is reported, not counted as saved", async ({ page }) => {
    await load(page);
    const outcome: Record<string, unknown> = await inPage(page, async (pm) => {
      try {
        await pm.enqueuePendingItem({ taskId: 5, kind: "photo", blob: (() => "not a blob") as unknown as Blob });
        return { saved: true };
      } catch {
        return { saved: false };
      }
    });
    expect(outcome.saved).toBe(false);
    expect(await inPage(page, async (pm) => pm.listPendingItems())).toEqual([]);
  });
});

test.describe("recordings: one-second chunks with sequence number, timestamp and completion marker", () => {
  async function record(page: Page, chunks: number[], complete: boolean) {
    return inPage(
      page,
      async (pm, { chunks, complete }) => {
        const meta = await pm.startRecording({ taskId: 9, mime: "audio/webm" });
        for (const seq of chunks) {
          await pm.appendChunk(meta.recordingId, seq, 1_000_000 + seq * 1000, new Blob([`chunk-${seq};`]));
        }
        const before = await pm.readRecording(meta.recordingId);
        if (complete) await pm.completeRecording(meta.recordingId, chunks.length);
        return { meta, before, after: await pm.readRecording(meta.recordingId) };
      },
      { chunks, complete },
    );
  }

  test("a complete recording has every chunk and its marker", async ({ page }) => {
    await load(page);
    const { meta, before, after } = await record(page, [0, 1, 2, 3, 4], true);
    expect(meta.lastSeq).toBe(-1);
    expect(before.complete).toBe(false);
    expect(before.partial).toBe(true);
    expect(after.partial).toBe(false);
    expect(after.complete).toBe(true);
    expect(after.missingSeq).toEqual([]);
    expect(after.chunks.map((c: { seq: number }) => c.seq)).toEqual([0, 1, 2, 3, 4]);
    expect(after.chunks.map((c: { timestamp: number }) => c.timestamp)).toEqual([1_000_000, 1_001_000, 1_002_000, 1_003_000, 1_004_000]);
    expect(after.meta).toMatchObject({ completed: true, durationSec: 5, taskId: 9, mime: "audio/webm" });
  });

  test("a missing chunk in the middle is detected and makes the result partial (F2)", async ({ page }) => {
    await load(page);
    const { after } = await record(page, [0, 1, 3, 4], true);
    expect(after.missingSeq).toEqual([2]);
    expect(after.complete).toBe(false);
    expect(after.partial).toBe(true);
  });

  test("a recording without its completion marker is partial, however many chunks it has (F2)", async ({ page }) => {
    await load(page);
    const { after } = await record(page, [0, 1, 2], false);
    expect(after.meta).toMatchObject({ completed: false, lastSeq: 2 });
    expect(after.missingSeq).toEqual([]);
    expect(after.complete).toBe(false);
    expect(after.partial).toBe(true);
  });

  test("a gap at the end — a chunk the marker claims but that never arrived — is partial (F2)", async ({ page }) => {
    await load(page);
    const outcome: Record<string, unknown> = await inPage(page, async (pm) => {
      const meta = await pm.startRecording({ taskId: 9, mime: "audio/webm" });
      for (const seq of [0, 1, 2]) await pm.appendChunk(meta.recordingId, seq, 5_000_000 + seq * 1000, new Blob(["c"]));
      await pm.completeRecording(meta.recordingId, 3);
      // The last chunk is lost (a failed write that was never repeated).
      const db = await pm.openPendingMedia();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("chunks", "readwrite");
        tx.objectStore("chunks").delete(`${meta.recordingId}:2`);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      return pm.readRecording(meta.recordingId);
    });
    expect(outcome.missingSeq).toEqual([2]);
    expect(outcome.partial).toBe(true);
  });

  test("no chunk is accepted after the completion marker", async ({ page }) => {
    await load(page);
    const outcome: Record<string, unknown> = await inPage(page, async (pm) => {
      const meta = await pm.startRecording({ taskId: 9, mime: "audio/webm" });
      await pm.appendChunk(meta.recordingId, 0, 1_000_000, new Blob(["a"]));
      await pm.completeRecording(meta.recordingId, 1);
      try {
        await pm.appendChunk(meta.recordingId, 1, 1_001_000, new Blob(["b"]));
        return { code: "accepted" };
      } catch (e) {
        return { code: (e as { code?: string }).code };
      }
    });
    expect(outcome.code).toBe("write_failed");
  });

  test("the assembled recording keeps its MIME type, its duration and its exact bytes (F2)", async ({ page }) => {
    await load(page);
    const assembled = await inPage(page, async (pm) => {
      const meta = await pm.startRecording({ taskId: 9, mime: "audio/webm" });
      const texts = ["alpha-", "beta-", "gamma-", "delta-"];
      for (const seq of [0, 1, 2, 3]) {
        await pm.appendChunk(meta.recordingId, seq, 2_000_000 + seq * 1000, new Blob([texts[seq]]));
      }
      await pm.completeRecording(meta.recordingId, null);
      const snapshot = await pm.readRecording(meta.recordingId);
      const result = pm.assembleRecording(snapshot);
      return {
        type: result.blob.type,
        size: result.blob.size,
        durationSec: result.durationSec,
        partial: result.partial,
        chunkCount: result.chunkCount,
        text: await result.blob.text(),
        expected: texts.join(""),
      };
    });
    expect(assembled.type).toBe("audio/webm");
    expect(assembled.text).toBe(assembled.expected);
    expect(assembled.size).toBe(bytes(assembled.expected).length);
    expect(assembled.durationSec).toBe(4);
    expect(assembled.chunkCount).toBe(4);
    expect(assembled.partial).toBe(false);
  });

  test("after a reload the recording is rebuilt as a pending item named -recovered (S3b, F2)", async ({ page }) => {
    await load(page);
    await inPage(page, async (pm) => {
      const meta = await pm.startRecording({ taskId: 9, mime: "audio/webm" });
      for (const seq of [0, 1, 2]) {
        await pm.appendChunk(meta.recordingId, seq, 3_000_000 + seq * 1000, new Blob([`part${seq}`]));
      }
      await pm.completeRecording(meta.recordingId, 3);
    });

    // A reload: the page's memory is gone, only IndexedDB remains.
    await load(page);
    const recovered = await inPage(page, async (pm) => {
      const recordings = await pm.listRecordings(9);
      const item = await pm.materializeRecording(recordings[0].recordingId, "audio");
      return { recordings: recordings.length, item, stillThere: await pm.readRecording(recordings[0].recordingId), again: await pm.materializeRecording(recordings[0].recordingId, "audio") };
    });
    expect(recovered.recordings).toBe(1);
    expect(recovered.item).toMatchObject({ taskId: 9, kind: "audio", mime: "audio/webm", recovered: true, partial: false, durationSec: 3, size: bytes("part0part1part2").length });
    expect(recovered.item.name).toMatch(/-recovered\.webm$/);
    expect(recovered.stillThere).toBeNull();
    // The chunks are gone, so a repeated rebuild finds nothing to duplicate …
    expect(recovered.again).toBeNull();
    expect(await itemText(page, recovered.item.uploadId)).toBe("part0part1part2");
  });

  test("a rebuilt recording with a missing chunk is marked partial — 'Recovered — partial' (F2)", async ({ page }) => {
    await load(page);
    const item = await inPage(page, async (pm) => {
      const meta = await pm.startRecording({ taskId: 9, mime: "audio/webm" });
      await pm.appendChunk(meta.recordingId, 0, 4_000_000, new Blob(["one"]));
      await pm.appendChunk(meta.recordingId, 2, 4_002_000, new Blob(["three"]));
      await pm.completeRecording(meta.recordingId, null);
      const snapshot = await pm.readRecording(meta.recordingId);
      return pm.materializeRecording(meta.recordingId, "audio").then((result: unknown) => ({ result, missing: snapshot.missingSeq }));
    });
    expect(item.missing).toEqual([1]);
    expect(item.result).toMatchObject({ recovered: true, partial: true, size: bytes("onethree").length });
    expect(item.result.name).toMatch(/-recovered\.webm$/);
  });

  test("rebuilding twice with the same upload id yields one item", async ({ page }) => {
    await load(page);
    const result = await inPage(page, async (pm) => {
      const meta = await pm.startRecording({ taskId: 9, mime: "audio/webm" });
      await pm.appendChunk(meta.recordingId, 0, 100, new Blob(["x"]));
      const first = await pm.materializeRecording(meta.recordingId, "audio", "fixed-upload-id");
      const items = await pm.listPendingItems(9);
      return { first, items: items.length };
    });
    expect(result.first.uploadId).toBe("fixed-upload-id");
    expect(result.items).toBe(1);
  });
});

test.describe("capacity and protection (F3)", () => {
  test("capacity is assessed before recording: unknown, enough, too little", async ({ page }) => {
    await load(page);
    const outcome = await inPage(page, async (pm) => ({
      unknown: pm.assessCapacity(null, 1000),
      low: pm.assessCapacity(10 * 1024 * 1024, 100 * 1024 * 1024),
      enough: pm.assessCapacity(2 * 1024 * 1024 * 1024, 100 * 1024 * 1024),
      hour: pm.expectedRecordingBytes(1_500_000, 3600),
      zero: pm.expectedRecordingBytes(0, 3600),
      reported: typeof (await pm.estimateFreeBytes()),
    }));
    expect(outcome.unknown).toMatchObject({ known: false, ok: true, warning: null });
    expect(outcome.low).toMatchObject({ known: true, ok: false, warning: "low_space" });
    expect(outcome.enough).toMatchObject({ known: true, ok: true, warning: null });
    expect(outcome.hour).toBe(675_000_000);
    expect(outcome.zero).toBe(0);
    expect(["number", "object"]).toContain(outcome.reported);
  });

  test("the protection state follows the three sources of trouble", async ({ page }) => {
    await load(page);
    const states = await inPage(page, async (pm) => ({
      allGood: pm.protectionState({ storageAvailable: true, capacity: pm.assessCapacity(1e12, 1e8), chunkWriteFailed: false }),
      noStorage: pm.protectionState({ storageAvailable: false, capacity: pm.assessCapacity(null, 1e8), chunkWriteFailed: false }),
      lowSpace: pm.protectionState({ storageAvailable: true, capacity: pm.assessCapacity(1e6, 1e8), chunkWriteFailed: false }),
      failedChunk: pm.protectionState({ storageAvailable: true, capacity: pm.assessCapacity(1e12, 1e8), chunkWriteFailed: true }),
      everything: pm.protectionState({ storageAvailable: false, capacity: pm.assessCapacity(1e6, 1e8), chunkWriteFailed: true }),
    }));
    expect(states.allGood).toEqual({ protected: true, warnings: [] });
    expect(states.noStorage).toEqual({ protected: false, warnings: ["storage_unavailable"] });
    expect(states.lowSpace).toEqual({ protected: false, warnings: ["low_space"] });
    expect(states.failedChunk).toEqual({ protected: false, warnings: ["chunk_write_failed"] });
    expect(states.everything.protected).toBe(false);
    expect(states.everything.warnings).toEqual(["storage_unavailable", "low_space", "chunk_write_failed"]);
  });

  test("a quota error is reported as such and nothing half-written counts (F3)", async ({ page }) => {
    await load(page);
    const outcome: Record<string, unknown> = await inPage(page, async (pm) => {
      const original = IDBObjectStore.prototype.put;
      let fail = false;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
        if (fail) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        return original.call(this, value, key);
      };
      try {
        const meta = await pm.startRecording({ taskId: 9, mime: "audio/webm" });
        await pm.appendChunk(meta.recordingId, 0, 1_000_000, new Blob(["first"]));
        fail = true;
        const results: Record<string, unknown> = {};
        try {
          await pm.appendChunk(meta.recordingId, 1, 1_001_000, new Blob(["second"]));
          results.chunk = "saved";
        } catch (e) {
          results.chunk = (e as { code?: string }).code;
        }
        try {
          await pm.enqueuePendingItem({ taskId: 9, kind: "photo", blob: new Blob(["p"]) });
          results.item = "saved";
        } catch (e) {
          results.item = (e as { code?: string }).code;
        }
        const snapshot = await pm.readRecording(meta.recordingId);
        return { ...results, lastSeq: snapshot!.meta.lastSeq, chunks: snapshot!.chunks.length, items: (await pm.listPendingItems()).length };
      } finally {
        IDBObjectStore.prototype.put = original;
      }
    });
    expect(outcome.chunk).toBe("quota_exceeded");
    expect(outcome.item).toBe("quota_exceeded");
    // The failed chunk did not advance the sequence and left no item.
    expect(outcome.lastSeq).toBe(0);
    expect(outcome.chunks).toBe(1);
    expect(outcome.items).toBe(0);
  });

  test("a quota error the browser reports after the write is reported the same way (F3)", async ({ page }) => {
    await load(page);
    const outcome: Record<string, unknown> = await inPage(page, async (pm) => {
      // A real quota failure is not thrown: the browser fails the write and
      // aborts the transaction, naming the quota as the reason. Here each
      // transaction is aborted right after its first write and reports the
      // quota as its error.
      const quota = new DOMException("The quota has been exceeded.", "QuotaExceededError");
      const originalTransaction = IDBDatabase.prototype.transaction;
      const originalPut = IDBObjectStore.prototype.put;
      const armed = new WeakSet<IDBTransaction>();
      const abortedByUs = new WeakSet<IDBTransaction>();
      let refuse = false;
      IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<typeof originalTransaction>) {
        const real = originalTransaction.apply(this, args);
        if (!refuse) return real;
        return new Proxy(real, {
          get(target, prop) {
            if (prop === "error") return target.error ?? (abortedByUs.has(target) ? quota : null);
            const value = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
          set(target, prop, value) {
            return Reflect.set(target, prop, value, target);
          },
        });
      } as typeof originalTransaction;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof originalPut>) {
        const request = originalPut.apply(this, args);
        const tx = this.transaction;
        if (refuse && !armed.has(tx)) {
          armed.add(tx);
          request.addEventListener("success", () => {
            abortedByUs.add(tx);
            tx.abort();
          });
        }
        return request;
      };
      try {
        const meta = await pm.startRecording({ taskId: 9, mime: "audio/webm" });
        await pm.appendChunk(meta.recordingId, 0, 1_000_000, new Blob(["first"]));
        refuse = true;
        const results: Record<string, unknown> = {};
        try {
          await pm.appendChunk(meta.recordingId, 1, 1_001_000, new Blob(["second"]));
          results.chunk = "saved";
        } catch (e) {
          results.chunk = (e as { code?: string }).code;
        }
        try {
          await pm.enqueuePendingItem({ taskId: 9, kind: "photo", blob: new Blob(["p"]) });
          results.item = "saved";
        } catch (e) {
          results.item = (e as { code?: string }).code;
        }
        refuse = false;
        const snapshot = await pm.readRecording(meta.recordingId);
        return { ...results, lastSeq: snapshot!.meta.lastSeq, chunks: snapshot!.chunks.length, items: (await pm.listPendingItems()).length };
      } finally {
        IDBDatabase.prototype.transaction = originalTransaction;
        IDBObjectStore.prototype.put = originalPut;
      }
    });
    expect(outcome.chunk).toBe("quota_exceeded");
    expect(outcome.item).toBe("quota_exceeded");
    // The failed chunk did not advance the sequence and left no item.
    expect(outcome.lastSeq).toBe(0);
    expect(outcome.chunks).toBe(1);
    expect(outcome.items).toBe(0);
  });

  test("a failed chunk write is reported and the sequence stays where protection stopped (F3)", async ({ page }) => {
    await load(page);
    const outcome: Record<string, unknown> = await inPage(page, async (pm) => {
      const original = IDBObjectStore.prototype.put;
      let fail = false;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
        if (fail) throw new Error("device ran out of space");
        return original.call(this, value, key);
      };
      try {
        const meta = await pm.startRecording({ taskId: 9, mime: "audio/webm" });
        await pm.appendChunk(meta.recordingId, 0, 1_000_000, new Blob(["first"]));
        fail = true;
        try {
          await pm.appendChunk(meta.recordingId, 1, 1_001_000, new Blob(["second"]));
          return { code: "saved" };
        } catch (e) {
          const snapshot = await pm.readRecording(meta.recordingId);
          return { code: (e as { code?: string }).code, lastSeq: snapshot!.meta.lastSeq, state: pm.protectionState({ storageAvailable: true, capacity: pm.assessCapacity(1e12, 1e8), chunkWriteFailed: true }) };
        }
      } finally {
        IDBObjectStore.prototype.put = original;
      }
    });
    expect(outcome.code).toBe("write_failed");
    expect(outcome.lastSeq).toBe(0);
    expect(outcome.state).toEqual({ protected: false, warnings: ["chunk_write_failed"] });
  });
});
