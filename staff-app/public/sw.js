/**
 * FARIS staff-portal service worker.
 *
 * Security posture (FARIS carries sensitive staff data):
 *  - ONLY same-origin GET requests for immutable static assets are cached
 *    (hashed /_next/static files, public icons and the manifest).
 *  - /api/ is NEVER cached, never served from cache — authentication
 *    responses, face images, recordings, reports and attachments all live
 *    behind /api/ and stay network-only.
 *  - Page navigations are network-first with NO app-shell fallback: if the
 *    network is unreachable the static /offline page is shown, so no
 *    protected page or stale task data is ever available offline.
 *  - HTML/RSC/data responses are never stored.
 *
 * Update flow: a newly waiting worker activates as soon as the page says
 * so (skip-waiting on load), and pages reload once on controller change so
 * users are never left on an incompatible old version.
 */

const VERSION = "faris-static-v1";
const STATIC_CACHE = `faris-static:${VERSION}`;

/** Small, safe, always-precacheable resources (all public). */
const PRECACHE = [
  "/offline",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      await Promise.allSettled(PRECACHE.map((url) => cache.add(url)));
      // Do NOT skipWaiting here — the page decides when the new version
      // takes over, so a half-loaded old app is never replaced mid-session.
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith("faris-static:") && name !== STATIC_CACHE) {
          await caches.delete(name);
        }
      }
      await self.clients.claim();
    })(),
  );
});

/** True for hashed, immutable build output — the only thing we cache. */
function isImmutableStatic(url) {
  return (
    url.origin === self.location.origin &&
    (url.pathname.startsWith("/_next/static/") ||
      url.pathname === "/icon-192.png" ||
      url.pathname === "/icon-512.png" ||
      url.pathname === "/icon-maskable-512.png" ||
      url.pathname === "/apple-touch-icon.png" ||
      url.pathname === "/manifest.webmanifest")
  );
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  // Cross-origin and anything under /api/ is left entirely to the network.
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) {
    return;
  }

  // Immutable static assets: cache-first.
  if (isImmutableStatic(url)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(STATIC_CACHE);
        const hit = await cache.match(request);
        if (hit) return hit;
        try {
          const response = await fetch(request);
          if (response && response.ok) cache.put(request, response.clone());
          return response;
        } catch {
          return new Response("", { status: 504, statusText: "Offline" });
        }
      })(),
    );
    return;
  }

  // Navigations (pages, RSC payloads): network-first, offline page as the
  // only fallback — never a cached copy of a protected screen.
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          return await fetch(request);
        } catch {
          const cache = await caches.open(STATIC_CACHE);
          const offline = await cache.match("/offline");
          return (
            offline ??
            new Response(
              "<!doctype html><meta charset=utf-8><title>FARIS — Offline</title><p style=\"font-family:sans-serif;text-align:center;margin-top:40vh\">You are offline.</p>",
              { headers: { "Content-Type": "text/html; charset=utf-8" } },
            )
          );
        }
      })(),
    );
  }
  // Everything else (e.g. /uploads media, /_next/data): network only.
});

/** The page asks the waiting worker to take over after it has loaded. */
self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});

/* ------------------------------------------------------------------ */
/* Web Push (admin task events) + notification tap handling            */
/*                                                                     */
/* Payloads are non-sensitive by design: type, title, short text, task */
/* number and date — the app authenticates before showing any task.    */
/* ------------------------------------------------------------------ */

self.addEventListener("push", (event) => {
  let payload = null;
  try {
    payload = event.data ? event.data.json() : null;
  } catch {
    payload = null;
  }
  // A malformed or foreign push still shows a plain branded notification
  // rather than failing silently.
  const title = payload?.title || "FARIS";
  const body = payload?.body || "You have a new update in FARIS.";
  const ticketId = payload?.ticketId ?? null;
  // Only same-site paths are ever opened from a notification tap.
  const rawUrl = payload?.url || (ticketId ? `/staff?ticket=${ticketId}` : "/staff");
  const url = typeof rawUrl === "string" && rawUrl.startsWith("/") && !rawUrl.startsWith("//") ? rawUrl : "/staff";
  const tag = payload?.ticketId ? `faris-task-${payload.ticketId}` : "faris";

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/icon-192.png",
      // Android draws the badge as a white silhouette: it must be a
      // transparent monochrome PNG, a coloured icon renders as a blob.
      badge: "/badge-72.png",
      tag,
      // A repeat push for the same task (e.g. rescheduled) must alert again
      // instead of silently replacing the earlier notification.
      renotify: true,
      timestamp: payload?.ts || Date.now(),
      data: { url, ticketId },
      // Keep FARIS styling: dark navy banner, light text.
      vibrate: [120, 60, 120],
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/staff";
  event.waitUntil(
    (async () => {
      const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // Prefer an already-open FARIS window: focus it and let the page
      // navigate to the task (it re-authenticates normally as usual).
      for (const client of clientList) {
        if (new URL(client.url).origin === self.location.origin) {
          await client.focus();
          client.postMessage({ type: "faris-open-task", url });
          return;
        }
      }
      // No open window: open one. /staff always authenticates normally
      // before showing anything, and shows the task's CURRENT state —
      // cancelled or reassigned tasks render their real status.
      return self.clients.openWindow(url);
    })(),
  );
});

/**
 * The browser rotated or invalidated this device's subscription (push
 * service expiry, permission toggled, data cleared). Re-subscribe with the
 * current VAPID key and re-register with the server using the existing
 * session cookie. A signed-out device simply gets a 401 and stays off — it
 * is never re-linked to anyone. Without this the device silently stops
 * receiving alerts until the member re-opens the settings.
 */
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const res = await fetch("/api/staff/push/vapid", { cache: "no-store" });
        if (!res.ok) return;
        const { publicKey } = await res.json();
        const padding = "=".repeat((4 - (publicKey.length % 4)) % 4);
        const raw = atob((publicKey + padding).replace(/-/g, "+").replace(/_/g, "/"));
        const key = Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
        const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        await fetch("/api/staff/push/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ subscription: sub.toJSON() }),
        });
      } catch {
        // Retried the next time the member opens FARIS (isSubscribed()).
      }
    })(),
  );
});
