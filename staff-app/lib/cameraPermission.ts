"use client";

/**
 * Camera permission handling for the staff app.
 *
 * The browser owns the native permission prompt — we never try to bypass
 * or fake it. The camera screens call useCamera() themselves; this module
 * only powers the custom PermissionRequest dialog shown before them, so
 * the native prompt appears only after an explicit tap on "Allow Camera".
 */

export type CameraPermissionState = "granted" | "denied" | "unknown";

/**
 * Best-effort permission state (no prompt is shown by querying).
 * "unknown" means the browser does not expose Permissions for the camera
 * (e.g. older iOS Safari) — treat as "not known, will find out on request".
 */
export async function cameraPermissionState(): Promise<CameraPermissionState> {
  if (typeof navigator === "undefined" || !navigator.permissions?.query) {
    return "unknown";
  }
  try {
    const status = await navigator.permissions.query({ name: "camera" });
    return status.state === "granted" || status.state === "denied" ? status.state : "unknown";
  } catch {
    return "unknown";
  }
}

export type CameraPermissionResult =
  | { ok: true }
  | { ok: false; reason: "denied" | "unavailable" | "insecure" | "unsupported" };

/**
 * Asks for camera access once. A PERMISSION CHECK only: the stream is
 * released as soon as it is granted, and the camera screen then opens its
 * own stream through useCamera().
 */
export async function requestCameraPermission(): Promise<CameraPermissionResult> {
  if (typeof window === "undefined") return { ok: false, reason: "unsupported" };
  if (!window.isSecureContext) return { ok: false, reason: "insecure" };
  if (!navigator.mediaDevices?.getUserMedia) return { ok: false, reason: "unsupported" };

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user" },
      audio: false,
    });
    stream.getTracks().forEach((t) => t.stop());
    return { ok: true };
  } catch (e) {
    const name = (e as DOMException)?.name ?? "";
    if (name === "NotAllowedError" || name === "SecurityError") {
      return { ok: false, reason: "denied" };
    }
    if (name === "NotFoundError" || name === "NotReadableError" || name === "OverconstrainedError") {
      return { ok: false, reason: "unavailable" };
    }
    return { ok: false, reason: "unsupported" };
  }
}
