"use client";

/**
 * Client-side face helpers.
 *
 * Embeddings are produced by the local Python face-recognition service
 * (FastAPI + OpenCV YuNet detector + SFace recognizer) through the
 * Next.js route /api/face/[action] — nothing is matched in the browser,
 * and no gallery/cloud path exists. The frame is captured client-side
 * and POSTed as a JPEG blob.
 */

/** Minimum cosine similarity (SFace scale) for a verified identity. */
export const FACE_MATCH_THRESHOLD = 0.363;

export interface EmbedResult {
  faceFound: boolean;
  embedding?: number[];
}

export interface VerifyResult {
  faceFound: boolean;
  matched: boolean;
  userId?: number;
  name?: string;
  similarity?: number;
  threshold?: number;
  /**
   * match | uncertain | no_match | no_face | poor_quality. Only "match" ever
   * carries a name/token; "uncertain" means ask for another attempt.
   */
  status?: "match" | "uncertain" | "no_match" | "no_face" | "poor_quality";
  /** Image-quality guidance codes: too_far, too_close, too_dark, too_bright, blurry, turn_head, multiple_faces. */
  issues?: string[];
  /**
   * The face WAS recognised but the account cannot work right now (removed,
   * or its department was deleted). Always comes with matched=false — no
   * identity is disclosed; the app explains why instead of retrying.
   */
  blocked?: boolean;
  /**
   * Single-use verification token for the requested operation, issued by
   * the server when the purpose was sent with the frame. It exists only in
   * browser memory; the server stores its hash.
   */
  token?: string;
  tokenExpiresAt?: string;
}

/** Largest YuNet face box, in pixels of the frame that was sent. */
export interface DetectedFace {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
}

export interface DetectResult {
  faceFound: boolean;
  face?: DetectedFace | null;
  issues?: string[];
}

/** Encodes a canvas as a JPEG blob for upload. */
export async function canvasToBlob(
  canvas: HTMLCanvasElement,
  quality = 0.9,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Canvas encode failed."))),
      "image/jpeg",
      quality,
    );
  });
}

