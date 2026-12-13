"use client";

/**
 * Browser-side Web Push subscription for the FARIS Staff PWA.
 *
 * The server binds every subscription to the AUTHENTICATED staff account
 * (the session cookie decides the owner) — the browser never sends or
 * stores a user id, so one employee's notifications can never be attached
 * to another employee's device.
 *
 * Reliability rules this module enforces:
 *  - permission is requested only from subscribeToPush(), i.e. from the
 *    member's tap on the settings toggle, and is the FIRST thing it does;
 *    everything slow (VAPID key, service worker) is warmed beforehand by
 *    prepareSubscribe(), so PushManager.subscribe() runs right after the
 *    prompt, inside the same user interaction (iOS requirement);
 *  - an existing browser subscription made with a different VAPID key can
 *    never be delivered to, so it is replaced instead of reused;
 *  - "enabled" means the browser AND the server both know this device —
 *    never just one of them;
 *  - every failure is reported with a specific reason.
 */

export type PushFailureReason =
  | "unsupported"
  | "denied" // permission is blocked (device settings)
  | "dismissed" // the prompt was closed without an answer
  | "no-worker" // service worker not active yet
  | "not-configured" // server has no usable VAPID key
  | "subscribe-failed" // the browser/push service refused the subscription
  | "unauthorised" // staff session missing/expired
  | "server" // server could not save the device
  | "error";

export interface PushSubscribeResult {
  ok: boolean;
  reason?: PushFailureReason;
  /** Short technical hint (error name / HTTP status) for support; never secrets. */
  detail?: string;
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

/* ---------------------------------------------------------------- warm-up */

let cachedKey: Uint8Array | null = null;

/** The server's public VAPID key, validated (uncompressed P-256 point). */
async function loadKey(): Promise<Uint8Array | null> {
  if (cachedKey) return cachedKey;
  const res = await fetch("/api/staff/push/vapid", { cache: "no-store" });
  if (!res.ok) return null;
  const { publicKey } = (await res.json()) as { publicKey?: string };
  if (!publicKey) return null;
  try {
    const key = urlBase64ToUint8Array(publicKey.trim());
    if (key.length !== 65 || key[0] !== 4) return null;
    cachedKey = key;
    return key;
  } catch {
    return null;
  }
}

/** Active service-worker registration for "/", registering it if needed. */
async function activeRegistration(timeoutMs = 8000): Promise<ServiceWorkerRegistration | null> {
  let reg = await navigator.serviceWorker.getRegistration("/");
  if (!reg) reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  // subscribe() throws "no active Service Worker" on a registration that is
  // still installing (first launch of a freshly installed PWA).
  if (reg.active) return reg;
  return await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
  ]);
}

/**
 * Warms everything slow so the later tap needs no waiting. Never prompts and
 * never subscribes — safe to call whenever the settings sheet opens.
 */
export async function prepareSubscribe(): Promise<void> {
  if (!pushSupported()) return;
  try {
    await Promise.all([loadKey(), activeRegistration()]);
  } catch {
    // The tap itself reports a specific failure if this did not work.
  }
}

function sameKey(sub: PushSubscription, key: Uint8Array): boolean {
  const current = sub.options?.applicationServerKey;
  if (!current) return true; // not exposed by this browser: cannot compare
  const a = new Uint8Array(current);
  if (a.length !== key.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== key[i]) return false;
  return true;
}

async function saveToServer(sub: PushSubscription): Promise<PushSubscribeResult> {
  const res = await fetch("/api/staff/push/subscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription: sub.toJSON() }),
  });
  if (res.ok) return { ok: true };
  if (res.status === 401 || res.status === 403) return { ok: false, reason: "unauthorised", detail: String(res.status) };
  return { ok: false, reason: "server", detail: String(res.status) };
}

/* ------------------------------------------------------------------ state */

/**
 * True only when this device can really receive pushes for the signed-in
 * member: permission granted, a browser subscription that matches the
 * server's VAPID key, AND a server row owned by this member. If the key
 * changed since the subscription was made it is renewed here (the member
 * already enabled this device; no new permission is involved).
 */
export async function isSubscribed(): Promise<boolean> {
  if (!pushSupported() || notificationPermission() !== "granted") return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    let sub = reg ? await reg.pushManager.getSubscription() : null;
    if (!reg || !sub) return false;

    const status = await fetch("/api/staff/push/status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    });
    if (!status.ok) return false;
    const { registered } = (await status.json()) as { registered?: boolean };
    if (!registered) return false; // browser knows it, this member's account does not

    const key = await loadKey().catch(() => null);
    if (key && !sameKey(sub, key)) {
      await sub.unsubscribe().catch(() => undefined);
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key as BufferSource });
      return (await saveToServer(sub)).ok;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Subscribe this device and register it with the server. MUST be called
 * from a user gesture (it asks for notification permission once).
 */
export async function subscribeToPush(): Promise<PushSubscribeResult> {
  if (!pushSupported()) return { ok: false, reason: "unsupported" };
  try {
    // First await in the handler: the permission prompt belongs to the tap.
    const permission = await window.Notification.requestPermission();
    if (permission === "denied") return { ok: false, reason: "denied" };
    if (permission !== "granted") return { ok: false, reason: "dismissed" };

    const key = await loadKey();
    if (!key) return { ok: false, reason: "not-configured" };
    const registration = await activeRegistration();
    if (!registration) return { ok: false, reason: "no-worker" };

    let subscription = await registration.pushManager.getSubscription();
    if (subscription && !sameKey(subscription, key)) {
      // Made with another VAPID key (rotated keys, other environment): the
      // push service would reject every message, so start over.
      await subscription.unsubscribe().catch(() => undefined);
      subscription = null;
    }
    if (!subscription) {
      try {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key as BufferSource,
        });
      } catch (e) {
        return { ok: false, reason: "subscribe-failed", detail: e instanceof Error ? e.name : "unknown" };
      }
    }
    return await saveToServer(subscription);
  } catch (e) {
    return { ok: false, reason: "error", detail: e instanceof Error ? e.name : "unknown" };
  }
}

/** Removes this device's subscription from the server (and the browser). */
export async function unsubscribeFromPush(): Promise<void> {
  if (!pushSupported()) return;
  const reg = await navigator.serviceWorker.getRegistration("/").catch(() => undefined);
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  if (sub) {
    await fetch("/api/staff/push/unsubscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    }).catch(() => undefined);
    await sub.unsubscribe().catch(() => undefined);
  }
}
