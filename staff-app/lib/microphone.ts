"use client";

/**
 * Microphone permission handling for the staff app.
 *
 * The browser owns the native permission prompt — we never try to bypass
 * or fake it. AudioRecorderGate shows the MicrophonePermission dialog
 * (components/MicrophonePermission.tsx) first, so the native prompt only
 * ever appears after an explicit tap on "Allow Microphone".
 */

export type MicrophonePermissionState = "granted" | "denied" | "prompt" | "unknown";

export type MicrophoneResult =
  | { ok: true }
  | { ok: false; reason: "denied" | "unavailable" | "insecure" | "unsupported" };

/**
 * Best-effort permission state (no prompt is shown by querying).
 * "unknown" means the browser does not expose Permissions for the
 * microphone (e.g. older iOS Safari) — callers must treat that as
 * "not known, will find out on request".
 */
export async function microphonePermissionState(): Promise<MicrophonePermissionState> {
  if (typeof navigator === "undefined" || !navigator.permissions?.query) {
    return "unknown";
  }
  try {
    const status = await navigator.permissions.query({ name: "microphone" });
    return status.state as "granted" | "denied" | "prompt";
  } catch {
    return "unknown";
  }
}

/**
 * Asks for microphone access once. This is a PERMISSION CHECK only: the
 * stream is released as soon as it is granted, and the recorder then
 * opens its own stream through its existing code path.
 */
export async function requestMicrophone(): Promise<MicrophoneResult> {
  if (typeof window === "undefined") return { ok: false, reason: "unsupported" };
  if (!window.isSecureContext) return { ok: false, reason: "insecure" };
  if (!navigator.mediaDevices?.getUserMedia) return { ok: false, reason: "unsupported" };

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    return { ok: true };
  } catch (e) {
    const name = (e as DOMException)?.name ?? "";
    if (name === "NotAllowedError" || name === "SecurityError") {
      return { ok: false, reason: "denied" };
    }
    return { ok: false, reason: "unavailable" };
  }
}
