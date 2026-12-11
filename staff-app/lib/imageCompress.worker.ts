/**
 * Web Worker for photo compression: decoding and encoding a 12–50 MP
 * image takes seconds and hundreds of MB, so it never runs on the thread
 * that drives the staff interface.
 *
 * Protocol: { id, blob } in → { id, ok, buffer, mime, changed, width,
 * height, quality } out (the bytes are transferred, not copied), or
 * { id, ok: false } when the image could not be compressed — the main
 * thread then decides whether to retry there or upload the original.
 */

import { compressImage } from "./imageCompressCore";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<{ id: number; blob: Blob }>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

scope.onmessage = async (event) => {
  const { id, blob } = event.data;
  try {
    const result = await compressImage(blob);
    const buffer = await result.blob.arrayBuffer();
    scope.postMessage(
      {
        id,
        ok: true,
        buffer,
        mime: result.mime,
        changed: result.changed,
        width: result.width,
        height: result.height,
        quality: result.quality,
      },
      [buffer],
    );
  } catch {
    scope.postMessage({ id, ok: false });
  }
};
