/**
 * Photo compression core — one function, usable on the main thread and
 * inside a Web Worker (lib/imageCompress.worker.ts).
 *
 * What it does to a captured or picked photo:
 *
 *   - decodes it with its orientation applied, so a portrait phone photo
 *     stays portrait;
 *   - re-encodes it as WebP (JPEG where the browser cannot encode WebP);
 *   - keeps the pixel dimensions, except that a side longer than
 *     MAX_SIDE is scaled down to it (a 12–50 MP photo carries no extra
 *     evidence at report size, and is slow and heavy to upload);
 *   - writes no metadata: the output has no EXIF, thumbnail, camera or
 *     GPS block, because it is a fresh canvas encoding;
 *   - picks the highest quality from a short "visually lossless" ladder
 *     that reaches the size target.
 *
 * What it deliberately does not do:
 *
 *   - re-compress a WebP (generation loss for nothing) or a GIF
 *     (animation);
 *   - re-compress a file that is already efficiently encoded (few bytes
 *     per pixel) — it would grow, not shrink;
 *   - return a result larger than 90% of the source. If nothing helps,
 *     the original is returned unchanged.
 *
 * PNG sources (screenshots, scanned documents) keep to the top of the
 * quality ladder: their text must stay crisp.
 *
 * Any failure here (undecodable HEIC, no 2D context, memory) throws; the
 * caller falls back to the original file.
 */

export interface CompressImageResult {
  blob: Blob;
  /** Output MIME type. */
  mime: string;
  /** False when the source was returned as is. */
  changed: boolean;
  width: number;
  height: number;
  /** Encoding quality that was used (1 for an unchanged source). */
  quality: number;
}

/** Longest side kept as is; longer sides are scaled down to this. */
const MAX_SIDE = 4096;
/** Up to this many bytes per pixel counts as "already efficiently encoded". */
const SKIP_BYTES_PER_PIXEL = 0.15;
/** Aim for about a 78% reduction. */
const TARGET_RATIO = 0.22;
/** Below this saving the re-encode is not worth a generation of loss. */
const MIN_RATIO = 0.9;

/** Quality ladders, tried in order until the target size is reached. */
const QUALITY_WEBP = [0.8, 0.74, 0.68];
const QUALITY_JPEG = [0.8, 0.72];
/** Text and fine lines: stay at the visually lossless end. */
const QUALITY_PNG_SOURCE = [0.85, 0.8];

type CanvasLike = OffscreenCanvas | HTMLCanvasElement;

function baseMime(mime: string): string {
  return mime.split(";")[0].trim().toLowerCase();
}

async function decode(source: Blob): Promise<ImageBitmap | HTMLImageElement> {
  // "from-image" applies the EXIF orientation (the default in current
  // browsers, stated so the behaviour is not left to the browser).
  if (typeof createImageBitmap === "function") {
    return createImageBitmap(source, { imageOrientation: "from-image" });
  }
  // Worker without createImageBitmap: nothing else can decode there.
  if (typeof document === "undefined") throw new Error("No image decoder available.");
  const url = URL.createObjectURL(source);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function makeCanvas(width: number, height: number): CanvasLike {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  if (typeof document === "undefined") throw new Error("No canvas available.");
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function encode(canvas: CanvasLike, type: string, quality: number): Promise<Blob> {
  if ("convertToBlob" in canvas) return canvas.convertToBlob({ type, quality });
  return new Promise((resolve, reject) => {
    (canvas as HTMLCanvasElement).toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Encoding failed."))),
      type,
      quality,
    );
  });
}

let webpSupported: boolean | null = null;

/** True only if this browser really produces WebP bytes (Safari and older
    engines silently fall back to PNG when asked for WebP). */
async function canEncodeWebP(): Promise<boolean> {
  if (webpSupported !== null) return webpSupported;
  try {
    const probe = makeCanvas(1, 1);
    // Encoding needs a rendering context (it throws without one).
    (probe.getContext("2d") as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null)?.fillRect(0, 0, 1, 1);
    webpSupported = baseMime((await encode(probe, "image/webp", 0.8)).type) === "image/webp";
  } catch {
    webpSupported = false;
  }
  return webpSupported;
}

/** Frees the pixels of a canvas that is no longer needed. */
function releaseCanvas(canvas: CanvasLike) {
  try {
    canvas.width = 1;
    canvas.height = 1;
  } catch {
    /* already detached */
  }
}

function unchanged(source: Blob, width: number, height: number): CompressImageResult {
  return { blob: source, mime: source.type, changed: false, width, height, quality: 1 };
}

export async function compressImage(source: Blob): Promise<CompressImageResult> {
  const srcMime = baseMime(source.type);
  if (srcMime === "image/webp" || srcMime === "image/gif") return unchanged(source, 0, 0);

  const image = await decode(source);
  try {
    const sourceWidth = "naturalWidth" in image ? image.naturalWidth : image.width;
    const sourceHeight = "naturalHeight" in image ? image.naturalHeight : image.height;
    if (!sourceWidth || !sourceHeight) return unchanged(source, 0, 0);

    const pixels = sourceWidth * sourceHeight;
    if (source.size <= SKIP_BYTES_PER_PIXEL * pixels) return unchanged(source, sourceWidth, sourceHeight);

    const scale = Math.min(1, MAX_SIDE / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));

    const format = (await canEncodeWebP()) ? "image/webp" : "image/jpeg";
    const ladder =
      srcMime === "image/png" && format === "image/webp"
        ? QUALITY_PNG_SOURCE
        : format === "image/webp"
          ? QUALITY_WEBP
          : QUALITY_JPEG;
    const target = source.size * TARGET_RATIO;

    const canvas = makeCanvas(width, height);
    const context = canvas.getContext("2d") as
      | OffscreenCanvasRenderingContext2D
      | CanvasRenderingContext2D
      | null;
    if (!context) throw new Error("No 2D context.");
    // JPEG has no alpha: paint white underneath so transparency never
    // turns black.
    if (format === "image/jpeg") {
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, width, height);
    }
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, width, height);

    try {
      let best: Blob | null = null;
      let quality = ladder[0];
      for (let i = 0; i < ladder.length; i++) {
        const q = ladder[i];
        const candidate = await encode(canvas, format, q);
        if (candidate.size === 0 || candidate.type === "image/png") continue;
        best = candidate;
        quality = q;
        if (candidate.size <= target) break;
        // Far above the target: the middle steps of the ladder cannot
        // reach it either. Skip straight to the last one instead of
        // spending another full encode of the image (seconds per pass on
        // a phone).
        if (i < ladder.length - 2 && candidate.size > target * 1.5) i = ladder.length - 2;
      }
      if (!best || best.size > source.size * MIN_RATIO) {
        return unchanged(source, sourceWidth, sourceHeight);
      }
      return { blob: best, mime: baseMime(best.type), changed: true, width, height, quality };
    } finally {
      releaseCanvas(canvas);
    }
  } finally {
    if ("close" in image) image.close();
  }
}
