"use client";

import { API_BASE } from "@/lib/api";

/**
 * Client-side face helpers for Admin staff registration — ported from
 * the staff app so there is exactly ONE face-recognition implementation.
 * Embeddings are produced by the same Python face-recognition service
 * (FastAPI + OpenCV YuNet + SFace) via the staff app's /api/face/embed
 * proxy (reached through the same-origin /backend rewrite, which carries
 * the admin session cookie the proxy now requires for enrolment).
 */

export interface EmbedResult {
  faceFound: boolean;
  embedding?: number[];
}

/** Encodes a canvas as a JPEG blob for upload. */
export async function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Canvas encode failed."))),
      "image/jpeg",
      0.9,
    );
  });
}

/** POSTs a frame to the face service (through the /backend proxy). */
async function postEmbed(blob: Blob): Promise<EmbedResult> {
  const fd = new FormData();
  fd.append("file", blob, "frame.jpg");
  const res = await fetch(`${API_BASE}/api/face/embed`, {
    method: "POST",
    body: fd,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Face service responded ${res.status}.`);
  }
  return (await res.json()) as EmbedResult;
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
 * Detects + embeds the face in the canvas frame via the recognition
 * service. Returns null when no face is found.
 */
export async function embedFace(canvas: HTMLCanvasElement): Promise<number[] | null> {
  const blob = await canvasToBlob(canvas);
  const result = await postEmbed(blob);
  if (!result.faceFound || !result.embedding) return null;
  return result.embedding;
}