/** POSTs a frame to the face service (through the Next proxy). */
async function postFrame(
  action: "embed" | "verify" | "detect",
  blob: Blob,
  signal?: AbortSignal,
  purpose?: string,
  pinToken?: string | null,
  extra: Blob[] = [],
): Promise<EmbedResult & VerifyResult & DetectResult> {
  const fd = new FormData();
  fd.append("file", blob, "frame.jpg");
  // Short burst: the service averages the frames and needs them to agree.
  extra.slice(0, 2).forEach((b, i) => fd.append(`file${i + 2}`, b, `frame${i + 2}.jpg`));
  if (purpose) fd.append("purpose", purpose);
  if (pinToken) fd.append("pinToken", pinToken);
  const res = await fetch(`/api/face/${action}`, {
    method: "POST",
    body: fd,
    signal,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Face service responded ${res.status}.`);
  }
  return (await res.json()) as EmbedResult & VerifyResult;
}

/**
 * Captures a video frame as a square canvas (centred crop, un-mirrored
 * is handled server-side by the recognition service).
 */
export function grabSquareFrame(
  video: HTMLVideoElement,
  size = 480,
): HTMLCanvasElement | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const side = Math.min(video.videoWidth, video.videoHeight);
  const sx = (video.videoWidth - side) / 2;
  const sy = (video.videoHeight - side) / 2;
  ctx.drawImage(video, sx, sy, side, side, 0, 0, size, size);
  return canvas;
}

/**
 * Captures a video frame for *display*, framed exactly like the live
 * preview: cover-cropped to the screen aspect ratio and mirrored
 * (the preview element is scale-x mirrored). This makes the frozen
 * shot after capture look identical in size/zoom to what the user
 * was just looking at.
 */
export function grabPreviewFrame(
  video: HTMLVideoElement,
  aspect = displayAspect(video),
  width = 720,
): HTMLCanvasElement | null {
  return drawCoverFrame(video, width, aspect, true);
}

/**
 * Aspect ratio of the box the video is actually displayed in. The preview
 * is object-cover inside that box, so detection frames cropped to this
 * aspect map linearly onto it — and onto the guide laid over it — on any
 * viewport, orientation or browser chrome (falls back to the window).
 */
export function displayAspect(video: HTMLVideoElement): number {
  const w = video.clientWidth || window.innerWidth;
  const h = video.clientHeight || window.innerHeight;
  return w / Math.max(h, 1);
}

/**
 * Draws the video centre-cropped to `aspect` (cover behaviour, like the
 * full-screen preview) onto a fresh canvas; optionally mirrored.
 */
function drawCoverFrame(
  video: HTMLVideoElement,
  width: number,
  aspect: number,
  mirror: boolean,
): HTMLCanvasElement | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = Math.round(width / aspect);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  // Centre-crop the source to the destination aspect (cover behaviour).
  let sw = vw;
  let sh = vh;
  if (vw / vh > aspect) sw = vh * aspect;
  else sh = vw / aspect;
  const sx = (vw - sw) / 2;
  const sy = (vh - sh) / 2;
  ctx.save();
  if (mirror) {
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  ctx.restore();
  return canvas;
}

/**
 * Small frame for live face detection. Framed exactly like the on-screen
 * preview (cover-cropped to the viewport aspect) so the face box that
 * comes back maps straight onto the oval guide. Un-mirrored, like the
 * frame sent to /verify.
 */
export function grabDetectFrame(
  video: HTMLVideoElement,
  width = 320,
): HTMLCanvasElement | null {
  return drawCoverFrame(video, width, displayAspect(video), false);
}

/**
 * Live positioning check: frame → service YuNet detector → face box.
 * Returns faceFound=false when no face is in the frame. Never
 * identifies anyone — identity still comes only from verifyFaceRemote.
 */
export async function detectFaceRemote(
  canvas: HTMLCanvasElement,
  signal?: AbortSignal,
): Promise<DetectResult> {
  const blob = await canvasToBlob(canvas, 0.6);
  const result = await postFrame("detect", blob, signal);
  return { faceFound: result.faceFound, face: result.face ?? null, issues: result.issues ?? [] };
}

/**
 * Detects + embeds the face in the canvas frame via the recognition
 * service. Returns null when no face is found.
 */
export async function embedFace(canvas: HTMLCanvasElement): Promise<number[] | null> {
  const blob = await canvasToBlob(canvas);
  const result = await postFrame("embed", blob);
  if (!result.faceFound || !result.embedding) return null;
  return result.embedding;
}

/**
 * Real-time verification: frame → service → matched identity.
 * Returns null when no face is found; `matched` is false when a face is
 * present but below the recognition threshold.
 */
export async function verifyFaceRemote(
  canvas: HTMLCanvasElement,
  signal?: AbortSignal,
  purpose?: string,
  pinToken?: string | null,
  extraFrames: HTMLCanvasElement[] = [],
): Promise<{
  faceFound: boolean;
  matched: boolean;
  status?: VerifyResult["status"];
  issues?: string[];
  userId?: number;
  name?: string;
  similarity?: number;
  blocked?: boolean;
  token?: string;
  tokenExpiresAt?: string;
} | null> {
  // Encode every frame of the burst concurrently.
  const [blob, ...extra] = await Promise.all(
    [canvas, ...extraFrames].map((c) => canvasToBlob(c)),
  );
  const result = await postFrame("verify", blob, signal, purpose, pinToken, extra);
  return {
    faceFound: result.faceFound,
    matched: result.matched,
    status: result.status,
    issues: result.issues,
    userId: result.userId ?? undefined,
    name: result.name ?? undefined,
    similarity: result.similarity,
    blocked: result.blocked,
    token: result.token,
    tokenExpiresAt: result.tokenExpiresAt,
  };
}
