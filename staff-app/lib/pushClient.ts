"use client";

/**
 * Browser-side Web Push subscription for the FARIS Staff PWA.
 *
 * The server binds every subscription to the AUTHENTICATED staff account
 * (the session cookie decides the owner) — the browser never sends or
 * stores a user id, so one employee's notifications can never be attached
 * to another employee's device.
 */

export interface PushSubscribeResult {
  ok: boolean;
  reason?: "unsupported" | "denied" | "no-worker" | "not-configured" | "error";
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Permission already granted (querying never shows a prompt). */
export function notificationPermission(): "granted" | "denied" | "default" | "unsupported" {
  if (typeof window === "undefined" || typeof window.Notification === "undefined") return "unsupported";
  return window.Notification.permission;
}

/** Can this browser deliver Web Push at all? (iOS: installed PWA only.) */
export function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.Notification !== "undefined" &&
    "serviceWorker" in navigator &&
    typeof window.PushManager !== "undefined" &&
    window.isSecureContext
  );
}

async function existingSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration("/");
  return registration ? await registration.pushManager.getSubscription() : null;
}

/** True when this device already has a working push subscription. */
export async function isSubscribed(): Promise<boolean> {
  if (!pushSupported()) return false;
  return (await existingSubscription()) !== null;
}

/**
 * Subscribe this device and register it with the server. MUST be called
 * from a user gesture (it asks for notification permission once).
 */
export async function subscribeToPush(): Promise<PushSubscribeResult> {
  if (!pushSupported()) return { ok: false, reason: "unsupported" };
  try {
    const permission = await window.Notification.requestPermission();
    if (permission !== "granted") return { ok: false, reason: "denied" };

    const keyRes = await fetch("/api/staff/push/vapid");
    if (!keyRes.ok) return { ok: false, reason: "not-configured" };
    const { publicKey } = (await keyRes.json()) as { publicKey?: string };
    if (!publicKey) return { ok: false, reason: "not-configured" };

    const registration =
      (await navigator.serviceWorker.getRegistration("/")) ?? (await navigator.serviceWorker.register("/sw.js", { scope: "/" }));

    // Renewal: reuse or replace the existing subscription.
    const existing = await registration.pushManager.getSubscription();
    const subscription =
      existing ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
      }));

    const res = await fetch("/api/staff/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription: subscription.toJSON() }),
    });
    if (!res.ok) return { ok: false, reason: "error" };
    return { ok: true };
  } catch {
    return { ok: false, reason: "error" };
  }
}

/** Removes this device's subscription from the server (and the browser). */
export async function unsubscribeFromPush(): Promise<void> {
  const sub = await existingSubscription();
  if (sub) {
    await fetch("/api/staff/push/unsubscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    }).catch(() => undefined);
    await sub.unsubscribe().catch(() => undefined);
  }
}
