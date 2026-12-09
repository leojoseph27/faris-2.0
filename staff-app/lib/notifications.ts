"use client";

/**
 * Notification permission handling for the staff app.
 *
 * The browser owns the native permission prompt. These helpers power a
 * PermissionRequest dialog so Notification.requestPermission() is only
 * ever called from an explicit tap.
 *
 * NOTE: the app does not subscribe to push yet (no service worker or push
 * subscription), so nothing mounts the notification dialog. It is ready
 * for when a push setup is added; `pushSupported()` reports whether this
 * browser/context can deliver Web Push at all.
 */

export type NotificationPermissionState = "granted" | "denied" | "unknown";

/** Can this browser/context deliver Web Push? (iOS: Home Screen web apps only.) */
export function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.Notification !== "undefined" &&
    "serviceWorker" in navigator &&
    typeof window.PushManager !== "undefined"
  );
}

/** Current notification permission (querying never shows a prompt). */
export function notificationPermissionState(): NotificationPermissionState {
  if (typeof window === "undefined" || typeof window.Notification === "undefined") return "unknown";
  const p = window.Notification.permission;
  return p === "granted" || p === "denied" ? p : "unknown";
}

export type NotificationPermissionResult =
  | { ok: true }
  | { ok: false; reason: "denied" | "unsupported" };

/**
 * Asks for notification permission once. Must be called directly from a
 * user tap. Only asks when this context can actually deliver Web Push —
 * requesting permission that nothing can use would be misleading.
 */
export async function requestNotificationPermission(): Promise<NotificationPermissionResult> {
  if (!pushSupported()) return { ok: false, reason: "unsupported" };
  if (!window.isSecureContext) return { ok: false, reason: "unsupported" };
  try {
    const result = await window.Notification.requestPermission();
    return result === "granted" ? { ok: true } : { ok: false, reason: "denied" };
  } catch {
    return { ok: false, reason: "unsupported" };
  }
}
